// @vitest-environment happy-dom
// doi fork: what a space allows, for MCP, accounts and agents.
import { beforeEach, describe, expect, it } from "vitest";
import {
  inheritedProviderAccountId,
  providerAccountMissing,
  removeProviderAccount,
  saveProviderAccount,
  selectedProviderAccountId,
  selectGroupProviderAccount,
  selectProviderAccount,
} from "../../providers/model/providerAccounts";
import {
  saveProjectGroups,
  setProjectGroupAssignment,
} from "../../projects/model/projectGroups";
import { mcpAccessForCwd } from "../../settings/model/mcpAccess";
import { createMono, updateMono } from "../../monos/model/mono";
import {
  forgetConnection,
  mcpGrantFor,
  saveMcpPolicy,
  setSpaceClaudeAi,
  setSpaceMcpConnection,
  spacesUsingConnection,
} from "./mcpPolicy";
import { migrateProfileAccounts, planMcpPolicy } from "./policyMigration";
import {
  helperAccountId,
  spaceMonoAccountFix,
  spaceProviderBlock,
} from "./spaceProviders";
import {
  createSpace,
  loadSpaces,
  setSpaceAccount,
  setSpaceProvidersAllowed,
  setSpaceYab,
  updateSpace,
} from "./spaces";

const WORK = "account-work";
const SIDE = "account-side";
const REPO = "/Users/probe/pro/repo";
const OTHER = "/Users/probe/pro/other";
const HOME = "/Users/probe";
const ALL = ["claude:default", `claude:${WORK}`, `claude:${SIDE}`, "codex"];

function groups() {
  saveProjectGroups([
    { id: "g1", name: "job", collapsed: false },
    { id: "g2", name: "own", collapsed: false },
  ]);
  setProjectGroupAssignment(REPO, "g1");
  setProjectGroupAssignment(OTHER, "g2");
}

function space(name: string, groupIds: string[]) {
  const created = createSpace(name);
  updateSpace(created.id, (current) => ({ ...current, groupIds }));
  return created.id;
}

beforeEach(() => {
  localStorage.clear();
  saveProviderAccount({ id: WORK, provider: "claude", label: "Work" });
  saveProviderAccount({ id: SIDE, provider: "claude", label: "Side" });
  groups();
});

describe("MCP ticked per space", () => {
  it("gives a repository only what its own space ticks", () => {
    const job = space("job", ["g1"]);
    space("own", ["g2"]);
    expect(mcpAccessForCwd(REPO)).toEqual({
      connectionIds: [],
      claudeAi: false,
    });
    setSpaceMcpConnection(job, "gitlab", true);
    expect(mcpAccessForCwd(REPO)?.connectionIds).toEqual(["gitlab"]);
    expect(mcpAccessForCwd(`${REPO}-worktrees/x`)?.connectionIds).toEqual([
      "gitlab",
    ]);
    expect(mcpAccessForCwd(OTHER)?.connectionIds).toEqual([]);
    expect(mcpAccessForCwd(HOME)?.connectionIds).toEqual([]);
    expect(spacesUsingConnection("gitlab")).toEqual([job]);
  });

  it("revokes from exceptions too, and forgets removed connections", () => {
    const job = space("job", ["g1"]);
    saveMcpPolicy({
      spaces: { [job]: { connections: ["a"] } },
      repos: {
        [REPO]: {
          connections: ["a", "b"],
          claudeAi: true,
          scope: `space:${job}`,
        },
      },
    });
    setSpaceMcpConnection(job, "a", false);
    setSpaceClaudeAi(job, false);
    expect(mcpGrantFor(REPO)).toEqual({ connections: ["b"] });
    forgetConnection("b");
    expect(mcpGrantFor(REPO)).toEqual({ connections: [] });
  });

  it("drops an exception once the repository leaves that space", () => {
    const job = space("job", ["g1"]);
    space("own", ["g2"]);
    saveMcpPolicy({
      repos: { [REPO]: { connections: ["a"], scope: `space:${job}` } },
    });
    expect(mcpGrantFor(REPO).connections).toEqual(["a"]);
    setProjectGroupAssignment(REPO, "g2");
    expect(mcpGrantFor(REPO).connections).toEqual([]);
  });
});

describe("carrying profiles over", () => {
  const vault = [
    { id: "a", profileId: "fanta" },
    { id: "b", profileId: "fanta" },
    { id: "c", profileId: "sk" },
  ];
  const profiles = [{ id: "fanta", claudeAi: true }, { id: "sk" }];

  it("keeps every repository's connections and widens none", () => {
    const policy = planMcpPolicy(
      {
        profiles,
        groups: { g1: "fanta", g2: "sk" },
        excluded: { [REPO]: ["b"] },
      },
      vault,
      { [REPO]: "g1", "/r/two": "g1", [OTHER]: "g2" },
      [{ id: "s1", groupIds: ["g1"] }],
    );
    expect(policy.spaces).toEqual({
      s1: { connections: ["a", "b"], claudeAi: true },
    });
    expect(policy.groups).toEqual({ g2: { connections: ["c"] } });
    expect(policy.repos).toEqual({
      [REPO]: { connections: ["a"], claudeAi: true, scope: "space:s1" },
    });
  });

  it("gives a space only what its groups shared", () => {
    const policy = planMcpPolicy(
      { profiles, groups: { g1: "fanta", g2: "sk" } },
      vault,
      { [REPO]: "g1", [OTHER]: "g2" },
      [{ id: "s1", groupIds: ["g1", "g2"] }],
    );
    expect(policy.spaces?.s1).toEqual({ connections: [] });
    expect(policy.repos?.[REPO]?.connections).toEqual(["a", "b"]);
    expect(policy.repos?.[OTHER]?.connections).toEqual(["c"]);
  });

  it("keeps each folder on the account its profile gave it", () => {
    const job = space("job", ["g1"]);
    selectGroupProviderAccount("claude", "g2", SIDE);
    localStorage.setItem(
      "doi.profiles.v1",
      JSON.stringify({
        profiles: [{ id: "fanta", accounts: { claude: WORK } }],
        groups: { g1: "fanta" },
      }),
    );
    migrateProfileAccounts();
    expect(loadSpaces().find((s) => s.id === job)?.accounts?.claude).toBe(WORK);
    expect(selectedProviderAccountId("claude", REPO)).toBe(WORK);
    expect(selectedProviderAccountId("claude", OTHER)).toBe(SIDE);
    expect(localStorage.getItem("doi.profiles.v1")).not.toBeNull();
    expect(
      localStorage.getItem("doi.preSpacePolicyBackup.v1"),
    ).not.toBeNull();
  });
});

describe("accounts and agents of a space", () => {
  it("saves the Yab space and fields it does not know", () => {
    const job = space("job", ["g1"]);
    setSpaceYab(job, "work-yab");
    expect(loadSpaces()[0].yabSpace).toBe("work-yab");
    expect(mcpAccessForCwd(REPO)?.yabSpace).toBe("work-yab");
    updateSpace(job, (current) => ({ ...current, later: 1 }) as typeof current);
    expect(loadSpaces()[0]).toHaveProperty("later", 1);
  });

  it("never picks an account the space forbids", () => {
    const job = space("job", ["g1"]);
    selectProviderAccount("claude", REPO, "default");
    selectGroupProviderAccount("claude", "g1", "default");
    setSpaceProvidersAllowed(job, ["claude:default", `claude:${SIDE}`], false, ALL);
    expect(selectedProviderAccountId("claude", REPO)).toBe(WORK);
    expect(providerAccountMissing("claude", REPO)).toBe(false);
    expect(helperAccountId("claude", `${REPO}-worktrees/x`)).toBe(WORK);
  });

  it("falls to the only allowed account when the default is removed", () => {
    const job = space("job", ["g1"]);
    setSpaceProvidersAllowed(job, ["claude:default"], false, ALL);
    setSpaceAccount(job, "claude", SIDE);
    removeProviderAccount("claude", SIDE);
    expect(inheritedProviderAccountId("claude", REPO)).toBe(WORK);
  });

  it("treats the expanded home folder as home", () => {
    expect(providerAccountMissing("claude", HOME)).toBe(false);
  });

  it("refuses helper requests with no chosen account", () => {
    expect(() => helperAccountId("claude", REPO)).toThrow(/No Claude Code/);
  });

  it("applies the rules to a space Mono, except its Hermes bot", () => {
    const job = space("job", ["g1"]);
    const mono = createMono([REPO]);
    updateMono(mono.id, (current) => ({ ...current, sessionId: "chat" }));
    updateSpace(job, (current) => ({ ...current, monoId: mono.id }));
    setSpaceProvidersAllowed(
      job,
      ["claude:default", `claude:${SIDE}`, "codex"],
      false,
      ALL,
    );
    expect(spaceProviderBlock(HOME, "hermes", undefined, "chat")).toBeNull();
    expect(spaceProviderBlock(HOME, "codex", undefined, "chat")).toMatch(
      /not allowed/,
    );
    expect(spaceProviderBlock(HOME, "claude", "default", "chat")).toMatch(
      /not allowed/,
    );
    expect(spaceMonoAccountFix("chat", "claude", "default")).toBe(WORK);
    expect(spaceMonoAccountFix("chat", "claude", WORK)).toBeUndefined();
  });
});
