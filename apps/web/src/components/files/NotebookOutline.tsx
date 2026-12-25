import { useGT } from "gt-react";
import { BookmarkIcon, CodeIcon, FileTextIcon, ListTreeIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Command, CommandInput, CommandItem, CommandList } from "~/components/ui/command";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { fnv1a32 } from "~/lib/diffRendering";
import { cn } from "~/lib/utils";
import type { NotebookCell } from "./officePreviewProtocol";

export function notebookCellKeys(cells: readonly NotebookCell[]) {
  const seen = new Map<string, number>();
  return cells.map((cell) => {
    const id = cell.id || cell.colabId;
    const key = id ? "id:" + id.slice(0, 128) : cell.kind + ":" + fnv1a32(cell.source);
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    return key + ":" + occurrence;
  });
}

function outlineRows(cells: readonly NotebookCell[], bookmarks: Set<number>, query: string) {
  const search = query.trim().toLowerCase();
  const target = /^#?\d+$/.test(search) ? Number(search.replace("#", "")) : null;
  const rows = cells.flatMap((cell, index) => {
    const source = cell.source.trim();
    const heading = cell.kind === "markdown" ? /^(#{1,6})[ \t]+(.+)/.exec(source) : null;
    if (target !== null && index + 1 !== target) return [];
    const pinned = bookmarks.has(index);
    const at = search && target === null ? source.toLowerCase().indexOf(search) : 0;
    if (at < 0 && target === null) return [];
    const from = at > 0 ? Math.max(source.lastIndexOf("\n", at - 1) + 1, at - 32) : 0;
    const label = (
      from ? source.slice(from, from + 160) : (heading?.[2] ?? source.slice(0, 160))
    ).split("\n")[0];
    return [{ index, pinned, label, level: heading?.[1]?.length ?? 0, code: cell.kind === "code" }];
  });
  if (search) return rows;
  const headings = rows.some((row) => row.level > 0);
  return [
    ...rows.filter((row) => row.pinned),
    ...rows.filter((row) => !row.pinned && (!headings || row.level > 0)),
  ];
}

export function NotebookOutline(props: {
  cells: readonly NotebookCell[];
  bookmarks: Set<number>;
  jump: (index: number) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rows = open ? outlineRows(props.cells, props.bookmarks, query) : [];
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery("");
      }}
    >
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        <ListTreeIcon />
        {gt`Outline`}
      </PopoverTrigger>
      <PopoverPopup width="lg" align="start" padding="none" aria-label={gt`Notebook outline`}>
        <Command
          mode="none"
          items={rows.map((row) => String(row.index))}
          value={query}
          onValueChange={setQuery}
        >
          <CommandInput
            placeholder={gt`Search cells or enter a number…`}
            aria-label={gt`Search cells`}
          />
          <div className="max-h-[min(24rem,50vh)] overflow-y-auto border-t">
            <CommandList>
              {rows.map((row) => (
                <CommandItem
                  key={row.index}
                  value={String(row.index)}
                  onClick={() => {
                    setOpen(false);
                    props.jump(row.index);
                  }}
                >
                  <span className="w-7 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                    {row.index + 1}
                  </span>
                  {row.pinned ? (
                    <BookmarkIcon className="size-3.5 fill-current text-primary" />
                  ) : row.code ? (
                    <CodeIcon className="size-3.5" />
                  ) : row.level === 0 ? (
                    <FileTextIcon className="size-3.5" />
                  ) : null}
                  <span
                    className={cn(
                      "truncate text-xs",
                      row.level > 0 && row.level <= 2 && "font-semibold",
                      !row.pinned && row.level >= 3 && "pl-4",
                      row.code && "font-mono",
                    )}
                  >
                    {row.label || gt`Empty cell`}
                  </span>
                </CommandItem>
              ))}
            </CommandList>
            {!rows.length ? (
              <p className="p-4 text-center text-sm text-muted-foreground">{gt`No matching cells`}</p>
            ) : null}
          </div>
        </Command>
      </PopoverPopup>
    </Popover>
  );
}
