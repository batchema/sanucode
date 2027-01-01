import { ChatWorkspaceId, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ChatWorkspace,
  type ChatWorkspaceCreateResult,
  ChatWorkspaceError,
  type ChatWorkspaceFolder,
  type ChatWorkspaceListResult,
  type ChatWorkspaceListWorktreesResult,
  type ChatWorkspaceRenameInput,
  type ChatWorkspaceSetChatInput,
} from "@t3tools/contracts/chatWorkspace";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { isSameOrInsideProjectPath, isWslSharePath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as TaskFolderStore from "./workspace/TaskFolderStore.ts";

/**
 * What `create` takes. The wire input always names the project and folder; an agent turning a
 * thread into a workspace may leave both to the thread.
 */
export interface ChatWorkspaceCreateRequest {
  /** Default: the thread's project. */
  readonly projectId?: ProjectId | undefined;
  readonly name?: string | undefined;
  /** Default: the thread's folder, or the project's. */
  readonly folder?: ChatWorkspaceFolder | undefined;
  /** Becomes the workspace's first chat, in the same write. */
  readonly threadId?: ThreadId | undefined;
}

export class ChatWorkspaces extends Context.Service<
  ChatWorkspaces,
  {
    /** Workspaces of existing projects, oldest first. */
    readonly list: () => Effect.Effect<ChatWorkspaceListResult, ChatWorkspaceError>;
    readonly subscribeList: () => Stream.Stream<ChatWorkspaceListResult, ChatWorkspaceError>;
    /** Makes the worktree when asked to, and returns the folder's workspace if it already has one. */
    readonly create: (
      input: ChatWorkspaceCreateRequest,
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
    /** The folders `existing_worktree` accepts for the project, besides its own. */
    readonly listWorktrees: (
      projectId: ProjectId,
    ) => Effect.Effect<ChatWorkspaceListWorktreesResult, ChatWorkspaceError>;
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

// Touching a WSL share from Windows goes through WSL, so those paths stay as written.
const realFolderWith = (fileSystem: FileSystem.FileSystem, path: Path.Path, folder: string) => {
  const resolved = path.resolve(folder);
  return isWslSharePath(folder)
    ? Effect.succeed(resolved)
    : fileSystem.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
};

/**
 * The workspaces whose folder is, contains, or sits inside one of `paths`, once symbolic links
 * are resolved: removing or tearing down one of them loses files such a workspace shows.
 * Workspaces in a project's own folder are left out.
 */
export const workspacesAt = Effect.fnUntraced(function* (
  workspaces: ReadonlyArray<ChatWorkspace>,
  paths: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const targets = [
    ...paths.map((target) => path.resolve(target)),
    ...(yield* Effect.forEach(paths, (target) => realFolderWith(fileSystem, path, target))),
  ];
  const overlaps = (folder: string) =>
    targets.some(
      (target) =>
        isSameOrInsideProjectPath(target, folder) || isSameOrInsideProjectPath(folder, target),
    );
  return yield* Effect.filter(workspaces, ({ worktreePath }) =>
    worktreePath === null
      ? Effect.succeed(false)
      : Effect.map(
          realFolderWith(fileSystem, path, worktreePath),
          (real) => overlaps(path.resolve(worktreePath)) || overlaps(real),
        ),
  );
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const git = yield* GitWorkflowService.GitWorkflowService;
  const gitDriver = yield* GitVcsDriver.GitVcsDriver;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const taskFolders = yield* TaskFolderStore.TaskFolderStore;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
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

  const realFolder = (folder: string) => realFolderWith(fileSystem, path, folder);
  /** Whether two spellings name one folder; null is the project's own. */
  const sameFolder = Effect.fnUntraced(function* (
    workspaceRoot: string,
    left: string | null,
    right: string | null,
  ) {
    if (left === right) return true;
    return (
      (yield* realFolder(left ?? workspaceRoot)) === (yield* realFolder(right ?? workspaceRoot))
    );
  });

  const ofFolder = Effect.fnUntraced(function* (
    projectId: ProjectId,
    workspaceRoot: string,
    worktreePath: string | null,
  ) {
    const { workspaces } = yield* list();
    const candidates = workspaces.filter((workspace) => workspace.projectId === projectId);
    const exact = candidates.find((workspace) => workspace.worktreePath === worktreePath);
    if (exact !== undefined) return exact;
    // A workspace opened through another spelling of the folder, as a symbolic link gives.
    for (const workspace of candidates) {
      if (yield* sameFolder(workspaceRoot, workspace.worktreePath, worktreePath)) return workspace;
    }
    return undefined;
  });

  const readThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    const [thread] = yield* sql<{
      readonly projectId: ProjectId;
      readonly title: string;
      readonly worktreePath: string | null;
      readonly deletedAt: string | null;
    }>`
      SELECT
        project_id AS "projectId",
        title,
        CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END
          AS "worktreePath",
        deleted_at AS "deletedAt"
      FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
    `.pipe(NodeSqliteClient.readOnly, Effect.mapError(saveError));
    if (thread === undefined || thread.deletedAt !== null)
      return yield* fail(`No thread has id ${threadId}.`);
    return thread;
  });

  /** Every folder `existing_worktree` may name, as Git or the task folder record spells it. */
  const worktreeChoices = Effect.fnUntraced(function* (
    projectId: ProjectId,
    workspaceRoot: string,
  ) {
    const listed = yield* gitDriver
      .listWorktreePaths(workspaceRoot)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    // A task folder of a project that is not a repository holds a plain project folder.
    const taskFolderPaths = (yield* taskFolders.list.pipe(Effect.orElseSucceed(() => [])))
      .filter((taskFolder) => taskFolder.projectId === projectId)
      .map((taskFolder) => taskFolder.projectPath);
    const seen = new Set([yield* realFolder(workspaceRoot)]);
    const choices: Array<{ readonly worktreePath: string; readonly real: string }> = [];
    for (const worktreePath of [...listed, ...taskFolderPaths]) {
      if (!(yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false))))
        continue;
      const real = yield* realFolder(worktreePath);
      if (seen.has(real)) continue;
      seen.add(real);
      choices.push({ worktreePath, real });
    }
    return choices;
  });

  /** Null for the project's own folder. Anything else must be one of `worktreeChoices`. */
  const existingWorktree = Effect.fnUntraced(function* (
    projectId: ProjectId,
    workspaceRoot: string,
    requested: string,
  ) {
    if (yield* sameFolder(workspaceRoot, null, requested)) return null;
    const real = yield* realFolder(requested);
    const choice = (yield* worktreeChoices(projectId, workspaceRoot)).find(
      (candidate) => candidate.real === real,
    );
    if (choice === undefined)
      return yield* fail("The folder must be one of the project's worktrees.");
    return choice.worktreePath;
  });

  const listWorktrees: ChatWorkspaces["Service"]["listWorktrees"] = Effect.fn(
    "ChatWorkspaces.listWorktrees",
  )(function* (projectId) {
    const project = yield* projects.getShell(projectId).pipe(Effect.mapError(saveError));
    if (Option.isNone(project)) return yield* fail(`No project has id ${projectId}.`);
    const { workspaceRoot } = project.value;
    const choices = yield* worktreeChoices(projectId, workspaceRoot);
    const open = yield* Effect.forEach(
      (yield* list()).workspaces.filter(
        (workspace) => workspace.projectId === projectId && workspace.worktreePath !== null,
      ),
      (workspace) =>
        Effect.map(realFolder(workspace.worktreePath!), (real) => ({ id: workspace.id, real })),
    );
    const worktrees = yield* Effect.forEach(
      choices,
      ({ worktreePath, real }) =>
        gitDriver.readCurrentBranch(worktreePath).pipe(
          Effect.orElseSucceed(() => null),
          Effect.map((refName) => ({
            worktreePath,
            refName: refName?.trim() || null,
            workspaceId: open.find((workspace) => workspace.real === real)?.id ?? null,
          })),
        ),
      { concurrency: 4 },
    );
    return { worktrees };
  });

  const makeWorktree = Effect.fn("ChatWorkspaces.makeWorktree")(
    function* (
      cwd: string,
      folder: Extract<ChatWorkspaceFolder, { type: "worktree" }>,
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

  const create: ChatWorkspaces["Service"]["create"] = Effect.fn("ChatWorkspaces.create")(
    function* (input, repositoryHooks) {
      const thread = input.threadId === undefined ? undefined : yield* readThread(input.threadId);
      const projectId = input.projectId ?? thread?.projectId;
      if (projectId === undefined) return yield* fail("Name the project or the thread.");
      if (thread !== undefined && thread.projectId !== projectId)
        return yield* fail("This thread belongs to another project.");
      const project = yield* projects.getShell(projectId).pipe(Effect.mapError(saveError));
      if (Option.isNone(project)) return yield* fail(`No project has id ${projectId}.`);
      const { title, workspaceRoot } = project.value;
      const folder =
        input.folder ??
        (thread === undefined || thread.worktreePath === null
          ? { type: "project" as const }
          : { type: "existing_worktree" as const, worktreePath: thread.worktreePath });
      let worktreePath: string | null;
      if (thread !== undefined) {
        // A thread's folder is already bound to it, so it is never checked against Git again.
        if (folder.type === "worktree")
          return yield* fail(
            "A thread's workspace opens in the thread's folder, not a new worktree.",
          );
        const requested = folder.type === "project" ? null : folder.worktreePath;
        if (!(yield* sameFolder(workspaceRoot, requested, thread.worktreePath)))
          return yield* fail("This thread works in another folder than the one named.");
        worktreePath = (yield* sameFolder(workspaceRoot, null, thread.worktreePath))
          ? null
          : thread.worktreePath;
        if (
          worktreePath !== null &&
          !(yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)))
        )
          return yield* fail("The thread's folder no longer exists.");
      } else {
        worktreePath =
          folder.type === "worktree"
            ? yield* makeWorktree(workspaceRoot, folder, repositoryHooks)
            : folder.type === "existing_worktree"
              ? yield* existingWorktree(projectId, workspaceRoot, folder.worktreePath)
              : null;
      }
      const existing = yield* ofFolder(projectId, workspaceRoot, worktreePath);
      const id = ChatWorkspaceId.make(`workspace:${yield* random.uuidV4()}`);
      const now = DateTime.formatIso(yield* DateTime.now);
      const name =
        input.name ??
        (thread === undefined ? undefined : thread.title.trim().slice(0, 120).trim()) ??
        (folder.type === "worktree" ? folder.branch : title);
      const created = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const inserted =
              existing === undefined
                ? yield* sql<{ readonly workspaceId: ChatWorkspaceId }>`
                  INSERT INTO chat_workspaces
                    (workspace_id, project_id, worktree_path, name, created_at)
                  VALUES (${id}, ${projectId}, ${worktreePath}, ${name || title}, ${now})
                  ON CONFLICT DO NOTHING
                  RETURNING workspace_id AS "workspaceId"
                `
                : [];
            if (thread !== undefined) {
              const [target] =
                existing === undefined && inserted.length === 0
                  ? yield* sql<{ readonly workspaceId: ChatWorkspaceId }>`
                    SELECT workspace_id AS "workspaceId" FROM chat_workspaces
                    WHERE project_id = ${projectId}
                      AND COALESCE(worktree_path, '') = COALESCE(${worktreePath}, '')
                  `
                  : [{ workspaceId: existing?.id ?? id }];
              if (target === undefined)
                return yield* fail("The workspace was closed as it was made.");
              yield* insertChat(target.workspaceId, input.threadId!, now);
            }
            return inserted.length > 0;
          }),
        )
        .pipe(
          Effect.mapError(saveError),
          Effect.tap((changed) => (changed || thread !== undefined ? notifyChanged : Effect.void)),
          Effect.uninterruptible,
        );
      const workspace = yield* ofFolder(projectId, workspaceRoot, worktreePath);
      if (workspace === undefined) return yield* fail("The workspace was closed as it was made.");
      return { workspace, created };
    },
  );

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
    const [chat] = yield* sql<{
      readonly workspaceId: ChatWorkspaceId;
      readonly moved: number;
      readonly workspaceRoot: string | null;
      readonly threadPath: string | null;
      readonly workspacePath: string | null;
    }>`
      SELECT
        chat.workspace_id AS "workspaceId",
        (thread.deleted_at IS NOT NULL OR thread.project_id <> workspace.project_id) AS "moved",
        project.workspace_root AS "workspaceRoot",
        json_extract(thread.payload_json, '$.worktreePath') AS "threadPath",
        workspace.worktree_path AS "workspacePath"
      FROM chat_workspace_threads AS chat
      INNER JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = chat.thread_id
      INNER JOIN chat_workspaces AS workspace ON workspace.workspace_id = chat.workspace_id
      LEFT JOIN projection_projects AS project ON project.project_id = workspace.project_id
      WHERE chat.thread_id = ${threadId}
        AND (
          thread.deleted_at IS NOT NULL
          OR thread.project_id <> workspace.project_id
          OR json_extract(thread.payload_json, '$.worktreePath') IS NOT workspace.worktree_path
        )
    `.pipe(NodeSqliteClient.readOnly, Effect.mapError(saveError));
    if (chat === undefined) return;
    // Another spelling of the same folder, as a symbolic link gives, keeps the chat.
    if (
      chat.moved === 0 &&
      chat.workspaceRoot !== null &&
      (yield* sameFolder(chat.workspaceRoot, chat.threadPath, chat.workspacePath))
    )
      return;
    yield* sql`
      DELETE FROM chat_workspace_threads
      WHERE thread_id = ${threadId} AND workspace_id = ${chat.workspaceId}
      RETURNING thread_id
    `.pipe(
      Effect.mapError(saveError),
      Effect.tap((rows) => (rows.length === 0 ? Effect.void : notifyChanged)),
      Effect.uninterruptible,
    );
  });

  const insertChat = (id: ChatWorkspaceId, threadId: ThreadId, now: string) => sql`
    INSERT INTO chat_workspace_threads (thread_id, workspace_id, added_at)
    VALUES (${threadId}, ${id}, ${now})
    ON CONFLICT (thread_id) DO UPDATE
    SET workspace_id = excluded.workspace_id, added_at = excluded.added_at
    WHERE chat_workspace_threads.workspace_id <> excluded.workspace_id
  `;

  const addChat = Effect.fnUntraced(function* (
    id: ChatWorkspaceId,
    threadId: ThreadId,
    now: string,
  ) {
    const [workspace] = yield* sql<{
      projectId: string;
      worktreePath: string | null;
      workspaceRoot: string | null;
    }>`
      SELECT
        workspace.project_id AS "projectId",
        workspace.worktree_path AS "worktreePath",
        project.workspace_root AS "workspaceRoot"
      FROM chat_workspaces AS workspace
      LEFT JOIN projection_projects AS project ON project.project_id = workspace.project_id
      WHERE workspace.workspace_id = ${id}
    `;
    if (workspace === undefined) return yield* noWorkspace(id);
    // A client adds a new chat before its first message creates the thread.
    const [thread] = yield* sql<{ projectId: string; worktreePath: string | null }>`
      SELECT project_id AS "projectId", json_extract(payload_json, '$.worktreePath') AS "worktreePath"
      FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
    `;
    if (
      thread !== undefined &&
      (thread.projectId !== workspace.projectId ||
        (thread.worktreePath !== workspace.worktreePath &&
          (workspace.workspaceRoot === null ||
            !(yield* sameFolder(
              workspace.workspaceRoot,
              thread.worktreePath,
              workspace.worktreePath,
            )))))
    ) {
      return yield* fail("This thread works in another folder than the workspace.", {
        workspaceId: id,
      });
    }
    yield* insertChat(id, threadId, now);
  });

  return ChatWorkspaces.of({
    list,
    subscribeList,
    create,
    rename,
    close,
    setChat,
    releaseStrayChat,
    listWorktrees,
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
