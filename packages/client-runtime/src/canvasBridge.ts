import type { CanvasEvent } from "@t3tools/contracts/canvas";

import type { CanvasChanges } from "./canvasOutbox.ts";
import type { CanvasSession } from "./canvasSessions.ts";

// The server's `/canvas.html` is the web editor on its own. The mobile apps show it in a WebView
// and carry its reads and saves over their own connection, so the page never holds a credential.

const CANVAS_PAGE_PATH = "/canvas.html";
export const CANVAS_PAGE_ROOT_ID = "t3-canvas";

export type CanvasPageMessage =
  | { readonly type: "ready" }
  | { readonly type: "save"; readonly id: number; readonly changes: CanvasChanges }
  /** Null when there is nothing drawn, or it could not be rendered. */
  | { readonly type: "image"; readonly image: CanvasImage | null };

export interface CanvasImage {
  readonly dataUrl: string;
  readonly mimeType: "image/png";
  readonly width: number;
  readonly height: number;
}

export interface CanvasPageConfiguration {
  readonly appearance: "light" | "dark";
  readonly locale: string;
  readonly readOnly: boolean;
}

export type CanvasHostMessage =
  | ({ readonly type: "canvas-configure" } & CanvasPageConfiguration)
  | { readonly type: "canvas-event"; readonly event: CanvasEvent }
  /** The app has the changes. It saves them itself, even after the page is gone. */
  | { readonly type: "canvas-received"; readonly id: number }
  | { readonly type: "canvas-export" };

export function canvasPageUrl(environmentUrl: string): string | null {
  try {
    const url = new URL(CANVAS_PAGE_PATH, environmentUrl);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const readImage = (value: unknown): CanvasImage | null =>
  isRecord(value) &&
  typeof value.dataUrl === "string" &&
  value.dataUrl.startsWith("data:image/png;") &&
  typeof value.width === "number" &&
  typeof value.height === "number"
    ? { dataUrl: value.dataUrl, mimeType: "image/png", width: value.width, height: value.height }
    : null;

/** The server decodes a save again, so this only tells the messages apart. */
function parseCanvasPageMessage(data: string): CanvasPageMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  if (value.type === "ready") return { type: "ready" };
  if (value.type === "image") return { type: "image", image: readImage(value.image) };
  if (value.type !== "save" || typeof value.id !== "number" || !isRecord(value.changes)) {
    return null;
  }
  const { elements, files } = value.changes;
  if (!Array.isArray(elements) || !Array.isArray(files)) return null;
  return { type: "save", id: value.id, changes: { elements, files } };
}

/** The app's end of one canvas page. `configure` it before the page loads. */
export function hostCanvasPage(
  session: Pick<CanvasSession, "outbox" | "connect">,
  options: {
    readonly post: (message: CanvasHostMessage) => void;
    readonly onReady: () => void;
    readonly onImage: (image: CanvasImage | null) => void;
    readonly onDeleted: () => void;
  },
) {
  const { outbox } = session;
  const { post } = options;
  let configuration: CanvasPageConfiguration | null = null;
  let ready = false;
  let disconnect: (() => void) | undefined;

  const start = () => {
    ready = true;
    if (configuration) post({ type: "canvas-configure", ...configuration });
    // A reloaded page starts over, so it needs a snapshot again.
    disconnect?.();
    disconnect = session.connect((event) => {
      outbox.receive(event);
      if (event.state === "deleted") return options.onDeleted();
      const { files, ...change } = event.snapshot ? outbox.withUnsaved(event) : event;
      post({ type: "canvas-event", event: { ...change, files: [] } });
      // Each message is a script the page parses in one go, so images go one at a time.
      for (const file of files) {
        post({
          type: "canvas-event",
          event: { snapshot: false, state: event.state, elements: [], files: [file] },
        });
      }
    });
    options.onReady();
  };

  return {
    configure(next: CanvasPageConfiguration) {
      configuration = next;
      if (ready) post({ type: "canvas-configure", ...next });
    },
    receive(data: string) {
      const message = parseCanvasPageMessage(data);
      switch (message?.type) {
        case "ready":
          return start();
        case "save":
          outbox.add(message.changes);
          return post({ type: "canvas-received", id: message.id });
        case "image":
          return options.onImage(message.image);
      }
    },
    exportImage: () => post({ type: "canvas-export" }),
    dispose() {
      disconnect?.();
      void outbox.flush();
    },
  };
}
export type CanvasPageHost = ReturnType<typeof hostCanvasPage>;
