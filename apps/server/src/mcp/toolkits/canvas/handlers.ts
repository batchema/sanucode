import {
  type CanvasError,
  type CanvasSummary,
  isCanvasError,
  makeCanvasId,
} from "@t3tools/contracts/canvas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  applyAgentElements,
  canvasPicture,
  describeCanvas,
} from "../../../canvas/agentElements.ts";
import * as Canvases from "../../../canvas/CanvasService.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { CanvasReadToolkit, CanvasWriteToolkit } from "./tools.ts";

const toFailure = (error: CanvasError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "storage" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

const summary = ({ id, title }: CanvasSummary) => ({ canvasId: id, title });

const callerThreadId = (tool: string) =>
  McpInvocationContext.McpInvocationContext.pipe(
    Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, tool)),
    Effect.map(({ thread }) => thread.threadId),
  );

export const layerWrite = McpToolAccess.toLayer(CanvasWriteToolkit, {
  canvas_draw: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId("canvas_draw");
      const canvases = yield* Canvases.CanvasService;
      const random = yield* SecureRandom.SecureRandom;
      const { canvasId } = input;
      const elements = input.elements ?? [];
      if (canvasId === undefined && elements.length === 0) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Give the elements to draw on the new canvas.",
        });
      }
      const now = yield* Clock.currentTimeMillis;
      const nonces = yield* random.randomBytes(4);
      // One seed per call: each element only needs a nonce that another writer is unlikely to pick.
      let seed = Buffer.from(nonces).readUInt32LE();
      const next = () => {
        seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
        return seed >>> 1;
      };
      let changed = 0;
      const canvas = yield* canvases
        .update(
          {
            threadId,
            canvasId: canvasId ?? makeCanvasId(yield* random.uuidV4()),
            writer: "agent",
            title: input.title,
            create: canvasId === undefined,
          },
          (current) =>
            Effect.try({
              try: () => {
                const result = applyAgentElements(current, {
                  elements,
                  deleteIds: input.deleteIds ?? [],
                  now,
                  random: next,
                });
                changed = result.length;
                return result;
              },
              catch: (cause) => {
                if (isCanvasError(cause)) return cause;
                throw cause;
              },
            }),
        )
        .pipe(
          Effect.mapError((error) =>
            error.reason === "not-found" || error.reason === "deleted"
              ? new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: `This thread has no canvas ${canvasId}. Omit canvasId to start one, or list them with canvas_read.`,
                })
              : toFailure(error),
          ),
        );
      return { ...summary(canvas), changed };
    }),
  ),
  canvas_delete: McpToolAccess.actsAsCaller(({ canvasId }) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId("canvas_delete");
      const canvases = yield* Canvases.CanvasService;
      yield* canvases.delete({ threadId, canvasId }).pipe(Effect.mapError(toFailure));
      return { canvasId };
    }),
  ),
});

export const layerRead = McpToolAccess.toLayer(CanvasReadToolkit, {
  canvas_read: McpToolAccess.readsAsCaller(({ canvasId, image }) =>
    Effect.gen(function* () {
      const threadId = yield* callerThreadId("canvas_read");
      const canvases = yield* Canvases.CanvasService;
      if (canvasId === undefined) {
        const listed = yield* canvases.list(threadId).pipe(Effect.mapError(toFailure));
        return { canvases: listed.canvases.map(summary) };
      }
      const { canvas, elements, fileIds, files } = yield* canvases
        .read({ threadId, canvasId, files: image === true })
        .pipe(Effect.mapError(toFailure));
      const described = { canvas: { ...summary(canvas), ...describeCanvas(elements, fileIds) } };
      const picture = image === true ? canvasPicture(elements, files) : null;
      if (picture === null) return described;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const { png, width, capturedHeight } = yield* htmlRender
        .preview({ ...picture, appearance: "light", localImages: false })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: `${error.message} Call canvas_read without image to read the elements.`,
              }),
          ),
        );
      return {
        ...described,
        screenshot: { mimeType: "image/png" as const, data: png, width, height: capturedHeight },
      };
    }),
  ),
});
