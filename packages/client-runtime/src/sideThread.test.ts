import { mSource } from "gt-i18n";
import { v2ThreadShell, v2Projection } from "./state/orchestrationV2TestFixtures.ts";
import { presentThreadShell } from "./state/models.ts";
import {
  mobileThreadTabs,
  canStartSideChat,
  mainDraftEdit,
  visitSideTab,
  resolvedTabTerminalId,
  threadToolTarget,
  switchThreadTab,
  closeSideTab,
} from "./mobileThreadTabs.ts";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveSideThreadOpenTarget,
  sideThreadKindOf,
  sideThreadOpenIntentOf,
} from "./sideThread.ts";

const parentThreadId = ThreadId.make("parent");
const lineage = (
  overrides: Partial<{
    parentThreadId: ThreadId | null;
    relationshipToParent: "fork" | "subagent" | null;
    sideChat: boolean;
  }>,
) => ({
  lineage: {
    rootThreadId: parentThreadId,
    parentThreadId,
    relationshipToParent: null,
    forkedFrom: null,
    ...overrides,
  },
});

describe("sideThreadKindOf", () => {
  it.each([
    ["a side chat", lineage({ relationshipToParent: "fork", sideChat: true }), "side-chat"],
    ["an app subagent", { ...lineage({ relationshipToParent: "subagent" }) }, "subagent"],
    [
      "a provider's own subagent",
      { ...lineage({ relationshipToParent: "subagent" }), creationSource: "provider" as const },
      "provider-subagent",
    ],
    ["a fork", lineage({ relationshipToParent: "fork" }), null],
  ])("classifies %s", (_name, thread, kind) => {
    expect(sideThreadKindOf(thread as Parameters<typeof sideThreadKindOf>[0])).toBe(kind);
  });
});

describe("resolveSideThreadOpenTarget", () => {
  it.each([
    // preference, intent, panelAvailable, target
    ["panel", "primary", true, "panel"],
    ["panel", "alternate", true, "main"],
    // The context menu names a place, whatever the preference.
    ["panel", "main", true, "main"],
    // With no panel to open in, every way of asking lands on the main view.
    ["panel", "primary", false, "main"],
  ] as const)(
    "prefers %s, asked %s, panel %s: opens in %s",
    (preference, intent, panelAvailable, target) => {
      expect(resolveSideThreadOpenTarget({ preference, intent, panelAvailable })).toBe(target);
    },
  );
});

describe("sideThreadOpenIntentOf", () => {
  const plain = { metaKey: false, ctrlKey: false, button: 0 };

  it("takes the platform's modifier and the middle button as the other place", () => {
    expect(sideThreadOpenIntentOf(plain, true)).toBe("primary");
    expect(sideThreadOpenIntentOf({ ...plain, metaKey: true }, true)).toBe("alternate");
    expect(sideThreadOpenIntentOf({ ...plain, ctrlKey: true }, false)).toBe("alternate");
    expect(sideThreadOpenIntentOf({ ...plain, button: 1 }, false)).toBe("alternate");
    // A key press has no button.
    expect(sideThreadOpenIntentOf({ metaKey: true, ctrlKey: false }, true)).toBe("alternate");
  });
});

describe("mobile thread tabs", () => {
  const environmentId = EnvironmentId.make("here");
  const main = { environmentId, threadId: v2ThreadShell.id };
  const side = { environmentId, threadId: ThreadId.make("side") };
  const shell = presentThreadShell(environmentId, v2ThreadShell);
  const child = {
    ...shell,
    id: side.threadId,
    lineage: { ...shell.lineage, parentThreadId: main.threadId, sideChat: true },
  };
  const initial = { main, shell, chats: [child], history: { last: "", tools: [] }, m: mSource };
  const root = { name: "Thread", key: "main", params: main };
  const chat = { name: "Thread", key: "child", params: side };
  const stack = {
    key: "stack",
    index: 2,
    routes: [root, chat, { name: "ThreadFiles", params: side }],
  };
  it("returns to an existing side chat from a tool without stacking a second copy", () => {
    const tabs = mobileThreadTabs(initial);
    for (const client of ["mobile", "nitro"] as const) {
      const change = switchThreadTab(stack, main, tabs.tabs[0]!, client);
      expect(change.payload.routes).toEqual([root, chat]);
      expect(change.payload.index).toBe(1);
      expect(switchThreadTab(stack, main, tabs.mainTab, client)).toMatchObject({
        type: "RESET",
        payload: { index: 0, routes: [root] },
      });
    }
  });
  it("keeps the owning thread, terminal session and selected turn when returning from Main", () => {
    const terminal = threadToolTarget("ThreadTerminal", { ...side, terminalId: "term-2" })!;
    const diff = threadToolTarget("ThreadReview", { ...side, path: "src/index.ts", turnCount: 3 })!;
    const withTerminal = visitSideTab(initial.history, terminal);
    const history = visitSideTab(withTerminal, diff);
    const tabs = mobileThreadTabs({ ...initial, history });
    const change = switchThreadTab(
      { key: "root", index: 0, routes: [root] },
      main,
      tabs.resume!,
      "mobile",
    );
    expect(change.payload.routes[1]).toEqual({
      name: "ThreadReview",
      params: { ...side, path: "src/index.ts", turnCount: 3 },
    });
    const remaining = closeSideTab(history, tabs.resume!.key);
    expect(remaining.tools).toEqual([terminal]);
    const resumed = mobileThreadTabs({ ...initial, history: visitSideTab(remaining, terminal) });
    expect(
      switchThreadTab({ key: "root", index: 0, routes: [root] }, main, resumed.resume!, "nitro")
        .payload.routes[1],
    ).toEqual({ name: "ThreadTerminal", params: { ...side, terminalId: "term-2" } });
  });
  it("waits for a terminal identity without waiting for the session stream to end", () => {
    const pending = { sessions: null, error: null, isPending: true };
    expect(resolvedTabTerminalId("default", false, pending, false, false)).toBeUndefined();
    expect(resolvedTabTerminalId("default", false, pending, true, true)).toBeUndefined();
    expect(resolvedTabTerminalId("default", false, { ...pending, sessions: [] }, true, true)).toBe(
      "default",
    );
    expect(resolvedTabTerminalId("term-2", true, pending, false, false)).toBe("term-2");
  });
  it("never primes a side question during an approval or on an unsupported thread", () => {
    const detail = { environmentId, projection: v2Projection };
    expect(canStartSideChat(shell, detail, true)).toBe(true);
    expect(canStartSideChat({ ...shell, hasPendingApprovals: true }, detail, true)).toBe(false);
    expect(canStartSideChat(shell, detail, false)).toBe(false);
    expect(canStartSideChat(child, detail, true)).toBe(false);
  });
  it("preserves Main's draft when transferring plain text or starting a side question", () => {
    const tabs = mobileThreadTabs({ ...initial, shell: child });
    expect(mainDraftEdit("move", "original", "new", tabs, mSource)).toEqual("original\n\nnew");
    expect(mainDraftEdit("start", "original", "", tabs, mSource)).toBeNull();
  });
});
