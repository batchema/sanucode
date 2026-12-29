import { useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentChatWorkspace } from "@t3tools/client-runtime/state/chat-workspaces";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { getMessages, msg, useMessages } from "gt-react-native";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { chatWorkspaceEnvironment } from "../../state/chatWorkspaces";

/** A new chat of the workspace, in its folder. */
export function newWorkspaceChatParams(
  workspace: EnvironmentChatWorkspace,
): ReactNavigation.RootParamList["Thread"] {
  return {
    draft: {
      requestId: uuidv4(),
      environmentId: String(workspace.environmentId),
      projectId: String(workspace.projectId),
      worktreePath: workspace.worktreePath,
      workspaceId: String(workspace.id),
    },
  };
}

const quiet = { reportFailure: false } as const;

async function alertFailure(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const m = await getMessages();
  Dialog.alert(
    m(msg("Could not update the workspace")),
    errorDisplayMessage(squashAtomCommandFailure(result), m) ?? undefined,
  );
}

async function renameChatWorkspace({ environmentId, id, name }: EnvironmentChatWorkspace) {
  const m = await getMessages();
  await Dialog.prompt({
    title: m(msg("Rename workspace")),
    initialValue: name,
    confirmText: m(msg("Rename")),
    onConfirm: (entered) => {
      const next = entered.trim();
      if (next === "" || next === name) return;
      const input = { environmentId, input: { id, name: next } };
      void runAtomCommand(appAtomRegistry, chatWorkspaceEnvironment.rename, input, quiet).then(
        alertFailure,
      );
    },
  });
}

/** Its chats go back to being threads. */
async function closeChatWorkspace({ environmentId, id, name }: EnvironmentChatWorkspace) {
  const m = await getMessages();
  await Dialog.confirm({
    title: m(msg`Close ${{ name }}?`),
    message: m(msg("Its chats return to the thread list. The folder and its files stay.")),
    confirmText: m(msg("Close workspace")),
    onConfirm: () => {
      const input = { environmentId, input: { id } };
      void runAtomCommand(appAtomRegistry, chatWorkspaceEnvironment.close, input, quiet).then(
        alertFailure,
      );
    },
  });
}

/** Rename and Close, for a machine whose workspaces this client may change. */
export function useChatWorkspaceMenuItems() {
  const m = useMessages();
  return (workspace: EnvironmentChatWorkspace) =>
    [
      {
        id: "rename",
        title: m(msg("Rename")),
        icon: "pencil",
        onPress: () => void renameChatWorkspace(workspace),
      },
      {
        id: "close",
        title: m(msg("Close workspace")),
        icon: "xmark",
        onPress: () => void closeChatWorkspace(workspace),
      },
    ] satisfies AppBarMenuItem[];
}

export function useOpenNewChatWorkspace() {
  const navigation = useNavigation();
  return () => navigation.navigate("NewChatWorkspace");
}
