import { appAtomRegistry } from "../../state/registry.ts";
import { useAtom, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  tabButtons,
  closeSideTab,
  mainDraftEdit,
  mainThreadRef,
  mobileThreadTabs,
  switchThreadTab,
  canStartSideChat,
  type ToolParams,
  sideMenu,
  tabLayoutChoices,
  threadTabHistory,
  threadToolTarget,
  visitSideTab,
  type MobileThreadTab,
  type ThreadTool,
} from "@t3tools/client-runtime/mobile-thread-tabs";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useEffectEvent } from "react";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import type { DetailRoutes } from "../../routes.ts";
import { readDraftAttachments } from "../../state/composerAttachments.ts";
import {
  composerDraftsAtom,
  readComposerDraft,
  composerDraftsReadyAtom,
} from "../../state/composerDrafts.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { composerDraftKey } from "../../state/threadRun.ts";
import { environmentThreadShells, environmentThreadDetails } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { alert, chooseOption } from "../../ui/uikit.ts";
import { globalVoiceSession } from "../voice/voiceSession.ts";
import { queueComposerDraft } from "./Composer.tsx";

function useOpenTab(main: ScopedThreadRef, active: string) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  return (tab: MobileThreadTab) => {
    if (active === tab.key) return;
    const stack = navigation.getState();
    if (stack && navigation.isFocused())
      navigation.dispatch(switchThreadTab(stack, main, tab, "nitro"));
  };
}

export function useThreadTabs(ref: ScopedThreadRef, tool?: ThreadTool) {
  const m = useMessages();
  const focused = useIsFocused();
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(ref));
  const main = mainThreadRef(ref, shell);
  const parent = useAtomValue(environmentThreadShells.quietThreadShellAtom(main));
  const chats = useAtomValue(environmentThreadShells.sideChatsAtom(main));
  const key = scopedThreadKey(main);
  const sourceKey = scopedThreadKey(ref);
  const [history, update] = useAtom(threadTabHistory(key));
  const model = mobileThreadTabs({ main, shell, chats, tool, history, m });
  const record = useEffectEvent(() => {
    const current = model.current;
    if (current && (current.kind !== "terminal" || current.terminalId))
      update((old) => visitSideTab(old, current));
  });
  const loadedShell = shell !== null;
  useEffect(() => {
    if (focused && loadedShell && model.active !== "main") record();
  }, [focused, loadedShell, model.active]);
  const open = useOpenTab(main, model.active);
  const layout = useAtomValue(preferencesAtom, (p) => p.threadTabLayout);
  const choices = tabLayoutChoices(
    layout,
    m,
    (threadTabLayout) => void savePreferences({ threadTabLayout }),
  );
  const canOperate = useEnvironmentScope(main.environmentId, AuthOrchestrationOperateScope);
  const readTerminal = useEnvironmentScope(main.environmentId, AuthTerminalReadScope);
  const operateTerminal = useEnvironmentScope(main.environmentId, AuthTerminalOperateScope);
  const loaded = useAtomValue(composerDraftsReadyAtom);
  const empty = useAtomValue(composerDraftsAtom, (drafts) => !drafts[key]?.text);
  const hasText = useAtomValue(composerDraftsAtom, (drafts) =>
    Boolean(drafts[sourceKey]?.text.trim()),
  );
  const requestsAtom = environmentThreadDetails.pendingRequestsAtom(main);
  const configAtom = serverEnvironment.configValueAtom(main.environmentId);
  const detailAtom = environmentThreadDetails.threadAtom(main);
  const supports = useAtomValue(
    configAtom,
    (config) => config?.environment.capabilities.sideChats === true,
  );
  const ready = useAtomValue(detailAtom, (detail) => canStartSideChat(parent, detail, supports));
  const pending = useAtomValue(
    requestsAtom,
    (requests) => !!(requests?.approvals.length || requests?.userInputs.length),
  );
  const canWrite =
    canOperate &&
    loaded &&
    parent !== null &&
    !pending &&
    !parent.hasPendingApprovals &&
    !parent.hasPendingUserInput;
  function unavailable() {
    const message = m(msg("This action is unavailable."));
    alert(m(msg("Open in Side")), message);
  }
  function edit(action: "move" | "ask" | "start") {
    const requests = appAtomRegistry.get(requestsAtom);
    const live = appAtomRegistry.get(environmentThreadShells.threadShellAtom(main));
    if (
      !live ||
      live.hasPendingApprovals ||
      live.hasPendingUserInput ||
      requests?.approvals.length ||
      requests?.userInputs.length
    )
      return unavailable();
    if (
      action === "start" &&
      !canStartSideChat(
        live,
        appAtomRegistry.get(detailAtom),
        appAtomRegistry.get(configAtom)?.environment.capabilities.sideChats === true,
      )
    )
      return unavailable();
    const voice = globalVoiceSession.getSnapshot();
    if (
      !canWrite ||
      voice.ownerKey === key ||
      voice.pendingSend?.ownerKey === key ||
      composerDraftKey(main) !== key
    )
      return unavailable();
    const source = readComposerDraft(sourceKey);
    const destination = readComposerDraft(key);
    if (
      action === "move" &&
      (voice.ownerKey === sourceKey ||
        voice.pendingSend?.ownerKey === sourceKey ||
        composerDraftKey(ref) !== sourceKey ||
        source.records.length ||
        readDraftAttachments(sourceKey).length)
    )
      return unavailable();
    if (action === "start" && (destination.records.length || readDraftAttachments(key).length))
      return unavailable();
    const next = mainDraftEdit(action, destination.text, source.text, model, m);
    if (next === null) return unavailable();
    queueComposerDraft(main, next, "append");
    if (action === "move") queueComposerDraft(ref, "");
    open(model.mainTab);
  }
  const menu = sideMenu(model, m, open, {
    canUseTerminal: readTerminal || operateTerminal,
    canWrite,
    canStart: empty && ready,
    canMove: hasText,
    edit,
    close: () => {
      update((old) => closeSideTab(old, model.active));
      open(model.mainTab);
    },
  });
  const title = m(msg("Open in Side"));
  function showMenu() {
    const items = [...menu, ...choices.items];
    void chooseOption(
      title,
      items.map((item) => ({
        title: item.title,
        selected: "selected" in item && item.selected === true,
      })),
    ).then((index) => items[index]?.onPress());
  }
  return {
    model,
    open,
    choices,
    showMenu,
    parent,
    menuItem: { id: "open-side", title, icon: "plus", onPress: showMenu },
  };
}

export function ThreadToolTabs({ terminalId }: { readonly terminalId?: string | undefined }) {
  const route = useRoute();
  const params = route.params as ToolParams;
  const tool = params?.threadId
    ? threadToolTarget(route.name, terminalId ? { ...params, terminalId } : params)
    : undefined;
  return tool ? (
    <ToolBar
      thread={{ environmentId: params.environmentId, threadId: params.threadId }}
      tool={tool}
    />
  ) : null;
}

function ToolBar(props: { readonly thread: ScopedThreadRef; readonly tool: ThreadTool }) {
  const tabs = useThreadTabs(props.thread, props.tool);
  return <ThreadTabBar tabs={tabs} />;
}

export function ThreadTabBar({ tabs }: { readonly tabs: ReturnType<typeof useThreadTabs> }) {
  const m = useMessages();
  const theme = useTheme();
  const insets = useSafeArea("top", "left", "right");
  const { model, choices, open, showMenu } = tabs;
  if (choices.collapsed)
    return !model.current || model.current.kind === "chat" ? null : (
      <Pressable
        accessibilityTitle={tabs.menuItem.title}
        onPress={showMenu}
        layout={{
          paddingTop: insets.top,
          height: insets.top + 34,
          flexDirection: "row",
          justifyContent: "center",
          alignItems: "center",
          gap: 6,
        }}
        style={{ background: theme.screen }}
      >
        <Icon name="chevron.down" size={12} color={theme.input} />
        <Text color={theme.input} fontSize={13}>
          {tabs.menuItem.title}
        </Text>
      </Pressable>
    );
  const { primary, secondary } = tabButtons(model, open, showMenu, m);
  const grouped = !choices.single;
  function button(item: (typeof primary)[number] | (typeof secondary)[number], segment: boolean) {
    const color = item.selected ? (segment ? theme.foreground : theme.input) : theme.muted;
    return (
      <Pressable
        key={item.key}
        onPress={item.onPress}
        onLongPress={showMenu}
        accessibilityTitle={item.title}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 5,
          height: segment ? 32 : 38,
          ...(segment ? { flex: 1 } : { maxWidth: 180, paddingLeft: 10, paddingRight: 10 }),
        }}
        style={segment && item.selected ? { background: theme.screen, cornerRadius: 8 } : undefined}
      >
        <Icon name={item.icon} size={14} color={color} />
        <Text numberOfLines={1} fontSize={13} color={color} layout={{ flexShrink: 1 }}>
          {item.title}
        </Text>
        {"pending" in item && item.pending ? (
          <View
            layout={{ width: 6, height: 6 }}
            style={{ background: theme.warning, cornerRadius: 3 }}
          />
        ) : null}
        {!segment && item.selected ? (
          <View
            layout={{ position: "absolute", left: 6, right: 6, bottom: 0, height: 2 }}
            style={{ background: theme.input, cornerRadius: 1 }}
          />
        ) : null}
      </Pressable>
    );
  }
  return (
    <View
      layout={{
        paddingTop: insets.top + 2,
        paddingLeft: insets.left + 10,
        paddingRight: insets.right + 10,
        paddingBottom: 3,
      }}
      style={{ background: theme.screen }}
    >
      {grouped ? (
        <View
          layout={{ flexDirection: "row", padding: 3 }}
          style={{ background: theme.subtle, cornerRadius: 11 }}
        >
          {primary.map((item) => button(item, true))}
        </View>
      ) : null}
      {!grouped || model.current ? (
        <View layout={{ flexDirection: "row", alignItems: "center" }}>
          {grouped ? null : button(primary[0], false)}
          <ScrollView
            showsHorizontalScrollIndicator={false}
            contentInsetAdjustmentBehavior="never"
            layout={{ flex: 1, flexDirection: "row", height: 38 }}
          >
            <ScrollViewContent layout={{ flexDirection: "row", alignItems: "center" }}>
              {secondary.map((item) => button(item, false))}
            </ScrollViewContent>
          </ScrollView>
          <Pressable
            accessibilityTitle={tabs.menuItem.title}
            onPress={showMenu}
            layout={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}
          >
            <Icon name="plus" size={16} color={theme.foreground} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

export function SideRecipient({ tabs }: { readonly tabs: ReturnType<typeof useThreadTabs> }) {
  const theme = useTheme();
  const m = useMessages();
  const { model, open } = tabs;
  if (!model.child) return null;
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 12,
        paddingRight: 12,
        height: 36,
      }}
      style={{ background: theme.subtle, cornerRadius: 12 }}
    >
      <Icon name="bubble.left" size={14} color={theme.input} />
      <Text fontSize={13} color={theme.input} layout={{ flex: 1 }} numberOfLines={1}>
        {m(msg("Side chat"))} · {model.child.title}
      </Text>
      <Pressable
        onPress={() => open(model.mainTab)}
        accessibilityTitle={m(msg("Back to Main"))}
        layout={{ flexDirection: "row", gap: 4, alignItems: "center", height: 36 }}
      >
        <Icon name="arrow.uturn.backward" size={13} color={theme.input} />
        <Text fontSize={13} color={theme.input}>
          {model.mainTab.title}
        </Text>
      </Pressable>
    </View>
  );
}
