import { useGT, useMessages } from "gt-react";
import { BookmarkPlusIcon, CheckIcon, CopyIcon, PencilLineIcon, QuoteIcon } from "lucide-react";
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import type { EvidencePassage } from "./EvidenceLedger.logic";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { isEditableFocused } from "~/lib/editableFocus";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import {
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
} from "~/lib/selectionActions";
import {
  chatMarkdownClipboardPayload,
  MARKDOWN_CHROME_SELECTOR,
  mathWrapperOf,
  serializeCodeBlockToMarkdown,
  serializeRenderedMarkdownFragment,
} from "@t3tools/shared/markdownClipboard";

import { showAnchoredCopyErrorToast } from "../ui/anchoredCopyToast";
import { Button } from "../ui/button";
import { HiddenThreadContext } from "../chat/backgroundThread";
import { usePortalContainer } from "../ui/portal-container";
import {
  resolveVisibleSelectionPlacement,
  type FileSelectionPlacement,
} from "./FileSelectionToolbar";

// File chips are buttons too, but their label is part of the text.
const CHROME = `button:not([data-markdown-copy]), textarea, script, style, template, svg, ${MARKDOWN_CHROME_SELECTOR}`;
const BLOCKS =
  "article, blockquote, dd, div, dt, figcaption, h1, h2, h3, h4, h5, h6, li, p, pre, section, tr";

interface Passage {
  readonly range: Range;
  readonly scroller: Element;
  readonly text: string;
  /** Empty outside PDFs. */
  readonly pages: readonly string[];
}

const elementOf = (node: Node) => (isElementOfAnyWindow(node) ? node : node.parentElement);

/** The outermost scroller holds the document; text outside it is the pane's own labels. */
function documentScroller(root: Element, node: Node) {
  let scroller: Element | null = null;
  for (
    let element = root.contains(node) ? elementOf(node) : null;
    element && element !== root;
    element = element.parentElement
  ) {
    if (/auto|scroll/.test(getComputedStyle(element).overflowY)) scroller = element;
  }
  return scroller;
}

function readPassage(root: Element, selection: Selection | null): Passage | null {
  if (selection?.rangeCount !== 1 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0).cloneRange();
  const scroller = documentScroller(root, range.startContainer);
  if (!scroller) return null;
  // Triple-clicking the last paragraph ends the range in whatever follows the document.
  if (!scroller.contains(range.endContainer)) range.setEnd(scroller, scroller.childNodes.length);
  const startMath = mathWrapperOf(elementOf(range.startContainer));
  const endMath = mathWrapperOf(elementOf(range.endContainer));
  if (startMath) range.setStartBefore(startMath);
  if (endMath) range.setEndAfter(endMath);

  const fragment = range.cloneContents();
  const page = elementOf(range.commonAncestorContainer)?.closest("[data-pdf-page]");
  const pages = (
    page
      ? [page]
      : [...fragment.querySelectorAll("[data-pdf-page]")].filter((item) => item.textContent?.trim())
  ).map((item) => item.getAttribute("data-pdf-page")!);

  // PDF and Word lines are absolutely positioned, so only their <br>s separate them.
  for (const chrome of fragment.querySelectorAll(CHROME)) chrome.remove();
  for (const math of fragment.querySelectorAll("[data-markdown-math]"))
    math.replaceWith(math.getAttribute("data-markdown-copy")?.trim() ?? "");
  for (const br of fragment.querySelectorAll("br")) br.replaceWith("\n");
  for (const cell of fragment.querySelectorAll("td, th")) cell.append("\t");
  for (const block of fragment.querySelectorAll(BLOCKS)) block.append("\n");
  const text = (fragment.textContent ?? "")
    .replaceAll("\0", "")
    .replace(/[^\S\n]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text ? { range, scroller, text, pages } : null;
}

function pageSuffix(pages: readonly string[]) {
  const first = pages[0];
  const last = pages.at(-1);
  if (first === undefined) return "";
  return first === last ? `, p. ${first}` : `, pp. ${first}–${last}`;
}

const oneLine = (path: string) => path.replace(/[\r\n]+/g, " ");

/** The curly quote also keeps a passage that starts with `/` from opening a composer command. */
const plainQuote = (path: string, { text, pages }: Passage) =>
  `“${text}”\n(${oneLine(path)}${pageSuffix(pages)})`;

function escapedMarkdown(...content: (string | Node)[]) {
  const container = document.createElement("div");
  container.append(...content);
  return serializeRenderedMarkdownFragment(container);
}

function passageMarkdown({ range, text, pages }: Passage, selection: Selection) {
  if (pages.length > 0) return escapedMarkdown(text);
  const ancestor = elementOf(range.commonAncestorContainer);
  const languageOf = (element: Element) =>
    element.closest("[data-language]")?.getAttribute("data-language") ?? null;
  const code = ancestor?.closest("pre, code");
  if (code) return serializeCodeBlockToMarkdown(range.toString(), languageOf(code)).trimEnd();
  const fragment = range.cloneContents();
  const blocks = fragment.querySelectorAll("pre");
  // The clipboard serializer writes code bare, which would read as Markdown inside a quote.
  if (blocks.length > 0) {
    for (const block of blocks)
      block.setAttribute(
        "data-markdown-copy",
        serializeCodeBlockToMarkdown(block.textContent ?? "", languageOf(block)),
      );
    return escapedMarkdown(fragment);
  }
  selection.removeAllRanges();
  selection.addRange(range);
  return chatMarkdownClipboardPayload(selection)?.text ?? escapedMarkdown(text);
}

function markdownQuote(path: string, passage: Passage, selection: Selection) {
  const source = document.createElement("code");
  source.textContent = oneLine(path);
  const attribution = `(${escapedMarkdown(source)}${pageSuffix(passage.pages)})`;
  return `${passageMarkdown(passage, selection)}\n\n${attribution}`
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

function ReferenceSelectionToolbar({
  toolbarRef,
  placement,
  onInsert,
  onQuote,
  onSaveEvidence,
  onCopy,
  onDismiss,
}: {
  toolbarRef: RefObject<HTMLDivElement | null>;
  placement: FileSelectionPlacement;
  onInsert: (() => void) | undefined;
  onQuote: () => void;
  onSaveEvidence: (() => void) | undefined;
  onCopy: (copy: (markdown: string) => void) => void;
  onDismiss: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const copyRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (error) => showAnchoredCopyErrorToast(copyRef, error, m),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and places it beside the selection before paint
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const viewport = { width: view.innerWidth, height: view.innerHeight };
    toolbar.style.left = "0px";
    toolbar.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: placement.bounds, viewport })}px`;
    const position = resolveSelectionToolbarPosition({
      ...placement,
      size: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
      viewport,
    });
    toolbar.style.left = `${position.x}px`;
    toolbar.style.top = `${position.y}px`;
  });

  const enterOnTab = useEffectEvent((event: KeyboardEvent) => {
    const toolbar = toolbarRef.current;
    if (
      !toolbar ||
      event.key !== "Tab" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.defaultPrevented ||
      toolbar.contains(event.target as Node) ||
      isEditableFocused(event.target)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    returnFocusRef.current = view.document.activeElement as HTMLElement | null;
    toolbar.querySelector("button")?.focus({ preventScroll: true });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the toolbar is portaled away from the document, so Tab reaches it only through a listener on the owner window
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => enterOnTab(event);
    view.document.addEventListener("keydown", onKeyDown, true);
    return () => view.document.removeEventListener("keydown", onKeyDown, true);
  }, [view]);

  return createPortal(
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={gt`Selection actions`}
      className="fixed z-50 flex flex-wrap gap-0.5 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          returnFocusRef.current?.focus({ preventScroll: true });
          onDismiss();
        }
      }}
    >
      {onSaveEvidence ? (
        <Button type="button" size="sm" variant="ghost" onClick={onSaveEvidence}>
          <BookmarkPlusIcon aria-hidden="true" />
          {gt`Save as evidence`}
        </Button>
      ) : null}
      {onInsert ? (
        <Button type="button" size="sm" variant="ghost" onClick={onInsert}>
          <PencilLineIcon aria-hidden="true" />
          {gt`Insert into draft`}
        </Button>
      ) : null}
      <Button type="button" size="sm" variant="ghost" onClick={onQuote}>
        <QuoteIcon aria-hidden="true" />
        {gt`Quote in chat`}
      </Button>
      <Button
        ref={copyRef}
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => onCopy((markdown) => copyToClipboard(markdown))}
      >
        {isCopied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
        <span aria-live="polite">{isCopied ? gt`Copied` : gt`Copy as Markdown`}</span>
      </Button>
    </div>,
    portalContainer ?? view.document.body,
  );
}

/** Offers quoting for text selected in a read-only document, with the file and PDF page it came from. */
export function ReferenceSelection({
  path,
  children,
  onInsert,
  onQuote,
  onSaveEvidence,
}: {
  path: string;
  children: ReactNode;
  onInsert?: ((quote: string) => void) | undefined;
  onQuote: (quote: string) => void;
  onSaveEvidence?: ((passage: EvidencePassage) => void) | undefined;
}) {
  const view = useOwnerWindow();
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const hidden = use(HiddenThreadContext);
  const [active, setActive] = useState<{ path: string; placement: FileSelectionPlacement } | null>(
    null,
  );
  const toolbarRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);

  const showActions = useEffectEvent((container: HTMLElement) => {
    const passage = readPassage(container, view.getSelection());
    const placement =
      passage &&
      resolveVisibleSelectionPlacement(
        passage.scroller.getBoundingClientRect(),
        Array.from(passage.range.getClientRects()),
      );
    setActive(placement && { path, placement });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes pointer, scroll, keyboard, and selection events on the document's DOM
  useEffect(() => {
    if (!root) return;
    const actions = observeSelectionActions({
      element: root,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onSelection: () => showActions(root),
      onDismiss: () => setActive(null),
    });
    actionsRef.current = actions;
    view.document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      view.document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [root, view]);

  const dismiss = () => {
    actionsRef.current?.cancel();
    setActive(null);
  };
  const send = (deliver: (passage: Passage) => void) => {
    // The document can re-render under an open toolbar, so read what is selected now.
    const selection = view.getSelection();
    const passage = root && readPassage(root, selection);
    dismiss();
    if (!passage) return;
    selection?.removeAllRanges();
    deliver(passage);
  };

  return (
    <div ref={setRoot} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {children}
      {!hidden && active?.path === path ? (
        <ReferenceSelectionToolbar
          toolbarRef={toolbarRef}
          placement={active.placement}
          onSaveEvidence={onSaveEvidence && (() => send(onSaveEvidence))}
          onInsert={onInsert && (() => send((passage) => onInsert(plainQuote(path, passage))))}
          onQuote={() => send((passage) => onQuote(plainQuote(path, passage)))}
          onCopy={(copy) => {
            const selection = view.getSelection();
            const passage = root && readPassage(root, selection);
            if (selection && passage) copy(markdownQuote(path, passage, selection));
            else dismiss();
          }}
          onDismiss={dismiss}
        />
      ) : null}
    </div>
  );
}
