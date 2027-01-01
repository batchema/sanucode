import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  CanvasId,
  ChatWorkspaceId,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useClosedViewStore } from "./closedViewStore";
import { createMemoryStorage } from "./lib/storage";
import { reopenClosedView } from "./reopenClosedView";
import {
  hostRightPanel,
  isPreviewFileSurface,
  migratePersistedRightPanelState,
  openPanelInPlace,
  pullRequestSurface,
  pullRequestSurfaceId,
  rightPanelCheckoutKey,
  withPullRequestUrlHost,
  selectActiveRightPanel,
  selectActiveRightPanelSurface,
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  showPanelOnPage,
  startPanelOpen,
  useRightPanelStore,
  narrowSurfaceId,
  surfaceOwnerRef,
  workspaceLayoutRef,
} from "./rightPanelStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const refB = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));
const ENV = EnvironmentId.make("env-1");
const WORKSPACE_ID = ChatWorkspaceId.make("workspace-1");

const workspace = (chatKeys: string[]) => ({
  id: WORKSPACE_ID,
  environmentId: ENV,
  projectId: ProjectId.make("project-1"),
  cwd: "/repo",
  name: "Memo",
  createdAt: "2026-01-01T00:00:00.000Z",
  chatKeys,
});

const fileTab = (relativePath: string) => ({
  id: `file:${relativePath}` as const,
  kind: "file" as const,
  relativePath,
  revealLine: null,
  revealRequestId: 1,
});

beforeEach(() => {
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.setState({
    byThreadKey: {},
    fileTabsByCheckout: {},
    checkoutByThreadKey: {},
    workspacesByCheckout: {},
    threadPanelVisibilityByThreadKey: {},
    terminalObservationsByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
});

async function reloadRightPanelStore() {
  const { storage, name } = useRightPanelStore.persist.getOptions();
  const persisted = await storage!.getItem(name!);
  expect(persisted).not.toBeNull();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  await storage!.setItem(name!, persisted!);
  await useRightPanelStore.persist.rehydrate();
  expect(useRightPanelStore.persist.hasHydrated()).toBe(true);
}

describe("rightPanelStore", () => {
  it("shares a checkout's file tabs between threads and keeps the rest per thread", async () => {
    const store = useRightPanelStore.getState();
    const panel = (ref: typeof refA) =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
    const ids = (ref: typeof refA) => panel(ref).surfaces.map((surface) => surface.id);
    store.reconcileFileSurfaces(refA, "checkout");
    store.openFile(refA, "outline.md");
    store.open(refA, "diff");
    store.openFile(refA, "draft.md");
    store.swapPanels(refA);

    // An agent opened this file before the thread was ever viewed.
    store.openFile(refB, "agent.md");
    store.reconcileFileSurfaces(refB, "checkout");
    expect(ids(refB)).toEqual(["file:outline.md", "file:draft.md", "file:agent.md"]);
    expect(panel(refB)).toMatchObject({ activeSurfaceId: "file:agent.md" });
    expect(panel(refB).panelPrimary).toBeUndefined();

    store.closeSurface(refB, "file:draft.md");
    store.reconcileFileSurfaces(refA, "checkout");
    expect(ids(refA)).toEqual(["file:outline.md", "diff", "file:agent.md"]);
    expect(panel(refA)).toMatchObject({ isOpen: true, panelPrimary: true });
    expect(ids(refA)).toContain(panel(refA).activeSurfaceId);

    // A new worktree starts with the files the thread had; losing the workspace closes only its own.
    store.reconcileFileSurfaces(refB, "worktree");
    store.closeSurface(refB, "file:outline.md");
    store.reconcileFileSurfaces(refB, null);
    expect(ids(refB)).toEqual([]);
    await reloadRightPanelStore();
    store.reconcileFileSurfaces(refA, "checkout");
    expect(ids(refA)).toEqual(["file:outline.md", "diff", "file:agent.md"]);
    store.reconcileFileSurfaces(refB, "worktree");
    expect(ids(refB)).toEqual(["file:agent.md"]);
  });

  it("merges an unviewed thread's files at their latest reveal, with one preview tab", () => {
    const store = useRightPanelStore.getState();
    store.reconcileFileSurfaces(refA, "checkout");
    store.openFile(refA, "a.md");
    store.openFile(refA, "peek.md", undefined, "preview");
    store.openFile(refB, "a.md", 42);
    store.openFile(refB, "other.md", undefined, "preview");
    store.reconcileFileSurfaces(refB, "checkout");
    const { surfaces } = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refB,
    );
    expect(surfaces).toMatchObject([
      { id: "file:a.md", revealLine: 42 },
      { id: "file:peek.md" },
      { id: "file:other.md", tabMode: "preview" },
    ]);
    expect(surfaces.filter(isPreviewFileSurface)).toHaveLength(1);
  });

  it("opens files when a pop-out swaps a panel that holds only conversations", () => {
    const store = useRightPanelStore.getState();
    store.openThread(refA, ThreadId.make("side-chat"));
    store.swapPanels(refA, true);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({ isOpen: true, activeSurfaceId: "files", panelPrimary: true });
  });

  it("gives a workspace's chats one panel, with files in main and the rest beside", async () => {
    const store = useRightPanelStore.getState();
    const panel = (ref: typeof refA) =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
    const checkout = rightPanelCheckoutKey("env-1", "/repo");
    store.reconcileFileSurfaces(refA, checkout);
    store.openFile(refA, "thread-only.md");
    store.startWorkspace(workspace([scopedThreadKey(refA), scopedThreadKey(refB)]));
    const layout = workspaceLayoutRef({ environmentId: ENV, id: WORKSPACE_ID });
    expect(panel(refA)).toMatchObject({ activeSurfaceId: "files", isOpen: false });

    // The workspace keeps its own files, apart from the threads working in the same folder.
    store.reconcileFileSurfaces(refA, checkout);
    store.openFile(refA, "memo.md");
    store.openFile(refA, "notes.md");
    expect(panel(refA).isOpen).toBe(false);
    expect(panel(refA)).toBe(panel(layout));
    expect(panel(refB)).toBe(panel(layout));
    expect(useRightPanelStore.getState().fileTabsByCheckout[checkout]).toEqual([
      expect.objectContaining({ id: "file:thread-only.md" }),
    ]);
    expect(panel(layout).surfaces.map((surface) => surface.id)).toEqual([
      "file:memo.md",
      "file:notes.md",
    ]);

    // Any chat acts on the workspace's panel.
    store.activateSurface(refB, "file:memo.md");
    expect(panel(refA).activeSurfaceId).toBe("file:memo.md");

    // A side chat opens the side panel and leaves the document in main.
    store.openThread(refB, ThreadId.make("side-chat"));
    expect(panel(refA)).toMatchObject({
      isOpen: true,
      activeSurfaceId: "file:memo.md",
      sideSurfaceId: "thread:side-chat",
    });
    // A narrow window shows only the tab chosen last, including the file main already has.
    expect(narrowSurfaceId(panel(refA))).toBe("thread:side-chat");
    store.activateSurface(refB, "file:memo.md");
    expect(narrowSurfaceId(panel(refA))).toBe("file:memo.md");
    store.activateSurface(refB, "thread:side-chat");
    // A rename follows main's file while the side tab is the one chosen last.
    store.followEntryChange(refB, {
      _tag: "rename",
      relativePath: "memo.md",
      newRelativePath: "plan.md",
    });
    expect(panel(refA).activeSurfaceId).toBe("file:plan.md");
    store.followEntryChange(refB, {
      _tag: "rename",
      relativePath: "plan.md",
      newRelativePath: "memo.md",
    });
    expect(panel(refA).activeSurfaceId).toBe("file:memo.md");
    store.close(refB);
    expect(panel(refA)).toMatchObject({ isOpen: false, sideSurfaceId: "thread:side-chat" });
    store.closeSurface(refB, "thread:side-chat");
    expect(panel(refA)).toMatchObject({ isOpen: false, activeSurfaceId: "file:memo.md" });
    expect(panel(refA).sideSurfaceId).toBeUndefined();
    expect(narrowSurfaceId(panel(refA))).toBe("file:memo.md");

    // Showing the chat again while main is maximized restores the whole layout.
    store.toggleChat(refB);
    expect(panel(refA).chatHidden).toBe(true);
    store.setMaximized(refA, true);
    store.toggleChat(refB);
    expect(panel(refA).chatHidden).toBeUndefined();
    expect(panel(refA).maximized).toBeUndefined();

    // The layout stays with the workspace as chats leave, with none left, and across a reload.
    store.releaseWorkspaceChat(refA);
    store.releaseWorkspaceChat(refB);
    expect(panel(refB)).toBe(selectThreadRightPanelState({}, refB));
    expect(panel(layout).activeSurfaceId).toBe("file:memo.md");
    await reloadRightPanelStore();
    useRightPanelStore.getState().addWorkspaceChat(checkout, refB);
    expect(panel(refB).activeSurfaceId).toBe("file:memo.md");

    // Outside a workspace, a side chat is a tab again.
    useRightPanelStore.getState().syncWorkspaces(ENV, []);
    useRightPanelStore.getState().openThread(refB, ThreadId.make("other-chat"));
    expect(panel(refB)).toMatchObject({ activeSurfaceId: "thread:other-chat" });
  });

  it("keeps each workspace tab's owner and reconciles only that owner's tabs", () => {
    const store = useRightPanelStore.getState();
    const panel = () =>
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        workspaceLayoutRef({ environmentId: ENV, id: WORKSPACE_ID }),
      );
    const surface = (id: string) => panel().surfaces.find((entry) => entry.id === id);
    const canvas = (id: string, title: string) => ({
      id: CanvasId.make(id),
      threadId: refB.threadId,
      title,
      createdBy: "user" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    store.startWorkspace(workspace([scopedThreadKey(refA), scopedThreadKey(refB)]));

    store.openBrowser(refA, "tab-a");
    store.openBrowser(refB, "tab-b");
    store.openCanvas(refB, { id: CanvasId.make("canvas-b"), title: "B" }, true);
    store.openDevice(refA, { hostId: "host", deviceId: "phone", platform: "ios", name: "Phone" });
    expect(surface("browser:tab-a")).toMatchObject({ owner: scopedThreadKey(refA) });
    expect(surface("browser:tab-b")).toMatchObject({ owner: scopedThreadKey(refB) });
    expect(surface("canvas:canvas-b")).toMatchObject({ owner: scopedThreadKey(refB) });
    expect(surfaceOwnerRef(refA, surface("device:host:phone")!)).toEqual(refA);

    // A's lists never close B's tabs.
    store.reconcileBrowserSurfaces(refA, ["tab-a"]);
    store.reconcileCanvases(refA, [], false);
    expect(surface("browser:tab-b")).toBeDefined();
    expect(surface("canvas:canvas-b")).toBeDefined();
    store.reconcileCanvases(refB, [canvas("canvas-b", "Renamed")], false);
    expect(surface("canvas:canvas-b")).toMatchObject({ title: "Renamed", owner: "env-1:thread-B" });

    // A chat that leaves keeps its tabs in the layout, still reconciled against its own list.
    store.releaseWorkspaceChat(refB);
    store.reconcileBrowserSurfaces(refB, []);
    expect(surface("browser:tab-b")).toBeUndefined();
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB)).toEqual(
      selectThreadRightPanelState({}, null),
    );

    // A closed canvas reopens under its owner, through the chat that closed it.
    store.closeSurface(refA, "canvas:canvas-b");
    const [closed] = useClosedViewStore.getState().entries;
    expect(closed).toMatchObject({ threadRef: refA, surface: { owner: "env-1:thread-B" } });
    void reopenClosedView(closed!, { openPreview: vi.fn(), workspaceAvailable: true });
    expect(surface("canvas:canvas-b")).toMatchObject({ owner: "env-1:thread-B" });

    // Deleting a thread closes what it owned wherever it was open.
    store.removeThread(refB);
    expect(surface("canvas:canvas-b")).toBeUndefined();
    expect(surface("browser:tab-a")).toBeDefined();
  });

  it("opens a workspace chat's proactive offers in its layout, each chat offering its own turns", () => {
    const store = useRightPanelStore.getState();
    const layout = workspaceLayoutRef({ environmentId: ENV, id: WORKSPACE_ID });
    store.startWorkspace(workspace([scopedThreadKey(refA), scopedThreadKey(refB)]));
    const revision = store.getUserActionRevision(refA);
    expect(
      store.openProactive(refA, { kind: "diff", turnId: RunId.make("turn-a") }, revision),
    ).toBe(true);
    const panel = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, layout);
    expect(panel()).toMatchObject({ isOpen: true, sideSurfaceId: "diff" });
    store.closeSurface(refB, "diff");
    // B's user action counts for A too: they share the panel.
    expect(
      store.openProactive(refA, { kind: "diff", turnId: RunId.make("turn-a2") }, revision),
    ).toBe(false);
    const next = store.getUserActionRevision(refB);
    expect(store.openProactive(refB, { kind: "diff", turnId: RunId.make("turn-b") }, next)).toBe(
      true,
    );
    expect(
      useRightPanelStore.getState().byThreadKey[scopedThreadKey(refA)]?.proactiveDiffTurnId,
    ).toBe("turn-a2");
  });

  it("moves a workspace's panel from its first chat to its own layout", () => {
    const checkout = rightPanelCheckoutKey("env-1", "/repo");
    const migrated = migratePersistedRightPanelState(
      {
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "browser:tab-a",
            surfaces: [
              { id: "browser:tab-a", kind: "preview", resourceId: "tab-a" },
              { id: "diff", kind: "diff" },
            ],
          },
        },
        fileTabsByCheckout: { [checkout]: [fileTab("memo.md")] },
        checkoutByThreadKey: { "env-1:thread-A": checkout },
        workspacesByCheckout: {
          [checkout]: {
            ...workspace([scopedThreadKey(refA), scopedThreadKey(refB)]),
            panelKey: "env-1:thread-A",
          },
        },
      },
      21,
    );
    const layoutKey = scopedThreadKey(workspaceLayoutRef({ environmentId: ENV, id: WORKSPACE_ID }));
    expect(migrated.byThreadKey["env-1:thread-A"]).toBeUndefined();
    expect(migrated.checkoutByThreadKey["env-1:thread-A"]).toBeUndefined();
    expect(migrated.fileTabsByCheckout[checkout]).toHaveLength(1);
    expect(migrated.workspacesByCheckout[checkout]).not.toHaveProperty("panelKey");
    expect(migrated.byThreadKey[layoutKey]?.surfaces).toEqual([
      { id: "browser:tab-a", kind: "preview", resourceId: "tab-a", owner: "env-1:thread-A" },
      { id: "diff", kind: "diff" },
      expect.objectContaining({ id: "file:memo.md" }),
    ]);
  });

  it("keeps the checkout's files when a terminal ends in a thread that is not shown", () => {
    const store = useRightPanelStore.getState();
    store.reconcileFileSurfaces(refA, "checkout");
    store.openFile(refA, "a.md");
    store.openTerminal(refA, "term-1");
    store.reconcileTerminalSurfaces(refA, ["term-1"], "snapshot");
    store.reconcileFileSurfaces(refB, "checkout");
    store.openFile(refB, "b.md");
    store.reconcileTerminalSurfaces(refA, [], "snapshot");
    expect(
      useRightPanelStore.getState().fileTabsByCheckout["checkout"]?.map((file) => file.id),
    ).toEqual(["file:a.md", "file:b.md"]);
  });

  it("carries only the visible file over from per-thread tabs", () => {
    const file = (path: string) => ({
      id: `file:${path}`,
      kind: "file",
      relativePath: path,
      revealLine: null,
      revealRequestId: 0,
    });
    const saved = {
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "file:b.md",
          surfaces: [file("a.md"), { id: "diff", kind: "diff" }, file("b.md")],
        },
      },
    };
    expect(
      migratePersistedRightPanelState(saved, 17).byThreadKey["env-1:thread-A"]?.surfaces.map(
        (surface) => surface.id,
      ),
    ).toEqual(["diff", "file:b.md"]);
  });

  it("opens a hosted side chat's panel actions in its parent's panel until unhosted", () => {
    const store = useRightPanelStore.getState();
    const unhost = hostRightPanel(refB, refA);
    store.openFile(refB, "src/app.ts");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "file:src/app.ts",
    );
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB).surfaces,
    ).toEqual([]);
    unhost();
    store.openFile(refB, "src/app.ts");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refB)?.id).toBe(
      "file:src/app.ts",
    );
  });

  it("shows a thread's page for what the user opens in its unseen panel, and only for that", () => {
    const store = useRightPanelStore.getState();
    const activeId = () =>
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id;
    const startedOnThreadPage = startPanelOpen();
    let shown = 0;
    const stop = showPanelOnPage(refA, () => {
      // The page reads the panel as it navigates, so the open is stored by now.
      expect(activeId()).toBeDefined();
      shown += 1;
    });

    store.openThread(refA, ThreadId.make("subagent"));
    expect(shown).toBe(1);
    // Asking for the tab that is already active still has to show it.
    store.openThread(refA, ThreadId.make("subagent"));
    expect(shown).toBe(2);
    startPanelOpen()(() => store.openFile(refA, "src/late.ts"));
    expect(shown).toBe(3);

    store.openFile(refB, "src/other-thread.ts");
    store.closeSurface(refA, "file:src/late.ts");
    openPanelInPlace(() => store.openFile(refA, "src/reopened.ts"));
    startedOnThreadPage(() => store.openFile(refA, "src/slow.ts"));
    expect(activeId()).toBe("file:src/slow.ts");
    expect(shown).toBe(3);

    stop();
    store.openFile(refA, "src/after.ts");
    expect(shown).toBe(3);
  });

  it("keeps the panels another browser tab saved, closed or removed after this tab loaded", async () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal("window", { localStorage });
    const openTab = async () => {
      vi.resetModules();
      return (await import("./rightPanelStore")).useRightPanelStore;
    };
    const refC = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-C"));
    const saved = async () =>
      Object.fromEntries(
        Object.entries((await openTab()).getState().byThreadKey).map(([key, thread]) => [
          key.slice("env-1:".length),
          thread.surfaces.map((surface) => surface.id),
        ]),
      );
    try {
      (await openTab()).getState().openFile(refC, "src/shared.ts");
      const first = await openTab();
      const second = await openTab();

      first.getState().openFile(refA, "src/a.ts");
      first.getState().closeSurface(refC, "file:src/shared.ts");
      second.getState().open(refB, "files");
      expect(await saved()).toEqual({
        "thread-A": ["file:src/a.ts"],
        "thread-B": ["files"],
      });

      // Both tabs on one thread: the last change wins.
      second.getState().open(refC, "diff");
      expect((await saved())["thread-C"]).toEqual(["file:src/shared.ts", "diff"]);

      using _failedRead = vi.spyOn(localStorage, "getItem").mockImplementationOnce(() => {
        throw new Error("Storage temporarily unavailable");
      });
      second.getState().open(refB, "diff");
      expect((await saved())["thread-B"]).toEqual(["files"]);

      // Only the first tab ever held thread A's panel.
      second.getState().removeThread(refA);
      first.getState().open(refC, "files");
      const after = await saved();
      expect(after).not.toHaveProperty("thread-A");
      expect(after["thread-B"]).toEqual(["files", "diff"]);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("records single and bulk tab closes, newest first", () => {
    const store = useRightPanelStore.getState();
    const pr = pullRequestSurface({
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 42,
    });
    store.openFile(refA, "src/app.ts");
    store.open(refA, "device");
    store.openPullRequest(refA, pr);
    store.open(refA, "diff");
    store.closeSurface(refA, pr.id);
    store.closeSurfacesToRight(refA, "device");
    store.closeOtherSurfaces(refA, "file:src/app.ts");
    expect(
      useClosedViewStore
        .getState()
        .entries.map((entry) => (entry.kind === "panel-tab" ? entry.surface.id : null)),
    ).toEqual(["device", "diff", pr.id]);
  });

  it("gives each host/device its own tab and preserves renamed tabs", () => {
    const store = useRightPanelStore.getState();
    const android = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    const ios = { hostId: "macmini", deviceId: "ios-1", name: "iPhone", platform: "ios" } as const;
    store.open(refA, "device");
    store.openDevice(refA, android);
    store.open(refA, "device");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toHaveLength(2);
    store.openDevice(refA, ios);
    let state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      "device:nucbox:emulator-5580",
      "device:macmini:ios-1",
    ]);
    store.renameDevice(refA, "device:nucbox:emulator-5580", "Android test", "Device");
    store.openDevice(refA, android);
    state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces).toHaveLength(2);
    expect(state.surfaces[0]).toMatchObject({ title: "Android test", target: android });
    expect(state.activeSurfaceId).toBe("device:nucbox:emulator-5580");
    store.closeSurface(refA, state.activeSurfaceId!);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([expect.objectContaining({ target: ios })]);
  });

  it.each(["one"])("keeps device tabs dismissed across reload after closing %s", (mode) => {
    const store = useRightPanelStore.getState();
    const target = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    store.open(refA, "files");
    store.openDevice(refA, target);
    if (mode === "one") store.closeSurface(refA, "device:nucbox:emulator-5580");
    if (mode === "all") store.closeAllSurfaces(refA);
    if (mode === "others") store.closeOtherSurfaces(refA, "files");
    if (mode === "right") store.closeSurfacesToRight(refA, "files");
    const persisted = JSON.parse(
      JSON.stringify({ byThreadKey: useRightPanelStore.getState().byThreadKey }),
    );
    useRightPanelStore.setState(migratePersistedRightPanelState(persisted));
    store.openDevice(refA, target, true);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.some(
        (surface) => surface.kind === "device",
      ),
    ).toBe(false);
    store.openDevice(refA, target);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.some(
        (surface) => surface.kind === "device",
      ),
    ).toBe(true);
  });

  it("closes a stopped device's tabs in that environment without dismissing them", () => {
    const store = useRightPanelStore.getState();
    const target = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    const otherEnv = scopeThreadRef("env-2" as EnvironmentId, ThreadId.make("thread-A"));
    for (const ref of [refA, refB, otherEnv]) store.openDevice(ref, target);
    store.closeStoppedDevice("env-1", target);
    const deviceIds = (ref: typeof refA) =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.map(
        (surface) => surface.id,
      );
    expect([deviceIds(refA), deviceIds(refB), deviceIds(otherEnv)]).toEqual([
      [],
      [],
      ["device:nucbox:emulator-5580"],
    ]);
    store.openDevice(refA, target, true);
    expect(deviceIds(refA)).toEqual(["device:nucbox:emulator-5580"]);
  });

  const completedDiff = { kind: "diff", turnId: RunId.make("turn-1") } as const;
  const linkedPullRequest = pullRequestSurface({
    projectId: "project-a",
    repository: "pingdotgg/t3code",
    number: 42,
  });

  it.each([
    { order: "diff-first", surface: linkedPullRequest },
    { order: "pull-request-first", surface: linkedPullRequest },
  ])(
    "prioritizes $surface.kind over browser and diff with $order delivery",
    ({ order, surface }) => {
      const store = useRightPanelStore.getState();
      store.openBrowser(refA, "existing-browser");
      const revision = store.getUserActionRevision(refA);
      const requests = order === "diff-first" ? [completedDiff, surface] : [surface, completedDiff];
      for (const surface of requests) store.openProactive(refA, surface, revision);
      store.reconcileBrowserSurfaces(refA, ["existing-browser", "agent-browser"]);

      expect(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA),
      ).toEqual(surface);

      store.open(refA, "diff");
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
    },
  );

  it.each([
    { choice: "file", choose: () => useRightPanelStore.getState().openFile(refA, "src/app.ts") },
    { choice: "hide", choose: () => useRightPanelStore.getState().close(refA) },
  ])("keeps a later $choice choice when automatic requests arrive", ({ choose }) => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    const revision = store.getUserActionRevision(refA);
    choose();
    const chosen = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);

    expect(store.openProactive(refA, completedDiff, revision)).toBe(false);
    expect(store.openProactive(refA, linkedPullRequest, revision)).toBe(false);
    expect(
      store.openProactive(refA, { id: "pull-requests", kind: "pull-requests" }, revision),
    ).toBe(false);
    const { isOpen, activeSurfaceId, surfaces } = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect({ isOpen, activeSurfaceId, surfaces }).toEqual({
      isOpen: chosen.isOpen,
      activeSurfaceId: chosen.activeSurfaceId,
      surfaces: chosen.surfaces,
    });
  });

  it.each([
    { name: "Linked items", surface: { id: "pull-requests", kind: "pull-requests" } as const },
    { name: "linked pull request", surface: linkedPullRequest },
  ])(
    "keeps a closed proactive $name tab closed when the thread is revisited",
    async ({ surface }) => {
      const store = useRightPanelStore.getState();
      expect(store.openProactive(refA, surface, store.getUserActionRevision(refA))).toBe(true);

      store.closeSurface(refA, surface.id);
      await reloadRightPanelStore();
      expect(store.openProactive(refA, surface, store.getUserActionRevision(refA))).toBe(false);
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();
    },
  );

  it("offers each completed diff once across dismissal, panel changes, and reload", async () => {
    const store = useRightPanelStore.getState();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");

    store.close(refA);
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    store.open(refA, "files");
    store.openFile(refA, "src/app.ts");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("file");

    store.closeAllSurfaces(refA);
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    const otherEnvironment = scopeThreadRef("env-2" as EnvironmentId, refA.threadId);
    for (const ref of [refB, otherEnvironment]) {
      expect(store.openProactive(ref, completedDiff, store.getUserActionRevision(ref))).toBe(true);
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, ref)).toBe("diff");
    }

    const nextTurn = { ...completedDiff, turnId: RunId.make("turn-2") };
    expect(store.openProactive(refA, nextTurn, store.getUserActionRevision(refA))).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");

    const completedWhileOpen = { ...completedDiff, turnId: RunId.make("turn-3") };
    const existingDiff = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual(
      existingDiff,
    );
    store.closeSurface(refA, "diff");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    // A later storage migration must preserve the dismissal, just like an ordinary reload.
    const { storage, name, version } = useRightPanelStore.persist.getOptions();
    const persisted = await storage!.getItem(name!);
    await storage!.setItem(name!, { ...persisted!, version: version! - 1 });
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    expect(
      store.openProactive(
        refA,
        { ...completedDiff, turnId: RunId.make("turn-4") },
        store.getUserActionRevision(refA),
      ),
    ).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
    store.closeSurface(refA, "diff");
    store.open(refA, "diff");
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
  });

  it("does not treat resource reconciliation as a manual choice", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "src/app.ts");
    const revision = store.getUserActionRevision(refA);
    store.reconcileBrowserSurfaces(refA, ["agent-browser"]);
    store.reconcileFileSurfaces(refA, null);

    expect(store.openProactive(refA, completedDiff, revision)).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
  });

  it("opens subagents proactively once per key, preserves dismissal across reload, and allows proactive diff after settle", async () => {
    const store = useRightPanelStore.getState();
    const activePanel = () =>
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA);
    const rev = () => store.getUserActionRevision(refA);
    const initialRevision = rev();

    expect(store.openProactive(refA, { kind: "subagents", key: "c1" }, initialRevision)).toBe(true);
    expect(activePanel()).toBe("subagents");
    expect(store.openProactive(refA, completedDiff, initialRevision)).toBe(true);
    expect(activePanel()).toBe("diff");
    store.open(refA, "subagents");
    expect(
      store.openProactive(refA, { kind: "diff", turnId: RunId.make("turn-2") }, initialRevision),
    ).toBe(false);
    expect(activePanel()).toBe("subagents");

    store.closeSurface(refA, "diff");
    store.closeSurface(refA, "subagents");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, { kind: "subagents", key: "c1" }, rev())).toBe(false);
    expect(activePanel()).toBeNull();
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2" }, rev())).toBe(true);
    expect(activePanel()).toBe("subagents");

    store.close(refA);
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2" }, rev())).toBe(false);
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2,c3" }, rev())).toBe(true);
    expect(activePanel()).toBe("subagents");

    store.closeSurface(refA, "subagents");
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2" }, rev())).toBe(false);
    expect(activePanel()).toBeNull();
    // A follow-up joins its child's entry, which was offered under its spawn record id.
    expect(
      store.openProactive(refA, { kind: "subagents", key: "c1|c4|thread:k1,c2,c3" }, rev()),
    ).toBe(false);
    // Its child stays seen once the spawn record drops out of the loaded window.
    expect(store.openProactive(refA, { kind: "subagents", key: "c4|thread:k1" }, rev())).toBe(
      false,
    );
    expect(activePanel()).toBeNull();
  });

  it("uses the inline details default until a thread has its own saved preference", async () => {
    const inlineOpen = (ref: typeof refA) =>
      selectThreadPanelOpen(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        ref,
        "inline",
        true,
      );
    expect(inlineOpen(refA)).toBe(true);
    useRightPanelStore.getState().setThreadPanelOpen(refA, "inline", false);
    await reloadRightPanelStore();
    expect(inlineOpen(refA)).toBe(false);
    expect(inlineOpen(refB)).toBe(true);
  });

  it("keeps an open details popover visible inline when the panel closes", () => {
    const store = useRightPanelStore.getState();
    for (const ref of [refA, refB]) {
      store.open(ref, "diff");
      if (ref === refA) store.setThreadPanelOpen(ref, "inline", false);
      store.setThreadPanelOpen(ref, "popover", true);
      store.close(ref);
      const visibility = useRightPanelStore.getState().threadPanelVisibilityByThreadKey;
      expect(selectThreadPanelOpen(visibility, ref, "inline", false)).toBe(true);
      expect(selectThreadPanelOpen(visibility, ref, "popover", false)).toBe(true);
    }
  });

  it("closes an open thread details popover when opening a thread tab while the panel is open", () => {
    const store = useRightPanelStore.getState();
    const popoverOpen = () =>
      selectThreadPanelOpen(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        refA,
        "popover",
        false,
      );
    store.open(refA, "subagents");
    store.setThreadPanelOpen(refA, "popover", true);
    expect(popoverOpen()).toBe(true);
    store.openThread(refA, ThreadId.make("child-1"));
    expect(popoverOpen()).toBe(false);
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "thread:child-1",
    );
  });

  it("keeps saved linked threads it can show and drops surfaces it cannot", () => {
    const linked = {
      id: "linked-thread:stale-id",
      kind: "linked-thread",
      viaEnvironmentId: "env-1",
      environmentId: "env-b",
      threadId: "there",
      label: "fs-17",
    };
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "linked-thread:stale-id",
          surfaces: [
            linked,
            { ...linked, id: "linked-thread:no-thread", threadId: undefined },
            { id: "hologram:1", kind: "hologram" },
            null,
            { id: "diff", kind: "diff" },
          ],
        },
      },
    });
    expect(selectThreadRightPanelState(migrated.byThreadKey, refA)).toEqual({
      isOpen: true,
      // The saved id no longer names a surface, so the first one left is shown.
      activeSurfaceId: "linked-thread:env-1:env-b:there",
      surfaces: [
        {
          id: "linked-thread:env-1:env-b:there",
          kind: "linked-thread",
          viaEnvironmentId: "env-1",
          environmentId: "env-b",
          threadId: "there",
          label: "fs-17",
          title: null,
        },
        { id: "diff", kind: "diff" },
      ],
    });
  });

  it("opens a side chat or subagent once per thread, and never the panel's own thread", () => {
    const store = useRightPanelStore.getState();
    const child = ThreadId.make("child");
    store.openThread(refA, child);
    store.open(refA, "diff");
    store.openThread(refA, child);
    store.openThread(refA, refA.threadId);
    const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(panel.surfaces.map((surface) => surface.id)).toEqual(["thread:child", "diff"]);
    expect(panel.activeSurfaceId).toBe("thread:child");
  });

  // regression: #56014 a starting subagent switched an active side chat to the Subagents tab
  it("keeps an active side chat in front when subagents are offered proactively", () => {
    const store = useRightPanelStore.getState();
    store.openThread(refA, ThreadId.make("side"));
    const revisionAtTurnStart = store.getUserActionRevision(refA);
    store.openProactive(refA, { kind: "subagents", key: "c1" }, revisionAtTurnStart);
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "thread:side",
    );
  });

  it("adds the subagents tab behind an active side chat, and in front of one that shows no composer", () => {
    const store = useRightPanelStore.getState();
    store.openThread(refA, ThreadId.make("side"));
    const revision = store.getUserActionRevision(refA);
    expect(store.openProactive(refA, { kind: "subagents", key: "c1" }, revision)).toBe(true);
    const behind = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(behind.surfaces.map((surface) => surface.id)).toEqual(["thread:side", "subagents"]);
    expect(behind.activeSurfaceId).toBe("thread:side");

    store.closeSurface(refA, "subagents");
    store.openProactive(
      refA,
      { kind: "subagents", key: "c1,c2", activeThreadYields: true },
      store.getUserActionRevision(refA),
    );
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "subagents",
    );
  });

  // regression: a Source PR in a GitHub checkout opened as a GitHub PR "not found"
  it("takes a host-less pull request's host from its URL", () => {
    const sourcePullRequest = {
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 49038,
      url: "https://source.tanstack.com/@pingdotgg/t3code/pull/49038",
    };
    const hosted = pullRequestSurface({ ...sourcePullRequest, host: "source.tanstack.com" });
    expect(withPullRequestUrlHost(sourcePullRequest)).toEqual({
      ...sourcePullRequest,
      host: "source.tanstack.com",
    });
    expect(withPullRequestUrlHost({ ...sourcePullRequest, host: "github.com" }).host).toBe(
      "github.com",
    );

    const hostless = { ...sourcePullRequest, id: pullRequestSurfaceId(sourcePullRequest) };
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: hostless.id,
          surfaces: [{ ...hostless, kind: "pull-request" }],
        },
      },
    });
    const panel = selectThreadRightPanelState(migrated.byThreadKey, refA);
    expect(panel.surfaces).toEqual([hosted]);
    expect(panel.activeSurfaceId).toBe(hosted.id);

    // Saved beside the hosted tab of the same PR, the two become one, keeping the active tab.
    const both = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: hostless.id,
          surfaces: [
            { ...hosted, detailTab: "summary" },
            { ...hostless, kind: "pull-request", detailTab: "code" },
          ],
        },
      },
    });
    const merged = selectThreadRightPanelState(both.byThreadKey, refA);
    expect(merged.surfaces).toEqual([{ ...hosted, detailTab: "code" }]);
    expect(merged.activeSurfaceId).toBe(hosted.id);
  });

  it("keeps side chat tabs saved before they became thread surfaces", () => {
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "side-chat:side",
          surfaces: [
            { id: "diff", kind: "diff" },
            { id: "side-chat:side", kind: "side-chat", threadId: "side" },
            { id: "side-chat:gone", kind: "side-chat" },
            { id: "thread:stale", kind: "thread", threadId: "sub" },
          ],
        },
      },
    });
    expect(selectThreadRightPanelState(migrated.byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "thread:side",
      surfaces: [
        { id: "diff", kind: "diff" },
        { id: "thread:side", kind: "thread", threadId: "side" },
        { id: "thread:sub", kind: "thread", threadId: "sub" },
      ],
    });
  });

  it("walks a folder browser up and back down in one tab", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.openFile(refA, "README.md");
    store.openFile(refA, "apps/web/src");

    store.navigateFolder(refA, "file:apps/web/src", "apps", "apps/web/src");
    expect(state().activeSurfaceId).toBe("file:apps");
    expect(state().surfaces).toEqual([
      expect.objectContaining({ id: "file:README.md" }),
      expect.objectContaining({
        id: "file:apps",
        relativePath: "apps",
        folderTrail: "apps/web/src",
      }),
    ]);

    store.navigateFolder(refA, "file:apps", "", "apps/web/src");
    expect(state().surfaces.map((surface) => surface.id)).toEqual(["file:README.md", "files"]);
    expect(state().surfaces[1]).toEqual({
      id: "files",
      kind: "files",
      folderTrail: "apps/web/src",
    });

    store.navigateFolder(refA, "files", "apps/web/src", "apps/web/src");
    expect(state().activeSurfaceId).toBe("file:apps/web/src");
    expect(state().surfaces[1]).toEqual({
      id: "file:apps/web/src",
      kind: "file",
      relativePath: "apps/web/src",
      revealLine: null,
      revealRequestId: 1,
    });
  });

  it("replaces the standalone explorer with peer file surfaces", () => {
    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "README.md");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:README.md",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
        {
          id: "file:README.md",
          kind: "file",
          relativePath: "README.md",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
      ],
    });
  });

  it("reuses a file preview while preserving files opened permanently", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.open(refA, "files");
    store.openFile(refA, "src/index.ts", undefined, "preview");
    store.openFile(refA, "README.md", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual(["file:README.md"]);

    store.openFile(refA, "README.md");
    store.openFile(refA, "src/app.ts", undefined, "preview");
    store.openFile(refA, "README.md", undefined, "preview");
    store.openFile(refA, "package.json", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "file:package.json",
    ]);
    expect(state().activeSurfaceId).toBe("file:package.json");
    store.keepFile(refA, "package.json");
    expect(
      state().surfaces.find((surface) => surface.id === "file:package.json"),
    ).not.toHaveProperty("tabMode");
    store.openFile(refA, "src/other.ts", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "file:package.json",
      "file:src/other.ts",
    ]);
    expect(useClosedViewStore.getState().entries).toEqual([]);
  });

  it("keeps hosted and trailing-slash file previews consistently with openFile", () => {
    const store = useRightPanelStore.getState();
    const unhost = hostRightPanel(refB, refA);
    try {
      store.openFile(refB, "src/hosted.ts/", undefined, "preview");
      const preview = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
      expect(preview).toBeDefined();
      expect(isPreviewFileSurface(preview!)).toBe(true);

      store.keepFile(refB, "src/hosted.ts/");
      const kept = selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA);
      expect(kept).toBeDefined();
      expect(kept).not.toHaveProperty("tabMode");
      expect(isPreviewFileSurface(kept!)).toBe(false);
    } finally {
      unhost();
    }
  });

  it("validates persisted file tabMode values and caps preview tabs to one per thread", () => {
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "file:src/second.ts",
          surfaces: [
            {
              id: "attachment:att-1",
              kind: "file",
              relativePath: "README.md",
              revealLine: null,
              revealRequestId: 0,
              tabMode: "preview",
              attachment: {
                type: "file",
                id: "att-1",
                name: "README.md",
                mimeType: "text/markdown",
                sizeBytes: 12,
              },
            },
            {
              id: 123,
              kind: "file",
              relativePath: "src/malformed.ts",
              revealLine: null,
              revealRequestId: 0,
              tabMode: "preview",
            },
            {
              id: "file:src/kept.ts",
              kind: "file",
              relativePath: "src/kept.ts",
              revealLine: null,
              revealRequestId: 1,
              tabMode: "kept",
            },
            {
              id: "file:src/invalid.ts",
              kind: "file",
              relativePath: "src/invalid.ts",
              revealLine: null,
              revealRequestId: 2,
              tabMode: "bogus",
            },
            {
              id: "file:src/first.ts",
              kind: "file",
              relativePath: "src/first.ts",
              revealLine: null,
              revealRequestId: 3,
              tabMode: "preview",
            },
            {
              id: "file:src/second.ts",
              kind: "file",
              relativePath: "src/second.ts",
              revealLine: null,
              revealRequestId: 4,
              tabMode: "preview",
            },
          ],
        },
      },
    });
    const surfaces = migrated.byThreadKey["env-1:thread-A"]?.surfaces ?? [];
    expect(surfaces.filter(isPreviewFileSurface).map((surface) => surface.id)).toEqual([
      "file:src/second.ts",
    ]);
    for (const surface of surfaces) {
      if (surface.id === "file:src/second.ts") {
        expect(surface).toMatchObject({ tabMode: "preview" });
      } else {
        expect(surface).not.toHaveProperty("tabMode");
      }
    }
  });

  it("keeps a workspace file preview when an attachment shares its name", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.openAttachment(refA, {
      type: "file",
      id: "att-readme",
      name: "README.md",
      mimeType: "text/markdown",
      sizeBytes: 12,
    });
    store.openFile(refA, "README.md", undefined, "preview");
    store.keepFile(refA, "README.md");
    store.openFile(refA, "src/other.ts", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "attachment:att-readme",
      "file:README.md",
      "file:src/other.ts",
    ]);
  });

  it("updates line reveal requests when reopening a file surface", () => {
    useRightPanelStore.getState().openFile(refA, "src/index.ts", 42);
    const requestId = () => {
      const surface = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
      if (surface?.kind !== "file") return expect.unreachable();
      return surface.revealRequestId;
    };
    const first = requestId();
    useRightPanelStore.getState().openFile(refA, "src/index.ts", 87);
    expect(requestId()).toBeGreaterThan(first);

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: 87,
          revealRequestId: expect.any(Number),
        },
      ],
    });

    useRightPanelStore.getState().openFile(refA, "src/index.ts");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
      ],
    });
  });

  it("settles a file's line reveal only for the request that made it", () => {
    const fileSurface = () => {
      const surface = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
      if (surface?.kind !== "file") return expect.unreachable();
      return surface;
    };
    useRightPanelStore.getState().openFile(refA, "README.md", 12);
    const stale = fileSurface().revealRequestId;
    useRightPanelStore.getState().openFile(refA, "README.md", 30);

    useRightPanelStore.getState().settleFileReveal(refA, "README.md", stale);
    expect(fileSurface().revealLine).toBe(30);

    useRightPanelStore
      .getState()
      .settleFileReveal(refA, "README.md", fileSurface().revealRequestId);
    expect(fileSurface()).toMatchObject({ relativePath: "README.md", revealLine: null });
  });

  it("tracks one surface per pull request", () => {
    const first = { projectId: "project-a", repository: "pingdotgg/t3code", number: 4909 };
    const second = { projectId: "project-a", repository: "pingdotgg/t3code", number: 4910 };
    useRightPanelStore.getState().openPullRequest(refA, first);
    useRightPanelStore.getState().openPullRequest(refA, second);
    const url = "https://gitlab.example.com/pingdotgg/t3code/-/merge_requests/4909";
    useRightPanelStore.getState().openPullRequest(refA, { ...first, url });
    useRightPanelStore.getState().openPullRequest(refA, first);

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      pullRequestSurfaceId(first),
      pullRequestSurfaceId(second),
    ]);
    expect(state.activeSurfaceId).toBe(pullRequestSurfaceId(first));
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({ url });
    expect(state.surfaces[1]).not.toHaveProperty("url");
    expect(state.surfaces[0]).not.toHaveProperty("revealUrl");
  });

  it("tracks split panes and the active pane within a terminal surface", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().splitTerminal(refA, "terminal:term-1", "term-2");

    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-1", "term-2"],
      activeTerminalId: "term-2",
    });

    useRightPanelStore.getState().activateTerminal(refA, "terminal:term-1", "term-1");
    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-1");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-2"],
      activeTerminalId: "term-2",
    });
  });

  it("closing the final terminal pane removes its surface and closes the panel", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-1");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("closing the active surface activates a neighboring surface", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeSurface(refA, "terminal:term-1");

    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "browser:tab-a",
    );
  });

  it("hides the panel when browser reconciliation removes its last session tab", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "tab-a");
    store.reconcileBrowserSurfaces(refA, []);
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });

    store.openBrowser(refA, "tab-b");
    store.open(refA, "diff");
    store.reconcileBrowserSurfaces(refA, []);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({ isOpen: true, activeSurfaceId: "diff" });
  });

  it("skips the store write when browser reconciliation changes nothing", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "tab-a");
    let writes = 0;
    const unsubscribe = useRightPanelStore.subscribe(() => {
      writes += 1;
    });
    store.reconcileBrowserSurfaces(refA, ["tab-a"]);
    store.reconcileBrowserSurfaces(refA, ["tab-a", "tab-hidden"], new Set(["tab-hidden"]));
    store.reconcileBrowserSurfaces(refB, []);
    unsubscribe();
    expect(writes).toBe(0);
  });

  it("skips the store write when file reconciliation changes nothing", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    store.openFile(refA, "src/app.ts");
    store.reconcileFileSurfaces(refA, "checkout");
    let writes = 0;
    const unsubscribe = useRightPanelStore.subscribe(() => {
      writes += 1;
    });
    store.reconcileFileSurfaces(refA, "checkout");
    store.reconcileFileSurfaces(refA, null);
    store.reconcileFileSurfaces(refA, null);
    store.reconcileFileSurfaces(refB, null);
    unsubscribe();
    expect(writes).toBe(1);
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff", kind: "diff" }],
    });
  });

  it("drops panel terminals the server stopped listing, even behind another tab", () => {
    const store = useRightPanelStore.getState();
    store.openTerminal(refA, "term-1");
    store.splitTerminal(refA, "terminal:term-1", "term-2");
    store.openTerminal(refA, "term-3");
    store.openTerminal(refA, "term-4");
    store.open(refA, "diff");
    store.openTerminal(refB, "term-1");
    const revision = store.getUserActionRevision(refA);
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    const surfaceIds = () => state().surfaces.map((surface) => surface.id);

    // The first listing is a baseline; term-4 is not listed yet, as right after this client opens it.
    store.reconcileTerminalSurfaces(refA, ["term-1", "term-2", "term-3"], "manager-1");
    expect(surfaceIds()).toEqual(["terminal:term-1", "terminal:term-3", "terminal:term-4", "diff"]);

    // An unchanged listing, such as a summary update, writes nothing.
    const unchanged = useRightPanelStore.getState();
    store.reconcileTerminalSurfaces(refA, ["term-3", "term-2", "term-1", "other"], "manager-1");
    expect(useRightPanelStore.getState()).toBe(unchanged);

    // Another thread's listing, as while the user is away from this one, leaves it alone.
    store.reconcileTerminalSurfaces(refB, [], "manager-1");
    store.reconcileTerminalSurfaces(refA, ["term-1", "term-4"], "manager-1");
    expect(state()).toMatchObject({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [
        { id: "terminal:term-1", terminalIds: ["term-1"], activeTerminalId: "term-1" },
        { id: "terminal:term-4" },
        { id: "diff" },
      ],
    });

    // A different manager can list nothing before old sessions reattach.
    store.reconcileTerminalSurfaces(refA, [], "manager-2");
    expect(surfaceIds()).toEqual(["terminal:term-1", "terminal:term-4", "diff"]);
    store.reconcileTerminalSurfaces(refA, ["term-1", "term-4"], "manager-2");
    store.reconcileTerminalSurfaces(refA, [], "manager-2");
    expect(state()).toMatchObject({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff" }],
    });
    expect(store.getUserActionRevision(refA)).toBe(revision);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB).surfaces,
    ).toMatchObject([{ id: "terminal:term-1" }]);
  });

  it("moves a surface to a new index and keeps it there through browser reconciliation", () => {
    const store = useRightPanelStore.getState();
    store.openTerminal(refA, "term-1");
    store.openBrowser(refA, "tab-a");
    store.open(refA, "diff");
    const revision = store.getUserActionRevision(refA);
    const surfaceIds = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.map(
        (surface) => surface.id,
      );

    store.moveSurface(refA, "browser:tab-a", 0);
    expect(surfaceIds()).toEqual(["browser:tab-a", "terminal:term-1", "diff"]);
    store.moveSurface(refA, "browser:tab-a", 2);
    expect(surfaceIds()).toEqual(["terminal:term-1", "diff", "browser:tab-a"]);
    store.moveSurface(refA, "browser:tab-a", 0);

    store.reconcileBrowserSurfaces(refA, ["tab-a", "tab-b"]);
    expect(surfaceIds()).toEqual(["browser:tab-a", "terminal:term-1", "diff", "browser:tab-b"]);
    store.moveSurfaces(refA, ["terminal:term-1", "diff"], "browser:tab-b");
    expect(surfaceIds()).toEqual(["browser:tab-a", "browser:tab-b", "terminal:term-1", "diff"]);
    store.moveSurfaces(refA, ["terminal:term-1", "diff"], "browser:tab-a");
    expect(surfaceIds()).toEqual(["terminal:term-1", "diff", "browser:tab-a", "browser:tab-b"]);
    expect(store.getUserActionRevision(refA)).toBe(revision);
  });

  it("promotes a moved preview file tab without altering unmoved previews", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.open(refA, "diff");
    store.openFile(refA, "README.md");
    store.openFile(refA, "src/preview.ts", undefined, "preview");

    store.moveSurfaces(refA, ["diff"], "file:README.md");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "diff",
      "file:src/preview.ts",
    ]);
    const stillPreview = state().surfaces.find((surface) => surface.id === "file:src/preview.ts");
    expect(stillPreview).toBeDefined();
    expect(isPreviewFileSurface(stillPreview!)).toBe(true);

    store.moveSurfaces(refA, ["file:src/preview.ts"], "file:src/preview.ts");
    const afterNoop = state().surfaces.find((surface) => surface.id === "file:src/preview.ts");
    expect(afterNoop).toBeDefined();
    expect(isPreviewFileSurface(afterNoop!)).toBe(true);

    store.moveSurfaces(refA, ["file:src/preview.ts"], "file:README.md");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:src/preview.ts",
      "file:README.md",
      "diff",
    ]);
    const promoted = state().surfaces.find((surface) => surface.id === "file:src/preview.ts");
    expect(promoted).toBeDefined();
    expect(promoted).not.toHaveProperty("tabMode");
    expect(isPreviewFileSurface(promoted!)).toBe(false);

    store.openFile(refA, "src/next.ts", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:src/preview.ts",
      "file:README.md",
      "diff",
      "file:src/next.ts",
    ]);
  });
});
