// @vitest-environment happy-dom
// doi fork: which subscription a thread continues on when one runs out.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveProviderAccount } from "../../providers/model/providerAccounts";
import type { ProviderRateLimits } from "../../providers/model/rateLimits";
import {
  saveProjectGroups,
  setProjectGroupAssignment,
} from "../../projects/model/projectGroups";
import {
  forgetSpent,
  markSpent,
  nextSubscription,
  subscriptionCandidates,
} from "./autoSwitch";
import {
  createSpace,
  setSpaceProvidersAllowed,
  updateSpace,
} from "./spaces";

vi.mock("../../../integrations/harness/core/availability", async (original) => ({
  ...(await original<object>()),
  isHarnessAvailable: () => true,
}));

const REPO = "/r/job";
const thread = {
  id: "t",
  cwd: REPO,
  harness: "claude" as const,
  providerAccountId: "account-a",
};

function limits(
  used: number,
  status: ProviderRateLimits["status"] = "ok",
): ProviderRateLimits {
  return {
    provider: "claude",
    session: { usedPercent: used, windowMinutes: 300, resetsAt: null },
    weekly: null,
    monthly: null,
    resetCredits: null,
    updatedAt: 0,
    error: null,
    status,
  };
}

beforeEach(() => {
  localStorage.clear();
  forgetSpent();
  for (const id of ["account-a", "account-b", "account-other"])
    saveProviderAccount({ id, provider: "claude", label: id });
  saveProjectGroups([{ id: "g", name: "job", collapsed: false }]);
  setProjectGroupAssignment(REPO, "g");
  const space = createSpace("job");
  updateSpace(space.id, (current) => ({ ...current, groupIds: ["g"] }));
  setSpaceProvidersAllowed(
    space.id,
    ["claude:account-a", "claude:account-b", "codex:default"],
    true,
    [],
  );
});

describe("continuing on another subscription", () => {
  it("offers only what the space allows, same agent first", () => {
    expect(subscriptionCandidates(thread)).toEqual([
      { provider: "claude", accountId: "account-b" },
      { provider: "codex", accountId: "default" },
    ]);
  });

  it("does nothing for a thread outside every space", () => {
    expect(subscriptionCandidates({ ...thread, cwd: "/r/loose" })).toEqual([]);
  });

  it("skips empty and signed-out subscriptions", async () => {
    expect(await nextSubscription(thread, async () => limits(40))).toEqual({
      provider: "claude",
      accountId: "account-b",
    });
    expect(
      await nextSubscription(thread, async (next) =>
        next.provider === "claude" ? limits(100) : limits(10),
      ),
    ).toEqual({ provider: "codex", accountId: "default" });
    forgetSpent();
    expect(
      await nextSubscription(thread, async () => limits(0, "unavailable")),
    ).toBeUndefined();
  });

  it("does not bounce back to a subscription that just ran out", async () => {
    markSpent({ provider: "claude", accountId: "account-b" }, undefined);
    markSpent({ provider: "codex", accountId: "default" }, undefined);
    expect(
      await nextSubscription(thread, async () => limits(0)),
    ).toBeUndefined();
  });
});
