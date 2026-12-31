import "./excalidrawAssets";
import "@excalidraw/excalidraw/index.css";
import "./canvasEditor.css";
import {
  CaptureUpdateAction,
  Excalidraw,
  exportToBlob,
  FONT_FAMILY,
  MainMenu,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import type {
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { CanvasOutbox } from "@t3tools/client-runtime/canvas-outbox";
import type { CanvasElement, CanvasEvent, CanvasFile } from "@t3tools/contracts/canvas";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";

type SceneElement = ReturnType<ExcalidrawImperativeAPI["getSceneElements"]>[number];
type Viewport = Pick<
  ReturnType<ExcalidrawImperativeAPI["getAppState"]>,
  "scrollX" | "scrollY" | "zoom"
>;

// Where the user left each canvas, for when its tab comes back.
const viewports = new Map<CanvasOutbox, Viewport>();

export interface CanvasEditorHandle {
  /** The selection, or the whole canvas without one. Null when there is nothing to show. */
  readonly exportImage: () => Promise<Blob | null>;
}

export interface CanvasEditorProps {
  readonly ref?: Ref<CanvasEditorHandle>;
  readonly outbox: CanvasOutbox;
  /** Delivers this canvas's events, starting with a snapshot. */
  readonly connect: (listener: (event: CanvasEvent) => void) => () => void;
  readonly appearance: "light" | "dark";
  readonly locale: string;
  readonly readOnly: boolean;
  /** Inside a phone's WebView, where a page can neither open nor download files. */
  readonly embedded?: boolean;
  readonly onDeleted?: (() => void) | undefined;
}

// The wire carries Excalidraw's own elements, which only Excalidraw's types describe in full.
const toScene = (elements: ReadonlyArray<CanvasElement>) =>
  restoreElements(
    // Restoring numbers the elements anew in array order, and the wire's order means nothing.
    (elements as unknown as ReadonlyArray<SceneElement>).toSorted((left, right) => {
      const [a, b] = left.index === right.index ? [left.id, right.id] : [left.index, right.index];
      return (a ?? "") < (b ?? "") ? -1 : 1;
    }),
    null,
    // An agent's text has estimated sizes, so measure it with the real font.
    { refreshDimensions: true, repairBindings: true },
  );
const toWire = (elements: ReadonlyArray<unknown>) => elements as ReadonlyArray<CanvasElement>;
const toFileData = (files: ReadonlyArray<CanvasFile>) => files as unknown as BinaryFileData[];
const fromFileData = (files: BinaryFiles): ReadonlyArray<CanvasFile> =>
  Object.values(files).map(({ id, mimeType, dataURL, created }) => ({
    id,
    mimeType,
    dataURL,
    created,
  }));

const LANGUAGES: Readonly<Record<string, string>> = {
  de: "de-DE",
  es: "es-ES",
  fr: "fr-FR",
  ja: "ja-JP",
  ko: "ko-KR",
  pl: "pl-PL",
  pt: "pt-BR",
  ru: "ru-RU",
  sv: "sv-SE",
  zh: "zh-CN",
};

/** Text measured or drawn before its font loads would keep the fallback font's width and look. */
const refreshText = async (editor: ExcalidrawImperativeAPI) => {
  const families = new Set(
    editor
      .getSceneElements()
      .flatMap((element) => (element.type === "text" ? [element.fontFamily] : [])),
  );
  if (families.size === 0) return;
  await Promise.all(
    Object.entries(FONT_FAMILY)
      .filter(([, id]) => families.has(id))
      .map(([name]) => document.fonts.load(`20px "${name}"`)),
  );
  const local = editor.getSceneElementsIncludingDeleted();
  const measured = new Map(toScene(toWire(local)).map((element) => [element.id, element]));
  const editing = editor.getAppState().editingTextElement?.id;
  editor.updateScene({
    elements: local.map((element) => {
      // A copy misses the drawing cache, which holds the arrow's gap for the old label width.
      if (element.type === "arrow") return { ...element };
      return element.type === "text" && element.id !== editing
        ? (measured.get(element.id) ?? element)
        : element;
    }),
    captureUpdate: CaptureUpdateAction.NEVER,
  });
};

/** Excalidraw bound to one stored canvas. The web panel and the phones' `/canvas.html` share it. */
export function CanvasEditor(props: CanvasEditorProps) {
  const { ref, outbox, connect, appearance, locale, readOnly, embedded, onDeleted } = props;
  const [initial, setInitial] = useState<{
    readonly elements: ReturnType<typeof toScene>;
    readonly files: BinaryFiles;
  } | null>(null);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  // Excalidraw rereads its initial data if it remounts. Data from before the last strokes would
  // then read as deleting them.
  const latest = useRef<ReturnType<typeof toScene> | null>(null);
  // Excalidraw hands out its API before it loads the initial scene, which would replace anything
  // applied until then. Its first change means the scene is in.
  const loaded = useRef(false);
  const waiting = useRef<CanvasEvent[]>([]);

  const record = (editor: ExcalidrawImperativeAPI) => {
    outbox.change(
      toWire(editor.getSceneElementsIncludingDeleted()),
      fromFileData(editor.getFiles()),
    );
  };
  const apply = (editor: ExcalidrawImperativeAPI, event: CanvasEvent) => {
    if (event.files.length > 0) editor.addFiles(toFileData(event.files));
    if (event.elements.length > 0) {
      const local = editor.getSceneElementsIncludingDeleted();
      // Labels measure against their shapes, so restore changes in the context of the whole scene.
      const incoming = new Map(event.elements.map((element) => [element.id, element]));
      const context = toWire(local).filter(({ id }) => !incoming.has(id));
      const restored = toScene([...context, ...event.elements]).filter(({ id }) =>
        incoming.has(id),
      );
      editor.updateScene({
        elements: reconcileElements(
          local,
          restored as unknown as Parameters<typeof reconcileElements>[1],
          editor.getAppState(),
        ),
        // Undo reverts the user's own steps, not an agent's.
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      if (restored.some(({ type }) => type === "text")) void refreshText(editor);
    }
    outbox.receive(event);
    if (event.snapshot) record(editor);
  };

  const onEvent = useStableCallback((event: CanvasEvent) => {
    if (event.state === "deleted") {
      outbox.receive(event);
      onDeleted?.();
      return;
    }
    if (api && loaded.current) {
      apply(api, event);
      return;
    }
    if (initial || !event.snapshot) {
      waiting.current.push(event);
      return;
    }
    outbox.receive(event);
    const { elements, files } = outbox.withUnsaved(event);
    setInitial({
      elements: toScene(elements),
      files: Object.fromEntries(toFileData(files).map((file) => [file.id, file])),
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the editor to the canvas's event stream
  useEffect(() => connect(onEvent), [connect, onEvent]);

  const onLoaded = (editor: ExcalidrawImperativeAPI) => {
    loaded.current = true;
    for (const event of waiting.current.splice(0)) apply(editor, event);
    void refreshText(editor);
    const elements = editor.getSceneElements();
    if (!viewports.has(outbox) && elements.length > 0) {
      editor.scrollToContent(elements, {
        fitToContent: true,
        maxZoom: 1,
        animate: false,
        // Excalidraw's fit does not leave room for its own floating toolbars.
        canvasOffsets: { top: 72, right: 16, bottom: 72, left: 16 },
      });
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves the last strokes when the editor goes away
  useEffect(() => () => void outbox.flush(), [outbox]);

  useImperativeHandle(
    ref,
    () => ({
      exportImage: async () => {
        if (!api) return null;
        const { selectedElementIds, viewBackgroundColor } = api.getAppState();
        const all = api.getSceneElements();
        const selected = all.filter(
          (element) =>
            selectedElementIds[element.id] ||
            (element.type === "text" &&
              element.containerId !== null &&
              selectedElementIds[element.containerId]),
        );
        const elements = selected.length > 0 ? selected : all;
        if (elements.length === 0) return null;
        return exportToBlob({
          elements,
          files: api.getFiles(),
          appState: { exportBackground: true, viewBackgroundColor, exportScale: 2 },
          mimeType: "image/png",
          exportPadding: 24,
          maxWidthOrHeight: 2400,
        });
      },
    }),
    [api],
  );

  if (initial === null) return null;
  const initialData = () => {
    const elements = latest.current ?? initial.elements;
    const lastView = viewports.get(outbox);
    return {
      elements,
      // The editor hands out its API while it still holds no files.
      files: { ...initial.files, ...api?.getFiles() },
      ...(lastView ? { appState: lastView } : {}),
    };
  };
  const uiOptions = {
    canvasActions: {
      toggleTheme: false,
      saveToActiveFile: false,
      // Only elements are saved, so a changed background would not last.
      changeViewBackgroundColor: false,
      ...(embedded ? { loadScene: false, export: false as const, saveAsImage: false } : {}),
    },
  };
  return (
    <div
      data-canvas-editor={embedded ? "embedded" : ""}
      onKeyDownCapture={(event) => {
        // Excalidraw links the selected shape with this shortcut and swallows it without one.
        if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
        if (api && Object.keys(api.getAppState().selectedElementIds).length > 0) return;
        event.preventDefault();
        event.stopPropagation();
        document.dispatchEvent(new KeyboardEvent("keydown", event.nativeEvent));
      }}
    >
      <Excalidraw
        excalidrawAPI={setApi}
        initialData={initialData}
        theme={appearance}
        langCode={LANGUAGES[locale.split("-")[0] ?? ""] ?? "en"}
        viewModeEnabled={readOnly}
        UIOptions={uiOptions}
        aiEnabled={false}
        onChange={(elements, appState) => {
          latest.current = [...elements];
          if (!api) return;
          if (!loaded.current) {
            onLoaded(api);
            return;
          }
          viewports.set(outbox, {
            scrollX: appState.scrollX,
            scrollY: appState.scrollY,
            zoom: appState.zoom,
          });
          // A stroke or drag saves once, when the pointer lifts.
          if (!readOnly && appState.cursorButton === "up") record(api);
        }}
      >
        <MainMenu>
          {embedded ? null : (
            <>
              <MainMenu.DefaultItems.LoadScene />
              <MainMenu.DefaultItems.Export />
              <MainMenu.DefaultItems.SaveAsImage />
            </>
          )}
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}
