import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { serverEnvironment } from "../../state/server";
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
import { useIsFocused, useNavigation, useRoute } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { BarInsetConsumed, useBarOverlap } from "../../components/ui/useBarInset";
import { useQuietThreadShell, useSideChats } from "../../state/entities";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { getQueuedRunEdit } from "../../state/queued-run-edit";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  composerDraftsAtom,
  composerDraftsLoadedAtom,
  getComposerDraftSnapshot,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { voiceInputAtom } from "../voice-input/VoiceInputProvider";

export function useTabLayout() {
  const prefs = useAtomValue(mobilePreferencesAtom);
  return AsyncResult.isSuccess(prefs) ? (prefs.value.threadTabLayout ?? "grouped") : "grouped";
}

function useOpenTab(main: ScopedThreadRef, active: string) {
  const navigation = useNavigation();
  return (tab: MobileThreadTab) => {
    if (active === tab.key) return;
    const stack = navigation.getState();
    if (stack && navigation.isFocused())
      navigation.dispatch(switchThreadTab(stack, main, tab, "mobile"));
  };
}

export function useThreadTabs(ref: ScopedThreadRef, tool?: ThreadTool) {
  const m = useMessages();
  const focused = useIsFocused();
  const shell = useQuietThreadShell(ref);
  const main = mainThreadRef(ref, shell);
  const parent = useQuietThreadShell(main);
  const chats = useSideChats(main);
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native Back and deep links also select tabs.
  useEffect(() => {
    if (focused && loadedShell && model.active !== "main") record();
  }, [focused, loadedShell, model.active]);
  const open = useOpenTab(main, model.active);
  const layout = useTabLayout();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const { session } = useAtomValue(voiceInputAtom);
  const choices = tabLayoutChoices(
    layout,
    m,
    (threadTabLayout) => void savePreferences({ threadTabLayout }),
  );
  const canOperate = useEnvironmentScope(main.environmentId, AuthOrchestrationOperateScope);
  const readTerminal = useEnvironmentScope(main.environmentId, AuthTerminalReadScope);
  const operateTerminal = useEnvironmentScope(main.environmentId, AuthTerminalOperateScope);
  const loaded = useAtomValue(composerDraftsLoadedAtom);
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
    Dialog.alert(m(msg("Open in Side")), message);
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
    const voice = session.getSnapshot();
    if (
      !canWrite ||
      voice.ownerKey === key ||
      voice.pendingSendOwnerKey === key ||
      getQueuedRunEdit(key)
    )
      return unavailable();
    const source = getComposerDraftSnapshot(sourceKey);
    const destination = getComposerDraftSnapshot(key);
    if (
      action === "move" &&
      (voice.ownerKey === sourceKey ||
        voice.pendingSendOwnerKey === sourceKey ||
        getQueuedRunEdit(sourceKey) ||
        source.context ||
        source.attachments.length)
    )
      return unavailable();
    if (action === "start" && (destination.context || destination.attachments.length))
      return unavailable();
    const next = mainDraftEdit(action, destination.text, source.text, model, m);
    if (next === null) return unavailable();
    setComposerDraftText(key, next);
    if (action === "move") setComposerDraftText(sourceKey, "");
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
    void Dialog.choose(
      title,
      items.map((item) => ({ text: item.title, onPress: item.onPress })),
    );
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

export function ThreadToolTabs({
  children,
  terminalId,
}: {
  readonly children?: React.ReactNode;
  readonly terminalId?: string | undefined;
}) {
  const route = useRoute();
  const params = route.params as ToolParams;
  const tool = params?.threadId
    ? threadToolTarget(route.name, terminalId ? { ...params, terminalId } : params)
    : undefined;
  return tool ? (
    <>
      <ToolBar
        thread={{ environmentId: params.environmentId, threadId: params.threadId }}
        tool={tool}
      />
      <BarInsetConsumed value={true}>{children}</BarInsetConsumed>
    </>
  ) : (
    children
  );
}

function ToolBar(props: { readonly thread: ScopedThreadRef; readonly tool: ThreadTool }) {
  const tabs = useThreadTabs(props.thread, props.tool);
  return <ThreadTabBar tabs={tabs} />;
}

export function ThreadTabBar({ tabs }: { readonly tabs: ReturnType<typeof useThreadTabs> }) {
  const m = useMessages();
  const top = useBarOverlap();
  const { model, choices, open, showMenu } = tabs;
  if (choices.collapsed)
    return !model.current || model.current.kind === "chat" ? null : (
      <Pressable
        accessibilityRole="button"
        onPress={showMenu}
        style={{ paddingTop: top, height: top + 34 }}
        className="flex-row items-center justify-center gap-1.5 bg-thread-canvas"
      >
        <SymbolView
          name="chevron.down"
          size={12}
          tintColorClassName="accent-adaptive-indigo-600-300"
        />
        <Text className="text-[13px] text-adaptive-indigo-600-300">{tabs.menuItem.title}</Text>
      </Pressable>
    );
  const { primary, secondary } = tabButtons(model, open, showMenu, m);
  const grouped = !choices.single;
  function button(item: (typeof primary)[number] | (typeof secondary)[number], segment: boolean) {
    return (
      <Pressable
        key={item.key}
        accessibilityRole="tab"
        accessibilityState={{ selected: item.selected }}
        onPress={item.onPress}
        onLongPress={showMenu}
        className={`flex-row items-center justify-center gap-1.5 active:opacity-60 ${segment ? "h-8 flex-1 rounded-lg" : "h-10 max-w-48 px-2.5"} ${segment && item.selected ? "bg-screen" : ""}`}
      >
        <SymbolView
          name={item.icon}
          size={14}
          tintColorClassName={
            item.selected
              ? segment
                ? "accent-foreground"
                : "accent-adaptive-indigo-600-300"
              : "accent-foreground-muted"
          }
        />
        <Text
          numberOfLines={1}
          className={`shrink text-[13px] font-medium ${item.selected ? (segment ? "text-foreground" : "text-adaptive-indigo-600-300") : "text-foreground-muted"}`}
        >
          {item.title}
        </Text>
        {"pending" in item && item.pending ? (
          <View className="size-1.5 rounded-full bg-warning-foreground" />
        ) : null}
        {!segment && item.selected ? (
          <View className="absolute inset-x-1.5 bottom-0 h-0.5 rounded-full bg-adaptive-indigo-600-300" />
        ) : null}
      </Pressable>
    );
  }
  return (
    <View style={{ paddingTop: top + 2 }} className="bg-thread-canvas px-2.5 pb-1">
      {grouped ? (
        <View className="flex-row rounded-xl bg-subtle p-[3px]">
          {primary.map((item) => button(item, true))}
        </View>
      ) : null}
      {!grouped || model.current ? (
        <View className="flex-row items-center">
          {grouped ? null : button(primary[0], false)}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentInsetAdjustmentBehavior="never"
            className="flex-1"
          >
            {secondary.map((item) => button(item, false))}
          </ScrollView>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tabs.menuItem.title}
            onPress={showMenu}
            className="size-10 items-center justify-center active:opacity-60"
          >
            <SymbolView name="plus" size={16} tintColorClassName="accent-foreground" />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

export function SideRecipient(props: { readonly main: ScopedThreadRef; readonly title: string }) {
  const m = useMessages();
  const open = useOpenTab(props.main, "child");
  const title = m(msg({ context: "primary thread tab" })`Main`);
  return (
    <View className="mx-2 h-9 flex-row items-center gap-2 rounded-xl bg-adaptive-indigo-600-300/10 px-3">
      <SymbolView
        name="bubble.left"
        size={14}
        tintColorClassName="accent-adaptive-indigo-600-300"
      />
      <Text
        numberOfLines={1}
        className="flex-1 text-[13px] font-medium text-adaptive-indigo-600-300"
      >
        {m(msg("Side chat"))} · {props.title}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={m(msg("Back to Main"))}
        className="h-9 flex-row items-center gap-1"
        onPress={() =>
          open({ key: "main", title, target: { kind: "chat", id: props.main.threadId } })
        }
      >
        <SymbolView
          name="arrow.uturn.backward"
          size={13}
          tintColorClassName="accent-adaptive-indigo-600-300"
        />
        <Text className="text-[13px] font-semibold text-adaptive-indigo-600-300">{title}</Text>
      </Pressable>
    </View>
  );
}
