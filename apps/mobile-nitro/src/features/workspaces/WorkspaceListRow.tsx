import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentChatWorkspace } from "@t3tools/client-runtime/state/chat-workspaces";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { selectSplitDetail, useSplitRole } from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { chatWorkspaceEnvironment, type WorkspaceRef } from "../../state/chatWorkspaces.ts";
import { beginWorkspaceChat } from "../../state/newChat.ts";
import { useEnvironmentScopeDenied } from "../../state/server.ts";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { SHELF_MIN_HEIGHT, SIDEBAR_EDGE_INSET } from "../home/ThreadListParts.tsx";
import { themeRowStyles } from "../home/ThreadListRow.tsx";
import { openNewWorkspace } from "./newWorkspaceDraft.ts";
import { WORKSPACE_ICON, workspaceMenuItems } from "./workspaceActions.ts";
import { useWorkspaceActivity, useWorkspacePlace } from "./workspaceState.ts";

export interface WorkspaceRowData {
  readonly workspace: EnvironmentChatWorkspace;
  readonly projectTitle: string;
  /** The page or one of the chats is open beside the list. */
  readonly selected: boolean;
  readonly sidebarPane: boolean;
}

/** The "Workspaces" heading, with a button for a new one, or "Threads" for the rows after them. */
export function WorkspacesHeader(props: {
  readonly section: "workspaces" | "threads";
  readonly sidebarPane: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const canCreate = useAtomValue(
    chatWorkspaceEnvironment.manageableEnvironmentIdsAtom,
    (ids) => ids.size > 0,
  );
  const color = props.sidebarPane ? theme.drawerForegroundMuted : theme.muted;
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: SHELF_MIN_HEIGHT,
        paddingLeft: props.sidebarPane ? SIDEBAR_EDGE_INSET : 20,
        paddingRight: props.sidebarPane ? 10 : 12,
      }}
    >
      <Text
        fontSize={13}
        fontWeight="medium"
        color={color}
        numberOfLines={1}
        iosRenderer="core-text"
        layout={{ flex: 1 }}
      >
        {props.section === "threads" ? m(msg("Threads")) : m(msg("Workspaces"))}
      </Text>
      {canCreate && props.section === "workspaces" ? (
        <Pressable
          onPress={openNewWorkspace}
          accessibilityTitle={m(msg("New workspace"))}
          layout={{ width: 32, height: 40, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="plus" size={14} color={color} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function WorkspaceListRow(props: WorkspaceRowData) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const splitRole = useSplitRole();
  const { workspace, selected, sidebarPane } = props;
  const { environmentId } = workspace;
  const ref: WorkspaceRef = { environmentId, workspaceId: workspace.id };
  const place = useWorkspacePlace(ref, props.projectTitle);
  const { waiting, working } = useWorkspaceActivity(ref);
  const canManage = useAtomValue(chatWorkspaceEnvironment.canManageAtom(environmentId));
  const cannotChat = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const styles = themeRowStyles(theme);
  const tone = !sidebarPane
    ? styles.screenTone
    : selected
      ? styles.sidebarSelectedTone
      : styles.sidebarTone;
  const items = [
    ...(cannotChat
      ? []
      : [
          {
            id: "new-chat",
            title: m(msg("New chat")),
            icon: "square.and.pencil",
            onPress: () => {
              beginWorkspaceChat(workspace);
              selectSplitDetail<DetailRoutes, "NewChat">(
                navigation,
                splitRole,
                "NewChat",
                undefined,
              );
            },
          },
        ]),
    ...(canManage ? workspaceMenuItems(workspace, m) : []),
  ];
  const row = (
    <Pressable
      onPress={() =>
        selectSplitDetail<DetailRoutes, "Workspace">(navigation, splitRole, "Workspace", ref)
      }
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: sidebarPane ? 12 : 20,
        paddingVertical: 8,
      }}
      style={
        !sidebarPane ? styles.screenBg : selected ? styles.sidebarSelectedBg : styles.sidebarBg
      }
    >
      <Icon name={WORKSPACE_ICON} size={20} color={tone.muted} />
      <View layout={{ flex: 1, gap: 2 }}>
        <Text
          fontSize={16}
          lineHeight={23}
          fontWeight="medium"
          color={tone.foreground}
          numberOfLines={1}
          iosRenderer="label"
        >
          {workspace.name}
        </Text>
        <Text fontSize={13} color={tone.muted} numberOfLines={1} iosRenderer="label">
          {place}
        </Text>
      </View>
      {waiting > 0 ? (
        <Text fontSize={13} fontWeight="bold" color={tone.status ?? theme.warningForeground}>
          {String(waiting)}
        </Text>
      ) : working ? (
        <View
          layout={{ width: 6, height: 6 }}
          style={{ background: tone.status ?? theme.working, cornerRadius: 3 }}
        />
      ) : null}
    </Pressable>
  );
  return (
    <View layout={sidebarPane ? { marginHorizontal: 8 } : {}}>
      {items.length === 0 ? (
        row
      ) : (
        <ContextMenu
          title={workspace.name}
          items={items.map(({ id, title, icon }) => ({ id, title, systemImage: icon }))}
          onSelect={(id) => items.find((item) => item.id === id)?.onPress()}
        >
          {row}
        </ContextMenu>
      )}
    </View>
  );
}
