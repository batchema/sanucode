import { useGT } from "gt-react";
import { type ComponentProps, createContext, type CSSProperties, type ReactNode, use } from "react";
import {
  type PreviewPanelInlineSize,
  SIBLING_COLUMN_MIN_WIDTH,
  usePreviewPanelInlineSize,
} from "~/hooks/usePreviewPanelInlineSize";
import { RESIZABLE_WIDTH_PROPERTY } from "~/hooks/useResizableWidth";
import { cn } from "~/lib/utils";
import { RightPanelResizeHandle } from "../preview/RightPanelResizeHandle";

const SecondaryWidthContext = createContext<PreviewPanelInlineSize | null>(null);
const SidePanelWidthContext = createContext<PreviewPanelInlineSize | null>(null);

/**
 * Holds the width of the secondary column, whichever of the chat and the panel that is, so it
 * stays put when they swap. A drag changes it often, so it lives here rather than in ChatView.
 */
export function ChatPanelSplit(props: {
  readonly container: HTMLElement | null;
  readonly widthStorageKey: string | undefined;
  /** A workspace's side panel is open beside the chat, at its own width. */
  readonly sidePanelOpen: boolean;
  readonly children: ReactNode;
}) {
  // The side panel leaves the chat at least its minimum; growing past that takes from the chat.
  const sidePanel = usePreviewPanelInlineSize({
    container: props.container,
    widthStorageKey: props.widthStorageKey
      ? `${props.widthStorageKey}:side`
      : SIDE_PANEL_WIDTH_STORAGE_KEY,
    defaultWidth: SIDE_PANEL_DEFAULT_WIDTH,
    minWidth: SIDE_PANEL_MIN_WIDTH,
    reservedWidth: SIBLING_COLUMN_MIN_WIDTH,
  });
  const size = usePreviewPanelInlineSize({
    container: props.container,
    widthStorageKey: props.widthStorageKey,
    reservedWidth: props.sidePanelOpen ? sidePanel.width : 0,
  });
  return (
    <SecondaryWidthContext value={size}>
      <SidePanelWidthContext value={sidePanel}>{props.children}</SidePanelWidthContext>
    </SecondaryWidthContext>
  );
}

const SIDE_PANEL_WIDTH_STORAGE_KEY = "t3code:workspace-side-panel-width";
const SIDE_PANEL_DEFAULT_WIDTH = 440;
const SIDE_PANEL_MIN_WIDTH = 320;

export function useSecondaryWidth(): PreviewPanelInlineSize {
  const size = use(SecondaryWidthContext);
  if (size === null) throw new Error("useSecondaryWidth needs a ChatPanelSplit");
  return size;
}

export function ChatColumn({
  secondary,
  className,
  style,
  children,
  ...props
}: ComponentProps<"div"> & { readonly secondary: boolean }) {
  const gt = useGT();
  const { width, handlers } = useSecondaryWidth();
  return (
    <div
      {...props}
      data-chat-column={secondary ? "secondary" : "primary"}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col overflow-x-hidden",
        // It gives way to a side chat before the panel's documents do.
        secondary && "min-w-90 border-l border-border",
        className,
      )}
      style={
        {
          ...style,
          ...(secondary
            ? {
                [RESIZABLE_WIDTH_PROPERTY]: `${width}px`,
                width: `var(${RESIZABLE_WIDTH_PROPERTY})`,
              }
            : {}),
        } as CSSProperties
      }
    >
      {secondary ? <RightPanelResizeHandle handlers={handlers} label={gt`Resize chat`} /> : null}
      {children}
    </div>
  );
}

/** A workspace's side panel width, beside its chat. */
export function useSidePanelWidth(): PreviewPanelInlineSize {
  const size = use(SidePanelWidthContext);
  if (size === null) throw new Error("useSidePanelWidth needs a ChatPanelSplit");
  return size;
}
