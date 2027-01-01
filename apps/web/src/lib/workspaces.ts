import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  workspaceChats as chatsOf,
  threadWorkspaceAction,
  workspaceInputForThread,
} from "@t3tools/client-runtime/state/chat-workspaces";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ChatWorkspaceId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { getMessages, type M, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { formatEnvironmentQueryError } from "../state/query";
import type { NewThreadHandler } from "../hooks/useHandleNewThread";
import { type PanelWorkspace, useRightPanelStore, workspaceLayoutRef } from "../rightPanelStore";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject } from "../state/entities";
import { chatWorkspaceEnvironment } from "../state/chatWorkspaces";
import { buildThreadRouteParams } from "../threadRoutes";

/** Every thread that is a chat of some workspace, so the thread inbox can leave them out. */
export function workspaceChatKeys(workspaces: Record<string, PanelWorkspace>): ReadonlySet<string> {
  return new Set(Object.values(workspaces).flatMap((workspace) => workspace.chatKeys));
}

export function workspaceChats(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  workspace: PanelWorkspace,
): EnvironmentThreadShell[] {
  return chatsOf(threads, new Set(workspace.chatKeys));
}

async function reportFailure(
  result: AtomCommandResult<unknown, unknown>,
  title = (m: M) => m(msg("Could not update the workspace")),
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const m = await getMessages();
  toastManager.add({
    type: "error",
    title: title(m),
    description: formatEnvironmentQueryError(result.cause, m),
  });
}

const quiet = { reportFailure: false } as const;

export async function renameWorkspace({ environmentId, id }: PanelWorkspace, name: string) {
  const input = { environmentId, input: { id, name } };
  await reportFailure(
    await runAtomCommand(appAtomRegistry, chatWorkspaceEnvironment.rename, input, quiet),
  );
}

/** Its chats go back to being threads. */
export async function closeWorkspace({ environmentId, id, name }: PanelWorkspace) {
  const m = await getMessages();
  const confirmed = await readLocalApi()?.dialogs.confirm(
    [
      m(msg`Close ${{ name }}?`),
      m(msg("Its chats return to the thread list. The folder and its files stay.")),
    ].join("\n"),
  );
  if (confirmed === false) return;
  const input = { environmentId, input: { id } };
  const result = await runAtomCommand(
    appAtomRegistry,
    chatWorkspaceEnvironment.close,
    input,
    quiet,
  );
  if (result._tag === "Success") {
    // A missing entry during sync can be temporary. Only a confirmed close retires the layout.
    const layout = workspaceLayoutRef({ environmentId, id });
    useRightPanelStore.getState().removeThread(layout);
    removeLocalStorageItem(workLayoutKey(layout));
  } else {
    await reportFailure(result);
  }
}

/** What the thread's menu offers: joining its folder's workspace, leaving its own, or nothing. */
export function readThreadWorkspaceAction(thread: EnvironmentThreadShell): "join" | "leave" | null {
  const { environmentId, projectId } = thread;
  const workspaces = appAtomRegistry.get(
    chatWorkspaceEnvironment.environmentWorkspacesAtom(environmentId),
  );
  if (workspaces === null) return null;
  const action = threadWorkspaceAction({
    thread,
    workspaces,
    canManage: appAtomRegistry.get(chatWorkspaceEnvironment.canManageAtom(environmentId)),
    canConvert: appAtomRegistry.get(chatWorkspaceEnvironment.lifecycleAtom(environmentId)),
    project: readProject(scopeProjectRef(environmentId, projectId)),
  });
  return action === null ? null : action.type === "leave" ? "leave" : "join";
}

/**
 * Makes the thread a chat of the workspace that holds its folder, opening one there when none
 * does. The server opens the workspace and adds the thread in one step.
 */
export async function moveThreadToWorkspace(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "worktreePath">,
) {
  const result = await runAtomCommand(
    appAtomRegistry,
    chatWorkspaceEnvironment.create,
    { environmentId: thread.environmentId, input: workspaceInputForThread(thread) },
    quiet,
  );
  if (result._tag !== "Success") {
    await reportFailure(result, (m) => m(msg("Could not move to a workspace")));
    return;
  }
  const m = await getMessages();
  toastManager.add({
    type: "success",
    title: m(msg`Moved to ${{ name: result.value.workspace.name }}`),
  });
}

/** The chat leaves its workspace and shows in the thread list again. */
export async function returnThreadToThreads(ref: ScopedThreadRef) {
  const result = await runAtomCommand(
    appAtomRegistry,
    chatWorkspaceEnvironment.setChat,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, id: null } },
    quiet,
  );
  await reportFailure(result, (m) => m(msg("Could not return the chat to threads")));
}

/**
 * Claims a workspace draft's thread on the server as its first message goes out, so a discarded
 * draft never leaves a row there. A workspace that was closed or moved meanwhile refuses the
 * claim: the message still goes, as an ordinary thread in the same folder.
 */
export async function claimSentWorkspaceChat(
  ref: ScopedThreadRef,
  chatWorkspaceId: ChatWorkspaceId | undefined,
): Promise<Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }> | null> {
  if (chatWorkspaceId === undefined) return null;
  const result = await runAtomCommand(
    appAtomRegistry,
    chatWorkspaceEnvironment.setChat,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, id: chatWorkspaceId } },
    quiet,
  );
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  const refused =
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "ChatWorkspaceError";
  if (!refused) return result;
  const m = await getMessages();
  toastManager.add({
    type: "info",
    title: m(msg("Started as a thread")),
    description: m(msg("Its workspace is no longer open, so this chat is in your thread list.")),
  });
  return null;
}

/** Undoes a claim whose message did not go out, so the restored draft leaves no row behind. */
export function releaseUnsentWorkspaceChat(
  ref: ScopedThreadRef,
  chatWorkspaceId: ChatWorkspaceId | undefined,
) {
  if (chatWorkspaceId === undefined) return;
  void runAtomCommand(
    appAtomRegistry,
    chatWorkspaceEnvironment.setChat,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, id: null } },
    quiet,
  );
}

/** Starts a chat in the workspace's folder that belongs to the workspace. */
export function startWorkspaceChat(
  handleNewThread: NewThreadHandler,
  workspace: PanelWorkspace,
  project: Pick<EnvironmentProject, "workspaceRoot"> | undefined,
  replace = false,
) {
  return handleNewThread(scopeProjectRef(workspace.environmentId, workspace.projectId), {
    envMode: "local",
    worktreePath: workspace.cwd === project?.workspaceRoot ? null : workspace.cwd,
    chatWorkspaceId: workspace.id,
    replace,
  });
}

export const workLayoutKey = (ref: ScopedThreadRef) => "sanucode:work:v1:" + scopedThreadKey(ref);

/** Small screens use the single chat and panel layout. */
export function openWorkspace(input: {
  readonly router: AnyRouter;
  readonly handleNewThread: NewThreadHandler;
  readonly workspace: PanelWorkspace;
  readonly project: Pick<EnvironmentProject, "workspaceRoot"> | undefined;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly replace?: boolean;
}) {
  if (!window.matchMedia("(max-width: 639px)").matches) {
    return input.router.navigate({
      to: "/work/$environmentId/$workspaceId",
      params: { environmentId: input.workspace.environmentId, workspaceId: input.workspace.id },
      replace: input.replace ?? false,
    });
  }
  const latest = workspaceChats(input.threads, input.workspace)[0];
  if (!latest) {
    return startWorkspaceChat(input.handleNewThread, input.workspace, input.project, input.replace);
  }
  return input.router.navigate({
    replace: input.replace ?? false,
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(scopeThreadRef(latest.environmentId, latest.id)),
  });
}
