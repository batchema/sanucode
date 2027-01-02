import type { UpdateSelection } from "@t3tools/client-runtime/sanu-code-update";
import { isSanuCodeVersion } from "@t3tools/shared/cliRelease";
import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { ChevronRightIcon } from "lucide-react";
import { msg, T, useGT, useMessages, plural, part, Var } from "gt-react";
import { Fragment, type ReactNode, type RefObject, useRef } from "react";

import { APP_BASE_NAME, APP_VERSION } from "~/branding";
import { cn } from "~/lib/utils";
import { environmentThreadShells } from "~/state/threads";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { MiddleTruncate } from "../ui/middle-truncate";
import { ScrollArea } from "../ui/scroll-area";
import type { RestartingMachine, UpdateEverythingRow } from "./updateEverything.logic";

const isRunning = (status: string) =>
  status === "preparing" || status === "starting" || status === "running";

const runningThreadCountAtom = Atom.family((environmentIds: string) =>
  Atom.make((get) =>
    environmentIds
      .split("\n")
      .filter((id) => id !== "")
      .reduce(
        (count, id) =>
          count +
          get(environmentThreadShells.environmentThreadsAtom(EnvironmentId.make(id))).filter(
            (thread) => isRunning(thread.status),
          ).length,
        0,
      ),
  ).pipe(Atom.withLabel(`update-everything-running-threads:${environmentIds}`)),
);

interface UpdateEverythingDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly version: string | null;
  /** `version` is where servers move to; this app has no update in this run. */
  readonly serversOnly?: boolean;
  readonly selection?: UpdateSelection | null;
  readonly onSelectionChange?: (selection: UpdateSelection) => void;
  readonly providerCount: number;
  readonly rows: ReadonlyArray<UpdateEverythingRow>;
  readonly restarts: ReadonlyArray<RestartingMachine>;
  readonly onConfirm: (selection: UpdateSelection) => void;
  /** Overrides the "Update N machines?" title, for an update-track switch. */
  readonly title?: string;
  readonly confirmLabel?: string;
  readonly notes?: ReadonlyArray<string>;
  readonly releaseNotes?: ReactNode;
  /** Shown in place of running-thread counts; disables the confirm button. */
  readonly disabledReason?: string | null;
  /** The confirmed work is starting; it cannot be cancelled from here. */
  readonly busy?: boolean;
  /** Machines are still looking for provider updates, so more rows can appear. */
  readonly checking?: boolean;
}

type UpdateEverythingDialogContentProps = Omit<
  UpdateEverythingDialogProps,
  "open" | "onOpenChange"
> & {
  readonly cancelRef: RefObject<HTMLButtonElement | null>;
};

export function UpdateEverythingDialog({
  open,
  onOpenChange,
  ...content
}: UpdateEverythingDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {/* Refocusing the trigger after a pointer close shows its focus ring and opens its tooltip. */}
      <AlertDialogPopup
        className="sm:max-w-xl"
        initialFocus={cancelRef}
        finalFocus={(closeType) => closeType === "keyboard"}
      >
        <UpdateEverythingDialogContent {...content} cancelRef={cancelRef} />
      </AlertDialogPopup>
    </AlertDialog>
  );
}

const APP_LABELS = {
  "this-app": msg("This app"),
  server: msg("Server"),
  "desktop-app": msg("Desktop app"),
} as const;

function UpdateEverythingDialogContent({
  version,
  serversOnly = false,
  selection = null,
  onSelectionChange,
  providerCount,
  rows,
  restarts,
  onConfirm,
  cancelRef,
  title,
  confirmLabel,
  notes = [],
  releaseNotes = null,
  disabledReason = null,
  busy = false,
  checking = false,
}: UpdateEverythingDialogContentProps) {
  const gt = useGT();
  const m = useMessages();
  const updating = rows.filter((row) => row.app !== null || row.providers.length > 0);
  const chosen = new Set<EnvironmentId | null>();
  const selectedIds = new Set<EnvironmentId | null>();
  const groups = new Map<EnvironmentId | null, UpdateEverythingRow[]>();
  for (const row of updating) {
    const key = row.app === "this-app" ? null : row.environmentId;
    if (selection === null || selection.has(key)) {
      chosen.add(key);
      selectedIds.add(row.environmentId);
    }
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const selectable = onSelectionChange && (groups.size > 1 || selection !== null);
  const updateLabel = gt({ context: "verb, confirms the update" })`Update`;
  const batchLabel =
    !selectable || chosen.size === 0
      ? updateLabel
      : chosen.size === groups.size
        ? gt`Update all`
        : gt`${plural(
            { count: chosen.size },
            {
              one: part`Update ${{ count: chosen.size }} machine`,
              other: part`Update ${{ count: chosen.size }} machines`,
            },
          )}`;
  const selectedRestarts = restarts.filter((machine) => selectedIds.has(machine.environmentId));
  const stopped = useAtomValue(
    runningThreadCountAtom(
      selectedRestarts
        .filter((machine) => !machine.continuesThreads)
        .map((machine) => machine.environmentId)
        .join("\n"),
    ),
  );
  const continuing = useAtomValue(
    runningThreadCountAtom(
      selectedRestarts
        .filter((machine) => machine.continuesThreads)
        .map((machine) => machine.environmentId)
        .join("\n"),
    ),
  );
  const displayVersion =
    version && isSanuCodeVersion(version) ? `main @ ${version.slice(-12)}` : version;
  const running = stopped + continuing;
  const restarting = new Set(restarts.map((machine) => machine.environmentId));
  const skipped = rows.filter((row) => row.skipped !== null);
  const hasNothingToUpdate = title === undefined && updating.length === 0;
  const hasBody =
    notes.length > 0 || updating.length > 0 || skipped.length > 0 || releaseNotes !== null;

  return (
    <>
      <AlertDialogHeader className="shrink-0">
        <AlertDialogTitle aria-live="polite">
          {title ??
            (updating.length === 0
              ? checking
                ? gt`Checking for updates…`
                : skipped.length > 0
                  ? gt`Nothing to update`
                  : gt`Up to date`
              : chosen.size === 0
                ? gt`Updates`
                : gt`${plural(
                    { count: chosen.size },
                    {
                      one: part`Update ${{ count: chosen.size }} machine?`,
                      other: part`Update ${{ count: chosen.size }} machines?`,
                    },
                  )}`)}
        </AlertDialogTitle>
        {!hasNothingToUpdate ? (
          <AlertDialogDescription>
            {chosen.size === 0 && selectable ? m(msg("None selected")) : null}
            {version === null ? null : serversOnly ? (
              // Servers move to this app's version, which is not always the newest release.
              <T>
                Servers to{" "}
                <span className="font-mono text-xs">
                  <Var>{displayVersion}</Var>
                </span>
              </T>
            ) : (
              <>
                {APP_BASE_NAME} <span className="font-mono text-xs">{displayVersion}</span>
              </>
            )}
            {version !== null && providerCount > 0 ? " · " : null}
            {providerCount > 0
              ? gt`${plural(
                  { count: providerCount },
                  {
                    one: part`${{ count: providerCount }} provider update`,
                    other: part`${{ count: providerCount }} provider updates`,
                  },
                )}`
              : null}
            {checking
              ? `${version !== null || providerCount > 0 || chosen.size === 0 ? " · " : ""}${gt`Checking for more…`}`
              : null}
          </AlertDialogDescription>
        ) : null}
      </AlertDialogHeader>
      {hasBody ? (
        <ScrollArea scrollFade>
          <div className="flex flex-col gap-3 px-6 pb-4">
            {notes.map((note) => (
              <p key={note} className="text-muted-foreground text-sm">
                {note}
              </p>
            ))}
            {updating.length > 0 ? (
              <div className="flex flex-col gap-2">
                {selectable && groups.size > 1 ? (
                  <label className="flex w-fit cursor-pointer items-center gap-3 px-3 text-xs font-medium text-muted-foreground hover:text-foreground">
                    <Checkbox
                      checked={chosen.size === groups.size}
                      indeterminate={chosen.size > 0 && chosen.size < groups.size}
                      onCheckedChange={(checked) =>
                        onSelectionChange(new Set(checked ? groups.keys() : []))
                      }
                    />
                    <T>Select all</T>
                  </label>
                ) : null}
                <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border">
                  {Array.from(groups, ([id, machines]) => {
                    const checked = chosen.has(id);
                    const Row = selectable ? "label" : "div";
                    return (
                      <li key={id ?? "this-app"} className="flex items-center pe-3">
                        <Row
                          className={cn(
                            "flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-sm",
                            selectable && "cursor-pointer hover:bg-muted/60",
                            !checked && "text-muted-foreground",
                          )}
                        >
                          {selectable ? (
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(next) => {
                                const ids = new Set(chosen);
                                if (next) ids.add(id);
                                else ids.delete(id);
                                onSelectionChange(ids);
                              }}
                            />
                          ) : null}
                          <span className="flex min-w-0 flex-1 flex-col gap-2">
                            {machines.map((row) => (
                              <MachineDetails
                                key={row.environmentId ?? "this-app"}
                                row={row}
                                selected={checked}
                                restarting={
                                  row.environmentId !== null && restarting.has(row.environmentId)
                                }
                              />
                            ))}
                          </span>
                        </Row>
                        {selectable ? (
                          <Button
                            size="compact"
                            variant="outline"
                            aria-label={gt`Update ${{ name: machines.map((row) => row.label).join(", ") }}`}
                            disabled={disabledReason !== null || busy}
                            onClick={() => onConfirm(new Set([id]))}
                          >
                            {updateLabel}
                          </Button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
            {skipped.length > 0 ? (
              <Collapsible>
                <CollapsibleTrigger className="flex items-center gap-1 text-muted-foreground text-xs hover:text-foreground data-panel-open:[&_svg]:rotate-90">
                  <ChevronRightIcon className="size-3.5 transition-transform" aria-hidden />
                  {gt`${plural(
                    { count: skipped.length },
                    {
                      one: part`${{ count: skipped.length }} skipped`,
                      other: part`${{ count: skipped.length }} skipped`,
                    },
                  )}`}
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <div className="grid grid-cols-[minmax(0,max-content)_1fr] gap-x-3 gap-y-0.5 pt-1.5 ps-4.5 text-muted-foreground text-xs">
                    {skipped.map((row) => (
                      <Fragment key={row.environmentId ?? "this-app"}>
                        <span className="max-w-32 min-w-0">
                          <MiddleTruncate value={row.label} />
                        </span>
                        <span className="wrap-anywhere">{row.skipped}</span>
                      </Fragment>
                    ))}
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            ) : null}
            {releaseNotes !== null ? (
              <section aria-label={gt`Update release notes`} className="border-t pt-3">
                {releaseNotes}
              </section>
            ) : null}
          </div>
        </ScrollArea>
      ) : null}
      <AlertDialogFooter>
        {disabledReason !== null ? (
          <p className="self-center text-sm max-sm:order-1 max-sm:text-center sm:flex-1">
            {disabledReason}
          </p>
        ) : running > 0 ? (
          <p className="self-center text-muted-foreground text-sm max-sm:order-1 max-sm:text-center sm:flex-1">
            {stopped === 0
              ? gt`${plural(
                  { count: running },
                  {
                    one: part`${{ count: running }} running thread will be interrupted and can resume after the restart.`,
                    other: part`${{ count: running }} running threads will be interrupted and can resume after the restart.`,
                  },
                )}`
              : continuing === 0
                ? gt`${plural(
                    { count: running },
                    {
                      one: part`${{ count: running }} running thread will be interrupted.`,
                      other: part`${{ count: running }} running threads will be interrupted.`,
                    },
                  )}`
                : `${gt`${plural(
                    { count: running },
                    {
                      one: part`${{ count: running }} running thread will be interrupted.`,
                      other: part`${{ count: running }} running threads will be interrupted.`,
                    },
                  )}`} ${gt`${plural(
                    { count: continuing },
                    {
                      one: part`${{ count: continuing }} can resume after the restart.`,
                      other: part`${{ count: continuing }} can resume after the restart.`,
                    },
                  )}`}`}
          </p>
        ) : null}
        <AlertDialogClose ref={cancelRef} render={<Button variant="outline" disabled={busy} />}>
          <T>Cancel</T>
        </AlertDialogClose>
        <Button
          disabled={disabledReason !== null || busy || (title === undefined && chosen.size === 0)}
          onClick={() => onConfirm(chosen)}
        >
          {confirmLabel ?? batchLabel}
        </Button>
      </AlertDialogFooter>
    </>
  );
}

function MachineDetails({
  row,
  selected,
  restarting,
}: {
  readonly row: UpdateEverythingRow;
  readonly selected: boolean;
  readonly restarting: boolean;
}) {
  const m = useMessages();
  return (
    <span className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
      <span className="min-w-0 flex-1">
        <span className="flex font-medium">
          <span className="sr-only">{row.label}</span>
          <MiddleTruncate value={row.label} aria-hidden />
        </span>
        <span className="block wrap-anywhere text-xs text-muted-foreground">
          {row.app !== null ? (
            m(APP_LABELS[row.app])
          ) : row.skipped === null ? (
            <T>Providers</T>
          ) : (
            <T>Skipped</T>
          )}
          {row.app === "this-app" ? (
            <>
              {" · "}
              {isSanuCodeVersion(APP_VERSION) ? (
                <T>asks before restarting</T>
              ) : (
                <T>restarts last</T>
              )}
            </>
          ) : null}
          {row.providers.length > 0 ? ` · ${row.providers.join(", ")}` : null}
        </span>
      </span>
      {row.environmentId !== null && restarting ? (
        <RunningThreads environmentId={row.environmentId} selected={selected} />
      ) : null}
    </span>
  );
}

function RunningThreads({
  environmentId,
  selected,
}: {
  readonly environmentId: EnvironmentId;
  readonly selected: boolean;
}) {
  const count = useAtomValue(runningThreadCountAtom(environmentId));
  const gt = useGT();
  return count > 0 ? (
    <span
      className={cn("shrink-0 whitespace-nowrap text-xs tabular-nums", selected && "text-warning")}
    >
      {gt`${plural(
        { count: count },
        {
          one: part`${{ count }} running`,
          other: part`${{ count }} running`,
        },
      )}`}
    </span>
  ) : null;
}
