import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { requestNewWorkspace } from "../../newWorkspaceDialogStore";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { readLocalApi } from "../../localApi";
import { usePreviewAvailable } from "../../browser/previewRuntime";
import { WorkspacePullRequests } from "./WorkspacePullRequests";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
  parseScopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { workspaceActivity } from "@t3tools/client-runtime/state/chat-workspaces";
import {
  activate,
  allGroups,
  dockOf,
  groups,
  initialLayout,
  LayoutSchema,
  owner,
  place,
  reconcileLayout,
  removeTab,
  span,
  type Dock,
  type Layout,
  type Group,
} from "@t3tools/client-runtime/state/workspace-layout";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  AuthPreviewOperateScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts/auth";
import { Link, useRouter } from "@tanstack/react-router";
import { useGT, useMessages, T } from "gt-react";
import {
  Bot,
  ChevronDown,
  Ellipsis,
  Files,
  FileCode,
  GitBranch,
  Globe,
  MessageSquare,
  PanelRightOpen,
  Search,
  Settings,
  Shapes,
  Smartphone,
  SquareTerminal,
  SquarePen,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { composerDraftHasUserContent, useComposerDraftStore } from "../../composerDraftStore";
import { useDiffPanelStore } from "../../diffPanelStore";
import { isElectron } from "../../env";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useRightPanelSurfaceClose } from "../../hooks/useRightPanelSurfaceClose";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadCanvases } from "../../hooks/useThreadCanvases";
import { useWorkspaceMutationId } from "../../hooks/useWorkspaceRevision";
import { resolveShortcutCommand } from "../../keybindings";
import { workLayoutKey, workspaceChats } from "../../lib/workspaces";
import { useThreadPreviewState } from "../../previewStateStore";
import {
  type PanelWorkspace,
  rightPanelCheckoutKey,
  selectThreadRightPanelState,
  useRightPanelStore,
  workspaceLayoutRef,
  type FileTabMode,
} from "../../rightPanelStore";
import { useHiddenThreadKeys, useVisibleThreadShells } from "../../state/entities";
import { previewEnvironment } from "../../state/preview";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatView from "../ChatView";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { surfaceTitle } from "../RightPanelTabs";
import { WorkspaceBar } from "../chat/WorkspaceBar";
import { RightPanelSurfaceContent } from "../chat/RightPanelSurfaceContent";
import FileBrowserPanel from "../files/FileBrowserPanel";
import { OpenProjectFilePicker } from "../files/ProjectFilePicker";
import { openPreviewSession } from "../preview/openPreviewSession";
import { usePreviewSession } from "../preview/usePreviewSession";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger, MenuSeparator } from "../ui/menu";
import { CommandDialog, CommandDialogPopup } from "../ui/command";
import { Divider, PaneGroup, type Tool } from "./PaneGroup";
import type { WorkComposer } from "./toolContext";

const icons: Record<string, LucideIcon> = {
  files: Files,
  search: Search,
  preview: Globe,
  canvas: Shapes,
  diff: GitBranch,
  "pull-requests": PullRequestGlyph.pullRequest,
  terminal: SquareTerminal,
  chat: MessageSquare,
  subagents: Bot,
  device: Smartphone,
};
const panelStore = useRightPanelStore.getState;
const terminalLabels = new Map<string, string>();
const chatId = (ref: ScopedThreadRef) => "chat:" + ref.threadId;
const first = (l: Layout, dock: Dock) => groups(l[dock])[0]!.id;

interface WorkProps {
  workspace: PanelWorkspace;
  project: EnvironmentProject;
  session: ScopedThreadRef;
  worktreePath: string | null;
  initialChat: string | undefined;
}

export function WorkDesk({ workspace, project, session, worktreePath, initialChat }: WorkProps) {
  const gt = useGT(),
    messages = useMessages(),
    router = useRouter();
  const { environmentId, cwd } = workspace;
  const panelRef = workspaceLayoutRef(workspace);
  const workspaces = useRightPanelStore((s) => s.workspacesByCheckout);
  const panel = useRightPanelStore((s) => selectThreadRightPanelState(s.byThreadKey, panelRef));
  const surfaces = panel.surfaces.filter((s) => s.kind !== "files");
  const threads = useVisibleThreadShells();
  const chats = workspaceChats(threads, workspace);
  const hidden = useHiddenThreadKeys();
  const refs = workspace.chatKeys.flatMap((key) => {
    const ref = parseScopedThreadKey(key);
    return ref && !hidden.has(threadKey(ref)) ? [ref] : [];
  });
  const chatRefs = new Map(refs.map((ref) => [chatId(ref), ref]));
  const [saved, update] = useLocalStorage(workLayoutKey(panelRef), initialLayout, LayoutSchema);
  const [zoomed, maximize] = useState<string | null>(null);
  const [target, focusGroup] = useState("");
  const [lastChat, focusChat] = useState("");
  const [picker, setPicker] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [composers] = useState(() => new Map<string, WorkComposer>());
  const register = useStableCallback((key: string, value: WorkComposer | null) => {
    if (value) composers.set(key, value);
    else composers.delete(key);
  });
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const previewAvailable = usePreviewAvailable(environmentId);
  const canPreview =
    useEnvironmentScope(environmentId, AuthPreviewOperateScope) && previewAvailable;
  const canChat = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const newThread = useNewThreadHandler();
  const openPreview = useAtomCommand(previewEnvironment.open, "preview open");
  usePreviewSession(session);
  const { sessions } = useThreadPreviewState(session);
  const createCanvas = useThreadCanvases({ threadRef: session, autoOpen: true });
  const terminal = useThreadTerminalActions(session);
  const { closeSurface } = useRightPanelSurfaceClose({
    threadRef: session,
    terminalLabelsById: terminalLabels,
  });
  const layout = reconcileLayout(
    saved,
    surfaces.map((s) => s.id),
    chatRefs.keys(),
    target,
  );
  const activeGroups = allGroups(layout);
  const zoom = activeGroups.some((g) => g.id === zoomed) ? zoomed : null;
  const main = groups(layout.main).find((g) => g.id === target)?.id ?? first(layout, "main");
  const activeChats = activeGroups.map((g) => g.active).filter((id) => chatRefs.has(id));
  const current = chatRefs.get(activeChats.includes(lastChat) ? lastChat : (activeChats[0] ?? ""));
  const draft = useComposerDraftStore((s) => (current ? s.getDraftIdByRef(current) : null));
  const currentShell = chats.find((c) => c.id === current?.threadId);
  const mutation = useWorkspaceMutationId(current && !draft ? current : null);
  const file = surfaces.find(
    (s) => s.kind === "file" && s.id === activeGroups.find((g) => g.id === main)?.active,
  );
  const focus = (g: Group) => {
    if (dockOf(layout, g.id) === "main") focusGroup(g.id);
    if (chatRefs.has(g.active)) focusChat(g.active);
  };
  const show = useStableCallback((id: string, destination?: string) => {
    if (zoom && (owner(layout, id)?.id ?? destination ?? main) !== zoom) maximize(null);
    update((l) => (owner(l, id) ? activate(l, id) : place(l, id, destination ?? main)));
    if (id.startsWith("chat:")) focusChat(id);
  });
  const addChat = useStableCallback(async (destination: string) => {
    const opened = await newThread(scopeProjectRef(environmentId, project.id), {
      workspaceTab: true,
      chatWorkspaceId: workspace.id,
      worktreePath,
      envMode: "local",
    });
    if (opened) show(chatId(scopeThreadRef(environmentId, opened.threadId)), destination);
  });
  const started = useRef(false);
  const initialize = useStableCallback(() => {
    if (started.current) return;
    started.current = true;
    const selected = initialChat ?? chats[0]?.id ?? refs[0]?.threadId;
    if (initialChat || saved === initialLayout) {
      if (selected && chatRefs.has("chat:" + selected))
        show("chat:" + selected, first(layout, "right"));
      else if (canChat) void addChat(first(layout, "right"));
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens a workspace or follows a direct link to one of its chats
  useEffect(() => initialize(), [initialize]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persist tool opens and closes coming from agents and other windows
  useEffect(() => {
    if (layout !== saved)
      update((l) =>
        reconcileLayout(
          l,
          surfaces.map((s) => s.id),
          chatRefs.keys(),
          target,
        ),
      );
  }, [layout, saved, update, surfaces, chatRefs, target]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow explicit reveals from editors, chats and remote agents
  useEffect(
    () =>
      useRightPanelStore.subscribe((next, previous) => {
        const key = scopedThreadKey(panelRef);
        const now = next.byThreadKey[key],
          old = previous.byThreadKey[key];
        if (!now || now === old || now.surfaces.length < (old?.surfaces.length ?? 0)) return;
        const id = now.sideChosen ? now.sideSurfaceId : now.activeSurfaceId;
        if (
          id &&
          id !== "files" &&
          old?.surfaces.some((s) => s.id === id) &&
          id !== (old?.sideChosen ? old.sideSurfaceId : old?.activeSurfaceId)
        )
          show(id);
      }),
    [panelRef, show],
  );
  const openFile = useStableCallback((path: string, mode?: FileTabMode) => {
    panelStore().openFile(session, path, undefined, mode);
    const id = selectThreadRightPanelState(panelStore().byThreadKey, panelRef).activeSurfaceId;
    if (id && id !== "files") show(id);
  });
  const placeNew = (id: string, destination: string) => {
    maximize(null);
    update((l) => place(l, id, destination));
  };
  const addTerminal = (dest: string, command?: string) => {
    const launched = terminal.launchTerminal({
      place: (id) => {
        panelStore().openTerminal(session, id);
        placeNew("terminal:" + id, dest);
      },
    });
    if (launched && command)
      void launched.result.then((result) => {
        if (result._tag === "Success")
          void terminal.writeToTerminal(launched.terminalId, command + "\r", () => {});
      });
  };
  const openBrowser = async (dest: string) => {
    const result = await openPreviewSession({ threadRef: session, openPreview });
    if (result._tag === "Success") {
      panelStore().openBrowser(session, result.value.tabId);
      placeNew("browser:" + result.value.tabId, dest);
    }
  };
  const tools = (dest: string): Tool[] => [
    ...(canChat ? [{ label: gt`New chat`, icon: SquarePen, open: () => void addChat(dest) }] : []),
    ...(canPreview
      ? [{ label: gt`Browser`, icon: Globe, open: () => void openBrowser(dest) }]
      : []),
    {
      label: gt`Canvas`,
      icon: Shapes,
      open: () => {
        createCanvas();
        const id = selectThreadRightPanelState(panelStore().byThreadKey, panelRef).sideSurfaceId;
        if (id) placeNew(id, dest);
      },
    },
    ...(canTerminal
      ? [{ label: gt`Terminal`, icon: SquareTerminal, open: () => addTerminal(dest) }]
      : []),
    ...(["diff", "pull-requests", "subagents", "device"] as const).map((kind) => ({
      label: labels[kind]!,
      icon: icons[kind]!,
      open: () => {
        panelStore().open(session, kind);
        const id = selectThreadRightPanelState(panelStore().byThreadKey, panelRef).sideSurfaceId;
        if (id) placeNew(id, dest);
      },
    })),
  ];
  const labels: Record<string, string> = {
    files: gt`Explorer`,
    search: gt`Search`,
    diff: gt`Changes`,
    "pull-requests": gt`Pull requests`,
    preview: gt`Browser`,
    canvas: gt`Canvas`,
    terminal: gt`Terminal`,
    chat: gt`Chat`,
    subagents: gt`Subagents`,
    device: gt`Device`,
  };
  const toggleRight = () => {
    maximize(null);
    if (!layout.rightOpen && !groups(layout.right).some((g) => g.tabs.length)) {
      if (refs[0] && !owner(layout, chatId(refs[0]))) show(chatId(refs[0]), first(layout, "right"));
      else if (canChat) void addChat(first(layout, "right"));
    } else update((l) => ({ ...l, rightOpen: !l.rightOpen }));
  };
  const toggleBottom = () => {
    maximize(null);
    if (!groups(layout.bottom).some((g) => g.tabs.length)) addTerminal(first(layout, "bottom"));
    else update((l) => ({ ...l, bottomOpen: !l.bottomOpen }));
  };
  const rail = (kind: string) => {
    maximize(null);
    if (kind === "files") {
      update((l) => ({ ...l, explorer: !l.explorer }));
      return;
    }
    if (kind === "search") {
      update((l) => ({ ...l, explorer: true }));
      requestAnimationFrame(() =>
        document.querySelector<HTMLInputElement>('[name="project-files-search"]')?.focus(),
      );
      return;
    }
    if (kind === "chat") {
      if (activeChats[0]) show(activeChats[0]);
      else if (refs[0]) show(chatId(refs[0]), first(layout, "right"));
      else void addChat(first(layout, "right"));
      return;
    }
    const existing =
      surfaces.find((s) => s.kind === kind && activeGroups.some((g) => g.active === s.id)) ??
      surfaces.find((s) => s.kind === kind);
    if (existing) {
      show(existing.id);
      return;
    }
    tools(kind === "terminal" ? first(layout, "bottom") : main)
      .find((t) => t.icon === icons[kind])
      ?.open();
  };
  const close = (id: string) => {
    const surface = surfaces.find((s) => s.id === id);
    if (surface) return closeSurface(surface);
    const chat = chatRefs.get(id);
    const store = useComposerDraftStore.getState();
    const sessionId = chat ? store.getDraftIdByRef(chat) : null;
    if (
      sessionId &&
      !composerDraftHasUserContent(store.getComposerDraft(sessionId)) &&
      !store.sendingDraftsByThreadKey[sessionId]
    )
      store.clearDraftThread(sessionId);
    update((l) => removeTab(l, id));
  };
  const title = (id: string) => {
    const surface = surfaces.find((s) => s.id === id);
    if (surface?.kind === "pull-requests") return gt`Pull requests`;
    if (surface) return surfaceTitle(surface, sessions, terminalLabels, messages);
    return chats.find((c) => c.id === chatRefs.get(id)?.threadId)?.title ?? gt`New chat`;
  };
  const shortcutContext = () => ({
    terminalFocus: false,
    terminalOpen: layout.bottomOpen,
    previewFocus: false,
    previewOpen: surfaces.some((s) => s.kind === "preview"),
    isWeb: !isElectron,
    isDesktop: isElectron,
  });
  const keyboard = useStableCallback((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const cmd = resolveShortcutCommand(event, keybindings, { context: shortcutContext() });
    if (cmd === "filePicker.toggle") setPicker((p) => !p);
    else if (cmd === "terminal.toggle" && canTerminal) toggleBottom();
    else if (cmd === "terminal.new" && canTerminal) addTerminal(first(layout, "bottom"));
    else if (cmd === "rightPanel.toggle") toggleRight();
    else if (cmd === "rightPanel.toggleMaximized") maximize(zoom ? null : main);
    else if (cmd === "chat.toggle") rail("chat");
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- workspace shortcuts also work while the editor or terminal owns focus
  useEffect(() => {
    window.addEventListener("keydown", keyboard, true);
    return () => window.removeEventListener("keydown", keyboard, true);
  }, [keyboard]);
  const pendingChange = useStableCallback((path: string, busy: boolean) =>
    setPending((old) => {
      if (old.has(path) === busy) return old;
      const next = new Set(old);
      if (busy) next.add(path);
      else next.delete(path);
      return next;
    }),
  );
  const settings = useEnvironmentSettings(environmentId);
  const content = (g: Group) => {
    const chat = chatRefs.get(g.active);
    if (chat)
      return (
        <div key={g.active} className="flex min-h-0 flex-1 flex-col [--chat-lane-padding:1rem]">
          <div className="flex h-9 items-center justify-between border-b border-border px-2">
            <Menu>
              <MenuTrigger render={<Button variant="ghost" size="compact" />} className="min-w-0">
                <span className="truncate">{title(g.active)}</span>
                <ChevronDown className="size-3" />
              </MenuTrigger>
              <MenuPopup align="start">
                {refs.map((ref) => (
                  <MenuItem key={ref.threadId} onClick={() => show(chatId(ref), g.id)}>
                    {title(chatId(ref))}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
            {canChat && (
              <Button
                variant="ghost-muted"
                size="icon-xs"
                title={gt`New chat`}
                aria-label={gt`New chat`}
                onClick={() => void addChat(g.id)}
              >
                <SquarePen />
              </Button>
            )}
          </div>
          <WorkspaceChat chat={chat} register={register} />
        </div>
      );
    const surface = surfaces.find((s) => s.id === g.active);
    if (!surface)
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-muted-foreground">
          <Files className="size-9 opacity-40" />
          <span className="text-sm">
            <T>Drop a tab here</T>
          </span>
          <Button variant="outline" size="sm" onClick={() => setPicker(true)}>
            <T>Open a file</T>
          </Button>
        </div>
      );
    if (surface.kind === "pull-requests")
      return (
        <WorkspacePullRequests
          environmentId={environmentId}
          projectId={project.id}
          open={({ projectId, repository, number, host }) => {
            panelStore().openPullRequest(session, { projectId, repository, number, host });
            const id = selectThreadRightPanelState(
              panelStore().byThreadKey,
              panelRef,
            ).sideSurfaceId;
            if (id) placeNew(id, g.id);
          }}
        />
      );
    const split = (direction: "horizontal" | "vertical") =>
      terminal.launchTerminal({
        place: (id) => panelStore().splitTerminal(session, surface.id, id, direction),
      });
    return (
      <RightPanelSurfaceContent
        surface={surface}
        surfaces={surfaces.filter((s) => g.tabs.includes(s.id))}
        activeSurfaceId={surface.id}
        threadRef={panelRef}
        chatRef={current ?? session}
        workspaceSession={session}
        serverThreadRef={currentShell ? (current ?? session) : session}
        environmentId={environmentId}
        visible
        primary
        composerDraftTarget={draft ?? current ?? session}
        keybindings={keybindings}
        previewScripts={resolveProjectScripts(settings, project)}
        workspaceMutationId={mutation}
        workspaceRevision={mutation}
        getShortcutContext={shortcutContext}
        onCloseSurface={closeSurface}
        {...(current
          ? {
              onSendAnnotation: (annotation, image) =>
                composers.get(current.threadId)?.sendAnnotation(annotation, image),
            }
          : {})}
        sideChatParentPanel={{
          hostRef: session,
          openToolDiff: (target) => {
            if (current) useDiffPanelStore.getState().selectToolCall(current, target);
            rail("diff");
          },
          runShellCommand: (command) => addTerminal(first(layout, "bottom"), command),
        }}
        terminal={{
          launchContext: { cwd, worktreePath },
          keybindings,
          onAddTerminalContext: (selection) => {
            if (current) composers.get(current.threadId)?.addTerminalContext(selection);
          },
          onSplitTerminal: () => split("horizontal"),
          onSplitTerminalVertical: () => split("vertical"),
          onNewTerminal: () => addTerminal(g.id),
          onActiveTerminalChange: (id) => panelStore().activateTerminal(session, surface.id, id),
          onCloseTerminal: (id) => {
            if (surface.kind === "terminal" && surface.terminalIds.length === 1)
              closeSurface(surface);
            else {
              panelStore().closeTerminal(session, surface.id, id);
              terminal.closeTerminalSession(id, session);
            }
          },
        }}
        pullRequest={{
          capabilityKnown: !!config,
          supported: !!config,
          projectId: project.id,
          pullRequests: currentShell?.pullRequests ?? [],
          linkedPullRequest: currentShell?.linkedPullRequest ?? null,
          branchPullRequest: currentShell?.branchPullRequest,
          onBack: () => rail("pull-requests"),
        }}
        issuesSupported={config?.environment.capabilities.issues === true}
        files={{
          projectId: project.id,
          projectName: project.title,
          workspaceRoot: cwd,
          availableEditors: config?.availableEditors ?? [],
          pendingSurfaceIds: pending,
          onOpenFile: openFile,
          onPendingChange: pendingChange,
        }}
      />
    );
  };
  const pane = (dock: Dock) => (
    <PaneGroup
      {...{
        dock,
        node: layout[dock],
        layout,
        update,
        zoom,
        maximize,
        tools,
        focus,
        title: (id: string) => (chatRefs.has(id) && refs.length === 1 ? gt`Chat` : title(id)),
        content,
        close,
      }}
      select={(g, id) => {
        focus(g);
        show(id);
        if (!chatRefs.has(id)) panelStore().activateSurface(session, id);
      }}
      icon={(id) =>
        chatRefs.has(id)
          ? MessageSquare
          : (icons[surfaces.find((s) => s.id === id)?.kind ?? ""] ?? FileCode)
      }
    />
  );
  const visible = (dock: Dock) =>
    zoom
      ? dockOf(layout, zoom) === dock
      : dock === "main" || (dock === "right" ? layout.rightOpen : layout.bottomOpen);
  const right = visible("right"),
    bottom = visible("bottom"),
    explorer = layout.explorer && !zoom;
  const minWidth = (node: Dock) => span(layout[node], false) * 360;
  const centerMin = Math.max(minWidth("main"), bottom ? minWidth("bottom") : 0);
  const available = Object.keys(labels).filter(
    (key) =>
      !(
        (key === "terminal" && !canTerminal) ||
        (key === "preview" && !canPreview) ||
        (key === "chat" && !canChat)
      ),
  );
  const pin = (kind: string) =>
    update((l) => ({
      ...l,
      pinned: l.pinned.includes(kind) ? l.pinned.filter((k) => k !== kind) : [...l.pinned, kind],
    }));
  return (
    <main
      data-workspace-desk=""
      className="@container/desk flex h-dvh min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <WorkspacePageHeader
        electron={isElectron}
        className="gap-2 border-b border-border bg-muted/25 px-2 @5xl/desk:grid @5xl/desk:grid-cols-[minmax(0,1fr)_20rem_minmax(0,1fr)]"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Link
            to="/"
            title={gt`Threads`}
            aria-label={gt`Threads`}
            className="shrink-0 rounded-md p-1 hover:bg-accent [-webkit-app-region:no-drag]"
          >
            <img className="size-6" src="/icon.svg" alt="" />
          </Link>
          <WorkspaceBar
            workspace={workspace}
            checkout={rightPanelCheckoutKey(environmentId, cwd)}
            busy={workspaceActivity(chats).working}
          >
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
                  {w.name}
                </MenuItem>
              ))}
            <MenuItem
              onClick={() => requestNewWorkspace(scopeProjectRef(environmentId, project.id))}
            >
              <T>New workspace</T>
            </MenuItem>
            <MenuItem onClick={() => void router.navigate({ to: "/" })}>
              <T>Threads</T>
            </MenuItem>
            <MenuSeparator />
          </WorkspaceBar>
        </div>
        <button
          type="button"
          onClick={() => setPicker(true)}
          className="flex h-7 w-1/3 min-w-24 max-w-80 items-center gap-2 rounded-md border border-border bg-muted/75 px-2 text-xs text-muted-foreground hover:bg-accent @5xl/desk:w-full [-webkit-app-region:no-drag]"
        >
          <Search className="size-4" />
          <T>Go to file</T>
        </button>
        {!right && !zoom && (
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
      <div className="flex min-h-0 flex-1 overflow-auto">
        {!zoom && (
          <nav className="scrollbar-gutter-both flex w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto border-e border-border bg-muted/25 py-2">
            {layout.pinned
              .filter((k) => available.includes(k))
              .map((key) => {
                const Icon = icons[key]!;
                return (
                  <SharedTooltipTrigger
                    key={key}
                    label={labels[key]}
                    side="right"
                    render={
                      <button
                        type="button"
                        aria-label={labels[key]}
                        aria-pressed={
                          key === "files"
                            ? explorer
                            : surfaces.some(
                                (s) =>
                                  s.kind === key && activeGroups.some((g) => g.active === s.id),
                              )
                        }
                        className="grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-primary/10 aria-pressed:text-primary"
                        draggable
                        onDragStart={(e) => e.dataTransfer.setData("application/x-sanu-tool", key)}
                        onDragOver={(e) => {
                          if (e.dataTransfer.types.includes("application/x-sanu-tool"))
                            e.preventDefault();
                        }}
                        onDrop={(e) => {
                          const from = e.dataTransfer.getData("application/x-sanu-tool");
                          if (!layout.pinned.includes(from)) return;
                          update((l) => {
                            const pinned = l.pinned.filter((k) => k !== from);
                            pinned.splice(l.pinned.indexOf(key), 0, from);
                            return { ...l, pinned };
                          });
                        }}
                        onContextMenu={async (e) => {
                          e.preventDefault();
                          const action = await readLocalApi()?.contextMenu.show(
                            [{ id: "unpin", label: gt`Unpin ${{ name: labels[key] }}` }],
                            { x: e.clientX, y: e.clientY },
                            contextMenuSourceOf(e),
                          );
                          if (action === "unpin") pin(key);
                        }}
                        onClick={() => rail(key)}
                      />
                    }
                  >
                    <Icon className="size-5" />
                  </SharedTooltipTrigger>
                );
              })}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon"
                    title={gt`More tools`}
                    aria-label={gt`More tools`}
                  />
                }
              >
                <Ellipsis />
              </MenuTrigger>
              <MenuPopup align="start" side="right">
                {available.map((k) => {
                  const Icon = icons[k]!;
                  return (
                    <MenuItem key={k} onClick={() => rail(k)}>
                      <Icon />
                      {labels[k]}
                    </MenuItem>
                  );
                })}
                <MenuSeparator />
                {available.map((k) => (
                  <MenuItem key={k} onClick={() => pin(k)}>
                    {layout.pinned.includes(k)
                      ? gt`Unpin ${{ name: labels[k] }}`
                      : gt`Pin ${{ name: labels[k] }}`}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
            <div className="mt-auto">
              <Button
                variant="ghost-muted"
                size="icon"
                aria-label={gt`Settings`}
                title={gt`Settings`}
                onClick={() => void router.navigate({ to: "/settings" })}
              >
                <Settings />
              </Button>
            </div>
          </nav>
        )}
        {explorer && (
          <>
            <aside
              className="flex min-w-40 shrink-0 flex-col overflow-hidden"
              style={{
                flexBasis: layout.left,
                maxWidth: `calc(100% - ${centerMin + (right ? minWidth("right") : 0) + 51}px)`,
              }}
            >
              <FileBrowserPanel
                environmentId={environmentId}
                cwd={cwd}
                projectName={project.title}
                selectedPath={file?.kind === "file" ? file.relativePath : null}
                selectedPathRevealId={0}
                onOpenFile={(path) => openFile(path, "kept")}
                onHideExplorer={() => rail("files")}
                onEntryChange={(change) => panelStore().followEntryChange(session, change)}
                workspaceMutationId={mutation}
                answersPanelFind
              />
            </aside>
            <Divider save={(n) => update((l) => ({ ...l, left: n }))} />
          </>
        )}
        <div className="flex min-w-0 flex-1">
          {(!zoom || !right) && (
            <div
              className="flex min-h-0 flex-1 flex-col overflow-auto"
              style={{ minWidth: zoom ? 0 : centerMin }}
            >
              {visible("main") && (
                <div
                  className="flex flex-1"
                  style={{ minHeight: zoom ? 0 : 120 * span(layout.main, true) }}
                >
                  {pane("main")}
                </div>
              )}
              {bottom && !zoom && (
                <Divider vertical reverse save={(height) => update((l) => ({ ...l, height }))} />
              )}
              {bottom && (
                <div
                  className="flex shrink-0"
                  style={
                    zoom
                      ? { flex: 1 }
                      : {
                          flexBasis: layout.height,
                          minHeight: 120 * span(layout.bottom, true),
                          maxHeight: `calc(100% - ${120 * span(layout.main, true) + 1}px)`,
                        }
                  }
                >
                  {pane("bottom")}
                </div>
              )}
            </div>
          )}
          {right && !zoom && <Divider reverse save={(width) => update((l) => ({ ...l, width }))} />}
          {right && (
            <div
              className="flex shrink-0 overflow-auto"
              style={
                zoom
                  ? { flex: 1 }
                  : {
                      flexBasis: layout.width,
                      minWidth: minWidth("right"),
                      maxWidth: `calc(100% - ${centerMin + 1}px)`,
                    }
              }
            >
              {pane("right")}
            </div>
          )}
        </div>
      </div>
      <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-border bg-muted/30 px-3 text-xs text-muted-foreground">
        <button
          type="button"
          onClick={() => rail("files")}
          className="flex items-center gap-1 hover:text-foreground"
        >
          <Files className="size-3.5" />
          <T>Explorer</T>
        </button>
        {canTerminal && (
          <button
            type="button"
            onClick={toggleBottom}
            className="flex items-center gap-1 hover:text-foreground"
          >
            <SquareTerminal className="size-3.5" />
            <T>Terminal</T>
          </button>
        )}
        <span className="ms-auto truncate">{project.title}</span>
      </footer>
      <CommandDialog open={picker} onOpenChange={setPicker}>
        <CommandDialogPopup
          aria-label={gt`Go to file`}
          onBackdropPointerDown={() => setPicker(false)}
        >
          <OpenProjectFilePicker
            target={{ environmentId, cwd, threadRef: session, projectName: project.title }}
            setOpen={setPicker}
          />
        </CommandDialogPopup>
      </CommandDialog>
    </main>
  );
}

function WorkspaceChat({
  chat,
  register,
}: {
  chat: ScopedThreadRef;
  register: (key: string, value: WorkComposer | null) => void;
}) {
  const draftId = useComposerDraftStore((s) => s.getDraftIdByRef(chat));
  return draftId ? (
    <ChatView {...chat} workspaceTab={register} routeKind="draft" draftId={draftId} />
  ) : (
    <ChatView {...chat} workspaceTab={register} routeKind="server" />
  );
}
