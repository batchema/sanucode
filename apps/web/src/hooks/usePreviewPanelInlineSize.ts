import { useState } from "react";

import { type ResizableWidthHandlers, useResizableWidth } from "./useResizableWidth";
import { observeResize } from "../lib/observeResize";

export interface PreviewPanelInlineSize {
  readonly width: number;
  readonly handlers: ResizableWidthHandlers;
  /** Ref-callback body for the panel host: measures the row the panel shares. */
  readonly observeRow: (host: HTMLElement) => () => void;
}

const PREVIEW_PANEL_WIDTH_STORAGE_KEY = "t3code:preview-panel-width";
const PREVIEW_PANEL_MIN_WIDTH = 360;
const PREVIEW_PANEL_MAX_WIDTH_FRACTION = 0.7;
/** Below this, the sibling chat column's composer overflows. */
export const SIBLING_COLUMN_MIN_WIDTH = 360;
const PREVIEW_PANEL_DEFAULT_WIDTH = 540;

export function usePreviewPanelInlineSize(
  options: {
    readonly enabled?: boolean | undefined;
    readonly widthStorageKey?: string | undefined;
    readonly defaultWidth?: number | undefined;
    readonly minWidth?: number | undefined;
    /** Row width another fixed column already takes, such as a workspace's side chat. */
    readonly reservedWidth?: number | undefined;
    readonly container?: HTMLElement | null | undefined;
  } = {},
): PreviewPanelInlineSize {
  const enabled = options.enabled ?? true;
  const container = options.container;
  const minWidth = options.minWidth ?? PREVIEW_PANEL_MIN_WIDTH;
  const [caps, setCaps] = useState(() =>
    getPreviewPanelCaps(typeof window === "undefined" ? 1280 : window.innerWidth),
  );
  // Keep max >= min; an inverted clamp would overwrite the saved width on drag end.
  const maxWidth = Math.max(
    minWidth,
    Math.min(caps.viewport, caps.row - (options.reservedWidth ?? 0)),
  );
  const { width, handlers } = useResizableWidth({
    storageKey: options.widthStorageKey ?? PREVIEW_PANEL_WIDTH_STORAGE_KEY,
    defaultWidth: options.defaultWidth ?? PREVIEW_PANEL_DEFAULT_WIDTH,
    minWidth,
    maxWidth,
    edge: "left",
  });
  const observeRow = (host: HTMLElement) => {
    const row = container ?? (enabled ? host.parentElement : null) ?? null;
    // The panel's own window: a thread pop-out has its own width.
    const view = host.ownerDocument.defaultView ?? window;
    // Only the derived caps are stored: the row resizes every frame of a sidebar
    // drag, but unchanged caps skip re-rendering the owner.
    let rowWidth: number | undefined;
    const updateMaxWidth = () => {
      const next = getPreviewPanelCaps(view.innerWidth, rowWidth);
      setCaps((current) =>
        current.viewport === next.viewport && current.row === next.row ? current : next,
      );
    };
    let frame = 0;
    const onResize = () => {
      if (frame !== 0) return;
      frame = view.requestAnimationFrame(() => {
        frame = 0;
        updateMaxWidth();
      });
    };
    view.addEventListener("resize", onResize);
    // The first observation is flushed before paint, so the width is clamped without an
    // over-wide flash and without forcing layout from the ref callback (a row clientWidth read).
    let stopObserving: (() => void) | undefined;
    if (row) {
      stopObserving = observeResize(row, (entries) => {
        const entry = entries.at(-1);
        if (!entry) return;
        rowWidth = entry.contentRect.width;
        updateMaxWidth();
      });
    } else {
      updateMaxWidth();
    }
    return () => {
      view.removeEventListener("resize", onResize);
      if (frame !== 0) view.cancelAnimationFrame(frame);
      stopObserving?.();
    };
  };
  return { width, handlers, observeRow };
}

function getPreviewPanelCaps(
  viewportWidth: number,
  containerWidth?: number,
): { readonly viewport: number; readonly row: number } {
  return {
    viewport: Math.floor(viewportWidth * PREVIEW_PANEL_MAX_WIDTH_FRACTION),
    row:
      containerWidth === undefined
        ? Infinity
        : Math.floor(containerWidth) - SIBLING_COLUMN_MIN_WIDTH,
  };
}
