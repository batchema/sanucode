import { useSyncExternalStore } from "react";

import { useOwnerWindow } from "../lib/ownerWindow";
import {
  readRightPanelSheetLayout,
  RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY,
} from "../rightPanelLayout";

function getServerSnapshot() {
  return false;
}

export function useRightPanelSheetLayout(): boolean {
  const view = useOwnerWindow();
  const subscribe = (callback: () => void) => {
    const mql = view.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
    mql.addEventListener("change", callback);
    view.document.addEventListener("fullscreenchange", callback);
    return () => {
      mql.removeEventListener("change", callback);
      view.document.removeEventListener("fullscreenchange", callback);
    };
  };
  return useSyncExternalStore(subscribe, () => readRightPanelSheetLayout(view), getServerSnapshot);
}
