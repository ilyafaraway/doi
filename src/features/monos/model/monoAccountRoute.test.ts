// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchClaude = vi.fn();
vi.mock("../../providers/model/rateLimitsFetch", () => ({
  fetchClaudeRateLimits: (id: string) => fetchClaude(id),
  fetchCodexRateLimits: vi.fn(),
  fetchDevinRateLimits: vi.fn(),
  fetchOpencodeGoRateLimits: vi.fn(),
}));
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: () => true,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => false) }));

import { clearCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { saveProviderAccount } from "../../providers/model/providerAccounts";
import { idleRateLimits } from "../../providers/model/rateLimits";
import { createMono, updateMono } from "./mono";
import {
  accountPriorityFor,
  clearAccountRefusals,
  noteAccountRefusal,
  pickMonoAccount,
  pooledPriority,
} from "./monoAccountRoute";
import { newSession } from "../../sessions/model/session";

const entry = { provider: "claude" as const, accountId: "account-x" };

beforeEach(() => {
  localStorage.clear();
  clearCachedRateLimits();
  clearAccountRefusals();
  fetchClaude.mockReset();
  saveProviderAccount({ id: "account-x", provider: "claude", label: "work" });
});

describe("Mono account route", () => {
  it("shares one usage read between launches made together and after", async () => {
    fetchClaude.mockImplementation(async () => ({
      ...idleRateLimits("claude"),
      status: "ok",
      updatedAt: Date.now(),
      session: { usedPercent: 1, windowMinutes: 300, resetsAt: null },
    }));
    const picks = await Promise.all([
      pickMonoAccount([entry], "/tmp/project"),
      pickMonoAccount([entry], "/tmp/project"),
    ]);
    picks.push(await pickMonoAccount([entry], "/tmp/project"));
    expect(picks.map((pick) => pick.chosen?.name)).toEqual(
      Array(3).fill("Claude Code · work"),
    );
    expect(fetchClaude).toHaveBeenCalledTimes(1);
  });

  it("applies a Mono's priority to its chat and the threads it started", () => {
    const mono = createMono();
    updateMono(mono.id, (value) => ({
      ...value,
      sessionId: "chat",
      accountPriority: [entry],
    }));
    for (const id of ["chat", "app-chat-r1", "app-app-chat-r1-r2"])
      expect(accountPriorityFor(id)).toEqual([entry]);
    expect(accountPriorityFor("manual")).toBeUndefined();
    expect(accountPriorityFor("app-other-r1")).toBeUndefined();
  });

  it("looks after only the threads it routed, on listed accounts", () => {
    const mono = createMono();
    updateMono(mono.id, (value) => ({
      ...value,
      sessionId: "chat",
      accountPriority: [entry],
    }));
    const routed = {
      ...newSession("claude", "/tmp/project"),
      id: "app-chat-r1",
      providerAccountId: "account-x",
      blocks: [
        {
          id: "n",
          role: "system" as const,
          text: "Account: work.",
          notice: "account" as const,
        },
      ],
    };
    expect(pooledPriority(routed)).toEqual([entry]);
    expect(pooledPriority({ ...routed, blocks: [] })).toBeUndefined();
    expect(pooledPriority({ ...routed, id: "manual" })).toBeUndefined();
    expect(
      pooledPriority({ ...routed, providerAccountId: "picked-by-hand" }),
    ).toBeUndefined();
  });

  it("holds a refusal briefly even without a usable reset time", async () => {
    fetchClaude.mockImplementation(async () => ({
      ...idleRateLimits("claude"),
      status: "ok",
      updatedAt: Date.now(),
      session: { usedPercent: 1, windowMinutes: 300, resetsAt: null },
    }));
    noteAccountRefusal(entry, 1);
    const pick = await pickMonoAccount([entry], "/tmp/project");
    expect(pick.chosen).toBeUndefined();
    expect(pick.skipped[0].reason).toContain("refused");
  });
});
