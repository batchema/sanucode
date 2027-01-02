import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  type CanvasId,
  type ChatWorkspaceId,
  EnvironmentId,
  type ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { CanvasSummary } from "@t3tools/contracts/canvas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { useClosedViewStore } from "./closedViewStore";
import { focusedThreadPopout } from "./threadPopoutStore";
import { isLocalFile } from "./lib/localFiles";
import { createTabMergedStorage } from "./lib/storage";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import { pathAfterEntryChange } from "@t3tools/client-runtime/project-entry-changes";
import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ProjectEntryChange } from "@t3tools/contracts/project";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  decodeLinkedThreadSurface,
  linkedThreadSurface,
  type LinkedThreadSurface,
} from "./linkedThreadSurface";
import { readRightPanelSheetLayout, type ThreadPanelPresentation } from "./rightPanelLayout";
import type { ChatFileAttachment } from "./types";

const RIGHT_PANEL_KINDS = [
  "diff",
  "files",
  "file",
  "preview",
  "device",
  "terminal",
  "pull-request",
  "pull-requests",
  "subagents",
  "issue",
  "thread",
  "linked-thread",
  "workflow-run",
  "canvas",
] as const;
export type RightPanelKind = (typeof RIGHT_PANEL_KINDS)[number];

export type PullRequestDetailTab = "summary" | "guide" | "timeline" | "code" | "artifacts";

export type FileTabMode = "preview" | "kept";

export interface DeviceTabTarget {
  hostId: string;
  deviceId: string;
  platform: "ios" | "android";
  name: string;
}

export type RightPanelSurface =
  | { id: `browser:${string}`; kind: "preview"; resourceId: string; owner?: string }
  | { id: "browser:new"; kind: "preview"; resourceId: null }
  | {
      id: "device" | `device:${string}`;
      kind: "device";
      target?: DeviceTabTarget;
      title?: string;
      owner?: string;
    }
  | {
      id: `terminal:${string}`;
      kind: "terminal";
      resourceId: string;
      terminalIds: string[];
      activeTerminalId: string;
      splitDirection?: "horizontal" | "vertical";
    }
  | { id: "diff"; kind: "diff" }
  | {
      id: "files";
      kind: "files";
      /** Set when breadcrumbs moved a folder browser up to the workspace root. */
      folderTrail?: string;
    }
  | {
      id: `file:${string}` | `attachment:${string}`;
      kind: "file";
      relativePath: string;
      revealLine: number | null;
      revealRequestId: number;
      tabMode?: "preview";
      attachment?: ChatFileAttachment;
      /** Deepest workspace path retained for navigating back down after moving up. */
      folderTrail?: string;
    }
  | {
      id: `pull-request:${string}`;
      kind: "pull-request";
      /** Cross-environment lists can repeat project ids; thread panels inherit their ref's environment. */
      environmentId?: string;
      projectId: string;
      host?: string;
      repository: string;
      number: number;
      url?: string;
      /** A clicked link waiting for the panel to show where it points; cleared once shown. */
      revealUrl?: string;
      detailTab?: PullRequestDetailTab;
    }
  | { id: "pull-requests"; kind: "pull-requests" }
  | { id: "subagents"; kind: "subagents" }
  /**
   * An issue opened in the issues list's shared panel, or beside a thread. Like `pull-request`,
   * the reference lives in the id so several issues can stay open as peer tabs.
   */
  | {
      id: `issue:${string}`;
      kind: "issue";
      environmentId?: string;
      projectId: string;
      tracker: string;
      host?: string;
      scope: string;
      key: string;
      url?: string;
    }
  /**
   * A thread of the panel's environment shown beside it: a side chat or a subagent. Which one is
   * the thread's own lineage, so the surface only names it.
   */
  | ThreadSurface
  /** A linked environment's thread, read through `viaEnvironmentId`; it has no thread here. */
  | LinkedThreadSurface
  | CanvasSurface
  /** A run opened on the Workflows page, titled as the run is for its tab. */
  | {
      id: `workflow-run:${string}`;
      kind: "workflow-run";
      environmentId: string;
      runId: string;
      title: string;
    };

export type CanvasSurface = {
  id: `canvas:${string}`;
  kind: "canvas";
  canvasId: CanvasId;
  title: string;
  /** The server has listed it, so once it no longer does the canvas was deleted. */
  saved?: true;
  owner?: string;
};

/**
 * A browser tab, device or canvas lives on the server under one thread. `owner` is that thread's
 * `scopedThreadKey` when it is not the panel's own, as in a workspace's panel.
 */
type OwnedSurface =
  | CanvasSurface
  | Extract<RightPanelSurface, { kind: "device" }>
  | Extract<RightPanelSurface, { kind: "preview"; resourceId: string }>;

const ownsResource = (surface: RightPanelSurface): surface is OwnedSurface =>
  surface.kind === "canvas" ||
  (surface.kind === "device" && surface.target !== undefined) ||
  (surface.kind === "preview" && surface.resourceId !== null);

const withOwner = <S extends OwnedSurface>(surface: S, owner: string | undefined): S => {
  if (surface.owner === owner) return surface;
  const { owner: _previous, ...rest } = surface;
  return (owner === undefined ? rest : { ...rest, owner }) as S;
};

const canvasSurface = (
  canvas: Pick<CanvasSummary, "id" | "title">,
  saved: boolean,
  owner?: string,
): CanvasSurface => ({
  id: `canvas:${canvas.id}`,
  kind: "canvas",
  canvasId: canvas.id,
  title: canvas.title,
  ...(saved ? { saved: true } : {}),
  ...(owner === undefined ? {} : { owner }),
});

export type ThreadSurface = { id: `thread:${string}`; kind: "thread"; threadId: ThreadId };

const threadSurface = (threadId: ThreadId): ThreadSurface => ({
  id: `thread:${threadId}`,
  kind: "thread",
  threadId,
});

/**
 * A saved thread surface with its id rebuilt, or null when it names no thread. Builds before
 * subagents opened here saved it as `side-chat`.
 */
export function decodeThreadSurface(surface: object): ThreadSurface | null {
  const { kind, threadId } = surface as Record<string, unknown>;
  if ((kind !== "thread" && kind !== "side-chat") || typeof threadId !== "string") return null;
  return threadId === "" ? null : threadSurface(ThreadId.make(threadId));
}

const RIGHT_PANEL_STORAGE_KEY = "t3code:right-panel-state:v2";
const RIGHT_PANEL_STORAGE_VERSION = 22;

export const PULL_REQUESTS_PANEL_REF = scopeThreadRef(
  EnvironmentId.make("pull-requests-panel"),
  ThreadId.make("pull-requests-panel"),
);

/** The issues page's shared panel, with the same fixed sentinel ref as the pull-request list. */
export const ISSUES_PANEL_REF = scopeThreadRef(
  EnvironmentId.make("issues-panel"),
  ThreadId.make("issues-panel"),
);

/**
 * The pull-request, issues and workflows pages' shared panels are session
 * state: reopening the app should show the list, not last session's tabs and detail fetches.
 */
const isPullRequestsPanelKey = (threadKey: string) =>
  threadKey.endsWith(":pull-requests-panel") ||
  threadKey.endsWith(":issues-panel") ||
  threadKey.endsWith(":workflows-panel");

export interface ThreadRightPanelState {
  isOpen: boolean;
  activeSurfaceId: string | null;
  surfaces: RightPanelSurface[];
  dismissedDeviceSurfaceIds?: string[];
  maximized?: true;
  /** In a workspace, the user hid the chat so main and the side panel take its width. */
  chatHidden?: true;
  /** The user swapped the panels: this one is primary and the chat is the narrow column. */
  panelPrimary?: true;
  /** In a workspace, the side chat shown in the column beside the chat rather than as a tab. */
  sideSurfaceId?: string;
  /** In a workspace, the side panel's tab was chosen last: a narrow window shows one tab at a time. */
  sideChosen?: true;
  /** The user turned off the link to the open file that a primary panel adds to messages. */
  omitsOpenFile?: true;
  proactiveDiffTurnId?: RunId;
  proactiveSubagentsKey?: string;
  proactivePullRequestsKey?: string;
  /** Agents' canvases that already opened by themselves here, so a closed one stays closed. */
  offeredCanvasIds?: string[];
}

export interface ThreadPanelVisibility {
  /** The user's choice for this thread. Absent, the threadDetailsOpenByDefault setting applies. */
  inlineOpen?: boolean;
  popoverOpen: boolean;
}

/**
 * A named place to work in one folder. Its chats are threads started in it: they show its files as
 * the wide column, with the chat beside them and an optional side panel, and all of them share one
 * panel. They stay out of the thread inbox.
 */
export interface PanelWorkspace {
  readonly id: ChatWorkspaceId;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly name: string;
  readonly createdAt: string;
  /** `scopedThreadKey`s of its chats. */
  readonly chatKeys: readonly string[];
}

const WORKSPACE_LAYOUT_PREFIX = "workspace:";
const workspaceLayoutRefs = new Map<string, ScopedThreadRef>();

/**
 * Where a workspace's panel is stored: its own key, not a chat's, so the layout outlives any chat.
 * Only this store knows it. It names no thread, so it must never reach the server.
 */
export function workspaceLayoutRef(
  workspace: Pick<PanelWorkspace, "environmentId" | "id">,
): ScopedThreadRef {
  const ref = scopeThreadRef(
    workspace.environmentId,
    ThreadId.make(`${WORKSPACE_LAYOUT_PREFIX}${workspace.id}`),
  );
  const key = scopedThreadKey(ref);
  const cached = workspaceLayoutRefs.get(key);
  if (cached) return cached;
  workspaceLayoutRefs.set(key, ref);
  return ref;
}

export const isWorkspaceLayoutRef = (ref: ScopedThreadRef): boolean =>
  ref.threadId.startsWith(WORKSPACE_LAYOUT_PREFIX);

const isWorkspaceLayoutKey = (key: string): boolean => {
  const ref = parseScopedThreadKey(key);
  return ref !== null && isWorkspaceLayoutRef(ref);
};

// The preview, terminal and canvas protocols use a thread-shaped session key even
// before a conversation exists. Keep it stable across chats and separate from layout storage.
export function workspaceSessionRef(workspace: Pick<PanelWorkspace, "environmentId" | "id">) {
  return scopeThreadRef(workspace.environmentId, ThreadId.make(`work-${workspace.id}`));
}

const layoutKeysByChat = new WeakMap<Record<string, PanelWorkspace>, Map<string, string>>();

/** The key whose panel `threadKey` shows: its workspace's layout, or its own. */
function layoutKeyOf(workspacesByCheckout: Record<string, PanelWorkspace>, threadKey: string) {
  let keys = layoutKeysByChat.get(workspacesByCheckout);
  if (!keys) {
    keys = new Map();
    for (const workspace of Object.values(workspacesByCheckout)) {
      const layoutKey = scopedThreadKey(workspaceLayoutRef(workspace));
      keys.set(scopedThreadKey(workspaceSessionRef(workspace)), layoutKey);
      for (const chatKey of workspace.chatKeys) keys.set(chatKey, layoutKey);
    }
    layoutKeysByChat.set(workspacesByCheckout, keys);
  }
  return keys.get(threadKey) ?? threadKey;
}

/** The panel a workspace chat shows, its workspace's layout, or `ref` itself. Stable per workspace. */
export function selectWorkspacePanelRef(
  workspacesByCheckout: Record<string, PanelWorkspace>,
  ref: ScopedThreadRef | null,
): ScopedThreadRef | null {
  if (ref === null) return null;
  const entry = selectWorkspaceOfThread(workspacesByCheckout, scopedThreadKey(ref));
  return entry ? workspaceLayoutRef(entry.workspace) : ref;
}

/** The workspace `threadKey` is a chat of, with its checkout key. */
export function selectWorkspaceOfThread(
  workspacesByCheckout: Record<string, PanelWorkspace>,
  threadKey: string | null,
): { readonly checkout: string; readonly workspace: PanelWorkspace } | null {
  if (threadKey === null) return null;
  for (const [checkout, workspace] of Object.entries(workspacesByCheckout)) {
    if (
      workspace.chatKeys.includes(threadKey) ||
      scopedThreadKey(workspaceSessionRef(workspace)) === threadKey
    )
      return { checkout, workspace };
  }
  return null;
}

/**
 * The thread that owns `surface`'s browser tab, device or canvas on the server, shown in
 * `panelRef`'s panel. Null for a workspace's tab that names none, which has no server to ask.
 */
export function surfaceOwnerRef(
  panelRef: ScopedThreadRef,
  surface: RightPanelSurface,
): ScopedThreadRef | null {
  const owner = "owner" in surface ? surface.owner : undefined;
  if (owner !== undefined) return parseScopedThreadKey(owner);
  return isWorkspaceLayoutRef(panelRef) ? null : panelRef;
}

interface RightPanelStoreState {
  byThreadKey: Record<string, ThreadRightPanelState>;
  /**
   * The servers' workspaces, as `syncWorkspaces` last had them, keyed by `rightPanelCheckoutKey`.
   * Their chats show the panel stored under `workspaceLayoutRef`.
   */
  workspacesByCheckout: Record<string, PanelWorkspace>;
  /** The open workspace files of each checkout, which every thread working there shows as tabs. */
  fileTabsByCheckout: Record<string, readonly FileSurface[]>;
  /** The checkout whose file tabs each thread shows; absent until the thread is first viewed. */
  checkoutByThreadKey: Record<string, string>;
  pendingMaximizeThreadKey: string | null;
  requestMaximize: (ref: ScopedThreadRef) => void;
  consumeMaximizeRequest: (ref: ScopedThreadRef) => boolean;
  threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility>;
  userActionRevisionByThreadKey: Record<string, number>;
  closeRevisionByThreadKey: Record<string, number>;
  /** Panel terminals the server last listed, per thread and terminal manager snapshot. */
  terminalObservationsByThreadKey: Record<string, PanelTerminalObservation>;
  getUserActionRevision: (ref: ScopedThreadRef) => number;
  markUserAction: (ref: ScopedThreadRef) => number;
  /** Refused if the user chose a panel after expectedUserActionRevision was read. */
  openProactive: (
    ref: ScopedThreadRef,
    request:
      | Extract<RightPanelSurface, { kind: "pull-request" }>
      | (Extract<RightPanelSurface, { kind: "pull-requests" }> & { key?: string })
      | {
          kind: "subagents";
          key: string;
          /** The active thread tab shows no composer (read-only, or hidden by a pop-out), so it yields like any other tab. */
          activeThreadYields?: boolean;
        }
      | { kind: "diff"; turnId: RunId },
    expectedUserActionRevision: number,
    activateExisting?: boolean,
  ) => boolean;
  open: (
    ref: ScopedThreadRef,
    kind: Exclude<
      RightPanelKind,
      | "file"
      | "terminal"
      | "pull-request"
      | "issue"
      | "thread"
      | "linked-thread"
      | "workflow-run"
      | "canvas"
    >,
  ) => void;
  /** Opens a side chat or subagent of `ref`'s environment as a tab; `ref` itself has no tab. */
  openThread: (ref: ScopedThreadRef, threadId: ThreadId) => void;
  openLinkedThread: (ref: ScopedThreadRef, target: LinkedThreadTarget) => void;
  /** Records the title the linked environment gave, so the tab and a reopened one show it. */
  setLinkedThreadTitle: (ref: ScopedThreadRef, surfaceId: string, title: string) => void;
  /**
   * `saved`: the server has it. A new canvas exists only here until its first stroke. `owner`, the
   * thread the canvas is under, defaults to the one acting through `ref`.
   */
  openCanvas: (
    ref: ScopedThreadRef,
    canvas: Pick<CanvasSummary, "id" | "title">,
    saved: boolean,
    owner?: ScopedThreadRef,
  ) => void;
  renameCanvas: (ref: ScopedThreadRef, surfaceId: string, title: string) => void;
  /**
   * Matches the canvas tabs `ref`'s thread owns to its list on the server, wherever they are open,
   * and with `autoOpen` shows an agent's new one in the panel `ref` shows.
   */
  reconcileCanvases: (
    ref: ScopedThreadRef,
    canvases: ReadonlyArray<CanvasSummary>,
    autoOpen: boolean,
  ) => void;
  /** `owner`, the thread with the device session, defaults to the one acting through `ref`. */
  openDevice: (
    ref: ScopedThreadRef,
    target: DeviceTabTarget,
    automatic?: boolean,
    owner?: ScopedThreadRef,
  ) => void;
  /** Drops a powered-off device's tab from every thread, so an agent can still open it again. */
  closeStoppedDevice: (
    environmentId: string,
    device: Pick<DeviceTabTarget, "hostId" | "deviceId">,
  ) => void;
  renameDevice: (ref: ScopedThreadRef, surfaceId: string, title: string, fallback: string) => void;
  openBrowser: (ref: ScopedThreadRef, tabId: string | null) => void;
  openFile: (
    ref: ScopedThreadRef,
    relativePath: string,
    line?: number,
    tabMode?: FileTabMode,
  ) => void;
  keepFile: (ref: ScopedThreadRef, relativePath: string) => void;
  /** Moves the file tabs a rename moved, and closes the ones a delete removed. */
  followEntryChange: (ref: ScopedThreadRef, change: ProjectEntryChange) => void;
  /** Drops the file's line reveal once the user dismisses it, only while it is still `revealRequestId`. */
  settleFileReveal: (ref: ScopedThreadRef, relativePath: string, revealRequestId: number) => void;
  /** Moves in place; "" opens the root explorer. folderTrail keeps the return path; keepSource opens beside the source. */
  navigateFolder: (
    ref: ScopedThreadRef,
    surfaceId: string,
    relativePath: string,
    folderTrail: string,
    keepSource?: boolean,
  ) => void;
  openAttachment: (ref: ScopedThreadRef, attachment: ChatFileAttachment) => void;
  openPullRequest: (
    ref: ScopedThreadRef,
    target: {
      environmentId?: string;
      projectId: string;
      host?: string;
      repository: string;
      number: number;
      url?: string;
      /** A clicked link to reveal; reopening a surface passes only its `url`. */
      revealUrl?: string;
      detailTab?: PullRequestDetailTab;
    },
  ) => void;
  openIssue: (ref: ScopedThreadRef, target: IssueSurfaceTarget) => void;
  /**
   * Makes `target` the panel's one tab, in place of the run it held. The panel opens only the
   * first time; after that it stays as the user left it.
   */
  openWorkflowRun: (
    ref: ScopedThreadRef,
    target: { environmentId: string; runId: string; title: string },
  ) => void;
  setPullRequestDetailTab: (
    ref: ScopedThreadRef,
    surfaceId: string,
    detailTab: PullRequestDetailTab,
  ) => void;
  /** Clears the surface's pending link only while it is still `revealUrl`. */
  settlePullRequestReveal: (ref: ScopedThreadRef, surfaceId: string, revealUrl: string) => void;
  openTerminal: (ref: ScopedThreadRef, terminalId: string) => void;
  splitTerminal: (
    ref: ScopedThreadRef,
    surfaceId: string,
    terminalId: string,
    direction?: "horizontal" | "vertical",
  ) => void;
  activateTerminal: (ref: ScopedThreadRef, surfaceId: string, terminalId: string) => void;
  closeTerminal: (ref: ScopedThreadRef, surfaceId: string, terminalId: string) => void;
  activateSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  /** Agent-driven activation. Not a user action, so it does not move keyboard focus. */
  revealSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeSurfaces: (ref: ScopedThreadRef, surfaceIds: readonly string[]) => void;
  closeOtherSurfaces: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeSurfacesToRight: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeAllSurfaces: (ref: ScopedThreadRef) => void;
  moveSurface: (ref: ScopedThreadRef, surfaceId: string, toIndex: number) => void;
  moveSurfaces: (ref: ScopedThreadRef, surfaceIds: readonly string[], targetId: string) => void;
  /** Matches the browser tabs `ref`'s thread owns, wherever they are open, to its sessions. */
  reconcileBrowserSurfaces: (
    ref: ScopedThreadRef,
    tabIds: readonly string[],
    hiddenTabIds?: ReadonlySet<string>,
    /** For tabs that closed: the tab that opened each one, to return to when it was active. */
    openerTabIds?: ReadonlyMap<string, string>,
  ) => void;
  /**
   * Shows `checkout`'s file tabs in the thread's panel, or none when it has no checkout. A
   * workspace's panel keeps its own file tabs, so this leaves it alone.
   */
  reconcileFileSurfaces: (ref: ScopedThreadRef, checkout: string | null) => void;
  /**
   * Drops panel terminals the server listed before, in the same snapshot, and no longer does. Acts on
   * `ref`'s own panel, even in a workspace, as terminals belong to one thread.
   */
  reconcileTerminalSurfaces: (
    ref: ScopedThreadRef,
    serverIds: readonly string[],
    snapshotId: string | symbol,
  ) => void;
  show: (ref: ScopedThreadRef) => void;
  close: (ref: ScopedThreadRef) => void;
  setMaximized: (ref: ScopedThreadRef, maximized: boolean) => void;
  /** Hides or shows a workspace's chat. Maximized, it restores the layout with the chat shown. */
  toggleChat: (ref: ScopedThreadRef) => void;
  /** Exchanges the chat and the panel. A closed panel opens as the primary one. */
  swapPanels: (ref: ScopedThreadRef, inPopout?: boolean) => void;
  /** Replaces what an environment's server says its workspaces are. */
  syncWorkspaces: (environmentId: EnvironmentId, workspaces: readonly PanelWorkspace[]) => void;
  /** Shows a workspace the server just made, before its list arrives. Returns its checkout key. */
  startWorkspace: (workspace: PanelWorkspace) => string;
  addWorkspaceChat: (checkout: string, ref: ScopedThreadRef) => void;
  releaseWorkspaceChat: (ref: ScopedThreadRef) => void;
  setOmitsOpenFile: (ref: ScopedThreadRef, omits: boolean) => void;
  /** Keeps a draft's arrangement when it moves to another environment. */
  moveArrangement: (from: ScopedThreadRef, to: ScopedThreadRef) => void;
  toggleVisibility: (ref: ScopedThreadRef, inPopout?: boolean) => void;
  setThreadPanelOpen: (
    ref: ScopedThreadRef,
    presentation: ThreadPanelPresentation,
    open: boolean,
  ) => void;
  removeThread: (ref: ScopedThreadRef) => void;
}

interface PanelTerminalObservation {
  readonly ids: readonly string[];
  readonly snapshotId: string | symbol;
}

const EMPTY_THREAD_STATE: ThreadRightPanelState = {
  isOpen: false,
  activeSurfaceId: null,
  surfaces: [],
};

const DEFAULT_THREAD_PANEL_VISIBILITY: ThreadPanelVisibility = { popoverOpen: false };

const singletonSurface = (
  kind: Exclude<
    RightPanelKind,
    | "file"
    | "preview"
    | "terminal"
    | "pull-request"
    | "issue"
    | "thread"
    | "linked-thread"
    | "workflow-run"
    | "canvas"
  >,
): RightPanelSurface => {
  switch (kind) {
    case "diff":
      return { id: "diff", kind };
    case "files":
      return { id: "files", kind };
    case "pull-requests":
      return { id: "pull-requests", kind };
    case "subagents":
      return { id: "subagents", kind };
    case "device":
      return { id: "device", kind };
  }
};

const browserSurface = (tabId: string | null, owner?: string): RightPanelSurface =>
  tabId
    ? {
        id: `browser:${tabId}`,
        kind: "preview",
        resourceId: tabId,
        ...(owner === undefined ? {} : { owner }),
      }
    : { id: "browser:new", kind: "preview", resourceId: null };

type FileSurface = Extract<RightPanelSurface, { kind: "file" }>;

export function rightPanelCheckoutKey(environmentId: string, workspaceRoot: string): string {
  return JSON.stringify([environmentId, workspaceRoot]);
}

/** An attachment belongs to its thread; a workspace file belongs to the checkout. */
function isCheckoutFile(surface: RightPanelSurface): surface is FileSurface {
  return surface.kind === "file" && surface.attachment === undefined;
}

export function isPreviewFileSurface(
  surface: RightPanelSurface,
): surface is FileSurface & { tabMode: "preview" } {
  return (
    surface.kind === "file" && surface.tabMode === "preview" && surface.attachment === undefined
  );
}

// Workspace entry paths use '/', including on Windows.
function normalizeWorkspaceFilePath(requestedPath: string): string {
  return /^[A-Za-z]:\/+$/.test(requestedPath)
    ? requestedPath
    : requestedPath.replace(/\/+$/, "") || requestedPath;
}

const fileSurface = (
  relativePath: string,
  revealLine: number | null,
  revealRequestId: number,
  tabMode?: FileTabMode,
): FileSurface => ({
  id: `file:${relativePath}`,
  kind: "file",
  relativePath,
  revealLine,
  revealRequestId,
  ...(tabMode === "preview" ? { tabMode: "preview" } : {}),
});

const attachmentSurface = (attachment: ChatFileAttachment): RightPanelSurface => ({
  id: `attachment:${attachment.id}`,
  kind: "file",
  relativePath: attachment.name,
  revealLine: null,
  revealRequestId: 0,
  attachment,
});

const terminalSurface = (terminalId: string): RightPanelSurface => ({
  id: `terminal:${terminalId}`,
  kind: "terminal",
  resourceId: terminalId,
  terminalIds: [terminalId],
  activeTerminalId: terminalId,
});

export type PullRequestSurface = Extract<RightPanelSurface, { kind: "pull-request" }>;

export function pullRequestSurfaceId(target: {
  environmentId?: string;
  projectId: string;
  host?: string;
  repository: string;
  number: number;
}): PullRequestSurface["id"] {
  const scope =
    target.environmentId === undefined ? "" : `${encodeURIComponent(target.environmentId)}:`;
  const host = target.host === undefined ? "" : `${encodeURIComponent(target.host.toLowerCase())}:`;
  return `pull-request:${scope}${encodeURIComponent(target.projectId)}:${host}${encodeURIComponent(target.repository)}:${target.number}`;
}

export type IssueSurface = Extract<RightPanelSurface, { kind: "issue" }>;

export interface IssueSurfaceTarget {
  environmentId?: string;
  projectId: string;
  tracker: string;
  host?: string;
  scope: string;
  key: string;
  url?: string;
}

function issueSurfaceId(target: Omit<IssueSurfaceTarget, "url">): IssueSurface["id"] {
  const environment =
    target.environmentId === undefined ? "" : `${encodeURIComponent(target.environmentId)}:`;
  const host = target.host === undefined ? "" : `${encodeURIComponent(target.host.toLowerCase())}:`;
  return `issue:${environment}${encodeURIComponent(target.projectId)}:${target.tracker}:${host}${encodeURIComponent(target.scope.toLowerCase())}:${encodeURIComponent(target.key)}`;
}

function issueSurface(target: IssueSurfaceTarget): IssueSurface {
  return {
    id: issueSurfaceId(target),
    kind: "issue",
    ...(target.environmentId === undefined ? {} : { environmentId: target.environmentId }),
    projectId: target.projectId,
    tracker: target.tracker,
    ...(typeof target.host === "string" ? { host: target.host.toLowerCase() } : {}),
    scope: target.scope,
    key: target.key,
    ...(typeof target.url === "string" ? { url: target.url } : {}),
  };
}

/**
 * A host-less pull request (a legacy thread link, an old saved tab) still names its host in its
 * URL, which need not be the project's: a Source PR in a GitHub checkout is not a GitHub PR.
 */
export function withPullRequestUrlHost<
  T extends { readonly host?: string | undefined; readonly url?: string; readonly number: number },
>(target: T): T {
  if (typeof target.host === "string" || typeof target.url !== "string") return target;
  const link = sourceControlClients.parseChangeRequestUrl(target.url)?.link;
  return link === undefined || link.number !== target.number
    ? target
    : { ...target, host: (link.authority ?? link.host).toLowerCase() };
}

export function pullRequestSurface(target: {
  environmentId?: string;
  projectId: string;
  host?: string;
  repository: string;
  number: number;
  url?: string;
  detailTab?: PullRequestDetailTab;
}): PullRequestSurface {
  return {
    id: pullRequestSurfaceId(target),
    kind: "pull-request",
    ...(target.environmentId === undefined ? {} : { environmentId: target.environmentId }),
    projectId: target.projectId,
    ...(typeof target.host === "string" ? { host: target.host.toLowerCase() } : {}),
    repository: target.repository,
    number: target.number,
    ...(typeof target.url === "string" ? { url: target.url } : {}),
    ...(target.detailTab === undefined ? {} : { detailTab: target.detailTab }),
  };
}

/** A pending link belongs to the click that made it, not to a reload or a reopen. */
const withoutReveal = (surface: RightPanelSurface): RightPanelSurface => {
  if (surface.kind !== "pull-request" || surface.revealUrl === undefined) return surface;
  const { revealUrl: _pending, ...rest } = surface;
  return rest;
};

const deviceSurfaceId = (device: Pick<DeviceTabTarget, "hostId" | "deviceId">) =>
  `device:${encodeURIComponent(device.hostId)}:${encodeURIComponent(device.deviceId)}` as const;

const upsertSurface = (
  current: ThreadRightPanelState,
  surface: RightPanelSurface,
  activate = true,
): ThreadRightPanelState => ({
  ...current,
  isOpen: true,
  surfaces: current.surfaces.some((entry) => entry.id === surface.id)
    ? current.surfaces
    : [...current.surfaces, surface],
  activeSurfaceId: activate ? surface.id : current.activeSurfaceId,
});

const updateThreadStateMap = (
  byThreadKey: Record<string, ThreadRightPanelState>,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Record<string, ThreadRightPanelState> => {
  const current = byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  const next = updater(current);
  if (
    !next.isOpen &&
    next.activeSurfaceId === null &&
    next.surfaces.length === 0 &&
    !next.panelPrimary &&
    next.sideSurfaceId === undefined &&
    !next.omitsOpenFile &&
    !next.dismissedDeviceSurfaceIds?.length &&
    next.proactiveDiffTurnId === undefined &&
    next.proactiveSubagentsKey === undefined &&
    next.proactivePullRequestsKey === undefined
  ) {
    if (!(threadKey in byThreadKey)) return byThreadKey;
    const { [threadKey]: _removed, ...rest } = byThreadKey;
    return rest;
  }
  if (next === current) return byThreadKey;
  return { ...byThreadKey, [threadKey]: next };
};

const updateThreadPanelVisibilityMap = (
  byThreadKey: Record<string, ThreadPanelVisibility>,
  threadKey: string,
  updater: (current: ThreadPanelVisibility) => ThreadPanelVisibility,
): Record<string, ThreadPanelVisibility> => {
  const current = byThreadKey[threadKey] ?? DEFAULT_THREAD_PANEL_VISIBILITY;
  const next = updater(current);
  if (next.inlineOpen === undefined && !next.popoverOpen) {
    if (!(threadKey in byThreadKey)) return byThreadKey;
    const { [threadKey]: _removed, ...rest } = byThreadKey;
    return rest;
  }
  if (next === current) return byThreadKey;
  return { ...byThreadKey, [threadKey]: next };
};

type RightPanelStoreData = Pick<
  RightPanelStoreState,
  | "byThreadKey"
  | "threadPanelVisibilityByThreadKey"
  | "fileTabsByCheckout"
  | "checkoutByThreadKey"
  | "workspacesByCheckout"
>;

const NO_FILE_TABS: readonly FileSurface[] = [];

function sameSurfaces(a: readonly RightPanelSurface[], b: readonly RightPanelSurface[]) {
  return a.length === b.length && a.every((surface, index) => surface === b[index]);
}

function keptFile(file: FileSurface): FileSurface {
  if (file.tabMode === undefined) return file;
  const { tabMode: _tabMode, ...kept } = file;
  return kept;
}

/** Both lists' tabs, each file at its latest reveal, with at most one of them a preview. */
function mergeFileTabs(shared: readonly FileSurface[], own: readonly FileSurface[]) {
  const merged = new Map<string, FileSurface>(shared.map((file) => [file.id, file]));
  for (const file of own) {
    const existing = merged.get(file.id);
    const latest = existing && existing.revealRequestId >= file.revealRequestId ? existing : file;
    merged.set(
      file.id,
      existing && !(existing.tabMode && file.tabMode) ? keptFile(latest) : latest,
    );
  }
  const files = [...merged.values()];
  const preview = files.findLastIndex(isPreviewFileSurface);
  return files.map((file, index) => (index === preview ? file : keptFile(file)));
}

/** The thread's panel with exactly `files` as its workspace file tabs, its other tabs in place. */
function withCheckoutFiles(
  current: ThreadRightPanelState,
  files: readonly FileSurface[],
): ThreadRightPanelState {
  if (sameSurfaces(current.surfaces.filter(isCheckoutFile), files)) return current;
  const remaining = [...files];
  const surfaces = current.surfaces.flatMap<RightPanelSurface>((surface) => {
    if (!isCheckoutFile(surface)) return [surface];
    const file = remaining.shift();
    return file ? [file] : [];
  });
  surfaces.push(...remaining);
  const closed = new Set(
    current.surfaces
      .filter((surface) => !surfaces.some((entry) => entry.id === surface.id))
      .map((surface) => surface.id),
  );
  const { activeSurfaceId, isOpen } = withoutSurfaces(current, closed);
  return {
    ...current,
    surfaces,
    isOpen: isOpen || (current.isOpen && surfaces.length > 0),
    // A closed panel with nothing selected opens on a file, not on the launcher.
    activeSurfaceId:
      activeSurfaceId ?? (!current.isOpen || closed.size > 0 ? (files.at(-1)?.id ?? null) : null),
  };
}

function putWorkspace<S extends Pick<RightPanelStoreData, "workspacesByCheckout">>(
  state: S,
  { id, environmentId, projectId, cwd, name, createdAt, chatKeys }: PanelWorkspace,
): S {
  const checkout = rightPanelCheckoutKey(environmentId, cwd);
  const workspace = { id, environmentId, projectId, cwd, name, createdAt, chatKeys };
  return {
    ...state,
    workspacesByCheckout: { ...state.workspacesByCheckout, [checkout]: workspace },
  };
}

/** A workspace's main column holds its files; everything else opens in its side panel. */
export function isWorkspaceMainSurface(surface: RightPanelSurface): boolean {
  return surface.kind === "file" || surface.kind === "files";
}

/**
 * A workspace's panel: `activeSurfaceId` is the file its main column shows, never empty, and
 * `sideSurfaceId` is the side panel's tab, which `isOpen` shows.
 */
function arrangedForWorkspace(
  current: ThreadRightPanelState,
  fallback: string | null = null,
): ThreadRightPanelState {
  let next = current;
  const active = next.surfaces.find((surface) => surface.id === next.activeSurfaceId);
  if (active && !isWorkspaceMainSurface(active)) {
    const alreadyChosen = next.sideChosen === true && next.sideSurfaceId === active.id;
    next = {
      ...next,
      sideSurfaceId: active.id,
      sideChosen: true,
      isOpen: alreadyChosen ? next.isOpen : true,
      activeSurfaceId: null,
    };
  }
  if (
    next.sideSurfaceId !== undefined &&
    !next.surfaces.some((surface) => surface.id === next.sideSurfaceId)
  ) {
    // Closing a side tab shows the one opened before it, or closes the side panel.
    const previous = next.surfaces.findLast((surface) => !isWorkspaceMainSurface(surface));
    const { sideSurfaceId: _closed, sideChosen, ...rest } = next;
    next = previous
      ? { ...rest, sideSurfaceId: previous.id, ...(sideChosen ? { sideChosen } : {}) }
      : { ...rest, isOpen: false };
  }
  if (!next.surfaces.some(isWorkspaceMainSurface)) {
    next = { ...next, surfaces: [...next.surfaces, singletonSurface("files")] };
  }
  const main = next.surfaces.filter(isWorkspaceMainSurface);
  const activeSurfaceId =
    (
      main.find((surface) => surface.id === next.activeSurfaceId) ??
      main.find((surface) => surface.id === fallback) ??
      main.at(-1)
    )?.id ?? null;
  return next.activeSurfaceId === activeSurfaceId ? next : { ...next, activeSurfaceId };
}

const EMPTY_WORKSPACE_STATE = arrangedForWorkspace(EMPTY_THREAD_STATE);

/** `panelKey` and every other panel with a tab `ownerKey`'s thread owns. */
function panelsHoldingOwner(state: RightPanelStoreData, panelKey: string, ownerKey: string) {
  return [
    panelKey,
    ...Object.entries(state.byThreadKey).flatMap(([key, panel]) =>
      key !== panelKey &&
      panel.surfaces.some((surface) => "owner" in surface && surface.owner === ownerKey)
        ? [key]
        : [],
    ),
  ];
}

/** The tab beside the chat, or null while the panel is closed: a workspace's side tab. */
function shownPanelSurface(
  panelKey: string,
  panel: ThreadRightPanelState,
): RightPanelSurface | null {
  if (!panel.isOpen) return null;
  const id = isWorkspaceLayoutKey(panelKey) ? panel.sideSurfaceId : panel.activeSurfaceId;
  return panel.surfaces.find((surface) => surface.id === id) ?? null;
}

/** The one tab a window too narrow for a workspace's columns shows: the one chosen last. */
export function narrowSurfaceId(state: ThreadRightPanelState): string | null {
  return state.sideChosen ? (state.sideSurfaceId ?? state.activeSurfaceId) : state.activeSurfaceId;
}

function updatedInWorkspace(
  shown: ThreadRightPanelState,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
  byUser: boolean,
): ThreadRightPanelState {
  // The user's updates see the tab chosen last as the active one, so choosing main's file again
  // counts. Automatic ones see main's file, so a rename can follow it.
  const chosen = byUser ? narrowSurfaceId(shown) : shown.activeSurfaceId;
  const current = chosen === shown.activeSurfaceId ? shown : { ...shown, activeSurfaceId: chosen };
  let updated = updater(current);
  if (updated === current) return shown;
  // Opening a file needs the sheet on a narrow screen. In columns it is already visible in
  // main, so leave the side panel closed unless the user explicitly toggled it.
  if (
    !shown.isOpen &&
    updated.isOpen &&
    (updated.activeSurfaceId !== chosen || updated.surfaces !== current.surfaces) &&
    updated.surfaces.some(
      (tab) => tab.id === updated.activeSurfaceId && isWorkspaceMainSurface(tab),
    ) &&
    (typeof window === "undefined" ||
      !readRightPanelSheetLayout(focusedThreadPopout()?.window ?? window))
  ) {
    updated = { ...updated, isOpen: false };
  }
  // Main keeps its file, or shows the nearest one left when that closed.
  const mainIndex = shown.surfaces.findIndex((surface) => surface.id === shown.activeSurfaceId);
  const survives = (id: string | null) => updated.surfaces.some((surface) => surface.id === id);
  const main =
    [...shown.surfaces.slice(mainIndex), ...shown.surfaces.slice(0, mainIndex).toReversed()].find(
      (surface) => isWorkspaceMainSurface(surface) && survives(surface.id),
    )?.id ?? null;
  const active = updated.surfaces.find((surface) => surface.id === updated.activeSurfaceId);
  if (!byUser || !shown.sideChosen || !active || !isWorkspaceMainSurface(active)) {
    return arrangedForWorkspace(updated, main);
  }
  // Closing the chosen side tab picks a neighbour, which must not switch main's file.
  if (!survives(chosen)) return arrangedForWorkspace({ ...updated, activeSurfaceId: null }, main);
  const { sideChosen: _chosen, ...rest } = updated;
  return arrangedForWorkspace(rest, main);
}

/**
 * The panel stored under `threadKey` as a view of it would show it: arranged for a workspace, or
 * with its checkout's current file tabs.
 */
const shownThreadState = (state: RightPanelStoreData, threadKey: string): ThreadRightPanelState => {
  const thread = state.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  if (isWorkspaceLayoutKey(threadKey)) return arrangedForWorkspace(thread);
  const checkout = state.checkoutByThreadKey[threadKey];
  if (checkout === undefined) return thread;
  return withCheckoutFiles(thread, state.fileTabsByCheckout[checkout] ?? NO_FILE_TABS);
};

const updateThread = (
  state: RightPanelStoreData,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
  byUser = false,
): RightPanelStoreData => {
  const current = state.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  const checkout = state.checkoutByThreadKey[threadKey];
  const openFiles =
    checkout === undefined ? undefined : (state.fileTabsByCheckout[checkout] ?? NO_FILE_TABS);
  const inWorkspace = isWorkspaceLayoutKey(threadKey);
  // Another thread can have changed the checkout's tabs since this one was last shown.
  const byThreadKey = updateThreadStateMap(state.byThreadKey, threadKey, () => {
    const shown = shownThreadState(state, threadKey);
    return inWorkspace ? updatedInWorkspace(shown, updater, byUser) : updater(shown);
  });
  const next = byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  let { fileTabsByCheckout } = state;
  if (checkout !== undefined && openFiles !== undefined) {
    const files = next.surfaces.filter(isCheckoutFile);
    if (!sameSurfaces(files, openFiles)) {
      fileTabsByCheckout = { ...fileTabsByCheckout, [checkout]: files };
    }
  }
  let threadPanelVisibilityByThreadKey = state.threadPanelVisibilityByThreadKey;

  if (!current.isOpen && next.isOpen) {
    threadPanelVisibilityByThreadKey = updateThreadPanelVisibilityMap(
      threadPanelVisibilityByThreadKey,
      threadKey,
      (visibility) => (visibility.popoverOpen ? { ...visibility, popoverOpen: false } : visibility),
    );
  } else if (current.isOpen && !next.isOpen) {
    // The store can't see the default setting, so an open popover becomes an explicit inline choice.
    threadPanelVisibilityByThreadKey = updateThreadPanelVisibilityMap(
      threadPanelVisibilityByThreadKey,
      threadKey,
      (visibility) =>
        visibility.popoverOpen && visibility.inlineOpen !== true
          ? { ...visibility, inlineOpen: true }
          : visibility,
    );
  }

  return {
    byThreadKey,
    threadPanelVisibilityByThreadKey,
    fileTabsByCheckout,
    checkoutByThreadKey: state.checkoutByThreadKey,
    workspacesByCheckout: state.workspacesByCheckout,
  };
};

/** The key of the panel `threadKey` shows: its workspace's layout for a workspace chat. */
const panelKeyOf = (state: Pick<RightPanelStoreData, "workspacesByCheckout">, threadKey: string) =>
  layoutKeyOf(state.workspacesByCheckout, threadKey);

/** `ownerKey` as the owner of a resource shown in `panelKey`'s panel: absent when it is that one. */
const ownerIn = (panelKey: string, ownerKey: string): string | undefined =>
  ownerKey === panelKey || isWorkspaceLayoutKey(ownerKey) ? undefined : ownerKey;

const automaticUpdate = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Partial<RightPanelStoreState> => ({
  ...updateThread(state, panelKeyOf(state, threadKey), updater),
});

// A side chat pane has no panel of its own, so its panel actions open in its parent's panel.
const panelHosts = new Map<string, ScopedThreadRef>();

/** Routes `guest`'s panel actions to `host`'s panel until the returned cleanup runs. */
export function hostRightPanel(guest: ScopedThreadRef, host: ScopedThreadRef): () => void {
  const guestKey = scopedThreadKey(guest);
  panelHosts.set(guestKey, host);
  return () => {
    if (panelHosts.get(guestKey) === host) panelHosts.delete(guestKey);
  };
}

/** The thread whose panel shows `ref` as a side chat, or `ref` itself. */
export function sideChatHostRef(ref: ScopedThreadRef): ScopedThreadRef {
  return panelHosts.get(scopedThreadKey(ref)) ?? ref;
}

/**
 * The panel that shows `ref`'s panel actions: its host's, or its workspace's layout. A layout names
 * no thread, so a browser tab or device opened there belongs to `sideChatHostRef(ref)`.
 */
export function rightPanelHostRef(ref: ScopedThreadRef): ScopedThreadRef {
  const host = sideChatHostRef(ref);
  return selectWorkspacePanelRef(useRightPanelStore.getState().workspacesByCheckout, host) ?? host;
}

/** The thread acting through `guestKey`: a side chat pane acts as the chat that shows it. */
const actingKeyOf = (guestKey: string): string => {
  const host = panelHosts.get(guestKey);
  return host === undefined ? guestKey : scopedThreadKey(host);
};

/** The owner to record on a resource `ref`'s thread opens in the panel it shows, if not that one. */
const actingOwner = (state: RightPanelStoreData, ref: ScopedThreadRef): string | undefined => {
  const acting = actingKeyOf(scopedThreadKey(ref));
  return ownerIn(panelKeyOf(state, acting), acting);
};

// The thread that closed a view in each panel, whose panel reopening it returns to.
const closingThreadByPanelKey = new Map<string, string>();

// A thread shown without its side panel, as in a workflow run, has it on its own page.
const panelPages = new Map<string, () => void>();
let panelPagesShown = 0;
let openingInPlace = false;
let openedPanelPage: (() => void) | undefined;

/**
 * Sends the user to the page with `ref`'s panel, through `show`, when they open something in that
 * panel, until the returned cleanup runs.
 */
export function showPanelOnPage(ref: ScopedThreadRef, show: () => void): () => void {
  const threadKey = scopedThreadKey(ref);
  panelPages.set(threadKey, show);
  panelPagesShown += 1;
  return () => {
    if (panelPages.get(threadKey) === show) panelPages.delete(threadKey);
  };
}

/** Runs a panel open that leaves the user where they are: not their click, or it navigates itself. */
export function openPanelInPlace<T>(open: () => T): T {
  const outer = openingInPlace;
  openingInPlace = true;
  try {
    return open();
  } finally {
    openingInPlace = outer;
  }
}

/**
 * Call when the user starts a panel open that has to wait, and finish it through the result. If a
 * workflow run began showing a thread meanwhile, the open started on the page the user left, so it
 * stays in place.
 */
export function startPanelOpen(): (open: () => void) => void {
  const startedAt = panelPagesShown;
  return (open) => {
    if (startedAt === panelPagesShown) open();
    else openPanelInPlace(open);
  };
}

const userAction = (
  state: RightPanelStoreState,
  guestKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
  closesView = false,
): Partial<RightPanelStoreState> => {
  const acting = actingKeyOf(guestKey);
  return userActionOnThread(state, panelKeyOf(state, acting), updater, closesView, acting);
};

const userActionOnThread = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
  closesView: boolean,
  acting = threadKey,
): Partial<RightPanelStoreState> => {
  if (closesView) closingThreadByPanelKey.set(threadKey, acting);
  const updated = updateThread(
    state,
    threadKey,
    (current) => {
      const next = updater(current);
      if (next === current) return current;
      const removedDevices = current.surfaces.filter(
        (surface) =>
          surface.kind === "device" && !next.surfaces.some((entry) => entry.id === surface.id),
      );
      if (removedDevices.length === 0) return next;
      return {
        ...next,
        dismissedDeviceSurfaceIds: [
          ...new Set([
            ...(next.dismissedDeviceSurfaceIds ?? []),
            ...removedDevices.map((surface) => surface.id),
          ]),
        ],
      };
    },
    true,
  );
  const nextThread = updated.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  if (
    !openingInPlace &&
    !closesView &&
    nextThread.isOpen &&
    updated.byThreadKey[threadKey] !== state.byThreadKey[threadKey]
  ) {
    openedPanelPage = panelPages.get(threadKey) ?? panelPages.get(acting);
  }
  const threadPanelVisibilityByThreadKey =
    nextThread.isOpen && !closesView
      ? updateThreadPanelVisibilityMap(
          updated.threadPanelVisibilityByThreadKey,
          threadKey,
          (visibility) =>
            visibility.popoverOpen ? { ...visibility, popoverOpen: false } : visibility,
        )
      : updated.threadPanelVisibilityByThreadKey;
  return {
    byThreadKey: updated.byThreadKey,
    fileTabsByCheckout: updated.fileTabsByCheckout,
    workspacesByCheckout: updated.workspacesByCheckout,
    threadPanelVisibilityByThreadKey,
    userActionRevisionByThreadKey: {
      ...state.userActionRevisionByThreadKey,
      [threadKey]: (state.userActionRevisionByThreadKey[threadKey] ?? 0) + 1,
    },
    ...(closesView
      ? {
          closeRevisionByThreadKey: {
            ...state.closeRevisionByThreadKey,
            [threadKey]: (state.closeRevisionByThreadKey[threadKey] ?? 0) + 1,
          },
        }
      : {}),
  };
};

const withoutSurfaces = (
  current: ThreadRightPanelState,
  closing: ReadonlySet<string>,
): ThreadRightPanelState => {
  const surfaces = current.surfaces.filter((surface) => !closing.has(surface.id));
  if (surfaces.length === current.surfaces.length) return current;
  let activeSurfaceId = current.activeSurfaceId;
  if (activeSurfaceId !== null && closing.has(activeSurfaceId)) {
    const activeIndex = current.surfaces.findIndex((surface) => surface.id === activeSurfaceId);
    const fallbackIndex = current.surfaces
      .slice(0, activeIndex)
      .filter((surface) => !closing.has(surface.id)).length;
    activeSurfaceId = surfaces[Math.min(fallbackIndex, surfaces.length - 1)]?.id ?? null;
  }
  return {
    ...current,
    isOpen: surfaces.length > 0 && current.isOpen,
    surfaces,
    activeSurfaceId,
  };
};

/** Local files live in this page's memory, so their tabs do not outlive it. */
const persistableThreadState = (thread: ThreadRightPanelState): ThreadRightPanelState => {
  const kept = withoutSurfaces(
    thread,
    new Set(
      thread.surfaces.flatMap((surface) =>
        surface.kind === "file" && surface.attachment && isLocalFile(surface.attachment.id)
          ? [surface.id]
          : [],
      ),
    ),
  );
  return { ...kept, surfaces: kept.surfaces.map(withoutReveal) };
};

const withoutTerminal = (
  current: ThreadRightPanelState,
  surfaceId: string,
  terminalId: string,
): ThreadRightPanelState => {
  const surface = current.surfaces.find(
    (entry) => entry.id === surfaceId && entry.kind === "terminal",
  );
  if (!surface || surface.kind !== "terminal") return current;
  const terminalIds = surface.terminalIds.filter((id) => id !== terminalId);
  if (terminalIds.length === 0) {
    const index = current.surfaces.findIndex((entry) => entry.id === surfaceId);
    const surfaces = current.surfaces.filter((entry) => entry.id !== surfaceId);
    const fallback = surfaces[Math.min(index, surfaces.length - 1)] ?? null;
    return {
      ...current,
      isOpen: surfaces.length > 0 && current.isOpen,
      surfaces,
      activeSurfaceId:
        current.activeSurfaceId === surfaceId ? (fallback?.id ?? null) : current.activeSurfaceId,
    };
  }
  return {
    ...current,
    surfaces: current.surfaces.map((entry) =>
      entry.id === surfaceId && entry.kind === "terminal"
        ? {
            ...entry,
            terminalIds,
            activeTerminalId:
              entry.activeTerminalId === terminalId
                ? terminalIds[
                    Math.min(entry.terminalIds.indexOf(terminalId), terminalIds.length - 1)
                  ]!
                : entry.activeTerminalId,
          }
        : entry,
    ),
  };
};

const activated = (current: ThreadRightPanelState, surfaceId: string): ThreadRightPanelState =>
  current.surfaces.some((surface) => surface.id === surfaceId)
    ? { ...current, isOpen: true, activeSurfaceId: surfaceId }
    : current;

const closeAction = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Partial<RightPanelStoreState> => userAction(state, threadKey, updater, true);

function normalizeRevealLine(line: number | undefined): number | null {
  if (line === undefined || !Number.isFinite(line)) return null;
  return Math.max(1, Math.trunc(line));
}

export function migratePersistedRightPanelState(
  persistedState: unknown,
  version = RIGHT_PANEL_STORAGE_VERSION,
): RightPanelStoreData {
  if (!persistedState || typeof persistedState !== "object") {
    return {
      byThreadKey: {},
      threadPanelVisibilityByThreadKey: {},
      fileTabsByCheckout: {},
      checkoutByThreadKey: {},
      workspacesByCheckout: {},
    };
  }
  const saved = persistedState as Partial<RightPanelStoreData>;
  const byThreadKey =
    "byThreadKey" in persistedState &&
    persistedState.byThreadKey &&
    typeof persistedState.byThreadKey === "object"
      ? Object.fromEntries(
          Object.entries(persistedState.byThreadKey as Record<string, ThreadRightPanelState>)
            .filter(([threadKey]) => !isPullRequestsPanelKey(threadKey))
            .map(([threadKey, threadState]) => {
              const validThreadState =
                threadState && typeof threadState === "object" ? threadState : null;
              const renamedSurfaceIds = new Map<unknown, string>();
              const savedIdOf = new Map<RightPanelSurface, unknown>();
              const migratedSurfaces = Array.isArray(validThreadState?.surfaces)
                ? validThreadState.surfaces.flatMap<RightPanelSurface>((surface) => {
                    if (!surface || typeof surface !== "object") return [];
                    const kind = (surface as { kind?: string }).kind;
                    if (kind === "thread" || kind === "side-chat") {
                      const decoded = decodeThreadSurface(surface);
                      return decoded === null ? [] : [decoded];
                    }
                    // Also drops kinds this build does not know, such as one a newer build saved.
                    if (!(RIGHT_PANEL_KINDS as ReadonlyArray<unknown>).includes(kind)) return [];
                    if (surface.kind === "linked-thread") {
                      const decoded = decodeLinkedThreadSurface(surface);
                      return decoded === null ? [] : [decoded];
                    }
                    if (
                      (surface.kind === "file" || surface.kind === "files") &&
                      "folderTrail" in surface &&
                      typeof surface.folderTrail !== "string"
                    ) {
                      const { folderTrail: _invalid, ...rest } = surface;
                      surface = rest;
                    }
                    if (surface.kind === "file") {
                      const revealLine =
                        typeof surface.revealLine === "number" &&
                        Number.isFinite(surface.revealLine)
                          ? Math.max(1, Math.trunc(surface.revealLine))
                          : null;
                      const revealRequestId =
                        typeof surface.revealRequestId === "number" &&
                        Number.isSafeInteger(surface.revealRequestId) &&
                        surface.revealRequestId >= 0
                          ? surface.revealRequestId
                          : 0;
                      const { tabMode, ...rest } = surface;
                      return [
                        {
                          ...rest,
                          revealLine,
                          revealRequestId,
                          ...(tabMode === "preview" &&
                          rest.attachment === undefined &&
                          typeof rest.id === "string" &&
                          rest.id.startsWith("file:")
                            ? { tabMode: "preview" as const }
                            : {}),
                        },
                      ];
                    }
                    if (surface.kind === "pull-request") {
                      if (
                        typeof surface.projectId !== "string" ||
                        typeof surface.repository !== "string" ||
                        typeof surface.number !== "number" ||
                        !Number.isSafeInteger(surface.number) ||
                        surface.number < 1
                      ) {
                        return [];
                      }
                      const { environmentId, ...rest } = surface;
                      const migrated = pullRequestSurface(
                        withPullRequestUrlHost({
                          ...rest,
                          ...(typeof environmentId === "string" ? { environmentId } : {}),
                        }),
                      );
                      if (migrated.id !== surface.id)
                        renamedSurfaceIds.set(surface.id, migrated.id);
                      savedIdOf.set(migrated, surface.id);
                      return [migrated];
                    }
                    if (surface.kind === "issue") {
                      if (
                        typeof surface.projectId !== "string" ||
                        typeof surface.tracker !== "string" ||
                        typeof surface.scope !== "string" ||
                        typeof surface.key !== "string"
                      ) {
                        return [];
                      }
                      const { environmentId, ...rest } = surface;
                      return [
                        issueSurface({
                          ...rest,
                          ...(typeof environmentId === "string" ? { environmentId } : {}),
                        }),
                      ];
                    }
                    if ("owner" in surface && typeof surface.owner !== "string") {
                      const { owner: _invalid, ...rest } = surface;
                      surface = rest;
                    }
                    if (surface.kind === "canvas") {
                      return typeof surface.canvasId === "string" &&
                        typeof surface.title === "string"
                        ? [surface]
                        : [];
                    }
                    if (surface.kind !== "terminal") return [surface];
                    if (
                      !("resourceId" in surface) ||
                      typeof surface.resourceId !== "string" ||
                      surface.id !== `terminal:${surface.resourceId}`
                    ) {
                      return [];
                    }
                    const terminalIds =
                      "terminalIds" in surface && Array.isArray(surface.terminalIds)
                        ? [
                            ...new Set(
                              surface.terminalIds.filter(
                                (terminalId): terminalId is string =>
                                  typeof terminalId === "string",
                              ),
                            ),
                          ]
                        : [surface.resourceId];
                    const activeTerminalId =
                      "activeTerminalId" in surface &&
                      typeof surface.activeTerminalId === "string" &&
                      terminalIds.includes(surface.activeTerminalId)
                        ? surface.activeTerminalId
                        : (terminalIds[0] ?? surface.resourceId);
                    return [
                      {
                        ...surface,
                        terminalIds: terminalIds.length > 0 ? terminalIds : [surface.resourceId],
                        activeTerminalId,
                      },
                    ];
                  })
                : [];
              const savedActiveSurfaceId = validThreadState?.activeSurfaceId;
              // A host-less tab and a hosted one for the same pull request now share an id; one
              // stays, the saved active one when it is among them.
              const surfacesById = new Map<string, RightPanelSurface>();
              for (const surface of migratedSurfaces) {
                if (
                  !surfacesById.has(surface.id) ||
                  savedIdOf.get(surface) === savedActiveSurfaceId
                )
                  surfacesById.set(surface.id, surface);
              }
              const dedupedSurfaces = [...surfacesById.values()];
              const preferredPreviewId =
                dedupedSurfaces.find(
                  (surface) => surface.id === savedActiveSurfaceId && isPreviewFileSurface(surface),
                )?.id ?? dedupedSurfaces.find(isPreviewFileSurface)?.id;
              const surfaces = dedupedSurfaces.flatMap<RightPanelSurface>((surface) => {
                // File tabs were per thread before 18. Only the one in view joins the checkout's,
                // or every old thread would add all of its own.
                if (
                  version < 18 &&
                  isCheckoutFile(surface) &&
                  (surface.id !== savedActiveSurfaceId || validThreadState?.isOpen === false)
                ) {
                  return [];
                }
                if (!isPreviewFileSurface(surface) || surface.id === preferredPreviewId) {
                  return [surface];
                }
                const { tabMode: _tabMode, ...kept } = surface;
                return [kept];
              });
              const rawActiveSurfaceId =
                typeof savedActiveSurfaceId === "string" &&
                savedActiveSurfaceId.startsWith("side-chat:")
                  ? `thread:${savedActiveSurfaceId.slice("side-chat:".length)}`
                  : (renamedSurfaceIds.get(savedActiveSurfaceId) ?? savedActiveSurfaceId);
              const persistedActiveSurfaceId = surfaces.some(
                (surface) => surface.id === rawActiveSurfaceId,
              )
                ? (rawActiveSurfaceId ?? null)
                : rawActiveSurfaceId === "pull-request"
                  ? (surfaces.find((surface) => surface.kind === "pull-request")?.id ?? null)
                  : null;
              const isOpen =
                surfaces.length > 0 &&
                (typeof validThreadState?.isOpen === "boolean"
                  ? validThreadState.isOpen
                  : persistedActiveSurfaceId !== null);
              const activeSurfaceId =
                persistedActiveSurfaceId ??
                (isOpen || rawActiveSurfaceId === "agents" ? (surfaces[0]?.id ?? null) : null);
              return [
                threadKey,
                {
                  isOpen,
                  surfaces,
                  activeSurfaceId,
                  ...(typeof validThreadState?.proactiveDiffTurnId === "string"
                    ? { proactiveDiffTurnId: RunId.make(validThreadState.proactiveDiffTurnId) }
                    : {}),
                  ...(typeof validThreadState?.proactiveSubagentsKey === "string"
                    ? { proactiveSubagentsKey: validThreadState.proactiveSubagentsKey }
                    : {}),
                  ...(typeof validThreadState?.proactivePullRequestsKey === "string"
                    ? { proactivePullRequestsKey: validThreadState.proactivePullRequestsKey }
                    : {}),
                  ...(Array.isArray(validThreadState?.dismissedDeviceSurfaceIds)
                    ? {
                        dismissedDeviceSurfaceIds:
                          validThreadState.dismissedDeviceSurfaceIds.filter(
                            (id): id is string => typeof id === "string",
                          ),
                      }
                    : {}),
                  ...(Array.isArray(validThreadState?.offeredCanvasIds)
                    ? {
                        offeredCanvasIds: validThreadState.offeredCanvasIds.filter(
                          (id): id is string => typeof id === "string",
                        ),
                      }
                    : {}),
                  ...(validThreadState?.maximized === true ? { maximized: true as const } : {}),
                  ...(validThreadState?.chatHidden === true ? { chatHidden: true as const } : {}),
                  ...(validThreadState?.sideChosen === true ? { sideChosen: true as const } : {}),
                  ...(validThreadState?.panelPrimary === true
                    ? { panelPrimary: true as const }
                    : {}),
                  ...(typeof validThreadState?.sideSurfaceId === "string"
                    ? { sideSurfaceId: validThreadState.sideSurfaceId }
                    : {}),
                  ...(validThreadState?.omitsOpenFile === true
                    ? { omitsOpenFile: true as const }
                    : {}),
                },
              ];
            }),
        )
      : {};
  const threadPanelVisibilityByThreadKey =
    "threadPanelVisibilityByThreadKey" in persistedState &&
    persistedState.threadPanelVisibilityByThreadKey &&
    typeof persistedState.threadPanelVisibilityByThreadKey === "object"
      ? Object.fromEntries(
          Object.entries(
            persistedState.threadPanelVisibilityByThreadKey as Record<string, unknown>,
          ).flatMap(([threadKey, value]) => {
            if (!value || typeof value !== "object" || !("inlineOpen" in value)) return [];
            return typeof value.inlineOpen === "boolean"
              ? [[threadKey, { inlineOpen: value.inlineOpen, popoverOpen: false }]]
              : [];
          }),
        )
      : {};
  const fileTabsByCheckout = saved.fileTabsByCheckout ?? {};
  const checkoutByThreadKey = { ...saved.checkoutByThreadKey };
  // Version 21 moved workspaces to the server, whose ids earlier ones lack.
  const savedWorkspaces =
    version < 21
      ? []
      : Object.entries(
          (saved.workspacesByCheckout ?? {}) as Record<
            string,
            PanelWorkspace & { readonly panelKey?: unknown }
          >,
        ).filter(
          ([, workspace]) =>
            typeof workspace?.id === "string" &&
            typeof workspace.environmentId === "string" &&
            Array.isArray(workspace.chatKeys),
        );
  const workspacesByCheckout: Record<string, PanelWorkspace> = {};
  for (const [checkout, { panelKey, ...workspace }] of savedWorkspaces) {
    workspacesByCheckout[checkout] = workspace;
    // Before 22 a workspace's panel was its first chat's, with that checkout's file tabs.
    const panel = typeof panelKey === "string" ? byThreadKey[panelKey] : undefined;
    const layoutKey = scopedThreadKey(workspaceLayoutRef(workspace));
    if (typeof panelKey !== "string" || panel === undefined || layoutKey in byThreadKey) continue;
    const panelCheckout = checkoutByThreadKey[panelKey];
    const shown =
      panelCheckout === undefined
        ? panel
        : withCheckoutFiles(panel, fileTabsByCheckout[panelCheckout] ?? NO_FILE_TABS);
    byThreadKey[layoutKey] = {
      ...shown,
      surfaces: shown.surfaces.map((surface) =>
        ownsResource(surface) ? withOwner(surface, surface.owner ?? panelKey) : surface,
      ),
    };
    delete byThreadKey[panelKey];
    delete checkoutByThreadKey[panelKey];
  }
  return {
    byThreadKey,
    threadPanelVisibilityByThreadKey,
    fileTabsByCheckout,
    checkoutByThreadKey,
    workspacesByCheckout,
  };
}

// One counter for every file tab, so a reopened tab never reuses a request a viewer already handled.
let lastFileRevealRequestId = 0;

function subagentsKeyIds(key: string | undefined): string[] {
  if (!key) return [];
  return key.split(",").filter((id) => id.length > 0);
}

function subagentsKeyAlreadySeen(seenKey: string | undefined, nextKey: string): boolean {
  const nextIds = subagentsKeyIds(nextKey);
  if (nextIds.length === 0) return true;
  const seenIds = new Set(subagentsKeyIds(seenKey).flatMap((entry) => entry.split("|")));
  // One child's records are `|`-joined; a follow-up adds a record to an entry already offered.
  return nextIds.every((entry) => entry.split("|").some((id) => seenIds.has(id)));
}

function mergeSubagentsKeys(seenKey: string | undefined, nextKey: string): string {
  const merged = new Set(
    [...subagentsKeyIds(seenKey), ...subagentsKeyIds(nextKey)].flatMap((entry) => entry.split("|")),
  );
  return [...merged].sort().join(",");
}

const rightPanelStorage = createTabMergedStorage();

export const useRightPanelStore = create<RightPanelStoreState>()(
  persist(
    (set, get) => ({
      byThreadKey: {},
      fileTabsByCheckout: {},
      checkoutByThreadKey: {},
      workspacesByCheckout: {},
      pendingMaximizeThreadKey: null,
      requestMaximize: (ref) =>
        set((state) => ({ pendingMaximizeThreadKey: panelKeyOf(state, scopedThreadKey(ref)) })),
      consumeMaximizeRequest: (ref) => {
        const state = get();
        if (state.pendingMaximizeThreadKey !== panelKeyOf(state, scopedThreadKey(ref)))
          return false;
        set({ pendingMaximizeThreadKey: null });
        return true;
      },
      threadPanelVisibilityByThreadKey: {},
      userActionRevisionByThreadKey: {},
      closeRevisionByThreadKey: {},
      terminalObservationsByThreadKey: {},
      // Counted per panel, so every chat of a workspace sees a choice made in its shared one.
      getUserActionRevision: (ref) => {
        const state = get();
        return state.userActionRevisionByThreadKey[panelKeyOf(state, scopedThreadKey(ref))] ?? 0;
      },
      markUserAction: (ref) => {
        const revision = get().getUserActionRevision(ref) + 1;
        set((state) => ({
          userActionRevisionByThreadKey: {
            ...state.userActionRevisionByThreadKey,
            [panelKeyOf(state, scopedThreadKey(ref))]: revision,
          },
        }));
        return revision;
      },
      openProactive: (ref, request, expectedUserActionRevision, activateExisting = false) => {
        let opened = false;
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const panelKey = panelKeyOf(state, threadKey);
          // The offer opens in the panel the thread shows; what it offered stays the thread's
          // own, so each chat of a workspace offers its own turns once.
          const offered = state.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
          const panel = shownThreadState(state, panelKey);
          const shown = shownPanelSurface(panelKey, panel);
          const unchosen =
            (state.userActionRevisionByThreadKey[panelKey] ?? 0) === expectedUserActionRevision;
          const offer = (
            record: Pick<
              ThreadRightPanelState,
              "proactiveDiffTurnId" | "proactiveSubagentsKey" | "proactivePullRequestsKey"
            >,
            surface: RightPanelSurface | null,
            activate = true,
          ) => {
            const next =
              surface === null
                ? state
                : updateThread(state, panelKey, (current) =>
                    upsertSurface(current, surface, activate),
                  );
            return {
              ...next,
              byThreadKey: updateThreadStateMap(next.byThreadKey, threadKey, (current) => ({
                ...current,
                ...record,
              })),
            };
          };
          if (request.kind === "diff") {
            if (offered.proactiveDiffTurnId === request.turnId) return state;
            opened =
              unchosen &&
              shown?.kind !== "diff" &&
              shown?.kind !== "pull-request" &&
              shown?.kind !== "pull-requests";
            // Record the offer even when refused, so a revisit does not retry this turn.
            return offer(
              { proactiveDiffTurnId: request.turnId },
              opened ? singletonSurface("diff") : null,
            );
          }
          if (request.kind === "subagents") {
            if (subagentsKeyAlreadySeen(offered.proactiveSubagentsKey, request.key)) {
              // Keep a seen child's new aliases, so it stays seen once its older records drop out.
              const merged = mergeSubagentsKeys(offered.proactiveSubagentsKey, request.key);
              if (merged === offered.proactiveSubagentsKey) return state;
              return offer({ proactiveSubagentsKey: merged }, null);
            }
            const alreadyInSurfaces =
              !activateExisting &&
              panel.isOpen &&
              panel.surfaces.some((entry) => entry.id === "subagents");
            opened = unchosen && !alreadyInSurfaces;
            // Activating would unmount a side thread's composer mid-keystroke, so the tab joins behind it.
            const activate = request.activeThreadYields === true || shown?.kind !== "thread";
            // Record the union of offered ids even when refused, so an omitted child shrinking the key does not reopen.
            return offer(
              {
                proactiveSubagentsKey: mergeSubagentsKeys(
                  offered.proactiveSubagentsKey,
                  request.key,
                ),
              },
              opened ? singletonSurface("subagents") : null,
              activate,
            );
          }
          const offerKey =
            request.kind === "pull-requests" ? (request.key ?? request.id) : request.id;
          if (!activateExisting && offered.proactivePullRequestsKey === offerKey) return state;
          // Keep an existing PR tab where the user left it when revisiting a thread.
          opened =
            unchosen &&
            (activateExisting || !panel.surfaces.some((entry) => entry.id === request.id));
          const surface: RightPanelSurface =
            request.kind === "pull-requests" ? { id: request.id, kind: request.kind } : request;
          // Record the offer even when refused, so a revisit does not reopen a closed tab.
          return offer({ proactivePullRequestsKey: offerKey }, opened ? surface : null);
        });
        return opened;
      },
      open: (ref, kind) => {
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            if (kind === "preview") {
              const existing = current.surfaces.find((surface) => surface.kind === "preview");
              return upsertSurface(current, existing ?? browserSurface(null));
            }
            return upsertSurface(current, singletonSurface(kind));
          }),
        );
      },
      openCanvas: (ref, canvas, saved, owner) =>
        set((state) => {
          const acting = actingKeyOf(scopedThreadKey(ref));
          const panelKey = panelKeyOf(state, acting);
          const surface = canvasSurface(
            canvas,
            saved,
            ownerIn(panelKey, owner === undefined ? acting : scopedThreadKey(owner)),
          );
          return userAction(state, scopedThreadKey(ref), (current) => {
            const existing = current.surfaces.find((entry) => entry.id === surface.id);
            if (existing?.kind !== "canvas" || existing.owner === surface.owner) {
              return upsertSurface(current, surface);
            }
            return upsertSurface(
              {
                ...current,
                surfaces: current.surfaces.map((entry) => (entry === existing ? surface : entry)),
              },
              surface,
            );
          });
        }),
      renameCanvas: (ref, surfaceId, title) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId && surface.kind === "canvas"
                ? { ...surface, title }
                : surface,
            ),
          })),
        ),
      reconcileCanvases: (ref, canvases, autoOpen) =>
        set((state) => {
          const ownerKey = scopedThreadKey(ref);
          if (isWorkspaceLayoutKey(ownerKey)) return state;
          const listed = new Map(canvases.map((canvas) => [canvas.id, canvas]));
          const panelKey = panelKeyOf(state, ownerKey);
          let next: RightPanelStoreData = state;
          for (const key of panelsHoldingOwner(state, panelKey, ownerKey)) {
            const current = shownThreadState(next, key);
            const owned = (surface: RightPanelSurface): surface is CanvasSurface =>
              surface.kind === "canvas" && (surface.owner ?? key) === ownerKey;
            const deleted = new Set<string>();
            let changed = false;
            const surfaces = current.surfaces.map((surface) => {
              if (!owned(surface)) return surface;
              const canvas = listed.get(surface.canvasId);
              if (!canvas) {
                if (surface.saved) deleted.add(surface.id);
                return surface;
              }
              if (surface.saved && surface.title === canvas.title) return surface;
              changed = true;
              return canvasSurface(canvas, true, surface.owner);
            });
            const offered = new Set(current.offeredCanvasIds);
            const offers =
              autoOpen && key === panelKey
                ? canvases.filter(({ id, createdBy }) => createdBy === "agent" && !offered.has(id))
                : [];
            if (!changed && deleted.size === 0 && offers.length === 0) continue;
            // Replacing a side thread's tab would unmount its composer mid-keystroke.
            const activate = shownPanelSurface(key, current)?.kind !== "thread";
            const newest = offers.at(-1);
            next = updateThread(next, key, (thread) => {
              const reconciled = withoutSurfaces({ ...thread, surfaces }, deleted);
              return newest === undefined
                ? reconciled
                : {
                    ...upsertSurface(
                      reconciled,
                      canvasSurface(newest, true, ownerIn(key, ownerKey)),
                      activate,
                    ),
                    offeredCanvasIds: [...offered, ...offers.map(({ id }) => id)],
                  };
            });
          }
          return next;
        }),
      openDevice: (ref, target, automatic = false, owner) =>
        set((state) => {
          const acting = automatic ? scopedThreadKey(ref) : actingKeyOf(scopedThreadKey(ref));
          const ownerKey = ownerIn(
            panelKeyOf(state, acting),
            owner === undefined ? acting : scopedThreadKey(owner),
          );
          return (automatic ? automaticUpdate : userAction)(
            state,
            scopedThreadKey(ref),
            (current) => {
              const id = deviceSurfaceId(target);
              if (automatic && current.dismissedDeviceSurfaceIds?.includes(id)) return current;
              const surface = withOwner({ id, kind: "device", target }, ownerKey);
              // The session is the latest opener's, so the tab follows it.
              const existing = current.surfaces.find(
                (entry): entry is Extract<RightPanelSurface, { kind: "device" }> =>
                  entry.id === id && entry.kind === "device",
              );
              const surfaces = existing
                ? current.surfaces.flatMap((entry) =>
                    entry.id === "device"
                      ? []
                      : [entry === existing ? withOwner(entry, ownerKey) : entry],
                  )
                : current.surfaces.map((entry) => (entry.id === "device" ? surface : entry));
              return upsertSurface(
                {
                  ...current,
                  surfaces,
                  dismissedDeviceSurfaceIds: (current.dismissedDeviceSurfaceIds ?? []).filter(
                    (entry) => entry !== id,
                  ),
                },
                existing ?? surface,
              );
            },
          );
        }),
      openThread: (ref, threadId) =>
        set((state) =>
          sideChatHostRef(ref).threadId === threadId
            ? state
            : userAction(state, scopedThreadKey(ref), (current) =>
                upsertSurface(current, threadSurface(threadId)),
              ),
        ),
      openLinkedThread: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = linkedThreadSurface(target);
            const next = upsertSurface(current, surface);
            return {
              ...next,
              // A later click may know the title or label an earlier one did not.
              surfaces: next.surfaces.map((entry) =>
                entry.id === surface.id && entry.kind === "linked-thread"
                  ? { ...surface, title: surface.title ?? entry.title }
                  : entry,
              ),
            };
          }),
        ),
      setLinkedThreadTitle: (ref, surfaceId, title) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "linked-thread" || existing.title === title) return state;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId && surface.kind === "linked-thread"
                ? { ...surface, title }
                : surface,
            ),
          }));
        }),
      closeStoppedDevice: (environmentId, device) => {
        const closing = new Set([deviceSurfaceId(device)]);
        set((state) =>
          Object.keys(state.byThreadKey)
            .filter((key) => parseScopedThreadKey(key)?.environmentId === environmentId)
            .reduce<RightPanelStoreData>(
              (next, key) =>
                updateThread(next, key, (current) => withoutSurfaces(current, closing)),
              state,
            ),
        );
      },
      renameDevice: (ref, surfaceId, title, fallback) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId && surface.kind === "device"
                ? {
                    ...surface,
                    title: title.trim() || surface.target?.name || fallback,
                  }
                : surface,
            ),
          })),
        ),
      openBrowser: (ref, tabId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = browserSurface(tabId, actingOwner(state, ref));
            const withoutPlaceholder = tabId
              ? current.surfaces.filter((entry) => entry.id !== "browser:new")
              : current.surfaces;
            return upsertSurface({ ...current, surfaces: withoutPlaceholder }, surface);
          }),
        ),
      openPullRequest: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = pullRequestSurface(target);
            const next = upsertSurface(current, surface);
            const { url, revealUrl } = target;
            if (!url && !revealUrl) return next;
            return {
              ...next,
              surfaces: next.surfaces.map((entry) => {
                if (entry.id !== surface.id || entry.kind !== "pull-request") return entry;
                // A later link replaces one not yet shown.
                const { revealUrl: _previous, ...rest } = entry;
                return { ...rest, ...surface, ...(revealUrl ? { revealUrl } : {}) };
              }),
            };
          }),
        ),
      openIssue: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = issueSurface(target);
            const next = upsertSurface(current, surface);
            return target.url
              ? {
                  ...next,
                  surfaces: next.surfaces.map((entry) =>
                    entry.id === surface.id ? surface : entry,
                  ),
                }
              : next;
          }),
        ),
      openWorkflowRun: (ref, target) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            const surface = {
              id: `workflow-run:${target.environmentId}:${target.runId}`,
              kind: "workflow-run",
              ...target,
            } as const;
            const [shown] = current.surfaces;
            if (
              current.surfaces.length === 1 &&
              shown?.kind === "workflow-run" &&
              shown.id === surface.id &&
              shown.title === surface.title
            ) {
              return current;
            }
            return {
              ...current,
              isOpen: current.isOpen || current.surfaces.length === 0,
              activeSurfaceId: surface.id,
              surfaces: [surface],
            };
          }),
        ),
      setPullRequestDetailTab: (ref, surfaceId, detailTab) =>
        set((state) => {
          const threadKey = panelKeyOf(state, scopedThreadKey(ref));
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "pull-request" || (existing.detailTab ?? "summary") === detailTab)
            return state;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId && surface.kind === "pull-request"
                ? { ...surface, detailTab }
                : surface,
            ),
          }));
        }),
      settlePullRequestReveal: (ref, surfaceId, revealUrl) =>
        set((state) => {
          const threadKey = panelKeyOf(state, scopedThreadKey(ref));
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "pull-request" || existing.revealUrl !== revealUrl) return state;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId ? withoutReveal(surface) : surface,
            ),
          }));
        }),
      openFile: (ref, requestedPath, line, tabMode = "kept") => {
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            if (requestedPath === ".") {
              return upsertSurface(current, singletonSurface("files"));
            }
            const relativePath = normalizeWorkspaceFilePath(requestedPath);
            const withoutStandaloneExplorer = current.surfaces.filter(
              (surface) => surface.kind !== "files",
            );
            const surfaceId = `file:${relativePath}` as const;
            const existing = withoutStandaloneExplorer.find(
              (surface): surface is FileSurface =>
                surface.id === surfaceId && surface.kind === "file",
            );
            const preview = tabMode === "preview" && (!existing || isPreviewFileSurface(existing));
            const surface = fileSurface(
              relativePath,
              normalizeRevealLine(line),
              ++lastFileRevealRequestId,
              preview ? "preview" : "kept",
            );
            const previewIndex = preview
              ? withoutStandaloneExplorer.findIndex(isPreviewFileSurface)
              : -1;
            return {
              ...current,
              isOpen: true,
              activeSurfaceId: surface.id,
              surfaces: existing
                ? withoutStandaloneExplorer.map((entry) =>
                    entry.id === surface.id ? surface : entry,
                  )
                : previewIndex < 0
                  ? [...withoutStandaloneExplorer, surface]
                  : withoutStandaloneExplorer.map((entry, index) =>
                      index === previewIndex ? surface : entry,
                    ),
            };
          }),
        );
      },
      followEntryChange: (ref, change) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(rightPanelHostRef(ref)), (current) => {
            const closing = new Set<string>();
            const movedIds = new Map<string, string>();
            const movedSurfaces = new Set<RightPanelSurface>();
            const surfaces = current.surfaces.map((surface) => {
              if (!isCheckoutFile(surface)) return surface;
              const entryPath = projectEntryPath(surface.relativePath);
              const path = pathAfterEntryChange(entryPath, change);
              if (path === entryPath) return surface;
              if (path === null) {
                closing.add(surface.id);
                return surface;
              }
              const relativePath = projectPanelPath(path);
              const { folderTrail: _trail, ...rest } = surface;
              const moved: FileSurface = { ...rest, id: `file:${relativePath}`, relativePath };
              movedIds.set(surface.id, moved.id);
              movedSurfaces.add(moved);
              return moved;
            });
            if (closing.size === 0 && movedIds.size === 0) return current;
            // A tab already open at the new path gives way to the moved one.
            const takenIds = new Set(movedIds.values());
            const kept = surfaces.filter(
              (surface) => movedSurfaces.has(surface) || !takenIds.has(surface.id),
            );
            const activeSurfaceId =
              (current.activeSurfaceId && movedIds.get(current.activeSurfaceId)) ||
              current.activeSurfaceId;
            const next = withoutSurfaces({ ...current, surfaces: kept, activeSurfaceId }, closing);
            // A delete made in the explorer leaves the explorer open when it closes the last tab.
            return current.isOpen && !next.isOpen
              ? upsertSurface(next, singletonSurface("files"))
              : next;
          }),
        ),
      keepFile: (ref, requestedPath) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const surfaceId = `file:${normalizeWorkspaceFilePath(requestedPath)}` as const;
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface): surface is FileSurface & { tabMode: "preview" } =>
              surface.id === surfaceId && isPreviewFileSurface(surface),
          );
          if (!existing) return state;
          const { tabMode: _tabMode, ...kept } = existing;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === existing.id ? kept : surface,
            ),
          }));
        }),
      settleFileReveal: (ref, requestedPath, revealRequestId) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const surfaceId = `file:${normalizeWorkspaceFilePath(requestedPath)}` as const;
          const existing = shownThreadState(state, threadKey).surfaces.find(
            (surface): surface is FileSurface =>
              surface.id === surfaceId && surface.kind === "file",
          );
          if (
            !existing ||
            existing.revealLine === null ||
            existing.revealRequestId !== revealRequestId
          ) {
            return state;
          }
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === existing.id ? { ...existing, revealLine: null } : surface,
            ),
          }));
        }),
      navigateFolder: (ref, surfaceId, relativePath, folderTrail, keepSource = false) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const index = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (index < 0) return current;
            const trail = folderTrail === relativePath ? {} : { folderTrail };
            const target: RightPanelSurface =
              relativePath === ""
                ? { ...singletonSurface("files"), ...trail }
                : { ...fileSurface(relativePath, null, 1), ...trail };
            const source = current.surfaces[index]!;
            const existing = current.surfaces.some(
              (surface, i) => i !== index && surface.id === target.id,
            );
            const surfaces = current.surfaces.flatMap((surface, i) => {
              if (i === index) {
                const kept = keepSource ? [source] : [];
                return existing ? kept : [...kept, target];
              }
              return !existing && target.kind === "file" && surface.kind === "files"
                ? []
                : [surface];
            });
            return { ...current, isOpen: true, activeSurfaceId: target.id, surfaces };
          }),
        ),
      openAttachment: (ref, attachment) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const withoutStandaloneExplorer = current.surfaces.filter(
              (surface) => surface.kind !== "files",
            );
            return upsertSurface(
              { ...current, surfaces: withoutStandaloneExplorer },
              attachmentSurface(attachment),
            );
          }),
        ),
      openTerminal: (ref, terminalId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            upsertSurface(current, terminalSurface(terminalId)),
          ),
        ),
      splitTerminal: (ref, surfaceId, terminalId, direction = "horizontal") =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            isOpen: true,
            activeSurfaceId: surfaceId,
            surfaces: current.surfaces.map((surface) => {
              if (surface.id !== surfaceId || surface.kind !== "terminal") return surface;
              const { splitDirection: _splitDirection, ...baseSurface } = surface;
              return {
                ...baseSurface,
                terminalIds: surface.terminalIds.includes(terminalId)
                  ? surface.terminalIds
                  : [...surface.terminalIds, terminalId],
                activeTerminalId: terminalId,
                ...(direction === "vertical" ? { splitDirection: "vertical" as const } : {}),
              };
            }),
          })),
        ),
      activateTerminal: (ref, surfaceId, terminalId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            activeSurfaceId: surfaceId,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId &&
              surface.kind === "terminal" &&
              surface.terminalIds.includes(terminalId)
                ? { ...surface, activeTerminalId: terminalId }
                : surface,
            ),
          })),
        ),
      closeTerminal: (ref, surfaceId, terminalId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) =>
            withoutTerminal(current, surfaceId, terminalId),
          ),
        ),
      activateSurface: (ref, surfaceId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => activated(current, surfaceId)),
        ),
      revealSurface: (ref, surfaceId) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => activated(current, surfaceId)),
        ),
      closeSurface: (ref, surfaceId) => get().closeSurfaces(ref, [surfaceId]),
      closeSurfaces: (ref, surfaceIds) => {
        const closing = new Set(surfaceIds);
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) => withoutSurfaces(current, closing)),
        );
      },
      closeOtherSurfaces: (ref, surfaceId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) => {
            const surface = current.surfaces.find((entry) => entry.id === surfaceId);
            if (!surface || current.surfaces.length === 1) return current;
            return {
              ...current,
              isOpen: true,
              surfaces: [surface],
              activeSurfaceId: surface.id,
            };
          }),
        ),
      closeSurfacesToRight: (ref, surfaceId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) => {
            const index = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (index < 0 || index === current.surfaces.length - 1) return current;
            const surfaces = current.surfaces.slice(0, index + 1);
            const activeStillExists = surfaces.some(
              (surface) => surface.id === current.activeSurfaceId,
            );
            return {
              ...current,
              surfaces,
              activeSurfaceId: activeStillExists ? current.activeSurfaceId : surfaceId,
            };
          }),
        ),
      closeAllSurfaces: (ref) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) =>
            current.surfaces.length === 0
              ? current
              : { ...current, isOpen: false, surfaces: [], activeSurfaceId: null },
          ),
        ),
      moveSurface: (ref, surfaceId, toIndex) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            const fromIndex = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (fromIndex < 0 || fromIndex === toIndex) return current;
            const surfaces = [...current.surfaces];
            surfaces.splice(toIndex, 0, ...surfaces.splice(fromIndex, 1));
            return { ...current, surfaces };
          }),
        ),
      moveSurfaces: (ref, surfaceIds, targetId) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            const movingIds = new Set(surfaceIds);
            if (movingIds.has(targetId)) return current;
            const firstIndex = current.surfaces.findIndex((surface) => movingIds.has(surface.id));
            const targetIndex = current.surfaces.findIndex((surface) => surface.id === targetId);
            if (firstIndex < 0 || targetIndex < 0) return current;
            const moving = current.surfaces
              .filter((surface) => movingIds.has(surface.id))
              .map((surface) => {
                if (!isPreviewFileSurface(surface)) return surface;
                const { tabMode: _tabMode, ...kept } = surface;
                return kept;
              });
            const surfaces = current.surfaces.filter((surface) => !movingIds.has(surface.id));
            const insertIndex =
              surfaces.findIndex((surface) => surface.id === targetId) +
              Number(firstIndex < targetIndex);
            surfaces.splice(insertIndex, 0, ...moving);
            return { ...current, surfaces };
          }),
        ),
      reconcileBrowserSurfaces: (ref, tabIds, hiddenTabIds, openerTabIds) => {
        const state = get();
        const ownerKey = scopedThreadKey(ref);
        if (isWorkspaceLayoutKey(ownerKey)) return;
        const panelKey = panelKeyOf(state, ownerKey);
        const validIds = new Set(tabIds.map((tabId) => `browser:${tabId}`));
        let next: RightPanelStoreData = state;
        for (const key of panelsHoldingOwner(state, panelKey, ownerKey)) {
          next = updateThread(next, key, (current) => {
            const kept = current.surfaces.filter((surface) => {
              if (surface.kind !== "preview") return true;
              // A workspace's new-browser tab is no one thread's.
              if (surface.resourceId === null) return key !== ownerKey;
              return (surface.owner ?? key) !== ownerKey || validIds.has(surface.id);
            });
            const knownIds = new Set(kept.map((surface) => surface.id));
            const added =
              key === panelKey
                ? tabIds
                    .filter(
                      (tabId) => !knownIds.has(`browser:${tabId}`) && !hiddenTabIds?.has(tabId),
                    )
                    .map((tabId) => browserSurface(tabId, ownerIn(key, ownerKey)))
                : [];
            if (
              kept.length === current.surfaces.length &&
              added.length === 0 &&
              (current.surfaces.length === 0
                ? current.activeSurfaceId === null
                : current.surfaces.some((surface) => surface.id === current.activeSurfaceId))
            ) {
              return current;
            }
            const surfaces = [...kept, ...added];
            const activeStillExists = surfaces.some(
              (surface) => surface.id === current.activeSurfaceId,
            );
            const closedActive = current.surfaces.find(
              (surface) => surface.id === current.activeSurfaceId,
            );
            const openerTabId =
              closedActive?.kind === "preview" && closedActive.resourceId
                ? openerTabIds?.get(closedActive.resourceId)
                : undefined;
            const fallbackBrowser =
              surfaces.find(
                (surface) => surface.kind === "preview" && surface.resourceId === openerTabId,
              ) ?? surfaces.find((surface) => surface.kind === "preview");
            // A closed session tab was the last surface: hide the panel rather than leave it on
            // the empty picker, as a user close would. A dropped `browser:new` placeholder does not count.
            const closedLastSessionTab =
              surfaces.length === 0 &&
              current.surfaces.some((surface) => surface.kind === "preview" && surface.resourceId);
            return {
              ...current,
              isOpen: closedLastSessionTab ? false : current.isOpen,
              surfaces,
              activeSurfaceId: activeStillExists
                ? current.activeSurfaceId
                : (fallbackBrowser?.id ?? surfaces[0]?.id ?? null),
            };
          });
        }
        if (next.byThreadKey !== state.byThreadKey) set(next);
      },
      reconcileFileSurfaces: (ref, checkout) => {
        const state = get();
        const threadKey = scopedThreadKey(ref);
        if (isWorkspaceLayoutKey(panelKeyOf(state, threadKey))) return;
        const { [threadKey]: previousCheckout, ...otherCheckouts } = state.checkoutByThreadKey;
        if (checkout === null) {
          // Detached first, so losing the workspace does not close the checkout's tabs elsewhere.
          const next = automaticUpdate(
            { ...state, checkoutByThreadKey: otherCheckouts },
            threadKey,
            (current) =>
              withoutSurfaces(
                current,
                new Set(
                  current.surfaces
                    .filter((surface) => surface.kind === "files" || isCheckoutFile(surface))
                    .map((surface) => surface.id),
                ),
              ),
          );
          if (previousCheckout !== undefined || next.byThreadKey !== state.byThreadKey) set(next);
          return;
        }
        const own = (state.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE).surfaces.filter(
          isCheckoutFile,
        );
        const shared = state.fileTabsByCheckout[checkout];
        let files = shared ?? own;
        if (previousCheckout === undefined && shared !== undefined) {
          // An agent can open a file in a thread nobody has viewed yet.
          const merged = mergeFileTabs(shared, own);
          if (!sameSurfaces(merged, shared)) files = merged;
        }
        const next = automaticUpdate(
          {
            ...state,
            checkoutByThreadKey:
              previousCheckout === checkout
                ? state.checkoutByThreadKey
                : { ...otherCheckouts, [threadKey]: checkout },
            fileTabsByCheckout:
              files === shared
                ? state.fileTabsByCheckout
                : { ...state.fileTabsByCheckout, [checkout]: files },
          },
          threadKey,
          (current) => current,
        );
        if (
          previousCheckout !== checkout ||
          files !== shared ||
          next.byThreadKey !== state.byThreadKey
        ) {
          set(next);
        }
      },
      reconcileTerminalSurfaces: (ref, serverIds, snapshotId) => {
        const state = get();
        const threadKey = scopedThreadKey(ref);
        const current = shownThreadState(state, threadKey);
        const previous = state.terminalObservationsByThreadKey[threadKey];
        const listed = new Set(serverIds);
        let next = current;
        // A different manager can start empty before old sessions reattach.
        for (const terminalId of previous?.snapshotId === snapshotId ? previous.ids : []) {
          if (listed.has(terminalId)) continue;
          for (const surface of next.surfaces) {
            if (surface.kind === "terminal" && surface.terminalIds.includes(terminalId)) {
              next = withoutTerminal(next, surface.id, terminalId);
            }
          }
        }
        const observedIds = next.surfaces
          .flatMap((surface) => (surface.kind === "terminal" ? surface.terminalIds : []))
          .filter((terminalId) => listed.has(terminalId))
          .toSorted();
        const observationUnchanged =
          observedIds.length === 0
            ? previous === undefined
            : previous?.snapshotId === snapshotId &&
              previous.ids.length === observedIds.length &&
              previous.ids.every((terminalId, index) => terminalId === observedIds[index]);
        if (next === current && observationUnchanged) return;
        const { [threadKey]: _previous, ...otherObservations } =
          state.terminalObservationsByThreadKey;
        set({
          ...(next === current ? {} : updateThread(state, threadKey, () => next)),
          terminalObservationsByThreadKey:
            observedIds.length === 0
              ? otherObservations
              : { ...otherObservations, [threadKey]: { ids: observedIds, snapshotId } },
        });
      },
      show: (ref) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            current.isOpen ? current : { ...current, isOpen: true },
          ),
        ),
      close: (ref) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            current.isOpen ? { ...current, isOpen: false } : current,
          ),
        ),
      setMaximized: (ref, maximized) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            if ((current.maximized ?? false) === maximized) return current;
            const { maximized: _maximized, ...rest } = current;
            return maximized ? { ...rest, maximized: true } : rest;
          }),
        ),
      toggleChat: (ref) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const { maximized, chatHidden, ...rest } = current;
            return maximized || chatHidden ? rest : { ...rest, chatHidden: true };
          }),
        ),
      swapPanels: (ref, inPopout) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            // Maximized, the panel hides the chat it would swap with.
            const { panelPrimary, maximized: _maximized, ...rest } = current;
            // A pop-out does not show conversation tabs, so there a panel of them looks closed.
            const showsNothing = current.surfaces.every(
              (surface) => inPopout === true && isConversationSurface(surface),
            );
            if (current.isOpen && (!showsNothing || current.activeSurfaceId === null)) {
              return panelPrimary ? rest : { ...rest, panelPrimary: true };
            }
            const opened = showsNothing
              ? upsertSurface(rest, singletonSurface("files"))
              : { ...rest, isOpen: true };
            return { ...opened, panelPrimary: true };
          }),
        ),
      syncWorkspaces: (environmentId, workspaces) =>
        set((state) => {
          const checkouts = new Set(
            workspaces.map(({ cwd }) => rightPanelCheckoutKey(environmentId, cwd)),
          );
          const kept = Object.fromEntries(
            Object.entries(state.workspacesByCheckout).filter(
              ([checkout, workspace]) =>
                workspace.environmentId !== environmentId || checkouts.has(checkout),
            ),
          );
          return workspaces.reduce(putWorkspace, { ...state, workspacesByCheckout: kept });
        }),
      startWorkspace: (workspace) => {
        set((state) => putWorkspace(state, workspace));
        return rightPanelCheckoutKey(workspace.environmentId, workspace.cwd);
      },
      addWorkspaceChat: (checkout, ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const workspace = state.workspacesByCheckout[checkout];
          if (!workspace || workspace.chatKeys.includes(threadKey)) return state;
          return putWorkspace(state, {
            ...workspace,
            chatKeys: [...workspace.chatKeys, threadKey],
          });
        }),
      releaseWorkspaceChat: (ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const owner = selectWorkspaceOfThread(state.workspacesByCheckout, threadKey);
          if (!owner) return state;
          return putWorkspace(state, {
            ...owner.workspace,
            chatKeys: owner.workspace.chatKeys.filter((key) => key !== threadKey),
          });
        }),
      setOmitsOpenFile: (ref, omits) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            const { omitsOpenFile: _omits, ...rest } = current;
            return omits ? { ...rest, omitsOpenFile: true } : rest;
          }),
        ),
      moveArrangement: (from, to) => {
        const state = get();
        const fromKey = scopedThreadKey(from);
        const toKey = scopedThreadKey(to);
        // A workspace's arrangement is the workspace's, not a chat's to take along.
        if (panelKeyOf(state, fromKey) !== fromKey || panelKeyOf(state, toKey) !== toKey) return;
        const { panelPrimary, omitsOpenFile, isOpen } =
          state.byThreadKey[fromKey] ?? EMPTY_THREAD_STATE;
        if (fromKey === toKey || !(panelPrimary || omitsOpenFile)) return;
        set((state) => {
          const cleared = automaticUpdate(state, scopedThreadKey(from), (current) => {
            const { panelPrimary: _primary, omitsOpenFile: _omits, ...rest } = current;
            return rest;
          });
          return automaticUpdate({ ...state, ...cleared }, scopedThreadKey(to), (current) => {
            const opens = panelPrimary === true && isOpen;
            const opened =
              opens && current.surfaces.length === 0
                ? upsertSurface(current, singletonSurface("files"))
                : { ...current, isOpen: current.isOpen || opens };
            return {
              ...opened,
              ...(panelPrimary ? { panelPrimary } : {}),
              ...(omitsOpenFile ? { omitsOpenFile } : {}),
            };
          });
        });
      },
      toggleVisibility: (ref, inPopout) => {
        set((state) => {
          const inWorkspace = isWorkspaceLayoutKey(
            panelKeyOf(state, actingKeyOf(scopedThreadKey(ref))),
          );
          return userAction(state, scopedThreadKey(ref), (current) => {
            // A workspace's maximized main covers its side panel, so showing it restores the layout.
            if (inWorkspace && current.maximized) {
              const { maximized: _maximized, ...rest } = current;
              return { ...rest, isOpen: true };
            }
            // With only hidden tabs, explicitly opening the panel shows the launcher.
            if (
              inPopout &&
              current.activeSurfaceId !== null &&
              current.surfaces.every(isConversationSurface)
            ) {
              const { maximized: _maximized, ...rest } = current;
              return { ...rest, isOpen: true, activeSurfaceId: null };
            }
            return { ...current, isOpen: !current.isOpen };
          });
        });
      },
      setThreadPanelOpen: (ref, presentation, open) =>
        set((state) => ({
          threadPanelVisibilityByThreadKey: updateThreadPanelVisibilityMap(
            state.threadPanelVisibilityByThreadKey,
            scopedThreadKey(ref),
            (visibility) => {
              const key = presentation === "inline" ? "inlineOpen" : "popoverOpen";
              return visibility[key] === open ? visibility : { ...visibility, [key]: open };
            },
          ),
        })),
      removeThread: (ref) => {
        const threadKey = scopedThreadKey(ref);
        rightPanelStorage.forget(threadKey);
        workspaceLayoutRefs.delete(threadKey);
        closingThreadByPanelKey.delete(threadKey);
        set((state) => {
          // The thread's browser tabs, devices and canvases went with it, also from other panels.
          const owned = (surface: RightPanelSurface) =>
            "owner" in surface && surface.owner === threadKey;
          const holders = panelsHoldingOwner(state, threadKey, threadKey).slice(1);
          for (const key of holders) {
            state = {
              ...state,
              ...updateThread(state, key, (current) =>
                withoutSurfaces(
                  current,
                  new Set(current.surfaces.filter(owned).map((surface) => surface.id)),
                ),
              ),
            };
          }
          if (
            holders.length === 0 &&
            !(threadKey in state.byThreadKey) &&
            !(threadKey in state.checkoutByThreadKey) &&
            !(threadKey in state.threadPanelVisibilityByThreadKey) &&
            !(threadKey in state.userActionRevisionByThreadKey) &&
            !(threadKey in state.closeRevisionByThreadKey) &&
            !(threadKey in state.terminalObservationsByThreadKey)
          ) {
            return state;
          }
          const { [threadKey]: _removed, ...byThreadKey } = state.byThreadKey;
          const { [threadKey]: _checkout, ...checkoutByThreadKey } = state.checkoutByThreadKey;
          const { [threadKey]: _visibility, ...threadPanelVisibilityByThreadKey } =
            state.threadPanelVisibilityByThreadKey;
          const { [threadKey]: _revision, ...userActionRevisionByThreadKey } =
            state.userActionRevisionByThreadKey;
          const { [threadKey]: _closeRevision, ...closeRevisionByThreadKey } =
            state.closeRevisionByThreadKey;
          const { [threadKey]: _observation, ...terminalObservationsByThreadKey } =
            state.terminalObservationsByThreadKey;
          return {
            byThreadKey,
            fileTabsByCheckout: state.fileTabsByCheckout,
            checkoutByThreadKey,
            threadPanelVisibilityByThreadKey,
            userActionRevisionByThreadKey,
            closeRevisionByThreadKey,
            terminalObservationsByThreadKey,
          };
        });
      },
    }),
    {
      name: RIGHT_PANEL_STORAGE_KEY,
      version: RIGHT_PANEL_STORAGE_VERSION,
      storage: rightPanelStorage,
      partialize: (state) => ({
        byThreadKey: Object.fromEntries(
          Object.entries(state.byThreadKey).flatMap(([threadKey, threadState]) =>
            isPullRequestsPanelKey(threadKey)
              ? []
              : [[threadKey, persistableThreadState(threadState)]],
          ),
        ),
        fileTabsByCheckout: state.fileTabsByCheckout,
        checkoutByThreadKey: state.checkoutByThreadKey,
        workspacesByCheckout: state.workspacesByCheckout,
        threadPanelVisibilityByThreadKey: Object.fromEntries(
          Object.entries(state.threadPanelVisibilityByThreadKey).flatMap(
            ([threadKey, { inlineOpen }]) =>
              inlineOpen === undefined ? [] : [[threadKey, { inlineOpen, popoverOpen: false }]],
          ),
        ),
        terminalObservationsByThreadKey: Object.fromEntries(
          Object.entries(state.terminalObservationsByThreadKey).filter(
            ([, observation]) => typeof observation.snapshotId === "string",
          ),
        ),
      }),
      migrate: migratePersistedRightPanelState,
      onRehydrateStorage: () => (state) => {
        const saved = [
          ...Object.values(state?.byThreadKey ?? {}).flatMap((thread) => thread.surfaces),
          ...Object.values(state?.fileTabsByCheckout ?? {}).flat(),
        ];
        for (const surface of saved) {
          if (surface.kind === "file") {
            lastFileRevealRequestId = Math.max(lastFileRevealRequestId, surface.revealRequestId);
          }
        }
      },
    },
  ),
);

useRightPanelStore.subscribe((next, previous) => {
  if (next.closeRevisionByThreadKey === previous.closeRevisionByThreadKey) return;
  for (const [threadKey, revision] of Object.entries(next.closeRevisionByThreadKey)) {
    if (revision === previous.closeRevisionByThreadKey[threadKey]) continue;
    // A workspace's panel names no thread, so its tabs reopen through the chat that closed them.
    const threadRef = parseScopedThreadKey(closingThreadByPanelKey.get(threadKey) ?? threadKey);
    if (!threadRef) continue;
    const before = shownThreadState(previous, threadKey);
    const after = next.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
    const removed = before.surfaces.filter(
      (surface) => !after.surfaces.some((entry) => entry.id === surface.id),
    );
    const closedInOrder = [
      ...removed.filter((surface) => surface.id !== before.activeSurfaceId),
      ...removed.filter((surface) => surface.id === before.activeSurfaceId),
    ];
    for (const surface of closedInOrder.map(withoutReveal)) {
      if (
        surface.kind === "terminal" ||
        (surface.kind === "preview" && surface.resourceId !== null)
      )
        continue;
      useClosedViewStore.getState().remember({ kind: "panel-tab", threadRef, surface });
    }
  }
});

// Navigates once the open is stored, so the page it leads to reads the new panel.
useRightPanelStore.subscribe(() => {
  const show = openedPanelPage;
  openedPanelPage = undefined;
  show?.();
});

function isConversationSurface(surface: RightPanelSurface) {
  return surface.kind === "thread" || surface.kind === "linked-thread";
}

/**
 * A panel as a thread pop-out shows it: without the tabs that hold another conversation. A
 * pop-out has one conversation, and the stored tabs wait for the thread to return.
 */
export function withoutConversationSurfaces(state: ThreadRightPanelState): ThreadRightPanelState {
  const surfaces = state.surfaces.filter((surface) => !isConversationSurface(surface));
  if (surfaces.length === state.surfaces.length) return state;
  if (
    state.activeSurfaceId === null ||
    surfaces.some((surface) => surface.id === state.activeSurfaceId)
  ) {
    return { ...state, surfaces };
  }
  const fallback = surfaces[0];
  return fallback ? { ...state, surfaces, activeSurfaceId: fallback.id } : EMPTY_THREAD_STATE;
}

/**
 * The panel `ref` shows. A workspace chat shows its workspace's layout, read from the store's
 * current workspaces: store selectors rerun on every change, so they see a chat join or leave.
 */
export function selectThreadRightPanelState(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): ThreadRightPanelState {
  if (!ref) return EMPTY_THREAD_STATE;
  const key = panelKeyOf(useRightPanelStore.getState(), scopedThreadKey(ref));
  return (
    byThreadKey[key] ?? (isWorkspaceLayoutKey(key) ? EMPTY_WORKSPACE_STATE : EMPTY_THREAD_STATE)
  );
}

/** The tab beside `ref`'s chat while its panel is open: in a workspace, the side panel's. */
export function selectShownRightPanelSurface(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelSurface | null {
  if (!ref) return null;
  const key = panelKeyOf(useRightPanelStore.getState(), scopedThreadKey(ref));
  return shownPanelSurface(key, byThreadKey[key] ?? EMPTY_THREAD_STATE);
}

export function isRightPanelOpen(ref: ScopedThreadRef | null): boolean {
  return selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).isOpen;
}

function selectThreadPanelVisibility(
  byThreadKey: Record<string, ThreadPanelVisibility>,
  ref: ScopedThreadRef | null | undefined,
): ThreadPanelVisibility {
  if (!ref) return DEFAULT_THREAD_PANEL_VISIBILITY;
  return byThreadKey[scopedThreadKey(ref)] ?? DEFAULT_THREAD_PANEL_VISIBILITY;
}

export function selectThreadPanelOpen(
  byThreadKey: Record<string, ThreadPanelVisibility>,
  ref: ScopedThreadRef | null | undefined,
  presentation: ThreadPanelPresentation,
  inlineOpenByDefault: boolean,
): boolean {
  const visibility = selectThreadPanelVisibility(byThreadKey, ref);
  return presentation === "inline"
    ? (visibility.inlineOpen ?? inlineOpenByDefault)
    : visibility.popoverOpen;
}

export function selectActiveRightPanel(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelKind | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  if (!state.isOpen) return null;
  return state.surfaces.find((surface) => surface.id === state.activeSurfaceId)?.kind ?? null;
}

export function selectActiveRightPanelSurface(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelSurface | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  if (!state.isOpen) return null;
  return selectSelectedRightPanelSurface(byThreadKey, ref);
}

export function selectSelectedRightPanelSurface(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelSurface | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  return state.surfaces.find((surface) => surface.id === state.activeSurfaceId) ?? null;
}
