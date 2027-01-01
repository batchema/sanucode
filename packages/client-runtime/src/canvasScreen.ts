import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  type CanvasHostMessage,
  type CanvasImage,
  type CanvasPageConfiguration,
  type CanvasPageHost,
  hostCanvasPage,
} from "./canvasBridge.ts";
import type { CanvasSession, CanvasTarget } from "./canvasSessions.ts";
import type { createCanvasEnvironmentAtoms } from "./state/canvas.ts";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./state/runtime.ts";

export interface CanvasScreenState {
  readonly page: "loading" | "ready" | "failed";
  /** Rises each time the page has to load from scratch. */
  readonly attempt: number;
  /** While a picture of the canvas is on its way into the chat. */
  readonly attaching: boolean;
}

/** What the screen tells the user. */
export type CanvasNotice =
  | { readonly type: "nothing-drawn" }
  | { readonly type: "attach-failed"; readonly message: string }
  | { readonly type: "rename-failed"; readonly error: unknown }
  | { readonly type: "delete-failed"; readonly error: unknown };

export interface CanvasScreenPorts {
  readonly post: (message: CanvasHostMessage) => void;
  /** Adds the picture to the thread's draft, or says why it could not. */
  readonly attach: (
    image: CanvasImage,
    signal: AbortSignal,
  ) => Promise<{ readonly error: string | null }>;
  readonly onAttached: () => void;
  readonly onNotice: (notice: CanvasNotice) => void;
  /** The canvas was deleted, here or elsewhere. */
  readonly onGone: () => void;
}

/** Everything a phone's canvas screen does apart from drawing itself. Both mobile apps share it. */
export function createCanvasScreen<R, E>(options: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly atoms: ReturnType<typeof createCanvasEnvironmentAtoms<R, E>>;
  readonly session: CanvasSession;
  readonly target: Omit<CanvasTarget, "title">;
}) {
  const { registry, atoms, session } = options;
  const { environmentId, threadId, canvasId } = options.target;
  const listeners = new Set<() => void>();
  let state: CanvasScreenState = { page: "loading", attempt: 0, attaching: false };
  let host: CanvasPageHost | undefined;
  let ports: CanvasScreenPorts | undefined;
  let configuration: CanvasPageConfiguration | undefined;

  const update = (next: Partial<CanvasScreenState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Call when the screen appears; the result closes it. */
    open(next: CanvasScreenPorts) {
      ports = next;
      // A picture must not join the draft after the screen closes.
      const closed = new AbortController();
      const attach = async (image: CanvasImage | null) => {
        if (closed.signal.aborted) return;
        if (image === null) {
          update({ attaching: false });
          return next.onNotice({ type: "nothing-drawn" });
        }
        const { error } = await next.attach(image, closed.signal);
        if (closed.signal.aborted) return;
        update({ attaching: false });
        if (error === null) next.onAttached();
        else next.onNotice({ type: "attach-failed", message: error });
      };
      const opened = hostCanvasPage(session, {
        post: next.post,
        onReady: () => update({ page: "ready" }),
        onImage: (image) => void attach(image),
        onDeleted: next.onGone,
      });
      if (configuration) opened.configure(configuration);
      host = opened;
      return () => {
        closed.abort();
        opened.dispose();
        if (host === opened) host = undefined;
      };
    },
    configure(next: CanvasPageConfiguration) {
      configuration = next;
      host?.configure(next);
    },
    receive: (data: string) => host?.receive(data),
    addToChat() {
      if (!host || state.page !== "ready" || state.attaching) return;
      update({ attaching: true });
      host.exportImage();
    },
    /** A page that goes away takes the picture it was making with it. */
    reload: () => update({ page: "loading", attempt: state.attempt + 1, attaching: false }),
    fail: () => update({ page: "failed", attaching: false }),
    async rename(title: string) {
      const result = await runAtomCommand(
        registry,
        atoms.rename,
        { environmentId, input: { threadId, canvasId, title } },
        { reportFailure: false },
      );
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
      ports?.onNotice({ type: "rename-failed", error: squashAtomCommandFailure(result) });
    },
    async remove() {
      const result = await runAtomCommand(
        registry,
        atoms.delete,
        { environmentId, input: { threadId, canvasId } },
        { reportFailure: false },
      );
      if (result._tag === "Success") ports?.onGone();
      else if (!isAtomCommandInterrupted(result)) {
        ports?.onNotice({ type: "delete-failed", error: squashAtomCommandFailure(result) });
      }
    },
  };
}
