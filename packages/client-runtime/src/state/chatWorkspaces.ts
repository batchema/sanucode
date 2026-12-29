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
} from "@t3tools/contracts/chatWorkspace";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
import type { EnvironmentThreadShell } from "./models.ts";
import { persistQuery } from "./queryPersistence.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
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

export interface NewWorkspaceForm {
  readonly name: string;
  readonly folder: "project" | "worktree";
  /** For a new worktree: the branch it starts from, and the one it creates. */
  readonly baseBranch: string;
  readonly newBranch: string;
  readonly startFromOrigin: boolean;
}

/** The name a workspace gets when the user leaves the field empty. */
export function suggestedWorkspaceName(
  form: Pick<NewWorkspaceForm, "folder" | "newBranch">,
  project: { readonly title: string },
): string {
  const branch = sanitizeNewRefName(form.newBranch);
  return form.folder === "worktree" && branch !== "" ? branch : project.title;
}

/** The request the form makes, or null while it is incomplete. */
export function newWorkspaceInput(
  form: NewWorkspaceForm,
  project: { readonly id: ProjectId; readonly title: string },
): ChatWorkspaceCreateInput | null {
  const branch = sanitizeNewRefName(form.newBranch);
  if (form.folder === "worktree" && (form.baseBranch === "" || branch === "")) return null;
  return {
    projectId: project.id,
    name: form.name.trim() || suggestedWorkspaceName(form, project),
    folder:
      form.folder === "project"
        ? { type: "project" }
        : {
            type: "worktree",
            branch,
            baseRef: form.baseBranch,
            startFromOrigin: form.startFromOrigin,
          },
  };
}

const supportsChatWorkspaces = (config: ServerConfig | null | undefined): boolean =>
  config?.environment.capabilities.chatWorkspaces === true;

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
