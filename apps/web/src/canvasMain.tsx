import {
  CANVAS_PAGE_ROOT_ID,
  type CanvasHostMessage,
  type CanvasImage,
  type CanvasPageMessage,
} from "@t3tools/client-runtime/canvas-bridge";
import { createCanvasOutbox } from "@t3tools/client-runtime/canvas-outbox";
import type { CanvasEvent } from "@t3tools/contracts/canvas";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { CanvasEditor, type CanvasEditorHandle } from "./components/canvas/CanvasEditor";

// Shown in the mobile apps' WebView, which carries every read and save over its own connection.

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage: (data: string) => void };
  }
}

const post = (message: CanvasPageMessage) =>
  window.ReactNativeWebView?.postMessage(JSON.stringify(message));

const saves = new Map<number, () => void>();
let lastSave = 0;
const outbox = createCanvasOutbox({
  // The app gathers changes itself, and closing it would lose any still held here.
  delay: 0,
  plainElements: true,
  save: (changes) => {
    const id = ++lastSave;
    return new Promise((resolve) => {
      saves.set(id, () => resolve("saved"));
      post({ type: "save", id, changes });
    });
  },
});

const listeners = new Set<(event: CanvasEvent) => void>();
const missed: CanvasEvent[] = [];
const connect = (listener: (event: CanvasEvent) => void) => {
  listeners.add(listener);
  for (const event of missed.splice(0)) listener(event);
  return () => {
    listeners.delete(listener);
  };
};

const readDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)));
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(blob);
  });

const readImage = async (blob: Blob | null): Promise<CanvasImage | null> => {
  if (!blob) return null;
  const [dataUrl, { width, height }] = await Promise.all([
    readDataUrl(blob),
    createImageBitmap(blob),
  ]);
  return { dataUrl, mimeType: "image/png", width, height };
};

function CanvasPage() {
  const editor = useRef<CanvasEditorHandle>(null);
  const [configuration, setConfiguration] = useState<Extract<
    CanvasHostMessage,
    { type: "canvas-configure" }
  > | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the app hosting this page
  useEffect(() => {
    const onMessage = (event: MessageEvent<CanvasHostMessage | null>) => {
      const message = event.data;
      switch (message?.type) {
        case "canvas-configure":
          document.documentElement.style.colorScheme = message.appearance;
          document.body.style.background = message.appearance === "dark" ? "#121212" : "#ffffff";
          setConfiguration(message);
          return;
        case "canvas-event":
          if (listeners.size === 0) missed.push(message.event);
          for (const listener of listeners) listener(message.event);
          return;
        case "canvas-received":
          saves.get(message.id)?.();
          saves.delete(message.id);
          return;
        case "canvas-export":
          void Promise.resolve(editor.current?.exportImage() ?? null)
            .then(readImage)
            .catch(() => null)
            .then((image) => post({ type: "image", image }));
      }
    };
    // Android's WebView delivers a page message to the document.
    window.addEventListener("message", onMessage);
    document.addEventListener("message", onMessage as unknown as EventListener);
    post({ type: "ready" });
    return () => {
      window.removeEventListener("message", onMessage);
      document.removeEventListener("message", onMessage as unknown as EventListener);
    };
  }, []);

  if (configuration === null) return null;
  return (
    <CanvasEditor
      ref={editor}
      canvasKey="page"
      outbox={outbox}
      connect={connect}
      appearance={configuration.appearance}
      locale={configuration.locale}
      readOnly={configuration.readOnly}
      embedded
    />
  );
}

const root = document.getElementById(CANVAS_PAGE_ROOT_ID);
if (root) createRoot(root).render(<CanvasPage />);
