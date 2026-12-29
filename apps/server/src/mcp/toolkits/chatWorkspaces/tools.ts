import { ChatWorkspaceId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ChatWorkspace,
  ChatWorkspaceCreateResult,
  ChatWorkspaceFolder,
  ChatWorkspaceName,
} from "@t3tools/contracts/chatWorkspace";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ChatWorkspaces from "../../../chatWorkspaces.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ChatWorkspaces.ChatWorkspaces,
  ],
};

const WorkspaceListTool = Tool.make("t3_workspace_list", {
  ...shared,
  description:
    "List workspaces: folders the user keeps open to work in, with their chats as `threadIds`. `worktreePath` null is the project folder.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({ workspaces: Schema.Array(ChatWorkspace) }),
})
  .annotate(Tool.Title, "List workspaces")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const WorkspaceCreateTool = Tool.make("t3_workspace_create", {
  ...shared,
  dependencies: [
    ...shared.dependencies,
    ProjectService.ProjectService,
    ServerSettings.ServerSettingsService,
    GitVcsDriver.GitVcsDriver,
    FileSystem.FileSystem,
  ],
  description:
    "Open a workspace, only when the user asks for one. Not a thread, and not a worktree for one. Omit `projectId` for this thread's project, `folder` for the project folder. A folder holds one workspace: `created` false returns the one it has. To start a chat in it, `t3_thread_launch` in the same folder (`root` or `existing_worktree`), then `t3_workspace_update` `add_chat`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
    name: Schema.optional(ChatWorkspaceName),
    folder: Schema.optional(ChatWorkspaceFolder),
  }),
  success: ChatWorkspaceCreateResult,
})
  .annotate(Tool.Title, "Create a workspace")
  .annotate(Tool.Destructive, false);

const WorkspaceUpdateTool = Tool.make("t3_workspace_update", {
  ...shared,
  description:
    "Change a workspace. rename: `workspaceId`, `name`. close: `workspaceId`; its chats return to the thread list and the folder stays. add_chat: move `threadId` into `workspaceId`; both must use the same folder. remove_chat: return `threadId` to the thread list. Omit `threadId` for this thread.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals(["rename", "close", "add_chat", "remove_chat"]),
    workspaceId: Schema.optional(ChatWorkspaceId),
    name: Schema.optional(ChatWorkspaceName),
    threadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({ workspaces: Schema.Array(ChatWorkspace) }),
})
  .annotate(Tool.Title, "Update a workspace")
  .annotate(Tool.Destructive, true);

export const ChatWorkspaceToolkit = Toolkit.make(
  WorkspaceListTool,
  WorkspaceCreateTool,
  WorkspaceUpdateTool,
);
