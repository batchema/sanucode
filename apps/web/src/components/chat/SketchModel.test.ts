import { describe, expect, it } from "vite-plus/test";
import {
  buildArrowPath,
  buildBoxRect,
  buildPenPath,
  clampSplitRatio,
  computeCanvasSize,
  computeContainRect,
  constrainPointToAngle,
  DEFAULT_SKETCH_SIZE,
  MAX_SKETCH_DIMENSION,
  resolvePasteTargetSlot,
} from "./SketchModel";

describe("SketchModel", () => {
  it("computes canvas sizes for blank, single, oversized, and compare images", () => {
    expect(computeCanvasSize("sketch", null, null)).toEqual(DEFAULT_SKETCH_SIZE);
    expect(computeCanvasSize("sketch", { width: 800, height: 600 }, null)).toEqual({
      width: 800,
      height: 600,
    });
    expect(computeCanvasSize("sketch", { width: 4800, height: 2400 }, null)).toEqual({
      width: MAX_SKETCH_DIMENSION,
      height: MAX_SKETCH_DIMENSION / 2,
    });
    expect(
      computeCanvasSize("compare", { width: 1000, height: 700 }, { width: 1600, height: 900 }),
    ).toEqual({
      width: 1600,
      height: 900,
    });
    expect(computeCanvasSize("compare", null, { width: 640, height: 480 })).toEqual({
      width: 640,
      height: 480,
    });
  });

  it("contain-fits images uniformly and centers them", () => {
    expect(computeContainRect({ width: 400, height: 200 }, { width: 400, height: 400 })).toEqual({
      x: 0,
      y: 100,
      width: 400,
      height: 200,
    });
    expect(computeContainRect({ width: 200, height: 400 }, { width: 400, height: 400 })).toEqual({
      x: 100,
      y: 0,
      width: 200,
      height: 400,
    });
  });

  it("builds valid arrows, boxes, and pen paths while ignoring degenerate drags", () => {
    const bounds = { width: 500, height: 400 };
    expect(buildArrowPath({ x: 10, y: 10 }, { x: 11, y: 11 }, 4, bounds)).toBeNull();
    const arrow = buildArrowPath({ x: 20, y: 20 }, { x: 200, y: 120 }, 4, bounds);
    expect(arrow).toMatch(/^M 20 20 L 200 120 M /);

    const snapped = constrainPointToAngle({ x: 100, y: 100 }, { x: 200, y: 110 });
    expect(snapped).toEqual({ x: 200.5, y: 100 });

    expect(buildBoxRect({ x: 50, y: 50 }, { x: 52, y: 51 }, false, bounds)).toBeNull();
    expect(buildBoxRect({ x: 200, y: 150 }, { x: 80, y: 50 }, false, bounds)).toEqual({
      x: 80,
      y: 50,
      width: 120,
      height: 100,
    });
    expect(buildBoxRect({ x: 100, y: 100 }, { x: 180, y: 130 }, true, bounds)).toEqual({
      x: 100,
      y: 100,
      width: 80,
      height: 80,
    });

    expect(buildPenPath([{ x: 30, y: 40 }], [], "M 30 40 L 30 40")).toBe("M 30 40 L 30.1 40");
  });

  it("clamps split ratios and resolves paste target slots", () => {
    expect(clampSplitRatio(-0.5)).toBe(0);
    expect(clampSplitRatio(1.4)).toBe(1);
    expect(clampSplitRatio(Number.NaN)).toBe(0.5);

    expect(resolvePasteTargetSlot("sketch", true, false, "after")).toBe("before");
    expect(resolvePasteTargetSlot("compare", false, false, "after")).toBe("before");
    expect(resolvePasteTargetSlot("compare", true, false, "before")).toBe("after");
    expect(resolvePasteTargetSlot("compare", true, true, "before")).toBe("before");
    expect(resolvePasteTargetSlot("compare", true, true, "after")).toBe("after");
  });
});
