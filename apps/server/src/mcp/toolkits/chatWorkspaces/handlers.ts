import type { ChatWorkspaceError } from "@t3tools/contracts/chatWorkspace";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as ChatWorkspaces from "../../../chatWorkspaces.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { ChatWorkspaceToolkit } from "./tools.ts";

const toFailure = (error: ChatWorkspaceError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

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
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const { thread } = yield* McpInvocationContext.McpInvocationContext;
        const caller =
          projectId === undefined && thread !== undefined
            ? yield* threads.getThreadShell(thread.threadId).pipe(Effect.mapError(unavailable))
            : null;
        const target = projectId ?? caller?.projectId;
        if (target === undefined) return yield* invalid("Pass `projectId` from t3_project_list.");
        return yield* workspaces
          .create({ projectId: target, name, folder: folder ?? { type: "project" } })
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
