import type { CanvasSummary } from "@t3tools/contracts/canvas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createCanvasEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  // In order per canvas, so a later save never lands before the one that creates the canvas.
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId, input }: { environmentId: string; input: { canvasId: string } }) =>
      JSON.stringify([environmentId, input.canvasId]),
  };
  return {
    list: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:canvas:list",
      tag: WS_METHODS.canvasesSubscribeList,
    }),
    events: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:canvas:events",
      tag: WS_METHODS.canvasesSubscribe,
      // A reopened canvas needs a new snapshot, not the last change an idle stream held.
      idleTtlMs: 0,
      // Stream atoms publish only the last value per chunk; every change must arrive.
      transform: (stream) => stream.pipe(Stream.rechunk(1)),
    }),
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:canvas:save",
      tag: WS_METHODS.canvasesSave,
      scheduler,
      concurrency,
    }),
    rename: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:canvas:rename",
      tag: WS_METHODS.canvasesRename,
      scheduler,
      concurrency,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:canvas:delete",
      tag: WS_METHODS.canvasesDelete,
      scheduler,
      concurrency,
    }),
  };
}

/** "Canvas", then "Canvas 2": the first name the thread does not use yet. */
export function nextCanvasTitle(
  base: string,
  canvases: ReadonlyArray<Pick<CanvasSummary, "title">>,
): string {
  const taken = new Set(canvases.map(({ title }) => title));
  for (let number = 1; ; number++) {
    const title = number === 1 ? base : `${base} ${number}`;
    if (!taken.has(title)) return title;
  }
}

export type CanvasChoice = Pick<CanvasSummary, "id" | "title">;

/** The canvas a phone shows first, or in place of one that is gone: the newest, or a blank one. */
export function defaultCanvas(
  canvases: ReadonlyArray<CanvasChoice>,
  blank: CanvasChoice,
  gone?: CanvasChoice["id"],
): CanvasChoice {
  return canvases.findLast(({ id }) => id !== gone) ?? blank;
}

export const canvasImageName = (title: string) => `${title.replace(/[/\\:]/g, "-")}.png`;
