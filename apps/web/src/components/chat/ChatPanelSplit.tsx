import { useGT } from "gt-react";
import { type ComponentProps, createContext, type CSSProperties, type ReactNode, use } from "react";
import {
  type PreviewPanelInlineSize,
  usePreviewPanelInlineSize,
} from "~/hooks/usePreviewPanelInlineSize";
import { RESIZABLE_WIDTH_PROPERTY } from "~/hooks/useResizableWidth";
import { cn } from "~/lib/utils";
import { RightPanelResizeHandle } from "../preview/RightPanelResizeHandle";

const SecondaryWidthContext = createContext<PreviewPanelInlineSize | null>(null);

/**
 * Holds the width of the secondary column, whichever of the chat and the panel that is, so it
 * stays put when they swap. A drag changes it often, so it lives here rather than in ChatView.
 */
export function ChatPanelSplit(props: {
  readonly container: HTMLElement | null;
  readonly widthStorageKey: string | undefined;
  readonly children: ReactNode;
}) {
  const size = usePreviewPanelInlineSize({
    container: props.container,
    widthStorageKey: props.widthStorageKey,
  });
  return <SecondaryWidthContext value={size}>{props.children}</SecondaryWidthContext>;
}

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
        secondary && "shrink-0 border-l border-border",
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
