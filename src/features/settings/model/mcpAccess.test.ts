// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  CLAUDE_AI_CONNECTORS,
  forgetGrantedId,
  groupGrantKey,
  mcpAccessForCwd,
  mcpProjectForCwd,
  projectGrantKey,
  rebaseMcpGrants,
  setGrant,
  setMcpAccessEnabled,
} from "./mcpAccess";

const ASSIGNMENTS_KEY = "doi.projectGroupAssignments";

describe("mcpAccess", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(
      "doi.projectGroups",
      JSON.stringify([
        { id: "work1", name: "Work 1", collapsed: false },
        { id: "work2", name: "Work 2", collapsed: false },
      ]),
    );
    localStorage.setItem(
      ASSIGNMENTS_KEY,
      JSON.stringify({ "/p/fanta": "work1", "/p/revio": "work2" }),
    );
  });

  it("gives a new project nothing", () => {
    expect(mcpAccessForCwd("/p/fanta")).toEqual({
      serverIds: [],
      claudeAi: false,
      groupId: "work1",
    });
    expect(mcpAccessForCwd("/p/loose")).toEqual({
      serverIds: [],
      claudeAi: false,
    });
  });

  it("combines project and group grants and splits out claude.ai", () => {
    setGrant(groupGrantKey("work1"), "gitlab", true);
    setGrant(projectGrantKey("/p/fanta"), "trello", true);
    setGrant(projectGrantKey("/p/fanta"), CLAUDE_AI_CONNECTORS, true);
    expect(mcpAccessForCwd("/p/fanta")).toEqual({
      serverIds: ["trello", "gitlab"],
      claudeAi: true,
      groupId: "work1",
    });
    expect(mcpAccessForCwd("/p/revio")?.serverIds).toEqual([]);
  });

  it("treats worktrees as their repository", () => {
    expect(mcpProjectForCwd("/p/fanta-worktrees/feature-x")).toBe("/p/fanta");
    expect(mcpProjectForCwd("/p/fanta/.claude/worktrees/a")).toBe("/p/fanta");
    setGrant(groupGrantKey("work1"), "gitlab", true);
    expect(mcpAccessForCwd("/p/fanta-worktrees/x")?.serverIds).toEqual([
      "gitlab",
    ]);
  });

  it("is off when the switch is off", () => {
    setMcpAccessEnabled(false);
    expect(mcpAccessForCwd("/p/fanta")).toBeUndefined();
  });

  it("forgets removed connections and follows renames", () => {
    setGrant(projectGrantKey("/p/old"), "a", true);
    setGrant(groupGrantKey("work1"), "a", true);
    rebaseMcpGrants("/p/old", "/p/new");
    expect(mcpAccessForCwd("/p/new")?.serverIds).toEqual(["a"]);
    forgetGrantedId("a");
    expect(mcpAccessForCwd("/p/new")?.serverIds).toEqual([]);
    expect(mcpAccessForCwd("/p/fanta")?.serverIds).toEqual([]);
  });
});
