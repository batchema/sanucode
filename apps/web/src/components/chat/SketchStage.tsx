import {
  addStrokePoint,
  openStrokePath,
  startStroke,
  type StrokeGeometry,
} from "~/lib/annotationStroke";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { T, useGT } from "gt-react";
import { GripVerticalIcon, ImagePlusIcon, UploadIcon } from "lucide-react";
import {
  useId,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  buildArrowPath,
  buildBoxRect,
  buildPenPath,
  clampPoint,
  clampSplitRatio,
  computeContainRect,
  constrainPointToAngle,
  STROKE_WIDTH_SCREEN_PX,
  type CompareSlot,
  type LoadedSketchImage,
  type SketchMark,
  type SketchMarkDraft,
  type SketchMode,
  type SketchPoint,
  type SketchSize,
  type SketchTool,
  type StrokeWidthPreset,
} from "./SketchModel";

const SVG_NS = "http://www.w3.org/2000/svg";

type ActiveDraft =
  | {
      readonly kind: "pen";
      readonly pointerId: number;
      readonly color: string;
      readonly width: number;
      readonly geometry: StrokeGeometry;
      readonly closedPaths: string[];
      readonly group: SVGGElement;
      path: SVGPathElement;
    }
  | {
      readonly kind: "arrow";
      readonly pointerId: number;
      readonly color: string;
      readonly width: number;
      readonly start: SketchPoint;
      readonly path: SVGPathElement;
    }
  | {
      readonly kind: "box";
      readonly pointerId: number;
      readonly color: string;
      readonly width: number;
      readonly start: SketchPoint;
      readonly rect: SVGRectElement;
    };

function imagePercentStyle(image: LoadedSketchImage, canvasSize: SketchSize) {
  const rect = computeContainRect(image, canvasSize);
  return {
    left: `${(rect.x / canvasSize.width) * 100}%`,
    top: `${(rect.y / canvasSize.height) * 100}%`,
    width: `${(rect.width / canvasSize.width) * 100}%`,
    height: `${(rect.height / canvasSize.height) * 100}%`,
  };
}

export interface SketchStageProps {
  readonly surfaceRef: RefObject<HTMLDivElement | null>;
  readonly canvasSize: SketchSize;
  readonly mode: SketchMode;
  readonly beforeImage: LoadedSketchImage | null;
  readonly afterImage: LoadedSketchImage | null;
  readonly splitRatio: number;
  readonly tool: SketchTool;
  readonly color: string;
  readonly strokePreset: StrokeWidthPreset;
  readonly marks: ReadonlyArray<SketchMark>;
  readonly disabled: boolean;
  readonly dropTargetLabel: string;
  readonly pasteShortcutLabel: string;
  readonly onCommitMark: (mark: SketchMarkDraft) => void;
  readonly onSplitRatioChange: (ratio: number) => void;
  readonly onDropImageFile: (file: File, explicitSlot?: CompareSlot) => void;
  readonly onRequestSlotUpload: (slot: CompareSlot) => void;
}

export function SketchStage({
  surfaceRef,
  canvasSize,
  mode,
  beforeImage,
  afterImage,
  splitRatio,
  tool,
  color,
  strokePreset,
  marks,
  disabled,
  dropTargetLabel,
  pasteShortcutLabel,
  onCommitMark,
  onSplitRatioChange,
  onDropImageFile,
  onRequestSlotUpload,
}: SketchStageProps) {
  const gt = useGT();
  const dotGridId = useId();
  const [stageBounds, setStageBounds] = useState<SketchSize | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [isDraggingDivider, setIsDraggingDivider] = useState(false);
  const liveLayerRef = useRef<SVGGElement>(null);
  const activeDraftRef = useRef<ActiveDraft | null>(null);
  const dividerPointerIdRef = useRef<number | null>(null);

  // Measure the available stage so any portrait or ultrawide image fits cleanly without scrollbars.
  const measureStage = (node: HTMLDivElement) => {
    const update = () => {
      const style = node.ownerDocument.defaultView?.getComputedStyle(node);
      const padX =
        (Number.parseFloat(style?.paddingLeft ?? "0") || 0) +
        (Number.parseFloat(style?.paddingRight ?? "0") || 0);
      const padY =
        (Number.parseFloat(style?.paddingTop ?? "0") || 0) +
        (Number.parseFloat(style?.paddingBottom ?? "0") || 0);
      const width = Math.max(0, Math.floor(node.clientWidth - padX));
      const height = Math.max(0, Math.floor(node.clientHeight - padY));
      setStageBounds((current) =>
        current && current.width === width && current.height === height
          ? current
          : { width, height },
      );
    };
    update();
    return observeResize(node, update);
  };

  const fittedSize =
    stageBounds && stageBounds.width > 0 && stageBounds.height > 0
      ? computeContainRect(canvasSize, stageBounds)
      : null;

  const toCanvasPoint = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const scale = rect.width > 0 ? canvasSize.width / rect.width : 1;
    const raw = {
      x: (event.clientX - rect.left) * scale,
      y: (event.clientY - rect.top) * scale,
    };
    return {
      point: clampPoint(raw, canvasSize),
      scale,
    };
  };

  const onCanvasPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || disabled || activeDraftRef.current || isDraggingDivider) return;
    const layer = liveLayerRef.current;
    if (!layer) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const { point, scale } = toCanvasPoint(event);
    const strokeWidth = Math.max(
      1.5,
      Math.round(STROKE_WIDTH_SCREEN_PX[strokePreset] * scale * 10) / 10,
    );
    const doc = event.currentTarget.ownerDocument;

    if (tool === "pen") {
      const group = doc.createElementNS(SVG_NS, "g");
      group.setAttribute("stroke", color);
      group.setAttribute("stroke-width", String(strokeWidth));
      const path = group.appendChild(doc.createElementNS(SVG_NS, "path"));
      const geometry = startStroke(point);
      path.setAttribute("d", openStrokePath(geometry));
      layer.appendChild(group);
      activeDraftRef.current = {
        kind: "pen",
        pointerId: event.pointerId,
        color,
        width: strokeWidth,
        geometry,
        closedPaths: [],
        group,
        path,
      };
      return;
    }

    if (tool === "arrow") {
      const path = doc.createElementNS(SVG_NS, "path");
      path.setAttribute("stroke", color);
      path.setAttribute("stroke-width", String(strokeWidth));
      layer.appendChild(path);
      activeDraftRef.current = {
        kind: "arrow",
        pointerId: event.pointerId,
        color,
        width: strokeWidth,
        start: point,
        path,
      };
      return;
    }

    const rectEl = doc.createElementNS(SVG_NS, "rect");
    rectEl.setAttribute("stroke", color);
    rectEl.setAttribute("stroke-width", String(strokeWidth));
    rectEl.setAttribute("fill", "none");
    rectEl.setAttribute("rx", String(Math.round(strokeWidth * 0.9 * 10) / 10));
    layer.appendChild(rectEl);
    activeDraftRef.current = {
      kind: "box",
      pointerId: event.pointerId,
      color,
      width: strokeWidth,
      start: point,
      rect: rectEl,
    };
  };

  // Live strokes mutate SVG DOM nodes directly so high-frequency pointer moves avoid React re-renders.
  const onCanvasPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const draft = activeDraftRef.current;
    if (!draft || draft.pointerId !== event.pointerId) return;
    const { point } = toCanvasPoint(event);
    if (draft.kind === "pen") {
      const closed = addStrokePoint(draft.geometry, point);
      if (closed) {
        draft.path.setAttribute("d", closed);
        draft.closedPaths.push(closed);
        draft.path = draft.group.appendChild(
          event.currentTarget.ownerDocument.createElementNS(SVG_NS, "path"),
        );
      }
      draft.path.setAttribute("d", openStrokePath(draft.geometry));
      return;
    }
    if (draft.kind === "arrow") {
      const target = event.shiftKey ? constrainPointToAngle(draft.start, point) : point;
      const d = buildArrowPath(draft.start, target, draft.width, canvasSize);
      draft.path.setAttribute("d", d ?? "");
      return;
    }
    const box = buildBoxRect(draft.start, point, event.shiftKey, canvasSize);
    if (!box) {
      draft.rect.setAttribute("width", "0");
      draft.rect.setAttribute("height", "0");
      return;
    }
    draft.rect.setAttribute("x", String(box.x));
    draft.rect.setAttribute("y", String(box.y));
    draft.rect.setAttribute("width", String(box.width));
    draft.rect.setAttribute("height", String(box.height));
  };

  const finishCanvasDraft = (event: PointerEvent<SVGSVGElement>, commit: boolean) => {
    const draft = activeDraftRef.current;
    if (!draft || draft.pointerId !== event.pointerId) return;
    activeDraftRef.current = null;
    if (draft.kind === "pen") draft.group.remove();
    else if (draft.kind === "arrow") draft.path.remove();
    else draft.rect.remove();

    if (!commit) return;
    const { point } = toCanvasPoint(event);
    if (draft.kind === "pen") {
      const path = buildPenPath(
        draft.geometry.points,
        draft.closedPaths,
        openStrokePath(draft.geometry),
      );
      if (!path) return;
      onCommitMark({
        kind: "pen",
        color: draft.color,
        width: draft.width,
        path,
      });
      return;
    }
    if (draft.kind === "arrow") {
      const target = event.shiftKey ? constrainPointToAngle(draft.start, point) : point;
      const path = buildArrowPath(draft.start, target, draft.width, canvasSize);
      if (!path) return;
      onCommitMark({
        kind: "arrow",
        color: draft.color,
        width: draft.width,
        from: draft.start,
        to: clampPoint(target, canvasSize),
        path,
      });
      return;
    }
    const rect = buildBoxRect(draft.start, point, event.shiftKey, canvasSize);
    if (!rect) return;
    onCommitMark({
      kind: "box",
      color: draft.color,
      width: draft.width,
      rect,
      radius: Math.round(draft.width * 0.9 * 10) / 10,
    });
  };

  const updateSplitFromClientX = (clientX: number) => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const rect = surface.getBoundingClientRect();
    if (rect.width <= 0) return;
    onSplitRatioChange(clampSplitRatio((clientX - rect.left) / rect.width));
  };

  const onDividerPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || disabled) return;
    event.preventDefault();
    event.stopPropagation();
    dividerPointerIdRef.current = event.pointerId;
    setIsDraggingDivider(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    updateSplitFromClientX(event.clientX);
  };

  const onDividerPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dividerPointerIdRef.current !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    updateSplitFromClientX(event.clientX);
  };

  const onDividerPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (dividerPointerIdRef.current !== event.pointerId) return;
    dividerPointerIdRef.current = null;
    setIsDraggingDivider(false);
  };

  const onDividerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onSplitRatioChange(clampSplitRatio(splitRatio - step));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onSplitRatioChange(clampSplitRatio(splitRatio + step));
    } else if (event.key === "Home") {
      event.preventDefault();
      onSplitRatioChange(0);
    } else if (event.key === "End") {
      event.preventDefault();
      onSplitRatioChange(1);
    }
  };

  const onStageDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    setIsDraggingFile(true);
  };

  const onStageDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!isDraggingFile) setIsDraggingFile(true);
  };

  const onStageDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setIsDraggingFile(false);
  };

  const onStageDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingFile(false);
    const imageFile = Array.from(event.dataTransfer.files).find((file) =>
      file.type.startsWith("image/"),
    );
    if (!imageFile) return;
    if (mode === "compare" && surfaceRef.current) {
      const rect = surfaceRef.current.getBoundingClientRect();
      if (rect.width > 0) {
        const dropRatio = (event.clientX - rect.left) / rect.width;
        onDropImageFile(imageFile, dropRatio < splitRatio ? "before" : "after");
        return;
      }
    }
    onDropImageFile(imageFile);
  };

  const isBlankCanvas = mode === "sketch" && !beforeImage;
  const splitPercent = Math.round(splitRatio * 100);

  return (
    <div
      ref={measureStage}
      className="relative flex min-h-60 flex-1 items-center justify-center overflow-hidden bg-muted/30 p-3 select-none sm:min-h-80 sm:p-4"
      onDragEnter={onStageDragEnter}
      onDragOver={onStageDragOver}
      onDragLeave={onStageDragLeave}
      onDrop={onStageDrop}
    >
      <div
        ref={surfaceRef}
        data-slot="sketch-surface"
        className="relative overflow-hidden rounded-xl border border-border bg-background shadow-sm"
        style={
          fittedSize
            ? { width: `${fittedSize.width}px`, height: `${fittedSize.height}px` }
            : {
                aspectRatio: `${canvasSize.width} / ${canvasSize.height}`,
                width: "100%",
                maxHeight: "100%",
              }
        }
      >
        {isBlankCanvas ? (
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 size-full text-foreground/15"
          >
            <defs>
              <pattern id={dotGridId} width="20" height="20" patternUnits="userSpaceOnUse">
                <circle cx="10" cy="10" r="1" fill="currentColor" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill={`url(#${dotGridId})`} />
          </svg>
        ) : null}
        {mode === "sketch" ? (
          beforeImage ? (
            <img
              src={beforeImage.url}
              alt={beforeImage.name}
              draggable={false}
              className="pointer-events-none absolute select-none"
              style={imagePercentStyle(beforeImage, canvasSize)}
            />
          ) : null
        ) : (
          <>
            <div className="pointer-events-none absolute inset-0 bg-muted/20">
              {afterImage ? (
                <img
                  src={afterImage.url}
                  alt={afterImage.name}
                  draggable={false}
                  className="pointer-events-none absolute select-none"
                  style={imagePercentStyle(afterImage, canvasSize)}
                />
              ) : (
                <div className="flex size-full items-center justify-end pr-6 sm:pr-10">
                  <div className="flex max-w-44 flex-col items-center gap-1.5 text-center text-muted-foreground">
                    <ImagePlusIcon className="size-5 opacity-60" aria-hidden="true" />
                    <span className="text-xs font-medium">
                      <T>After image</T>
                    </span>
                    <span className="text-2xs opacity-80">
                      <T>Paste or drop here</T>
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div
              className="pointer-events-none absolute inset-0 bg-background"
              style={{ clipPath: `inset(0 ${(1 - splitRatio) * 100}% 0 0)` }}
            >
              {beforeImage ? (
                <img
                  src={beforeImage.url}
                  alt={beforeImage.name}
                  draggable={false}
                  className="pointer-events-none absolute select-none"
                  style={imagePercentStyle(beforeImage, canvasSize)}
                />
              ) : (
                <div className="flex size-full items-center justify-start pl-6 sm:pl-10">
                  <div className="flex max-w-44 flex-col items-center gap-1.5 text-center text-muted-foreground">
                    <ImagePlusIcon className="size-5 opacity-60" aria-hidden="true" />
                    <span className="text-xs font-medium">
                      <T>Before image</T>
                    </span>
                    <span className="text-2xs opacity-80">
                      <T>Paste or drop here</T>
                    </span>
                  </div>
                </div>
              )}
            </div>

            {splitRatio > 0.14 ? (
              <button
                type="button"
                onClick={() => onRequestSlotUpload("before")}
                className="absolute start-2.5 top-2.5 z-20 inline-flex items-center gap-1 rounded-full bg-black/75 px-2.5 py-1 text-2xs font-semibold text-white ring-1 ring-white/20 backdrop-blur-xs transition-opacity hover:bg-black/90 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span>{gt({ context: "before/after comparison label" })`Before`}</span>
                {!beforeImage ? (
                  <UploadIcon className="size-3 opacity-80" aria-hidden="true" />
                ) : null}
              </button>
            ) : null}

            {splitRatio < 0.86 ? (
              <button
                type="button"
                onClick={() => onRequestSlotUpload("after")}
                className="absolute end-2.5 top-2.5 z-20 inline-flex items-center gap-1 rounded-full bg-black/75 px-2.5 py-1 text-2xs font-semibold text-white ring-1 ring-white/20 backdrop-blur-xs transition-opacity hover:bg-black/90 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span>{gt({ context: "before/after comparison label" })`After`}</span>
                {!afterImage ? (
                  <UploadIcon className="size-3 opacity-80" aria-hidden="true" />
                ) : null}
              </button>
            ) : null}
          </>
        )}

        {isBlankCanvas && marks.length === 0 ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 p-6 text-center text-muted-foreground">
            <p className="text-sm font-medium text-foreground/80">
              <T>Draw on the canvas or paste a screenshot</T>
            </p>
            <p className="text-xs">
              {gt`Press ${{ shortcut: pasteShortcutLabel }} to paste, drop an image file, or start sketching.`}
            </p>
          </div>
        ) : null}

        <svg
          data-slot="sketch-canvas"
          viewBox={`0 0 ${canvasSize.width} ${canvasSize.height}`}
          preserveAspectRatio="none"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
          role="img"
          aria-label={
            mode === "compare"
              ? gt`Before and after comparison annotation canvas`
              : beforeImage
                ? gt`Annotation canvas for ${{ name: beforeImage.name }}`
                : gt`Freehand sketch canvas`
          }
          className={cn(
            "absolute inset-0 z-10 size-full touch-none",
            disabled ? "cursor-wait" : "cursor-crosshair",
          )}
          onPointerDown={onCanvasPointerDown}
          onPointerMove={onCanvasPointerMove}
          onPointerUp={(event) => finishCanvasDraft(event, true)}
          onPointerCancel={(event) => finishCanvasDraft(event, false)}
          onLostPointerCapture={(event) => {
            if (event.target === event.currentTarget) finishCanvasDraft(event, true);
          }}
        >
          {marks.map((mark) =>
            mark.kind === "box" ? (
              <rect
                key={mark.id}
                x={mark.rect.x}
                y={mark.rect.y}
                width={mark.rect.width}
                height={mark.rect.height}
                rx={mark.radius}
                stroke={mark.color}
                strokeWidth={mark.width}
              />
            ) : (
              <path key={mark.id} d={mark.path} stroke={mark.color} strokeWidth={mark.width} />
            ),
          )}
          <g ref={liveLayerRef} />
        </svg>

        {mode === "compare" ? (
          <div
            role="slider"
            tabIndex={0}
            aria-label={gt`Before and after comparison divider`}
            aria-orientation="horizontal"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={splitPercent}
            aria-valuetext={gt`${{ percent: splitPercent }}% before`}
            className="group absolute inset-y-0 z-20 -ml-3 flex w-6 cursor-ew-resize touch-none items-center justify-center outline-none"
            style={{ left: `${splitRatio * 100}%` }}
            onPointerDown={onDividerPointerDown}
            onPointerMove={onDividerPointerMove}
            onPointerUp={onDividerPointerEnd}
            onPointerCancel={onDividerPointerEnd}
            onKeyDown={onDividerKeyDown}
          >
            <span
              aria-hidden="true"
              className="pointer-events-none h-full w-0.5 bg-white ring-1 ring-black/35"
            />
            <span
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute flex size-7 items-center justify-center rounded-full border border-border bg-popover text-foreground shadow-md transition-transform group-hover:scale-105 group-focus-visible:ring-2 group-focus-visible:ring-inset group-focus-visible:ring-ring",
                isDraggingDivider && "scale-110 ring-2 ring-inset ring-ring",
              )}
            >
              <GripVerticalIcon className="size-3.5" />
            </span>
          </div>
        ) : null}

        {isDraggingFile ? (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center border-2 border-dashed border-primary bg-primary/10 backdrop-blur-xs">
            <div className="rounded-lg border border-border bg-popover/95 px-4 py-2 text-sm font-medium text-popover-foreground shadow-md">
              {dropTargetLabel}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
