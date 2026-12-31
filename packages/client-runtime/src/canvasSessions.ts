import type { CanvasId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { CanvasError, type CanvasEvent } from "@t3tools/contracts/canvas";
import * as Schema from "effect/Schema";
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
}

const isCanvasError = Schema.is(CanvasError);

const saveResult = (result: AtomCommandResult<unknown, unknown>): CanvasSaveResult => {
  if (result._tag === "Success") return "saved";
  const error = squashAtomCommandFailure(result);
  return isCanvasError(error) && (error.reason === "deleted" || error.reason === "not-found")
    ? "gone"
    : "failed";
};

/**
 * One session per canvas for as long as the app runs: a canvas with unsaved strokes goes on
 * saving after its editor closes.
 */
export function createCanvasSessions<R, E>(options: {
  readonly atoms: ReturnType<typeof createCanvasEnvironmentAtoms<R, E>>;
  readonly randomUUID: () => string;
}) {
  const { atoms, randomUUID } = options;
  const sessions = new Map<string, { title: string; readonly session: CanvasSession }>();

  return (registry: AtomRegistry.AtomRegistry, target: CanvasTarget): CanvasSession => {
    const { environmentId, threadId, canvasId, title } = target;
    const key = JSON.stringify([environmentId, canvasId]);
    const existing = sessions.get(key);
    if (existing) {
      existing.title = title;
      return existing.session;
    }
    let writer = randomUUID();
    const session: CanvasSession = {
      outbox: createCanvasOutbox({
        save: async (changes) =>
          saveResult(
            await runAtomCommand(
              registry,
              atoms.save,
              {
                environmentId,
                input: { threadId, canvasId, writer, title: entry.title, ...changes },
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
        return registry.subscribe(
          atoms.events({ environmentId, input: { threadId, canvasId, writer } }),
          (result) => {
            // A reconnect republishes the event it already delivered while it waits for the next.
            if (!AsyncResult.isSuccess(result) || result.value === last) return;
            last = result.value;
            listener(result.value);
          },
          { immediate: true },
        );
      },
    };
    const entry = { title, session };
    sessions.set(key, entry);
    return session;
  };
}
