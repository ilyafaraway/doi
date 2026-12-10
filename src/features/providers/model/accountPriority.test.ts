import { describe, expect, it, vi } from "vitest";
import {
  describeAccountPick,
  parseAccountPriority,
  pickAccount,
  usageIsFresh,
  usageVerdict,
  type PriorityDeps,
  type PriorityEntry,
} from "./accountPriority";
import {
  errorRateLimits,
  idleRateLimits,
  unavailableRateLimits,
  type ProviderRateLimits,
} from "./rateLimits";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;

const list: PriorityEntry[] = [
  { provider: "claude", accountId: "a" },
  { provider: "claude", accountId: "b" },
  { provider: "codex", accountId: "c" },
];

function usage(
  used: number,
  {
    age = 0,
    resetsAt = NOW + 2 * HOUR,
    weekly = 10,
    provider = "claude" as const,
  } = {},
): ProviderRateLimits {
  return {
    ...idleRateLimits(provider),
    status: "ok",
    updatedAt: NOW - age,
    session: { usedPercent: used, windowMinutes: 300, resetsAt },
    weekly: {
      usedPercent: weekly,
      windowMinutes: 10080,
      resetsAt: NOW + 48 * HOUR,
    },
  };
}

function fixture(
  cache: Record<string, ProviderRateLimits>,
  fresh: Record<string, ProviderRateLimits> = {},
  overrides: Partial<PriorityDeps> = {},
) {
  const refresh = vi.fn(async (entry: PriorityEntry) => {
    const next = fresh[entry.accountId];
    if (!next) throw new Error(`unexpected refresh of ${entry.accountId}`);
    return next;
  });
  const signedIn = vi.fn(async () => true);
  const deps: PriorityDeps = {
    account: (entry) => ({ label: entry.accountId, router: false }),
    providerName: (provider) => (provider === "claude" ? "Claude Code" : "Codex"),
    providerAvailable: () => true,
    spaceForbids: () => false,
    cached: (entry) => cache[entry.accountId] ?? idleRateLimits(entry.provider),
    refresh,
    apiKeyOverride: async () => false,
    signedIn,
    refusedUntil: () => undefined,
    now: () => NOW,
    ...overrides,
  };
  return { deps, refresh, signedIn };
}

describe("pickAccount", () => {
  it("takes the first account from a fresh reading without any request", async () => {
    const { deps, refresh, signedIn } = fixture({ a: usage(80) });
    const pick = await pickAccount(list, deps);
    expect(pick.chosen?.entry).toEqual(list[0]);
    expect(refresh).not.toHaveBeenCalled();
    expect(signedIn).not.toHaveBeenCalled();
  });

  it("moves down the list past used-up 5h windows and says why", async () => {
    const { deps, refresh } = fixture({
      a: usage(100),
      b: usage(100),
      c: usage(5, { provider: "claude" }),
    });
    const pick = await pickAccount(list, deps);
    expect(pick.chosen?.entry).toEqual(list[2]);
    expect(refresh).not.toHaveBeenCalled();
    expect(describeAccountPick(pick)).toBe(
      "Account: Codex · c. Skipped: Claude Code · a (5h limit used up, resets in 2h); Claude Code · b (5h limit used up, resets in 2h).",
    );
  });

  it("re-reads only the stale accounts it reaches", async () => {
    const { deps, refresh } = fixture(
      { a: usage(10, { age: 6 * MIN }), b: usage(0, { age: HOUR }) },
      { a: usage(100) , b: usage(20) },
    );
    const pick = await pickAccount(list, deps);
    expect(pick.chosen?.entry).toEqual(list[1]);
    expect(refresh.mock.calls.map(([entry]) => entry.accountId)).toEqual([
      "a",
      "b",
    ]);
  });

  it("re-reads a window whose reset has passed", async () => {
    const { deps, refresh } = fixture(
      { a: usage(100, { age: 2 * MIN, resetsAt: NOW - MIN }) },
      { a: usage(0) },
    );
    expect((await pickAccount(list, deps)).chosen?.entry).toEqual(list[0]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("skips a weekly limit too", async () => {
    const { deps } = fixture({ a: usage(10, { weekly: 100 }), b: usage(1) });
    const pick = await pickAccount(list, deps);
    expect(pick.chosen?.entry).toEqual(list[1]);
    expect(pick.skipped[0].reason).toContain("weekly limit used up");
  });

  it("keeps an account whose usage is unknown, and says so", async () => {
    const { deps } = fixture({
      a: { ...errorRateLimits("claude", "request failed (500)"), updatedAt: NOW },
    });
    const pick = await pickAccount(list, deps);
    expect(pick.chosen?.entry).toEqual(list[0]);
    expect(pick.chosen?.usageKnown).toBe(false);
    expect(describeAccountPick(pick)).toContain("usage unknown");
  });

  it("stays on the priority account through network errors", async () => {
    for (const error of [
      "Claude usage request failed: certificate has expired",
      "Claude usage request failed: timed out",
      "Claude usage updates after your next Claude message",
    ]) {
      const { deps, signedIn } = fixture(
        {},
        { a: { ...errorRateLimits("claude", error), updatedAt: NOW } },
      );
      const pick = await pickAccount(list, deps);
      expect(pick.chosen?.entry).toEqual(list[0]);
      expect(signedIn).not.toHaveBeenCalled();
    }
  });

  it("treats a missing usage answer as unknown, not signed out", () => {
    expect(
      usageVerdict(unavailableRateLimits("codex", "No Codex usage data"), NOW)
        .kind,
    ).toBe("unknown");
  });

  it("stops at a signed-out account instead of moving past it", async () => {
    const { deps, refresh } = fixture({
      a: {
        ...unavailableRateLimits("claude", "Claude not signed in"),
        updatedAt: NOW,
      },
      b: usage(0),
    });
    const pick = await pickAccount(list, deps);
    expect(pick.chosen).toBeUndefined();
    expect(pick.stoppedAt).toBe("Claude Code · a");
    expect(describeAccountPick(pick)).toContain("not signed in");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("does not start Codex on unknown usage without a ChatGPT login", async () => {
    const { deps } = fixture(
      { c: { ...errorRateLimits("codex", "timeout"), updatedAt: NOW } },
      {},
      { signedIn: async () => false },
    );
    expect((await pickAccount([list[2]], deps)).stoppedAt).toBe("Codex · c");
  });

  it("never uses API billing or removed accounts, and reads no usage for them", async () => {
    const { deps, refresh } = fixture({}, {}, {
      account: (entry) =>
        entry.accountId === "a"
          ? { label: "a", router: true }
          : entry.accountId === "b"
            ? undefined
            : { label: "c", router: false },
      apiKeyOverride: async (entry) => entry.accountId === "c",
    });
    const pick = await pickAccount(list, deps);
    expect(pick.chosen).toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
    expect(describeAccountPick(pick)).toMatch(/^No subscription is available/);
  });

  it("never uses an account the project's Space does not allow", async () => {
    const { deps, refresh } = fixture({ b: usage(0) }, {}, {
      spaceForbids: (entry) => entry.accountId === "a",
    });
    const pick = await pickAccount(list, deps);
    expect(pick.chosen?.entry).toEqual(list[1]);
    expect(pick.skipped[0].reason).toContain("Space");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("skips an account that just refused without asking again", async () => {
    const { deps, refresh } = fixture({ b: usage(0) }, {}, {
      refusedUntil: (entry) =>
        entry.accountId === "a" ? NOW + HOUR : undefined,
    });
    expect((await pickAccount(list, deps)).chosen?.entry).toEqual(list[1]);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("usage readings", () => {
  it("trusts a spent window longer than a free one", () => {
    expect(usageIsFresh(usage(10, { age: 6 * MIN }), NOW)).toBe(false);
    expect(usageIsFresh(usage(100, { age: 6 * MIN }), NOW)).toBe(true);
    expect(usageIsFresh(usage(100, { age: 16 * MIN }), NOW)).toBe(false);
  });

  it("separates used up from unknown after a failed refresh", () => {
    const failed = errorRateLimits("claude", "offline", usage(100));
    expect(usageVerdict(failed, NOW).kind).toBe("exhausted");
    expect(
      usageVerdict(failed, NOW + 3 * HOUR).kind,
    ).toBe("unknown");
    expect(
      usageVerdict(errorRateLimits("claude", "Claude sign-in expired"), NOW).kind,
    ).toBe("signed-out");
    expect(
      usageVerdict(
        errorRateLimits("claude", "Claude usage updates after your next Claude message"),
        NOW,
      ).kind,
    ).toBe("unknown");
  });

  it("parses a stored list defensively", () => {
    expect(
      parseAccountPriority([
        list[0],
        list[0],
        { provider: "devin", accountId: "x" },
        { provider: "codex", accountId: "../x" },
        null,
      ]),
    ).toEqual([list[0]]);
  });
});
