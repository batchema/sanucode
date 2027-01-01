import { createCanvas } from "~/lib/imageCanvas";
import { encodeCanvas } from "~/lib/imageCompression";

export type SketchTool = "pen" | "arrow" | "box";
export type SketchMode = "sketch" | "compare";
export type CompareSlot = "before" | "after";
export type StrokeWidthPreset = "thin" | "medium" | "bold";

export interface SketchPoint {
  readonly x: number;
  readonly y: number;
}

export interface SketchSize {
  readonly width: number;
  readonly height: number;
}

export interface SketchRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PenMark {
  readonly kind: "pen";
  readonly id: number;
  readonly color: string;
  readonly width: number;
  readonly path: string;
}

export interface ArrowMark {
  readonly kind: "arrow";
  readonly id: number;
  readonly color: string;
  readonly width: number;
  readonly from: SketchPoint;
  readonly to: SketchPoint;
  readonly path: string;
}

export interface BoxMark {
  readonly kind: "box";
  readonly id: number;
  readonly color: string;
  readonly width: number;
  readonly rect: SketchRect;
  readonly radius: number;
}

export type SketchMark = PenMark | ArrowMark | BoxMark;

export type SketchMarkDraft = Omit<PenMark, "id"> | Omit<ArrowMark, "id"> | Omit<BoxMark, "id">;

export interface LoadedSketchImage {
  readonly url: string;
  readonly ownsUrl: boolean;
  readonly width: number;
  readonly height: number;
  readonly name: string;
  readonly element: HTMLImageElement;
}

export const DEFAULT_SKETCH_SIZE: SketchSize = { width: 1280, height: 800 };
export const MAX_SKETCH_DIMENSION = 2400;

export const SKETCH_COLORS = [
  "#ef4444",
  "#f59e0b",
  "#22c55e",
  "#3b82f6",
  "#ffffff",
  "#18181b",
] as const;

export const STROKE_WIDTH_SCREEN_PX: Readonly<Record<StrokeWidthPreset, number>> = {
  thin: 2.5,
  medium: 4.5,
  bold: 8,
};

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.min(1, Math.max(0, ratio));
}

export function clampPoint(point: SketchPoint, bounds: SketchSize): SketchPoint {
  return {
    x: Math.round(Math.min(bounds.width, Math.max(0, point.x)) * 10) / 10,
    y: Math.round(Math.min(bounds.height, Math.max(0, point.y)) * 10) / 10,
  };
}

function fitToMaxDimension(size: SketchSize): SketchSize {
  const maxEdge = Math.max(size.width, size.height);
  if (maxEdge <= MAX_SKETCH_DIMENSION) {
    return {
      width: Math.max(1, Math.round(size.width)),
      height: Math.max(1, Math.round(size.height)),
    };
  }
  const scale = MAX_SKETCH_DIMENSION / maxEdge;
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  };
}

export function computeCanvasSize(
  mode: SketchMode,
  before: SketchSize | null,
  after: SketchSize | null,
): SketchSize {
  if (mode === "sketch") {
    return before ? fitToMaxDimension(before) : DEFAULT_SKETCH_SIZE;
  }
  if (before && after) {
    return fitToMaxDimension({
      width: Math.max(before.width, after.width),
      height: Math.max(before.height, after.height),
    });
  }
  const single = before ?? after;
  return single ? fitToMaxDimension(single) : DEFAULT_SKETCH_SIZE;
}

export function computeContainRect(source: SketchSize, target: SketchSize): SketchRect {
  if (source.width <= 0 || source.height <= 0 || target.width <= 0 || target.height <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const scale = Math.min(target.width / source.width, target.height / source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  return {
    x: (target.width - width) / 2,
    y: (target.height - height) / 2,
    width,
    height,
  };
}

export function constrainPointToAngle(from: SketchPoint, to: SketchPoint): SketchPoint {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return to;
  const snapped = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return {
    x: Math.round((from.x + Math.cos(snapped) * length) * 10) / 10,
    y: Math.round((from.y + Math.sin(snapped) * length) * 10) / 10,
  };
}

export function buildArrowPath(
  from: SketchPoint,
  to: SketchPoint,
  width: number,
  bounds: SketchSize,
): string | null {
  const start = clampPoint(from, bounds);
  const tip = clampPoint(to, bounds);
  const dx = tip.x - start.x;
  const dy = tip.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length < Math.max(width * 1.2, 6)) return null;
  const angle = Math.atan2(dy, dx);
  const headLength = Math.min(Math.max(width * 4.2, 14), length * 0.55);
  const wingAngle = Math.PI / 7;
  const leftX = Math.round((tip.x - headLength * Math.cos(angle - wingAngle)) * 10) / 10;
  const leftY = Math.round((tip.y - headLength * Math.sin(angle - wingAngle)) * 10) / 10;
  const rightX = Math.round((tip.x - headLength * Math.cos(angle + wingAngle)) * 10) / 10;
  const rightY = Math.round((tip.y - headLength * Math.sin(angle + wingAngle)) * 10) / 10;
  return `M ${start.x} ${start.y} L ${tip.x} ${tip.y} M ${leftX} ${leftY} L ${tip.x} ${tip.y} L ${rightX} ${rightY}`;
}

export function buildBoxRect(
  from: SketchPoint,
  to: SketchPoint,
  square: boolean,
  bounds: SketchSize,
): SketchRect | null {
  const start = clampPoint(from, bounds);
  let end = clampPoint(to, bounds);
  if (square) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    end = clampPoint(
      {
        x: start.x + (dx >= 0 ? side : -side),
        y: start.y + (dy >= 0 ? side : -side),
      },
      bounds,
    );
  }
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  const width = Math.round(Math.abs(end.x - start.x) * 10) / 10;
  const height = Math.round(Math.abs(end.y - start.y) * 10) / 10;
  if (width < 4 && height < 4) return null;
  return { x, y, width, height };
}

export function buildPenPath(
  points: ReadonlyArray<SketchPoint>,
  closedPaths: ReadonlyArray<string>,
  openPath: string,
): string | null {
  const first = points[0];
  if (!first) return null;
  if (points.length === 1) {
    return `M ${first.x} ${first.y} L ${Math.round((first.x + 0.1) * 10) / 10} ${first.y}`;
  }
  return [...closedPaths, openPath].join(" ");
}

export function resolvePasteTargetSlot(
  mode: SketchMode,
  hasBefore: boolean,
  hasAfter: boolean,
  preferredSlot: CompareSlot,
): CompareSlot {
  if (mode === "sketch") return "before";
  if (!hasBefore) return "before";
  if (!hasAfter) return "after";
  return preferredSlot;
}

export function extractImageFileFromDataTransfer(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  for (const file of Array.from(data.files ?? [])) {
    if (file.type.startsWith("image/")) return file;
  }
  return null;
}

export function revokeSketchImage(image: LoadedSketchImage | null): void {
  if (image?.ownsUrl) URL.revokeObjectURL(image.url);
}

export function loadSketchImageFromUrl(
  url: string,
  name: string,
  ownsUrl = false,
): Promise<LoadedSketchImage> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        if (ownsUrl) URL.revokeObjectURL(url);
        reject(new Error("Image has zero dimensions"));
        return;
      }
      resolve({
        url,
        ownsUrl,
        width: img.naturalWidth,
        height: img.naturalHeight,
        name,
        element: img,
      });
    };
    img.onerror = () => {
      if (ownsUrl) URL.revokeObjectURL(url);
      reject(new Error("Failed to decode image"));
    };
    img.src = url;
  });
}

export function loadSketchImageFromFile(file: File): Promise<LoadedSketchImage> {
  const url = URL.createObjectURL(file);
  return loadSketchImageFromUrl(url, file.name || "pasted-image.png", true);
}

export function resolveExportBackgroundColor(
  surfaceElement: HTMLElement | null,
  ownerDocument: Document,
): string {
  const fallback = ownerDocument.documentElement.classList.contains("dark") ? "#111215" : "#ffffff";
  if (!surfaceElement) return fallback;
  const win = ownerDocument.defaultView;
  if (!win) return fallback;
  const computed = win.getComputedStyle(surfaceElement).backgroundColor.trim();
  if (!computed || computed === "transparent" || computed === "rgba(0, 0, 0, 0)") {
    return fallback;
  }
  return computed;
}

function drawRoundedRectPath(
  context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  rect: SketchRect,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, rect.width / 2, rect.height / 2));
  context.beginPath();
  if (typeof context.roundRect === "function") {
    context.roundRect(rect.x, rect.y, rect.width, rect.height, r);
    return;
  }
  context.moveTo(rect.x + r, rect.y);
  context.lineTo(rect.x + rect.width - r, rect.y);
  context.quadraticCurveTo(rect.x + rect.width, rect.y, rect.x + rect.width, rect.y + r);
  context.lineTo(rect.x + rect.width, rect.y + rect.height - r);
  context.quadraticCurveTo(
    rect.x + rect.width,
    rect.y + rect.height,
    rect.x + rect.width - r,
    rect.y + rect.height,
  );
  context.lineTo(rect.x + r, rect.y + rect.height);
  context.quadraticCurveTo(rect.x, rect.y + rect.height, rect.x, rect.y + rect.height - r);
  context.lineTo(rect.x, rect.y + r);
  context.quadraticCurveTo(rect.x, rect.y, rect.x + r, rect.y);
  context.closePath();
}

function drawCornerBadge(
  context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  text: string,
  side: "left" | "right",
  canvasSize: SketchSize,
): void {
  const fontSize = Math.max(12, Math.min(22, Math.round(canvasSize.width * 0.014)));
  const padX = Math.round(fontSize * 0.75);
  const padY = Math.round(fontSize * 0.42);
  const margin = Math.round(fontSize * 0.85);
  context.save();
  context.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
  context.textBaseline = "middle";
  context.textAlign = "left";
  const textWidth = context.measureText(text).width;
  const pillWidth = textWidth + padX * 2;
  const pillHeight = fontSize + padY * 2;
  const x = side === "left" ? margin : canvasSize.width - margin - pillWidth;
  const y = margin;
  drawRoundedRectPath(context, { x, y, width: pillWidth, height: pillHeight }, pillHeight / 2);
  context.fillStyle = "rgba(15, 23, 42, 0.72)";
  context.fill();
  context.lineWidth = Math.max(1, fontSize * 0.08);
  context.strokeStyle = "rgba(255, 255, 255, 0.22)";
  context.stroke();
  context.fillStyle = "#ffffff";
  context.fillText(text, x + padX, y + pillHeight / 2);
  context.restore();
}

export async function exportSketchToPng(options: {
  readonly size: SketchSize;
  readonly mode: SketchMode;
  readonly before: LoadedSketchImage | null;
  readonly after: LoadedSketchImage | null;
  readonly splitRatio: number;
  readonly marks: ReadonlyArray<SketchMark>;
  readonly backgroundColor: string;
  readonly labels: { readonly before: string; readonly after: string };
}): Promise<File | null> {
  const { size, mode, before, after, marks, backgroundColor, labels } = options;
  const splitRatio = clampSplitRatio(options.splitRatio);
  const surface = createCanvas(size.width, size.height, "srgb");
  if (!surface) return null;
  const { canvas, context } = surface;
  context.imageSmoothingQuality = "high";
  context.fillStyle = backgroundColor;
  context.fillRect(0, 0, size.width, size.height);

  if (mode === "sketch") {
    if (before) {
      const rect = computeContainRect(before, size);
      context.drawImage(before.element, rect.x, rect.y, rect.width, rect.height);
    }
  } else {
    const splitX = Math.round(size.width * splitRatio);
    if (before && splitX > 0) {
      context.save();
      context.beginPath();
      context.rect(0, 0, splitX, size.height);
      context.clip();
      const rect = computeContainRect(before, size);
      context.drawImage(before.element, rect.x, rect.y, rect.width, rect.height);
      context.restore();
    }
    if (after && splitX < size.width) {
      context.save();
      context.beginPath();
      context.rect(splitX, 0, size.width - splitX, size.height);
      context.clip();
      const rect = computeContainRect(after, size);
      context.drawImage(after.element, rect.x, rect.y, rect.width, rect.height);
      context.restore();
    }

    if (before || after) {
      const dividerWidth = Math.max(2, Math.round(size.width * 0.002));
      context.save();
      context.fillStyle = "rgba(0, 0, 0, 0.35)";
      context.fillRect(splitX - dividerWidth / 2 - 1, 0, dividerWidth + 2, size.height);
      context.fillStyle = "#ffffff";
      context.fillRect(splitX - dividerWidth / 2, 0, dividerWidth, size.height);
      context.restore();

      if (splitRatio > 0.14) drawCornerBadge(context, labels.before, "left", size);
      if (splitRatio < 0.86) drawCornerBadge(context, labels.after, "right", size);
    }
  }

  context.lineCap = "round";
  context.lineJoin = "round";
  for (const mark of marks) {
    context.strokeStyle = mark.color;
    context.lineWidth = mark.width;
    if (mark.kind === "box") {
      drawRoundedRectPath(context, mark.rect, mark.radius);
      context.stroke();
    } else {
      context.stroke(new Path2D(mark.path));
    }
  }

  const blob = await encodeCanvas(canvas, "srgb", 1, "image/png");
  if (!blob) return null;
  const filename =
    mode === "compare"
      ? "comparison-annotated.png"
      : before
        ? "screenshot-annotated.png"
        : "sketch.png";
  return new File([blob], filename, { type: "image/png", lastModified: Date.now() });
}
