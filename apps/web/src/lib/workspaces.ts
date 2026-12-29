import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { workspaceChats as chatsOf } from "@t3tools/client-runtime/state/chat-workspaces";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { formatEnvironmentQueryError } from "../state/query";
import type { NewThreadHandler } from "../hooks/useHandleNewThread";
import {
  type PanelWorkspace,
  selectWorkspaceOfThread,
  useRightPanelStore,
} from "../rightPanelStore";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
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

async function reportFailure(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const m = await getMessages();
  toastManager.add({
    type: "error",
    title: m(msg("Could not update the workspace")),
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
  await reportFailure(
    await runAtomCommand(appAtomRegistry, chatWorkspaceEnvironment.close, input, quiet),
  );
}

/** Makes the thread a chat of the workspace at `checkout`, or of none, here at once. */
export function claimForWorkspace(ref: ScopedThreadRef, checkout: string | undefined) {
  const store = useRightPanelStore.getState();
  const owner = selectWorkspaceOfThread(store.workspacesByCheckout, scopedThreadKey(ref));
  if (owner?.checkout === checkout) return;
  const workspace = checkout === undefined ? undefined : store.workspacesByCheckout[checkout];
  if (owner) store.releaseWorkspaceChat(ref);
  if (checkout !== undefined) store.addWorkspaceChat(checkout, ref);
  void runAtomCommand(
    appAtomRegistry,
    chatWorkspaceEnvironment.setChat,
    {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, id: workspace?.id ?? null },
    },
    quiet,
  ).then(reportFailure);
}

/** Starts a chat in the workspace's folder that belongs to the workspace. */
export function startWorkspaceChat(
  handleNewThread: NewThreadHandler,
  checkout: string,
  workspace: PanelWorkspace,
  project: Pick<EnvironmentProject, "workspaceRoot"> | undefined,
  replace = false,
) {
  return handleNewThread(scopeProjectRef(workspace.environmentId, workspace.projectId), {
    envMode: "local",
    worktreePath: workspace.cwd === project?.workspaceRoot ? null : workspace.cwd,
    workspace: checkout,
    replace,
  });
}

/** Opens the workspace on its latest chat, or on a new one when it has none. */
export function openWorkspace(input: {
  readonly router: AnyRouter;
  readonly handleNewThread: NewThreadHandler;
  readonly checkout: string;
  readonly workspace: PanelWorkspace;
  readonly project: Pick<EnvironmentProject, "workspaceRoot"> | undefined;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly replace?: boolean;
}) {
  const latest = workspaceChats(input.threads, input.workspace)[0];
  if (!latest) {
    return startWorkspaceChat(
      input.handleNewThread,
      input.checkout,
      input.workspace,
      input.project,
      input.replace,
    );
  }
  return input.router.navigate({
    replace: input.replace ?? false,
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(scopeThreadRef(latest.environmentId, latest.id)),
  });
}
