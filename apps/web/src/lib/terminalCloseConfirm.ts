import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, msg } from "gt-react";

import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { terminalEnvironment } from "~/state/terminal";
import { requestConfirmDialog } from "~/confirmDialog";

const pendingConfirmations = new Map<Window, number>();

/** Whether a terminal-close action is checking activity or waiting for confirmation. */
export function isTerminalCloseConfirmPending(view: Window): boolean {
  return pendingConfirmations.has(view);
}

export async function confirmTerminalClose(
  threadRef: ScopedThreadRef,
  terminalIds: readonly string[],
  view: Window,
): Promise<boolean> {
  pendingConfirmations.set(view, (pendingConfirmations.get(view) ?? 0) + 1);
  try {
    let shouldConfirm = true;
    try {
      await ensureClientSettingsHydrated();
      shouldConfirm = getClientSettings().confirmTerminalClose;
    } catch {
      // If saved settings cannot be read, keep the destructive confirmation.
    }
    if (view.closed) return false;
    if (!shouldConfirm) return true;
    const needsConfirmation = await terminalEnvironment.shouldConfirmClose(
      appAtomRegistry,
      threadRef,
      terminalIds,
    );
    if (view.closed) return false;
    if (!needsConfirmation) return true;
    const m = await getMessages();
    const message =
      terminalIds.length === 1
        ? [m(msg("Delete this terminal?")), m(msg("A process is still running in this terminal."))]
        : [
            m(msg("Delete these terminals?")),
            m(msg("A process is still running in at least one of these terminals.")),
          ];
    return (
      (await requestConfirmDialog(
        message.join("\n"),
        { variant: "destructive", confirmLabel: m(msg("Delete")) },
        view,
      )) ?? false
    );
  } catch {
    return false;
  } finally {
    const remaining = pendingConfirmations.get(view)! - 1;
    if (remaining === 0) pendingConfirmations.delete(view);
    else pendingConfirmations.set(view, remaining);
  }
}
