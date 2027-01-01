import type { CanvasId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type CanvasEvent, isCanvasError } from "@t3tools/contracts/canvas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { type CanvasOutbox, type CanvasSaveResult, createCanvasOutbox } from "./canvasOutbox.ts";
import type { createCanvasEnvironmentAtoms } from "./state/canvas.ts";
import {
  type AtomCommandResult,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./state/runtime.ts";

export interface CanvasTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly canvasId: CanvasId;
  /** Names the canvas if its first save creates it. */
  readonly title: string;
}

export interface CanvasSession {
  readonly outbox: CanvasOutbox;
  /** Delivers the canvas's events, starting with a snapshot. */
  readonly connect: (listener: (event: CanvasEvent) => void) => () => void;
  /** Names the canvas if its first save creates it. */
  readonly setTitle: (title: string) => void;
}

const saveResult = (result: AtomCommandResult<unknown, unknown>): CanvasSaveResult => {
  if (result._tag === "Success") return "saved";
  const error = squashAtomCommandFailure(result);
  return isCanvasError(error) && (error.reason === "deleted" || error.reason === "not-found")
    ? "gone"
    : "failed";
};

/**
 * One session per canvas while an editor shows it or it has unsaved strokes, so it goes on saving
 * after its editor closes. Keep the result for as long as the editor: before it connects, each
 * call makes a new session.
 */
export function createCanvasSessions<R, E>(options: {
  readonly atoms: ReturnType<typeof createCanvasEnvironmentAtoms<R, E>>;
  readonly randomUUID: () => string;
  /** See `createCanvasOutbox`. */
  readonly plainElements?: boolean;
}) {
  const { atoms, randomUUID, plainElements = false } = options;
  const sessions = new Map<string, CanvasSession>();

  return (registry: AtomRegistry.AtomRegistry, target: CanvasTarget): CanvasSession => {
    const { environmentId, threadId, canvasId } = target;
    const key = JSON.stringify([environmentId, canvasId]);
    const existing = sessions.get(key);
    if (existing) return existing;
    let { title } = target;
    let writer = randomUUID();
    let editors = 0;
    const release = () => {
      if (editors === 0 && session.outbox.isEmpty() && sessions.get(key) === session) {
        sessions.delete(key);
      }
    };
    const session: CanvasSession = {
      outbox: createCanvasOutbox({
        plainElements,
        save: async (changes) =>
          saveResult(
            await runAtomCommand(
              registry,
              atoms.save,
              {
                environmentId,
                input: { threadId, canvasId, writer, title, ...changes },
              },
              { reportFailure: false },
            ),
          ),
      }),
      connect: (listener) => {
        // A new name is a new subscription, which starts with a snapshot. An editor that remounts
        // at once would otherwise join the old one and get only its last event.
        writer = randomUUID();
        let last: CanvasEvent | undefined;
        editors += 1;
        if (!sessions.has(key)) sessions.set(key, session);
        const disconnect = registry.subscribe(
          atoms.events({ environmentId, input: { threadId, canvasId, writer } }),
          (result) => {
            // A reconnect republishes the event it already delivered while it waits for the next.
            if (!AsyncResult.isSuccess(result) || result.value === last) return;
            last = result.value;
            listener(result.value);
          },
          { immediate: true },
        );
        return () => {
          disconnect();
          editors -= 1;
          release();
        };
      },
      setTitle: (next) => {
        title = next;
      },
    };
    session.outbox.subscribe(release);
    return session;
  };
}
