import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentChatWorkspace } from "@t3tools/client-runtime/state/chat-workspaces";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import {
  findAppBarMenuItem,
  menuActionsFromAppBarItems,
} from "../../components/ui/menuActionItems";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import {
  chatWorkspaceActivityAtom,
  chatWorkspaceEnvironment,
  chatWorkspacesAtom,
  useCanCreateChatWorkspace,
  useChatWorkspacePlace,
} from "../../state/chatWorkspaces";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import {
  selectedThreadRowColors,
  THREAD_LIST_ROW_CONTENT_CLASS_NAME,
} from "../threads/thread-list-row-appearance";
import { ThreadListSectionDivider, useThreadRowMetrics } from "../threads/thread-list-items";
import { useThreadListShelfPreferences } from "../threads/use-thread-list-shelf-preferences";
import {
  newWorkspaceChatParams,
  useChatWorkspaceMenuItems,
  useOpenNewChatWorkspace,
} from "./chatWorkspaceActions";
import { CHAT_WORKSPACE_ICON, chatWorkspaceKey } from "./chatWorkspaceParams";

/** The Workspaces section, above the thread rows of every thread list. */
export type ChatWorkspaceListItem =
  | { readonly type: "list-workspaces-header"; readonly key: string }
  | {
      readonly type: "list-workspace";
      readonly key: string;
      readonly workspace: EnvironmentChatWorkspace;
      readonly project: EnvironmentProject;
      readonly projectName: string;
      /** Its page or one of its chats is open beside the list. */
      readonly selected: boolean;
    }
  | { readonly type: "list-threads-header"; readonly key: string };

const NO_ITEMS: ReadonlyArray<ChatWorkspaceListItem> = [];

export function useChatWorkspaceListItems(input: {
  /** Searching and selecting threads leave the section out. */
  readonly hidden: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs: ReadonlyArray<ScopedProjectRef> | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly selectedWorkspaceKey: string | null;
  readonly selectedThreadKey: string | null;
  readonly hasThreadRows: boolean;
}): ReadonlyArray<ChatWorkspaceListItem> {
  const workspaces = useAtomValue(chatWorkspacesAtom);
  if (input.hidden) return NO_ITEMS;
  const rows = workspaces.flatMap((workspace): ChatWorkspaceListItem[] => {
    const { environmentId, projectId } = workspace;
    const projectKey = scopedProjectKey(environmentId, projectId);
    const project = input.projectByKey.get(projectKey);
    const listed =
      project !== undefined &&
      (input.environmentId === null || input.environmentId === environmentId) &&
      (input.projectRefs === null ||
        input.projectRefs.some(
          (ref) => ref.environmentId === environmentId && ref.projectId === projectId,
        ));
    if (!listed) return [];
    const key = chatWorkspaceKey(environmentId, workspace.id);
    return [
      {
        type: "list-workspace",
        key: `list-workspace:${key}`,
        workspace,
        project,
        projectName: input.projectDisplayNameByKey.get(projectKey) ?? project.title,
        selected:
          input.selectedWorkspaceKey === key ||
          workspace.threadIds.some(
            (threadId) => scopedThreadKey(environmentId, threadId) === input.selectedThreadKey,
          ),
      },
    ];
  });
  if (rows.length === 0) return NO_ITEMS;
  return [
    { type: "list-workspaces-header", key: "list-workspaces-header" },
    ...rows,
    ...(input.hasThreadRows
      ? [{ type: "list-threads-header" as const, key: "list-threads-header" }]
      : []),
  ];
}

export function isChatWorkspaceListItem(item: {
  readonly type: string;
}): item is ChatWorkspaceListItem {
  return (
    item.type === "list-workspaces-header" ||
    item.type === "list-workspace" ||
    item.type === "list-threads-header"
  );
}

export function chatWorkspaceListItemsAreEqual(
  previous: ChatWorkspaceListItem,
  item: ChatWorkspaceListItem,
) {
  if (previous.type !== "list-workspace" || item.type !== "list-workspace") {
    return previous.type === item.type;
  }
  return (
    previous.workspace === item.workspace &&
    previous.project === item.project &&
    previous.projectName === item.projectName &&
    previous.selected === item.selected
  );
}

export function ChatWorkspaceListItemRow(props: {
  readonly item: ChatWorkspaceListItem;
  readonly pane: "screen" | "sidebar";
}) {
  const m = useMessages();
  const { item, pane } = props;
  if (item.type === "list-workspaces-header") return <WorkspacesHeader pane={pane} />;
  if (item.type === "list-threads-header") {
    return <ThreadListSectionDivider label={m(msg("Threads"))} pane={pane} />;
  }
  return (
    <ChatWorkspaceRow
      workspace={item.workspace}
      project={item.project}
      projectName={item.projectName}
      selected={item.selected}
      pane={pane}
    />
  );
}

function WorkspacesHeader(props: { readonly pane: "screen" | "sidebar" }) {
  const gt = useGT();
  const canCreate = useCanCreateChatWorkspace();
  const openNewWorkspace = useOpenNewChatWorkspace();
  const sidebarPane = props.pane === "sidebar";
  return (
    <View className={cn("min-h-8 flex-row items-center", sidebarPane ? "pl-3 pr-1" : "pl-5 pr-3")}>
      <Text
        accessibilityRole="header"
        className={cn(
          "min-w-0 flex-1 text-xs font-t3-medium",
          sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted",
        )}
        numberOfLines={1}
      >
        <T>Workspaces</T>
      </Text>
      {canCreate ? (
        <Pressable
          accessibilityLabel={gt`New workspace`}
          accessibilityRole="button"
          className="h-10 w-8 items-center justify-center"
          onPress={openNewWorkspace}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <SymbolView
            name="plus"
            size={14}
            tintColorClassName={
              sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
            }
            type="monochrome"
          />
        </Pressable>
      ) : null}
    </View>
  );
}

const SCREEN_ROW_COLORS = {
  foregroundClassName: "text-foreground",
  mutedForegroundClassName: "text-foreground-muted",
  mutedIconTintClassName: "accent-foreground-muted",
};
const SIDEBAR_ROW_COLORS = {
  foregroundClassName: "text-drawer-foreground",
  mutedForegroundClassName: "text-drawer-foreground-muted",
  mutedIconTintClassName: "accent-drawer-foreground-muted",
};

function ChatWorkspaceRow(props: {
  readonly workspace: EnvironmentChatWorkspace;
  readonly project: EnvironmentProject;
  readonly projectName: string;
  readonly selected: boolean;
  readonly pane: "screen" | "sidebar";
}) {
  const { workspace } = props;
  const { environmentId } = workspace;
  const gt = useGT();
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const menuItemsOf = useChatWorkspaceMenuItems();
  const { projectIconSize } = useThreadRowMetrics();
  const { boringSidebarEnabled } = useThreadListShelfPreferences();
  const canManage = useAtomValue(chatWorkspaceEnvironment.canManageAtom(environmentId));
  const { waiting, working } = useAtomValue(chatWorkspaceActivityAtom(workspace.id));
  const place = useChatWorkspacePlace(
    environmentId,
    boringSidebarEnabled ? null : (workspace.worktreePath ?? props.project.workspaceRoot),
    props.projectName,
  );
  const sidebarPane = props.pane === "sidebar";
  // The phone's list keeps no row selected.
  const selected = props.selected && sidebarPane;
  const colors = selected
    ? selectedThreadRowColors
    : sidebarPane
      ? SIDEBAR_ROW_COLORS
      : SCREEN_ROW_COLORS;
  const items = canManage
    ? [
        {
          id: "new-chat",
          title: m(msg("New chat")),
          icon: "square.and.pencil",
          onPress: () =>
            selectDetail({ name: "Thread", params: newWorkspaceChatParams(workspace) }),
        },
        ...menuItemsOf(workspace),
      ]
    : [];
  const runItem = (id: string) => findAppBarMenuItem(items, id)?.onPress();
  const row = (
    <RowPressable
      accessibilityActions={items.map(({ id, title }) => ({ name: id, label: title }))}
      accessibilityLabel={[
        workspace.name,
        place,
        waiting > 0
          ? gt`${{ count: waiting }} waiting for you`
          : working
            ? gt({ context: "thread status" })`Working`
            : null,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      className={cn(
        // Android insets and rounds every thread row; see THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE.
        "android:mx-2 android:my-0.5 android:rounded-[20px]",
        sidebarPane
          ? cn("rounded-xl px-3 py-2.5", selected ? "bg-thread-selected" : "bg-drawer")
          : cn("bg-screen", THREAD_LIST_ROW_CONTENT_CLASS_NAME),
      )}
      interactionClassName={sidebarPane ? "bg-thread-hover" : "bg-row-hover"}
      interactionOpacity={selected ? 0 : 1}
      onAccessibilityAction={({ nativeEvent }) => runItem(nativeEvent.actionName)}
      onPress={() =>
        selectDetail({
          name: "ChatWorkspace",
          params: { environmentId: String(environmentId), workspaceId: String(workspace.id) },
        })
      }
    >
      <View className="flex-row items-center gap-2.5">
        <SymbolView
          name={CHAT_WORKSPACE_ICON}
          size={projectIconSize}
          tintColorClassName={colors.mutedIconTintClassName}
          type="monochrome"
        />
        <View className="min-w-0 flex-1">
          <Text
            className={cn("text-base font-t3-medium", colors.foregroundClassName)}
            numberOfLines={1}
          >
            {workspace.name}
          </Text>
          {boringSidebarEnabled ? null : (
            <Text className={cn("text-xs", colors.mutedForegroundClassName)} numberOfLines={1}>
              {place}
            </Text>
          )}
        </View>
        {waiting > 0 ? (
          <Text
            className={cn(
              "text-xs font-t3-bold tabular-nums",
              selected ? selectedThreadRowColors.foregroundClassName : "text-warning-foreground",
            )}
          >
            {waiting}
          </Text>
        ) : working ? (
          <View className="h-1.5 w-1.5 rounded-full bg-adaptive-sky-600-400" />
        ) : null}
      </View>
    </RowPressable>
  );
  if (items.length === 0) return row;
  return (
    <Menu
      shouldOpenOnLongPress
      title={workspace.name}
      actions={menuActionsFromAppBarItems(items)}
      onPressAction={({ nativeEvent }) => runItem(nativeEvent.event)}
    >
      {row}
    </Menu>
  );
}
