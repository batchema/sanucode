import { useAtomValue } from "@effect/atom-react";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import type { DetailRoutes } from "../../routes.ts";
import { chatWorkspaceEnvironment, type WorkspaceRef } from "../../state/chatWorkspaces.ts";
import { beginWorkspaceChat, pendingTasksAtom } from "../../state/newChat.ts";
import { useEnvironmentScopeDenied } from "../../state/server.ts";
import { useThreadListNow } from "../../state/threadList.ts";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { FilesBrowser, type LeadRow } from "../files/FilesScreen.tsx";
import { workspaceFolderAtom } from "../files/threadWorkspace.ts";
import { PendingTaskRow } from "../home/PendingTaskRow.tsx";
import { archiveThread, confirmDeleteThread, renameThread } from "../home/threadListActions.ts";
import { threadStatusEntry } from "../home/ThreadListRow.tsx";
import { returnChatToThreads, workspaceMenuItems } from "./workspaceActions.ts";
import { useWorkspacePlace, workspaceChatsAtom } from "./workspaceState.ts";

const LATEST_CHAT_COUNT = 3;
const NO_LEAD: ReadonlyArray<LeadRow> = [];

function SectionTitle(props: { readonly children: string; readonly first?: boolean }) {
  const theme = useTheme();
  return (
    <Text
      fontSize={13}
      fontWeight="medium"
      color={theme.muted}
      layout={{ paddingLeft: 16, paddingTop: props.first === true ? 4 : 16, paddingBottom: 6 }}
    >
      {props.children}
    </Text>
  );
}

/** A row on the file tree's grid, so the page reads as one list. */
function Row(props: {
  readonly icon?: string;
  readonly title: string;
  readonly quiet?: boolean;
  readonly onPress: () => void;
  readonly children?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View layout={{ paddingHorizontal: 8 }}>
      <Pressable
        onPress={props.onPress}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minHeight: 46,
          paddingHorizontal: 8,
        }}
        style={{ cornerRadius: 12, cornerCurve: "continuous" }}
      >
        <View layout={{ width: 20, alignItems: "center" }}>
          {props.icon === undefined ? null : (
            <Icon name={props.icon} size={17} color={theme.iconSubtle} />
          )}
        </View>
        <Text
          fontSize={14}
          fontWeight="medium"
          color={props.quiet === true ? theme.muted : theme.foreground}
          numberOfLines={1}
          iosRenderer="core-text"
          layout={{ flex: 1 }}
        >
          {props.title}
        </Text>
        {props.children}
      </Pressable>
    </View>
  );
}

function ChatRow(props: {
  readonly chat: EnvironmentThreadShell;
  readonly projectTitle: string;
  readonly nowMs: number;
  readonly canChange: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { chat } = props;
  const status = threadStatusEntry(chat);
  const title = chat.title || m(msg("Untitled thread"));
  const row = (
    <Row
      icon="text.bubble"
      title={title}
      onPress={() =>
        navigation.push("Thread", {
          environmentId: chat.environmentId,
          threadId: chat.id,
          title,
          subtitle: props.projectTitle,
        })
      }
    >
      {status === undefined ? null : (
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Icon name={status.icon} size={13} color={status.color(theme)} />
          <Text fontSize={13} fontWeight="bold" color={status.color(theme)}>
            {m(status.label)}
          </Text>
        </View>
      )}
      <Text fontSize={13} color={theme.tertiary}>
        {formatCompactRelativeTime(chat.updatedAt, m, props.nowMs)}
      </Text>
    </Row>
  );
  if (!props.canChange) return row;
  return (
    <ContextMenu
      title={title}
      items={[
        { id: "rename", title: m(msg("Rename")), systemImage: "pencil" },
        {
          id: "return-to-threads",
          title: m(msg("Return to threads")),
          systemImage: "arrow.uturn.backward",
        },
        {
          id: "archive",
          title: m(msg({ context: "verb, thread action" })`Archive`),
          systemImage: "archivebox",
        },
        {
          id: "delete",
          title: m(msg({ context: "verb, thread action" })`Delete`),
          systemImage: "trash",
          destructive: true,
        },
      ]}
      onSelect={(id) => {
        if (id === "rename") void renameThread(chat);
        if (id === "return-to-threads") void returnChatToThreads(chat);
        if (id === "archive") void archiveThread(chat);
        if (id === "delete") void confirmDeleteThread(chat);
      }}
    >
      {row}
    </ContextMenu>
  );
}

/** A workspace: its latest chats, then the files of its folder. */
export function WorkspaceScreen() {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, workspaceId } = useRoute().params as DetailRoutes["Workspace"];
  const [ref] = useState<WorkspaceRef>(() => ({ environmentId, workspaceId }));
  const focused = useIsFocused();
  const { workspace, project } = useAtomValue(workspaceFolderAtom(ref));
  const listed = useAtomValue(
    chatWorkspaceEnvironment.environmentWorkspacesAtom(environmentId),
    (list) => list !== null,
  );
  const canManage = useAtomValue(chatWorkspaceEnvironment.canManageAtom(environmentId));
  const cannotChat = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const projectTitle = project?.title ?? "";
  const place = useWorkspacePlace(ref, projectTitle);
  const chats = useAtomValue(workspaceChatsAtom(ref));
  const allPending = useAtomValue(pendingTasksAtom(undefined));
  const nowMs = Date.parse(useThreadListNow(chats, focused));
  const [showsAll, setShowsAll] = useState(false);

  // One just created can open before the machine's list has it, so only one seen here can close.
  const [seen, setSeen] = useState(workspace !== null);
  if (workspace !== null && !seen) setSeen(true);
  const closed = seen && listed && workspace === null;
  useEffect(() => {
    if (closed && focused) navigation.goBack();
  }, [closed, focused, navigation]);

  const lead = useMemo((): ReadonlyArray<LeadRow> => {
    if (workspace === null) return NO_LEAD;
    const pending = allPending.filter(
      (task) => task.environmentId === environmentId && task.workspace?.id === workspaceId,
    );
    const shown = showsAll ? chats : chats.slice(0, LATEST_CHAT_COUNT);
    return [
      {
        key: "chats",
        element: <SectionTitle first>{m(msg("Chats"))}</SectionTitle>,
      },
      ...(cannotChat
        ? []
        : [
            {
              key: "new-chat",
              element: (
                <Row
                  icon="square.and.pencil"
                  title={m(msg("New chat"))}
                  onPress={() => {
                    beginWorkspaceChat(workspace);
                    navigation.push("NewChat", undefined);
                  }}
                />
              ),
            },
          ]),
      ...pending.map((task) => ({
        key: task.key,
        element: (
          <PendingTaskRow
            task={task}
            showDivider={false}
            environmentLabel={null}
            machine={undefined}
            projectIconFallbacks={undefined}
            openDraft={() => navigation.push("NewChat", undefined)}
          />
        ),
      })),
      ...shown.map((chat) => ({
        key: `chat:${chat.id}`,
        element: (
          <ChatRow chat={chat} projectTitle={projectTitle} nowMs={nowMs} canChange={!cannotChat} />
        ),
      })),
      ...(chats.length > LATEST_CHAT_COUNT
        ? [
            {
              key: "show-all",
              element: (
                <Row
                  quiet
                  icon={showsAll ? "chevron.up" : "chevron.down"}
                  title={showsAll ? m(msg("Show less")) : m(msg("Show all"))}
                  onPress={() => setShowsAll(!showsAll)}
                />
              ),
            },
          ]
        : []),
      { key: "files", element: <SectionTitle>{m(msg("Files"))}</SectionTitle> },
    ];
  }, [
    workspace,
    allPending,
    environmentId,
    workspaceId,
    showsAll,
    chats,
    cannotChat,
    navigation,
    projectTitle,
    nowMs,
    m,
  ]);

  return (
    <FilesBrowser
      folder={ref}
      initialDirectory=""
      title={{ text: workspace?.name ?? "", subtitle: workspace === null ? "" : place }}
      {...(workspace !== null && canManage
        ? { menu: { title: m(msg("More actions")), items: workspaceMenuItems(workspace, m) } }
        : {})}
      lead={lead}
      onOpenFile={(path) => navigation.push("ThreadFile", { ...ref, path })}
    />
  );
}
