import { CanvasId } from "@t3tools/contracts/baseSchemas";

import { randomUUID } from "./utils";

export const newCanvasId = () => CanvasId.make(`canvas:${randomUUID()}`);
