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

beforeEach(() => {
  localStorage.clear();
});

describe("group provider menu", () => {
  it("binds a group to one account and falls back to the global default", () => {
    saveProviderAccount({ id: "account-work", provider: "claude", label: "Work" });
    saveProviderAccount({
      id: "account-personal",
      provider: "claude",
      label: "Personal",
    });
    selectProviderAccount("claude", "*", "account-personal");

    const items = groupProviderMenuItems("group-1");
    const account = items.find((item) => item.id === "group-account-claude");
    expect(account?.description).toBe("Global default · Personal");
    expect(
      account?.submenu?.find((entry) => entry.kind === "item" && entry.checked)
        ?.id,
    ).toBe("group-account:claude:inherit");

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
    expect(groupProviderMenuItems("group-1")).toEqual([]);
    expect(
      applyGroupProviderAction("group-1", "group-account:claude:default"),
    ).toBe(true);
    expect(explicitGroupProviderAccountId("claude", "group-1")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });
});
