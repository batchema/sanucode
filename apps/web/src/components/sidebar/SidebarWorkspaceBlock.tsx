import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { workspaceActivity } from "@t3tools/client-runtime/state/chat-workspaces";
import { useParams } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  EllipsisIcon,
  PanelLeftIcon,
  PencilIcon,
  PlusIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { closeWorkspace, workspaceChats } from "../../lib/workspaces";
import { requestRenameWorkspace } from "../../newWorkspaceDialogStore";
import { type PanelWorkspace, useRightPanelStore } from "../../rightPanelStore";
import { chatWorkspaceEnvironment } from "../../state/chatWorkspaces";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { textDirection } from "~/textDirection";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** The workspaces, as places to open, above the thread inbox. */
export function SidebarWorkspaceBlock(props: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly routeThreadKey: string | null;
  readonly onOpenWorkspace: (workspace: PanelWorkspace) => void;
  readonly onNewChat: (workspace: PanelWorkspace) => void;
  readonly onNewWorkspace: () => void;
}) {
  const gt = useGT();
  const { environmentId, workspaceId } = useParams({ strict: false });
  const workspaces = useRightPanelStore((state) => state.workspacesByCheckout);
  const canCreate = useAtomValue(chatWorkspaceEnvironment.manageableEnvironmentIdsAtom).size > 0;
  const entries = Object.entries(workspaces)
    .flatMap(([checkout, workspace]) => {
      const project = props.projectByKey.get(`${workspace.environmentId}:${workspace.projectId}`);
      return project ? [{ checkout, workspace, project }] : [];
    })
    .toSorted((left, right) => left.workspace.createdAt.localeCompare(right.workspace.createdAt));
  if (entries.length === 0) return null;
  return (
    <div className="mb-1 flex flex-col gap-0.5" data-sidebar-workspaces>
      <div className="flex h-7 items-center ps-2 pe-0.5 text-xs font-medium text-sidebar-muted-foreground">
        <span className="flex-1">
          <T>Workspaces</T>
        </span>
        {canCreate ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`New workspace`}
                onClick={props.onNewWorkspace}
              />
            }
            label={gt`New workspace`}
          >
            <PlusIcon />
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {entries.map(({ checkout, workspace, project }) => (
        <SidebarWorkspace
          key={checkout}
          checkout={checkout}
          workspace={workspace}
          projectName={
            props.projectDisplayNameByKey.get(
              `${workspace.environmentId}:${workspace.projectId}`,
            ) ?? project.title
          }
          chats={workspaceChats(props.threads, workspace)}
          active={
            workspaceId !== undefined
              ? workspace.environmentId === environmentId && workspace.id === workspaceId
              : props.routeThreadKey !== null && workspace.chatKeys.includes(props.routeThreadKey)
          }
          onOpen={() => props.onOpenWorkspace(workspace)}
          onNewChat={() => props.onNewChat(workspace)}
        />
      ))}
      <div className="mt-2 flex h-7 items-center ps-2 text-xs font-medium text-sidebar-muted-foreground">
        <T>Threads</T>
      </div>
    </div>
  );
}

function SidebarWorkspace(props: {
  readonly checkout: string;
  readonly workspace: PanelWorkspace;
  readonly projectName: string;
  readonly chats: ReadonlyArray<EnvironmentThreadShell>;
  readonly active: boolean;
  readonly onOpen: () => void;
  readonly onNewChat: () => void;
}) {
  const gt = useGT();
  const { workspace } = props;
  const status = useEnvironmentQuery(
    vcsEnvironment.status({
      environmentId: workspace.environmentId,
      input: { cwd: workspace.cwd },
    }),
  );
  const branch = status.data?.refName ?? null;
  const { waiting, working } = workspaceActivity(props.chats);
  const canManage = useAtomValue(chatWorkspaceEnvironment.canManageAtom(workspace.environmentId));
  return (
    <div className="group/workspace relative flex items-center">
      <button
        type="button"
        onClick={props.onOpen}
        aria-current={props.active ? "page" : undefined}
        className={cn(
          "flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-1.5 ps-2 pe-9 text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.active && "bg-sidebar-row-active",
        )}
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-sidebar-border bg-background text-(--sidebar-icon-color)">
          <PanelLeftIcon className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className="truncate text-sm font-medium text-sidebar-foreground"
            dir={textDirection(workspace.name)}
          >
            {workspace.name}
          </span>
          <span className="flex min-w-0 items-center gap-1 text-xs text-secondary-label">
            <span className="truncate">{props.projectName}</span>
            {branch ? (
              <>
                <span aria-hidden>·</span>
                <span className="min-w-0 shrink truncate font-mono">{branch}</span>
              </>
            ) : null}
          </span>
        </span>
        {waiting > 0 ? (
          <span className="shrink-0 rounded-full bg-warning-surface px-1.5 text-2xs font-semibold text-warning-foreground tabular-nums">
            {waiting}
            <span className="sr-only">{gt` waiting for you`}</span>
          </span>
        ) : working ? (
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-info" />
        ) : null}
      </button>
      <Menu>
        <span className="absolute top-0 right-0.5 bottom-0 flex items-center opacity-0 group-any-hover/workspace:opacity-100 has-[:focus-visible]:opacity-100 has-[[data-popup-open]]:opacity-100 any-pointer-coarse:opacity-100">
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Workspace actions for ${{ name: workspace.name }}`}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
        </span>
        <MenuPopup align="end">
          <MenuItem onClick={props.onNewChat}>
            <SquarePenIcon />
            <T>New chat</T>
          </MenuItem>
          {canManage ? (
            <>
              <MenuItem onClick={() => requestRenameWorkspace(props.checkout)}>
                <PencilIcon />
                <T>Rename</T>
              </MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => void closeWorkspace(workspace)}>
                <XIcon />
                <T>Close workspace</T>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    </div>
  );
}
