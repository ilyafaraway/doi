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
const blocked = new Set<string>();
vi.mock("../../spaces/model/spaceProviders", () => ({
  spaceProviderBlock: (_project: string, provider: string, accountId?: string) =>
    blocked.has(`${provider}:${accountId}`) ? "not allowed" : null,
}));

import { clearCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { saveProviderAccount } from "../../providers/model/providerAccounts";
import { idleRateLimits } from "../../providers/model/rateLimits";
import { createMono, updateMono } from "./mono";
import {
  accountPinned,
  accountPriorityFor,
  clearAccountRefusals,
  defaultAccountPriority,
  namedAccount,
  noteAccountRefusal,
  pickMonoAccount,
  pooledPriority,
  saveMonoAccountPriority,
  savedAccountPriority,
} from "./monoAccountRoute";
import { newSession } from "../../sessions/model/session";

const entry = { provider: "claude" as const, accountId: "account-x" };

beforeEach(() => {
  localStorage.clear();
  clearCachedRateLimits();
  clearAccountRefusals();
  blocked.clear();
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

  it("applies the one shared order to every Mono's chat and threads", () => {
    for (const [index, id] of ["mono-a", "mono-b"].entries()) {
      const mono = createMono();
      updateMono(mono.id, (value) => ({ ...value, sessionId: `chat${index}` }));
      void id;
    }
    saveMonoAccountPriority([entry]);
    for (const id of ["chat0", "chat1", "app-chat0-r1", "app-app-chat1-r1-r2"])
      expect(accountPriorityFor(id)).toEqual([entry]);
    expect(accountPriorityFor("manual")).toBeUndefined();
    expect(accountPriorityFor("app-other-r1")).toBeUndefined();
    // Empty is off: threads use their project's account.
    saveMonoAccountPriority([]);
    expect(accountPriorityFor("chat0")).toBeUndefined();
  });

  it("orders im, eg, then Codex im by default, others after", () => {
    localStorage.clear();
    localStorage.setItem(
      "doi.providerAccounts.v1",
      JSON.stringify({
        claude: [
          { id: "default", provider: "claude", label: "eg" },
          { id: "account-fa", provider: "claude", label: "fa" },
          { id: "account-im", provider: "claude", label: "im" },
          {
            id: "account-api",
            provider: "claude",
            label: "router",
            mode: "router",
          },
        ],
        codex: [{ id: "account-cim", provider: "codex", label: "im" }],
      }),
    );
    expect(defaultAccountPriority()).toEqual([
      { provider: "claude", accountId: "account-im" },
      { provider: "claude", accountId: "default" },
      { provider: "codex", accountId: "account-cim" },
      { provider: "claude", accountId: "account-fa" },
      { provider: "codex", accountId: "default" },
    ]);
    expect(savedAccountPriority()).toBeUndefined();
  });

  it("keeps to what the project's Space allows", () => {
    const mono = createMono();
    updateMono(mono.id, (value) => ({ ...value, sessionId: "chat" }));
    saveMonoAccountPriority([
      entry,
      { provider: "claude", accountId: "default" },
    ]);
    blocked.add("claude:account-x");
    expect(accountPriorityFor("app-chat-r1", undefined, "/tmp/p")).toEqual([
      { provider: "claude", accountId: "default" },
    ]);
    blocked.add("claude:default");
    // Nothing left: the project's own account decides, as before.
    expect(accountPriorityFor("app-chat-r1", undefined, "/tmp/p")).toBeUndefined();
  });

  it("looks after only the threads it routed, on listed accounts", () => {
    const mono = createMono();
    updateMono(mono.id, (value) => ({ ...value, sessionId: "chat" }));
    saveMonoAccountPriority([entry]);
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
          accountRoute: { provider: "claude" as const, accountId: "account-x" },
        },
      ],
    };
    expect(pooledPriority(routed)).toEqual([entry]);
    expect(accountPinned(routed)).toBe(false);
    expect(pooledPriority({ ...routed, blocks: [] })).toBeUndefined();
    expect(pooledPriority({ ...routed, id: "manual" })).toBeUndefined();
    expect(
      pooledPriority({ ...routed, providerAccountId: "picked-by-hand" }),
    ).toBeUndefined();
    // A named account is never pooled.
    const pinned = {
      ...routed,
      blocks: [
        {
          ...routed.blocks[0],
          accountRoute: {
            provider: "claude" as const,
            accountId: "account-x",
            pinned: true as const,
          },
        },
      ],
    };
    expect(accountPinned(pinned)).toBe(true);
    expect(pooledPriority(pinned)).toBeUndefined();
    // Moved by hand afterwards, the pin no longer holds it.
    expect(accountPinned({ ...pinned, providerAccountId: "default" })).toBe(
      false,
    );
  });

  it("finds a named account by ID or label, and refuses guesses", () => {
    saveProviderAccount({ id: "account-cx", provider: "codex", label: "work" });
    expect(namedAccount("account-x")).toMatchObject({
      provider: "claude",
      accountId: "account-x",
    });
    expect(namedAccount("WORK", "claude").accountId).toBe("account-x");
    expect(() => namedAccount("work")).toThrow(/several accounts/);
    expect(() => namedAccount("nobody")).toThrow(/No account “nobody”/);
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
