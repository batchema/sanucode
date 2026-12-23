import type { ReactNode } from "react";
import { RightPanelSheet } from "../RightPanelSheet";
import { RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";
import { useSecondaryWidth } from "./ChatPanelSplit";

type ChatRightPanelProps = Omit<RightPanelTabsProps, "mode" | "inlineSize" | "maximized"> & {
  readonly sheet: boolean;
  readonly maximized: boolean;
  /** The wide column on the left, with the chat as the narrow one beside it. */
  readonly primary: boolean;
  /** Tab bar controls while primary, when the title bar's own controls sit over the chat. */
  readonly primaryControls: ReactNode;
  /** The terminal drawer while primary. Outside the panel, so its keys and focus are its own. */
  readonly footer: ReactNode;
  readonly sheetAnimationDurationMs: number;
  readonly onCloseSheet: () => void;
};

/** The panel, inline beside the chat column or as a sheet on narrow layouts. */
export function ChatRightPanel(props: ChatRightPanelProps) {
  const {
    sheet,
    primary,
    primaryControls,
    footer,
    sheetAnimationDurationMs,
    onCloseSheet,
    maximized,
    layoutControls,
    ...tabs
  } = props;
  const inlineSize = useSecondaryWidth();
  const besideChat = primary && !maximized;
  if (!sheet) {
    const leads = primary && tabs.open === true;
    return (
      <div
        className={leads ? "order-first flex min-h-0 min-w-0 flex-1 flex-col" : "contents"}
        data-primary-panel={leads ? "" : undefined}
      >
        <RightPanelTabs
          {...tabs}
          mode="inline"
          primary={besideChat}
          maximized={maximized || leads}
          inlineSize={inlineSize}
          layoutControls={besideChat ? primaryControls : undefined}
        />
        {footer}
      </div>
    );
  }
  return (
    <RightPanelSheet
      animationDurationMs={sheetAnimationDurationMs}
      open={tabs.open === true}
      onClose={onCloseSheet}
    >
      <RightPanelTabs
        {...tabs}
        mode="sheet"
        inlineSize={inlineSize}
        layoutControls={layoutControls}
      />
    </RightPanelSheet>
  );
}
