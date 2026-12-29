import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AnyRouter } from "@tanstack/react-router";

import { buildThreadRouteParams } from "../threadRoutes";
import type { NewThreadHandler } from "../hooks/useHandleNewThread";
import type { PanelWorkspace } from "../rightPanelStore";

/** Every thread that is a chat of some workspace, so the thread inbox can leave them out. */
export function workspaceChatKeys(workspaces: Record<string, PanelWorkspace>): ReadonlySet<string> {
  return new Set(Object.values(workspaces).flatMap((workspace) => workspace.chatKeys));
}

/** The workspace's chats, latest first, without archived ones. */
export function workspaceChats(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  workspace: PanelWorkspace,
): EnvironmentThreadShell[] {
  return threads
    .filter(
      (thread) =>
        thread.archivedAt === null &&
        workspace.chatKeys.includes(
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        ),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

/** Starts a chat in the workspace's folder that belongs to the workspace. */
export function startWorkspaceChat(
  handleNewThread: NewThreadHandler,
  checkout: string,
  workspace: PanelWorkspace,
  project: Pick<EnvironmentProject, "workspaceRoot"> | undefined,
) {
  return handleNewThread(scopeProjectRef(workspace.environmentId, workspace.projectId), {
    envMode: "local",
    worktreePath: workspace.cwd === project?.workspaceRoot ? null : workspace.cwd,
    workspace: checkout,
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
}) {
  const latest = workspaceChats(input.threads, input.workspace)[0];
  if (!latest) {
    return startWorkspaceChat(
      input.handleNewThread,
      input.checkout,
      input.workspace,
      input.project,
    );
  }
  return input.router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(scopeThreadRef(latest.environmentId, latest.id)),
  });
}
