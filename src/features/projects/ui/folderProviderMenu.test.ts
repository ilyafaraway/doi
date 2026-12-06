// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  explicitProviderAccountId,
  saveProviderAccount,
  selectGroupProviderAccount,
  selectProviderAccount,
} from "../../providers/model/providerAccounts";
import { saveProjectGroups, setProjectGroupAssignment } from "../model/projectGroups";
import { loadProjectProviderSettings } from "../../sessions/model/projectProviders";
import { HARNESSES } from "../../sessions/model/session";
import {
  applyFolderProviderAction,
  folderProviderMenuItems,
} from "./folderProviderMenu";

beforeEach(() => {
  localStorage.clear();
});

describe("folder provider menu", () => {
  it("offers the global agent and binds a folder to one account", () => {
    saveProviderAccount({
      id: "account-work",
      provider: "claude",
      label: "Work",
    });
    saveProviderAccount({
      id: "account-personal",
      provider: "claude",
      label: "Personal",
    });
    selectProviderAccount("claude", "*", "account-personal");

    const items = folderProviderMenuItems("/repo/work");
    const agent = items.find((item) => item.id === "folder-agent");
    const account = items.find((item) => item.id === "folder-account-claude");
    expect(agent?.submenu).toHaveLength(HARNESSES.length + 1);
    expect(agent?.description).toBe("Global default");
    expect(account?.description).toBe("Global default · Personal");
    expect(
      account?.submenu?.find((entry) => entry.kind === "item" && entry.checked)
        ?.id,
    ).toBe("folder-account:claude:inherit");

    expect(applyFolderProviderAction("/repo/work", "folder-agent:codex")).toBe(
      true,
    );
    expect(loadProjectProviderSettings("/repo/work").defaultHarness).toBe(
      "codex",
    );
    expect(
      applyFolderProviderAction(
        "/repo/work",
        "folder-account:claude:account-work",
      ),
    ).toBe(true);
    expect(explicitProviderAccountId("claude", "/repo/work")).toBe(
      "account-work",
    );
    expect(
      explicitProviderAccountId("claude", "/repo/personal"),
    ).toBeUndefined();

    expect(
      applyFolderProviderAction("/repo/work", "folder-account:claude:inherit"),
    ).toBe(true);
    expect(explicitProviderAccountId("claude", "/repo/work")).toBeUndefined();
    expect(
      applyFolderProviderAction("/repo/work", "folder-agent:inherit"),
    ).toBe(true);
    expect(
      loadProjectProviderSettings("/repo/work").defaultHarness,
    ).toBeUndefined();
    expect(applyFolderProviderAction("/repo/work", "background")).toBe(false);
  });

  it("shows a router host on the folder account row", () => {
    saveProviderAccount({
      id: "account-router",
      provider: "claude",
      label: "Work router",
      mode: "router",
      baseUrl: "https://router.example/anthropic",
    });
    const account = folderProviderMenuItems("/repo/work").find(
      (item) => item.id === "folder-account-claude",
    );
    const row = account?.submenu?.find(
      (entry) => entry.kind === "item" && entry.id.endsWith("account-router"),
    );
    expect(row && "label" in row ? row.label : "").toBe(
      "Work router · router.example",
    );
  });

  it("names a grouped project's inherit row after its group", () => {
    saveProjectGroups([{ id: "group-1", name: "Brawe", collapsed: false }]);
    setProjectGroupAssignment("/repo/brawe-gti", "group-1");
    saveProviderAccount({ id: "account-work", provider: "claude", label: "Work" });
    selectGroupProviderAccount("claude", "group-1", "account-work");

    const account = folderProviderMenuItems("/repo/brawe-gti").find(
      (item) => item.id === "folder-account-claude",
    );
    expect(account?.description).toBe("From group · Work");
    const inherit = account?.submenu?.find(
      (entry) => entry.kind === "item" && entry.id.endsWith(":inherit"),
    );
    expect(inherit && "label" in inherit ? inherit.label : "").toBe(
      "Inherit from group (Work)",
    );
  });

  it("hides account rows until a provider has a second sign-in", () => {
    const items = folderProviderMenuItems("/repo/a");
    expect(items.map((item) => item.id)).toEqual(["folder-agent"]);
    expect(
      applyFolderProviderAction("/repo/a", "folder-account:claude:default"),
    ).toBe(true);
    expect(explicitProviderAccountId("claude", "/repo/a")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });
});
