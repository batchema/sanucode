import { ChatWorkspaceId, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ChatWorkspace,
  type ChatWorkspaceCreateInput,
  type ChatWorkspaceCreateResult,
  ChatWorkspaceError,
  type ChatWorkspaceListResult,
  type ChatWorkspaceRenameInput,
  type ChatWorkspaceSetChatInput,
} from "@t3tools/contracts/chatWorkspace";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";

export class ChatWorkspaces extends Context.Service<
  ChatWorkspaces,
  {
    /** Workspaces of existing projects, oldest first. */
    readonly list: () => Effect.Effect<ChatWorkspaceListResult, ChatWorkspaceError>;
    readonly subscribeList: () => Stream.Stream<ChatWorkspaceListResult, ChatWorkspaceError>;
    /** Makes the worktree when asked to, and returns the folder's workspace if it already has one. */
    readonly create: (
      input: ChatWorkspaceCreateInput,
      /** Read when each Git command is about to run: the caller's mode can change during a fetch. */
      repositoryHooks?: Effect.Effect<GitVcsDriver.RepositoryHooksPolicy>,
    ) => Effect.Effect<ChatWorkspaceCreateResult, ChatWorkspaceError>;
    readonly rename: (input: ChatWorkspaceRenameInput) => Effect.Effect<void, ChatWorkspaceError>;
    /** Its chats return to the thread list; the folder and threads stay. */
    readonly close: (id: ChatWorkspaceId) => Effect.Effect<void, ChatWorkspaceError>;
    /** Moves a chat into a workspace over the same folder, or out of its workspace with a null `id`. */
    readonly setChat: (input: ChatWorkspaceSetChatInput) => Effect.Effect<void, ChatWorkspaceError>;
    /** Takes a chat out of its workspace once its thread is deleted or works in another folder. */
    readonly releaseStrayChat: (threadId: ThreadId) => Effect.Effect<void, ChatWorkspaceError>;
  }
>()("t3/chatWorkspaces") {}

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...ChatWorkspace.fields,
      threadIds: Schema.fromJsonString(ChatWorkspace.fields.threadIds),
    }),
  ),
);

const fail = (message: string, extra?: { workspaceId?: ChatWorkspaceId; cause?: unknown }) =>
  new ChatWorkspaceError({ message, ...extra });

const noWorkspace = (workspaceId: ChatWorkspaceId) =>
  fail(`No workspace has id ${workspaceId}.`, { workspaceId });

const isChatWorkspaceError = Schema.is(ChatWorkspaceError);

const saveError = (cause: unknown) =>
  isChatWorkspaceError(cause) ? cause : fail("Could not save the workspace.", { cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const git = yield* GitWorkflowService.GitWorkflowService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  // Not numbered migrations: this fork's would take ids upstream's next ones need, and a
  // database whose history disagrees with the build refuses to open.
  yield* sql`
    CREATE TABLE IF NOT EXISTS chat_workspaces (
      workspace_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      worktree_path TEXT,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS chat_workspaces_folder_idx
    ON chat_workspaces(project_id, COALESCE(worktree_path, ''))
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS chat_workspace_threads (
      thread_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      added_at TEXT NOT NULL
    )
  `;

  // Every change re-emits the whole list, so slow subscribers need only the newest signal.
  const changes = yield* PubSub.sliding<void>(1);
  const notifyChanged = PubSub.publish(changes, undefined).pipe(Effect.asVoid);

  const list: ChatWorkspaces["Service"]["list"] = Effect.fn("ChatWorkspaces.list")(function* () {
    const rows = yield* sql`
      SELECT
        workspace.workspace_id AS "id",
        workspace.project_id AS "projectId",
        workspace.worktree_path AS "worktreePath",
        workspace.name,
        workspace.created_at AS "createdAt",
        (
          SELECT json_group_array(thread_id)
          FROM (
            SELECT thread_id FROM chat_workspace_threads
            WHERE workspace_id = workspace.workspace_id
            ORDER BY added_at, rowid
          )
        ) AS "threadIds"
      FROM chat_workspaces AS workspace
      INNER JOIN projection_projects AS project
        ON project.project_id = workspace.project_id AND project.deleted_at IS NULL
      ORDER BY workspace.created_at, workspace.rowid
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.flatMap(decodeRows),
      Effect.mapError((cause) => fail("Could not read workspaces.", { cause })),
    );
    return { workspaces: rows };
  });

  const subscribeList: ChatWorkspaces["Service"]["subscribeList"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(list()),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
        );
      }),
    );

  const ofFolder = Effect.fnUntraced(function* (projectId: ProjectId, worktreePath: string | null) {
    const { workspaces } = yield* list();
    return workspaces.find(
      (workspace) => workspace.projectId === projectId && workspace.worktreePath === worktreePath,
    );
  });

  const makeWorktree = Effect.fn("ChatWorkspaces.makeWorktree")(
    function* (
      cwd: string,
      folder: Extract<ChatWorkspaceCreateInput["folder"], { type: "worktree" }>,
      repositoryHooks: Effect.Effect<GitVcsDriver.RepositoryHooksPolicy> | undefined,
    ) {
      const withHooksNow = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        repositoryHooks === undefined
          ? effect
          : effect.pipe(Effect.provideServiceEffect(GitVcsDriver.RepositoryHooks, repositoryHooks));
      const baseRef = folder.baseRef ?? "HEAD";
      const fromOrigin =
        folder.startFromOrigin === true
          ? yield* git.fetchWorktreeBaseCommit({ cwd, refName: baseRef }).pipe(withHooksNow)
          : null;
      const { worktree } = yield* git
        .createWorktree({
          cwd,
          refName: fromOrigin?.commitSha ?? baseRef,
          newRefName: folder.branch,
          ...(fromOrigin === null
            ? folder.baseRef === undefined
              ? {}
              : { baseRefName: folder.baseRef }
            : { baseRefName: `refs/remotes/${fromOrigin.remoteRefName}` }),
          path: null,
        })
        .pipe(withHooksNow);
      return worktree.path;
    },
    Effect.mapError((cause) => fail(cause.detail, { cause })),
  );

  const create: ChatWorkspaces["Service"]["create"] = Effect.fn("ChatWorkspaces.create")(function* (
    { projectId, name, folder },
    repositoryHooks,
  ) {
    const project = yield* projects.getShell(projectId).pipe(Effect.mapError(saveError));
    if (Option.isNone(project)) return yield* fail(`No project has id ${projectId}.`);
    const { title, workspaceRoot } = project.value;
    const worktreePath =
      folder.type === "worktree"
        ? yield* makeWorktree(workspaceRoot, folder, repositoryHooks)
        : folder.type === "existing_worktree" && folder.worktreePath !== workspaceRoot
          ? folder.worktreePath
          : null;
    const id = ChatWorkspaceId.make(`workspace:${yield* random.uuidV4()}`);
    const now = DateTime.formatIso(yield* DateTime.now);
    const inserted = yield* sql`
        INSERT INTO chat_workspaces (workspace_id, project_id, worktree_path, name, created_at)
        VALUES (
          ${id}, ${projectId}, ${worktreePath},
          ${name ?? (folder.type === "worktree" ? folder.branch : title)}, ${now}
        )
        ON CONFLICT DO NOTHING
        RETURNING workspace_id
      `.pipe(
      Effect.mapError(saveError),
      Effect.tap((rows) => (rows.length === 0 ? Effect.void : notifyChanged)),
      Effect.uninterruptible,
    );
    const workspace = yield* ofFolder(projectId, worktreePath);
    if (workspace === undefined) return yield* fail("The workspace was closed as it was made.");
    return { workspace, created: inserted.length > 0 };
  });

  const rename: ChatWorkspaces["Service"]["rename"] = Effect.fn("ChatWorkspaces.rename")(
    function* ({ id, name }) {
      const renamed = yield* sql`
        UPDATE chat_workspaces SET name = ${name} WHERE workspace_id = ${id}
        RETURNING workspace_id
      `.pipe(
        Effect.mapError(saveError),
        Effect.tap((rows) => (rows.length === 0 ? Effect.void : notifyChanged)),
        Effect.uninterruptible,
      );
      if (renamed.length === 0) return yield* noWorkspace(id);
    },
  );

  const close: ChatWorkspaces["Service"]["close"] = Effect.fn("ChatWorkspaces.close")(
    function* (id) {
      const closed = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM chat_workspace_threads WHERE workspace_id = ${id}`;
            return yield* sql`
              DELETE FROM chat_workspaces WHERE workspace_id = ${id} RETURNING workspace_id
            `;
          }),
        )
        .pipe(
          Effect.mapError(saveError),
          Effect.tap((rows) => (rows.length === 0 ? Effect.void : notifyChanged)),
          Effect.uninterruptible,
        );
      if (closed.length === 0) return yield* noWorkspace(id);
    },
  );

  const setChat: ChatWorkspaces["Service"]["setChat"] = Effect.fn("ChatWorkspaces.setChat")(
    function* ({ id, threadId }) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql
        .withTransaction(
          id === null
            ? sql`DELETE FROM chat_workspace_threads WHERE thread_id = ${threadId}`
            : addChat(id, threadId, now),
        )
        .pipe(Effect.mapError(saveError), Effect.andThen(notifyChanged), Effect.uninterruptible);
    },
  );

  const releaseStrayChat: ChatWorkspaces["Service"]["releaseStrayChat"] = Effect.fn(
    "ChatWorkspaces.releaseStrayChat",
  )(function* (threadId) {
    yield* sql`
      DELETE FROM chat_workspace_threads
      WHERE thread_id = ${threadId} AND EXISTS (
        SELECT 1
        FROM orchestration_v2_projection_threads AS thread
        INNER JOIN chat_workspaces AS workspace
          ON workspace.workspace_id = chat_workspace_threads.workspace_id
        WHERE thread.thread_id = chat_workspace_threads.thread_id
          AND (
            thread.deleted_at IS NOT NULL
            OR thread.project_id <> workspace.project_id
            OR json_extract(thread.payload_json, '$.worktreePath') IS NOT workspace.worktree_path
          )
      )
      RETURNING thread_id
    `.pipe(
      Effect.mapError(saveError),
      Effect.tap((rows) => (rows.length === 0 ? Effect.void : notifyChanged)),
      Effect.uninterruptible,
    );
  });

  const addChat = Effect.fnUntraced(function* (
    id: ChatWorkspaceId,
    threadId: ThreadId,
    now: string,
  ) {
    const [workspace] = yield* sql<{ projectId: string; worktreePath: string | null }>`
      SELECT project_id AS "projectId", worktree_path AS "worktreePath"
      FROM chat_workspaces WHERE workspace_id = ${id}
    `;
    if (workspace === undefined) return yield* noWorkspace(id);
    // A client adds a new chat before its first message creates the thread.
    const [thread] = yield* sql<{ projectId: string; worktreePath: string | null }>`
      SELECT project_id AS "projectId", json_extract(payload_json, '$.worktreePath') AS "worktreePath"
      FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
    `;
    if (
      thread !== undefined &&
      (thread.projectId !== workspace.projectId || thread.worktreePath !== workspace.worktreePath)
    ) {
      return yield* fail("This thread works in another folder than the workspace.", {
        workspaceId: id,
      });
    }
    yield* sql`
      INSERT INTO chat_workspace_threads (thread_id, workspace_id, added_at)
      VALUES (${threadId}, ${id}, ${now})
      ON CONFLICT (thread_id) DO UPDATE
      SET workspace_id = excluded.workspace_id, added_at = excluded.added_at
      WHERE chat_workspace_threads.workspace_id <> excluded.workspace_id
    `;
  });

  return ChatWorkspaces.of({
    list,
    subscribeList,
    create,
    rename,
    close,
    setChat,
    releaseStrayChat,
  });
});

export const layer = Layer.effect(ChatWorkspaces, make);

/** Keeps each workspace to the chats that work in its folder as threads move or are deleted. */
export const layerFollowThreads = Layer.effectDiscard(
  Effect.gen(function* () {
    const workspaces = yield* ChatWorkspaces;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) =>
      event.type === "thread.created" ||
      event.type === "thread.metadata-updated" ||
      event.type === "thread.deleted"
        ? workspaces
            .releaseStrayChat(event.threadId)
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not update a workspace's chats", { cause }),
              ),
            )
        : Effect.void,
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Workspace chat event stream failed", { cause }),
      ),
      Effect.forkScoped,
    );
  }),
);
