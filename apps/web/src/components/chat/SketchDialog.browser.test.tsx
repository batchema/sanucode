import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { SketchDialog } from "./SketchDialog";

function createSolidDataUrl(color: string, width = 240, height = 160): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Expected a 2d canvas context");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return canvas.toDataURL("image/png");
}

async function createSolidImageFile(
  color: string,
  name: string,
  width = 240,
  height = 160,
): Promise<File> {
  const dataUrl = createSolidDataUrl(color, width, height);
  const blob = await (await fetch(dataUrl)).blob();
  return new File([blob], name, { type: "image/png" });
}

async function readPngPixels(file: File): Promise<{
  width: number;
  height: number;
  data: Uint8ClampedArray;
}> {
  const bitmap = await createImageBitmap(file);
  using _bitmap = { [Symbol.dispose]: () => bitmap.close() };
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Expected a 2d canvas context");
  ctx.drawImage(bitmap, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data: imageData.data };
}

async function dragOnElement(
  element: Element,
  fromFrac: [number, number],
  toFrac: [number, number],
): Promise<void> {
  const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
  const box = element.getBoundingClientRect();
  const x1 = frame.left + box.left + box.width * fromFrac[0];
  const y1 = frame.top + box.top + box.height * fromFrac[1];
  const x2 = frame.left + box.left + box.width * toFrac[0];
  const y2 = frame.top + box.top + box.height * toFrac[1];
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: x1,
    y: y1,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: (x1 + x2) / 2,
    y: (y1 + y2) / 2,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: x2,
    y: y2,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: x2,
    y: y2,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
}

describe("SketchDialog", () => {
  it("annotates an initialImage with pen, arrow, box, undo, and exports an annotated PNG", async () => {
    const initialImage = createSolidDataUrl("#ffffff", 240, 160);
    const onAttach = vi.fn((_file: File) => {});
    const onOpenChange = vi.fn();

    await using _screen = await render(
      <SketchDialog
        open
        onOpenChange={onOpenChange}
        initialImage={initialImage}
        onAttach={onAttach}
      />,
      // SketchDialog renders no links and reads no route.
      { router: false },
    );

    const canvas = page.getByRole("img", { name: /Annotation canvas for screenshot\.png/ });
    await expect.element(canvas).toBeVisible();

    const markCount = () =>
      canvas.element().querySelectorAll(":scope > path, :scope > rect").length;

    // Pen stroke
    await dragOnElement(canvas.element(), [0.15, 0.2], [0.45, 0.25]);
    await vi.waitFor(() => expect(markCount()).toBe(1));

    // Arrow mark
    await userEvent.click(page.getByRole("button", { name: "Arrow (A)" }));
    await dragOnElement(canvas.element(), [0.2, 0.5], [0.7, 0.5]);
    await vi.waitFor(() => expect(markCount()).toBe(2));

    // Box mark
    await userEvent.click(page.getByRole("button", { name: "Box (B)" }));
    await dragOnElement(canvas.element(), [0.55, 0.2], [0.85, 0.8]);
    await vi.waitFor(() => expect(markCount()).toBe(3));
    expect(canvas.element().querySelectorAll(":scope > rect").length).toBe(1);

    // Undo removes the box
    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    await vi.waitFor(() => expect(markCount()).toBe(2));
    expect(canvas.element().querySelectorAll(":scope > rect").length).toBe(0);

    // Attach PNG
    await userEvent.click(page.getByRole("button", { name: "Attach PNG" }));
    await vi.waitFor(() => expect(onAttach).toHaveBeenCalledOnce());
    expect(onOpenChange).toHaveBeenCalledWith(false);
    const attachedFile = onAttach.mock.calls[0]?.[0];
    if (!attachedFile) throw new Error("Expected exported PNG file");
    expect(attachedFile.type).toBe("image/png");

    const decoded = await readPngPixels(attachedFile);
    expect(decoded.width).toBe(240);
    expect(decoded.height).toBe(160);
    let redPixels = 0;
    for (let index = 0; index < decoded.data.length; index += 4) {
      const r = decoded.data[index]!;
      const g = decoded.data[index + 1]!;
      const b = decoded.data[index + 2]!;
      if (r > 180 && g < 110 && b < 110) redPixels += 1;
    }
    expect(redPixels).toBeGreaterThan(20);
  });

  it("compares pasted before/after images with an accessible divider and exports the marked split PNG", async () => {
    const beforeDataUrl = createSolidDataUrl("#1d4ed8", 240, 160);
    const afterFile = await createSolidImageFile("#15803d", "after.png", 240, 160);
    const onAttach = vi.fn((_file: File) => {});

    await using _screen = await render(
      <SketchDialog open onOpenChange={vi.fn()} initialImage={beforeDataUrl} onAttach={onAttach} />,
      // SketchDialog renders no links and reads no route.
      { router: false },
    );

    await expect
      .element(page.getByRole("img", { name: /Annotation canvas for screenshot\.png/ }))
      .toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Compare" }));
    const slider = page.getByRole("slider", { name: "Before and after comparison divider" });
    await expect.element(slider).toBeVisible();
    await expect.element(slider).toHaveAttribute("aria-valuenow", "50");

    // Paste the After image through a clipboard paste event.
    await act(async () => {
      const transfer = new DataTransfer();
      transfer.items.add(afterFile);
      document.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: transfer,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect.element(page.getByAltText("after.png")).toBeVisible();

    // Keyboard-adjust the comparison divider from 50% to 60% with Shift+ArrowRight.
    await act(async () => {
      (slider.element() as HTMLElement).focus();
    });
    await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
    await expect.element(slider).toHaveAttribute("aria-valuenow", "60");

    // Pointer-drag the divider handle toward 35% of the surface width.
    const surface = document.querySelector('[data-slot="sketch-surface"]');
    if (!surface) throw new Error("Expected sketch surface");
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const sliderBox = slider.element().getBoundingClientRect();
    const surfaceBox = surface.getBoundingClientRect();
    const targetX = frame.left + surfaceBox.left + surfaceBox.width * 0.35;
    const midY = frame.top + sliderBox.top + sliderBox.height / 2;
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: frame.left + sliderBox.left + sliderBox.width / 2,
      y: midY,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: targetX,
      y: midY,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: targetX,
      y: midY,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await vi.waitFor(() => {
      const value = Number(slider.element().getAttribute("aria-valuenow"));
      expect(value).toBeGreaterThanOrEqual(30);
      expect(value).toBeLessThanOrEqual(40);
    });

    // Draw a red box on top of the comparison canvas.
    const canvas = page.getByRole("img", { name: "Before and after comparison annotation canvas" });
    await userEvent.click(page.getByRole("button", { name: "Box (B)" }));
    await dragOnElement(canvas.element(), [0.3, 0.3], [0.75, 0.75]);
    await vi.waitFor(() =>
      expect(canvas.element().querySelectorAll(":scope > rect").length).toBe(1),
    );

    await userEvent.click(page.getByRole("button", { name: "Attach PNG" }));
    await vi.waitFor(() => expect(onAttach).toHaveBeenCalledOnce());
    const attachedFile = onAttach.mock.calls[0]?.[0];
    if (!attachedFile) throw new Error("Expected exported comparison PNG file");
    expect(attachedFile.name).toBe("comparison-annotated.png");

    const decoded = await readPngPixels(attachedFile);
    expect(decoded.width).toBe(240);
    expect(decoded.height).toBe(160);
    const samplePixel = (x: number, y: number) => {
      const offset = (y * decoded.width + x) * 4;
      return [decoded.data[offset]!, decoded.data[offset + 1]!, decoded.data[offset + 2]!] as const;
    };
    // Far-left middle is blue (Before).
    const [lr, lg, lb] = samplePixel(24, 80);
    expect(lb).toBeGreaterThan(150);
    expect(lr).toBeLessThan(80);
    expect(lg).toBeLessThan(120);

    // Far-right middle is green (After).
    const [rr, rg, rb] = samplePixel(216, 80);
    expect(rg).toBeGreaterThan(100);
    expect(rr).toBeLessThan(80);
    expect(rb).toBeLessThan(90);

    // Red box annotation is baked into the PNG.
    let redPixels = 0;
    for (let index = 0; index < decoded.data.length; index += 4) {
      if (
        decoded.data[index]! > 180 &&
        decoded.data[index + 1]! < 110 &&
        decoded.data[index + 2]! < 110
      ) {
        redPixels += 1;
      }
    }
    expect(redPixels).toBeGreaterThan(20);
  });
});
