import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ChatWorkspaces from "./chatWorkspaces.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as Sqlite from "./persistence/Sqlite.ts";
import * as ServerConfig from "./config.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import * as TaskFolderStore from "./workspace/TaskFolderStore.ts";

const projectId = ProjectId.make("project-1");
const now = "2026-01-01T00:00:00.000Z";

const layer = ChatWorkspaces.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(ProjectStore.layer, TaskFolderStore.layer, GitWorkflowService.layerGitOnly),
  ),
  Layer.provideMerge(VcsDriverRegistry.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-chat-workspaces-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, Sqlite.layerMemory)),
    ),
  ),
);

const seedProject = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-chat-workspaces-" });
  for (const args of [
    ["init", "-b", "main"],
    ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
  ]) {
    yield* git.execute({ operation: "test.setupRepo", cwd: root, args });
  }
  yield* sql`
    INSERT INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'App', ${root}, '[]', ${now}, ${now})
  `;
  return root;
});

const seedThread = (threadId: string, worktreePath: string | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads
        (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json)
      VALUES (${threadId}, ${projectId}, 'Chat', 'codex', 'full-access', 'default',
        ${now}, ${now}, ${`{"worktreePath":${JSON.stringify(worktreePath)}}`})
    `;
  });

it.effect("keeps one workspace per folder and streams its chats", () =>
  Effect.gen(function* () {
    const root = yield* seedProject;
    const workspaces = yield* ChatWorkspaces.ChatWorkspaces;
    const main = yield* workspaces.create({ projectId, folder: { type: "project" } });
    assert.isTrue(main.created);
    assert.strictEqual(main.workspace.name, "App");
    assert.isNull(main.workspace.worktreePath);

    // The project's own path names the same folder.
    const again = yield* workspaces.create({
      projectId,
      name: "Other",
      folder: { type: "existing_worktree", worktreePath: root },
    });
    assert.deepStrictEqual(again, { workspace: main.workspace, created: false });

    const feature = yield* workspaces.create({
      projectId,
      folder: { type: "worktree", branch: "feature" },
    });
    const fs = yield* FileSystem.FileSystem;
    assert.isTrue(yield* fs.exists(`${feature.workspace.worktreePath}/.git`));
    assert.strictEqual(feature.workspace.name, "feature");

    // A draft has no thread yet, so its id is taken as given.
    const draft = ThreadId.make("draft");
    const subscribed = yield* Deferred.make<void>();
    const seen = yield* workspaces.subscribeList().pipe(
      Stream.tap(() => Deferred.succeed(subscribed, undefined)),
      Stream.takeUntil(({ workspaces }) => workspaces.some((entry) => entry.threadIds.length > 0)),
      Stream.runLast,
      Effect.forkChild,
    );
    yield* Deferred.await(subscribed);
    yield* workspaces.setChat({ id: main.workspace.id, threadId: draft });
    yield* Fiber.join(seen);

    // A chat is in one workspace at most.
    yield* workspaces.setChat({ id: feature.workspace.id, threadId: draft });
    assert.deepStrictEqual(
      (yield* workspaces.list()).workspaces.map((entry) => entry.threadIds),
      [[], [draft]],
    );

    // Once a thread works in another folder, as after a worktree handoff, it leaves.
    yield* seedThread(draft, null);
    yield* workspaces.releaseStrayChat(draft);
    assert.deepStrictEqual(
      (yield* workspaces.list()).workspaces.map((entry) => entry.threadIds),
      [[], []],
    );
    yield* workspaces.setChat({ id: main.workspace.id, threadId: draft });
    yield* workspaces.releaseStrayChat(draft);
    assert.deepStrictEqual(
      (yield* workspaces.list()).workspaces.map((entry) => entry.threadIds),
      [[draft], []],
    );
    yield* workspaces.setChat({ id: null, threadId: draft });

    yield* workspaces.close(feature.workspace.id);
    yield* workspaces.rename({ id: main.workspace.id, name: "Docs" });
    assert.deepStrictEqual(
      (yield* workspaces.list()).workspaces.map((entry) => [entry.name, entry.threadIds]),
      [["Docs", []]],
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refuses a thread that works in another folder", () =>
  Effect.gen(function* () {
    yield* seedProject;
    yield* seedThread("elsewhere", "/home/user/worktrees/other");
    yield* seedThread("here", null);
    const workspaces = yield* ChatWorkspaces.ChatWorkspaces;
    const { workspace } = yield* workspaces.create({ projectId, folder: { type: "project" } });
    const error = yield* workspaces
      .setChat({ id: workspace.id, threadId: ThreadId.make("elsewhere") })
      .pipe(Effect.flip);
    assert.strictEqual(error.message, "This thread works in another folder than the workspace.");
    yield* workspaces.setChat({ id: workspace.id, threadId: ThreadId.make("here") });
    assert.deepStrictEqual((yield* workspaces.list()).workspaces[0]?.threadIds, [
      ThreadId.make("here"),
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("turns a thread into a workspace in its own folder", () =>
  Effect.gen(function* () {
    const root = yield* seedProject;
    const fs = yield* FileSystem.FileSystem;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const workspaces = yield* ChatWorkspaces.ChatWorkspaces;
    const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3-chat-workspaces-" });
    const worktree = `${outside}/detached`;
    yield* git.execute({
      operation: "test.addWorktree",
      cwd: root,
      args: ["worktree", "add", "--detach", worktree],
    });
    // A thread that reaches the worktree through a symbolic link works in the same folder.
    const link = `${outside}/link`;
    yield* fs.symlink(worktree, link);
    const first = ThreadId.make("first");
    const second = ThreadId.make("second");
    const main = ThreadId.make("main");
    yield* seedThread(first, link);
    yield* seedThread(second, worktree);
    yield* seedThread(main, null);

    const error = (input: Parameters<typeof workspaces.create>[0]) =>
      workspaces.create(input).pipe(
        Effect.flip,
        Effect.map((failure) => failure.message),
      );
    assert.strictEqual(
      yield* error({
        projectId,
        threadId: first,
        folder: { type: "worktree", branch: "other" },
      }),
      "A thread's workspace opens in the thread's folder, not a new worktree.",
    );
    assert.strictEqual(
      yield* error({ projectId, threadId: first, folder: { type: "project" } }),
      "This thread works in another folder than the one named.",
    );
    assert.strictEqual(
      yield* error({ projectId, folder: { type: "existing_worktree", worktreePath: "/tmp" } }),
      "The folder must be one of the project's worktrees.",
    );

    const converted = yield* workspaces.create({
      projectId,
      threadId: first,
      folder: { type: "existing_worktree", worktreePath: link },
    });
    assert.isTrue(converted.created);
    assert.strictEqual(converted.workspace.name, "Chat");
    assert.strictEqual(converted.workspace.worktreePath, link);
    assert.deepStrictEqual(converted.workspace.threadIds, [first]);
    yield* workspaces.releaseStrayChat(first);

    // The same folder under Git's spelling returns the open workspace and adds the chat.
    const again = yield* workspaces.create({
      projectId,
      threadId: second,
      folder: { type: "existing_worktree", worktreePath: worktree },
    });
    assert.isFalse(again.created);
    assert.strictEqual(again.workspace.id, converted.workspace.id);
    assert.deepStrictEqual(again.workspace.threadIds, [first, second]);
    yield* workspaces.releaseStrayChat(second);
    assert.deepStrictEqual((yield* workspaces.list()).workspaces[0]?.threadIds, [first, second]);

    // A detached worktree is listed, with the workspace open there.
    const { worktrees } = yield* workspaces.listWorktrees(projectId);
    assert.deepStrictEqual(
      worktrees.map(({ refName, workspaceId }) => ({ refName, workspaceId })),
      [{ refName: null, workspaceId: converted.workspace.id }],
    );

    const project = yield* workspaces.create({
      projectId,
      threadId: main,
      folder: { type: "project" },
    });
    assert.isNull(project.workspace.worktreePath);
    assert.deepStrictEqual(project.workspace.threadIds, [main]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
