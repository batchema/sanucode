import type { PreviewAnnotationStyleChange } from "@t3tools/contracts/ipc";

const properties = [
  "width",
  "height",
  "padding",
  "margin",
  "gap",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "color",
  "background-color",
  "opacity",
  "border-color",
  "border-width",
  "border-style",
  "border-radius",
] as const;

export type StyleProperty = (typeof properties)[number];

export function createStylePreview(element: Element, targetId: string) {
  const changes = new Map<StyleProperty, PreviewAnnotationStyleChange>();
  const original = new Map<StyleProperty, string>();
  let baseline: string | null = null;
  let applied: string | null = null;

  // Capture all values before the first write. Font size can change line height and
  // padding can change width, even when neither has been edited yet.
  const snapshot = () => {
    if (original.size > 0) return;
    const computed = getComputedStyle(element);
    for (const property of properties) {
      original.set(property, computed.getPropertyValue(property).trim());
    }
  };

  const restore = () => {
    if (applied === null || !(element instanceof HTMLElement || element instanceof SVGElement))
      return;
    const { style } = element;
    if (element.getAttribute("style") !== applied) {
      // Keep unrelated inline changes the page made during the preview.
      const before = document.createElement("div").style;
      before.cssText = applied;
      const merged = document.createElement("div").style;
      merged.cssText = baseline ?? "";
      for (const property of new Set([...Array.from(before), ...Array.from(style)])) {
        const value = style.getPropertyValue(property);
        const priority = style.getPropertyPriority(property);
        if (
          value !== before.getPropertyValue(property) ||
          priority !== before.getPropertyPriority(property)
        ) {
          merged.setProperty(property, value, priority);
        }
      }
      baseline = merged.cssText || null;
    }
    if (baseline === null) element.removeAttribute("style");
    else element.setAttribute("style", baseline);
    applied = null;
  };

  const preview = () => {
    if (changes.size === 0 || !(element instanceof HTMLElement || element instanceof SVGElement))
      return;
    if (applied !== null && element.getAttribute("style") !== applied) restore();
    if (applied === null) baseline = element.getAttribute("style");
    for (const { property, value } of changes.values()) {
      element.style.setProperty(property, value, "important");
    }
    applied = element.getAttribute("style");
  };

  const set = (property: StyleProperty, value: string | null) => {
    if (!(element instanceof HTMLElement || element instanceof SVGElement)) return;
    const previousValue = original.get(property) ?? "";
    if (value === null || value === previousValue) {
      if (!changes.has(property)) return;
      restore();
      changes.delete(property);
    } else {
      changes.set(property, { targetId, selector: null, property, previousValue, value });
    }
    if (property === "border-width" && original.get("border-style") === "none") {
      if (changes.has(property)) {
        changes.set("border-style", {
          targetId,
          selector: null,
          property: "border-style",
          previousValue: "none",
          value: "solid",
        });
      } else {
        changes.delete("border-style");
      }
    }
    preview();
  };

  const reset = () => {
    restore();
    changes.clear();
    original.clear();
  };

  return { snapshot, changes, set, restore, preview, reset };
}

export const tuningStyles = `
  .tuning { max-height:min(326px, 50vh, calc(100vh - 100px)); overscroll-behavior:contain; }
  .tuning header, .tuning nav { display:flex; align-items:center; gap:2px; }
  .tuning header { padding:8px 0; }
  .tuning header span { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; font-weight:500; }
  .tuning nav { padding-bottom:6px; }
  .tuning nav button { flex:1; }
  .tuning button[aria-pressed=true] { color:var(--t3-primary); background:color-mix(in srgb,var(--t3-primary) 10%,transparent); }
  .tuning button:focus-visible, .tuning input:focus-visible, .tuning select:focus-visible { outline:2px solid var(--t3-ring); outline-offset:-2px; }
  .tuning section { align-content:start; overflow:auto; overscroll-behavior:contain; }
  @media (max-height:530px) {
    .tuning header { padding:4px 0; }
    .tuning nav { padding-bottom:2px; }
    .tuning section { gap:2px; padding:4px 0; }
    .tuning label, .tuning button, .tuning input:not([type=color]), .tuning label > div, .tuning select { min-height:23px; height:23px; }
  }
  .tuning select { appearance:auto; cursor:pointer; }
  .tuning input[type=text] { text-overflow:ellipsis; }
  .tuning section[inert] { opacity:0.6; }
  .tuning label { grid-template-columns:108px minmax(0,1fr) 22px; gap:4px; }
  .tuning label > button { width:22px; padding:0; font-size:16px; color:var(--t3-primary); }
  .tuning label:has(> button:not([hidden])) > span { color:var(--t3-primary); }
  .tuning [data-scrub] { display:flex; align-items:center; gap:6px; cursor:ew-resize; user-select:none; touch-action:none; }
  .tuning input[type=range] { appearance:auto; padding:0; border:none; background:none; box-shadow:none; cursor:pointer; }
  .tuning [data-scrub]::before { content:"↔"; font-size:14px; }
  .tuning [data-scrub]:hover { color:var(--t3-primary); }
  .tuning input[type=number]::-webkit-inner-spin-button { appearance:none; }
  .tuning input[aria-invalid=true] { outline:1px solid var(--t3-destructive); }
  .tuning input[type=color]::-webkit-color-swatch-wrapper { padding:0; }
  .tuning input[type=color]::-webkit-color-swatch { border:1px solid var(--t3-input); border-radius:4px; }
`;

export function enableScrub(
  handle: HTMLElement,
  input: HTMLInputElement,
  property: StyleProperty,
  commit: () => void,
) {
  handle.dataset.scrub = property;
  handle.title = "Drag to adjust · Shift for 10× · Alt for 0.1×";
  let drag: { id: number; x: number; values: number[]; unit: string; initial: string } | null =
    null;
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) return;
    const raw =
      input.value === "normal" && property === "line-height"
        ? "1.2"
        : input.value === "normal" || !input.value
          ? "0px"
          : input.value;
    const parts = raw.split(/\s+/);
    if (!parts.every((part) => /^-?(?:\d+\.?\d*|\.\d+)(px)?$/.test(part))) {
      input.select();
      return;
    }
    drag = {
      initial: input.value,
      id: event.pointerId,
      x: event.clientX,
      values: parts.map((part) => Number.parseFloat(part)),
      unit:
        input.type === "number" || (property === "line-height" && !raw.endsWith("px")) ? "" : "px",
    };
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const { values, unit, x } = drag;
    const step =
      property === "line-height" && !unit ? 0.01 : property === "letter-spacing" ? 0.1 : 1;
    const delta = (event.clientX - x) * step * (event.shiftKey ? 10 : event.altKey ? 0.1 : 1);
    const min =
      property === "margin" || property === "letter-spacing" ? -Infinity : Number(input.min);
    const max = input.max ? Number(input.max) : Infinity;
    const next =
      delta === 0
        ? drag.initial
        : values
            .map(
              (value) => `${Number(Math.min(max, Math.max(min, value + delta)).toFixed(3))}${unit}`,
            )
            .join(" ");
    if (input.value === next) return;
    input.value = next;
    commit();
  });
  handle.addEventListener("lostpointercapture", () => {
    drag = null;
  });
}
