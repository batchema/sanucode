import { assert, it } from "@effect/vitest";
import { CanvasId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CanvasElement } from "@t3tools/contracts/canvas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as Sqlite from "../persistence/Sqlite.ts";
import { applyAgentElements, canvasPicture, describeCanvas } from "./agentElements.ts";
import * as Canvases from "./CanvasService.ts";

const threadId = ThreadId.make("thread-1");
const layer = Canvases.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));

const element = (
  id: string,
  version: number,
  versionNonce = 1,
  fields: Record<string, unknown> = {},
): CanvasElement => ({
  id,
  type: "rectangle",
  version,
  versionNonce,
  isDeleted: false,
  ...fields,
});

it.layer(layer)("CanvasService", (it) => {
  it.effect("merges two editors by element and streams each the other's changes", () =>
    Effect.gen(function* () {
      const canvases = yield* Canvases.CanvasService;
      const target = { threadId, canvasId: CanvasId.make("canvas-merge"), title: "Plan" };
      const events = yield* Stream.toQueue(canvases.subscribe({ ...target, writer: "a" }), {
        capacity: "unbounded",
      });
      assert.strictEqual((yield* Queue.take(events)).state, "new");

      yield* canvases.save({
        ...target,
        writer: "b",
        elements: [element("one", 3, 5), element("two", 1)],
        files: [],
      });
      const added = yield* Queue.take(events);
      assert.strictEqual(added.state, "saved");
      assert.deepStrictEqual(added.elements.map(({ id }) => id).toSorted(), ["one", "two"]);

      // A stale version and a tie with a higher nonce both lose; a tie with a lower one wins.
      yield* canvases.save({
        ...target,
        writer: "c",
        elements: [element("one", 3, 9), element("two", 1, 0, { x: 7 })],
        files: [],
      });
      const merged = yield* Queue.take(events);
      assert.deepStrictEqual(
        merged.elements.map(({ id, x }) => [id, x]),
        [["two", 7]],
      );

      // Its own save comes back to no one but the others.
      yield* canvases.save({ ...target, writer: "a", elements: [element("mine", 1)], files: [] });
      yield* canvases.save({ ...target, writer: "b", elements: [element("theirs", 1)], files: [] });
      assert.deepStrictEqual(
        (yield* Queue.take(events)).elements.map(({ id }) => id),
        ["theirs"],
      );
    }),
  );

  it.effect("does not let an open editor save a deleted canvas back", () =>
    Effect.gen(function* () {
      const canvases = yield* Canvases.CanvasService;
      const target = { threadId, canvasId: CanvasId.make("canvas-deleted"), title: "Gone" };
      const save = canvases.save({
        ...target,
        writer: "a",
        elements: [element("x", 1)],
        files: [],
      });
      yield* save;
      yield* canvases.delete(target);
      assert.strictEqual((yield* Effect.flip(save)).reason, "deleted");
      assert.isFalse(
        (yield* canvases.list(threadId)).canvases.some(({ id }) => id === target.canvasId),
      );
      const [event] = yield* canvases
        .subscribe({ ...target, writer: "a" })
        .pipe(Stream.take(1), Stream.runCollect);
      assert.strictEqual(event?.state, "deleted");
      assert.deepStrictEqual(event?.elements, []);
    }),
  );
});

let nonce = 0;
const draw = (
  current: ReadonlyArray<CanvasElement>,
  elements: Parameters<typeof applyAgentElements>[1]["elements"],
  deleteIds: ReadonlyArray<string> = [],
) => {
  const changed = applyAgentElements(current, {
    elements,
    deleteIds,
    now: 0,
    random: () => ++nonce,
  });
  const next = new Map(current.map((entry) => [entry.id, entry]));
  for (const entry of changed) next.set(entry.id, entry);
  return { changed, all: [...next.values()] };
};
const by = (elements: ReadonlyArray<CanvasElement>, id: string) => {
  const found = elements.find((entry) => entry.id === id);
  assert.isDefined(found);
  return found!;
};

it("keeps an agent's arrow attached when a shape moves, without touching the rest", () => {
  const first = draw(
    [],
    [
      // The arrow comes first: it may name shapes listed after it.
      { id: "a-b", type: "arrow", from: "a", to: "b", text: "calls" },
      { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 60, text: "Web" },
      { id: "b", type: "rectangle", x: 300, y: 0, width: 100, height: 60, text: "Server" },
    ],
  );
  const arrow = by(first.all, "a-b");
  assert.deepStrictEqual([arrow.x, arrow.y, arrow.width], [106, 30, 188]);

  const second = draw(first.all, [{ id: "b", x: 0, y: 300 }]);
  const moved = by(second.all, "a-b");
  assert.deepStrictEqual([moved.x, moved.y, moved.height], [50, 66, 228]);
  assert.isFalse(second.changed.some(({ id }) => id === "a" || id === "a:label"));

  const third = draw(second.all, [], ["b"]);
  assert.isTrue(by(third.all, "b:label").isDeleted);
  assert.isNull(by(third.all, "a-b").endBinding);
  assert.deepStrictEqual(
    describeCanvas(third.all, []).elements.map(({ id, text }) => [id, text]),
    [
      ["a-b", "calls"],
      ["a", "Web"],
    ],
  );
});

it("escapes canvas text and colours in the picture an agent sees", () => {
  const { all } = draw(
    [],
    [
      {
        id: "t",
        type: "text",
        x: 0,
        y: 0,
        text: "<script>alert(1)</script>",
        stroke: '"/><script>',
      },
    ],
  );
  assert.notInclude(canvasPicture(all, [])?.html ?? "", "<script>");
});
