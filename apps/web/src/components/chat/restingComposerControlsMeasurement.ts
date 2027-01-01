import type { RestingComposerControlsMeasurement } from "../composerFooterLayout";

function elementOuterWidth(element: HTMLElement): number {
  const width = element.getBoundingClientRect().width;
  if (width === 0) return 0;
  const style = getComputedStyle(element);
  return (
    width +
    (Number.parseFloat(style.marginInlineStart) || 0) +
    (Number.parseFloat(style.marginInlineEnd) || 0)
  );
}

function elementInlineMarginWidth(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return (
    (Number.parseFloat(style.marginInlineStart) || 0) +
    (Number.parseFloat(style.marginInlineEnd) || 0)
  );
}

function providerModelPickerLabelNaturalWidth(label: HTMLElement): number {
  // A label with its own max width, such as a long model name, never grows past it. Chrome reports
  // a calc-size() max width verbatim, ending in its resolved cap.
  const maxWidth = Number.parseFloat(
    /([\d.]+)px\)*$/.exec(getComputedStyle(label).maxWidth)?.[1] ?? "",
  );
  return Math.min(
    label.scrollWidth,
    Number.isFinite(maxWidth) ? maxWidth : Number.POSITIVE_INFINITY,
  );
}

/** A wrapping part, such as the multi-model icon stack, may have clipped some of its children. */
function providerModelPickerPartNaturalWidth(part: HTMLElement): number {
  if (getComputedStyle(part).flexWrap !== "wrap") return elementOuterWidth(part);
  return Array.from(part.children).reduce(
    (sum, child) => sum + (child instanceof HTMLElement ? elementOuterWidth(child) : 0),
    0,
  );
}

function providerModelPickerNaturalWidth(picker: HTMLElement): number {
  const renderedWidth = picker.getBoundingClientRect().width;
  if (renderedWidth === 0) return 0;
  const style = getComputedStyle(picker);
  let naturalWidth = renderedWidth;
  const label = picker.querySelector<HTMLElement>('[data-chat-provider-model-picker-label="true"]');
  const content = label?.parentElement;
  // Sum the parts, since those that do not fit have wrapped onto the content's clipped line.
  if (label && content) {
    const parts = Array.from(content.children).flatMap((child) =>
      getComputedStyle(child).display === "contents" ? Array.from(child.children) : [child],
    );
    const gap = Number.parseFloat(getComputedStyle(content).columnGap) || 0;
    const partsWidth = parts.reduce(
      (sum, part) =>
        sum +
        (part === label
          ? providerModelPickerLabelNaturalWidth(label)
          : part instanceof HTMLElement
            ? providerModelPickerPartNaturalWidth(part)
            : part.getBoundingClientRect().width),
      gap * Math.max(0, parts.length - 1),
    );
    naturalWidth += partsWidth - content.getBoundingClientRect().width;
  }
  const minWidth = Number.parseFloat(style.minWidth) || 0;
  const maxWidth = Number.parseFloat(style.maxWidth);
  return (
    Math.min(
      Math.max(naturalWidth, minWidth),
      Number.isFinite(maxWidth) ? maxWidth : Number.POSITIVE_INFINITY,
    ) + elementInlineMarginWidth(picker)
  );
}

function providerModelPickerMinimumWidth(picker: HTMLElement): number {
  const minWidth = Number.parseFloat(getComputedStyle(picker).minWidth) || 0;
  return minWidth + elementInlineMarginWidth(picker);
}

function controlBlockWidths(block: HTMLElement): { natural: number; iconOnly: number } {
  const compact = block.dataset.composerBlockIconOnly === "true";
  let natural = elementOuterWidth(block);
  let iconOnly = natural;
  for (const label of block.querySelectorAll<HTMLElement>("[data-composer-control-label]")) {
    const labelStyle = getComputedStyle(label);
    const inFlow = labelStyle.position !== "absolute";
    // Phone sr-only clipping survives compact styles overriding the label width.
    if (!inFlow && (!compact || labelStyle.clip !== "auto")) continue;
    const labelWidth = label.scrollWidth;
    const renderedWidth = inFlow ? label.getBoundingClientRect().width : 0;
    const gap = Number.parseFloat(getComputedStyle(label.parentElement!).columnGap) || 0;
    natural += labelWidth - renderedWidth + (inFlow ? 0 : gap);
    iconOnly -= renderedWidth + (inFlow ? gap : 0);
  }
  for (const icon of block.querySelectorAll<HTMLElement>("[data-composer-control-compact-icon]")) {
    const width = elementOuterWidth(icon);
    const gap = Number.parseFloat(getComputedStyle(icon.parentElement!).columnGap) || 0;
    natural -= compact ? width + gap : 0;
    iconOnly += compact ? 0 : width + gap;
  }
  return { natural, iconOnly: Math.min(natural, iconOnly) };
}

/** Measure independently of controls hidden by the previous render. */
export function measureRestingComposerControls(
  controls: HTMLElement,
): RestingComposerControlsMeasurement | null {
  const gap = Number.parseFloat(getComputedStyle(controls).columnGap) || 0;
  const picker = controls.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  const leadingControl =
    picker ?? controls.querySelector<HTMLElement>('[data-chat-provider-unavailable="true"]');
  if (!leadingControl) return null;
  const separator = controls.querySelector<HTMLElement>("[data-resting-controls-separator]");
  const separatorWidth = separator ? elementOuterWidth(separator) : 0;
  const overflow = controls.querySelector<HTMLElement>("[data-resting-controls-overflow]");
  const separatorAndGapWidth = separatorWidth > 0 ? separatorWidth + gap : 0;
  const blocks = Array.from(controls.querySelectorAll<HTMLElement>("[data-resting-block]"));
  const widths = blocks.map(controlBlockWidths);
  return {
    gap,
    naturalFixedWidth:
      (picker ? providerModelPickerNaturalWidth(picker) : elementOuterWidth(leadingControl)) +
      separatorAndGapWidth,
    minimumFixedWidth:
      (picker ? providerModelPickerMinimumWidth(picker) : elementOuterWidth(leadingControl)) +
      separatorAndGapWidth,
    blockWidths: widths.map((width) => width.natural),
    iconOnlyBlockWidths: widths.map((width) => width.iconOnly),
    overflowWidth: overflow ? elementOuterWidth(overflow) : 0,
  };
}
