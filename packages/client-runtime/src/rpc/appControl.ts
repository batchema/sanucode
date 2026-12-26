import {
  AppAction,
  type AppControlResult,
  ClientPreferenceKey,
  type ClientPreferencePatch,
} from "@t3tools/contracts/appControl";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  sidebarRowLayoutProblem,
  type StoredSidebarRowLayout,
} from "@t3tools/shared/sidebarRowLayout";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { request, subscribeDynamic } from "./client.ts";

export interface ClientControlAdapter {
  readonly allowed: (id: EnvironmentId) => boolean;
  readonly read: () => ClientPreferencePatch;
  readonly save: (
    patch: ClientPreferencePatch,
    current: (stored?: ClientPreferencePatch, granted?: boolean) => boolean,
  ) => Promise<void>;
  readonly changed: (undo: () => Promise<void>) => void;
  readonly act?: (
    id: EnvironmentId,
    action: Extract<AppAction, { _tag: "command" | "navigate" }>,
  ) => Promise<AppControlResult>;
}

const isAction = Schema.is(AppAction);
const isEnvironmentId = Schema.is(EnvironmentId);

export async function applyClientControl(
  adapter: ClientControlAdapter,
  id: EnvironmentId,
  action: AppAction,
): Promise<AppControlResult> {
  if (!adapter.allowed(id)) return "disabled";
  if (!isAction(action)) return "unsupported";
  if (action._tag === "command" || action._tag === "navigate")
    return adapter.act?.(id, action) ?? "unsupported";
  const keys =
    action._tag === "preferences.read"
      ? action.keys
      : ClientPreferenceKey.literals.filter((key) => Object.hasOwn(action.patch, key));
  if (action._tag === "preferences.update" && keys.length !== Object.keys(action.patch).length)
    return "unsupported";
  if (
    action._tag === "preferences.update" &&
    action.patch.sidebarRowLayout &&
    sidebarRowLayoutProblem(action.patch.sidebarRowLayout)
  )
    return "unsupported";
  const state = adapter.read();
  if (!keys.length || keys.some((key) => state[key] === undefined)) return "unsupported";
  const pick = (prefs: ClientPreferencePatch): ClientPreferencePatch =>
    Object.fromEntries(keys.map((key) => [key, prefs[key]]));
  const matches = (expected: ClientPreferencePatch, now = adapter.read()) => {
    return keys.every((key) => Equal.equals(now[key], expected[key]));
  };
  const working = keys.includes("sidebarWorkingShelfEnabled");
  const result = () => {
    const now = adapter.read();
    return {
      values: pick(now),
      ...(working
        ? {
            workingSectionActive: !!now.sidebarWorkingShelfEnabled && !now.boringSidebarEnabled,
            ...(now.boringSidebarEnabled ? { blockedBy: "boringSidebarEnabled" as const } : {}),
          }
        : {}),
    };
  };
  if (action._tag === "preferences.read" || matches(action.patch)) return result();
  const patch = pick(action.patch);
  const previous = pick(state);
  try {
    await adapter.save(
      patch,
      (stored = adapter.read(), granted = true) =>
        granted &&
        adapter.allowed(id) &&
        matches(previous, stored) &&
        (!working || stored.boringSidebarEnabled === state.boringSidebarEnabled),
    );
  } catch {
    return "save-failed";
  }
  if (!matches(patch)) return adapter.allowed(id) ? "conflict" : "disabled";
  adapter.changed(async () => {
    const now = adapter.read();
    const unchanged = keys.filter(
      (key) => Equal.equals(now[key], patch[key]) && !Equal.equals(previous[key], patch[key]),
    );
    if (!unchanged.length) return;
    await adapter.save(
      Object.fromEntries(unchanged.map((key) => [key, previous[key]])),
      (current = adapter.read()) => {
        return unchanged.every((key) => Equal.equals(current[key], patch[key]));
      },
    );
  });
  return adapter.allowed(id) ? result() : "disabled";
}

export const listenForClientControl = Effect.fn("AppControl.listen")(function* (
  id: EnvironmentId,
  adapter: ClientControlAdapter,
) {
  const registry = yield* EnvironmentRegistry;
  yield* registry
    .followStream(
      id,
      subscribeDynamic(WS_METHODS.subscribeAppControl, () =>
        Effect.succeed({
          focused: false,
          clientControl: true,
        }),
      ).pipe(
        // Legacy servers route by window focus and cannot prove the origin of a turn.
        Stream.mapEffect(({ requestId, action, originBound }) =>
          Effect.promise(async () =>
            originBound ? applyClientControl(adapter, id, action) : ("not-handled" as const),
          ).pipe(
            Effect.timeout("5 seconds"),
            Effect.flatMap((result) =>
              request(WS_METHODS.appControlRespond, { requestId, result }),
            ),
            Effect.ignoreCause,
          ),
        ),
        Stream.ignoreCause,
      ),
    )
    .pipe(Stream.runDrain);
});

export function manageClientControl(
  read: () => readonly string[],
  subscribe: (sync: () => void) => () => void,
  mount: (id: EnvironmentId) => () => void,
) {
  const active = new Map<string, () => void>();
  const sync = () => {
    const ids = read();
    for (const [id, dispose] of active)
      if (!ids.includes(id)) {
        dispose();
        active.delete(id);
      }
    for (const id of ids) if (!active.has(id) && isEnvironmentId(id)) active.set(id, mount(id));
  };
  const release = subscribe(sync);
  sync();
  return () => {
    release();
    for (const dispose of active.values()) dispose();
  };
}

export function setClientControl(
  ids: readonly string[] | undefined,
  id: EnvironmentId,
  enabled: boolean,
) {
  const others = (ids ?? []).filter((value) => value !== id);
  return enabled ? [...others, id] : others;
}

export function mobilePresentation(prefs: {
  threadRowLayout?: StoredSidebarRowLayout;
  workingShelfEnabled?: boolean;
  boringSidebarEnabled?: boolean;
  sidebarThreadGroupTint?: boolean;
}) {
  return {
    sidebarRowLayout: prefs.threadRowLayout ?? {},
    sidebarWorkingShelfEnabled: prefs.workingShelfEnabled ?? true,
    boringSidebarEnabled: prefs.boringSidebarEnabled ?? false,
    sidebarThreadGroupTint: prefs.sidebarThreadGroupTint ?? false,
  };
}

export function mobilePresentationPatch(patch: ClientPreferencePatch) {
  return {
    ...(patch.sidebarRowLayout ? { threadRowLayout: patch.sidebarRowLayout } : {}),
    ...(patch.sidebarWorkingShelfEnabled !== undefined
      ? { workingShelfEnabled: patch.sidebarWorkingShelfEnabled }
      : {}),
    ...(patch.boringSidebarEnabled !== undefined
      ? { boringSidebarEnabled: patch.boringSidebarEnabled }
      : {}),
    ...(patch.sidebarThreadGroupTint !== undefined
      ? { sidebarThreadGroupTint: patch.sidebarThreadGroupTint }
      : {}),
  };
}
