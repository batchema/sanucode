import { useAtomValue } from "@effect/atom-react";
import { createCanvasSessions } from "@t3tools/client-runtime/canvas-sessions";
import { createCanvasEnvironmentAtoms } from "@t3tools/client-runtime/state/canvas";
import { CanvasId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { connectionAtomRuntime } from "../connection/runtime";
import { uuidv4 } from "../lib/uuid";
import { environmentServerConfigsAtom } from "./server";

export const canvasEnvironment = createCanvasEnvironmentAtoms(connectionAtomRuntime);
export const canvasSession = createCanvasSessions({ atoms: canvasEnvironment, randomUUID: uuidv4 });
export const newCanvasId = () => CanvasId.make(`canvas:${uuidv4()}`);

/** An older server has no canvases. */
export function useHasCanvases(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      environmentId !== null &&
      configs.get(environmentId)?.environment.capabilities.canvases === true,
  );
}
