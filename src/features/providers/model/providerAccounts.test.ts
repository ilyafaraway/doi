// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveProjectGroups, setProjectGroupAssignment } from "../../projects/model/projectGroups";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  GLOBAL_PROVIDER_ACCOUNT_SCOPE,
  clearGroupProviderAccountSelection,
  clearGroupProviderAccountSelections,
  clearProviderAccountSelection,
  clearProviderAccountSelections,
  explicitGroupProviderAccountId,
  explicitProviderAccountId,
  groupIdForProject,
  inheritedProviderAccountId,
  newProviderAccount,
  providerAccountChoiceLabel,
  providerAccountLabel,
  providerAccountExists,
  cleanRouterBaseUrl,
  providerAccounts,
  rebaseProviderAccountSelections,
  removeProviderAccount,
  renameProviderAccount,
  saveProviderAccount,
  selectedProviderAccountId,
  providerAccountMissing,
  selectGroupProviderAccount,
  selectProviderAccount,
  supportsAccountProfiles,
} from "./providerAccounts";
import {
  createSpace,
  loadSpaces,
  setSpaceAccount,
  updateSpace,
} from "../../spaces/model/spaces";
import { saveMonoLayout } from "../../settings/model/monoLayout";

beforeEach(() => {
  localStorage.clear();
});

describe("provider accounts", () => {
  it("always exposes the provider-owned default account", () => {
    expect(providerAccounts("claude")).toEqual([
      {
        id: DEFAULT_PROVIDER_ACCOUNT_ID,
        provider: "claude",
        label: "Default account",
        isDefault: true,
      },
    ]);
  });

  it("lists Devin with only its CLI login and refuses named profiles", () => {
    expect(supportsAccountProfiles("devin")).toBe(false);
    expect(supportsAccountProfiles("codex")).toBe(true);
    saveProviderAccount({ id: "account-work", provider: "devin", label: "Work" });
    // Stale storage from elsewhere is ignored too.
    localStorage.setItem(
      "doi.providerAccounts.v1",
      JSON.stringify({ devin: [{ id: "account-old", provider: "devin", label: "Old" }] }),
    );
    expect(providerAccounts("devin").map((account) => account.id)).toEqual([
      DEFAULT_PROVIDER_ACCOUNT_ID,
    ]);
    expect(renameProviderAccount("devin", "default", "Personal")?.label).toBe("Personal");
    expect(providerAccountLabel("devin", "default")).toBe("Personal");
  });

  it("stores named profiles separately per provider", () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000000001",
    );
    const work = newProviderAccount("claude", "  Work   account  ");
    saveProviderAccount(work);

    expect(providerAccounts("claude").map((account) => account.label)).toEqual([
      "Default account",
      "Work account",
    ]);
    expect(providerAccounts("codex")).toHaveLength(1);
    expect(providerAccountLabel("claude", work.id)).toBe("Work account");
  });

  it("falls back to the default account for malformed stored profiles", () => {
    localStorage.setItem(
      "doi.providerAccounts.v1",
      JSON.stringify({ claude: { id: "not-an-array" } }),
    );

    expect(providerAccounts("claude").map((account) => account.id)).toEqual([
      DEFAULT_PROVIDER_ACCOUNT_ID,
    ]);
  });

  it("falls back when the stored root is not a record", () => {
    for (const malformed of ["null", "[]", "42"]) {
      localStorage.setItem("doi.providerAccounts.v1", malformed);
      expect(providerAccounts("claude").map((account) => account.id)).toEqual([
        DEFAULT_PROVIDER_ACCOUNT_ID,
      ]);
    }

    localStorage.setItem("doi.providerAccountSelections.v1", "null");
    expect(selectedProviderAccountId("claude", "/repo")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });

  it("replaces malformed provider storage when saving an account", () => {
    localStorage.setItem(
      "doi.providerAccounts.v1",
      JSON.stringify({ codex: "not-an-array" }),
    );

    expect(() =>
      saveProviderAccount({
        id: "account-work",
        provider: "codex",
        label: "Work",
      }),
    ).not.toThrow();
    expect(providerAccounts("codex").map((account) => account.label)).toEqual([
      "Default account",
      "Work",
    ]);
  });

  it("discards malformed account entries when saving an account", () => {
    localStorage.setItem(
      "doi.providerAccounts.v1",
      JSON.stringify({
        codex: [
          null,
          42,
          { id: "account-missing-label", provider: "codex" },
          { id: "account-keep", provider: "codex", label: "Keep" },
        ],
      }),
    );

    expect(() =>
      saveProviderAccount({
        id: "account-work",
        provider: "codex",
        label: "Work",
      }),
    ).not.toThrow();
    expect(providerAccounts("codex").map((account) => account.label)).toEqual([
      "Default account",
      "Keep",
      "Work",
    ]);
  });

  it("never falls back to the global account for a project folder", () => {
    const work = {
      id: "account-work",
      provider: "codex" as const,
      label: "Work",
    };
    saveProviderAccount(work);
    selectProviderAccount("codex", GLOBAL_PROVIDER_ACCOUNT_SCOPE, work.id);

    // Projects nobody chose for are "missing", not silently on the global pick.
    expect(selectedProviderAccountId("codex", "/repo/personal")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
    expect(providerAccountMissing("codex", "/repo/personal")).toBe(true);
    // The home folder (monos) still follows the global account.
    expect(selectedProviderAccountId("codex", "~")).toBe(work.id);
    expect(providerAccountMissing("codex", "~")).toBe(false);

    selectProviderAccount("codex", "/repo/work", DEFAULT_PROVIDER_ACCOUNT_ID);
    expect(providerAccountMissing("codex", "/repo/work")).toBe(false);
    clearProviderAccountSelection("codex", "/repo/work");
    expect(providerAccountMissing("codex", "/repo/work")).toBe(true);
  });

  it("moves and drops folder account choices with the project", () => {
    saveProviderAccount({
      id: "account-work",
      provider: "claude",
      label: "Work",
    });
    selectProviderAccount("claude", "/repo/old", "account-work");
    rebaseProviderAccountSelections("/repo/old", "/repo/new");
    expect(selectedProviderAccountId("claude", "/repo/new")).toBe(
      "account-work",
    );
    expect(explicitProviderAccountId("claude", "/repo/old")).toBeUndefined();

    clearProviderAccountSelections("/repo/new");
    expect(selectedProviderAccountId("claude", "/repo/new")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });

  it("falls back to a project's group account before the global default", () => {
    saveProjectGroups([{ id: "group-1", name: "Brawe", collapsed: false }]);
    setProjectGroupAssignment("/repo/brawe-gti", "group-1");
    const work = { id: "account-work", provider: "codex" as const, label: "Work" };
    saveProviderAccount(work);

    expect(groupIdForProject("/repo/brawe-gti")).toBe("group-1");
    selectGroupProviderAccount("codex", "group-1", work.id);
    expect(explicitGroupProviderAccountId("codex", "group-1")).toBe(work.id);
    expect(selectedProviderAccountId("codex", "/repo/brawe-gti")).toBe(work.id);
    // A project outside the group is unaffected.
    expect(selectedProviderAccountId("codex", "/repo/other")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );

    // The project's own pick still wins over its group's.
    selectProviderAccount("codex", "/repo/brawe-gti", DEFAULT_PROVIDER_ACCOUNT_ID);
    expect(selectedProviderAccountId("codex", "/repo/brawe-gti")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
    expect(inheritedProviderAccountId("codex", "/repo/brawe-gti")).toBe(work.id);

    clearProviderAccountSelection("codex", "/repo/brawe-gti");
    expect(selectedProviderAccountId("codex", "/repo/brawe-gti")).toBe(work.id);

    clearGroupProviderAccountSelection("codex", "group-1");
    expect(selectedProviderAccountId("codex", "/repo/brawe-gti")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });

  // doi fork: Mono layout — a space's default account.
  it("falls back to the space's default account in the Mono layout", () => {
    saveProjectGroups([
      { id: "g-job", name: "Job", collapsed: false },
      { id: "g-free", name: "Free", collapsed: false },
    ]);
    setProjectGroupAssignment("/repo/job-a", "g-job");
    setProjectGroupAssignment("/repo/free", "g-free");
    const work = { id: "account-work", provider: "claude" as const, label: "Work" };
    const other = { id: "account-other", provider: "claude" as const, label: "Other" };
    saveProviderAccount(work);
    saveProviderAccount(other);
    const space = createSpace("Job");
    updateSpace(space.id, (current) => ({ ...current, groupIds: ["g-job"] }));
    setSpaceAccount(space.id, "claude", work.id);
    expect(loadSpaces()[0].accounts).toEqual({ claude: work.id });

    // Outside the Mono layout spaces decide nothing.
    expect(inheritedProviderAccountId("claude", "/repo/job-a")).toBeUndefined();
    saveMonoLayout(true);
    expect(inheritedProviderAccountId("claude", "/repo/job-a")).toBe(work.id);
    expect(selectedProviderAccountId("claude", "/repo/job-a")).toBe(work.id);
    expect(providerAccountMissing("claude", "/repo/job-a")).toBe(false);
    expect(inheritedProviderAccountId("codex", "/repo/job-a")).toBeUndefined();
    // A group outside the space is unaffected.
    expect(inheritedProviderAccountId("claude", "/repo/free")).toBeUndefined();

    // The group's own pick and the folder's own pick still win.
    selectGroupProviderAccount("claude", "g-job", other.id);
    expect(selectedProviderAccountId("claude", "/repo/job-a")).toBe(other.id);
    clearGroupProviderAccountSelection("claude", "g-job");
    selectProviderAccount("claude", "/repo/job-a", other.id);
    expect(selectedProviderAccountId("claude", "/repo/job-a")).toBe(other.id);
    clearProviderAccountSelection("claude", "/repo/job-a");
    expect(selectedProviderAccountId("claude", "/repo/job-a")).toBe(work.id);

    // A removed account no longer counts; clearing the default drops it.
    setSpaceAccount(space.id, "claude", "gone");
    expect(inheritedProviderAccountId("claude", "/repo/job-a")).toBeUndefined();
    setSpaceAccount(space.id, "claude", undefined);
    expect(loadSpaces()[0].accounts).toBeUndefined();
  });

  it("treats a grouped project as missing until its group picks an account", () => {
    saveProjectGroups([{ id: "group-2", name: "Sk", collapsed: false }]);
    setProjectGroupAssignment("/repo/layr", "group-2");
    const work = { id: "account-work", provider: "claude" as const, label: "Work" };
    saveProviderAccount(work);
    selectProviderAccount("claude", GLOBAL_PROVIDER_ACCOUNT_SCOPE, work.id);

    expect(providerAccountMissing("claude", "/repo/layr")).toBe(true);
    selectGroupProviderAccount("claude", "group-2", work.id);
    expect(providerAccountMissing("claude", "/repo/layr")).toBe(false);
    expect(selectedProviderAccountId("claude", "/repo/layr")).toBe(work.id);
  });

  it("drops every account choice stored for a deleted group", () => {
    saveProjectGroups([{ id: "group-3", name: "Jobs", collapsed: false }]);
    const work = { id: "account-work", provider: "claude" as const, label: "Work" };
    saveProviderAccount(work);
    selectGroupProviderAccount("claude", "group-3", work.id);
    expect(explicitGroupProviderAccountId("claude", "group-3")).toBe(work.id);

    clearGroupProviderAccountSelections("group-3");
    expect(explicitGroupProviderAccountId("claude", "group-3")).toBeUndefined();
  });

  it("remembers a selection per project and ignores unknown ids", () => {
    const work = {
      id: "account-work",
      provider: "codex" as const,
      label: "Work",
    };
    saveProviderAccount(work);
    selectProviderAccount("codex", "/repo/one", work.id);

    expect(selectedProviderAccountId("codex", "/repo/one")).toBe(work.id);
    expect(selectedProviderAccountId("codex", "/repo/two")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
    selectProviderAccount("codex", "/repo/one", "missing");
    expect(selectedProviderAccountId("codex", "/repo/one")).toBe(work.id);
  });

  it("renames a named account without changing its identity or order", () => {
    saveProviderAccount({
      id: "account-work",
      provider: "codex",
      label: "Wrk",
    });
    saveProviderAccount({
      id: "account-personal",
      provider: "codex",
      label: "Personal",
    });

    expect(
      renameProviderAccount("codex", "account-work", "  Work   account  "),
    ).toEqual({
      id: "account-work",
      provider: "codex",
      label: "Work account",
    });
    expect(providerAccounts("codex").map((account) => account.id)).toEqual([
      DEFAULT_PROVIDER_ACCOUNT_ID,
      "account-work",
      "account-personal",
    ]);
  });

  it("removes named account metadata and every project selection", () => {
    const work = {
      id: "account-work",
      provider: "claude" as const,
      label: "Work",
    };
    saveProviderAccount(work);
    selectProviderAccount("claude", "/repo/one", work.id);
    selectProviderAccount("claude", "/repo/two", work.id);

    expect(removeProviderAccount("claude", work.id)).toBe(true);
    expect(providerAccountExists("claude", work.id)).toBe(false);
    expect(selectedProviderAccountId("claude", "/repo/one")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
    expect(selectedProviderAccountId("claude", "/repo/two")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });

  it("renames the provider-owned default account", () => {
    expect(renameProviderAccount("codex", "default", "  Personal  ")).toEqual({
      id: DEFAULT_PROVIDER_ACCOUNT_ID,
      provider: "codex",
      label: "Personal",
      isDefault: true,
    });
    expect(providerAccounts("codex")[0]?.label).toBe("Personal");
  });

  it("removes the default account from the list and falls back to the next one", () => {
    saveProviderAccount({ id: "account-work", provider: "codex", label: "Work" });
    selectProviderAccount("codex", "/repo", DEFAULT_PROVIDER_ACCOUNT_ID);
    expect(removeProviderAccount("codex", "default")).toBe(true);
    expect(providerAccounts("codex").map((account) => account.id)).toEqual([
      "account-work",
    ]);
    expect(explicitProviderAccountId("codex", "/repo")).toBeUndefined();
    expect(selectedProviderAccountId("codex", GLOBAL_PROVIDER_ACCOUNT_SCOPE)).toBe(
      "account-work",
    );
    expect(providerAccounts("claude")[0]?.id).toBe(DEFAULT_PROVIDER_ACCOUNT_ID);
    expect(removeProviderAccount("codex", "account-work")).toBe(true);
    expect(providerAccounts("codex")).toEqual([]);
  });

  it("preserves a custom default name when named profiles change", () => {
    renameProviderAccount("claude", "default", "Primary");
    saveProviderAccount({
      id: "account-work",
      provider: "claude",
      label: "Work",
    });
    removeProviderAccount("claude", "account-work");

    expect(providerAccounts("claude")[0]?.label).toBe("Primary");
  });

  it("stores a router address and never an API key", () => {
    saveProviderAccount({
      id: "account-router",
      provider: "claude",
      label: "Work router",
      mode: "router",
      baseUrl: "https://router.example/anthropic/",
    });
    const stored = localStorage.getItem("doi.providerAccounts.v1") ?? "";
    expect(stored).not.toContain("sk-live");
    expect(stored).not.toContain("secret");
    const saved = providerAccounts("claude").find(
      (account) => account.id === "account-router",
    );
    expect(saved).toMatchObject({
      mode: "router",
      baseUrl: "https://router.example/anthropic",
    });
    expect(saved && providerAccountChoiceLabel(saved)).toBe(
      "Work router · router.example",
    );
    expect(cleanRouterBaseUrl("https://user:key@router.example")).toBe("");
    expect(cleanRouterBaseUrl("javascript:alert(1)")).toBe("");
  });
});
