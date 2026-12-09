// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  saveProjectGroups,
  setProjectGroupAssignment,
} from "../../projects/model/projectGroups";
import {
  excludedConnections,
  groupProfileId,
  setGroupProfile,
  setProjectProfile,
} from "../../profiles/model/profiles";
import {
  setSpaceConnection,
  setSpaceProfile,
  spaceConnectionState,
  spaceProfile,
  spaceProfileIds,
  spaceProjectKeys,
} from "./spaceMcp";

const space = { groupIds: ["g-a", "g-b"] };
const github = { id: "c-github", profileId: "fanta" };

beforeEach(() => {
  localStorage.clear();
  saveProjectGroups([
    { id: "g-a", name: "A", collapsed: false },
    { id: "g-b", name: "B", collapsed: false },
    { id: "g-out", name: "Out", collapsed: false },
  ]);
  setProjectGroupAssignment("/repo/a1", "g-a");
  setProjectGroupAssignment("/repo/b1", "g-b");
  setProjectGroupAssignment("/repo/out", "g-out");
});

describe("space MCP", () => {
  it("lists the space's projects only", () => {
    expect(spaceProjectKeys(space).sort()).toEqual(["/repo/a1", "/repo/b1"]);
  });

  it("sets one profile for all groups and reports a mix", () => {
    expect(spaceProfile(space)).toBe("");
    setSpaceProfile(space, "fanta");
    expect(spaceProfile(space)).toBe("fanta");
    expect(groupProfileId("g-out")).toBeUndefined();
    setGroupProfile("g-b", "sk");
    expect(spaceProfile(space)).toBe("mixed");
    expect(spaceProfileIds(space).sort()).toEqual(["fanta", "sk"]);
  });

  it("switches a connection in every project of the space", () => {
    expect(spaceConnectionState(space, github)).toBe("off");
    setSpaceProfile(space, "fanta");
    setGroupProfile("g-out", "fanta");
    expect(spaceConnectionState(space, github)).toBe("on");

    setSpaceConnection(space, github, false);
    expect(spaceConnectionState(space, github)).toBe("off");
    expect(excludedConnections("/repo/a1")).toEqual(["c-github"]);
    // Projects outside the space keep it.
    expect(excludedConnections("/repo/out")).toEqual([]);

    setSpaceConnection(space, github, true);
    expect(spaceConnectionState(space, github)).toBe("on");
    expect(excludedConnections("/repo/b1")).toEqual([]);
  });

  it("is partial when only some projects run on the connection's profile", () => {
    setSpaceProfile(space, "fanta");
    setProjectProfile("/repo/b1", "sk");
    expect(spaceConnectionState(space, github)).toBe("partial");
    // Turning it on cannot reach a project on another profile.
    setSpaceConnection(space, github, true);
    expect(spaceConnectionState(space, github)).toBe("partial");
  });

  it("never counts a connection without a profile", () => {
    expect(spaceConnectionState(space, { id: "loose" })).toBe("off");
  });
});
