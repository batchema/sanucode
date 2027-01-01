import { listenForClientControl, manageClientControl } from "@t3tools/client-runtime/rpc";
import { getMessages, msg } from "gt-react";
import {
  getClientSettings,
  subscribeClientSettings,
  persistClientSettingsUpdate,
} from "../hooks/useSettings";
import { toastManager } from "../components/ui/toast";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type AppAction,
  type AppCommand,
  type AppControlResult,
  type AppDestination,
  VIEW_ONLY_APP_COMMANDS,
} from "@t3tools/contracts/appControl";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { AnyRouter, NavigateOptions } from "@tanstack/react-router";

import { useComposerDraftStore } from "../composerDraftStore";
import { readPullRequestListPreferences } from "../components/pullRequest/pullRequestListPreferences";
import type { SettingsPath } from "../components/settings/settingsSearch";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { runCommand } from "../shortcuts/dispatcher";
import { waitForThreadShell } from "../state/entities";
import { navigateSettled } from "./navigateSettled";
import { resolveThreadRouteTarget } from "../threadRoutes";

export function startAppControl(router: AnyRouter): () => void {
  // Outside view-only commands, a command runs only on its own environment's thread or draft,
  // so an agent can't act through this window on an environment it has no access to.
  const shownEnvironmentIds = () => {
    const params: Record<string, string | undefined> = router.state.matches.at(-1)?.params ?? {};
    const target = resolveThreadRouteTarget(params);
    const draft =
      target?.kind === "draft"
        ? useComposerDraftStore.getState().getDraftSession(target.draftId)
        : null;
    return [params.environmentId, draft?.environmentId, draft?.loadBalancedEnvironmentId];
  };
  const run = (environmentId: string, command: AppCommand): AppControlResult => {
    if (!VIEW_ONLY_APP_COMMANDS.has(command)) {
      const shown = shownEnvironmentIds().filter((id) => id != null);
      if (shown.length === 0 || shown.some((id) => id !== environmentId))
        return "other-environment";
    }
    return runCommand(command) ? "ran" : "not-handled";
  };
  const destination = (environmentId: string, to: AppDestination): NavigateOptions => {
    switch (to.page) {
      case "thread":
        return {
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: to.threadId },
        } as const;
      case "settings": {
        // Straight to a section: `/settings` redirects, which would look like a blocked move.
        const path: SettingsPath = `/settings/${to.section ?? "general"}`;
        return { to: path };
      }
      case "usage":
        return { to: "/usage" } as const;
      case "pull-requests":
        return { to: "/pull-requests", search: readPullRequestListPreferences() } as const;
    }
  };
  const act = async (
    environmentId: string,
    action: Extract<AppAction, { _tag: "navigate" | "command" }>,
  ): Promise<AppControlResult> => {
    if (action._tag === "command") return run(environmentId, action.command);
    const { to } = action;
    if (!(await navigateSettled(router, destination(environmentId, to)))) return "not-handled";
    // An older thread mounts its chat only once its row loads, after the route has settled.
    if (
      to.page === "thread" &&
      !(await waitForThreadShell(scopeThreadRef(EnvironmentId.make(environmentId), to.threadId)))
    )
      return "not-handled";
    return "ran";
  };
  const enabled = () => getClientSettings().clientControlEnvironments;
  return manageClientControl(enabled, subscribeClientSettings, (id) =>
    appAtomRegistry.mount(
      connectionAtomRuntime.atom(
        listenForClientControl(id, {
          allowed: (environmentId) => enabled().includes(environmentId),
          read: getClientSettings,
          save: async (patch, current) => {
            await persistClientSettingsUpdate((settings) =>
              current() ? { ...settings, ...patch } : settings,
            );
          },
          changed: (undo) =>
            void getMessages().then((m) => {
              const toast = toastManager.add({
                title: m(msg("Agent changed display settings")),
                timeout: 30000,
                actionProps: {
                  children: m(msg("Undo")),
                  onClick: () => {
                    toastManager.close(toast);
                    void undo().catch(() =>
                      toastManager.add({ type: "error", title: m(msg("Could not save settings")) }),
                    );
                  },
                },
              });
            }),
          act,
        }),
      ),
    ),
  );
}
