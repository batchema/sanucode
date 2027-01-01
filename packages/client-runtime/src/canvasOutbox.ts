import type { CanvasElement, CanvasEvent, CanvasFile } from "@t3tools/contracts/canvas";

export interface CanvasChanges {
  readonly elements: ReadonlyArray<CanvasElement>;
  readonly files: ReadonlyArray<CanvasFile>;
}

/** `gone`: the canvas was deleted, so nothing here can be saved again. */
export type CanvasSaveResult = "saved" | "failed" | "gone";

export type CanvasSaveStatus = "saved" | "saving" | "failed";

interface Revision {
  readonly version: number;
  readonly versionNonce: number;
}

const SAVE_DELAY_MS = 300;
const RETRY_DELAY_MS = 3_000;

const revisionOf = ({ version, versionNonce }: CanvasElement): Revision => ({
  version,
  versionNonce,
});
const isSame = (left: Revision | undefined, right: Revision) =>
  left?.version === right.version && left.versionNonce === right.versionNonce;
/** Excalidraw's rule, which the server applies too. */
const isNewer = (left: Revision, right: Revision | undefined) =>
  right === undefined ||
  left.version > right.version ||
  (left.version === right.version && left.versionNonce < right.versionNonce);

/** Excalidraw leaves `undefined` in optional fields, which the wire rejects. */
const toJson = (element: CanvasElement): CanvasElement =>
  JSON.parse(JSON.stringify(element)) as CanvasElement;

/**
 * What one editor has drawn and the server does not have yet. It outlives the editor, so closing
 * the tab while offline loses nothing until the app itself closes.
 */
export function createCanvasOutbox(options: {
  readonly save: (changes: CanvasChanges) => Promise<CanvasSaveResult>;
  /** How long strokes gather before they are saved together. */
  readonly delay?: number;
  /** The elements are plain JSON already, or `save` turns them into it before it returns. */
  readonly plainElements?: boolean;
  readonly random?: () => number;
}) {
  const {
    save,
    delay: saveDelay = SAVE_DELAY_MS,
    plainElements = false,
    // oxlint-disable-next-line effecttsgo/global-random -- a merge tie-breaker in browser code, outside Effect
    random = () => Math.floor(Math.random() * 2 ** 31),
  } = options;
  /** The last revision the server is known to hold, with the element for writing a deletion. */
  const synced = new Map<
    string,
    { readonly revision: Revision; readonly element: CanvasElement }
  >();
  const syncedFiles = new Set<string>();
  const pending = new Map<string, CanvasElement>();
  const pendingFiles = new Map<string, CanvasFile>();
  const listeners = new Set<() => void>();
  let status: CanvasSaveStatus = "saved";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let gone = false;

  const setStatus = (next: CanvasSaveStatus) => {
    if (status === next) return;
    status = next;
    for (const listener of listeners) listener();
  };
  const isEmpty = () => pending.size === 0 && pendingFiles.size === 0;
  const schedule = (delay: number) => {
    clearTimeout(timer);
    // oxlint-disable-next-line effecttsgo/global-timers -- a debounce in browser code, outside Effect
    timer = setTimeout(() => void flush(), delay);
  };

  const send = async () => {
    while (!isEmpty() && !gone) {
      setStatus("saving");
      // One image per request, ahead of the shapes that show it.
      const [file] = pendingFiles.values();
      const elements = file ? [] : [...pending.values()];
      // Excalidraw changes elements in place, so remember what this request holds.
      const sent = elements.map((element) => ({ element, revision: revisionOf(element) }));
      const result = await save({
        elements: plainElements ? elements : elements.map(toJson),
        files: file ? [file] : [],
      }).catch((): CanvasSaveResult => "failed");
      if (result === "gone") {
        gone = true;
        pending.clear();
        pendingFiles.clear();
      } else if (result === "failed") {
        setStatus("failed");
        schedule(RETRY_DELAY_MS);
        return;
      }
      if (file) {
        pendingFiles.delete(file.id);
        syncedFiles.add(file.id);
      }
      for (const { element, revision } of sent) {
        if (isNewer(revision, synced.get(element.id)?.revision)) {
          synced.set(element.id, { revision, element });
        }
        const current = pending.get(element.id);
        if (current && isSame(revision, current)) pending.delete(element.id);
      }
    }
    setStatus("saved");
  };

  const flush = (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    running ??= send().finally(() => {
      running = undefined;
    });
    return running;
  };

  const unsaved = (): CanvasChanges => ({
    elements: [...pending.values()],
    files: [...pendingFiles.values()],
  });

  return {
    /** Queues what another outbox, the one inside a phone's WebView, has to save. */
    add({ elements, files }: CanvasChanges) {
      if (gone) return;
      for (const element of elements) {
        const known = pending.get(element.id) ?? synced.get(element.id)?.element;
        if (isNewer(element, known)) pending.set(element.id, element);
      }
      for (const file of files) if (!syncedFiles.has(file.id)) pendingFiles.set(file.id, file);
      if (!isEmpty() && timer === undefined) schedule(saveDelay);
    },
    /** Records the whole scene; whatever differs from the server is saved shortly after. */
    change(elements: ReadonlyArray<CanvasElement>, files: ReadonlyArray<CanvasFile>) {
      if (gone) return;
      const present = new Set<string>();
      let changed = false;
      for (const element of elements) {
        present.add(element.id);
        if (isSame(synced.get(element.id)?.revision, element)) continue;
        // The same object can hold a newer revision than when it was queued.
        pending.set(element.id, element);
        changed = true;
      }
      // Clearing the canvas or opening a file drops elements without marking them deleted.
      for (const [id, { revision, element }] of synced) {
        if (present.has(id) || element.isDeleted) continue;
        const tombstone = {
          ...element,
          isDeleted: true,
          version: revision.version + 1,
          versionNonce: random(),
        };
        pending.set(id, tombstone);
        synced.set(id, { revision, element: tombstone });
        changed = true;
      }
      const shown = new Set(
        elements.flatMap((element) =>
          element.type === "image" && !element.isDeleted ? [element.fileId] : [],
        ),
      );
      for (const file of files) {
        if (!shown.has(file.id) || syncedFiles.has(file.id) || pendingFiles.has(file.id)) continue;
        pendingFiles.set(file.id, file);
        changed = true;
      }
      if (changed && timer === undefined) schedule(saveDelay);
    },
    /** Call after the editor's scene holds the event's elements, or they would read as deleted. */
    receive(event: CanvasEvent) {
      if (event.state === "deleted") {
        gone = true;
        pending.clear();
        pendingFiles.clear();
        clearTimeout(timer);
        setStatus("saved");
        return;
      }
      // The server never drops an image, and a phone gets a snapshot's images after its shapes.
      if (event.snapshot) synced.clear();
      for (const element of event.elements) {
        const revision = revisionOf(element);
        if (!event.snapshot && !isNewer(revision, synced.get(element.id)?.revision)) continue;
        synced.set(element.id, { revision, element });
        const waiting = pending.get(element.id);
        if (waiting && !isNewer(waiting, revision)) pending.delete(element.id);
      }
      for (const file of event.files) {
        syncedFiles.add(file.id);
        pendingFiles.delete(file.id);
      }
      // A snapshot means the connection is back.
      if (event.snapshot && !isEmpty()) schedule(0);
    },
    /** A snapshot plus what an earlier editor drew and never got to save. */
    withUnsaved(event: CanvasEvent): CanvasEvent {
      const { elements, files } = unsaved();
      const drawn = new Set(elements.map(({ id }) => id));
      return {
        ...event,
        elements: [...event.elements.filter(({ id }) => !drawn.has(id)), ...elements],
        files: [...event.files, ...files],
      };
    },
    flush: () => (isEmpty() ? Promise.resolve() : flush()),
    isEmpty,
    status: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type CanvasOutbox = ReturnType<typeof createCanvasOutbox>;
