import {
  COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS,
  COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
  COMPOSER_CONTEXT_PREVIEW_ELEMENTS_MAX,
  COMPOSER_CONTEXT_PREVIEW_STYLE_CHANGES_MAX,
  COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS,
  type ComposerContextId,
  type PreviewAnnotationContextRecord,
} from "@t3tools/contracts/composerContext";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { graphemeCutIndex, trimCutPrefix } from "@t3tools/shared/String";
import { type M, mSource, msg, part, plural } from "gt-i18n";

import type { ComposerContextReference } from "./composerEditor/inlineContextReferences.ts";
import type { MediaReference } from "./mediaReference.ts";
import { sourceControlClients } from "./sourceControlClients.ts";
import {
  clampOptionalShortString,
  clampPageTitle,
  clampPageUrl,
  normalizeElementContextSelection,
  truncateString,
} from "./elementContext.ts";

const PREVIEW_LABEL_MAX_CHARS = 48;

// Truncate selections to wire bounds before persistence to avoid send-time encoding failures.
const TRUNCATION_MARKER = "\n… truncated …";

export function clampContextText(value: string, max: number): string {
  if (value.length <= max) return value;
  let end = Math.max(0, max - TRUNCATION_MARKER.length);
  // Never end on a lone high surrogate.
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${value.slice(0, end)}${TRUNCATION_MARKER}`;
}

/** Without `resolve` the fallback stays English, for records sent to the agent. */
export function previewAnnotationContextLabel(
  annotation: PreviewAnnotationPayload,
  resolve?: M,
): string {
  const comment = annotation.comment.trim().replace(/\s+/g, " ");
  if (comment) {
    if (comment.length <= PREVIEW_LABEL_MAX_CHARS) return comment;
    const characters = Array.from(comment);
    let end = 0;
    for (let units = 0; units + characters[end]!.length < PREVIEW_LABEL_MAX_CHARS; end++) {
      units += characters[end]!.length;
    }
    end = graphemeCutIndex(characters, end);
    return `${trimCutPrefix(characters.slice(0, end).join(""), characters[end] ?? "")}…`;
  }
  const fallback = msg("Preview annotation");
  return annotation.pageTitle?.trim() || (resolve ?? mSource)(fallback);
}

export function previewAnnotationContextId(annotationId: string): ComposerContextId {
  return toKindScopedComposerContextId("preview-annotation", annotationId);
}

export function previewAnnotationContextReference(
  annotation: PreviewAnnotationPayload,
): ComposerContextReference {
  return {
    kind: "preview-annotation",
    contextId: previewAnnotationContextId(annotation.id),
    label: previewAnnotationContextLabel(annotation),
  };
}

// Older records keep region and drawing counts only in the English summary.
export function previewAnnotationShapeCounts(
  record: Pick<PreviewAnnotationContextRecord, "targetSummary" | "regionCount" | "strokeCount">,
) {
  const summaryCount = (pattern: RegExp) => Number(pattern.exec(record.targetSummary)?.[1] ?? 0);
  return {
    regions: record.regionCount ?? summaryCount(/(?:^|, )(\d+) marked regions?\b/),
    strokes: record.strokeCount ?? summaryCount(/(?:^|, )(\d+) drawings?\b/),
  };
}

/** A preview annotation record's `targetSummary` rebuilt in the UI language when it has counts. */
export function previewAnnotationTargetText(
  record: Pick<
    PreviewAnnotationContextRecord,
    "targetSummary" | "elementIds" | "regionCount" | "strokeCount"
  >,
  resolve: M,
): string {
  const parts: string[] = [];
  // The stored summary also counts selected elements whose details failed to normalize.
  const summaryElements = /^(\d+) selected elements?\b/.exec(record.targetSummary)?.[1];
  const elements =
    summaryElements === undefined ? (record.elementIds?.length ?? 0) : Number(summaryElements);
  const { regions, strokes } = previewAnnotationShapeCounts(record);
  if (elements > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: elements },
          {
            one: part`${{ count: elements }} selected element`,
            other: part`${{ count: elements }} selected elements`,
          },
        )}`,
      ),
    );
  }
  if (regions > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: regions },
          {
            one: part`${{ count: regions }} marked region`,
            other: part`${{ count: regions }} marked regions`,
          },
        )}`,
      ),
    );
  }
  if (strokes > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: strokes },
          {
            one: part`${{ count: strokes }} drawing`,
            other: part`${{ count: strokes }} drawings`,
          },
        )}`,
      ),
    );
  }
  return parts.length === 0 ? record.targetSummary : parts.join(", ");
}

// Stored in the record and read by the agent, so it stays English.
function previewAnnotationTargetSummary(annotation: PreviewAnnotationPayload): string {
  const parts: string[] = [];
  const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  if (annotation.elements.length > 0)
    parts.push(counted(annotation.elements.length, "selected element"));
  if (annotation.regions.length > 0)
    parts.push(counted(annotation.regions.length, "marked region"));
  if (annotation.strokes.length > 0) parts.push(counted(annotation.strokes.length, "drawing"));
  return parts.join(", ");
}

export function previewAnnotationContextRecord(
  annotation: PreviewAnnotationPayload,
  options?: { screenshotContextId?: string | undefined },
): PreviewAnnotationContextRecord {
  // The screenshot still shows every target; the record keeps as many as it can hold.
  const targets = annotation.elements
    .flatMap((target) => {
      const element = normalizeElementContextSelection(target.element);
      return element ? [{ id: target.id, element }] : [];
    })
    .slice(0, COMPOSER_CONTEXT_PREVIEW_ELEMENTS_MAX);
  const styleChanges = annotation.styleChanges.slice(0, COMPOSER_CONTEXT_PREVIEW_STYLE_CHANGES_MAX);
  return {
    version: 1,
    contextId: previewAnnotationContextId(annotation.id),
    kind: "preview-annotation",
    label: sanitizeComposerContextLabel(
      previewAnnotationContextLabel(annotation),
      "preview-annotation",
    ),
    annotationId: annotation.id,
    pageUrl: clampPageUrl(annotation.pageUrl),
    pageTitle: clampPageTitle(annotation.pageTitle),
    comment: clampContextText(
      annotation.comment.trim(),
      COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
    ),
    targetSummary: previewAnnotationTargetSummary(annotation),
    styleChanges: styleChanges.map((change) =>
      truncateString(
        `${change.property}: ${change.previousValue || "(unset)"} → ${change.value}`,
        COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS,
      ),
    ),
    ...(targets.length > 0
      ? {
          elements: targets.map((target) => target.element),
          elementIds: targets.map((target) => target.id),
        }
      : {}),
    styleChangeDetails: styleChanges.map((change) => ({
      ...change,
      selector: clampOptionalShortString(change.selector),
      previousValue: truncateString(
        change.previousValue,
        COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS,
      ),
      value: truncateString(change.value, COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS),
    })),
    ...(annotation.regions.length > 0 ? { regionCount: annotation.regions.length } : {}),
    ...(annotation.strokes.length > 0 ? { strokeCount: annotation.strokes.length } : {}),
    ...(options?.screenshotContextId !== undefined
      ? { screenshotContextId: toKindScopedComposerContextId("image", options.screenshotContextId) }
      : {}),
  };
}

const PLACEHOLDER_RECT = { x: 0, y: 0, width: 0, height: 0 };
const PLACEHOLDER_SHAPES_MAX = 500;

/** Shapes known only by count: a record keeps no geometry, and an image has them drawn on it. */
export function annotationShapePlaceholders(
  idPrefix: string,
  counts: { readonly regions: number; readonly strokes: number },
): Pick<PreviewAnnotationPayload, "regions" | "strokes"> {
  // Pasted records are untrusted, so cap the allocation.
  const shapes = (count: number, kind: string) =>
    Array.from({ length: Math.min(count, PLACEHOLDER_SHAPES_MAX) }, (_unused, index) => ({
      id: `${idPrefix}-${kind}-${index + 1}`,
    }));
  return {
    regions: shapes(counts.regions, "region").map((shape) => ({
      ...shape,
      rect: PLACEHOLDER_RECT,
    })),
    strokes: shapes(counts.strokes, "stroke").map((shape) => ({
      ...shape,
      color: "",
      width: 0,
      points: [],
      bounds: PLACEHOLDER_RECT,
    })),
  };
}

export interface ImageAnnotationMarks {
  readonly regions: number;
  readonly strokes: number;
}

/** An `AnnotatedImageSource` origin. The agent reads it, so it stays English. */
export function changeRequestImageOrigin(provider: string | undefined, number: number): string {
  return `${sourceControlClients.get(provider).changeRequest.singular} #${number}`;
}

export function issueImageOrigin(displayKey: string): string {
  return `issue ${displayKey}`;
}

export interface AnnotatedImageSource {
  readonly name: string;
  readonly reference?: MediaReference | undefined;
  /** Where the image was shown, such as "pull request #12". */
  readonly origin?: string | null | undefined;
}

/**
 * An annotation on a still image, in the record a page annotation uses. The image's own URL can be
 * signed or local to this client, so only the reference its author wrote is passed on.
 */
export function imageAnnotationPayload(input: {
  readonly id: string;
  readonly createdAt: string;
  readonly image: AnnotatedImageSource;
  readonly comment: string;
  readonly marks: ImageAnnotationMarks;
}): PreviewAnnotationPayload {
  const { name, reference, origin } = input.image;
  return {
    id: input.id,
    pageUrl:
      reference === undefined ? "" : reference.kind === "file" ? reference.path : reference.url,
    pageTitle: origin ? `${name} (${origin})` : name,
    comment: input.comment.trim(),
    elements: [],
    ...annotationShapePlaceholders(input.id, input.marks),
    styleChanges: [],
    screenshot: null,
    createdAt: input.createdAt,
  };
}

/** The records a marked-up image adds to a draft: the annotation, and the attached copy it shows. */
export function imageAnnotationContext(
  input: Parameters<typeof imageAnnotationPayload>[0] & {
    readonly attachment: {
      readonly id: string;
      readonly name: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
    };
  },
) {
  const { id, name, mimeType, sizeBytes } = input.attachment;
  return {
    record: previewAnnotationContextRecord(imageAnnotationPayload(input), {
      screenshotContextId: id,
    }),
    screenshot: {
      version: 1 as const,
      kind: "image" as const,
      contextId: toKindScopedComposerContextId("image", id),
      label: sanitizeComposerContextLabel(name, "image"),
      attachmentId: id,
      name,
      mimeType,
      sizeBytes,
    },
  };
}

/** The marked-up copy's name, so the agent can tell it from the original. */
export function annotatedImageName(name: string, mimeType: string): string {
  const dot = name.lastIndexOf(".");
  const extension = mimeType === "image/jpeg" ? "jpg" : (mimeType.split("/")[1] ?? "png");
  return `${dot > 0 ? name.slice(0, dot) : name}-annotated.${extension}`;
}
