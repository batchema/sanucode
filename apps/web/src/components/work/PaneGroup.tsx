import {
  type Dock,
  type Edge,
  type Group,
  type Layout,
  type Pane,
  docks,
  groups,
  merge,
  place,
  prune,
  resizePane,
  span,
} from "@t3tools/client-runtime/state/workspace-layout";
import { useGT } from "gt-react";
import {
  Columns2,
  Ellipsis,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Plus,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  type ReactNode,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
  useState,
  useLayoutEffect,
  useRef,
} from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { observeResize } from "../../lib/observeResize";
import { readLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type Update = (f: (l: Layout) => Layout) => void;
export interface Tool {
  key?: string;
  label: string;
  icon: LucideIcon;
  open: () => void;
}
interface Props {
  node: Pane;
  dock: Dock;
  layout: Layout;
  update: Update;
  zoom: string | null;
  maximize: (group: string | null) => void;
  title: (id: string) => string;
  icon: (id: string) => LucideIcon;
  tools: (target: string) => Tool[];
  select: (g: Group, id: string) => void;
  close: (id: string) => void;
  content: (g: Group) => ReactNode;
  focus: (g: Group) => void;
}
const dropZone = {
  left: "inset-y-0 left-0 right-1/2",
  right: "inset-y-0 left-1/2 right-0",
  top: "inset-x-0 top-0 bottom-1/2",
  bottom: "inset-x-0 top-1/2 bottom-0",
};
const tabType = "application/x-sanu-work-tab";

export function Divider({
  vertical = false,
  reverse = false,
  save,
}: {
  vertical?: boolean;
  reverse?: boolean;
  save: (pixels: number, total: number) => void;
}) {
  const gt = useGT();
  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const handle = e.currentTarget;
    const panel = reverse ? handle.nextElementSibling : handle.previousElementSibling;
    const parent = handle.parentElement;
    if (!(panel instanceof HTMLElement) || !parent) return;
    const dimension = vertical ? "height" : "width";
    const axis = vertical ? "clientY" : "clientX";
    const initial = panel.getBoundingClientRect()[dimension],
      origin = e[axis],
      basis = panel.style.flexBasis;
    handle.setPointerCapture(e.pointerId);
    let frame: number | undefined;
    let pixels = initial;
    const apply = () => {
      panel.style.flexBasis = pixels + "px";
      frame = undefined;
    };
    handle.onpointermove = (event) => {
      pixels = Math.max(0, initial + (event[axis] - origin) * (reverse ? -1 : 1));
      if (frame === undefined) frame = requestAnimationFrame(apply);
    };
    handle.onlostpointercapture = () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
        apply();
      }
      const size = panel.getBoundingClientRect()[dimension];
      const total = parent.getBoundingClientRect()[dimension];
      panel.style.flexBasis = basis;
      handle.onpointermove = null;
      handle.onlostpointercapture = null;
      if (size > 0 && total > 0) save(size, total);
    };
  }
  return (
    <div
      role="separator"
      aria-label={gt`Resize panel`}
      aria-orientation={vertical ? "horizontal" : "vertical"}
      onPointerDown={start}
      className={`relative z-10 shrink-0 touch-none bg-border after:absolute after:-inset-0.5 hover:after:bg-primary/60 active:after:bg-primary ${vertical ? "h-px cursor-row-resize" : "w-px cursor-col-resize"}`}
    />
  );
}

export function ToolMenu({
  items,
  title,
  icon: Icon = Plus,
}: {
  items: Tool[];
  title: string;
  icon?: LucideIcon;
}) {
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost-muted" size="icon-xs" aria-label={title} title={title} />}
      >
        <Icon className="size-4" />
      </MenuTrigger>
      <MenuPopup align="end">
        {items.map(({ key, label, icon: Glyph, open }) => (
          <MenuItem key={key ?? label} onClick={open}>
            <Glyph />
            {label}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function PaneGroup(props: Props) {
  const { node, dock, update, zoom } = props;
  if ("tabs" in node) return <Leaf {...props} group={node} />;
  const vertical = node.vertical;
  const size = vertical ? 120 : 360;
  const first = size * span(node.first, vertical),
    second = size * span(node.second, vertical);
  const min = vertical ? "minHeight" : "minWidth";
  const showFirst = !zoom || groups(node.first).some((g) => g.id === zoom);
  const showSecond = !zoom || groups(node.second).some((g) => g.id === zoom);
  return (
    <div className={`flex min-w-0 min-h-0 flex-1 ${vertical ? "flex-col" : ""}`}>
      <div
        className={showFirst ? `flex min-w-0 min-h-0 ${zoom ? "flex-1" : "shrink-0"}` : "hidden"}
        style={
          zoom
            ? undefined
            : {
                flexBasis: node.ratio * 100 + "%",
                [min]: first,
                [vertical ? "maxHeight" : "maxWidth"]: `calc(100% - ${second + 1}px)`,
              }
        }
      >
        <PaneGroup {...props} node={node.first} />
      </div>
      {!zoom && (
        <Divider
          vertical={vertical}
          save={(n, total) => {
            update((l) => ({ ...l, [dock]: resizePane(l[dock], node.id, n / total) }));
          }}
        />
      )}
      <div
        className={showSecond ? "flex min-w-0 min-h-0 flex-1" : "hidden"}
        style={zoom ? undefined : { [min]: second }}
      >
        <PaneGroup {...props} node={node.second} />
      </div>
    </div>
  );
}

function Leaf(props: Props & { group: Group }) {
  const gt = useGT();
  const { group: g, dock, layout, update, zoom, maximize, close, select, focus, title } = props;
  const [hint, setHint] = useState<{ edge?: Edge; before?: string } | null>(null);
  const move = (id: string, target: string, edge?: Edge, before?: string) => {
    maximize(null);
    update((l) => prune(place(l, id, target, edge, before)));
  };
  const edges = {
    left: gt`Split left`,
    right: gt`Split right`,
    top: gt`Split up`,
    bottom: gt`Split down`,
  };
  const actions = (id: string): Tool[] => {
    const result: Tool[] = [];
    if (g.tabs.length > 1)
      for (const edge of Object.keys(edges) as Edge[])
        result.push({ label: edges[edge], icon: Columns2, open: () => move(id, g.id, edge) });
    for (const region of docks)
      for (const dest of groups(layout[region])) {
        if (g.id === dest.id) continue;
        const label =
          groups(layout[region]).length > 1
            ? gt`Move to ${{ name: title(dest.active) }}`
            : region === "main"
              ? gt`Move to editor`
              : region === "right"
                ? gt`Move to right sidebar`
                : gt`Move to bottom panel`;
        result.push({ key: dest.id, label, icon: Columns2, open: () => move(id, dest.id) });
      }
    if (groups(layout[dock]).length > 1)
      result.push({
        label: gt`Merge all tabs`,
        icon: Minimize2,
        open: () => {
          maximize(null);
          update((l) => merge(l, dock, id));
        },
      });
    result.push({ label: gt`Close tab`, icon: X, open: () => close(id) });
    return result;
  };
  async function context(event: MouseEvent, id: string) {
    event.preventDefault();
    const items = actions(id);
    const index = await readLocalApi()?.contextMenu.show(
      items.map(({ label }, i) => ({ label, id: String(i) })),
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (index != null) items[Number(index)]?.open();
  }
  function over(e: DragEvent<HTMLElement>) {
    if (!e.dataTransfer.types.includes(tabType)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const node = e.target as HTMLElement;
    let next: typeof hint = {};
    if (node.closest("[data-work-strip]")) {
      const tab = node.closest<HTMLElement>("[data-work-tab]");
      if (tab) {
        const b = tab.getBoundingClientRect();
        const before =
          e.clientX < b.left + b.width / 2
            ? tab.dataset.workTab
            : (tab.nextElementSibling as HTMLElement | null)?.dataset.workTab;
        if (before) next = { before };
      }
    } else {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width,
        y = (e.clientY - rect.top) / rect.height;
      const edge =
        x < 0.22 ? "left" : x > 0.78 ? "right" : y < 0.25 ? "top" : y > 0.75 ? "bottom" : null;
      if (edge) next = { edge };
    }
    if (!hint || hint.edge !== next.edge || hint.before !== next.before) setHint(next);
  }
  const strip = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the selected tab when a group overflows or resizes
  useLayoutEffect(() => {
    const list = strip.current;
    if (!list) return;
    const tab = list.querySelector<HTMLElement>(`[data-work-tab="${CSS.escape(g.active)}"]`);
    if (!tab) return;
    const reveal = () => {
      if (list.scrollWidth <= list.clientWidth) return;
      const bounds = list.getBoundingClientRect(),
        item = tab.getBoundingClientRect();
      if (item.left < bounds.left) list.scrollLeft += item.left - bounds.left;
      else if (item.right > bounds.right) list.scrollLeft += item.right - bounds.right;
    };
    reveal();
    // Keep layout reads out of the shared observer's synchronous React flush.
    let frame: number | undefined;
    const stop = observeResize(list, () => {
      if (frame === undefined)
        frame = requestAnimationFrame(() => {
          frame = undefined;
          reveal();
        });
    });
    return () => {
      stop();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [g.active]);
  const hide = dock === "right" ? gt`Hide right sidebar` : gt`Hide bottom panel`;
  const expand = zoom ? gt`Restore layout` : gt`Maximize group`;
  return (
    <section
      data-work-group={g.id}
      onPointerDownCapture={() => focus(g)}
      onFocusCapture={() => focus(g)}
      onDragOver={over}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHint(null);
      }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(tabType);
        if (!id) return;
        e.preventDefault();
        setHint(null);
        move(id, g.id, hint?.edge, hint?.before);
      }}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <div
        data-work-strip=""
        className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border bg-muted/25 pe-1"
      >
        <div
          role="tablist"
          ref={strip}
          className="flex min-w-0 flex-1 self-stretch overflow-x-auto [scrollbar-width:none]"
        >
          {g.tabs.map((id) => {
            const Icon = props.icon(id);
            const active = g.active === id;
            return (
              <div
                key={id}
                data-work-tab={id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData(tabType, id);
                }}
                onContextMenu={(e) => void context(e, id)}
                onAuxClick={(e) => {
                  if (e.button === 1) close(id);
                }}
                className={`group/tab flex min-w-20 max-w-52 items-center gap-1 border-e border-border pe-1 ${hint?.before === id ? "border-s-2 border-s-primary" : ""} ${active ? "bg-background text-foreground relative before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-primary" : "text-muted-foreground hover:bg-muted"}`}
              >
                <SharedTooltipTrigger
                  side="bottom"
                  label={title(id)}
                  render={
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className="flex h-full min-w-0 items-center gap-1.5 ps-2.5 text-xs"
                      onClick={() => select(g, id)}
                      onKeyDown={(e) => {
                        if (e.key === "Delete") close(id);
                      }}
                    />
                  }
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="truncate" dir="auto">
                    {title(id)}
                  </span>
                </SharedTooltipTrigger>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={gt`Close ${{ name: title(id) }}`}
                  onClick={() => close(id)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            );
          })}
        </div>
        <ToolMenu items={props.tools(g.id)} title={gt`Open in this group`} />
        {g.tabs.length > 1 && (
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={edges.right}
            title={edges.right}
            onClick={() => move(g.active, g.id, "right")}
          >
            <Columns2 />
          </Button>
        )}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={expand}
          title={expand}
          onClick={() => maximize(zoom ? null : g.id)}
        >
          {zoom ? <Minimize2 /> : <Maximize2 />}
        </Button>
        {g.active && <ToolMenu items={actions(g.active)} title={gt`Tab actions`} icon={Ellipsis} />}
        {!zoom && dock !== "main" && groups(layout[dock]).at(-1)?.id === g.id && (
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={hide}
            title={hide}
            onClick={() =>
              update((l) => ({ ...l, [dock === "right" ? "rightOpen" : "bottomOpen"]: false }))
            }
          >
            {dock === "right" ? <PanelRightClose /> : <X />}
          </Button>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {props.content(g)}
      </div>
      {hint && !hint.before && (
        <div
          className={`pointer-events-none absolute z-50 rounded border border-primary bg-primary/15 ${hint.edge ? dropZone[hint.edge] : "inset-0"}`}
        />
      )}
    </section>
  );
}
