import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { useLocalStorage } from "~/hooks/useLocalStorage";

const Layout = Schema.Struct({
  tabs: Schema.Array(Schema.String),
  active: Schema.NullOr(Schema.String),
  secondary: Schema.NullOr(Schema.String),
  explorer: Schema.Boolean,
  agent: Schema.Boolean,
});
export type Layout = typeof Layout.Type;
const initial: Layout = { tabs: [], active: null, secondary: null, explorer: true, agent: false };

export function workspaceKey(environmentId: string, cwd: string) {
  return "sanu.workspace." + JSON.stringify([environmentId, cwd]);
}

export function openTab(layout: Layout, path: string): Layout {
  return {
    ...layout,
    tabs: layout.tabs.includes(path) ? layout.tabs : [...layout.tabs, path],
    secondary: path === layout.secondary ? layout.active : layout.secondary,
    active: path,
  };
}

export function closeTab(layout: Layout, path: string): Layout {
  const tabs = layout.tabs.filter((item) => item !== path);
  const active =
    layout.active === path
      ? (tabs.findLast((item) => item !== layout.secondary) ?? tabs[0] ?? null)
      : layout.active;
  return {
    ...layout,
    tabs,
    active,
    secondary: layout.secondary === path || layout.secondary === active ? null : layout.secondary,
  };
}

const chatView = { enabled: false, focus: false, includeFile: true };
type ThreadView = typeof chatView;

export const useWorkspaceMode = create<{
  views: ReadonlyMap<string, ThreadView>;
  mounted: {
    threadKey: string;
    open: (path: string, line: number | null) => void;
    exitFocus: (() => void) | null;
    explorerVisible: boolean;
    toggleExplorer: () => void;
    toggleAgent: () => void;
  } | null;
  reference: { key: string; file: File } | null;
}>(() => ({ views: new Map(), mounted: null, reference: null }));

export function useThreadView(threadKey: string | null) {
  return useWorkspaceMode((state) =>
    threadKey === null ? chatView : (state.views.get(threadKey) ?? chatView),
  );
}

export function updateThreadView(threadKey: string, change: Partial<ThreadView>) {
  useWorkspaceMode.setState((state) => {
    const current = state.views.get(threadKey) ?? chatView;
    const next = { ...current, ...change };
    if (!next.enabled) next.focus = false;
    const views = new Map(state.views);
    if (!next.enabled && next.includeFile) views.delete(threadKey);
    else views.set(threadKey, next);
    return { views };
  });
}

export function moveDraftView(from: ScopedThreadRef | undefined, to: ScopedThreadRef | undefined) {
  if (!from || !to || (from.environmentId === to.environmentId && from.threadId === to.threadId))
    return;
  const previous = scopedThreadKey(scopeThreadRef(from.environmentId, from.threadId));
  const destination = scopedThreadKey(scopeThreadRef(to.environmentId, to.threadId));
  useWorkspaceMode.setState((state) => {
    const view = state.views.get(previous);
    if (!view) return state;
    const views = new Map(state.views);
    views.delete(previous);
    views.set(destination, view);
    return { views };
  });
}

export function useWorkspaceLayout(key: string) {
  const [layout, update] = useLocalStorage(key, initial, Layout);
  return { layout, update };
}
