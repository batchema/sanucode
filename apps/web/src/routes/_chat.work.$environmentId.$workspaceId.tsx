import { createFileRoute, Navigate } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { useProject } from "../state/entities";
import { chatWorkspaceEnvironment } from "../state/chatWorkspaces";
import { useRightPanelStore, workspaceSessionRef } from "../rightPanelStore";
import { WorkspaceToolContext } from "../components/work/toolContext";
import { WorkDesk } from "../components/work/WorkDesk";

export const Route = createFileRoute("/_chat/work/$environmentId/$workspaceId")({
  validateSearch: (search): { chat?: string } =>
    typeof search.chat === "string" ? { chat: search.chat } : {},
  component: WorkspacePage,
});

function WorkspacePage() {
  const { environmentId, workspaceId } = Route.useParams();
  const { chat } = Route.useSearch();
  const workspace = useRightPanelStore((s) =>
    Object.values(s.workspacesByCheckout).find(
      (w) => w.environmentId === environmentId && w.id === workspaceId,
    ),
  );
  const project = useProject(
    workspace ? scopeProjectRef(workspace.environmentId, workspace.projectId) : null,
  );
  const list = useAtomValue(
    chatWorkspaceEnvironment.environmentWorkspacesAtom(EnvironmentId.make(environmentId)),
  );
  // Creation opens the local workspace before the server list necessarily includes it.
  if (!workspace && list && !list.some((w) => w.id === workspaceId))
    return <Navigate replace to="/" />;
  if (!workspace || !project) return null;
  const session = workspaceSessionRef({ environmentId: workspace.environmentId, id: workspace.id });
  const worktreePath = workspace.cwd === project.workspaceRoot ? null : workspace.cwd;
  return (
    <WorkspaceToolContext value={{ ref: session, projectId: project.id, worktreePath }}>
      <WorkDesk
        key={JSON.stringify([environmentId, workspaceId])}
        workspace={workspace}
        project={project}
        initialChat={chat}
        session={session}
        worktreePath={worktreePath}
      />
    </WorkspaceToolContext>
  );
}
