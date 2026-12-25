import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { MessageCircleIcon, QuoteIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type { DocumentHandle } from "virtual:document-editor";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
} from "~/lib/selectionActions";
import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import { Button } from "../ui/button";
import { usePortalContainer } from "../ui/portal-container";
import { Textarea } from "../ui/textarea";
import {
  resolveVisibleSelectionPlacement,
  type FileSelectionPlacement,
} from "./FileSelectionToolbar";
import { selectedUniqueText, type WriterPassage } from "./WriterSuggestions";

function FloatingSurface({
  surfaceRef,
  placement,
  children,
}: {
  surfaceRef?: RefObject<HTMLDivElement | null>;
  placement: FileSelectionPlacement;
  children: ReactNode;
}) {
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const localRef = useRef<HTMLDivElement>(null);
  const ref = surfaceRef ?? localRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the surface's DOM node and places it beside the selection before paint
  useLayoutEffect(() => {
    const surface = ref.current;
    if (!surface) return;
    const viewport = { width: view.innerWidth, height: view.innerHeight };
    surface.style.left = "0px";
    surface.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: placement.bounds, viewport })}px`;
    const position = resolveSelectionToolbarPosition({
      ...placement,
      size: { width: surface.offsetWidth, height: surface.offsetHeight },
      viewport,
    });
    surface.style.left = `${position.x}px`;
    surface.style.top = `${position.y}px`;
  });
  return createPortal(
    <div
      ref={ref}
      className="fixed z-50 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
    >
      {children}
    </div>,
    portalContainer ?? view.document.body,
  );
}

function CommentForm({
  passage,
  environmentId,
  speechKey,
  onSubmit,
  onCancel,
}: {
  passage: WriterPassage;
  environmentId: EnvironmentId;
  speechKey: string;
  onSubmit: (comment: string, suggest: boolean) => void;
  onCancel: () => void;
}) {
  const gt = useGT();
  const [comment, setComment] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const speech = useTextFieldSpeech({
    environmentId,
    ownerKey: speechKey,
    text: comment,
    disabled: false,
    textareaRef: field,
    onTextChange: setComment,
  });
  const ready = comment.trim() !== "" && !speech.blocksSubmission;
  const submit = (suggest: boolean) => {
    if (ready) onSubmit(comment.trim(), suggest);
  };
  return (
    <form
      aria-label={gt`Comment on selection`}
      className="flex w-96 max-w-full flex-col gap-2 p-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        submit(false);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <p className="line-clamp-2 border-l-2 border-border pl-2 text-xs text-muted-foreground wrap-anywhere">
        {passage.text || passage.markdown}
      </p>
      <Textarea
        ref={field}
        size="sm"
        rows={2}
        autoFocus
        aria-label={gt`Comment on selection`}
        placeholder={gt`Ask a question or say what to change`}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit(false);
          }
        }}
      />
      <div className="flex flex-wrap items-center justify-end gap-1">
        <TextFieldSpeechControls speech={speech} />
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
          {gt`Cancel`}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!ready}
          onClick={() => submit(true)}
        >
          {gt`Request an edit`}
        </Button>
        <Button type="submit" size="xs" disabled={!ready}>
          {gt`Add to chat`}
        </Button>
      </div>
    </form>
  );
}

export interface WriterSelectionHandle {
  comment(): void;
}

/** Quote and comment actions beside the selected prose. */
export function WriterSelection({
  ref,
  editor,
  container,
  disabled,
  environmentId,
  documentKey,
  onQuote,
  onComment,
}: {
  ref: Ref<WriterSelectionHandle>;
  editor: RefObject<DocumentHandle | null>;
  container: RefObject<HTMLDivElement | null>;
  disabled: boolean;
  environmentId: EnvironmentId;
  documentKey: string;
  onQuote: () => void;
  onComment: (passage: WriterPassage, comment: string, suggest: boolean) => void;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const [toolbar, setToolbar] = useState<FileSelectionPlacement | null>(null);
  const [draft, setDraft] = useState<{
    passage: WriterPassage;
    placement: FileSelectionPlacement;
  } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);

  const readPlacement = () => {
    const root = container.current;
    const selection = view.getSelection();
    if (!root || !selection?.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return null;
    return resolveVisibleSelectionPlacement(
      root.getBoundingClientRect(),
      Array.from(range.getClientRects()),
    );
  };
  const showToolbar = useEffectEvent(() => {
    setToolbar(!draft && editor.current?.selection() ? readPlacement() : null);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes pointer, scroll, keyboard and selection events on the embedded editor's DOM
  useEffect(() => {
    const element = container.current;
    if (!element || disabled) return;
    const actions = observeSelectionActions({
      element,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onSelection: () => showToolbar(),
      onDismiss: () => setToolbar(null),
    });
    actionsRef.current = actions;
    view.document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      view.document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [container, disabled, view]);

  const dismiss = () => {
    actionsRef.current?.cancel();
    setToolbar(null);
  };
  const comment = () => {
    const root = container.current;
    const markdown = editor.current?.selection();
    if (!root || !markdown) return;
    const bounds = root.getBoundingClientRect();
    // The toolbar above the document can open this while the passage is scrolled out of view.
    const placement = readPlacement() ?? {
      bounds,
      selection: { top: bounds.top, bottom: bounds.top },
      anchorLeft: bounds.left,
    };
    setDraft({ passage: { markdown, text: selectedUniqueText(root) }, placement });
    dismiss();
  };
  useImperativeHandle(ref, () => ({ comment }));
  const close = () => {
    setDraft(null);
    // Inserting nothing only returns focus and the selection to the editor.
    editor.current?.insert("");
  };

  if (draft) {
    return (
      <FloatingSurface placement={draft.placement}>
        <CommentForm
          passage={draft.passage}
          environmentId={environmentId}
          speechKey={`${documentKey}-comment`}
          onCancel={close}
          onSubmit={(text, suggest) => {
            onComment(draft.passage, text, suggest);
            close();
          }}
        />
      </FloatingSurface>
    );
  }
  if (!toolbar || disabled) return null;
  return (
    <FloatingSurface surfaceRef={toolbarRef} placement={toolbar}>
      <div
        role="toolbar"
        aria-label={gt`Selection actions`}
        className="flex flex-wrap gap-0.5"
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={gt`Quote selection in composer`}
          onClick={() => {
            dismiss();
            onQuote();
          }}
        >
          <QuoteIcon aria-hidden="true" />
          {gt({ context: "verb, quotes selected code into the prompt" })`Quote`}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={gt`Comment on selection`}
          onClick={comment}
        >
          <MessageCircleIcon aria-hidden="true" />
          {gt({ context: "verb, adds a comment on selected code" })`Comment`}
        </Button>
      </div>
    </FloatingSurface>
  );
}
