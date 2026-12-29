import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { scopedThreadKey } from "./environment/scoped.ts";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { msg, type M } from "gt-i18n";

import { orchestrationV2WorktreePending } from "@t3tools/shared/orchestrationV2ThreadError";
import type { EnvironmentThread, EnvironmentThreadShell } from "./state/models.ts";
import { resolveThreadRequest } from "./state/threadStatus.ts";

export const ThreadTabLayout = Schema.Literals([
  "grouped",
  "single",
  "collapsed",
  "collapsed-single",
]);
export type ThreadTabLayout = typeof ThreadTabLayout.Type;
export const isThreadTabLayout = Schema.is(ThreadTabLayout);

export function tabLayoutChoices(
  layout: ThreadTabLayout,
  m: M,
  change: (layout: ThreadTabLayout) => void,
) {
  const collapsed = layout === "collapsed" || layout === "collapsed-single";
  const single = layout === "single" || layout === "collapsed-single";
  const toggle: ThreadTabLayout = collapsed
    ? single
      ? "single"
      : "grouped"
    : single
      ? "collapsed-single"
      : "collapsed";
  const choices = [
    { id: "grouped", title: m(msg("Main & Side")), icon: "sidebar.right" },
    { id: "single", title: m(msg("Single row")), icon: "rectangle.split.3x1" },
    {
      id: "toggle",
      title: collapsed ? m(msg("Expand tabs")) : m(msg("Collapse tabs")),
      icon: collapsed ? "chevron.down" : "chevron.up",
    },
  ] as const;
  return {
    collapsed,
    single,
    items: choices.map((choice) => ({
      ...choice,
      id: "thread-tabs-" + choice.id,
      selected: choice.id === layout,
      onPress: () => change(choice.id === "toggle" ? toggle : choice.id),
    })),
  };
}

export type ThreadTool = {
  readonly owner: ThreadId;
} & (
  | { readonly kind: "files"; readonly directory?: string | undefined }
  | {
      readonly kind: "diff";
      readonly turnCount?: number | undefined;
      readonly path?: string | undefined;
    }
  | { readonly kind: "terminal"; readonly terminalId?: string | undefined }
  | { readonly kind: "file"; readonly path: string; readonly line?: number | string | undefined }
);

export interface ToolParams extends ScopedThreadRef {
  readonly path?: string | string[];
  readonly directory?: string;
  readonly line?: string | number;
  readonly terminalId?: string;
  readonly turnCount?: number;
}

type TabTarget = ThreadTool | { readonly kind: "chat"; readonly id: ThreadId };
export interface MobileThreadTab {
  readonly target: TabTarget;
  readonly title: string;
  readonly key: string;
  readonly pending?: boolean;
}
interface History {
  readonly last: string;
  readonly tools: readonly ThreadTool[];
}

// The parent keeps the family's history alive while a side page is pushed over it.
export const threadTabHistory = Atom.family((_key: string) =>
  Atom.make<History>({ last: "", tools: [] }).pipe(Atom.setIdleTTL(5 * 60_000)),
);

export function mainThreadRef(
  ref: ScopedThreadRef,
  shell: EnvironmentThreadShell | null,
): ScopedThreadRef {
  const lineage = shell?.lineage;
  return lineage?.sideChat && lineage.parentThreadId
    ? { environmentId: ref.environmentId, threadId: lineage.parentThreadId }
    : ref;
}

export function tabKey(target: TabTarget) {
  switch (target.kind) {
    case "chat":
      return "chat:" + target.id;
    case "file":
      return JSON.stringify([target.kind, target.owner, target.path, target.line]);
    case "terminal":
      return JSON.stringify([target.kind, target.owner, target.terminalId]);
    case "diff":
      return JSON.stringify([target.kind, target.owner, target.turnCount, target.path]);
    case "files":
      return JSON.stringify([target.kind, target.owner, target.directory]);
  }
}

export function visitSideTab(history: History, target: TabTarget): History {
  const last = tabKey(target);
  if (history.last === last) return history;
  return {
    last,
    tools:
      target.kind === "chat" || history.tools.some((t) => tabKey(t) === last)
        ? history.tools
        : [...history.tools, target],
  };
}

export function canStartSideChat(
  parent: EnvironmentThreadShell | null,
  detail: EnvironmentThread | null,
  supported: boolean,
) {
  return (
    supported &&
    !!parent &&
    !parent.lineage.sideChat &&
    parent.lineage.relationshipToParent !== "subagent" &&
    !resolveThreadRequest(parent) &&
    !!detail &&
    !orchestrationV2WorktreePending(parent.worktreePath ?? null, detail.projection.runs)
  );
}

export function mobileThreadTabs(input: {
  readonly main: ScopedThreadRef;
  readonly shell: EnvironmentThreadShell | null;
  readonly chats: readonly EnvironmentThreadShell[];
  readonly tool?: ThreadTool | undefined;
  readonly history: History;
  readonly m: M;
}) {
  const { main, shell, chats, tool, history, m } = input;
  const child =
    shell?.lineage.sideChat && shell.lineage.parentThreadId === main.threadId ? shell : null;
  const current = tool ?? (child ? { kind: "chat" as const, id: child.id } : null);
  const mainTab: MobileThreadTab = {
    key: "main",
    title: m(msg({ context: "primary thread tab" })`Main`),
    target: { kind: "chat", id: main.threadId },
  };
  const available = child && !chats.some((c) => c.id === child.id) ? [child, ...chats] : chats;
  const tabs: MobileThreadTab[] = available.map((chat) => ({
    key: "chat:" + chat.id,
    title: chat.title,
    target: { kind: "chat", id: chat.id },
    pending: resolveThreadRequest(chat) !== null,
  }));
  const tools = tool ? visitSideTab(history, tool).tools : history.tools;
  for (const target of tools) {
    const title =
      target.kind === "file"
        ? target.path.split("/").at(-1) || target.path
        : target.kind === "diff"
          ? m(msg("Diff"))
          : target.kind === "terminal"
            ? m(msg("Terminal"))
            : m(msg("Files"));
    const owner =
      target.owner === main.threadId ? null : available.find((chat) => chat.id === target.owner);
    if (target.owner !== main.threadId && !owner && (!tool || tabKey(target) !== tabKey(tool)))
      continue;
    const label =
      target.kind === "terminal" && target.terminalId
        ? title + " · " + target.terminalId
        : target.kind === "diff" && target.path
          ? title + " · " + target.path.split("/").at(-1)
          : title;
    tabs.push({ target, key: tabKey(target), title: owner ? label + " · " + owner.title : label });
  }
  return {
    mainTab,
    tabs,
    current,
    active: current ? tabKey(current) : "main",
    resume: tabs.find((tab) => tab.key === history.last) ?? tabs[0],
    child,
  };
}

export type ThreadTabs = ReturnType<typeof mobileThreadTabs>;

interface TabRoute {
  readonly name: string;
  readonly params?: unknown;
}

// Keep native screen keys for the parent and a tab already on the stack. A reset also
// distinguishes explicit tab selection from Back, which can just end a text selection.
export function switchThreadTab(
  stack: { readonly routes: readonly TabRoute[]; readonly index: number; readonly key: string },
  main: ScopedThreadRef,
  tab: MobileThreadTab,
  client: "mobile" | "nitro",
) {
  const { target } = tab;
  const threadId = target.kind === "chat" ? target.id : target.owner;
  const ref = { environmentId: main.environmentId, threadId };
  const routes = stack.routes.slice(0, stack.index + 1);
  const parent = routes.findLastIndex((route) => {
    const params = route.params as Partial<ScopedThreadRef> | undefined;
    return (
      route.name === "Thread" &&
      params?.environmentId === main.environmentId &&
      params.threadId === main.threadId
    );
  });
  const previous = routes.findLast((route, index) => {
    if (parent < 0 || index <= parent) return false;
    const params = route.params as ToolParams | undefined;
    if (params?.environmentId !== ref.environmentId || params.threadId !== ref.threadId)
      return false;
    if (target.kind === "chat") return route.name === "Thread";
    const tool = threadToolTarget(route.name, params);
    return tool && tabKey(tool) === tab.key;
  });
  const kept = routes.slice(0, parent < 0 ? stack.index : parent + 1);
  if (tab.key !== "main" || parent < 0) {
    if (previous) kept.push(previous);
    else {
      switch (target.kind) {
        case "chat":
          kept.push({
            name: "Thread",
            params:
              client === "nitro"
                ? { ...ref, title: tab.key === "main" ? "" : tab.title, subtitle: "" }
                : ref,
          });
          break;
        case "files":
          kept.push({ name: "ThreadFiles", params: { ...ref, directory: target.directory } });
          break;
        case "file":
          kept.push({
            name: "ThreadFile",
            params: {
              ...ref,
              path: client === "mobile" ? target.path.split("/") : target.path,
              line: target.line,
            },
          });
          break;
        case "terminal":
          kept.push({ name: "ThreadTerminal", params: { ...ref, terminalId: target.terminalId } });
          break;
        case "diff":
          kept.push({
            name: "ThreadReview",
            params: { ...ref, turnCount: target.turnCount, path: target.path },
          });
          break;
      }
    }
  }
  return {
    type: "RESET",
    target: stack.key,
    payload: { ...stack, index: kept.length - 1, routes: kept },
  };
}

function appendToMainDraft(existing: string, addition: string) {
  return existing ? existing + "\n\n" + addition : addition;
}

export function closeSideTab(history: History, key: string): History {
  return {
    ...history,
    last: history.last === key ? "" : history.last,
    tools: history.tools.filter((tool) => tabKey(tool) !== key),
  };
}

// Terminal metadata streams keep "waiting" true after their first value.
export function resolvedTabTerminalId(
  id: string,
  explicit: boolean,
  metadata: { readonly sessions: unknown; readonly error: unknown },
  checked: boolean,
  canRead: boolean,
) {
  return explicit || metadata.sessions != null || metadata.error != null || (checked && !canRead)
    ? id
    : undefined;
}

export function forgetTerminalTab(
  registry: AtomRegistry.AtomRegistry,
  ref: ScopedThreadRef,
  shell: EnvironmentThreadShell | null,
  terminalId: string,
) {
  const history = threadTabHistory(scopedThreadKey(mainThreadRef(ref, shell)));
  const key = tabKey({ kind: "terminal", owner: ref.threadId, terminalId });
  registry.update(history, (old) => closeSideTab(old, key));
}

export function threadToolTarget(name: string, params: ToolParams): ThreadTool | undefined {
  const { threadId: owner, terminalId, directory, line, turnCount } = params;
  const path = Array.isArray(params.path) ? params.path.join("/") : params.path;
  switch (name) {
    case "ThreadFiles":
      return { kind: "files", owner, directory };
    case "ThreadFile":
      return path ? { kind: "file", owner, path, line } : undefined;
    case "ThreadReview":
      return { kind: "diff", owner, turnCount, path };
    case "ThreadTerminal":
      return { kind: "terminal", owner, terminalId };
    default:
      return undefined;
  }
}

export function sideMenu(
  model: ThreadTabs,
  m: M,
  open: (tab: MobileThreadTab) => void,
  options: {
    readonly canUseTerminal: boolean;
    readonly canWrite: boolean;
    readonly canStart: boolean;
    readonly canMove: boolean;
    readonly edit: (action: "start" | "move" | "ask") => void;
    readonly close: () => void;
  },
) {
  const items: { id: string; title: string; icon: string; onPress: () => void }[] = [];
  if (model.current)
    items.push({
      id: "main",
      title: m(msg("Back to Main")),
      icon: "arrow.uturn.backward",
      onPress: () => open(model.mainTab),
    });
  if (options.canWrite && options.canStart)
    items.push({
      id: "new",
      title: m(msg("New side chat")),
      icon: "plus.bubble",
      onPress: () => options.edit("start"),
    });
  if (options.canWrite && model.child && options.canMove && model.current?.kind === "chat")
    items.push({
      id: "move",
      title: m(msg("Move draft to Main")),
      icon: "arrow.uturn.backward",
      onPress: () => options.edit("move"),
    });
  if (model.current && model.current.kind !== "chat") {
    if (options.canWrite)
      items.push({
        id: "ask",
        title: m(msg("Ask Main about this")),
        icon: "bubble.left",
        onPress: () => options.edit("ask"),
      });
    items.push({ id: "close", title: m(msg("Close tab")), icon: "xmark", onPress: options.close });
  }
  const targets = [...model.tabs];
  for (const [kind, title] of [
    ["files", m(msg("Files"))],
    ["diff", m(msg("Diff"))],
    ["terminal", m(msg("Terminal"))],
  ] as const) {
    const owner = model.mainTab.target;
    if (
      owner.kind === "chat" &&
      !targets.some((t) => t.target.kind === kind && t.target.owner === owner.id)
    ) {
      const target: ThreadTool = { kind, owner: owner.id };
      targets.push({ key: tabKey(target), target, title });
    }
  }
  for (const tab of targets) {
    const kind = tab.target.kind;
    if (tab.key === model.active || (kind === "terminal" && !options.canUseTerminal)) continue;
    items.push({
      id: tab.key,
      title: tab.title,
      icon:
        kind === "chat"
          ? "bubble.left"
          : kind === "file"
            ? "doc"
            : kind === "files"
              ? "folder"
              : kind === "terminal"
                ? "terminal"
                : "arrow.left.arrow.right",
      onPress: () => open(tab),
    });
  }
  return items;
}

export function mainDraftEdit(
  action: "start" | "move" | "ask",
  existing: string,
  source: string,
  model: ThreadTabs,
  m: M,
) {
  if (action === "start") return existing.length === 0 ? "/side " : null;
  if (action === "move") return source.trim() ? appendToMainDraft(existing, source) : null;
  const tool = model.current;
  if (!tool || tool.kind === "chat") return null;
  const subject =
    tool.kind === "file"
      ? tool.path
      : tool.kind === "diff" && tool.path
        ? [m(msg("Diff")), tool.path].join(" · ")
        : tool.kind === "files" && tool.directory
          ? tool.directory
          : model.tabs.find((tab) => tab.key === model.active)?.title;
  if (!subject) return null;
  return appendToMainDraft(existing, m(msg`About ${{ subject }}: `));
}

export function tabButtons(
  model: ThreadTabs,
  open: (tab: MobileThreadTab) => void,
  showMenu: () => void,
  m: M,
) {
  const primary = [
    {
      key: "main",
      title: model.mainTab.title,
      selected: model.active === "main",
      icon: "bubble.left",
      onPress: () => open(model.mainTab),
    },
    {
      key: "side",
      title: [m(msg({ context: "side panel tab" })`Side`), model.tabs.length || null]
        .filter(Boolean)
        .join("  "),
      selected: model.active !== "main",
      icon: "sidebar.right",
      onPress: () => (model.resume ? open(model.resume) : showMenu()),
    },
  ] as const;
  // A newly pushed screen starts at scroll offset zero, including when opened from a link.
  const active = model.tabs.find((tab) => tab.key === model.active);
  const ordered = active ? [active, ...model.tabs.filter((tab) => tab !== active)] : model.tabs;
  const secondary = ordered.map((tab) => ({
    key: tab.key,
    selected: model.active === tab.key,
    title: tab.title,
    pending: tab.pending,
    icon:
      tab.target.kind === "chat"
        ? ("bubble.left" as const)
        : tab.target.kind === "terminal"
          ? ("terminal" as const)
          : tab.target.kind === "files"
            ? ("folder" as const)
            : tab.target.kind === "diff"
              ? ("arrow.left.arrow.right" as const)
              : ("doc" as const),
    onPress: () => open(tab),
  }));
  return { primary, secondary };
}
