import {
  findSanuCodeUpdate,
  selectUpdateTargets,
  type UpdateSelection,
} from "@t3tools/client-runtime/sanu-code-update";
import * as Effect from "effect/Effect";
import { getMessages, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { connectionErrorText } from "@t3tools/client-runtime/connection";
import {
  cliReleaseChannelOf,
  desktopUpdateChannelOf,
  isSanuCodeVersion,
} from "@t3tools/shared/cliRelease";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { APP_VERSION } from "~/branding";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { isElectron } from "~/env";
import { useEnvironments } from "~/state/environments";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { npmReleaseAtom } from "~/state/npmRelease";
import { environmentUpdateStatesAtom, serverEnvironment } from "~/state/server";
import { environmentSessionStatesAtom } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  getProviderUpdateRunOutcome,
  type ProviderUpdateRunOutcome,
} from "@t3tools/client-runtime/provider-update-all";
import { useProviderUpdates } from "../ProviderUpdatesAction";
import { canUpdateServer, type ServerUpdateOutcome, useServerUpdate } from "../ServerUpdateAction";
import {
  type ChannelSwitchRelease,
  closeFinishedUpdateRun,
  collectChannelSwitchTargets,
  collectRestartingMachines,
  collectServerUpdateTargets,
  collectUpdateEverythingResult,
  describeUpdateEverything,
  finishMachineProviders,
  machineProviderFailure,
  resolveFleetTargetVersion,
  runUpdateEverything,
  type UpdateRunMachine,
} from "./updateEverything.logic";
import {
  clearSavedUpdateEverythingResult,
  saveUpdateEverythingResult,
  setUpdateEverythingRun,
  settleUpdateRunMachine,
  showUpdateEverythingResult,
  waitForServerUpdateHandoff,
  waitForUpdateRestart,
} from "./updateEverythingRun";

/** Servers this desktop app runs; they update with it. */
export function isHostedByThisApp(
  environment: ReturnType<typeof useEnvironments>["environments"][number],
) {
  return (
    isElectron &&
    (environment.entry.target._tag === "PrimaryConnectionTarget" ||
      isDesktopLocalConnectionTarget(environment.entry.target))
  );
}

export type ReportLocalUpdateError = (title: string, description: string) => void;

const sourceUpdateAtom = Atom.make(
  isSanuCodeVersion(APP_VERSION) && !isElectron
    ? findSanuCodeUpdate(APP_VERSION)
    : Effect.succeed(null),
);
const noRegistryLookupAtom = Atom.make(AsyncResult.initial<null>());

/**
 * `channelSwitch` makes the run move the fleet to that release's track instead of updating it.
 * `lookUpNewest` asks the registry for the newest release while the confirm dialog is open, so
 * servers get the build this app's download will resolve, not the one its last check found.
 */
export function useUpdateEverything(
  localUpdateVersion: string | null,
  channelSwitch?: ChannelSwitchRelease,
  lookUpNewest = false,
  selection: UpdateSelection | null = null,
) {
  const { environments } = useEnvironments();
  const resolve = useMessages();
  const environmentIds = environmentIdsKey(environments.map(({ environmentId }) => environmentId));
  const sessionStates = useAtomValue(environmentSessionStatesAtom(environmentIds));
  const updateStates = useAtomValue(environmentUpdateStatesAtom(environmentIds));
  const machines = environments.map((environment, index) => ({
    environmentId: environment.environmentId,
    label: environment.label,
    serverConfig: environment.serverConfig,
    connected: environment.connection.phase === "connected",
    connectionError: connectionErrorText(environment.connection, resolve),
    turnedOff: !environment.entry.enabled,
    hostedByThisApp: isHostedByThisApp(environment),
    canMaintain: canUpdateServer(sessionStates[index]!),
    updateState: updateStates[index]!,
  }));
  // Keep the offered server version stable when the user unchecks this app. Preview builds have
  // no registry track, and a managed mirror can trail the registry.
  const registry = useAtomValue(
    lookUpNewest &&
      localUpdateVersion !== null &&
      !isSanuCodeVersion(APP_VERSION) &&
      cliReleaseChannelOf(APP_VERSION) !== "preview" &&
      machines.every((machine) => machine.serverConfig?.managedPolicy === undefined)
      ? npmReleaseAtom(desktopUpdateChannelOf(APP_VERSION))
      : noRegistryLookupAtom,
  );
  const sourceUpdate = useAtomValue(sourceUpdateAtom);
  const targetVersion = resolveFleetTargetVersion(
    localUpdateVersion ?? AsyncResult.getOrElse(sourceUpdate, () => null) ?? APP_VERSION,
    AsyncResult.isSuccess(registry) ? (registry.value?.version ?? null) : null,
  );
  const { targets: availableServers, skipped } = channelSwitch
    ? collectChannelSwitchTargets(machines, channelSwitch, resolve)
    : collectServerUpdateTargets(machines, targetVersion, resolve);
  // Track-only hosts save a setting and restart nothing, so they are neither listed nor counted.
  const moving = availableServers.filter((server) => server.trackOnly !== true);
  const restarts = collectRestartingMachines(machines, moving, localUpdateVersion !== null);
  const providerUpdates = useProviderUpdates();
  const plan = {
    localVersion: localUpdateVersion,
    localMachines: machines.filter((machine) => machine.hostedByThisApp),
    servers: moving,
    providerMachines: channelSwitch ? [] : providerUpdates.machines,
    skipped,
  };
  const preview = selectUpdateTargets(plan, selection);
  const updateServer = useServerUpdate();
  const stageServerUpdate = useAtomCommand(serverEnvironment.stageServerUpdate, {
    reportFailure: false,
  });

  const view = describeUpdateEverything(plan, resolve, preview);

  return {
    hasUpdates: availableServers.length > 0 || plan.providerMachines.length > 0,
    machines,
    ...view,
    updatesLocal: preview.localVersion !== null,
    restarts,
    run: async ({
      selection: confirmed,
      downloadLocal,
      resolveInstallVersion,
      installLocal,
    }: {
      selection?: UpdateSelection;
      downloadLocal?: (reportError: ReportLocalUpdateError) => Promise<string | null>;
      resolveInstallVersion?: (reportError: ReportLocalUpdateError) => Promise<string | null>;
      installLocal?: (reportError: ReportLocalUpdateError, version: string) => Promise<boolean>;
    }) => {
      const selected = confirmed ? selectUpdateTargets(plan, confirmed) : preview;
      const servers = channelSwitch ? availableServers : selected.servers;
      const { providerMachines } = selected;
      const localFailures: Array<string> = [];
      const reportLocalError: ReportLocalUpdateError = (title, description) => {
        localFailures.push(`${title}: ${description}`);
      };
      const startedAt = Date.now();
      const machinesById = new Map<UpdateRunMachine["environmentId"], UpdateRunMachine>();
      for (const machine of providerMachines) {
        machinesById.set(machine.environmentId, {
          environmentId: machine.environmentId,
          label: machine.label,
          updatesProviders: true,
          server: null,
          handedOffVersion: null,
          startedAt,
          result: null,
          failure: null,
          providerFailure: null,
        });
      }
      for (const server of servers) {
        const existing = machinesById.get(server.environmentId);
        machinesById.set(server.environmentId, {
          environmentId: server.environmentId,
          label: server.serverLabel,
          updatesProviders: existing?.updatesProviders ?? false,
          server,
          handedOffVersion: null,
          startedAt,
          result: null,
          failure: null,
          providerFailure: null,
        });
      }
      const localVersion = installLocal ? selected.localVersion : null;
      setUpdateEverythingRun(() => ({
        ...(channelSwitch ? { trackSwitch: true } : {}),
        localVersion,
        phase: "updating",
        restartAt: null,
        machines: Array.from(machinesById.values()),
      }));
      const providerMachineIds = providerMachines.map(({ environmentId }) => environmentId);
      const providerMachineIdSet = new Set(providerMachineIds);
      const stageableServers = servers.filter(
        (server) =>
          providerMachineIdSet.has(server.environmentId) &&
          machines.find((machine) => machine.environmentId === server.environmentId)?.serverConfig
            ?.environment.capabilities.serverUpdateStaging === true,
      );
      const providerResults = new Map<
        UpdateRunMachine["environmentId"],
        { outcomes: ProviderUpdateRunOutcome[]; failure: string | null }
      >();
      const finishedServers: Array<{ label: string; outcome: ServerUpdateOutcome }> = [];
      try {
        const outcome = await runUpdateEverything({
          prepareLocal: () =>
            localVersion !== null && downloadLocal
              ? downloadLocal(reportLocalError)
              : Promise.resolve(localVersion),
          providerMachineIds,
          updateProviders: async (notifyMachineFinished) => {
            await providerUpdates.updateAll({
              targets: providerMachines,
              quiet: true,
              onMachineFinished(environmentId, completed) {
                const batch = completed.map((run) => getProviderUpdateRunOutcome(run, resolve));
                const failure = machineProviderFailure(batch, resolve);
                providerResults.set(environmentId, { outcomes: batch, failure });
                setUpdateEverythingRun(
                  (run) =>
                    run && {
                      ...run,
                      machines: run.machines.map((machine) =>
                        machine.environmentId === environmentId
                          ? finishMachineProviders(machine, failure)
                          : machine,
                      ),
                    },
                );
                notifyMachineFinished(environmentId);
              },
            });
            return providerMachines.flatMap(
              ({ environmentId }) => providerResults.get(environmentId)?.outcomes ?? [],
            );
          },
          ...(stageableServers.length > 0
            ? {
                stageServers: () =>
                  new Map(
                    stageableServers.map((server) => [
                      server.environmentId,
                      stageServerUpdate({
                        environmentId: server.environmentId,
                        input: { targetVersion: server.targetVersion, stageOnly: true },
                      }),
                    ]),
                  ),
              }
            : {}),
          servers,
          updateServer: async (server) => {
            const serverStartedAt = Date.now();
            setUpdateEverythingRun(
              (run) =>
                run && {
                  ...run,
                  machines: run.machines.map((machine) =>
                    machine.environmentId === server.environmentId
                      ? { ...machine, startedAt: serverStartedAt }
                      : machine,
                  ),
                },
            );
            const serverOutcome = await updateServer(server, { quiet: true });
            const providerFailure = providerResults.get(server.environmentId)?.failure ?? null;
            settleUpdateRunMachine(
              server.environmentId,
              serverOutcome.status === "failed" ? serverOutcome.message : providerFailure,
              {
                serverUpdated: serverOutcome.status !== "failed",
                providerFailure,
              },
            );
            const finished = { label: server.serverLabel, outcome: serverOutcome };
            finishedServers.push(finished);
            return finished;
          },
          waitForServerHandoff: (server, finished) =>
            waitForServerUpdateHandoff(server.environmentId, finished),
        });
        const result = (finished: ReadonlyArray<{ label: string; outcome: ServerUpdateOutcome }>) =>
          collectUpdateEverythingResult(
            {
              localVersion: null,
              localFailures,
              servers: finished,
              providers: outcome.providers,
            },
            resolve,
          );
        if (
          outcome.localVersion !== null &&
          installLocal &&
          (await waitForUpdateRestart(outcome.localVersion))
        ) {
          setUpdateEverythingRun((run) => run && { ...run, phase: "installing", restartAt: null });
          const version = resolveInstallVersion
            ? await resolveInstallVersion(reportLocalError)
            : outcome.localVersion;
          if (version !== null) {
            saveUpdateEverythingResult({ ...result(finishedServers), localVersion: version });
            if (await installLocal(reportLocalError, version)) return;
            clearSavedUpdateEverythingResult();
          }
        }
        setUpdateEverythingRun(
          (run) =>
            run &&
            closeFinishedUpdateRun({
              ...run,
              phase: "updating",
              restartAt: null,
              localVersion: null,
            }),
        );
        showUpdateEverythingResult(result(await Promise.all(outcome.servers)), await getMessages());
      } catch (error) {
        setUpdateEverythingRun(() => null);
        throw error;
      }
    },
  };
}
