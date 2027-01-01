import type {
  ChatWorkspaceId,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type ChatWorkspace,
  type ChatWorkspaceCreateInput,
  ChatWorkspaceListResult,
  type ChatWorkspaceWorktree,
} from "@t3tools/contracts/chatWorkspace";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import { sanitizeNewRefName } from "@t3tools/shared/git";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { persistQuery } from "./queryPersistence.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import { isThreadWorking } from "./threadInbox.ts";

export interface EnvironmentChatWorkspace extends ChatWorkspace {
  readonly environmentId: EnvironmentId;
}

const threadKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
  `${environmentId}:${threadId}`;

/** Every thread that is a chat of some workspace, by scoped key, so the inbox can leave them out. */
export function workspaceChatKeys(
  workspaces: ReadonlyArray<EnvironmentChatWorkspace>,
): ReadonlySet<string> {
  return new Set(
    workspaces.flatMap(({ environmentId, threadIds }) =>
      threadIds.map((threadId) => threadKey(environmentId, threadId)),
    ),
  );
}

export function workspaceOfThread(
  workspaces: ReadonlyArray<EnvironmentChatWorkspace>,
  ref: ScopedThreadRef,
): EnvironmentChatWorkspace | null {
  return (
    workspaces.find(
      (workspace) =>
        workspace.environmentId === ref.environmentId && workspace.threadIds.includes(ref.threadId),
    ) ?? null
  );
}

/** The threads of `threads` that are chats in `chatKeys`, latest first, without archived ones. */
export function workspaceChats<T extends EnvironmentThreadShell>(
  threads: ReadonlyArray<T>,
  chatKeys: ReadonlySet<string>,
): T[] {
  return threads
    .filter(
      (thread) =>
        thread.archivedAt === null && chatKeys.has(threadKey(thread.environmentId, thread.id)),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

/** How many chats wait for the user, and whether any works on its own. */
export function workspaceActivity(chats: ReadonlyArray<EnvironmentThreadShell>): {
  readonly waiting: number;
  readonly working: boolean;
} {
  return {
    waiting: chats.filter((chat) => chat.hasPendingApprovals || chat.hasPendingUserInput).length,
    working: chats.some((chat) => isThreadWorking(chat)),
  };
}

/** The workspace that holds a folder: a project's own with a null path, or a worktree. */
export function workspaceOfFolder(
  workspaces: ReadonlyArray<EnvironmentChatWorkspace>,
  folder: Pick<EnvironmentChatWorkspace, "environmentId" | "projectId" | "worktreePath">,
): EnvironmentChatWorkspace | null {
  return (
    workspaces.find(
      (workspace) =>
        workspace.environmentId === folder.environmentId &&
        workspace.projectId === folder.projectId &&
        workspace.worktreePath === folder.worktreePath,
    ) ?? null
  );
}

/** What a thread's menu offers: leaving its workspace, or joining or opening its folder's. */
export function threadWorkspaceAction(input: {
  readonly thread: EnvironmentThreadShell;
  readonly workspaces: ReadonlyArray<EnvironmentChatWorkspace>;
  readonly canManage: boolean;
  /** Older machines can take a chat out of a workspace, but not make one from a thread. */
  readonly canConvert: boolean;
  readonly project: EnvironmentProject | null;
}) {
  const { thread, workspaces } = input;
  if (!input.canManage || thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) {
    return null;
  }
  const own = workspaceOfThread(workspaces, {
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  if (own) return { type: "leave" as const, workspace: own };
  if (!input.canConvert || input.project === null || input.project.isScratch) return null;
  const joined = workspaceOfFolder(workspaces, thread);
  return joined ? { type: "join" as const, workspace: joined } : { type: "create" as const };
}

export interface NewWorkspaceForm {
  readonly name: string;
  readonly folder: "project" | "worktree" | "existing_worktree";
  /** For a new worktree: the branch it starts from, and the one it creates. */
  readonly baseBranch: string;
  readonly newBranch: string;
  readonly startFromOrigin: boolean;
  /** For an existing worktree: the one picked. */
  readonly existingWorktree?: Pick<ChatWorkspaceWorktree, "worktreePath" | "refName"> | null;
}

const folderName = (path: string) => path.split(/[\\/]/).findLast((part) => part !== "") ?? "";

export function worktreeLabel(path: string, refName: string | null): string {
  return refName ?? (folderName(path) || path);
}

/** The name a workspace gets when the user leaves the field empty. */
export function suggestedWorkspaceName(
  form: Pick<NewWorkspaceForm, "folder" | "newBranch" | "existingWorktree">,
  project: { readonly title: string },
): string {
  if (form.folder === "existing_worktree" && form.existingWorktree) {
    const { refName, worktreePath } = form.existingWorktree;
    return refName || folderName(worktreePath) || project.title;
  }
  const branch = sanitizeNewRefName(form.newBranch);
  return form.folder === "worktree" && branch !== "" ? branch : project.title;
}

/** The request the form makes, or null while it is incomplete. */
export function newWorkspaceInput(
  form: NewWorkspaceForm,
  project: { readonly id: ProjectId; readonly title: string },
): ChatWorkspaceCreateInput | null {
  const name = form.name.trim() || suggestedWorkspaceName(form, project);
  switch (form.folder) {
    case "project":
      return { projectId: project.id, name, folder: { type: "project" } };
    case "existing_worktree":
      return form.existingWorktree
        ? {
            projectId: project.id,
            name,
            folder: {
              type: "existing_worktree",
              worktreePath: form.existingWorktree.worktreePath,
            },
          }
        : null;
    case "worktree": {
      const branch = sanitizeNewRefName(form.newBranch);
      if (form.baseBranch === "" || branch === "") return null;
      return {
        projectId: project.id,
        name,
        folder: {
          type: "worktree",
          branch,
          baseRef: form.baseBranch,
          startFromOrigin: form.startFromOrigin,
        },
      };
    }
  }
}

/**
 * Turns a thread into a workspace in its own folder, with the thread as its first chat. Needs
 * `lifecycleAtom`: older servers ignore `threadId`. The name defaults to the thread's title.
 */
export function workspaceInputForThread(
  thread: Pick<EnvironmentThreadShell, "id" | "projectId" | "worktreePath">,
  name?: string,
): ChatWorkspaceCreateInput {
  return {
    projectId: thread.projectId,
    ...(name?.trim() ? { name: name.trim() } : {}),
    folder:
      thread.worktreePath === null
        ? { type: "project" }
        : { type: "existing_worktree", worktreePath: thread.worktreePath },
    threadId: thread.id,
  };
}

const supportsChatWorkspaces = (config: ServerConfig | null | undefined): boolean =>
  config?.environment.capabilities.chatWorkspaces === true;

const supportsLifecycle = (config: ServerConfig | null | undefined): boolean =>
  supportsChatWorkspaces(config) &&
  config?.environment.capabilities.chatWorkspaceLifecycle === true;

/** Moves each pending chat to where the user just put it, until the server's list says so too. */
export function withPendingChats<T extends ChatWorkspace>(
  workspaces: ReadonlyArray<T>,
  pending: ReadonlyMap<ThreadId, ChatWorkspaceId | null>,
): ReadonlyArray<T> {
  if (pending.size === 0) return workspaces;
  return workspaces.map((workspace) => {
    const kept = workspace.threadIds.filter(
      (threadId) => !pending.has(threadId) || pending.get(threadId) === workspace.id,
    );
    const added = [...pending].flatMap(([threadId, id]) =>
      id === workspace.id && !kept.includes(threadId) ? [threadId] : [],
    );
    return added.length === 0 && kept.length === workspace.threadIds.length
      ? workspace
      : { ...workspace, threadIds: [...kept, ...added] };
  });
}

const listsChat = (
  { workspaces }: ChatWorkspaceListResult,
  threadId: ThreadId,
  id: ChatWorkspaceId | null,
) => (workspaces.find((entry) => entry.threadIds.includes(threadId))?.id ?? null) === id;

const listPersistence = persistQuery(ChatWorkspaceListResult);
const LIST_CACHE_KEY = "chat-workspaces";
const NO_PENDING: ReadonlyMap<ThreadId, ChatWorkspaceId | null> = new Map();

export function createChatWorkspaceAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
  options: {
    readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
    readonly serverConfigValueAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ServerConfig | null>;
  },
) {
  const live = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:chat-workspaces:live",
    tag: WS_METHODS.chatWorkspacesSubscribe,
    // The last list shows until the machine answers, so its chats never flash in the inbox.
    transform: (stream) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const { target } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const cached = yield* listPersistence.load(target.environmentId, LIST_CACHE_KEY);
          return Stream.concat(
            Option.isSome(cached) ? Stream.succeed(cached.value) : Stream.empty,
            stream.pipe(
              Stream.tap((list) =>
                listPersistence.save(target.environmentId, LIST_CACHE_KEY, list),
              ),
            ),
          );
        }),
      ),
  });
  const pendingAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(NO_PENDING).pipe(
      Atom.keepAlive,
      Atom.withLabel(`environment-data:chat-workspaces:pending:${environmentId}`),
    ),
  );
  const setPending = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    change: (pending: Map<ThreadId, ChatWorkspaceId | null>) => void,
  ) => {
    const pending = new Map(registry.get(pendingAtom(environmentId)));
    change(pending);
    registry.set(pendingAtom(environmentId), pending);
  };

  /** Null until the machine's list, live or cached, is known. Empty where it has no workspaces. */
  const environmentWorkspacesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyArray<EnvironmentChatWorkspace> | null => {
      const config = get(options.serverConfigValueAtom(environmentId));
      if (config === null) return null;
      if (!supportsChatWorkspaces(config)) return [];
      const list = Option.getOrNull(AsyncResult.value(get(live({ environmentId, input: {} }))));
      if (list === null) return null;
      return withPendingChats(list.workspaces, get(pendingAtom(environmentId))).map(
        (workspace) => ({ ...workspace, environmentId }),
      );
    }).pipe(Atom.withLabel(`environment-data:chat-workspaces:${environmentId}`)),
  );

  /** Every enabled machine's workspaces, oldest first. */
  const workspacesAtom = Atom.make((get): ReadonlyArray<EnvironmentChatWorkspace> =>
    [...enabledEnvironmentIds(get(options.catalogValueAtom))]
      .flatMap((environmentId) => get(environmentWorkspacesAtom(environmentId)) ?? [])
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
  ).pipe(Atom.withLabel("environment-data:chat-workspaces"));

  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const create = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:chat-workspaces:create",
    tag: WS_METHODS.chatWorkspacesCreate,
    scheduler,
    concurrency,
    // A converted thread leaves the inbox and shows in its workspace in the same update.
    onSuccess: ({ environmentId, input }, registry, { workspace }) =>
      input.threadId === undefined
        ? Effect.void
        : AtomRegistry.toStream(registry, live({ environmentId, input: {} })).pipe(
            Stream.filter((result) =>
              Option.exists(AsyncResult.value(result), (list) =>
                listsChat(list, input.threadId!, workspace.id),
              ),
            ),
            Stream.runHead,
            Effect.timeoutOption("5 seconds"),
            Effect.asVoid,
          ),
  });
  /** Whether this client may add and change workspaces on the machine. */
  const canManageAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        supportsChatWorkspaces(get(options.serverConfigValueAtom(environmentId))) &&
        get(create.permissionAtom(environmentId)),
    ).pipe(Atom.withLabel(`environment-data:chat-workspaces:can-manage:${environmentId}`)),
  );
  return {
    environmentWorkspacesAtom,
    workspacesAtom,
    canManageAtom,
    /**
     * Whether the machine turns a thread into a workspace, lists its existing worktrees, and
     * answers vcs.checkRemoveWorktree. Changing anything still needs `canManageAtom`.
     */
    lifecycleAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => supportsLifecycle(get(options.serverConfigValueAtom(environmentId)))).pipe(
        Atom.withLabel(`environment-data:chat-workspaces:lifecycle:${environmentId}`),
      ),
    ),
    /** A project's worktrees an existing-worktree workspace can open in, read fresh each time. */
    worktrees: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:chat-workspaces:worktrees",
      tag: WS_METHODS.chatWorkspacesListWorktrees,
      staleTimeMs: 0,
    }),
    /** The enabled machines `canManageAtom` holds for. */
    manageableEnvironmentIdsAtom: Atom.make(
      (get): ReadonlySet<EnvironmentId> =>
        new Set(
          [...enabledEnvironmentIds(get(options.catalogValueAtom))].filter((id) =>
            get(canManageAtom(id)),
          ),
        ),
    ).pipe(Atom.withLabel("environment-data:chat-workspaces:manageable")),
    create,
    rename: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:chat-workspaces:rename",
      tag: WS_METHODS.chatWorkspacesRename,
      scheduler,
      concurrency,
    }),
    close: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:chat-workspaces:close",
      tag: WS_METHODS.chatWorkspacesClose,
      scheduler,
      concurrency,
    }),
    setChat: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:chat-workspaces:set-chat",
      tag: WS_METHODS.chatWorkspacesSetChat,
      scheduler,
      concurrency,
      onStart: ({ environmentId, input }, registry) =>
        setPending(registry, environmentId, (pending) => pending.set(input.threadId, input.id)),
      onSettled: Effect.fnUntraced(function* ({ environmentId, input }, registry, exit) {
        if (Exit.isSuccess(exit)) {
          yield* AtomRegistry.toStream(registry, live({ environmentId, input: {} })).pipe(
            Stream.filter((result) =>
              Option.exists(AsyncResult.value(result), (list) =>
                listsChat(list, input.threadId, input.id),
              ),
            ),
            Stream.runHead,
            Effect.timeoutOption("5 seconds"),
          );
        }
        setPending(registry, environmentId, (pending) => {
          if (pending.get(input.threadId) === input.id) pending.delete(input.threadId);
        });
      }),
    }),
  };
}
