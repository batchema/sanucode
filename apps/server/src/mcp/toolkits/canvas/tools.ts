import { CanvasId } from "@t3tools/contracts/baseSchemas";
import { CanvasTitle } from "@t3tools/contracts/canvas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import { AgentCanvasElement } from "../../../canvas/agentElements.ts";
import * as Canvases from "../../../canvas/CanvasService.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  Canvases.CanvasService,
];

const Summary = Schema.Struct({ canvasId: CanvasId, title: Schema.String });

const CanvasDrawTool = Tool.make("canvas_draw", {
  description:
    "Draw on this thread's shared canvas, an Excalidraw whiteboard the user sees beside the chat and edits too. For a diagram or sketch they will keep changing; for a finished visual use html_render. Without `canvasId`, starts a canvas. Space shapes at least 80 px apart, more where an arrow has a label. Their edits stay, so canvas_read before changing a canvas they may have touched. After drawing, check it with canvas_read `image: true`.",
  parameters: Schema.Struct({
    canvasId: Schema.optionalKey(CanvasId.annotate({ description: "Change this canvas." })),
    title: Schema.optionalKey(CanvasTitle.annotate({ description: "Names the canvas." })),
    elements: Schema.optionalKey(
      Schema.Array(AgentCanvasElement)
        .check(Schema.isMaxLength(500))
        .annotate({ description: "Back to front. Elements you leave out stay as they are." }),
    ),
    deleteIds: Schema.optionalKey(
      Schema.Array(Schema.String)
        .check(Schema.isMaxLength(500))
        .annotate({ description: "Elements to remove, with their labels." }),
    ),
  }),
  success: Schema.Struct({ ...Summary.fields, changed: Schema.Int }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [...dependencies, SecureRandom.SecureRandom],
})
  .annotate(Tool.Title, "Draw on a canvas")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CanvasDeleteTool = Tool.make("canvas_delete", {
  description: "Delete one of this thread's canvases for good, only when the user asks.",
  parameters: Schema.Struct({ canvasId: CanvasId }),
  success: Schema.Struct({ canvasId: CanvasId }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Delete a canvas")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CanvasReadTool = Tool.make("canvas_read", {
  description:
    "Read this thread's shared canvas, with the user's own drawing and edits. Without `canvasId`, lists the thread's canvases. Read it when the user mentions their canvas, sketch or diagram.",
  parameters: Schema.Struct({
    canvasId: Schema.optionalKey(CanvasId),
    image: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Also return a picture. Needed for freehand strokes and to check a layout.",
      }),
    ),
  }),
  success: Schema.Struct({
    canvases: Schema.optionalKey(Schema.Array(Summary)),
    canvas: Schema.optionalKey(
      Schema.Struct({
        ...Summary.fields,
        elements: Schema.Array(Schema.Unknown),
        omitted: Schema.optionalKey(Schema.Int),
      }),
    ),
    screenshot: Schema.optionalKey(
      Schema.Struct({
        mimeType: Schema.Literal("image/png"),
        data: Schema.String,
        width: Schema.Int,
        height: Schema.Int,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [...dependencies, HtmlRender.HtmlRender],
})
  .annotate(Tool.Title, "Read a canvas")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CanvasWriteToolkit = Toolkit.make(CanvasDrawTool, CanvasDeleteTool);

export const CanvasReadToolkit = Toolkit.make(CanvasReadTool);
