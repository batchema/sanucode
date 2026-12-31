import { useAtomValue } from "@effect/atom-react";
import { createCanvasSessions } from "@t3tools/client-runtime/canvas-sessions";
import { createCanvasEnvironmentAtoms } from "@t3tools/client-runtime/state/canvas";
import { CanvasId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { randomUUID } from "../platform/native.ts";
import { serverEnvironment } from "./server.ts";

export const canvasEnvironment = createCanvasEnvironmentAtoms(connectionAtomRuntime);
export const canvasSession = createCanvasSessions({ atoms: canvasEnvironment, randomUUID });
export const newCanvasId = () => CanvasId.make(`canvas:${randomUUID()}`);

/** An older server has no canvases. */
export function useHasCanvases(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.canvases === true,
  );
}
