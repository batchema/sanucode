import { useAtomValue } from "@effect/atom-react";
import {
  createChatWorkspaceAtoms,
  type EnvironmentChatWorkspace,
  withPendingChats,
  workspaceActivity,
  workspaceChatKeys,
  workspaceChats,
  workspaceOfThread,
} from "@t3tools/client-runtime/state/chat-workspaces";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { type ChatWorkspaceId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import { useProject } from "./entities";
import type { PendingNewTask } from "./pending-new-tasks-model";
import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";
import { flattenQueuedThreadMessages, threadOutboxManager } from "./thread-outbox";
import { steadyNavigationThreadShellsAtom } from "./threads";
import { useLaunchingThreads } from "./use-pending-new-tasks";
import { vcsEnvironment } from "./vcs";

export const chatWorkspaceEnvironment = createChatWorkspaceAtoms(connectionAtomRuntime, {
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

export function useCanCreateChatWorkspace() {
  return useAtomValue(chatWorkspaceEnvironment.manageableEnvironmentIdsAtom, (ids) => ids.size > 0);
}

/** Every machine's workspaces, also holding the chats this device has yet to send. */
export const chatWorkspacesAtom = Atom.make((get) => {
  const queued = flattenQueuedThreadMessages(
    get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
  ).flatMap(({ threadId, creation }) =>
    creation?.workspaceId === undefined ? [] : [[threadId, creation.workspaceId] as const],
  );
  return withPendingChats(get(chatWorkspaceEnvironment.workspacesAtom), new Map(queued));
}).pipe(Atom.withLabel("mobile:chat-workspaces"));

const chatKeysAtom = Atom.map(chatWorkspacesAtom, workspaceChatKeys).pipe(
  Atom.withLabel("mobile:workspace-chat-keys"),
);

const NO_WORKSPACES_ATOM = Atom.make<ReadonlyArray<EnvironmentChatWorkspace> | null>([]);

/**
 * The workspace of a route, with its project and folder. The workspace and the folder are null
 * once it is closed, and undefined while they are not known yet.
 */
export function useChatWorkspace(
  ref: { readonly environmentId: string; readonly workspaceId: string } | null,
) {
  const known = useAtomValue(
    ref === null
      ? NO_WORKSPACES_ATOM
      : chatWorkspaceEnvironment.environmentWorkspacesAtom(EnvironmentId.make(ref.environmentId)),
    (workspaces) => workspaces !== null,
  );
  const workspace =
    useAtomValue(chatWorkspacesAtom).find(
      (entry) => entry.environmentId === ref?.environmentId && entry.id === ref.workspaceId,
    ) ?? (known ? null : undefined);
  const project = useProject(
    workspace ? { environmentId: workspace.environmentId, projectId: workspace.projectId } : null,
  );
  const folder =
    workspace === null ? null : (workspace?.worktreePath ?? project?.workspaceRoot ?? undefined);
  return { workspace, project, folder };
}

export function useWorkspaceOfThread(ref: ScopedThreadRef | null): EnvironmentChatWorkspace | null {
  const workspaces = useAtomValue(chatWorkspacesAtom);
  return ref === null ? null : workspaceOfThread(workspaces, ref);
}

/** The workspace's chats, latest first, with those this device is starting. */
export function useWorkspaceChats(workspace: EnvironmentChatWorkspace | null) {
  const threads = useLaunchingThreads(useAtomValue(steadyNavigationThreadShellsAtom));
  return workspaceChats(threads, workspaceChatKeys(workspace === null ? [] : [workspace]));
}

const chatShellsByKeyAtom = Atom.make((get) => {
  const chatKeys = get(chatKeysAtom);
  const chats = new Map<string, EnvironmentThreadShell>();
  if (chatKeys.size === 0) return chats;
  for (const thread of get(steadyNavigationThreadShellsAtom)) {
    const key = scopedThreadKey(thread.environmentId, thread.id);
    if (thread.archivedAt === null && chatKeys.has(key)) chats.set(key, thread);
  }
  return chats;
}).pipe(Atom.withLabel("mobile:workspace-chat-shells"));

/** How many of a workspace's chats wait for the user, and whether any works. */
export const chatWorkspaceActivityAtom = Atom.family((workspaceId: ChatWorkspaceId) =>
  Atom.make((get) => {
    const chats = get(chatShellsByKeyAtom);
    const workspaces = get(chatWorkspacesAtom).filter(({ id }) => id === workspaceId);
    return workspaceActivity(
      [...workspaceChatKeys(workspaces)].flatMap((key) => chats.get(key) ?? []),
    );
  }).pipe(
    Atom.withEquality<ReturnType<typeof workspaceActivity>>(
      (left, right) => left.waiting === right.waiting && left.working === right.working,
    ),
    Atom.withLabel(`mobile:workspace-activity:${workspaceId}`),
  ),
);

/** "project · branch", or the project alone where the folder has no branch. */
export function useChatWorkspacePlace(
  environmentId: EnvironmentId,
  folder: string | null,
  projectName: string,
) {
  const status = useEnvironmentQuery(
    folder === null ? null : vcsEnvironment.status({ environmentId, input: { cwd: folder } }),
  );
  return [projectName, status.data?.refName].filter(Boolean).join(" · ");
}

/** Resolves once this client lists the workspace, or after a while without it. */
export function chatWorkspaceListed(environmentId: EnvironmentId, id: ChatWorkspaceId) {
  return new Promise<void>((resolve) => {
    const settle = () => {
      clearTimeout(timer);
      // The first call can come before `subscribe` returns.
      queueMicrotask(() => unsubscribe());
      resolve();
    };
    const timer = setTimeout(settle, 5_000);
    const unsubscribe = appAtomRegistry.subscribe(
      chatWorkspaceEnvironment.environmentWorkspacesAtom(environmentId),
      (workspaces) => {
        if (workspaces?.some((workspace) => workspace.id === id)) settle();
      },
      { immediate: true },
    );
  });
}

/** The workspace an unsent chat goes to, when it was started in one. */
export function pendingTaskWorkspaceId(task: PendingNewTask): ChatWorkspaceId | undefined {
  return task.kind === "pending"
    ? task.creation.workspaceId
    : task.draft.workspaceSelection?.workspaceId;
}

const withoutChats = (
  threads: ReadonlyArray<EnvironmentThreadShell>,
  chatKeys: ReadonlySet<string>,
) =>
  chatKeys.size === 0
    ? threads
    : threads.filter((thread) => !chatKeys.has(scopedThreadKey(thread.environmentId, thread.id)));

/** The rows of the thread inbox, which leaves out the chats of workspaces. */
export const inboxThreadShellsAtom = Atom.make((get) =>
  withoutChats(get(steadyNavigationThreadShellsAtom), get(chatKeysAtom)),
).pipe(Atom.withLabel("mobile:inbox-thread-shells"));

/** The same for rows that also hold unsent tasks. A closed workspace's return to the inbox. */
export function useInboxRows(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  pendingTasks: ReadonlyArray<PendingNewTask>,
) {
  const chatKeys = useAtomValue(chatKeysAtom);
  const workspaces = useAtomValue(chatWorkspacesAtom);
  const openIds = new Set(workspaces.map(({ id }) => id));
  return {
    threads: withoutChats(threads, chatKeys),
    pendingTasks: pendingTasks.filter((task) => {
      const id = pendingTaskWorkspaceId(task);
      return id === undefined || !openIds.has(id);
    }),
  };
}
