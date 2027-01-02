import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { confirmMock, settingsMock, hydrateMock, check } = vi.hoisted(() => {
  const confirmMock = vi.fn<(message: string, options?: unknown) => Promise<boolean>>();
  return {
    confirmMock,
    check: vi.fn<() => Promise<boolean>>(),
    settingsMock: { confirmTerminalClose: true },
    hydrateMock: vi.fn<() => Promise<void>>(),
  };
});

vi.mock("~/hooks/useSettings", () => ({
  getClientSettings: () => settingsMock,
  ensureClientSettingsHydrated: () => hydrateMock(),
}));

vi.mock("~/state/terminal", () => ({
  terminalEnvironment: { shouldConfirmClose: check },
}));

vi.mock("~/confirmDialog", () => ({
  requestConfirmDialog: confirmMock,
}));

import { confirmTerminalClose, isTerminalCloseConfirmPending } from "./terminalCloseConfirm";

describe("terminal close confirmation", () => {
  beforeEach(() => {
    settingsMock.confirmTerminalClose = true;
    hydrateMock.mockReset();
    hydrateMock.mockResolvedValue(undefined);
    confirmMock.mockReset();
    check.mockReset().mockResolvedValue(true);
  });

  it("only asks when enabled and the selection includes an active job", async () => {
    const view = {} as Window;
    const ref = scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("thread"));
    const close = (...ids: [string, ...string[]]) => confirmTerminalClose(ref, ids, view);
    settingsMock.confirmTerminalClose = false;
    await expect(close("term-1")).resolves.toBe(true);
    await expect(close("term-1", "term-2")).resolves.toBe(true);
    expect(check).not.toHaveBeenCalled();

    settingsMock.confirmTerminalClose = true;
    check.mockResolvedValueOnce(false);
    await expect(close("term-1")).resolves.toBe(true);
    expect(confirmMock).not.toHaveBeenCalled();
    expect(isTerminalCloseConfirmPending(view)).toBe(false);

    confirmMock.mockResolvedValue(false);
    await expect(close("term-1", "term-2")).resolves.toBe(false);
    expect(confirmMock).toHaveBeenCalledOnce();
  });
});
