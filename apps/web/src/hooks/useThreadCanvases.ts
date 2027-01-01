import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { blankCanvas } from "@t3tools/client-runtime/state/canvas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { CanvasListResult } from "@t3tools/contracts/canvas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useGT } from "gt-react";
import { use, useEffect } from "react";

import { randomUUID } from "../lib/utils";
import {
  isWorkspaceLayoutRef,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import { canvasEnvironment } from "../state/canvas";
import { useStableCallback } from "./useStableCallback";

const NO_CANVASES = Atom.make(AsyncResult.initial<CanvasListResult, never>());

// A workspace's layout names no thread, so it has no canvases to list.
const canvasListAtom = (threadRef: ScopedThreadRef | null) =>
  threadRef === null || isWorkspaceLayoutRef(threadRef)
    ? NO_CANVASES
    : canvasEnvironment.list({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      });

/**
 * Opens a blank canvas, under `threadRef`'s thread, with the first name that no other canvas or open
 * tab has. `threadRef` must be a thread, not a workspace's layout.
 */
export function openNewCanvas(
  registry: AtomRegistry.AtomRegistry,
  threadRef: ScopedThreadRef,
  baseTitle: string,
) {
  if (isWorkspaceLayoutRef(threadRef)) return;
  const store = useRightPanelStore.getState();
  const open = selectThreadRightPanelState(store.byThreadKey, threadRef).surfaces.filter(
    (surface) => surface.kind === "canvas",
  );
  const listed = AsyncResult.getOrElse(registry.get(canvasListAtom(threadRef)), () => null);
  store.openCanvas(
    threadRef,
    blankCanvas(randomUUID(), baseTitle, [...(listed?.canvases ?? []), ...open]),
    false,
  );
}

/**
 * Keeps the canvas tabs the thread owns true to the server, wherever they are open, and opens the
 * ones an agent draws in the panel the thread shows.
 */
export function useThreadCanvases(input: {
  /** The open chat, not a workspace's layout. Null where canvases are not offered. */
  readonly threadRef: ScopedThreadRef | null;
  readonly autoOpen: boolean;
}) {
  const { threadRef, autoOpen } = input;
  const gt = useGT();
  const registry = use(RegistryContext);
  const result = useAtomValue(canvasListAtom(threadRef));
  const canvases = AsyncResult.isSuccess(result) ? result.value.canvases : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the server's canvas list into the panel store
  useEffect(() => {
    if (threadRef === null || canvases === null || isWorkspaceLayoutRef(threadRef)) return;
    useRightPanelStore.getState().reconcileCanvases(threadRef, canvases, autoOpen);
  }, [threadRef, canvases, autoOpen]);

  return useStableCallback(() => {
    if (threadRef !== null) openNewCanvas(registry, threadRef, gt`Canvas`);
  });
}
