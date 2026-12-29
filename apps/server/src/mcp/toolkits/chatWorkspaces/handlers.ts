import type { ChatWorkspaceError } from "@t3tools/contracts/chatWorkspace";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as ChatWorkspaces from "../../../chatWorkspaces.ts";
import type * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import type * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { projectWorktreePath } from "../../projectWorktreePath.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { ChatWorkspaceToolkit } from "./tools.ts";

const toFailure = (error: ChatWorkspaceError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const registeredWorktree = Effect.fnUntraced(function* (projectId: ProjectId, path: string) {
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) return yield* invalid(`No project has id ${projectId}.`);
  const { workspaceRoot } = project.value;
  const worktreePath = yield* projectWorktreePath(workspaceRoot, path);
  const fileSystem = yield* FileSystem.FileSystem;
  // Git lists the project's own checkout too, by its resolved path.
  const root = yield* fileSystem
    .realPath(workspaceRoot)
    .pipe(Effect.orElseSucceed(() => workspaceRoot));
  return worktreePath === root
    ? { type: "project" as const }
    : { type: "existing_worktree" as const, worktreePath };
});

/** The repository's hooks are its own code: below Full access, making a worktree starts none. */
const repositoryHooksNow = (maxRuntimeMode: RuntimeMode | undefined) =>
  loadCaller().pipe(
    Effect.map(({ caller, limits }) =>
      TaskFolders.projectCommandsForAgent(caller?.linkOrigin, limits, maxRuntimeMode),
    ),
    Effect.orElseSucceed((): TaskFolders.ProjectCommands => "agent-below-full-access"),
    Effect.map((policy): GitVcsDriver.RepositoryHooksPolicy =>
      policy === "permitted" ? { _tag: "all" } : { _tag: "none" },
    ),
  );

const linkedCallers = { refused: "change this environment's workspaces" } as const;

const listed = ChatWorkspaces.ChatWorkspaces.pipe(
  Effect.flatMap((workspaces) => workspaces.list()),
  Effect.mapError(toFailure),
);

export const layer = McpToolAccess.toLayer(ChatWorkspaceToolkit, {
  t3_workspace_list: McpToolAccess.reads(() => listed),
  t3_workspace_create: McpToolAccess.writes(
    ({ projectId, name, folder }) =>
      Effect.gen(function* () {
        const workspaces = yield* ChatWorkspaces.ChatWorkspaces;
        const settings = yield* ServerSettings.ServerSettingsService;
        const { caller } = yield* loadCaller();
        const target = projectId ?? caller?.projectId;
        if (target === undefined) return yield* invalid("Pass `projectId` from t3_project_list.");
        const context = yield* Effect.context<
          McpInvocationContext.McpInvocationContext | ThreadManagement.ThreadManagementService
        >();
        return yield* workspaces
          .create(
            {
              projectId: target,
              name,
              folder:
                folder?.type === "existing_worktree"
                  ? yield* registeredWorktree(target, folder.worktreePath)
                  : (folder ?? { type: "project" }),
            },
            repositoryHooksNow(settings.managedPolicy?.limits?.maxRuntimeMode).pipe(
              Effect.provideContext(context),
            ),
          )
          .pipe(Effect.mapError(toFailure));
      }),
    { linkedCallers },
  ),
  t3_workspace_update: McpToolAccess.writes(
    ({ action, workspaceId, name, threadId }) =>
      Effect.gen(function* () {
        const workspaces = yield* ChatWorkspaces.ChatWorkspaces;
        const { thread } = yield* McpInvocationContext.McpInvocationContext;
        const chat = threadId ?? thread?.threadId;
        if (action !== "remove_chat" && workspaceId === undefined)
          return yield* invalid(`${action} needs \`workspaceId\` from t3_workspace_list.`);
        if ((action === "add_chat" || action === "remove_chat") && chat === undefined)
          return yield* invalid(`${action} needs \`threadId\` outside a thread.`);
        if (action === "rename") {
          if (name === undefined) return yield* invalid("rename needs `name`.");
          yield* workspaces.rename({ id: workspaceId!, name }).pipe(Effect.mapError(toFailure));
        } else if (action === "close") {
          yield* workspaces.close(workspaceId!).pipe(Effect.mapError(toFailure));
        } else {
          yield* workspaces
            .setChat({ threadId: chat!, id: action === "add_chat" ? workspaceId! : null })
            .pipe(Effect.mapError(toFailure));
        }
        return yield* listed;
      }),
    { linkedCallers },
  ),
});
