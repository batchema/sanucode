import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { QuoteIcon } from "lucide-react";
import {
  use,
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
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
} from "~/lib/selectionActions";
import { AssistantCitationCommentEditor } from "../chat/AssistantCitationCommentEditor";
import { Button } from "../ui/button";
import { HiddenThreadContext } from "../chat/backgroundThread";
import { Kbd } from "../ui/kbd";
import { usePortalContainer } from "../ui/portal-container";
import {
  resolveVisibleSelectionPlacement,
  type FileSelectionPlacement,
} from "./FileSelectionToolbar";
import { uniqueTextOf, type WriterPassage } from "./WriterSuggestions";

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
  const hidden = use(HiddenThreadContext);
  const localRef = useRef<HTMLDivElement>(null);
  const ref = surfaceRef ?? localRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the surface's DOM node and places it beside the selection before paint
  useLayoutEffect(() => {
    const surface = ref.current;
    if (!surface) return;
    const measure = () => {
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
    };
    measure();
    return observeResize(surface, measure);
  }, [placement, ref, view]);
  return createPortal(
    <div
      ref={ref}
      hidden={hidden}
      className="fixed z-50 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
    >
      {children}
    </div>,
    portalContainer ?? view.document.body,
  );
}

export interface WriterSelectionHandle {
  /** Quotes the passage vim names, or else the selection. */
  quote(passage?: { markdown: string; range: Range }): void;
}

/** Quote and comment actions beside the selected prose. */
export function WriterSelection({
  ref,
  editor,
  container,
  disabled,
  readOnly,
  environmentId,
  documentKey,
  onQuote,
}: {
  ref: Ref<WriterSelectionHandle>;
  editor: RefObject<DocumentHandle | null>;
  container: RefObject<HTMLDivElement | null>;
  disabled: boolean;
  readOnly: boolean;
  environmentId: EnvironmentId;
  documentKey: string;
  onQuote: (passage: WriterPassage, comment: string, action: "save" | "send" | "edit") => boolean;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const [toolbar, setToolbar] = useState<{
    placement: FileSelectionPlacement;
    /** Vim outside insert mode, where `q` quotes instead of typing. */
    quoteKey: boolean;
  } | null>(null);
  const [draft, setDraft] = useState<{
    passage: WriterPassage;
    placement: FileSelectionPlacement;
  } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);

  const selectedRange = () => {
    const selection = view.getSelection();
    return selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  };
  const readPlacement = (range = selectedRange()) => {
    const root = container.current;
    if (!root || !range || !root.contains(range.commonAncestorContainer)) return null;
    return resolveVisibleSelectionPlacement(
      root.getBoundingClientRect(),
      Array.from(range.getClientRects()),
    );
  };
  const showToolbar = useEffectEvent(() => {
    const placement = !draft && editor.current?.selection() ? readPlacement() : null;
    const quoteKey = container.current?.querySelector(".vim-normal") != null;
    setToolbar(placement && { placement, quoteKey });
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
  const quote = (passage?: { markdown: string; range: Range }) => {
    if (draft || disabled) return;
    const root = container.current;
    const markdown = passage ? passage.markdown : editor.current?.selection();
    const range = passage ? passage.range : selectedRange();
    if (!root || !markdown) return;
    const bounds = root.getBoundingClientRect();
    // The toolbar above the document can open this while the passage is scrolled out of view.
    const placement = readPlacement(range) ?? {
      bounds,
      selection: { top: bounds.top, bottom: bounds.top },
      anchorLeft: bounds.left,
    };
    setDraft({ passage: { markdown, text: range ? uniqueTextOf(root, range) : "" }, placement });
    dismiss();
  };
  useImperativeHandle(ref, () => ({ quote }));
  const close = () => {
    setDraft(null);
    // Inserting nothing only returns focus and the selection to the editor.
    editor.current?.insert("");
    actionsRef.current?.resume();
  };

  if (draft) {
    const submit = (comment: string, action: "save" | "send" | "edit") => {
      if (!onQuote(draft.passage, comment.trim(), action)) return false;
      close();
      return true;
    };
    return (
      <FloatingSurface placement={draft.placement}>
        <div className="w-96 max-w-full p-1.5">
          <p
            dir="auto"
            className="mb-1 line-clamp-2 border-s-2 border-border ps-2 text-xs text-muted-foreground wrap-anywhere"
          >
            {draft.passage.text || draft.passage.markdown}
          </p>
          <AssistantCitationCommentEditor
            citation={{ environmentId, documentKey: `${documentKey}-comment` }}
            onCancel={close}
            onSubmit={(text) => submit(text, "save")}
            onSubmitAndSend={(text) => submit(text, "send")}
            {...(!readOnly ? { onRequestEdit: (text: string) => submit(text, "edit") } : {})}
          />
        </div>
      </FloatingSurface>
    );
  }
  if (!toolbar || disabled) return null;
  return (
    <FloatingSurface surfaceRef={toolbarRef} placement={toolbar.placement}>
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
          aria-keyshortcuts={toolbar.quoteKey ? "q" : undefined}
          onClick={() => quote()}
        >
          <QuoteIcon aria-hidden="true" />
          {gt({ context: "verb, quotes selected code into the prompt" })`Quote`}
          {toolbar.quoteKey ? <Kbd aria-hidden="true">q</Kbd> : null}
        </Button>
      </div>
    </FloatingSurface>
  );
}
