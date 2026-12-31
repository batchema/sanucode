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
import { convertPastedImagesToAttachments } from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { uuidv4 } from "../lib/uuid";
import { startComposerDraftOperation } from "./composerDraftOperations";
import { loadResizeImageAttachments } from "./preferences";
import { getQueuedRunEdit, isQueuedRunEditSaving, queuedEditDraftKey } from "./queued-run-edit";
import {
  insertComposerDraftContext,
  scheduleUnusedComposerAttachmentCleanup,
} from "./use-composer-drafts";

/** Adds a marked-up image and its comment to the draft the thread's composer shows. */
export async function attachImageAnnotation(
  thread: ScopedThreadRef,
  input: {
    readonly source: AnnotatedImageSource;
    readonly image: AnnotatedImage;
    readonly comment: string;
    /** Aborts when the drawing is closed. */
    readonly signal: AbortSignal;
  },
): Promise<{ readonly error: string | null }> {
  const m = await getMessages();
  const { source, image, comment } = input;
  const threadKey = scopedThreadKey(thread.environmentId, thread.threadId);
  if (isQueuedRunEditSaving(threadKey)) return { error: m(msg("Try again.")) };
  const edit = getQueuedRunEdit(threadKey);
  const operation = startComposerDraftOperation(
    edit ? queuedEditDraftKey(threadKey, edit.runId) : threadKey,
  );
  operation.startAttachmentImport();
  try {
    const name = annotatedImageName(source.name, image.mimeType);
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
    const { record, screenshot } = imageAnnotationContext({
      id: uuidv4(),
      createdAt: new Date().toISOString(),
      image: source,
      comment,
      marks: image,
      attachment,
    });
    const inserted = insertComposerDraftContext(operation.draftKey(), {
      text: formatComposerContextReference(record),
      context: { version: 1, records: [record, screenshot] },
      attachments: [attachment],
    });
    return {
      error: inserted
        ? null
        : m(
            msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments per message.`,
          ),
    };
  } finally {
    operation.finish();
  }
}
