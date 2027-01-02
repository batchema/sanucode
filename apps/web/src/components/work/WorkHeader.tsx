import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { Link, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { PanelRightOpen, Search } from "lucide-react";

import { isElectron } from "../../env";
import { requestNewWorkspace } from "../../newWorkspaceDialogStore";
import {
  type PanelWorkspace,
  rightPanelCheckoutKey,
  useRightPanelStore,
  workspaceLayoutRef,
} from "../../rightPanelStore";
import { chatWorkspaceEnvironment } from "../../state/chatWorkspaces";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { WorkspaceMenu } from "../chat/WorkspaceBar";
import { Button } from "../ui/button";
import { MenuItem } from "../ui/menu";

function WorkspaceLinks({ workspace }: { workspace: PanelWorkspace }) {
  const router = useRouter();
  const workspaces = useRightPanelStore((s) => s.workspacesByCheckout);
  const canManage = useAtomValue(chatWorkspaceEnvironment.canManageAtom(workspace.environmentId));
  return (
    <>
      {Object.values(workspaces)
        .filter((w) => w !== workspace)
        .map((w) => (
          <MenuItem
            key={scopedThreadKey(workspaceLayoutRef(w))}
            onClick={() =>
              void router.navigate({
                to: "/work/$environmentId/$workspaceId",
                params: { environmentId: w.environmentId, workspaceId: w.id },
              })
            }
          >
            <bdi>{w.name}</bdi>
          </MenuItem>
        ))}
      {canManage && (
        <MenuItem
          onClick={() =>
            requestNewWorkspace(scopeProjectRef(workspace.environmentId, workspace.projectId))
          }
        >
          <T>New workspace</T>
        </MenuItem>
      )}
      <MenuItem onClick={() => void router.navigate({ to: "/" })}>
        <T>Threads</T>
      </MenuItem>
    </>
  );
}

export function WorkHeader({
  workspace,
  showToggle,
  toggleRight,
  openPicker,
}: {
  workspace: PanelWorkspace;
  showToggle: boolean;
  toggleRight: () => void;
  openPicker: () => void;
}) {
  const gt = useGT();
  const { environmentId, cwd } = workspace;
  return (
    <WorkspacePageHeader
      electron={isElectron}
      className="gap-2 border-b border-border bg-muted/25 [--workspace-gutter-start:calc(env(safe-area-inset-left)+0.5rem)] [--workspace-gutter-end:calc(env(safe-area-inset-right)+0.5rem)] @5xl/desk:grid @5xl/desk:grid-cols-[minmax(0,1fr)_20rem_minmax(0,1fr)]"
    >
      <div className="flex min-w-0 items-center justify-self-start gap-2 [-webkit-app-region:no-drag]">
        <Link
          to="/"
          title={gt`Threads`}
          aria-label={gt`Threads`}
          className="shrink-0 rounded-md p-1 hover:bg-accent"
        >
          <img className="size-6" src="/icon.svg" alt="" />
        </Link>
        <WorkspaceMenu workspace={workspace} checkout={rightPanelCheckoutKey(environmentId, cwd)}>
          <WorkspaceLinks workspace={workspace} />
        </WorkspaceMenu>
      </div>
      <button
        type="button"
        onClick={openPicker}
        className="flex h-7 w-1/3 min-w-24 max-w-80 items-center gap-2 rounded-md border border-border bg-muted/75 px-2 text-xs text-muted-foreground hover:bg-accent @5xl/desk:w-full [-webkit-app-region:no-drag]"
      >
        <Search className="size-4" />
        <T>Go to file</T>
      </button>
      {showToggle && (
        <div className="ms-auto [-webkit-app-region:no-drag]">
          <Button
            variant="ghost-muted"
            size="icon-sm"
            title={gt`Show right sidebar`}
            aria-label={gt`Show right sidebar`}
            onClick={toggleRight}
          >
            <PanelRightOpen />
          </Button>
        </div>
      )}
    </WorkspacePageHeader>
  );
}
