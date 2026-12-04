import { beforeEach, describe, expect, it, vi } from "vitest";

const check = vi.fn();

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn().mockResolvedValue("0.16.0"),
  getBundleType: vi.fn().mockResolvedValue("app"),
  BundleType: { Deb: "deb", Rpm: "rpm", App: "app" },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: vi.fn(),
  message: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check }));
vi.mock("../../features/settings/model/sounds", () => ({
  announceUpdateAvailable: vi.fn(),
}));
vi.mock("./updateNotice", () => ({ rememberInstalledUpdate: vi.fn() }));

describe("local-only updater", () => {
  beforeEach(() => {
    check.mockReset();
  });

  it("does not contact an update server", async () => {
    const { probeForUpdate, runUpdateFlow } = await import("./updater");
    await expect(probeForUpdate()).resolves.toBeNull();
    await expect(runUpdateFlow(true)).resolves.toEqual({
      phase: "idle",
      currentVersion: "0.16.0",
    });
    expect(check).not.toHaveBeenCalled();
  });
});
