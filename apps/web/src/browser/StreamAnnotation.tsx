import type {
  PreviewAnnotationElementTarget,
  PreviewAnnotationPoint,
  PreviewAnnotationRect,
  PreviewAnnotationRegionTarget,
  PreviewAnnotationStrokeTarget,
  PreviewAnnotationSubmission,
  PreviewAnnotationSubmissionResult,
} from "@t3tools/contracts/ipc";
import { withoutPreviewAssetToken } from "@t3tools/shared/previewAssetUrl";
import { useGT } from "gt-react";
import { MousePointerClick, Pencil, Send, SquareDashed, Undo2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import {
  addStrokePoint,
  startStroke,
  strokeBounds,
  type StrokeGeometry,
} from "~/lib/annotationStroke";
import { randomUUID } from "~/lib/utils";
import { readPreviewAnnotationTheme } from "./annotationTheme";
import { type AnnotationFrame, streamPagePoint } from "./ServerBrowserSurface";

type Mark =
  | PreviewAnnotationElementTarget
  | PreviewAnnotationRegionTarget
  | PreviewAnnotationStrokeTarget;
type Tool = "element" | "region" | "draw";

function bounds(a: PreviewAnnotationPoint, b: PreviewAnnotationPoint): PreviewAnnotationRect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

function paint(
  canvas: HTMLCanvasElement,
  frame: AnnotationFrame,
  marks: readonly Mark[],
  color: string,
  lineWidth: number,
) {
  const ctx = canvas.getContext("2d")!;
  ctx.resetTransform();
  ctx.drawImage(frame.canvas, 0, 0);
  ctx.scale(canvas.width / frame.viewport.width, canvas.height / frame.viewport.height);
  ctx.lineCap = ctx.lineJoin = "round";
  for (const mark of marks) {
    if ("points" in mark) {
      ctx.strokeStyle = mark.color;
      ctx.lineWidth = mark.width;
      ctx.beginPath();
      ctx.moveTo(mark.points[0]!.x, mark.points[0]!.y);
      for (const point of mark.points) ctx.lineTo(point.x, point.y);
      ctx.stroke();
    } else {
      const { x, y, width, height } = mark.rect;
      ctx.strokeStyle = ctx.fillStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.globalAlpha = 0.12;
      ctx.fillRect(x, y, width, height);
      ctx.globalAlpha = 1;
      ctx.strokeRect(x, y, width, height);
    }
  }
}

function crop(canvas: HTMLCanvasElement, frame: AnnotationFrame, marks: readonly Mark[]) {
  const rects = marks.map((mark) => ("rect" in mark ? mark.rect : mark.bounds));
  const { width, height } = frame.viewport;
  const x = Math.max(0, Math.floor(Math.min(...rects.map((r) => r.x))) - 32);
  const y = Math.max(0, Math.floor(Math.min(...rects.map((r) => r.y))) - 32);
  const w = Math.min(width, Math.ceil(Math.max(...rects.map((r) => r.x + r.width))) + 32) - x;
  const h = Math.min(height, Math.ceil(Math.max(...rects.map((r) => r.y + r.height))) + 32) - y;
  const output = document.createElement("canvas");
  const sx = canvas.width / width;
  const sy = canvas.height / height;
  const scale = Math.min(1, 1600 / Math.max(w * sx, h * sy));
  output.width = Math.round(w * sx * scale);
  output.height = Math.round(h * sy * scale);
  output
    .getContext("2d")!
    .drawImage(canvas, x * sx, y * sy, w * sx, h * sy, 0, 0, output.width, output.height);
  return {
    dataUrl: output.toDataURL(),
    width: output.width,
    height: output.height,
    cropRect: { x, y, width: w, height: h },
  };
}

export function StreamAnnotation({
  frame,
  url,
  title,
  canSend,
  onSubmit,
  onCancel,
}: {
  frame: AnnotationFrame;
  url: string;
  title: string | null;
  canSend: boolean;
  onSubmit: (result: PreviewAnnotationSubmissionResult) => void;
  onCancel: () => void;
}) {
  const gt = useGT();
  const [tool, setTool] = useState<Tool>(frame.pick ? "element" : "region");
  const [marks, setMarks] = useState<Mark[]>([]);
  const [comment, setComment] = useState("");
  const [pending, setPending] = useState(false);
  const [color] = useState(() => readPreviewAnnotationTheme().primary);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{
    pointerId: number;
    start: PreviewAnnotationPoint;
    scale: number;
    stroke: StrokeGeometry;
  } | null>(null);
  const origin = URL.parse(url)?.origin ?? "";
  const clean = (text: string) => withoutPreviewAssetToken(text, origin);
  const pageUrl = clean(url);
  const pageTitle = title ? clean(title) : null;
  const lineWidth = Math.max(2, (2 * frame.viewport.width) / frame.canvas.width);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Repaint the frozen page and accepted marks after edits and undo.
  useLayoutEffect(() => {
    const canvas = canvasRef.current!;
    paint(canvas, frame, marks, color, lineWidth);
  }, [frame, marks, color, lineWidth]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Move keyboard focus out of the page so Escape cancels the editor.
  useLayoutEffect(() => {
    canvasRef.current?.focus({ preventScroll: true });
  }, []);

  const select = async (point: PreviewAnnotationPoint) => {
    if (!frame.pick) return;
    setPending(true);
    const result = await frame.pick(point.x, point.y);
    setPending(false);
    if (!result) {
      if (canvasRef.current)
        toastManager.add({ type: "error", title: gt`Could not capture the picked element` });
      return;
    }
    const { rect, tagName, selector, htmlPreview, styles } = result;
    const element = {
      pageUrl,
      pageTitle,
      tagName,
      selector: clean(selector),
      htmlPreview: clean(htmlPreview),
      styles: clean(styles),
      componentName: null,
      source: null,
      stack: [],
      pickedAt: new Date().toISOString(),
    };
    setMarks((previous) => [...previous, { id: randomUUID(), element, rect }]);
  };

  const pointer = (event: PointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const down = event.type === "pointerdown";
    const point = streamPagePoint(canvas, frame.viewport, event.clientX, event.clientY, !down);
    if (!point || pending) return;
    const { x, y, scale } = point;
    if (down) {
      if (event.button !== 0 || drag.current) return;
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(event.pointerId);
      drag.current = {
        pointerId: event.pointerId,
        start: { x, y },
        scale,
        stroke: startStroke({ x, y }),
      };
      return;
    }
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const up = event.type === "pointerup";
    if (up || event.type === "pointercancel") drag.current = null;
    if (event.type === "pointercancel") {
      paint(canvas, frame, marks, color, lineWidth);
      return;
    }
    const { start, stroke } = active;
    if (tool === "draw") {
      const ctx = canvas.getContext("2d")!;
      const last = stroke.points[stroke.points.length - 1]!;
      ctx.strokeStyle = color;
      ctx.lineWidth = 4 * active.scale;
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(x, y);
      ctx.stroke();
      addStrokePoint(stroke, { x, y });
      if (up)
        setMarks([
          ...marks,
          {
            id: randomUUID(),
            color,
            width: ctx.lineWidth,
            points: stroke.points,
            bounds: strokeBounds(stroke, ctx.lineWidth),
          },
        ]);
      return;
    }
    const rect = bounds(start, point);
    if (tool === "element" && Math.hypot(rect.width, rect.height) < 4 * active.scale) {
      paint(canvas, frame, marks, color, lineWidth);
      if (up) void select(start);
      return;
    }
    const region = { id: "", rect };
    if (up) {
      if (rect.width && rect.height) setMarks([...marks, { ...region, id: randomUUID() }]);
      else paint(canvas, frame, marks, color, lineWidth);
    } else paint(canvas, frame, [...marks, region], color, lineWidth);
  };

  const submit = (submission: PreviewAnnotationSubmission) => {
    if (!marks.length || pending || drag.current) return;
    let screenshot = null;
    try {
      screenshot = crop(canvasRef.current!, frame, marks);
    } catch {
      // The composer keeps the selection even if the browser could not encode a crop.
    }
    onSubmit({
      submission,
      screenshotFailed: !screenshot,
      annotation: {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        pageUrl,
        pageTitle,
        comment: comment.trim(),
        elements: marks.filter((m): m is PreviewAnnotationElementTarget => "element" in m),
        regions: marks.filter(
          (m): m is PreviewAnnotationRegionTarget => "rect" in m && !("element" in m),
        ),
        strokes: marks.filter((m) => "points" in m),
        styleChanges: [],
        screenshot,
      },
    });
  };
  const disabled = !marks.length || pending;
  const selected = marks.findLast(
    (mark): mark is PreviewAnnotationElementTarget => "element" in mark,
  )?.element;
  const tools = [
    { key: "element", label: gt`Select element`, Icon: MousePointerClick },
    { key: "region", label: gt`Select region`, Icon: SquareDashed },
    { key: "draw", label: gt`Draw`, Icon: Pencil },
  ] as const;
  return (
    <div
      className="absolute inset-0 z-30 flex flex-col bg-background"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="flex items-center gap-1 border-b p-1.5">
        {tools.map(({ key, label, Icon }) =>
          key === "element" && !frame.pick ? null : (
            <SharedTooltipTrigger
              key={key}
              label={label}
              render={
                <Button
                  size="icon-sm"
                  variant={key === tool ? "secondary" : "ghost"}
                  aria-pressed={key === tool}
                  aria-label={label}
                  onClick={() => setTool(key)}
                />
              }
            >
              <Icon className={key === tool ? "text-primary" : undefined} />
            </SharedTooltipTrigger>
          ),
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={disabled}
          aria-label={gt`Undo`}
          onClick={() => setMarks(marks.slice(0, -1))}
        >
          <Undo2 />
        </Button>
        <span
          className="min-w-0 flex-1 truncate px-1 font-mono text-xs text-muted-foreground"
          dir="auto"
        >
          {selected?.selector ?? selected?.tagName}
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Cancel annotation`}
          onClick={onCancel}
        >
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <canvas
          ref={canvasRef}
          width={frame.canvas.width}
          height={frame.canvas.height}
          className="block size-full touch-none cursor-crosshair object-contain outline-none"
          tabIndex={0}
          aria-label={gt`Annotate preview`}
          onPointerDown={pointer}
          onPointerMove={pointer}
          onPointerUp={pointer}
          onPointerCancel={pointer}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1 border-t p-2">
        <Input
          className="min-w-24 flex-1"
          placeholder={gt`Add a comment`}
          aria-label={gt`Add a comment`}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing)
              submit(canSend && (event.metaKey || event.ctrlKey) ? "send" : "attach");
          }}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => submit("attach")}
        >{gt`Attach to chat`}</Button>
        {canSend ? (
          <Button
            size="icon-sm"
            aria-label={gt`Send`}
            disabled={disabled}
            onClick={() => submit("send")}
          >
            <Send />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
