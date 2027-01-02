import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PencilIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { closeWorkspace, startWorkspaceChat, workspaceChats } from "../../lib/workspaces";
import { requestRenameWorkspace } from "../../newWorkspaceDialogStore";
import type { PanelWorkspace } from "../../rightPanelStore";
import { chatWorkspaceEnvironment } from "../../state/chatWorkspaces";
import { readVisibleThreadShells } from "../../state/entities";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { WorkspaceBranchMenu } from "./WorkspaceBranchMenu";

interface WorkspaceMenuProps {
  readonly checkout: string;
  readonly workspace: PanelWorkspace;
}

export function WorkspaceBar(props: WorkspaceMenuProps & { readonly busy: boolean }) {
  const { checkout, workspace } = props;
  return (
    <div className="flex min-w-0 items-center gap-0.5 border-e border-border pe-1.5 me-1 [-webkit-app-region:no-drag]">
      <WorkspaceMenu checkout={checkout} workspace={workspace} />
      <WorkspaceBranchMenu
        environmentId={workspace.environmentId}
        cwd={workspace.cwd}
        busy={props.busy}
      />
    </div>
  );
}

export function WorkspaceMenu(props: WorkspaceMenuProps & { readonly children?: ReactNode }) {
  const { checkout, workspace } = props;
  const gt = useGT();
  const canManage = useAtomValue(chatWorkspaceEnvironment.canManageAtom(workspace.environmentId));
  return canManage || props.children ? (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="compact" />}
        className="min-w-0 max-w-56 shrink"
        aria-label={gt`Workspace ${{ name: workspace.name }}`}
      >
        <span className="truncate font-semibold" dir={textDirection(workspace.name)}>
          {workspace.name}
        </span>
        <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="start">
        {props.children}
        {canManage && (
          <>
            {props.children && <MenuSeparator />}
            <MenuItem onClick={() => requestRenameWorkspace(checkout)}>
              <PencilIcon />
              <T>Rename</T>
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => void closeWorkspace(workspace)}>
              <XIcon />
              <T>Close workspace</T>
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  ) : (
    <span
      className="min-w-0 max-w-56 truncate px-2 text-sm font-semibold"
      dir={textDirection(workspace.name)}
    >
      {workspace.name}
    </span>
  );
}

/** The chat header's title in a workspace: the open chat, and a list of the workspace's others. */
export function WorkspaceChatSwitcher(props: {
  readonly workspace: PanelWorkspace;
  readonly project: Pick<EnvironmentProject, "workspaceRoot"> | undefined;
  readonly activeThreadKey: string | null;
  readonly title: string;
}) {
  const { workspace } = props;
  const gt = useGT();
  const router = useRouter();
  const handleNewThread = useNewThreadHandler();
  const [chats, setChats] = useState<ReadonlyArray<EnvironmentThreadShell>>([]);
  const newChat = () => void startWorkspaceChat(handleNewThread, workspace, props.project);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Menu
        onOpenChange={(open) => {
          if (open) setChats(workspaceChats(readVisibleThreadShells(), workspace));
        }}
      >
        <MenuTrigger
          render={<Button variant="ghost" size="compact" />}
          className="min-w-0 max-w-full justify-start [-webkit-app-region:no-drag]"
          aria-label={gt`Chats in ${{ name: workspace.name }}`}
        >
          <h2 className="truncate text-sm font-medium" dir={textDirection(props.title)}>
            {props.title}
          </h2>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </MenuTrigger>
        <MenuPopup align="start" className="w-72">
          {chats.map((chat) => {
            const key = scopedThreadKey(scopeThreadRef(chat.environmentId, chat.id));
            return (
              <MenuItem
                key={key}
                onClick={() =>
                  void router.navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(scopeThreadRef(chat.environmentId, chat.id)),
                  })
                }
              >
                {key === props.activeThreadKey ? <CheckIcon /> : <span className="size-4" />}
                <span className="min-w-0 flex-1 truncate" dir={textDirection(chat.title)}>
                  {chat.title}
                </span>
                {chat.hasPendingApprovals || chat.hasPendingUserInput ? (
                  <span className="size-1.5 shrink-0 rounded-full bg-warning" />
                ) : isThreadWorking(chat) ? (
                  <span className="size-1.5 shrink-0 rounded-full bg-info" />
                ) : null}
              </MenuItem>
            );
          })}
          {chats.length > 0 ? <MenuSeparator /> : null}
          <MenuItem onClick={newChat}>
            <SquarePenIcon />
            <T>New chat</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`New chat`}
            className="shrink-0 [-webkit-app-region:no-drag]"
            onClick={newChat}
          />
        }
        label={gt`New chat in ${{ name: workspace.name }}`}
      >
        <SquarePenIcon />
      </SharedTooltipTrigger>
    </div>
  );
}

/** Hides a workspace's chat from its header, or shows it again from the end of main's tab bar. */
export function WorkspaceChatToggle(props: {
  readonly chatShown: boolean;
  readonly shortcutLabel: string | null;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const label = props.chatShown ? gt`Hide chat` : gt`Show chat`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size={props.chatShown ? "icon-xs" : "icon-sm"}
          variant={props.chatShown ? "ghost-muted" : "ghost"}
          aria-label={label}
          className="shrink-0 [-webkit-app-region:no-drag]"
          onClick={props.onToggle}
        />
      }
      label={
        props.shortcutLabel
          ? props.chatShown
            ? gt`Hide chat (${{ shortcut: props.shortcutLabel }})`
            : gt`Show chat (${{ shortcut: props.shortcutLabel }})`
          : label
      }
      side="bottom"
    >
      {props.chatShown ? <PanelRightCloseIcon /> : <PanelRightOpenIcon />}
    </SharedTooltipTrigger>
  );
}
