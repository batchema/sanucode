import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type EnvironmentChatWorkspace,
  workspaceInputForThread,
  threadWorkspaceAction,
} from "@t3tools/client-runtime/state/chat-workspaces";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Atom from "effect/reactivity/Atom";
import { getMessages, type Msg, msg, useMessages } from "gt-react-native";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { chatWorkspaceEnvironment, chatWorkspacesAtom } from "../../state/chatWorkspaces";
import { useProject } from "../../state/entities";
import { CHAT_WORKSPACE_ICON } from "./chatWorkspaceParams";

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

async function alertFailure(
  result: AtomCommandResult<unknown, unknown>,
  title: string | Msg = msg("Could not update the workspace"),
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const m = await getMessages();
  Dialog.alert(m(title), errorDisplayMessage(squashAtomCommandFailure(result), m) ?? undefined);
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
export async function closeChatWorkspace({ environmentId, id, name }: EnvironmentChatWorkspace) {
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

type ThreadWorkspaceActionId = "move-to-workspace" | "return-to-threads";

const RETURNS = Symbol("returns");
const NEW = Symbol("new");
const NO_LIFECYCLE_ATOM = Atom.make(false);

/**
 * Move to workspace for a thread of the inbox, Return to threads for a chat of a workspace.
 * Null where this client may not change the machine's workspaces.
 */
export function useThreadWorkspaceAction(thread: EnvironmentThreadShell | null) {
  const m = useMessages();
  const environmentId = thread?.environmentId ?? null;
  const canManage = useAtomValue(
    chatWorkspaceEnvironment.manageableEnvironmentIdsAtom,
    (ids) => environmentId !== null && ids.has(environmentId),
  );
  // Older machines can take a chat out of a workspace, but not make one from a thread.
  const canConvert = useAtomValue(
    environmentId === null
      ? NO_LIFECYCLE_ATOM
      : chatWorkspaceEnvironment.lifecycleAtom(environmentId),
  );
  const project = useProject(
    thread ? { environmentId: thread.environmentId, projectId: thread.projectId } : null,
  );
  // Select a primitive so a row only rerenders when its menu changes.
  const place = useAtomValue(chatWorkspacesAtom, (workspaces) => {
    if (!thread) return null;
    const action = threadWorkspaceAction({ thread, workspaces, canManage, canConvert, project });
    if (!action) return null;
    if (action.type === "leave") return RETURNS;
    return action.type === "join" ? action.workspace.name : NEW;
  });
  if (place === null) return null;
  if (place === RETURNS) {
    return {
      id: "return-to-threads" as ThreadWorkspaceActionId,
      title: m(msg("Return to threads")),
      icon: "arrow.uturn.backward" as const,
    };
  }
  return {
    id: "move-to-workspace" as ThreadWorkspaceActionId,
    title: place === NEW ? m(msg("Move to workspace")) : m(msg`Move to ${{ name: place }}`),
    icon: CHAT_WORKSPACE_ICON,
  };
}

export function runThreadWorkspaceAction(
  thread: EnvironmentThreadShell,
  id: ThreadWorkspaceActionId,
) {
  if (id === "return-to-threads") returnChatToThreads(thread);
  else moveThreadToWorkspace(thread);
}

/** Back to the thread list, out of its workspace. The folder stays. */
export function returnChatToThreads({ environmentId, id }: EnvironmentThreadShell) {
  const input = { environmentId, input: { threadId: id, id: null } };
  void runAtomCommand(appAtomRegistry, chatWorkspaceEnvironment.setChat, input, quiet).then(
    (result) => alertFailure(result, msg("Could not return the chat to threads")),
  );
}

/** Into the workspace over the thread's folder, or a new one the machine opens there with it. */
function moveThreadToWorkspace(thread: EnvironmentThreadShell) {
  const { environmentId } = thread;
  const input = { environmentId, input: workspaceInputForThread(thread) };
  void runAtomCommand(appAtomRegistry, chatWorkspaceEnvironment.create, input, quiet).then(
    (result) => alertFailure(result, msg("Could not move to a workspace")),
  );
}
