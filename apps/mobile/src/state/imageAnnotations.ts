import {
  annotatedImageName,
  imageAnnotationContext,
  type AnnotatedImageSource,
} from "@t3tools/client-runtime/preview-annotation-context";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type { AnnotatedImage } from "@t3tools/shared/htmlRender";
import { getMessages, msg } from "gt-react-native";

import { downloadAttachmentForPreview } from "../lib/attachmentDownload";
import {
  convertPastedImagesToAttachments,
  type DraftComposerImageAttachment,
} from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { uuidv4 } from "../lib/uuid";
import { startComposerDraftOperation } from "./composerDraftOperations";
import { loadResizeImageAttachments } from "./preferences";
import { getQueuedRunEdit, isQueuedRunEditSaving, queuedEditDraftKey } from "./queued-run-edit";
import {
  appendComposerDraftAttachments,
  insertComposerDraftContext,
  scheduleUnusedComposerAttachmentCleanup,
} from "./use-composer-drafts";

/** Turns a data URL into a draft image, which `insert` puts into the draft the composer shows. */
async function importDraftImage(
  thread: ScopedThreadRef,
  input: {
    readonly name: string;
    readonly image: Pick<AnnotatedImage, "dataUrl" | "mimeType">;
    /** Aborts when the drawing is closed. */
    readonly signal: AbortSignal;
  },
  insert: (draftKey: string, attachment: DraftComposerImageAttachment) => boolean,
): Promise<{ readonly error: string | null }> {
  const m = await getMessages();
  const { name, image } = input;
  const threadKey = scopedThreadKey(thread.environmentId, thread.threadId);
  if (isQueuedRunEditSaving(threadKey)) return { error: m(msg("Try again.")) };
  const edit = getQueuedRunEdit(threadKey);
  const operation = startComposerDraftOperation(
    edit ? queuedEditDraftKey(threadKey, edit.runId) : threadKey,
  );
  operation.startAttachmentImport();
  try {
    const file = await downloadAttachmentForPreview({
      url: image.dataUrl,
      attachment: { name, mimeType: image.mimeType },
      signal: operation.signal,
      allowInlineImage: true,
    });
    if (!file) return { error: m(msg("Try again.")) };
    const { attachments, error } = await convertPastedImagesToAttachments({
      uris: [file.uri],
      previewNames: [name],
      resizeImages: await loadResizeImageAttachments(),
    }).finally(file.dispose);
    const [attachment] = attachments;
    if (!attachment) return { error: error ?? m(msg("Try again.")) };
    if (operation.signal.aborted || input.signal.aborted) {
      scheduleUnusedComposerAttachmentCleanup([attachment]);
      return { error: m(msg("Try again.")) };
    }
    return {
      error: insert(operation.draftKey(), attachment)
        ? null
        : m(
            msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments per message.`,
          ),
    };
  } finally {
    operation.finish();
  }
}

/** Adds a picture of a canvas to the draft the thread's composer shows. */
export const attachCanvasImage = (
  thread: ScopedThreadRef,
  input: Parameters<typeof importDraftImage>[1],
) =>
  importDraftImage(
    thread,
    input,
    (draftKey, attachment) =>
      appendComposerDraftAttachments(draftKey, [attachment], {
        appendReference: true,
        skipImageReferencesWithoutText: true,
      }) === 0,
  );

/** Adds a marked-up image and its comment to the draft the thread's composer shows. */
export function attachImageAnnotation(
  thread: ScopedThreadRef,
  input: {
    readonly source: AnnotatedImageSource;
    readonly image: AnnotatedImage;
    readonly comment: string;
    readonly signal: AbortSignal;
  },
): Promise<{ readonly error: string | null }> {
  const { source, image, comment, signal } = input;
  return importDraftImage(
    thread,
    { name: annotatedImageName(source.name, image.mimeType), image, signal },
    (draftKey, attachment) => {
      const { record, screenshot } = imageAnnotationContext({
        id: uuidv4(),
        createdAt: new Date().toISOString(),
        image: source,
        comment,
        marks: image,
        attachment,
      });
      return insertComposerDraftContext(draftKey, {
        text: formatComposerContextReference(record),
        context: { version: 1, records: [record, screenshot] },
        attachments: [attachment],
      });
    },
  );
}
