import { createCanvasSessions } from "@t3tools/client-runtime/canvas-sessions";

import { randomUUID } from "../lib/utils";
import { canvasEnvironment } from "./canvas";

// Apart from `canvas.ts`, which the app loads at startup: only an open canvas needs this.
export const canvasSession = createCanvasSessions({ atoms: canvasEnvironment, randomUUID });
