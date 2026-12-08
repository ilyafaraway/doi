// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  addProfile,
  loadProfiles,
  profileIdForProject,
  projectForCwd,
  rebaseProjectProfile,
  removeProfile,
  setConnectionExcluded,
  setGroupProfile,
  setProfileAccount,
  setProfileClaudeAi,
  setProfilesIsolate,
  setProjectProfile,
} from "./profiles";
import { mcpAccessForCwd } from "../../settings/model/mcpAccess";
import {
  saveProviderAccount,
  selectedProviderAccountId,
} from "../../providers/model/providerAccounts";

describe("profiles", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(
      "doi.projectGroups",
      JSON.stringify([
        { id: "g-fanta", name: "Fanta", collapsed: false },
        { id: "g-sk", name: "SK", collapsed: false },
      ]),
    );
    localStorage.setItem(
      "doi.projectGroupAssignments",
      JSON.stringify({ "/p/app": "g-fanta", "/p/site": "g-fanta", "/p/bot": "g-sk" }),
    );
  });

  it("starts with fanta, sk and im", () => {
    expect(loadProfiles().map((p) => p.id)).toEqual(["fanta", "sk", "im"]);
    expect(addProfile("Side Job").id).toBe("side-job");
  });

  it("gives projects their group's profile unless they pick another", () => {
    expect(profileIdForProject("/p/app")).toBeUndefined();
    setGroupProfile("g-fanta", "fanta");
    expect(profileIdForProject("/p/app")).toBe("fanta");
    expect(profileIdForProject("/p/site")).toBe("fanta");
    setProjectProfile("/p/site", "im");
    expect(profileIdForProject("/p/site")).toBe("im");
    expect(profileIdForProject("/p/bot")).toBeUndefined();
  });

  it("builds the spawn access from the profile and project opt-outs", () => {
    expect(mcpAccessForCwd("/p/app")).toEqual({ excludedIds: [], claudeAi: false });
    setGroupProfile("g-fanta", "fanta");
    setProfileClaudeAi("fanta", true);
    setConnectionExcluded("/p/app", "slack-id", true);
    expect(mcpAccessForCwd("/p/app")).toEqual({
      profileId: "fanta",
      excludedIds: ["slack-id"],
      claudeAi: true,
    });
    expect(mcpAccessForCwd("/p/app-worktrees/feature")?.profileId).toBe("fanta");
    setProfilesIsolate(false);
    expect(mcpAccessForCwd("/p/app")).toBeUndefined();
  });

  it("maps worktrees to their repository", () => {
    expect(projectForCwd("/p/app-worktrees/x/src")).toBe("/p/app");
    expect(projectForCwd("/p/app/.claude/worktrees/y")).toBe("/p/app");
  });

  it("follows renames and forgets removed profiles", () => {
    setProjectProfile("/p/old", "sk");
    rebaseProjectProfile("/p/old", "/p/new");
    expect(profileIdForProject("/p/new")).toBe("sk");
    setGroupProfile("g-sk", "sk");
    removeProfile("sk");
    expect(profileIdForProject("/p/new")).toBeUndefined();
    expect(profileIdForProject("/p/bot")).toBeUndefined();
  });

  it("chooses the Claude account from the profile", () => {
    const work = { id: "work", provider: "claude" as const, label: "Work" };
    saveProviderAccount(work);
    setGroupProfile("g-fanta", "fanta");
    setProfileAccount("fanta", "claude", work.id);
    expect(selectedProviderAccountId("claude", "/p/app")).toBe(work.id);
  });
});
