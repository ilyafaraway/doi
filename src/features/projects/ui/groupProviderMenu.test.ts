// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  explicitGroupProviderAccountId,
  saveProviderAccount,
  selectProviderAccount,
} from "../../providers/model/providerAccounts";
import {
  applyGroupProviderAction,
  groupProviderMenuItems,
} from "./groupProviderMenu";
import { saveProjectGroups, setProjectGroupAssignment } from "../model/projectGroups";
import { effectiveProjectDefaultHarness } from "../../sessions/model/projectProviders";

beforeEach(() => {
  localStorage.clear();
});

describe("group provider menu", () => {
  it("sets the group's agent, which its projects follow", () => {
    saveProjectGroups([{ id: "group-1", name: "Work", collapsed: false }]);
    setProjectGroupAssignment("/repo/a", "group-1");
    expect(effectiveProjectDefaultHarness("/repo/a")).toBeUndefined();
    expect(applyGroupProviderAction("group-1", "group-agent:codex")).toBe(true);
    expect(effectiveProjectDefaultHarness("/repo/a")).toBe("codex");
    expect(effectiveProjectDefaultHarness("/repo/solo")).toBeUndefined();
    const agent = groupProviderMenuItems("group-1")[0];
    expect(agent?.description).toBe("Codex");
  });

  it("binds a group to one account, with no global default", () => {
    saveProviderAccount({ id: "account-work", provider: "claude", label: "Work" });
    saveProviderAccount({
      id: "account-personal",
      provider: "claude",
      label: "Personal",
    });
    selectProviderAccount("claude", "*", "account-personal");

    const items = groupProviderMenuItems("group-1");
    const account = items.find((item) => item.id === "group-account-claude");
    expect(account?.description).toBe("Not chosen");
    expect(
      account?.submenu?.some((entry) => entry.kind === "item" && entry.checked),
    ).toBe(false);

    expect(
      applyGroupProviderAction("group-1", "group-account:claude:account-work"),
    ).toBe(true);
    expect(explicitGroupProviderAccountId("claude", "group-1")).toBe(
      "account-work",
    );
    expect(explicitGroupProviderAccountId("claude", "group-2")).toBeUndefined();

    expect(
      applyGroupProviderAction("group-1", "group-account:claude:inherit"),
    ).toBe(true);
    expect(
      explicitGroupProviderAccountId("claude", "group-1"),
    ).toBeUndefined();
    expect(applyGroupProviderAction("group-1", "delete-project-group")).toBe(
      false,
    );
  });

  it("hides account rows until a provider has a second sign-in", () => {
    expect(groupProviderMenuItems("group-1").map((item) => item.id)).toEqual([
      "group-agent",
    ]);
    expect(
      applyGroupProviderAction("group-1", "group-account:claude:default"),
    ).toBe(true);
    expect(explicitGroupProviderAccountId("claude", "group-1")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });
});
