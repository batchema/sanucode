import type { Layout } from "@t3tools/client-runtime/state/workspace-layout";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  Bot,
  Ellipsis,
  Files,
  GitBranch,
  Globe,
  MessageSquare,
  Search,
  Settings,
  Shapes,
  Smartphone,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { readLocalApi } from "../../localApi";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger, MenuSeparator } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const icons: Record<string, LucideIcon> = {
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

export function WorkRail({
  layout,
  update,
  available,
  labels,
  rail,
  active,
}: {
  layout: Layout;
  update: (change: (layout: Layout) => Layout) => void;
  available: readonly string[];
  labels: Record<string, string>;
  rail: (key: string) => void;
  active: (key: string) => boolean;
}) {
  const gt = useGT();
  const router = useRouter();
  const pin = (kind: string) =>
    update((l) => ({
      ...l,
      pinned: l.pinned.includes(kind) ? l.pinned.filter((k) => k !== kind) : [...l.pinned, kind],
    }));
  return (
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
                  aria-pressed={active(key)}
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
  );
}
