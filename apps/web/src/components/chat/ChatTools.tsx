import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createContext, lazy, Suspense, useState, type ReactNode, type RefObject } from "react";
import type { ChatComposerHandle } from "./ChatComposer";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { prepareImageForAttachment } from "~/lib/imageCompression";
import { annotationImageAttachment } from "~/lib/previewAnnotation";
import { readResizeImageAttachments } from "~/hooks/useResizeImageAttachments";

const SketchDialog = lazy(async () => ({ default: (await import("./SketchDialog")).SketchDialog }));
const CorrectionDialog = lazy(async () => ({
  default: (await import("./CorrectionDialog")).CorrectionDialog,
}));
const CouncilReviewDialog = lazy(async () => ({
  default: (await import("./CouncilReviewDialog")).CouncilReviewDialog,
}));

type Tool =
  | { kind: "sketch"; compareWith?: string | undefined }
  | { kind: "corrections"; text?: string | undefined }
  | { kind: "council" };

export const ChatTools = createContext<{
  /** An image given here opens as the "before" side of a comparison. */
  sketch: ((compareWith?: string) => void) | undefined;
  corrections: ((text?: string) => void) | undefined;
  council: (() => void) | undefined;
  /** Adds an annotated image to the draft; false when the draft cannot take it. */
  attachAnnotation:
    | ((annotation: PreviewAnnotationPayload, image: File) => Promise<boolean>)
    | undefined;
  /** Adds a file to the draft; false when the draft cannot take it. */
  attachFile: ((file: File) => Promise<boolean>) | undefined;
} | null>(null);

export function ChatToolsProvider({
  children,
  composer,
  thread,
  projectId,
  writable,
  supportsImages,
  serverThread,
  focus,
}: {
  children: ReactNode;
  composer: RefObject<ChatComposerHandle | null>;
  thread: ScopedThreadRef;
  projectId: string | undefined;
  writable: boolean;
  supportsImages: boolean;
  serverThread: boolean;
  focus: () => void;
}) {
  const threadKey = scopedThreadKey(thread);
  const [active, setActive] = useState<{ tool: Tool; key: string; draft: string } | null>(null);
  if (active && (active.key !== threadKey || !writable)) setActive(null);
  const open = useStableCallback((tool: Tool) => {
    const draft = composer.current?.getAttachmentTargetKey();
    if (draft && writable) setActive({ tool, key: threadKey, draft });
  });
  const sketch = useStableCallback((compareWith?: string) => open({ kind: "sketch", compareWith }));
  const corrections = useStableCallback((text?: string) => open({ kind: "corrections", text }));
  const council = useStableCallback(() => open({ kind: "council" }));
  const close = (visible: boolean) => {
    if (!visible) setActive(null);
  };
  const stage = (text: string) => {
    if (!writable || active?.draft !== composer.current?.getAttachmentTargetKey()) return false;
    const added = composer.current?.insertTextAtEnd(text, { ensureLeadingBoundary: true }) ?? false;
    if (added) focus();
    return added;
  };
  const attach = async (file: File) => {
    const target = composer.current;
    if (
      !target?.acceptsNewAttachments ||
      active?.draft !== target.getAttachmentTargetKey() ||
      !(await target.attachFilesToThread(thread, [file]))
    )
      throw new Error("Attachment unavailable");
    focus();
  };
  const attachFile = useStableCallback(async (file: File) => {
    const target = composer.current;
    if (!target?.acceptsNewAttachments) return false;
    return (await target.attachFilesToThread(thread, [file])) ?? false;
  });
  const attachAnnotation = useStableCallback(
    async (annotation: PreviewAnnotationPayload, image: File) => {
      const draft = composer.current?.getAttachmentTargetKey();
      const prepared = await prepareImageForAttachment(image, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, {
        resize: readResizeImageAttachments(),
      });
      const target = composer.current;
      if (!prepared.ok || !target?.acceptsNewAttachments) return false;
      if (target.getAttachmentTargetKey() !== draft) return false;
      const previewUrl = URL.createObjectURL(prepared.file);
      const attachment = await annotationImageAttachment(annotation.id, prepared.file, previewUrl);
      // The image first: a full draft refuses it, and a note about a missing image says nothing.
      const drafts = useComposerDraftStore.getState();
      // Without marks the copy equals its original, which the draft may already hold.
      if (drafts.addImages(thread, [attachment], { allowDuplicates: true }).length === 0) {
        URL.revokeObjectURL(previewUrl);
        return false;
      }
      // At the caret would focus the composer behind the viewer, which stays open.
      drafts.addPreviewAnnotation(thread, annotation, { insertAtCaret: false });
      return true;
    },
  );
  const tool = active?.tool;
  return (
    <ChatTools
      value={
        writable
          ? {
              sketch: supportsImages ? sketch : undefined,
              corrections: projectId ? corrections : undefined,
              council: serverThread ? council : undefined,
              attachAnnotation: supportsImages ? attachAnnotation : undefined,
              attachFile: supportsImages ? attachFile : undefined,
            }
          : null
      }
    >
      {children}
      {tool ? (
        <Suspense fallback={null}>
          {tool.kind === "sketch" && supportsImages ? (
            <SketchDialog
              open
              onOpenChange={close}
              initialImage={tool.compareWith}
              initialMode={tool.compareWith ? "compare" : "sketch"}
              onAttach={attach}
            />
          ) : null}
          {tool.kind === "corrections" && projectId ? (
            <CorrectionDialog
              open
              onOpenChange={close}
              environmentId={thread.environmentId}
              projectId={projectId}
              initialText={tool.text}
              onStage={stage}
            />
          ) : null}
          {tool.kind === "council" && serverThread ? (
            <CouncilReviewDialog open onOpenChange={close} threadRef={thread} onStage={stage} />
          ) : null}
        </Suspense>
      ) : null}
    </ChatTools>
  );
}
