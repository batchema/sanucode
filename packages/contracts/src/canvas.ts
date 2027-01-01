import * as Schema from "effect/Schema";

import { CanvasId, IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

// Excalidraw owns the element format. The server reads only what it needs to merge two writers.

/** Excalidraw caps an image at 4 MiB before it becomes a data URL. */
const MAX_CANVAS_FILE_LENGTH = 6 * 1024 * 1024;
const MAX_CANVAS_ELEMENT_ID_LENGTH = 200;

export const CanvasElement = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_CANVAS_ELEMENT_ID_LENGTH),
    ),
    type: Schema.String,
    /** Rises with every change; on a tie the lower nonce wins, as in Excalidraw. */
    version: Schema.Int,
    versionNonce: Schema.Int,
    isDeleted: Schema.Boolean,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
export type CanvasElement = typeof CanvasElement.Type;

export const CanvasFile = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_CANVAS_ELEMENT_ID_LENGTH)),
  mimeType: Schema.String.check(Schema.isMaxLength(100)),
  dataURL: Schema.String.check(
    Schema.isPattern(/^data:image\//),
    Schema.isMaxLength(MAX_CANVAS_FILE_LENGTH),
  ),
  created: Schema.Number,
});
export type CanvasFile = typeof CanvasFile.Type;

export const MAX_CANVAS_TITLE_LENGTH = 100;
export const CanvasTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_CANVAS_TITLE_LENGTH));

export const makeCanvasId = (uuid: string) => CanvasId.make(`canvas:${uuid}`);

/** Back to front, as Excalidraw orders them: by fractional index, then by id. */
export function compareCanvasElements(
  left: { readonly id: string; readonly index?: unknown },
  right: { readonly id: string; readonly index?: unknown },
): number {
  const a = typeof left.index === "string" ? left.index : "";
  const b = typeof right.index === "string" ? right.index : "";
  if (a !== b) return a < b ? -1 : 1;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export const CanvasSummary = Schema.Struct({
  id: CanvasId,
  threadId: ThreadId,
  title: TrimmedNonEmptyString,
  /** An agent's new canvas opens beside the thread by itself. */
  createdBy: Schema.Literals(["user", "agent"]),
  createdAt: IsoDateTime,
});
export type CanvasSummary = typeof CanvasSummary.Type;

export const CanvasListInput = Schema.Struct({ threadId: ThreadId });
export type CanvasListInput = typeof CanvasListInput.Type;

export const CanvasListResult = Schema.Struct({ canvases: Schema.Array(CanvasSummary) });
export type CanvasListResult = typeof CanvasListResult.Type;

export const CanvasSubscribeInput = Schema.Struct({
  threadId: ThreadId,
  canvasId: CanvasId,
  /** Names this editor, so its own changes are not sent back to it. */
  writer: Schema.String.check(Schema.isMaxLength(100)),
});
export type CanvasSubscribeInput = typeof CanvasSubscribeInput.Type;

/** The first event holds the whole canvas; later ones only what changed since. */
export const CanvasEvent = Schema.Struct({
  snapshot: Schema.Boolean,
  /** `new` until its first save creates it. */
  state: Schema.Literals(["new", "saved", "deleted"]),
  elements: Schema.Array(CanvasElement),
  files: Schema.Array(CanvasFile),
});
export type CanvasEvent = typeof CanvasEvent.Type;

export const CanvasSaveInput = Schema.Struct({
  ...CanvasSubscribeInput.fields,
  /** Names the canvas if this save creates it. */
  title: CanvasTitle,
  elements: Schema.Array(CanvasElement),
  files: Schema.Array(CanvasFile),
});
export type CanvasSaveInput = typeof CanvasSaveInput.Type;

export const CanvasRenameInput = Schema.Struct({
  threadId: ThreadId,
  canvasId: CanvasId,
  title: CanvasTitle,
});
export type CanvasRenameInput = typeof CanvasRenameInput.Type;

export const CanvasDeleteInput = Schema.Struct({ threadId: ThreadId, canvasId: CanvasId });
export type CanvasDeleteInput = typeof CanvasDeleteInput.Type;

export class CanvasError extends Schema.TaggedError<CanvasError>()("CanvasError", {
  reason: Schema.Literals(["not-found", "deleted", "limit", "invalid", "storage"]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
export const isCanvasError = Schema.is(CanvasError);
