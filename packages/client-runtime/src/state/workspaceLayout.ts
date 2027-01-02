import * as Schema from "effect/Schema";

const Group = Schema.Struct({
  id: Schema.String,
  tabs: Schema.Array(Schema.String),
  active: Schema.String,
});
export type Group = typeof Group.Type;
export type Pane =
  | Group
  | {
      readonly id: string;
      readonly vertical: boolean;
      readonly ratio: number;
      readonly first: Pane;
      readonly second: Pane;
    };
const positiveSize = Schema.Finite.check(Schema.isGreaterThan(0));
const PaneSchema: Schema.Codec<Pane, Pane> = Schema.Union([
  Group,
  Schema.Struct({
    id: Schema.String,
    vertical: Schema.Boolean,
    ratio: positiveSize.check(Schema.isLessThan(1)),
    first: Schema.suspend(() => PaneSchema),
    second: Schema.suspend(() => PaneSchema),
  }),
]);
export const LayoutSchema = Schema.Struct({
  main: PaneSchema,
  right: PaneSchema,
  bottom: PaneSchema,
  explorer: Schema.Boolean,
  rightOpen: Schema.Boolean,
  bottomOpen: Schema.Boolean,
  width: positiveSize,
  height: positiveSize,
  left: positiveSize,
  pinned: Schema.Array(Schema.String),
});
export type Layout = typeof LayoutSchema.Type;
export const docks = ["main", "right", "bottom"] as const;
export type Dock = (typeof docks)[number];
export type Edge = "left" | "right" | "top" | "bottom";
export function group(id: string, tabs: readonly string[] = []): Group {
  return { id, tabs, active: tabs[0] ?? "" };
}
export const initialLayout: Layout = {
  main: group("main"),
  right: group("right"),
  bottom: group("bottom"),
  explorer: true,
  rightOpen: true,
  bottomOpen: false,
  width: 360,
  height: 210,
  left: 228,
  pinned: ["files", "search", "diff", "pull-requests", "preview", "canvas"],
};
export function groups(node: Pane): Group[] {
  return "tabs" in node ? [node] : [...groups(node.first), ...groups(node.second)];
}
export function allGroups(layout: Layout) {
  return docks.flatMap((key) => groups(layout[key]));
}
export function owner(layout: Layout, id: string) {
  return allGroups(layout).find((g) => g.tabs.includes(id));
}
export function dockOf(layout: Layout, id: string) {
  return docks.find((key) => groups(layout[key]).some((g) => g.id === id)) ?? "main";
}
export function span(node: Pane, vertical: boolean): number {
  if ("tabs" in node) return 1;
  const a = span(node.first, vertical),
    b = span(node.second, vertical);
  return node.vertical === vertical ? a + b : Math.max(a, b);
}
function mapPane(node: Pane, update: (g: Group) => Pane): Pane {
  if ("tabs" in node) return update(node);
  const first = mapPane(node.first, update),
    second = mapPane(node.second, update);
  if ("tabs" in first && !first.tabs.length) return second;
  if ("tabs" in second && !second.tabs.length) return first;
  return first === node.first && second === node.second ? node : { ...node, first, second };
}
export function resizePane(node: Pane, id: string, ratio: number): Pane {
  if ("tabs" in node || !(ratio > 0 && ratio < 1)) return node;
  if (node.id === id) return { ...node, ratio };
  return {
    ...node,
    first: resizePane(node.first, id, ratio),
    second: resizePane(node.second, id, ratio),
  };
}
function mapLayout(layout: Layout, fn: (g: Group) => Pane) {
  const next = { ...layout };
  for (const dock of docks) next[dock] = mapPane(layout[dock], fn);
  return docks.every((dock) => layout[dock] === next[dock]) ? layout : next;
}
function filterGroup(g: Group, keep: (id: string) => boolean) {
  const tabs = g.tabs.filter(keep);
  if (tabs.length === g.tabs.length) return g;
  return {
    ...g,
    tabs,
    active: tabs.includes(g.active)
      ? g.active
      : (tabs[Math.max(0, g.tabs.indexOf(g.active) - 1)] ?? tabs.at(-1) ?? ""),
  };
}
export function retain(layout: Layout, valid: ReadonlySet<string>) {
  return mapLayout(layout, (g) => filterGroup(g, (id) => valid.has(id)));
}
export function place(
  layout: Layout,
  id: string,
  target: string,
  edge?: Edge,
  before?: string,
): Layout {
  const dest = allGroups(layout).find((g) => g.id === target) ?? groups(layout.main)[0]!;
  const dock = dockOf(layout, dest.id);
  if (before === id) return layout;
  let serial = 0;
  const ids = new Set(docks.flatMap((key) => nodeIds(layout[key])));
  function nextId() {
    while (ids.has(String(++serial))) continue;
    return String(serial);
  }
  const next = mapLayout(layout, (g) => {
    const rest = filterGroup(g, (t) => t !== id);
    if (g !== dest) return rest;
    if (edge && rest.tabs.length) {
      const added = group(nextId(), [id]);
      const first = edge === "left" || edge === "top";
      return {
        id: nextId(),
        vertical: edge === "top" || edge === "bottom",
        ratio: 0.5,
        first: first ? added : rest,
        second: first ? rest : added,
      };
    }
    const tabs = [...rest.tabs];
    const index = before ? tabs.indexOf(before) : -1;
    tabs.splice(index < 0 ? tabs.length : index, 0, id);
    return { ...g, tabs, active: id };
  });
  return revealDock(next, dock);
}
function revealDock(layout: Layout, dock: Dock): Layout {
  if (dock === "right") return { ...layout, rightOpen: true };
  if (dock === "bottom") return { ...layout, bottomOpen: true };
  return layout;
}
export function activate(layout: Layout, id: string): Layout {
  const target = owner(layout, id);
  if (!target) return layout;
  const dock = dockOf(layout, target.id);
  const next = mapLayout(layout, (g) => (g === target ? { ...g, active: id } : g));
  return revealDock(next, dock);
}
function nodeIds(node: Pane): string[] {
  return "tabs" in node ? [node.id] : [node.id, ...nodeIds(node.first), ...nodeIds(node.second)];
}
export function prune(layout: Layout): Layout {
  return {
    ...layout,
    rightOpen: layout.rightOpen && groups(layout.right).some((g) => g.tabs.length),
    bottomOpen: layout.bottomOpen && groups(layout.bottom).some((g) => g.tabs.length),
  };
}
export function merge(layout: Layout, dock: Dock, active: string): Layout {
  const leaves = groups(layout[dock]);
  return { ...layout, [dock]: { id: leaves[0]!.id, tabs: leaves.flatMap((g) => g.tabs), active } };
}

export function removeTab(layout: Layout, id: string) {
  return prune(mapLayout(layout, (g) => filterGroup(g, (t) => t !== id)));
}

/** Tools may open from an agent or a chat. Closed chats remain in history. */
export function reconcileLayout(
  layout: Layout,
  tools: readonly string[],
  chats: Iterable<string>,
  target: string,
) {
  const valid = new Set([...tools, ...chats]);
  const retained = retain(layout, valid);
  let next = retained === layout ? layout : prune(retained);
  const placed = new Set(allGroups(next).flatMap((g) => g.tabs));
  for (const id of tools) {
    if (placed.has(id)) continue;
    const destination = id.startsWith("terminal:") ? groups(next.bottom)[0]!.id : target;
    next = place(next, id, destination);
  }
  return next;
}
