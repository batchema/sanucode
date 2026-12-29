import type { EnvironmentChatWorkspace } from "@t3tools/client-runtime/state/chat-workspaces";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";

import { m as mNow, type MessageResolver } from "../../i18n/messages.ts";
import { chatWorkspaceEnvironment } from "../../state/chatWorkspaces.ts";
import { commandError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { alert, confirm, prompt } from "../../ui/uikit.ts";

export const WORKSPACE_ICON = "sidebar.left";

function reportFailure(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  alert(mNow(msg("Could not update the workspace")), commandError(result) ?? "");
}

async function renameWorkspace({ environmentId, id, name }: EnvironmentChatWorkspace) {
  const entered = await prompt({
    title: mNow(msg("Rename workspace")),
    placeholder: name,
    initialValue: name,
    confirmText: mNow(msg("Rename")),
  });
  const next = entered?.trim() ?? "";
  if (next === "" || next === name) return;
  reportFailure(
    await runAtomCommand(
      appAtomRegistry,
      chatWorkspaceEnvironment.rename,
      { environmentId, input: { id, name: next } },
      { reportFailure: false },
    ),
  );
}

/** Its chats go back to being threads. */
async function closeWorkspace({ environmentId, id, name }: EnvironmentChatWorkspace) {
  const confirmed = await confirm({
    title: mNow(msg`Close ${{ name }}?`),
    message: mNow(msg("Its chats return to the thread list. The folder and its files stay.")),
    confirmText: mNow(msg("Close workspace")),
  });
  if (!confirmed) return;
  reportFailure(
    await runAtomCommand(
      appAtomRegistry,
      chatWorkspaceEnvironment.close,
      { environmentId, input: { id } },
      { reportFailure: false },
    ),
  );
}

/** Rename and Close, for a machine whose workspaces this app may change. */
export function workspaceMenuItems(workspace: EnvironmentChatWorkspace, m: MessageResolver) {
  return [
    {
      id: "rename",
      title: m(msg("Rename")),
      icon: "pencil",
      onPress: () => void renameWorkspace(workspace),
    },
    {
      id: "close",
      title: m(msg("Close workspace")),
      icon: "xmark",
      onPress: () => void closeWorkspace(workspace),
    },
  ];
}
