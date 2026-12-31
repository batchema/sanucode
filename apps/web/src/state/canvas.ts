import { createCanvasSessions } from "@t3tools/client-runtime/canvas-sessions";
import { createCanvasEnvironmentAtoms } from "@t3tools/client-runtime/state/canvas";

import { connectionAtomRuntime } from "../connection/runtime";
import { randomUUID } from "../lib/utils";

export const canvasEnvironment = createCanvasEnvironmentAtoms(connectionAtomRuntime);
export const canvasSession = createCanvasSessions({ atoms: canvasEnvironment, randomUUID });
