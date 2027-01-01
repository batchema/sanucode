import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentChatWorkspace,
  workspaceInputForThread,
  threadWorkspaceAction,
} from "@t3tools/client-runtime/state/chat-workspaces";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { type Msg, msg } from "gt-i18n";

import { m as mNow, type MessageResolver } from "../../i18n/messages.ts";
import { chatWorkspaceEnvironment } from "../../state/chatWorkspaces.ts";
import { commandError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentProjects, projectAtomOrNone } from "../../state/threads.ts";
import { alert, confirm, prompt } from "../../ui/uikit.ts";

export const WORKSPACE_ICON = "sidebar.left";

function reportFailure(
  result: AtomCommandResult<unknown, unknown>,
  title: string | Msg = msg("Could not update the workspace"),
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  alert(mNow(title), commandError(result) ?? "");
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
export async function closeWorkspace({ environmentId, id, name }: EnvironmentChatWorkspace) {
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

type ThreadWorkspaceAction = NonNullable<ReturnType<typeof threadWorkspaceAction>>;

/** The thread's Move to workspace or Return to threads, read once, as a row's menu opens. */
export function readThreadWorkspaceAction(thread: EnvironmentThreadShell) {
  const { environmentId } = thread;
  return threadWorkspaceAction({
    thread,
    workspaces: appAtomRegistry.get(chatWorkspaceEnvironment.workspacesAtom),
    canManage: appAtomRegistry.get(chatWorkspaceEnvironment.canManageAtom(environmentId)),
    canConvert: appAtomRegistry.get(chatWorkspaceEnvironment.lifecycleAtom(environmentId)),
    project: appAtomRegistry.get(
      environmentProjects.projectAtom({ environmentId, projectId: thread.projectId }),
    ),
  });
}

const NO_FLAG = Atom.make(false);
const NO_PROJECT = Atom.make<EnvironmentProject | null>(null);
const flagOf = (
  family: (environmentId: EnvironmentId) => Atom.Atom<boolean>,
  environmentId: EnvironmentId | null,
) => (environmentId === null ? NO_FLAG : family(environmentId));

export function useThreadWorkspaceAction(thread: EnvironmentThreadShell | null) {
  const environmentId = thread?.environmentId ?? null;
  const workspaces = useAtomValue(chatWorkspaceEnvironment.workspacesAtom);
  const canManage = useAtomValue(flagOf(chatWorkspaceEnvironment.canManageAtom, environmentId));
  const canConvert = useAtomValue(flagOf(chatWorkspaceEnvironment.lifecycleAtom, environmentId));
  const project = useAtomValue(
    environmentId === null ? NO_PROJECT : projectAtomOrNone(environmentId, thread?.projectId),
  );
  return thread === null
    ? null
    : threadWorkspaceAction({ thread, workspaces, canManage, canConvert, project });
}

export function threadWorkspaceMenuEntry(action: ThreadWorkspaceAction, m: MessageResolver) {
  switch (action.type) {
    case "leave":
      return { title: m(msg("Return to threads")), icon: "arrow.uturn.backward" };
    case "join":
      return { title: m(msg`Move to ${{ name: action.workspace.name }}`), icon: WORKSPACE_ICON };
    case "create":
      return { title: m(msg("Move to workspace")), icon: WORKSPACE_ICON };
  }
}

export function runThreadWorkspaceAction(
  thread: EnvironmentThreadShell,
  action: ThreadWorkspaceAction,
) {
  if (action.type === "leave") void returnChatToThreads(thread);
  else void moveThreadToWorkspace(thread);
}

/** Back to the thread list, out of its workspace. The folder stays. */
export async function returnChatToThreads({ environmentId, id }: EnvironmentThreadShell) {
  reportFailure(
    await runAtomCommand(
      appAtomRegistry,
      chatWorkspaceEnvironment.setChat,
      { environmentId, input: { threadId: id, id: null } },
      { reportFailure: false },
    ),
    msg("Could not return the chat to threads"),
  );
}

/** Into the workspace over the thread's folder, or a new one the machine opens there with it. */
async function moveThreadToWorkspace(thread: EnvironmentThreadShell) {
  const { environmentId } = thread;
  const result = await runAtomCommand(
    appAtomRegistry,
    chatWorkspaceEnvironment.create,
    { environmentId, input: workspaceInputForThread(thread) },
    { reportFailure: false },
  );
  reportFailure(result, msg("Could not move to a workspace"));
}
