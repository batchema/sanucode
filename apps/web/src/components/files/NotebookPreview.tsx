/* oxlint-disable react/no-array-index-key -- Notebook cells and outputs retain their saved source order. */
import {
  QuoteIcon,
  BookmarkIcon,
  Undo2Icon,
  ListStartIcon,
  CheckIcon,
  PencilIcon,
  PlayIcon,
} from "lucide-react";
import * as Schema from "effect/Schema";
import {
  readLocalStorageValue,
  writeLocalStorageValue,
  useLocalStorage,
} from "~/hooks/useLocalStorage";
import { NotebookOutline, notebookCellKeys } from "./NotebookOutline";
import { NotebookPrediction, NotebookStudyBar, type Prediction, type Study } from "./NotebookStudy";
import { requestConfirmDialog } from "~/confirmDialog";
import { Spinner } from "~/components/ui/spinner";
import { EXTENSION_TO_FILE_FORMAT } from "@pierre/diffs";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { T, useGT, useMessages, plural, part } from "gt-react";
import {
  type KeyboardEvent,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import ChatMarkdown from "~/components/ChatMarkdown";
import type { MarkdownExtensions } from "~/markdown/wordsHast";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { INITIAL_VIM_STATE, type VimMode } from "~/composer-vim";
import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import ReadOnlySourcePreview, { type SourceEditor } from "./ReadOnlySourcePreview";
import { sourcePositionAt } from "./sourceSelection";
import {
  handleSourceVimKeyDown,
  renderSourceVimBlock,
  showSourceVimBlock,
  type SourceVim,
} from "./sourceVim";
import DocumentPages from "./DocumentPages";
import {
  FileSurfaceAction,
  FileSurfaceNotice,
  selectRenderedContentOnSelectAll,
} from "./fileSurfaceChrome";
import type { OfficeWorkerResult } from "./officePreviewProtocol";
import { createPositionMemory, PreviewPositionKey } from "./previewPosition";

const Bookmarks = Schema.Array(Schema.String);
const ReadingPoint = Schema.Struct({ key: Schema.String, cell: Schema.Number });
const savedPositions = createPositionMemory<{
  readonly first: number;
  readonly visible: number;
  readonly cell: number;
  readonly offset: number;
}>();
const cellsOf = (root: HTMLElement) => root.querySelectorAll(":scope > div > div > section");

const INTERACTIVE = "button, a, input, textarea, select, [role=button], [contenteditable=true]";

// Saved notebooks must not load URLs or turn authored links into app actions.
const NOTEBOOK_MARKDOWN: MarkdownExtensions = { inert: true };

const FORMAT_TO_EXTENSION = new Map<string, string>();
for (const [extension, format] of Object.entries(EXTENSION_TO_FILE_FORMAT)) {
  if (format && !FORMAT_TO_EXTENSION.has(format)) FORMAT_TO_EXTENSION.set(format, extension);
}

function notebookCellExtension(kind: "code" | "markdown" | "raw", language: string) {
  if (kind === "markdown") return "md";
  if (kind !== "code") return "txt";
  const normalized = language.toLowerCase();
  if (/^c\+\+\d*$/.test(normalized)) return "cpp";
  if (normalized === "c#") return "cs";
  if (normalized === "f#") return "fs";
  return FORMAT_TO_EXTENSION.get(normalized) ?? normalized;
}

/** Where editing starts in a cell. `last` is its last line, for moving up into it. */
interface CellCaret {
  readonly line: number | "last";
  readonly character: number;
}

interface NotebookCellEdit {
  /** Vim keys, or null when the Vim setting is off. */
  readonly vim: SourceVim | null;
  readonly vimMode: VimMode;
  readonly caret: CellCaret | null;
  readonly change: (source: string) => void;
  /** Shift+Enter: runs the cell and moves on. */
  readonly run: () => void;
  /** Escape: stops editing, keeping where the caret was for the next Enter. */
  readonly leave: (caret: CellCaret | null) => void;
}

function NotebookSource(props: {
  readonly name: string;
  readonly text: string;
  readonly edit?: NotebookCellEdit | undefined;
}) {
  const { edit } = props;
  const [height, setHeight] = useState(() =>
    Math.min(360, props.text.split("\n", 18).length * 20 + 16),
  );
  const wrapper = useRef<HTMLDivElement>(null);
  const editorRef = useRef<SourceEditor | null>(null);
  const focused = useRef(false);
  const measure = (node: HTMLElement) => {
    setHeight(Math.min(360, Math.ceil(node.getBoundingClientRect().height)));
  };
  const showBlock = useStableCallback(() => {
    const editor = editorRef.current;
    if (editor && focused.current)
      showSourceVimBlock(editor, edit?.vim?.state.current.mode ?? null);
  });
  // Normal mode takes text only through keys, not from dictation or an emoji picker. The
  // editor's find field takes text as usual.
  const keepText = useStableCallback((event: Event) => {
    if (edit?.vim?.state.current.mode !== "normal" || !event.cancelable) return;
    const target = event.composedPath()[0] ?? null;
    if (!isElementOfAnyWindow(target) || !(target as HTMLElement).isContentEditable) return;
    event.preventDefault();
    event.stopPropagation();
  });
  const vimOn = Boolean(edit?.vim);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows caret moves and text input the editor handles by itself, which only the DOM reports
  useEffect(() => {
    const node = wrapper.current;
    const view = node?.ownerDocument.defaultView;
    if (!vimOn || !node || !view) return;
    let frame = 0;
    // The editor reads the new selection in its own listener, which can run after this one.
    const follow = () => {
      view.cancelAnimationFrame(frame);
      frame = view.requestAnimationFrame(showBlock);
    };
    view.document.addEventListener("selectionchange", follow);
    node.addEventListener("beforeinput", keepText, true);
    return () => {
      view.cancelAnimationFrame(frame);
      view.document.removeEventListener("selectionchange", follow);
      node.removeEventListener("beforeinput", keepText, true);
    };
  }, [vimOn, showBlock, keepText]);
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const editor = editorRef.current;
    const key = event.nativeEvent;
    const target = key.composedPath()[0] ?? null;
    if (!edit || !editor || key.isComposing) return;
    if (!isElementOfAnyWindow(target) || !(target as HTMLElement).isContentEditable) return;
    const modified = key.altKey || key.metaKey || key.ctrlKey;
    if (key.key === "Enter" && key.shiftKey && !modified) {
      event.preventDefault();
      event.stopPropagation();
      edit.run();
      return;
    }
    if (edit.vim && handleSourceVimKeyDown(editor, key, edit.vim)) return;
    if (key.key === "Escape" && !key.shiftKey && !modified) {
      event.preventDefault();
      event.stopPropagation();
      const head = editor.getViewState().selections?.at(-1);
      edit.leave(head ? (head.direction === -1 ? head.start : head.end) : null);
    }
  };
  const normal = edit?.vim !== null && edit?.vimMode === "normal";
  return (
    <div
      ref={wrapper}
      // Normal mode draws a block in place of the caret.
      className={
        normal
          ? "flex min-h-0 flex-col caret-transparent [--diffs-bg-caret-override:transparent]"
          : "flex min-h-0 flex-col"
      }
      style={{ height }}
      onKeyDownCapture={keyDown}
    >
      <ReadOnlySourcePreview
        name={props.name}
        text={props.text}
        onPostRender={measure}
        edit={
          edit && {
            onChange: edit.change,
            onAttach: (editor) => {
              editorRef.current = editor;
              const lastLine = props.text.split("\n").length - 1;
              const line = edit.caret?.line ?? 0;
              wrapper.current?.scrollIntoView({ block: "nearest" });
              // Without preventScroll, the editor also scrolls a long cell to the caret.
              editor.focus({
                lineNumber: (line === "last" ? lastLine : Math.min(line, lastLine)) + 1,
                character: edit.caret?.character ?? 0,
              });
            },
            onComplete: () => {
              editorRef.current = null;
              focused.current = false;
            },
            onFocus: () => {
              focused.current = true;
              showBlock();
            },
            onBlur: () => {
              focused.current = false;
              editorRef.current?.setCarets([]);
            },
            onRender: () => {
              const node = wrapper.current?.querySelector<HTMLElement>("diffs-container");
              if (node) measure(node);
            },
            renderCaret: renderSourceVimBlock,
          }
        }
      />
    </div>
  );
}

function NotebookText(props: { readonly text: string }) {
  return (
    <pre className="overflow-x-auto p-4 text-xs whitespace-pre-wrap break-words">{props.text}</pre>
  );
}

function NotebookImage(props: {
  readonly src: string;
  readonly alt: string;
  readonly fallback: string | undefined;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (failedSrc === props.src && props.fallback?.trim())
    return <NotebookText text={props.fallback} />;
  return (
    <img
      src={props.src}
      alt={props.alt}
      loading="lazy"
      className="max-h-96 max-w-full p-4 object-contain"
      onError={() => setFailedSrc(props.src)}
    />
  );
}

export default function NotebookPreview(props: {
  readonly notebook: Extract<OfficeWorkerResult, { type: "notebook" }>;
  readonly sizeBytes?: number | undefined;
  readonly editor?: {
    keys: readonly string[];
    study?: Study | undefined;
    quote: (index: number, includeOutput: boolean) => void;
    toolbar: React.ReactNode;
    notice: React.ReactNode;
    reset?: ((index: number) => void) | undefined;
    changed: ReadonlySet<number>;
    running: number | null;
    run: (index: number, above?: boolean) => boolean;
    change: (index: number, source: string) => void;
  };
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const editor = props.editor;
  // Jupyter's selected cell: Enter edits it at `caret`, and leaving an edit returns to it.
  const [selected, setSelected] = useState<{
    readonly index: number;
    readonly caret: CellCaret | null;
    readonly editing: boolean;
  } | null>(null);
  const editing = selected?.editing ? selected.index : null;
  const root = useRef<HTMLDivElement>(null);
  const vimEnabled = useClientSettings((settings) => settings.composerVimMode);
  const [vimMode, setVimMode] = useState<VimMode>("normal");
  // One engine for the notebook, so a yank in one cell can be put in another.
  const vimState = useRef(INITIAL_VIM_STATE);
  const editCell = (
    index: number,
    caret: CellCaret | null = null,
    column: number | null = null,
  ) => {
    vimState.current = { ...vimState.current, mode: "normal", pending: [], insert: null, column };
    setVimMode("normal");
    setSelected({ index, caret, editing: true });
  };
  const selectCell = (index: number, caret: CellCaret | null = null) => {
    setSelected({ index, caret, editing: false });
  };
  const positionKey = useContext(PreviewPositionKey);
  const cells = props.notebook.cells;
  const keys = editor?.keys ?? notebookCellKeys(cells);
  const firstCode = cells.findIndex((cell) => cell.kind === "code");
  const [marks, setMarks] = useLocalStorage("sanucode.bookmarks." + positionKey, [], Bookmarks);
  const markedKeys = new Set(marks);
  const bookmarks = new Set(keys.flatMap((key, i) => (markedKeys.has(key) ? [i] : [])));
  const location = "sanucode.reading." + positionKey;
  const [anchor, setAnchor] = useState(() => {
    const recent = savedPositions.get(positionKey);
    if (recent && recent.cell < cells.length) return recent;
    const stored = positionKey
      ? readLocalStorageValue(location, { key: "", cell: 0 }, ReadingPoint)
      : null;
    const found = stored ? keys.indexOf(stored.key) : -1;
    const cell =
      found >= 0 ? found : Math.max(0, Math.min(Math.floor(stored?.cell ?? 0), cells.length - 1));
    return { first: cell, cell, visible: cell + 20, offset: 0 };
  });
  const first = anchor.first < cells.length ? anchor.first : 0;
  const [visible, setVisible] = useState(anchor.visible);
  const jump = (index: number) => {
    selectCell(index);
    setAnchor({ first: index, cell: index, visible: index + 20, offset: 0 });
    setVisible(index + 20);
    if (positionKey)
      writeLocalStorageValue(
        location,
        { key: keys[index]!, cell: index },
        { key: "", cell: 0 },
        ReadingPoint,
      );
  };
  const vim: SourceVim | null = vimEnabled
    ? {
        state: vimState,
        onModeChange: setVimMode,
        onEdge: (direction, column) => {
          if (editing === null) return;
          const next = editing + (direction === "down" ? 1 : -1);
          if (next < 0 || next >= cells.length) return;
          if (next >= visible) setVisible(visible + 20);
          if (next < first)
            setAnchor({ first: Math.max(0, first - 20), cell: next, visible, offset: 0 });
          editCell(next, { line: direction === "down" ? 0 : "last", character: column }, column);
        },
      }
    : null;
  const outline = cells.length ? (
    <NotebookOutline cells={cells} bookmarks={bookmarks} jump={jump} />
  ) : null;
  const scroll = useRef<HTMLDivElement>(null);
  const savePosition = (root: HTMLElement, expanded: number) => {
    const top = root.getBoundingClientRect().top;
    const cells = cellsOf(root);
    let low = 0;
    let high = cells.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (cells[mid]!.getBoundingClientRect().bottom > top) high = mid;
      else low = mid + 1;
    }
    const cell = Math.min(low, Math.max(0, cells.length - 1));
    savedPositions.set(positionKey, {
      first,
      visible: expanded,
      cell: first + cell,
      offset: top - (cells[cell]?.getBoundingClientRect().top ?? top),
    });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Return a reopened notebook to its saved cell once the cells have laid out.
  useLayoutEffect(() => {
    const root = scroll.current;
    const cell = root ? cellsOf(root)[anchor.cell - anchor.first] : undefined;
    if (!root || !cell) return;
    root.scrollTop +=
      cell.getBoundingClientRect().top -
      root.getBoundingClientRect().top +
      anchor.offset -
      (anchor.offset === 0 ? 12 : 0);
    savedPositions.set(positionKey, anchor);
  }, [anchor, positionKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Save the top cell after scrolling settles without writing to storage on every frame.
  useEffect(() => {
    const root = scroll.current;
    if (!root || !positionKey) return;
    const remember = () => {
      const cell = savedPositions.get(positionKey)?.cell;
      if (cell !== undefined && keys[cell])
        writeLocalStorageValue(
          location,
          { key: keys[cell], cell },
          { key: "", cell: 0 },
          ReadingPoint,
        );
    };
    root.addEventListener("scrollend", remember);
    return () => root.removeEventListener("scrollend", remember);
  }, [keys, location, positionKey]);
  const [outputView, setOutputView] = useState(() => ({
    mounted: new Set<string>(),
    heights: new Map<string, number>(),
  }));
  const [predict, setPredict] = useState(true);
  const [predictions, setPredictions] = useState<ReadonlyMap<string, Prediction>>(new Map());
  const study = editor?.study;
  const prompts =
    predict && study ? study.ids.map((id, i) => (editor?.changed.has(i) ? null : id)) : [];
  function retry(id: string) {
    setPredictions((old) => {
      const next = new Map(old);
      next.delete(id);
      return next;
    });
  }
  function hidden(index: number) {
    const id = prompts[index];
    return !!id && !predictions.has(id);
  }
  const outputKeys = cells
    .slice(first, visible)
    .flatMap((cell, i) =>
      hidden(i + first)
        ? []
        : cell.outputs.flatMap((out, j) =>
            out.kind === "html" ? [String(i + first) + "-" + j] : [],
          ),
    )
    .join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe output visibility and measure departing outputs to bound iframe lifetimes while preserving scroll height.
  useEffect(() => {
    const root = scroll.current;
    if (!root || !outputKeys) return;
    const inView = new Set<Element>();
    const nearby = new Set<Element>();
    let active = new Set<Element>();
    const outputKey = (node: Element) => node.getAttribute("data-notebook-output")!;
    const track = (candidates: Set<Element>) => (entries: IntersectionObserverEntry[]) => {
      for (const entry of entries) {
        if (entry.isIntersecting) candidates.add(entry.target);
        else candidates.delete(entry.target);
      }
      // Mount every visible output. Only preload while the total is below 16.
      const next = new Set(inView);
      for (const node of nearby) {
        if (next.size >= 16) break;
        next.add(node);
      }
      const departing = [...active].filter((node) => !next.has(node));
      if (active.size === next.size && departing.length === 0) return;
      const measured = departing
        .map((node) => [outputKey(node), node.clientHeight] as const)
        .filter(([, height]) => height > 0);
      active = next;
      setOutputView((old) => ({
        mounted: new Set(Array.from(next, outputKey)),
        heights: new Map([...old.heights, ...measured]),
      }));
    };
    const viewportObserver = new IntersectionObserver(track(inView), { root });
    const preloadObserver = new IntersectionObserver(track(nearby), { root, rootMargin: "160px" });
    for (const node of root.querySelectorAll("[data-notebook-output]")) {
      viewportObserver.observe(node);
      preloadObserver.observe(node);
    }
    return () => {
      viewportObserver.disconnect();
      preloadObserver.disconnect();
    };
  }, [outputKeys]);
  return (
    <>
      {editor ? (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1">
            {outline}
            {editor.toolbar}
          </div>
          {editor.notice}
          {study ? (
            <NotebookStudyBar
              study={study}
              changed={editor.changed}
              predictions={predictions}
              predict={predict}
              toggle={setPredict}
              jump={jump}
              retry={(index) => {
                setPredict(true);
                retry(study.ids[index]!);
                jump(index);
              }}
            />
          ) : null}
        </>
      ) : (
        <>
          <div
            className="flex flex-wrap items-center gap-2 border-b border-border/60 px-2 py-1 text-xs text-muted-foreground tabular-nums"
            role="status"
          >
            {outline}
            {gt`${plural(
              { count: props.notebook.cells.length },
              {
                one: part`${{ formatted: props.notebook.cells.length.toLocaleString(locale) }} cell`,
                other: part`${{ formatted: props.notebook.cells.length.toLocaleString(locale) }} cells`,
              },
            )}`}{" "}
            · {props.notebook.language}
            {props.sizeBytes !== undefined
              ? ` · ${props.sizeBytes === 0 ? gt`0 bytes` : formatAttachmentSize(props.sizeBytes, messages, locale)}`
              : ""}
          </div>
          <FileSurfaceNotice>
            <T>Saved outputs only. Code is never executed.</T>
          </FileSurfaceNotice>
        </>
      )}
      <div
        ref={scroll}
        className="scrollbar-gutter-both min-h-0 flex-1 overflow-auto"
        onKeyDown={selectRenderedContentOnSelectAll}
        onScroll={(event) => savePosition(event.currentTarget, visible)}
      >
        <div
          ref={root}
          tabIndex={-1}
          aria-keyshortcuts={editor ? "Enter Space Shift+Space" : "Space Shift+Space"}
          className="group/notebook min-h-full outline-none"
          onKeyDown={(event) => {
            if (!editor || !selected || selected.editing) return;
            const { key, shiftKey, altKey, metaKey, ctrlKey, target } = event;
            if (key !== "Enter" || shiftKey || altKey || metaKey || ctrlKey) return;
            // A focused button, link or field keeps its own Enter.
            if (!isElementOfAnyWindow(target) || target.closest(INTERACTIVE)) return;
            event.preventDefault();
            editCell(selected.index, selected.caret);
          }}
        >
          <div className="mx-auto max-w-4xl space-y-5 px-5 py-6">
            {first > 0 ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const next = Math.max(0, first - 20);
                  setAnchor({ first: next, cell: next, visible, offset: 0 });
                }}
              >{gt`Show earlier cells`}</Button>
            ) : null}
            {cells.slice(first, visible).map((cell, offset) => {
              const index = first + offset;
              const marked = bookmarks.has(index);
              const id = prompts[index];
              const prediction = id ? predictions.get(id) : undefined;
              // Practice cells wait for a run to finish before they take edits.
              const cellEdit: NotebookCellEdit | undefined =
                editor && editing === index && !(editor.reset && editor.running !== null)
                  ? {
                      vim,
                      vimMode,
                      caret: selected?.caret ?? null,
                      change: (source) => editor.change(index, source),
                      run: () => {
                        if (cell.kind === "code" && !editor.run(index)) return;
                        const next = index + 1;
                        if (next === visible) setVisible(visible + 20);
                        if (next < props.notebook.cells.length) editCell(next);
                        else selectCell(index);
                      },
                      leave: (caret) => {
                        selectCell(index, caret);
                        root.current?.focus({ preventScroll: true });
                      },
                    }
                  : undefined;
              return (
                <section
                  key={index}
                  aria-label={gt`Cell ${{ number: String(index + 1) }}`}
                  className={
                    editor && selected?.index === index
                      ? "min-w-0 overflow-hidden rounded-md border border-border/60 group-focus-within/notebook:border-ring"
                      : "min-w-0 overflow-hidden rounded-md border border-border/60"
                  }
                  onClick={(event) => {
                    if (!editor || editing === index) return;
                    const { target } = event;
                    if (!isElementOfAnyWindow(target) || target.closest(INTERACTIVE)) return;
                    const code = target.closest("diffs-container")?.shadowRoot;
                    const caret = code && sourcePositionAt(code, event.clientX, event.clientY);
                    selectCell(index, caret ?? null);
                  }}
                >
                  <div className="flex items-center gap-1 border-b border-border/60 bg-muted/30 px-2 py-1 text-xs text-muted-foreground">
                    {editor && cell.kind === "code" ? (
                      <FileSurfaceAction
                        label={gt`Run cell ${{ number: String(index + 1) }}`}
                        disabled={editor.running !== null}
                        onPress={() => void editor.run(index)}
                      >
                        {editor.running === index ? <Spinner size="sm" /> : <PlayIcon />}
                      </FileSurfaceAction>
                    ) : null}
                    <span className="mr-auto">
                      {editor && cell.kind === "code" ? `[${cell.executionCount ?? " "}] ` : null}
                      {cell.kind === "code" ? props.notebook.language : cell.kind} · {index + 1}
                    </span>
                    {cellEdit && vim ? (
                      <Badge variant="secondary" size="sm" role="status">
                        {vimMode === "normal" ? "NORMAL" : "INSERT"}
                      </Badge>
                    ) : null}
                    {editor?.reset && editor.changed.has(index) ? (
                      <FileSurfaceAction
                        label={gt`Restore original cell`}
                        disabled={editor.running !== null}
                        onPress={() => editor.reset?.(index)}
                      >
                        <Undo2Icon />
                      </FileSurfaceAction>
                    ) : null}
                    {editor?.reset && cell.kind === "code" && index > firstCode ? (
                      <FileSurfaceAction
                        label={gt`Run code cells above`}
                        disabled={editor.running !== null}
                        onPress={async () => {
                          if (
                            await requestConfirmDialog(
                              gt`Run all code above this cell in the live kernel? This includes cells outside the current view.`,
                              { initialFocus: "cancel" },
                            )
                          )
                            editor.run(index, true);
                        }}
                      >
                        <ListStartIcon />
                      </FileSurfaceAction>
                    ) : null}
                    {editor ? (
                      <FileSurfaceAction
                        label={
                          hidden(index)
                            ? gt`Quote cell in chat`
                            : gt`Quote cell and text output in chat`
                        }
                        onPress={() => editor.quote(index, !hidden(index))}
                      >
                        <QuoteIcon />
                      </FileSurfaceAction>
                    ) : null}
                    {positionKey ? (
                      <FileSurfaceAction
                        label={marked ? gt`Remove bookmark` : gt`Bookmark cell`}
                        pressed={marked}
                        onPress={() => {
                          const key = keys[index]!;
                          setMarks((old) =>
                            old.includes(key)
                              ? old.filter((item) => item !== key)
                              : [key, ...old].slice(0, 500),
                          );
                        }}
                      >
                        <BookmarkIcon
                          className={marked ? "fill-current text-primary" : undefined}
                        />
                      </FileSurfaceAction>
                    ) : null}
                    {editor ? (
                      <FileSurfaceAction
                        label={
                          editing === index
                            ? gt`Done editing`
                            : gt`Edit cell ${{ number: String(index + 1) }}`
                        }
                        onPress={() => (editing === index ? selectCell(index) : editCell(index))}
                      >
                        {editing === index ? <CheckIcon /> : <PencilIcon />}
                      </FileSurfaceAction>
                    ) : null}
                  </div>
                  {cell.kind === "markdown" && editing !== index ? (
                    <ChatMarkdown
                      text={cell.source}
                      cwd={undefined}
                      parseRawHtml={false}
                      extensions={NOTEBOOK_MARKDOWN}
                      className="px-4 py-3"
                    />
                  ) : editing === index || cell.source.trim() ? (
                    <NotebookSource
                      // The editor names its textbox after the file.
                      name={`${gt`Cell ${{ number: String(index + 1) }}`}.${notebookCellExtension(cell.kind, props.notebook.language)}`}
                      text={cell.source}
                      edit={cellEdit}
                    />
                  ) : null}
                  {study && id ? (
                    <NotebookPrediction
                      key={id}
                      prediction={prediction}
                      due={study.reviews.find((card) => card.id === id)?.due}
                      reveal={(value) => setPredictions((old) => new Map(old).set(id, value))}
                      retry={() => retry(id)}
                      grade={(correct) => {
                        if (!prediction) return;
                        study.grade(id, correct);
                        setPredictions((old) => new Map(old).set(id, { ...prediction, correct }));
                      }}
                    />
                  ) : null}
                  {(hidden(index) ? [] : cell.outputs).map((output, outputIndex) => {
                    const key = `${index}-${outputIndex}`;
                    const mounted = outputView.mounted.has(key);
                    const estimatedHeight = outputView.heights.get(key) ?? 80;
                    return (
                      <div
                        key={outputIndex}
                        data-notebook-output={output.kind === "html" ? key : undefined}
                        className="box-content border-t border-border/60"
                        style={{
                          minHeight:
                            output.kind === "html" && !mounted ? estimatedHeight : undefined,
                        }}
                      >
                        {output.kind === "html" ? (
                          mounted ? (
                            <DocumentPages
                              html={output.text}
                              name={gt`Cell ${{ number: String(index + 1) }} HTML output`}
                              output
                              estimatedOutputHeight={estimatedHeight}
                            />
                          ) : null
                        ) : output.kind === "image" ? (
                          <NotebookImage
                            src={output.text}
                            alt={gt`Cell ${{ number: String(index + 1) }} output`}
                            fallback={output.fallback}
                          />
                        ) : (
                          <NotebookText text={output.text} />
                        )}
                      </div>
                    );
                  })}
                </section>
              );
            })}
            {props.notebook.cells.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                <T>This notebook is empty.</T>
              </p>
            ) : null}
            {visible < props.notebook.cells.length ? (
              <div className="select-none">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (scroll.current) savePosition(scroll.current, visible + 20);
                    setVisible(visible + 20);
                  }}
                >
                  {gt`${plural(
                    { count: props.notebook.cells.length - visible },
                    {
                      one: part`Show more cells (${{ count: props.notebook.cells.length - visible }} remaining)`,
                      other: part`Show more cells (${{ count: props.notebook.cells.length - visible }} remaining)`,
                    },
                  )}`}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}
