import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

export function FileSplit({
  visible,
  keepMounted,
  reference,
  children,
}: {
  visible: boolean;
  keepMounted: boolean;
  reference: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const active = Boolean(reference);
  const [stacked, setStacked] = useState(false);
  const [saved, persist] = useLocalStorage(
    stacked ? "sanucode.reference.height" : "sanucode.reference.width",
    45,
    Schema.Finite,
  );
  const drag = useRef<{
    id: number;
    initial: number;
    offset: number;
    stacked: boolean;
    latest: number;
  } | null>(null);
  const clamp = (value: number) => Math.min(70, Math.max(30, value));
  const size = clamp(saved);
  return (
    <div
      ref={(host) => {
        if (!host || !active) return;
        const measure = () => {
          if (host.clientWidth > 0) setStacked(host.clientWidth < 640);
        };
        measure();
        return observeResize(host, measure);
      }}
      className={cn(
        "min-h-0 min-w-0 flex-1 overflow-hidden",
        visible
          ? "flex"
          : keepMounted
            ? "pointer-events-none invisible absolute inset-0 flex"
            : "hidden",
        stacked && "flex-col",
      )}
    >
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
          keepMounted && "relative",
        )}
      >
        {children}
      </div>
      {reference ? (
        <aside
          data-file-reference=""
          aria-label={gt`Reference file`}
          style={{ flexBasis: size + "%" }}
          className={cn(
            "relative flex min-h-0 min-w-0 shrink-0 border-border/60",
            stacked ? "border-t" : "border-l",
          )}
        >
          <div
            role="separator"
            tabIndex={0}
            aria-label={gt`Resize reference`}
            aria-orientation={stacked ? "horizontal" : "vertical"}
            aria-valuemin={30}
            aria-valuemax={70}
            aria-valuenow={Math.round(size)}
            className={cn(
              "absolute z-40 touch-none select-none hover:bg-primary/20 focus-visible:bg-primary/30 active:bg-primary/20",
              stacked
                ? "inset-x-0 -top-0.5 h-1 cursor-row-resize"
                : "inset-y-0 -left-0.5 w-1 cursor-col-resize",
            )}
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = {
                id: event.pointerId,
                stacked,
                latest: size,
                initial: size,
                offset: stacked ? event.clientY : event.clientX,
              };
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              const pane = event.currentTarget.parentElement;
              const host = pane?.parentElement;
              if (!start || start.id !== event.pointerId || !host || !pane) return;
              if (start.stacked !== stacked) return;
              const extent = stacked ? host.clientHeight : host.clientWidth;
              if (!extent) return;
              const delta = (stacked ? event.clientY : event.clientX) - start.offset;
              start.latest = clamp(start.initial - (100 * delta) / extent);
              pane.style.flexBasis = start.latest + "%";
            }}
            onLostPointerCapture={(event) => {
              const start = drag.current;
              if (start?.id !== event.pointerId) return;
              drag.current = null;
              if (start.stacked === stacked && start.latest !== start.initial)
                persist(start.latest);
            }}
            onDoubleClick={() => persist(45)}
            onKeyDown={(event) => {
              if (event.metaKey || event.ctrlKey || event.altKey) return;
              if (event.key === (stacked ? "ArrowUp" : "ArrowLeft")) persist(clamp(size + 5));
              else if (event.key === (stacked ? "ArrowDown" : "ArrowRight"))
                persist(clamp(size - 5));
              else if (event.key === "Enter") persist(45);
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
          />
          {reference}
        </aside>
      ) : null}
    </div>
  );
}
