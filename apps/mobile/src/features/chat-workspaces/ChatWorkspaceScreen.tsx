import { useAtomValue } from "@effect/atom-react";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { EnvironmentChatWorkspace } from "@t3tools/client-runtime/state/chat-workspaces";
import {
  resolveThreadListRowStatus,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { type ReactNode, useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { LoadingScreen } from "../../components/LoadingScreen";
import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import {
  findAppBarMenuItem,
  menuActionsFromAppBarItems,
} from "../../components/ui/menuActionItems";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import {
  chatWorkspaceEnvironment,
  pendingTaskWorkspaceId,
  useChatWorkspace,
  useChatWorkspacePlace,
  useWorkspaceChats,
} from "../../state/chatWorkspaces";
import { type PendingNewTask, usePendingNewTasks } from "../../state/use-pending-new-tasks";
import { fileRoutePathSegments } from "../files/filePath";
import { FileTreeBrowser } from "../files/FileTreeBrowser";
import { useFilesBrowser } from "../files/useFilesBrowser";
import { usePendingTaskListActions } from "../home/usePendingTaskListActions";
import { useThreadListActions } from "../home/useThreadListActions";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import {
  useAndroidWorkspaceBack,
  useWorkspaceBackNavigation,
} from "../layout/workspace/useAndroidWorkspaceNavigation";
import { ThreadRowStatus, threadRowStatusLabel } from "../threads/thread-list-items";
import {
  newWorkspaceChatParams,
  returnChatToThreads,
  useChatWorkspaceMenuItems,
} from "./chatWorkspaceActions";
import { chatWorkspaceKey, type ChatWorkspaceParams } from "./chatWorkspaceParams";

const LATEST_CHAT_COUNT = 3;

// Selecting another workspace reuses this route, so its search and expanded chats are keyed.
export function ChatWorkspaceScreen({ route }: StaticScreenProps<ChatWorkspaceParams>) {
  const { environmentId, workspaceId } = route.params;
  return (
    <ChatWorkspacePage key={chatWorkspaceKey(environmentId, workspaceId)} params={route.params} />
  );
}

/** A workspace: its latest chats, then the files of its folder. */
function ChatWorkspacePage({ params }: { readonly params: ChatWorkspaceParams }) {
  const gt = useGT();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const { layout } = useAdaptiveWorkspaceLayout();
  const returnToList = useAndroidWorkspaceBack();
  const leave = useWorkspaceBackNavigation();
  const bottomInset = useUnadjustedBottomInset();
  const environmentId = EnvironmentId.make(params.environmentId);
  const { workspace, project, folder } = useChatWorkspace(params);
  const canManage = useAtomValue(chatWorkspaceEnvironment.canManageAtom(environmentId));
  const menuItemsOf = useChatWorkspaceMenuItems();
  const [searchQuery, setSearchQuery] = useState("");
  const projectName = project?.title ?? "";
  const cwd = folder ?? null;
  const place = useChatWorkspacePlace(environmentId, cwd, projectName);
  const { access, entryActions, treeProps } = useFilesBrowser({
    environmentId,
    cwd,
    projectName,
    searchQuery,
    listed: true,
    onSelectFile: (path) =>
      navigation.navigate("ChatWorkspaceFile", {
        ...params,
        path: fileRoutePathSegments(projectPanelPath(path)),
      }),
  });

  const onBack = layout.usesSplitView ? undefined : returnToList;
  const closed = workspace === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaves the page once another device, an agent or its own menu closes the workspace
  useEffect(() => {
    if (closed && focused) leave();
  }, [closed, focused, leave]);

  if (!workspace) {
    // Its machine can be offline, so the page keeps a way back while it waits.
    return (
      <View className="flex-1">
        <AppBar title="" onBack={onBack} hideBottomBorder />
        <ScreenContent>
          <LoadingScreen
            embedded
            message={gt`Opening workspace…`}
            messagePlacement="above-spinner"
          />
        </ScreenContent>
      </View>
    );
  }

  const refresh = { accessibilityLabel: gt`Refresh files`, onPress: treeProps.onRefresh };
  return (
    <View className="flex-1">
      <AppBar
        title={workspace.name}
        subtitle={place}
        onBack={onBack}
        hideBottomBorder
        matchSearchSurface
        menus={[
          ...(entryActions ? [entryActions.newEntryMenu] : []),
          ...(canManage
            ? [
                {
                  title: gt`Workspace actions for ${{ name: workspace.name }}`,
                  icon: "ellipsis" as const,
                  // Android's own refresh entry would add a second overflow button.
                  items: [
                    ...(Platform.OS === "android"
                      ? [
                          {
                            id: "refresh",
                            title: refresh.accessibilityLabel,
                            icon: "arrow.clockwise" as const,
                            onPress: refresh.onPress,
                          },
                        ]
                      : []),
                    ...menuItemsOf(workspace),
                  ],
                },
              ]
            : []),
        ]}
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          placeholder: gt`Search files`,
          closeAccessibilityLabel: gt`Close file search`,
          clearAccessibilityLabel: gt`Clear file search`,
        }}
        refresh={canManage ? undefined : refresh}
      />
      <ScreenContent avoidsKeyboard>
        <FileTreeBrowser
          {...treeProps}
          error={
            access.canReadFiles || access.isPending
              ? treeProps.error
              : (access.error ?? gt`This connection cannot read host files.`)
          }
          isPending={treeProps.isPending || access.isPending || cwd === null}
          bottomPadding={bottomInset}
          header={
            <>
              <WorkspaceChats workspace={workspace} canStart={canManage} />
              <GroupTitle>
                <T>Files</T>
              </GroupTitle>
            </>
          }
        />
      </ScreenContent>
    </View>
  );
}

function WorkspaceChats(props: {
  readonly workspace: EnvironmentChatWorkspace;
  readonly canStart: boolean;
}) {
  const { workspace } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const chats = useWorkspaceChats(workspace);
  const unsent = usePendingNewTasks().filter(
    (task) =>
      task.environmentId === workspace.environmentId &&
      pendingTaskWorkspaceId(task) === workspace.id,
  );
  const [showsAll, setShowsAll] = useState(false);
  // Pushed, so Back returns here.
  const openChat = (params: ReactNavigation.RootParamList["Thread"]) =>
    navigation.dispatch(StackActions.push("Thread", params));
  const { openPendingTask } = usePendingTaskListActions(openChat);
  const { renameThread, archiveThread, confirmDeleteThread } = useThreadListActions();
  const chatMenuItems = (chat: EnvironmentThreadShell) =>
    [
      {
        id: "rename",
        title: m(msg("Rename")),
        icon: "pencil",
        onPress: () => renameThread(chat),
      },
      {
        id: "return-to-threads",
        title: m(msg("Return to threads")),
        icon: "arrow.uturn.backward",
        onPress: () => returnChatToThreads(chat),
      },
      {
        id: "archive",
        title: m(msg({ context: "verb, thread action" })`Archive`),
        icon: "archivebox",
        onPress: () => void archiveThread(chat),
      },
      {
        id: "delete",
        title: m(msg({ context: "verb, thread action" })`Delete`),
        icon: "trash",
        destructive: true,
        onPress: () => confirmDeleteThread(chat),
      },
    ] satisfies AppBarMenuItem[];
  return (
    <>
      <GroupTitle>
        <T>Chats</T>
      </GroupTitle>
      {props.canStart ? (
        <GroupRow
          icon="square.and.pencil"
          title={gt`New chat`}
          onPress={() => openChat(newWorkspaceChatParams(workspace))}
        />
      ) : null}
      {unsent.map((task) => (
        <UnsentChatRow key={task.key} task={task} onPress={() => openPendingTask(task)} />
      ))}
      {(showsAll ? chats : chats.slice(0, LATEST_CHAT_COUNT)).map((chat) => (
        <ChatRow
          key={chat.id}
          chat={chat}
          menuItems={props.canStart ? chatMenuItems(chat) : []}
          onPress={() =>
            openChat({ environmentId: String(chat.environmentId), threadId: String(chat.id) })
          }
        />
      ))}
      {chats.length > LATEST_CHAT_COUNT ? (
        <GroupRow
          quiet
          icon={showsAll ? "chevron.up" : "chevron.down"}
          title={showsAll ? m(msg("Show less")) : m(msg("Show all"))}
          onPress={() => setShowsAll(!showsAll)}
        />
      ) : null}
    </>
  );
}

function ChatRow(props: {
  readonly chat: EnvironmentThreadShell;
  readonly menuItems: ReadonlyArray<AppBarMenuItem>;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { chat } = props;
  const status = resolveThreadListRowStatus(chat);
  const label = threadRowStatusLabel(status, {
    goalActive: chat.goal?.status === "active",
    unread: status === "ready" && threadHasUnseenCompletion(chat),
  });
  const title = chat.title || gt`Untitled thread`;
  const runItem = (id: string) => findAppBarMenuItem(props.menuItems, id)?.onPress();
  const row = (
    <GroupRow
      icon="text.bubble"
      title={title}
      accessibilityLabel={label?.label ? `${title}, ${m(label.label)}` : title}
      accessibilityActions={props.menuItems.flatMap(({ id, title }) =>
        title ? [{ name: id, label: title }] : [],
      )}
      onAccessibilityAction={runItem}
      onPress={props.onPress}
    >
      {label ? (
        <ThreadRowStatus
          environmentId={chat.environmentId}
          selected={false}
          value={{ kind: "run", label, timerStartedAt: null }}
        />
      ) : null}
      <Text className="text-xs text-foreground-tertiary">
        <RelativeTime timestamp={chat.updatedAt} />
      </Text>
    </GroupRow>
  );
  if (props.menuItems.length === 0) return row;
  return (
    <Menu
      shouldOpenOnLongPress
      title={title}
      actions={menuActionsFromAppBarItems(props.menuItems)}
      onPressAction={({ nativeEvent }) => runItem(nativeEvent.event)}
    >
      {row}
    </Menu>
  );
}

function UnsentChatRow(props: { readonly task: PendingNewTask; readonly onPress: () => void }) {
  const gt = useGT();
  const { task } = props;
  const state = task.kind === "draft" ? gt`Draft` : gt`Sends on reconnect`;
  return (
    <GroupRow
      icon="text.bubble"
      title={task.title}
      accessibilityLabel={`${task.title}, ${state}`}
      onPress={props.onPress}
    >
      <Text className="text-xs text-foreground-tertiary">{state}</Text>
    </GroupRow>
  );
}

function GroupTitle(props: { readonly children: ReactNode }) {
  return (
    <Text
      accessibilityRole="header"
      className="px-4 pb-1 pt-3 text-xs font-t3-medium text-foreground-muted"
    >
      {props.children}
    </Text>
  );
}

/** A row on the file tree's grid, so the chats and the files read as one list. */
function GroupRow(props: {
  readonly icon: AppSymbolName;
  readonly title: string;
  readonly accessibilityLabel?: string;
  readonly accessibilityActions?: ReadonlyArray<{ readonly name: string; readonly label: string }>;
  readonly onAccessibilityAction?: (name: string) => void;
  readonly quiet?: boolean;
  readonly onPress: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.title}
      accessibilityActions={props.accessibilityActions}
      onAccessibilityAction={({ nativeEvent }) =>
        props.onAccessibilityAction?.(nativeEvent.actionName)
      }
      className="mx-2 min-h-[46px] flex-row items-center gap-2 rounded-[12px] px-2 active:bg-subtle android:min-h-[48px]"
      onPress={props.onPress}
    >
      <View className="w-5 items-center">
        <SymbolView
          name={props.icon}
          size={props.quiet ? 13 : 17}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </View>
      <Text
        className={
          props.quiet
            ? "min-w-0 flex-1 text-sm font-t3-medium text-foreground-muted"
            : "min-w-0 flex-1 text-sm font-t3-medium text-foreground-secondary"
        }
        numberOfLines={1}
      >
        {props.title}
      </Text>
      {props.children}
    </Pressable>
  );
}
