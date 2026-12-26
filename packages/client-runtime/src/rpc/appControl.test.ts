import { DEFAULT_STORED_SIDEBAR_ROW_LAYOUT } from "@t3tools/shared/sidebarRowLayout";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClientPreferencePatch } from "@t3tools/contracts/appControl";
import { expect, it, vi } from "vite-plus/test";
import {
  applyClientControl,
  manageClientControl,
  mobilePresentation,
  mobilePresentationPatch,
  type ClientControlAdapter,
} from "./appControl.ts";

const id = EnvironmentId.make("work");
function fixture() {
  const state = {
    sidebarRowLayout: {},
    sidebarWorkingShelfEnabled: false,
    boringSidebarEnabled: false,
    wordWrap: true,
    clientControlEnvironments: [id],
  };
  const adapter = {
    allowed: vi.fn(() => true),
    read: () => state,
    save: vi.fn(
      async (
        patch: ClientPreferencePatch,
        current: Parameters<ClientControlAdapter["save"]>[1],
      ) => {
        if (current()) Object.assign(state, patch);
      },
    ),
    changed: vi.fn<ClientControlAdapter["changed"]>(),
  };
  const update = (patch: ClientPreferencePatch) =>
    applyClientControl(adapter, id, { _tag: "preferences.update", patch });
  return { adapter, state, update };
}

it("returns only requested settings and rejects the entire patch if it includes a grant or unknown key", async () => {
  const { adapter, update } = fixture();
  expect(
    await applyClientControl(adapter, id, { _tag: "preferences.read", keys: ["wordWrap"] }),
  ).toEqual({ values: { wordWrap: true } });
  for (const key of ["clientControlEnvironments", "confirmThreadDelete", "futureSetting"]) {
    expect(await update({ wordWrap: false, [key]: true })).toBe("unsupported");
  }
  adapter.allowed.mockReturnValue(false);
  expect(await update({ wordWrap: false })).toBe("disabled");
  expect(adapter.save).not.toHaveBeenCalled();
});

it("reports inactive Working, preserves other changes and undoes unedited keys", async () => {
  const { adapter, state, update } = fixture();
  state.boringSidebarEnabled = true;
  expect(await update({ sidebarWorkingShelfEnabled: true, wordWrap: false })).toMatchObject({
    workingSectionActive: false,
    blockedBy: "boringSidebarEnabled",
  });
  expect(state.wordWrap).toBe(false);
  await adapter.changed.mock.calls[0]?.[0]();
  expect(state.wordWrap).toBe(true);
  expect(
    await update({ sidebarWorkingShelfEnabled: true, boringSidebarEnabled: false }),
  ).toMatchObject({ workingSectionActive: true });
  await adapter.changed.mock.calls[1]?.[0]();
  expect(state.boringSidebarEnabled).toBe(true);
  expect(state.sidebarWorkingShelfEnabled).toBe(false);
  await update({ wordWrap: false, boringSidebarEnabled: false });
  state.wordWrap = true;
  await adapter.changed.mock.calls[2]?.[0]();
  expect(state.boringSidebarEnabled).toBe(true);
  expect(state.wordWrap).toBe(true);
});

it("validates row layouts on the device and compares saved values after serialization", async () => {
  const { adapter, update, state } = fixture();
  expect(await update({ sidebarRowLayout: { middle: ["title"], hidden: ["title"] } })).toBe(
    "unsupported",
  );
  expect(adapter.save).not.toHaveBeenCalled();
  adapter.save.mockImplementation(async (patch) => {
    Object.assign(state, structuredClone(patch));
  });
  const layout = { ...DEFAULT_STORED_SIDEBAR_ROW_LAYOUT, middle: ["title:wrap"] };
  expect(await update({ sidebarRowLayout: layout })).toEqual({
    values: { sidebarRowLayout: layout },
  });
  await adapter.changed.mock.calls[0]?.[0]();
  expect(state.sidebarRowLayout).toEqual({});
});

it("does not acknowledge failed persistence or a revoked grant as a change", async () => {
  const { adapter, update, state } = fixture();
  adapter.save.mockRejectedValueOnce(new Error("offline"));
  expect(await update({ wordWrap: false })).toBe("save-failed");
  adapter.allowed.mockReturnValueOnce(true).mockReturnValue(false);
  expect(await update({ wordWrap: false })).toBe("disabled");
  expect(state.wordWrap).toBe(true);
  expect(adapter.changed).not.toHaveBeenCalled();
});

it("keeps Undo available if access is revoked as the save completes", async () => {
  const { adapter, update, state } = fixture();
  adapter.save.mockImplementationOnce(async (patch) => {
    Object.assign(state, patch);
    adapter.allowed.mockReturnValue(false);
  });
  expect(await update({ wordWrap: false })).toBe("disabled");
  expect(state.wordWrap).toBe(false);
  await adapter.changed.mock.calls[0]?.[0]();
  expect(state.wordWrap).toBe(true);
});

it("rechecks the persisted grant and preference inside a queued mobile write", async () => {
  const { adapter, update, state } = fixture();
  adapter.save.mockImplementation(async (_, current) => {
    expect(current(state, false)).toBe(false);
    expect(current({ ...state, boringSidebarEnabled: true }, true)).toBe(false);
    expect(current(state, true)).toBe(true);
  });
  expect(await update({ sidebarWorkingShelfEnabled: true })).toBe("conflict");
  expect(adapter.changed).not.toHaveBeenCalled();
});

it("mounts once per grant and releases revoked subscriptions", () => {
  let ids: string[] = [];
  let sync = () => {};
  const dispose = vi.fn();
  const mount = vi.fn(() => dispose);
  const stop = manageClientControl(
    () => ids,
    (notify) => {
      sync = notify;
      return () => {};
    },
    mount,
  );
  expect(mount).not.toHaveBeenCalled();
  ids = [id, id];
  sync();
  sync();
  expect(mount).toHaveBeenCalledTimes(1);
  ids = [];
  sync();
  expect(dispose).toHaveBeenCalledTimes(1);
  stop();
  expect(dispose).toHaveBeenCalledTimes(1);
});

it("round-trips mobile shelf preferences without writing web fields", () => {
  const patch = mobilePresentationPatch({ sidebarWorkingShelfEnabled: false, wordWrap: false });
  expect(patch).toEqual({ workingShelfEnabled: false });
  expect(mobilePresentation(patch).sidebarWorkingShelfEnabled).toBe(false);
});
