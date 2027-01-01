import {
  type CanvasElement,
  CanvasError,
  type CanvasFile,
  compareCanvasElements,
} from "@t3tools/contracts/canvas";
import * as Schema from "effect/Schema";
import { generateKeyBetween } from "fractional-indexing";

// Agents write and read a small vocabulary; this converts it to and from Excalidraw's elements.
// Excalidraw itself needs a DOM, so text sizes here are estimates that the editor measures again.

const EXCALIFONT = 5;
const LINE_HEIGHT = 1.25;
const TEXT_PADDING = 5;
const ARROW_GAP = 6;
const DEFAULT_STROKE = "#1e1e1e";
const DEFAULT_FONT_SIZE = 20;
/** Bounds one read's tokens; an agent can still address what it wrote by id. */
const MAX_DESCRIBED_ELEMENTS = 400;

const Coordinate = Schema.Finite.check(Schema.isBetween({ minimum: -100_000, maximum: 100_000 }));
const Size = Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 20_000 }));
const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100));
const Color = Schema.String.check(Schema.isMaxLength(30));

export const AgentCanvasElement = Schema.Struct({
  id: Id.annotate({
    description: "Yours to choose. An existing id changes only the given fields.",
  }),
  type: Schema.optionalKey(
    Schema.Literals(["rectangle", "ellipse", "diamond", "text", "arrow", "line"]).annotate({
      description: "Required for a new element.",
    }),
  ),
  x: Schema.optionalKey(Coordinate.annotate({ description: "Left edge." })),
  y: Schema.optionalKey(Coordinate.annotate({ description: "Top edge; y grows downward." })),
  width: Schema.optionalKey(Size.annotate({ description: "Omit to fit the text." })),
  height: Schema.optionalKey(Size),
  text: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(4000)).annotate({
      description: "A text's content, or the label centred in a shape or on an arrow.",
    }),
  ),
  from: Schema.optionalKey(Id.annotate({ description: "Arrow: id of the shape it starts at." })),
  to: Schema.optionalKey(Id.annotate({ description: "Arrow: id of the shape it points to." })),
  points: Schema.optionalKey(
    Schema.Array(Schema.Tuple([Coordinate, Coordinate]))
      .check(Schema.isMaxLength(200))
      .annotate({
        description:
          "Line or arrow: canvas [x, y] points. With from/to, only the bends in between.",
      }),
  ),
  stroke: Schema.optionalKey(Color.annotate({ description: "Outline and text, as #hex." })),
  fill: Schema.optionalKey(Color.annotate({ description: "#hex or transparent." })),
  strokeStyle: Schema.optionalKey(Schema.Literals(["solid", "dashed", "dotted"])),
  fontSize: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 8, maximum: 200 })).annotate({
      description: `Default ${DEFAULT_FONT_SIZE}.`,
    }),
  ),
});
export type AgentCanvasElement = typeof AgentCanvasElement.Type;

const invalid = (message: string) => new CanvasError({ reason: "invalid", message });

type Point = readonly [number, number];
type Draft = Record<string, unknown> & { id: string; type: string };

const num = (value: unknown, fallback = 0) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const str = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const isPoint = (value: unknown): value is Point =>
  Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number";
const pointsOf = (element: Draft): ReadonlyArray<Point> =>
  (Array.isArray(element.points) ? element.points.filter(isPoint) : []).map(
    ([x, y]) => [num(element.x) + x, num(element.y) + y] as const,
  );
const bindingId = (binding: unknown) =>
  typeof binding === "object" && binding !== null && "elementId" in binding
    ? str(binding.elementId)
    : "";
const isLinear = (element: Draft) => element.type === "arrow" || element.type === "line";
const isLabelled = (type: string) =>
  type === "rectangle" || type === "ellipse" || type === "diamond" || type === "arrow";
const boundOf = (element: Draft) =>
  (Array.isArray(element.boundElements) ? element.boundElements : []) as ReadonlyArray<{
    readonly id: string;
    readonly type: string;
  }>;

/** Excalifont's average advance, a little wide so labels do not overflow; CJK glyphs are square. */
const textWidth = (line: string, fontSize: number) => {
  let units = 0;
  for (const character of line) units += character.codePointAt(0)! > 0x2e7f ? 1 : 0.56;
  return units * fontSize;
};

function wrap(text: string, maxWidth: number, fontSize: number): string {
  return text
    .split("\n")
    .flatMap((paragraph) => {
      const lines: string[] = [];
      let line = "";
      for (const word of paragraph.split(" ")) {
        const next = line === "" ? word : `${line} ${word}`;
        if (line !== "" && textWidth(next, fontSize) > maxWidth) {
          lines.push(line);
          line = word;
        } else {
          line = next;
        }
      }
      return [...lines, line];
    })
    .join("\n");
}

const measure = (text: string, fontSize: number) => {
  const lines = text.split("\n");
  return {
    width: Math.max(...lines.map((line) => textWidth(line, fontSize))),
    height: lines.length * fontSize * LINE_HEIGHT,
  };
};

/** How much of a shape's box its label may use. */
const labelRatio = (type: string) =>
  type === "ellipse" ? Math.SQRT1_2 : type === "diamond" ? 0.5 : 1;

const center = (element: Draft): Point => [
  num(element.x) + num(element.width) / 2,
  num(element.y) + num(element.height) / 2,
];

/** Where the line from a shape's centre toward `target` leaves it, plus the arrow's gap. */
function edgeToward(shape: Draft, target: Point): Point {
  const [cx, cy] = center(shape);
  const dx = target[0] - cx;
  const dy = target[1] - cy;
  const distance = Math.hypot(dx, dy);
  if (distance === 0) return [cx, cy];
  const rx = Math.max(num(shape.width) / 2, 1);
  const ry = Math.max(num(shape.height) / 2, 1);
  const scale =
    shape.type === "ellipse"
      ? 1 / Math.hypot(dx / rx, dy / ry)
      : shape.type === "diamond"
        ? 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry)
        : Math.min(rx / Math.abs(dx || 1e-9), ry / Math.abs(dy || 1e-9));
  // Overlapping shapes: never let the end pass the target.
  const reach = Math.min(scale + ARROW_GAP / distance, 1);
  return [cx + dx * reach, cy + dy * reach];
}

const touches = (shape: Draft, [x, y]: Point) =>
  Math.abs(x - center(shape)[0]) <= num(shape.width) / 2 + ARROW_GAP &&
  Math.abs(y - center(shape)[1]) <= num(shape.height) / 2 + ARROW_GAP;

/** Applies an agent's changes and returns the elements that differ, ready to save. */
export function applyAgentElements(
  current: ReadonlyArray<CanvasElement>,
  input: {
    readonly elements: ReadonlyArray<AgentCanvasElement>;
    readonly deleteIds: ReadonlyArray<string>;
    readonly now: number;
    readonly random: () => number;
  },
): ReadonlyArray<CanvasElement> {
  const before = new Map(current.map((element) => [element.id, element]));
  const live = new Map<string, Draft>(
    current.filter((element) => !element.isDeleted).map((element) => [element.id, { ...element }]),
  );
  const changed = new Set<string>();
  const deleted = new Set<string>();
  let topIndex = current.reduce<string | null>((top, element) => {
    const index = str(element.index);
    return index !== "" && (top === null || index > top) ? index : top;
  }, null);

  const change = (element: Draft, fields: Record<string, unknown>) => {
    Object.assign(element, fields);
    changed.add(element.id);
  };
  const add = (id: string, type: string, fields: Record<string, unknown>): Draft => {
    topIndex = generateKeyBetween(topIndex, null);
    const element: Draft = {
      id,
      type,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      angle: 0,
      strokeColor: DEFAULT_STROKE,
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: null,
      boundElements: [],
      link: null,
      locked: false,
      seed: input.random(),
      index: topIndex,
      ...fields,
    };
    live.set(id, element);
    changed.add(id);
    return element;
  };
  const labelOf = (element: Draft) =>
    boundOf(element)
      .filter(({ type }) => type === "text")
      .map(({ id }) => live.get(id))
      .find((label) => label !== undefined);
  const unbind = (shapeId: string, id: string) => {
    const shape = live.get(shapeId);
    if (!shape || !boundOf(shape).some((bound) => bound.id === id)) return;
    change(shape, { boundElements: boundOf(shape).filter((bound) => bound.id !== id) });
  };
  const bind = (shape: Draft, id: string, type: "arrow" | "text") => {
    if (boundOf(shape).some((bound) => bound.id === id)) return;
    change(shape, { boundElements: [...boundOf(shape), { id, type }] });
  };
  const remove = (id: string) => {
    const element = live.get(id);
    if (!element) return;
    const label = labelOf(element);
    live.delete(id);
    changed.delete(id);
    deleted.add(id);
    if (label) remove(label.id);
    unbind(str(element.containerId), id);
    for (const key of ["startBinding", "endBinding"]) unbind(bindingId(element[key]), id);
  };
  const unbindDeleted = () => {
    if (deleted.size === 0) return;
    for (const arrow of live.values()) {
      for (const key of ["startBinding", "endBinding"]) {
        const id = bindingId(arrow[key]);
        if (deleted.has(id) && !live.has(id)) change(arrow, { [key]: null });
      }
    }
  };

  const fitText = (text: Draft) => {
    // A text the user gave a fixed width keeps it and wraps.
    const wraps = text.autoResize === false;
    const fontSize = num(text.fontSize, DEFAULT_FONT_SIZE);
    const original = str(text.originalText);
    const shown = wraps ? wrap(original, num(text.width), fontSize) : original;
    const size = measure(shown, fontSize);
    change(text, {
      text: shown,
      height: size.height,
      ...(wraps ? {} : { width: size.width }),
    });
  };

  const placeLabel = (element: Draft, sized: boolean) => {
    const label = labelOf(element);
    if (!label) return;
    const fontSize = num(label.fontSize, DEFAULT_FONT_SIZE);
    const original = str(label.originalText);
    if (element.type === "arrow") {
      const points = pointsOf(element);
      const middle = points[Math.floor(points.length / 2)] ?? [num(element.x), num(element.y)];
      const other = points[Math.floor(points.length / 2) - 1] ?? middle;
      const [mx, my] =
        points.length % 2 === 0 ? [(middle[0] + other[0]) / 2, (middle[1] + other[1]) / 2] : middle;
      const size = measure(original, fontSize);
      change(label, {
        text: original,
        ...size,
        x: mx - size.width / 2,
        y: my - size.height / 2,
      });
      return;
    }
    const ratio = labelRatio(element.type);
    if (!sized) {
      const natural = measure(original, fontSize);
      change(element, {
        width: Math.max(120, Math.ceil((natural.width + 40) / ratio)),
        height: Math.max(60, Math.ceil((natural.height + 30) / ratio)),
      });
    }
    const maxWidth = num(element.width) * ratio - TEXT_PADDING * 2;
    const shown = wrap(original, maxWidth, fontSize);
    const size = measure(shown, fontSize);
    const needed = Math.ceil((size.height + TEXT_PADDING * 2) / ratio);
    if (needed > num(element.height)) change(element, { height: needed });
    const [cx, cy] = center(element);
    change(label, { text: shown, ...size, x: cx - size.width / 2, y: cy - size.height / 2 });
  };

  const route = (arrow: Draft, given: ReadonlyArray<Point>) => {
    const start = live.get(bindingId(arrow.startBinding));
    const end = live.get(bindingId(arrow.endBinding));
    // Agents often repeat the ends on the shapes' edges, which would bend the arrow into itself.
    const from = start ? given.findIndex((point) => !touches(start, point)) : 0;
    const to = end ? given.findLastIndex((point) => !touches(end, point)) + 1 : given.length;
    const bends = from === -1 ? [] : given.slice(from, to);
    const path = [...(start ? [center(start)] : []), ...bends, ...(end ? [center(end)] : [])];
    if (path.length < 2) {
      throw invalid(`${arrow.id} needs two ends: give from and to, or at least two points.`);
    }
    const ends = [...path];
    if (start) ends[0] = edgeToward(start, path[1]!);
    if (end) ends[ends.length - 1] = edgeToward(end, path[path.length - 2]!);
    const [x, y] = ends[0]!;
    const xs = ends.map((point) => point[0]);
    const ys = ends.map((point) => point[1]);
    change(arrow, {
      x,
      y,
      points: ends.map((point) => [point[0] - x, point[1] - y]),
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
    });
    placeLabel(arrow, true);
  };
  const bendsOf = (arrow: Draft) =>
    pointsOf(arrow).slice(
      live.has(bindingId(arrow.startBinding)) ? 1 : 0,
      live.has(bindingId(arrow.endBinding)) ? -1 : undefined,
    );

  for (const id of input.deleteIds) remove(id);
  // Before anything is drawn, since a new element may take a deleted one's id.
  unbindDeleted();

  const moved = new Set<string>();
  for (const given of input.elements) {
    let element = live.get(given.id);
    const isNew = element === undefined;
    if (element === undefined) {
      if (given.type === undefined) {
        throw invalid(`There is no element ${given.id}. Give its type to create it.`);
      }
      if (given.type === "text" && (given.text ?? "") === "") {
        throw invalid(`${given.id} is a text without any text.`);
      }
      element = add(given.id, given.type, {
        ...(given.type === "rectangle" ? { roundness: { type: 3 } } : {}),
        ...(given.type === "diamond" ? { roundness: { type: 2 } } : {}),
        ...(given.type === "text"
          ? {
              fontFamily: EXCALIFONT,
              fontSize: DEFAULT_FONT_SIZE,
              lineHeight: LINE_HEIGHT,
              textAlign: "left",
              verticalAlign: "top",
              containerId: null,
              autoResize: given.width === undefined,
              ...(given.width === undefined ? {} : { width: given.width }),
            }
          : {}),
        ...(given.type === "arrow" || given.type === "line"
          ? {
              points: [],
              lastCommittedPoint: null,
              startBinding: null,
              endBinding: null,
              startArrowhead: null,
              endArrowhead: given.type === "arrow" ? "arrow" : null,
              ...(given.type === "arrow" ? { elbowed: false, roundness: { type: 2 } } : {}),
            }
          : { width: 120, height: 60 }),
      });
    } else if (given.type !== undefined && given.type !== element.type) {
      throw invalid(
        `${given.id} is a ${element.type}. Delete it, or use another id for a ${given.type}.`,
      );
    }
    change(element, {
      ...(given.x === undefined || isLinear(element) ? {} : { x: given.x }),
      ...(given.y === undefined || isLinear(element) ? {} : { y: given.y }),
      ...(given.width === undefined || isLinear(element) ? {} : { width: given.width }),
      ...(given.height === undefined || isLinear(element) ? {} : { height: given.height }),
      ...(given.stroke === undefined ? {} : { strokeColor: given.stroke }),
      ...(given.fill === undefined ? {} : { backgroundColor: given.fill, fillStyle: "solid" }),
      ...(given.strokeStyle === undefined ? {} : { strokeStyle: given.strokeStyle }),
    });
    moved.add(element.id);

    if (element.type === "text") {
      change(element, {
        ...(given.text === undefined ? {} : { originalText: given.text }),
        ...(given.fontSize === undefined ? {} : { fontSize: given.fontSize }),
        ...(given.width === undefined ? {} : { autoResize: false }),
      });
      if (given.text === "") remove(element.id);
      else fitText(element);
      continue;
    }

    if (isLabelled(element.type)) {
      let label = labelOf(element);
      if (given.text === "" && label) {
        remove(label.id);
        label = undefined;
      } else if (given.text && !label) {
        label = add(`${element.id}:label`, "text", {
          fontFamily: EXCALIFONT,
          fontSize: DEFAULT_FONT_SIZE,
          lineHeight: LINE_HEIGHT,
          textAlign: "center",
          verticalAlign: "middle",
          containerId: element.id,
          autoResize: true,
        });
        bind(element, label.id, "text");
      }
      if (label) {
        change(label, {
          ...(given.text === undefined ? {} : { originalText: given.text }),
          ...(given.fontSize === undefined ? {} : { fontSize: given.fontSize }),
          ...(given.stroke === undefined ? {} : { strokeColor: given.stroke }),
        });
      }
      if (element.type !== "arrow") {
        placeLabel(element, !isNew || (given.width !== undefined && given.height !== undefined));
        // One given side stays; the label only decided the other.
        if (isNew && (given.width !== undefined || given.height !== undefined)) {
          change(element, {
            ...(given.width === undefined ? {} : { width: given.width }),
            ...(given.height === undefined ? {} : { height: given.height }),
          });
          placeLabel(element, true);
        }
      }
    }
  }

  // Emptying a text's content deletes it too.
  unbindDeleted();
  // After every shape has its size, so an arrow may name a shape listed after it.
  for (const given of input.elements) {
    const element = live.get(given.id);
    if (!element || !isLinear(element)) continue;
    const bends = given.points ?? bendsOf(element);
    for (const [key, shapeId] of [
      ["startBinding", given.from],
      ["endBinding", given.to],
    ] as const) {
      if (shapeId === undefined) continue;
      const shape = live.get(shapeId);
      if (element.type !== "arrow" || !shape || isLinear(shape)) {
        throw invalid(
          element.type === "arrow"
            ? `${element.id} connects to ${shapeId}, which is not a shape on this canvas.`
            : `${element.id} is a line. Only an arrow takes from and to.`,
        );
      }
      const previous = bindingId(element[key]);
      change(element, { [key]: { elementId: shapeId, focus: 0, gap: ARROW_GAP } });
      const other = bindingId(element[key === "startBinding" ? "endBinding" : "startBinding"]);
      if (previous !== "" && previous !== shapeId && previous !== other) {
        unbind(previous, element.id);
      }
      bind(shape, element.id, "arrow");
    }
    route(element, bends);
  }
  const drawn = new Set(input.elements.map(({ id }) => id));
  for (const arrow of live.values()) {
    if (arrow.type !== "arrow" || arrow.elbowed === true || drawn.has(arrow.id)) continue;
    const ends = [bindingId(arrow.startBinding), bindingId(arrow.endBinding)];
    if (ends.some((id) => moved.has(id))) route(arrow, bendsOf(arrow));
  }

  const stamp = (element: Draft | CanvasElement, isDeleted: boolean): CanvasElement => ({
    ...element,
    id: element.id,
    type: element.type,
    isDeleted,
    version: (before.get(element.id)?.version ?? 0) + 1,
    versionNonce: input.random(),
    updated: input.now,
  });
  return [
    ...[...deleted].flatMap((id) => {
      const element = before.get(id);
      return element && !live.has(id) ? [stamp(element, true)] : [];
    }),
    ...[...changed].flatMap((id) => {
      const element = live.get(id);
      return element ? [stamp(element, false)] : [];
    }),
  ];
}

const round = (value: unknown) => Math.round(num(value));

const inOrder = (elements: ReadonlyArray<CanvasElement>): ReadonlyArray<Draft> =>
  elements.filter((element) => !element.isDeleted).toSorted(compareCanvasElements);

/** The canvas in the agent's vocabulary, back to front. Labels are folded into their shapes. */
export function describeCanvas(
  elements: ReadonlyArray<CanvasElement>,
  files: ReadonlyArray<CanvasFile>,
) {
  const ordered = inOrder(elements);
  const stored = new Set(files.map(({ id }) => id));
  const byId = new Map(ordered.map((element) => [element.id, element]));
  const labels = new Map(
    ordered.flatMap((element) =>
      element.type === "text" && byId.has(str(element.containerId))
        ? [[str(element.containerId), str(element.originalText, str(element.text))] as const]
        : [],
    ),
  );
  const described = ordered
    .filter((element) => element.type !== "text" || !byId.has(str(element.containerId)))
    .map((element) => {
      const text =
        element.type === "text"
          ? str(element.originalText, str(element.text))
          : (labels.get(element.id) ?? str(element.name));
      const from = bindingId(element.startBinding);
      const to = bindingId(element.endBinding);
      const stroke = str(element.strokeColor, DEFAULT_STROKE);
      const fill = str(element.backgroundColor, "transparent");
      return {
        id: element.id,
        type: element.type,
        x: round(element.x),
        y: round(element.y),
        width: round(element.width),
        height: round(element.height),
        ...(text === "" ? {} : { text }),
        ...(from === "" ? {} : { from }),
        ...(to === "" ? {} : { to }),
        ...(isLinear(element)
          ? { points: pointsOf(element).map(([x, y]) => [Math.round(x), Math.round(y)] as const) }
          : {}),
        ...(stroke === DEFAULT_STROKE ? {} : { stroke }),
        ...(fill === "transparent" ? {} : { fill }),
        ...(element.type === "image"
          ? { image: stored.has(str(element.fileId)) ? "stored" : "missing" }
          : {}),
      };
    });
  return {
    elements: described.slice(0, MAX_DESCRIBED_ELEMENTS),
    ...(described.length > MAX_DESCRIBED_ELEMENTS
      ? { omitted: described.length - MAX_DESCRIBED_ELEMENTS }
      : {}),
  };
}

const escape = (value: unknown) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** A plain drawing of the canvas for an agent to look at: true positions, no hand-drawn strokes. */
export function canvasPicture(
  elements: ReadonlyArray<CanvasElement>,
  files: ReadonlyArray<CanvasFile>,
): { readonly html: string; readonly width: number } | null {
  const ordered = inOrder(elements);
  if (ordered.length === 0) return null;
  const corners = ordered.flatMap((element): ReadonlyArray<Point> => {
    const points = pointsOf(element);
    if (points.length > 0) return points;
    const x = num(element.x);
    const y = num(element.y);
    return [
      [x, y],
      [x + num(element.width), y + num(element.height)],
    ];
  });
  const bounds = corners.reduce(
    (box, [x, y]) => ({
      left: Math.min(box.left, x),
      top: Math.min(box.top, y),
      right: Math.max(box.right, x),
      bottom: Math.max(box.bottom, y),
    }),
    { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
  );
  const margin = 30;
  const width = bounds.right - bounds.left + margin * 2;
  const height = bounds.bottom - bounds.top + margin * 2;
  const scale = Math.min(1, 1400 / width, 1400 / height);
  const images = new Map(files.map((file) => [file.id, file]));
  const arrows = new Set(ordered.flatMap(({ id, type }) => (type === "arrow" ? [id] : [])));
  const shapes = ordered.map((element) => {
    const x = num(element.x);
    const y = num(element.y);
    const w = num(element.width);
    const h = num(element.height);
    const stroke = escape(str(element.strokeColor, DEFAULT_STROKE));
    const dash =
      element.strokeStyle === "dashed" ? "10 8" : element.strokeStyle === "dotted" ? "2 6" : "none";
    const line = `stroke="${stroke}" stroke-width="${num(element.strokeWidth, 2)}" stroke-dasharray="${dash}"`;
    const paint = `fill="${escape(str(element.backgroundColor, "transparent"))}" ${line}`;
    const placed = `opacity="${num(element.opacity, 100) / 100}" transform="rotate(${(num(element.angle) * 180) / Math.PI} ${x + w / 2} ${y + h / 2})"`;
    switch (element.type) {
      case "ellipse":
        return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" ${paint} ${placed}/>`;
      case "diamond":
        return `<polygon points="${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}" ${paint} ${placed}/>`;
      case "text": {
        const fontSize = num(element.fontSize, DEFAULT_FONT_SIZE);
        const anchor =
          element.textAlign === "center"
            ? "middle"
            : element.textAlign === "right"
              ? "end"
              : "start";
        const tx = anchor === "middle" ? x + w / 2 : anchor === "end" ? x + w : x;
        const lines = str(element.text)
          .split("\n")
          .map(
            (text, index) =>
              `<tspan x="${tx}" y="${y + (index + 0.8) * fontSize * LINE_HEIGHT}">${escape(text)}</tspan>`,
          );
        // The editor clears an arrow's line behind its label.
        const backing = arrows.has(str(element.containerId))
          ? `<rect x="${x - 4}" y="${y}" width="${w + 8}" height="${h}" fill="#fff" ${placed}/>`
          : "";
        return `${backing}<text font-size="${fontSize}" text-anchor="${anchor}" fill="${stroke}" ${placed}>${lines.join("")}</text>`;
      }
      case "arrow":
      case "line":
      case "freedraw": {
        const points = pointsOf(element)
          .map((point) => point.join(","))
          .join(" ");
        const heads = `${element.startArrowhead ? ' marker-start="url(#head)"' : ""}${element.endArrowhead ? ' marker-end="url(#head)"' : ""}`;
        return `<polyline points="${points}" ${element.type === "line" ? paint : `fill="none" ${line}`}${heads} ${placed}/>`;
      }
      case "image": {
        const file = images.get(str(element.fileId));
        return file
          ? `<image href="${escape(file.dataURL)}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none" ${placed}/>`
          : "";
      }
      default:
        return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${element.roundness ? 8 : 0}" ${element.type === "rectangle" ? paint : `fill="none" ${line}`} ${placed}/>`;
    }
  });
  const pageWidth = Math.max(240, Math.ceil(width * scale));
  return {
    width: pageWidth,
    html: `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#fff}svg{display:block;font-family:sans-serif}</style></head><body><svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width * scale)}" height="${Math.ceil(height * scale)}" viewBox="${bounds.left - margin} ${bounds.top - margin} ${width} ${height}"><defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1L9 5L1 9" fill="none" stroke="context-stroke" stroke-width="1.5"/></marker></defs>${shapes.join("")}</svg></body></html>`,
  };
}
