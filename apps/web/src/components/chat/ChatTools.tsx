import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createContext, lazy, Suspense, useState, type ReactNode, type RefObject } from "react";
import type { ChatComposerHandle } from "./ChatComposer";
import { useStableCallback } from "~/hooks/useStableCallback";

const SketchDialog = lazy(async () => ({ default: (await import("./SketchDialog")).SketchDialog }));
const CorrectionDialog = lazy(async () => ({
  default: (await import("./CorrectionDialog")).CorrectionDialog,
}));
const CouncilReviewDialog = lazy(async () => ({
  default: (await import("./CouncilReviewDialog")).CouncilReviewDialog,
}));

type Tool =
  | { kind: "sketch"; image?: string | undefined }
  | { kind: "corrections"; text?: string | undefined }
  | { kind: "council" };

export const ChatTools = createContext<{
  sketch: ((image?: string) => void) | undefined;
  corrections: ((text?: string) => void) | undefined;
  council: (() => void) | undefined;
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
  const sketch = useStableCallback((image?: string) => open({ kind: "sketch", image }));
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
  const tool = active?.tool;
  return (
    <ChatTools
      value={
        writable
          ? {
              sketch: supportsImages ? sketch : undefined,
              corrections: projectId ? corrections : undefined,
              council: serverThread ? council : undefined,
            }
          : null
      }
    >
      {children}
      {tool ? (
        <Suspense fallback={null}>
          {tool.kind === "sketch" && supportsImages ? (
            <SketchDialog open onOpenChange={close} initialImage={tool.image} onAttach={attach} />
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
