import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import * as Atom from "effect/reactivity/Atom";
import type { ReactNode } from "react";
import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import { type DesktopPreviewOverlay, previewStateAtom } from "../../previewStateStore";
import { type RightPanelSurface, surfaceOwnerRef } from "../../rightPanelStore";
import { RightPanelSheet } from "../RightPanelSheet";
import { RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";
import { useSecondaryWidth, useSidePanelWidth } from "./ChatPanelSplit";

type ChatRightPanelProps = Omit<
  RightPanelTabsProps,
  | "mode"
  | "inlineSize"
  | "maximized"
  | "previewSessions"
  | "desktopByTabId"
  | "previewRuntimeTabId"
  | "widthStorageKey"
> & {
  readonly threadRef: ScopedThreadRef;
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
  /** A workspace's side panel, sized on its own rather than as the secondary column. */
  readonly sideWidth?: boolean;
  /** Tab bar controls that replace `primaryControls`, as a workspace's main has. */
  readonly controls?: ReactNode;
  /** The user focused or pressed in this panel, so closing a tab acts on its strip. */
  readonly onEngage?: () => void;
};

interface PanelPreviewState {
  readonly sessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  readonly desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  readonly runtimeTabId: (tabId: string) => string;
}

// A workspace's browser tabs belong to its chats, each of which has its own preview state.
const panelPreviewStateAtom = Atom.family((ownerKeys: string) =>
  Atom.make((get): PanelPreviewState => {
    const owners = ownerKeys.split("\n").flatMap((key) => {
      const ref = parseScopedThreadKey(key);
      return ref === null ? [] : [{ ref, state: get(previewStateAtom(key)) }];
    });
    const [only] = owners;
    if (owners.length === 1 && only) {
      return {
        sessions: only.state.sessions,
        desktopByTabId: only.state.desktopByTabId,
        runtimeTabId: (tabId) => previewRuntimeTabId(only.ref, only.state.serverEpoch, tabId),
      };
    }
    const runtimeIds = new Map<string, string>();
    for (const { ref, state } of owners) {
      for (const tabId of Object.keys(state.sessions)) {
        runtimeIds.set(tabId, previewRuntimeTabId(ref, state.serverEpoch, tabId));
      }
    }
    return {
      sessions: Object.fromEntries(owners.flatMap(({ state }) => Object.entries(state.sessions))),
      desktopByTabId: Object.fromEntries(
        owners.flatMap(({ state }) => Object.entries(state.desktopByTabId)),
      ),
      runtimeTabId: (tabId) =>
        runtimeIds.get(tabId) ??
        (only ? previewRuntimeTabId(only.ref, only.state.serverEpoch, tabId) : tabId),
    };
  }),
);

function previewOwnerKeys(panelRef: ScopedThreadRef, surfaces: readonly RightPanelSurface[]) {
  const keys = new Set<string>();
  for (const surface of surfaces) {
    if (surface.kind !== "preview") continue;
    const owner = surfaceOwnerRef(panelRef, surface);
    if (owner) keys.add(scopedThreadKey(owner));
  }
  return [...keys].toSorted().join("\n");
}

/** The panel, inline beside the chat column or as a sheet on narrow layouts. */
export function ChatRightPanel(props: ChatRightPanelProps) {
  const {
    threadRef,
    sheet,
    primary,
    primaryControls,
    footer,
    sheetAnimationDurationMs,
    onCloseSheet,
    maximized,
    layoutControls,
    sideWidth = false,
    controls,
    onEngage,
    ...tabs
  } = props;
  const secondaryInlineSize = useSecondaryWidth();
  const sideInlineSize = useSidePanelWidth();
  const inlineSize = sideWidth ? sideInlineSize : secondaryInlineSize;
  const previewState = useAtomValue(
    panelPreviewStateAtom(previewOwnerKeys(threadRef, tabs.surfaces)),
  );
  const besideChat = primary && !maximized;
  if (!sheet) {
    const leads = primary && tabs.open === true;
    return (
      <div
        className={leads ? "order-first flex min-h-0 min-w-80 flex-1 flex-col" : "contents"}
        data-primary-panel={leads ? "" : undefined}
        onFocusCapture={onEngage}
        onPointerDownCapture={onEngage}
      >
        <RightPanelTabs
          {...tabs}
          mode="inline"
          primary={besideChat}
          maximized={maximized || leads}
          inlineSize={inlineSize}
          previewSessions={previewState.sessions}
          desktopByTabId={previewState.desktopByTabId}
          previewRuntimeTabId={previewState.runtimeTabId}
          layoutControls={controls ?? (besideChat ? primaryControls : undefined)}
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
        previewSessions={previewState.sessions}
        desktopByTabId={previewState.desktopByTabId}
        previewRuntimeTabId={previewState.runtimeTabId}
      />
    </RightPanelSheet>
  );
}
