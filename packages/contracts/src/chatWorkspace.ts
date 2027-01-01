import * as Schema from "effect/Schema";

import {
  ChatWorkspaceId,
  GitRefName,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** A folder the user keeps open to work in, with the chats that belong to it. */
export const ChatWorkspace = Schema.Struct({
  id: ChatWorkspaceId,
  projectId: ProjectId,
  /** Null for the project's own folder. */
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  /** In the order they were added. A chat can be listed before its first message creates the thread. */
  threadIds: Schema.Array(ThreadId),
  createdAt: IsoDateTime,
});
export type ChatWorkspace = typeof ChatWorkspace.Type;

export const ChatWorkspaceName = TrimmedNonEmptyString.check(Schema.isMaxLength(120));

export const ChatWorkspaceFolder = Schema.Union([
  Schema.Struct({ type: Schema.Literal("project") }),
  Schema.Struct({
    type: Schema.Literal("existing_worktree"),
    worktreePath: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("worktree"),
    branch: GitRefName.annotate({ description: "New branch for the worktree." }),
    baseRef: Schema.optional(GitRefName).annotate({
      description: "Default: the project's checked-out branch.",
    }),
    startFromOrigin: Schema.optional(Schema.Boolean),
  }),
]);
export type ChatWorkspaceFolder = typeof ChatWorkspaceFolder.Type;

export const ChatWorkspaceListResult = Schema.Struct({
  workspaces: Schema.Array(ChatWorkspace),
});
export type ChatWorkspaceListResult = typeof ChatWorkspaceListResult.Type;

export const ChatWorkspaceCreateInput = Schema.Struct({
  projectId: ProjectId,
  /** Default: the thread's title, the new branch, or the project's title. */
  name: Schema.optional(ChatWorkspaceName),
  folder: ChatWorkspaceFolder,
  /**
   * Makes this thread the workspace's first chat in the same write. `folder` must name the
   * thread's folder; a new worktree is refused. Older servers ignore it.
   */
  threadId: Schema.optional(ThreadId),
});
export type ChatWorkspaceCreateInput = typeof ChatWorkspaceCreateInput.Type;

export const ChatWorkspaceCreateResult = Schema.Struct({
  workspace: ChatWorkspace,
  /** False when the folder already had this workspace; a folder holds one. */
  created: Schema.Boolean,
});
export type ChatWorkspaceCreateResult = typeof ChatWorkspaceCreateResult.Type;

export const ChatWorkspaceListWorktreesInput = Schema.Struct({ projectId: ProjectId });
export type ChatWorkspaceListWorktreesInput = typeof ChatWorkspaceListWorktreesInput.Type;

/** A folder `existing_worktree` accepts. */
export const ChatWorkspaceWorktree = Schema.Struct({
  worktreePath: TrimmedNonEmptyString,
  /** Null for a detached checkout, or a task folder's project folder that is not a repository. */
  refName: Schema.NullOr(TrimmedNonEmptyString),
  /** The workspace already open there. */
  workspaceId: Schema.NullOr(ChatWorkspaceId),
});
export type ChatWorkspaceWorktree = typeof ChatWorkspaceWorktree.Type;

/** The project's own folder is left out: that is `folder: { type: "project" }`. */
export const ChatWorkspaceListWorktreesResult = Schema.Struct({
  worktrees: Schema.Array(ChatWorkspaceWorktree),
});
export type ChatWorkspaceListWorktreesResult = typeof ChatWorkspaceListWorktreesResult.Type;

export const ChatWorkspaceRenameInput = Schema.Struct({
  id: ChatWorkspaceId,
  name: ChatWorkspaceName,
});
export type ChatWorkspaceRenameInput = typeof ChatWorkspaceRenameInput.Type;

export const ChatWorkspaceCloseInput = Schema.Struct({ id: ChatWorkspaceId });
export type ChatWorkspaceCloseInput = typeof ChatWorkspaceCloseInput.Type;

/** `id` null returns the chat to the thread list. A chat is in one workspace at most. */
export const ChatWorkspaceSetChatInput = Schema.Struct({
  threadId: ThreadId,
  id: Schema.NullOr(ChatWorkspaceId),
});
export type ChatWorkspaceSetChatInput = typeof ChatWorkspaceSetChatInput.Type;

export const ChatWorkspaceMutationResult = Schema.Struct({});

export class ChatWorkspaceError extends Schema.TaggedError<ChatWorkspaceError>()(
  "ChatWorkspaceError",
  {
    message: Schema.String,
    workspaceId: Schema.optional(ChatWorkspaceId),
    cause: Schema.optional(Schema.Defect()),
  },
) {}
