import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
  parseScopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { workspaceActivity } from "@t3tools/client-runtime/state/chat-workspaces";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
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
import {
  AuthPreviewOperateScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages, T } from "gt-react";
import {
  ChevronDown,
  Files,
  FileCode,
  Globe,
  MessageSquare,
  Shapes,
  SquareTerminal,
  SquarePen,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { usePreviewAvailable } from "../../browser/previewRuntime";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { discardEmptyWorkspaceDraft, useComposerDraftStore } from "../../composerDraftStore";
import { type ToolCallDiffTarget, useDiffPanelStore } from "../../diffPanelStore";
import { isElectron } from "../../env";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useRightPanelSurfaceClose } from "../../hooks/useRightPanelSurfaceClose";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadCanvases } from "../../hooks/useThreadCanvases";
import { useWorkspaceMutationId } from "../../hooks/useWorkspaceRevision";
import { isPreviewFocused } from "../../lib/previewFocus";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { workspaceChats } from "../../lib/workspaces";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import { useThreadPreviewState } from "../../previewStateStore";
import {
  narrowSurfaceId,
  type PanelWorkspace,
  selectThreadRightPanelState,
  useRightPanelStore,
  workspaceLayoutRef,
  type FileTabMode,
} from "../../rightPanelStore";
import { registerCommands } from "../../shortcuts/dispatcher";
import { workLayoutKey } from "../../state/chatWorkspaces";
import { useHiddenThreadKeys, useQuietThreadShells } from "../../state/entities";
import { previewEnvironment } from "../../state/preview";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { terminalSessionLabels } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import ChatView from "../ChatView";
import { surfaceTitle } from "../RightPanelTabs";
import { RightPanelSurfaceContent } from "../chat/RightPanelSurfaceContent";
import { WorkspaceBranchMenu } from "../chat/WorkspaceBranchMenu";
import FileBrowserPanel from "../files/FileBrowserPanel";
import { OpenProjectFilePicker } from "../files/ProjectFilePicker";
import { openPreviewSession } from "../preview/openPreviewSession";
import { usePreviewSession } from "../preview/usePreviewSession";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { Button } from "../ui/button";
import { CommandDialog, CommandDialogPopup } from "../ui/command";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Divider, PaneGroup, type Tool } from "./PaneGroup";
import { WorkHeader } from "./WorkHeader";
import { WorkRail, icons } from "./WorkRail";
import { WorkspacePullRequests } from "./WorkspacePullRequests";
import type { WorkspaceChatHost, WorkComposer } from "./toolContext";

const panelStore = useRightPanelStore.getState;
const railAndDividers = 48 + 3;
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
  const panel = useRightPanelStore((s) => selectThreadRightPanelState(s.byThreadKey, panelRef));
  const surfaces = panel.surfaces.filter((s) => s.kind !== "files");
  const threads = useQuietThreadShells();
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
  const composers = useRef(new Map<string, WorkComposer>());
  const explorerRef = useRef<HTMLElement>(null);
  const register = useStableCallback((key: string, value: WorkComposer | null) => {
    if (value) composers.current.set(key, value);
    else composers.current.delete(key);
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
  const terminalLabels = terminalSessionLabels(terminal.knownSessions, messages);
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
    if (!canChat) return;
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
    if (initialChat || saved !== initialLayout) return;
    const selected = chats[0]?.id ?? refs[0]?.threadId;
    if (selected && chatRefs.has("chat:" + selected))
      show("chat:" + selected, first(layout, "right"));
    else void addChat(first(layout, "right"));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- seed only a workspace with no saved layout
  useEffect(() => initialize(), [initialize]);
  const requested =
    initialChat && chatRefs.has("chat:" + initialChat) ? "chat:" + initialChat : null;
  const followChat = useStableCallback((id: string) => {
    show(id, first(layout, "right"));
    void router.navigate({
      to: "/work/$environmentId/$workspaceId",
      params: { environmentId, workspaceId: workspace.id },
      search: {},
      replace: true,
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume a chat link once membership has synced, even in an already open workspace
  useEffect(() => {
    if (requested) followChat(requested);
  }, [requested, followChat]);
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
        const id = narrowSurfaceId(now);
        if (!id || id === "files") return;
        const before = old?.surfaces.find((s) => s.id === id);
        const after = now.surfaces.find((s) => s.id === id);
        if (
          (!before && after?.kind === "file") ||
          (old && before && id !== narrowSurfaceId(old)) ||
          (before?.kind === "file" &&
            after?.kind === "file" &&
            before.revealRequestId !== after.revealRequestId)
        )
          show(id);
      }),
    [panelRef, show],
  );
  const openFile = useStableCallback((path: string, mode?: FileTabMode) => {
    panelStore().openFile(session, path, undefined, mode);
  });
  const placeNew = (id: string, destination: string) => {
    maximize(null);
    update((l) => place(l, id, destination));
  };
  const addTerminal = useStableCallback((dest: string, command?: string) => {
    if (!canTerminal) return;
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
  });
  const openBrowser = async (dest: string) => {
    const result = await openPreviewSession({ threadRef: session, openPreview });
    if (result._tag === "Success") {
      panelStore().openBrowser(session, result.value.tabId);
      placeNew("browser:" + result.value.tabId, dest);
    }
  };
  const labels = {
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
  const placeSideTool = (dest: string) => {
    const id = selectThreadRightPanelState(panelStore().byThreadKey, panelRef).sideSurfaceId;
    if (id) placeNew(id, dest);
  };
  const tools = (dest: string): Tool[] => [
    ...(canChat
      ? [{ key: "chat", label: gt`New chat`, icon: SquarePen, open: () => void addChat(dest) }]
      : []),
    ...(canPreview
      ? [{ key: "preview", label: labels.preview, icon: Globe, open: () => void openBrowser(dest) }]
      : []),
    {
      key: "canvas",
      label: labels.canvas,
      icon: Shapes,
      open: () => {
        createCanvas();
        placeSideTool(dest);
      },
    },
    ...(canTerminal
      ? [
          {
            key: "terminal",
            label: labels.terminal,
            icon: SquareTerminal,
            open: () => addTerminal(dest),
          },
        ]
      : []),
    ...(["diff", "pull-requests", "subagents", "device"] as const).map((kind) => ({
      key: kind,
      label: labels[kind],
      icon: icons[kind]!,
      open: () => {
        panelStore().open(session, kind);
        placeSideTool(dest);
      },
    })),
  ];
  const toggleRight = useStableCallback(() => {
    maximize(null);
    if (!layout.rightOpen && !groups(layout.right).some((g) => g.tabs.length)) {
      if (refs[0] && !owner(layout, chatId(refs[0]))) show(chatId(refs[0]), first(layout, "right"));
      else if (canChat) void addChat(first(layout, "right"));
    } else update((l) => ({ ...l, rightOpen: !l.rightOpen }));
  });
  const toggleBottom = useStableCallback(() => {
    maximize(null);
    if (!groups(layout.bottom).some((g) => g.tabs.length)) addTerminal(first(layout, "bottom"));
    else update((l) => ({ ...l, bottomOpen: !l.bottomOpen }));
  });
  const rail = useStableCallback((kind: string) => {
    maximize(null);
    if (kind === "files") {
      update((l) => ({ ...l, explorer: !l.explorer }));
      return;
    }
    if (kind === "search") {
      update((l) => ({ ...l, explorer: true }));
      requestAnimationFrame(() =>
        explorerRef.current
          ?.querySelector<HTMLInputElement>('[name="project-files-search"]')
          ?.focus(),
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
      .find((t) => t.key === kind)
      ?.open();
  });
  const close = useStableCallback((id: string) => {
    const surface = surfaces.find((s) => s.id === id);
    if (surface) return closeSurface(surface);
    const chat = chatRefs.get(id);
    const store = useComposerDraftStore.getState();
    const sessionId = chat ? store.getDraftIdByRef(chat) : null;
    if (sessionId) discardEmptyWorkspaceDraft(sessionId);
    update((l) => removeTab(l, id));
  });
  const title = (id: string) => {
    const surface = surfaces.find((s) => s.id === id);
    if (surface?.kind === "pull-requests") return gt`Pull requests`;
    if (surface) return surfaceTitle(surface, sessions, terminalLabels, messages);
    return chats.find((c) => c.id === chatRefs.get(id)?.threadId)?.title ?? gt`New chat`;
  };
  const serverThreadRef = currentShell && current ? current : session;
  const openToolDiff = useStableCallback((target: ToolCallDiffTarget) => {
    useDiffPanelStore.getState().selectToolCall(serverThreadRef, target);
    rail("diff");
  });
  const runShellCommand = useStableCallback((command: string) =>
    addTerminal(first(layout, "bottom"), command),
  );
  const host = { register, openToolDiff, runShellCommand };
  const shortcutContext = useStableCallback(() => ({
    terminalFocus: isTerminalFocused(),
    terminalOpen: layout.bottomOpen,
    previewFocus: isPreviewFocused(),
    previewOpen: surfaces.some((s) => s.kind === "preview"),
    isWeb: !isElectron,
    isDesktop: isElectron,
  }));
  const newTerminal = useStableCallback(() => addTerminal(first(layout, "bottom")));
  const toggleZoom = useStableCallback(() => maximize(zoom ? null : main));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the desk with the application shortcut dispatcher
  useEffect(() => {
    const run = (action: () => void) => (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      action();
    };
    return registerCommands(
      {
        "filePicker.toggle": run(() => setPicker((p) => !p)),
        ...(canTerminal && {
          "terminal.toggle": run(toggleBottom),
          "terminal.new": run(newTerminal),
        }),
        "rightPanel.toggle": run(toggleRight),
        "rightPanel.toggleMaximized": run(toggleZoom),
        ...(canChat && { "chat.toggle": run(() => rail("chat")) }),
      },
      {
        capture: true,
        context: shortcutContext,
        when: (event) =>
          !isCommandPaletteOpen() &&
          !isModelPickerOpen() &&
          !(
            event.target instanceof Element &&
            event.target.closest('[role="dialog"],[role="alertdialog"]')
          ),
      },
    );
  }, [
    canChat,
    canTerminal,
    newTerminal,
    rail,
    shortcutContext,
    toggleBottom,
    toggleRight,
    toggleZoom,
  ]);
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
    const surface = surfaces.find((s) => s.id === g.active);
    if (!surface && !chat)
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
    const split = (direction: "horizontal" | "vertical") =>
      terminal.launchTerminal({
        place: (id) => panelStore().splitTerminal(session, g.active, id, direction),
      });
    return (
      <>
        {chat && (
          <div
            data-side-chat-pane={chat.threadId}
            key={g.active}
            className="flex min-h-0 flex-1 flex-col [--chat-lane-padding:1rem]"
          >
            <div className="flex h-9 items-center justify-between border-b border-border px-2">
              <Menu>
                <MenuTrigger render={<Button variant="ghost" size="compact" />} className="min-w-0">
                  <span className="truncate" dir={textDirection(title(g.active))}>
                    {title(g.active)}
                  </span>
                  <ChevronDown className="size-3" />
                </MenuTrigger>
                <MenuPopup align="start">
                  {refs.map((ref) => (
                    <MenuItem key={ref.threadId} onClick={() => show(chatId(ref), g.id)}>
                      <bdi>{title(chatId(ref))}</bdi>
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
            <WorkspaceChat chat={chat} host={host} />
          </div>
        )}
        {surface?.kind === "pull-requests" && (
          <WorkspacePullRequests
            environmentId={environmentId}
            projectId={project.id}
            open={({ projectId, repository, number, host }) => {
              panelStore().openPullRequest(session, { projectId, repository, number, host });
              placeSideTool(g.id);
            }}
          />
        )}
        <RightPanelSurfaceContent
          surface={surface && surface.kind !== "pull-requests" ? surface : null}
          surfaces={surfaces.filter((s) => g.tabs.includes(s.id))}
          activeSurfaceId={g.active}
          threadRef={panelRef}
          chatRef={current ?? session}
          workspaceSession={session}
          serverThreadRef={serverThreadRef}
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
                  composers.current.get(current.threadId)?.sendAnnotation(annotation, image),
              }
            : {})}
          sideChatParentPanel={{ hostRef: session, openToolDiff, runShellCommand }}
          terminal={{
            launchContext: { cwd, worktreePath },
            keybindings,
            onAddTerminalContext: (selection) => {
              if (current) composers.current.get(current.threadId)?.addTerminalContext(selection);
            },
            onSplitTerminal: () => split("horizontal"),
            onSplitTerminalVertical: () => split("vertical"),
            onNewTerminal: () => addTerminal(g.id),
            onActiveTerminalChange: (id) => panelStore().activateTerminal(session, g.active, id),
            onCloseTerminal: (id) => {
              if (surface?.kind === "terminal" && surface.terminalIds.length === 1)
                closeSurface(surface);
              else {
                panelStore().closeTerminal(session, g.active, id);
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
      </>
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
  return (
    <main
      data-workspace-desk=""
      className="@container/desk flex h-dvh min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <WorkHeader
        workspace={workspace}
        showToggle={!right && !zoom}
        toggleRight={toggleRight}
        openPicker={() => setPicker(true)}
      />
      <div className="flex min-h-0 flex-1 overflow-auto">
        {!zoom && (
          <WorkRail
            layout={layout}
            update={update}
            available={available}
            labels={labels}
            rail={rail}
            active={(key) =>
              key === "files"
                ? explorer
                : surfaces.some(
                    (s) => s.kind === key && activeGroups.some((g) => g.active === s.id),
                  )
            }
          />
        )}
        {explorer && (
          <>
            <aside
              ref={explorerRef}
              className="flex min-w-40 shrink-0 flex-col overflow-hidden"
              style={{
                flexBasis: layout.left,
                maxWidth: `calc(100% - ${centerMin + (right ? minWidth("right") : 0) + railAndDividers}px)`,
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
                  className={zoom ? "flex flex-1" : "flex shrink-0"}
                  style={
                    zoom
                      ? undefined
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
              className={`flex overflow-auto ${zoom ? "flex-1" : "shrink-0"}`}
              style={
                zoom
                  ? undefined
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
      <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-border bg-muted/30 ps-1 pe-3 text-xs text-muted-foreground">
        <WorkspaceBranchMenu
          environmentId={environmentId}
          cwd={cwd}
          busy={workspaceActivity(chats).working}
          placement="footer"
        />
        {canTerminal && (
          <button
            type="button"
            onClick={toggleBottom}
            className="flex shrink-0 items-center gap-1 hover:text-foreground"
          >
            <SquareTerminal className="size-3.5" />
            <T>Terminal</T>
          </button>
        )}
        <span className="ms-auto truncate" dir={textDirection(project.title)}>
          {project.title}
        </span>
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

function WorkspaceChat({ chat, host }: { chat: ScopedThreadRef; host: WorkspaceChatHost }) {
  const draftId = useComposerDraftStore((s) => s.getDraftIdByRef(chat));
  return draftId ? (
    <ChatView {...chat} workspaceTab={host} routeKind="draft" draftId={draftId} />
  ) : (
    <ChatView {...chat} workspaceTab={host} routeKind="server" />
  );
}
