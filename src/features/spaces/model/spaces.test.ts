// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { findMono, saveMonoSessionId } from "../../monos/model/mono";
import { pathKey } from "../../../shared/lib/paths";
import {
  saveProjectGroupAssignments,
  saveProjectGroups,
} from "../../projects/model/projectGroups";
import {
  createSpace,
  deleteSpace,
  ensureSpaceMono,
  hermesProfileForSession,
  loadActiveSpaceId,
  loadSpaces,
  newThreadCwd,
  resolveActiveSpaceId,
  saveActiveSpaceId,
  setSpaceAccount,
  setSpaceHermesBot,
  setSpaceProvidersAllowed,
  setSpaceYab,
  syncSpaceMonoProjects,
  spaceAccountForGroup,
  spaceAllowsAccount,
  spaceAllowsProvider,
  stepActiveSpace,
  spaceBotName,
  spaceForGroup,
  spaceProjects,
  updateSpace,
} from "./spaces";

beforeEach(() => localStorage.clear());

describe("spaces", () => {
  it("keeps a group only in the first space that lists it on load", () => {
    localStorage.setItem(
      "doi.spaces",
      JSON.stringify([
        { id: "work", name: "Work", colorIndex: 0, groupIds: ["a", "b"] },
        { id: "home", name: "Home", colorIndex: 1, groupIds: ["b", "c", "c"] },
        { id: "", name: "Broken", groupIds: [] },
        { id: "work", name: "Duplicate", groupIds: ["d"] },
      ]),
    );
    const spaces = loadSpaces();
    expect(spaces.map((space) => space.id)).toEqual(["work", "home"]);
    expect(spaces[0].groupIds).toEqual(["a", "b"]);
    expect(spaces[1].groupIds).toEqual(["c"]);
    expect(spaceForGroup("b", spaces)?.id).toBe("work");
  });

  it("moves a group to the space that claims it on update", () => {
    const work = createSpace("Work");
    const home = createSpace("Home");
    updateSpace(work.id, (space) => ({ ...space, groupIds: ["a", "b"] }));
    updateSpace(home.id, (space) => ({ ...space, groupIds: ["b"] }));
    const [first, second] = loadSpaces();
    expect(first.groupIds).toEqual(["a"]);
    expect(second.groupIds).toEqual(["b"]);
  });

  it("lists only projects whose group is in the space", () => {
    const assignments = {
      [pathKey("/p/one")]: "a",
      [pathKey("/p/two")]: "b",
      [pathKey("/p/three")]: "c",
    };
    expect(
      spaceProjects(
        { groupIds: ["a", "c"] },
        ["/p/one", "/p/two", "/p/three", "/p/loose", "/p/one"],
        assignments,
      ),
    ).toEqual(["/p/one", "/p/three"]);
    expect(spaceProjects({ groupIds: [] }, ["/p/one"], assignments)).toEqual(
      [],
    );
  });

  it("falls back to the first space when the active one is gone", () => {
    const spaces = [{ id: "x" }, { id: "y" }];
    expect(resolveActiveSpaceId(spaces, "y")).toBe("y");
    expect(resolveActiveSpaceId(spaces, "gone")).toBe("x");
    expect(resolveActiveSpaceId(spaces, undefined)).toBe("x");
    expect(resolveActiveSpaceId([], "x")).toBeUndefined();
  });

  it("forgets the active space when it is deleted", () => {
    const space = createSpace("Work");
    saveActiveSpaceId(space.id);
    deleteSpace(space.id);
    expect(loadActiveSpaceId()).toBeUndefined();
    expect(loadSpaces()).toEqual([]);
  });

  it("steps through spaces with wrap-around", () => {
    const a = createSpace("A");
    const b = createSpace("B");
    saveActiveSpaceId(a.id);
    stepActiveSpace(1);
    expect(loadActiveSpaceId()).toBe(b.id);
    stepActiveSpace(1);
    expect(loadActiveSpaceId()).toBe(a.id);
    stepActiveSpace(-1);
    expect(loadActiveSpaceId()).toBe(b.id);
  });

  it("switches one space's Mono between Hermes and model selection", () => {
    const space = createSpace("Work");
    const other = createSpace("Home");
    const monoId = ensureSpaceMono(space, []);
    saveMonoSessionId(monoId, "work-hermes");
    expect(hermesProfileForSession("work-hermes")).toBe("work");

    setSpaceHermesBot(space.id, false);
    expect(hermesProfileForSession("work-hermes")).toBe("work");
    expect(ensureSpaceMono(loadSpaces()[0], [])).toBe(monoId);
    expect(findMono(monoId)?.sessionId).toBeUndefined();
    expect(findMono(monoId)?.harness).toBeUndefined();
    saveMonoSessionId(monoId, "work-chat");
    ensureSpaceMono(loadSpaces()[0], []);
    expect(findMono(monoId)?.sessionId).toBe("work-chat");
    expect(hermesProfileForSession("work-chat")).toBeUndefined();
    expect(findMono(ensureSpaceMono(other, []))?.harness).toBe("hermes");

    setSpaceHermesBot(space.id, true);
    expect(ensureSpaceMono(loadSpaces()[0], [])).toBe(monoId);
    expect(findMono(monoId)?.sessionId).toBeUndefined();
    expect(findMono(monoId)?.harness).toBe("hermes");
  });

  it("allows only ticked agents and accounts, and nothing when none is ticked", () => {
    const space = createSpace("Work");
    updateSpace(space.id, (current) => ({
      ...current,
      groupIds: ["g1"],
      hiddenProviders: ["cursor"],
    }));
    const legacy = loadSpaces()[0];
    expect(spaceAllowsProvider(legacy, "claude")).toBe(true);
    expect(spaceAllowsProvider(legacy, "cursor")).toBe(false);

    const everything = ["claude:default", "claude:work", "codex:default", "cursor"];
    setSpaceProvidersAllowed(space.id, ["claude:default"], false, everything);
    let current = loadSpaces()[0];
    expect(current.providers).toEqual(["claude:work", "codex:default"]);
    expect(current.hiddenProviders).toBeUndefined();
    expect(spaceAllowsAccount(current, "claude", "work")).toBe(true);
    expect(spaceAllowsAccount(current, "claude", "default")).toBe(false);
    expect(spaceAccountForGroup("claude", "g1", ["default", "work"])).toBe("work");

    setSpaceProvidersAllowed(space.id, ["claude:default"], true, everything);
    expect(spaceAccountForGroup("claude", "g1", ["default", "work"])).toBeUndefined();
    setSpaceAccount(space.id, "claude", "default");
    expect(spaceAccountForGroup("claude", "g1", ["default", "work"])).toBe("default");

    setSpaceProvidersAllowed(space.id, loadSpaces()[0].providers!, false, everything);
    current = loadSpaces()[0];
    expect(current.providers).toEqual([]);
    expect(spaceAllowsProvider(current, "claude")).toBe(false);
    expect(spaceAccountForGroup("claude", "g1", ["default", "work"])).toBeUndefined();
  });

  it("keeps the Yab space across a save", () => {
    const space = createSpace("Work");
    setSpaceYab(space.id, "work");
    expect(loadSpaces()[0].yabSpace).toBe("work");
    setSpaceYab(space.id, undefined);
    expect(loadSpaces()[0].yabSpace).toBeUndefined();
  });

  it("never starts a bot for a nameless space or shares one", () => {
    const first = createSpace("Mo AI");
    const second = createSpace("mo-ai");
    const russian = createSpace("Работа");
    saveMonoSessionId(ensureSpaceMono(first, []), "first-chat");
    saveMonoSessionId(ensureSpaceMono(second, []), "second-chat");
    saveMonoSessionId(ensureSpaceMono(russian, []), "russian-chat");
    expect(hermesProfileForSession("first-chat")).toBe("moai");
    expect(() => hermesProfileForSession("second-chat")).toThrow("share");
    expect(() => hermesProfileForSession("russian-chat")).toThrow("Latin");
  });

  it("takes a moved or deleted space's projects away from its Mono", () => {
    saveProjectGroups([{ id: "g", name: "g" }] as never);
    saveProjectGroupAssignments({ [pathKey("/p/repo")]: "g" });
    const a = createSpace("a");
    const b = createSpace("b");
    updateSpace(a.id, (space) => ({ ...space, groupIds: ["g"] }));
    const monoId = ensureSpaceMono(loadSpaces()[0], ["/p/repo"]);
    expect(findMono(monoId)?.projects).toEqual(["/p/repo"]);
    updateSpace(b.id, (space) => ({ ...space, groupIds: ["g"] }));
    syncSpaceMonoProjects(["/p/repo"]);
    expect(findMono(monoId)?.projects).toEqual([]);

    updateSpace(a.id, (space) => ({ ...space, groupIds: ["g"] }));
    syncSpaceMonoProjects(["/p/repo"]);
    deleteSpace(a.id);
    expect(findMono(monoId)?.projects).toEqual([]);
    expect(findMono(monoId)?.harness).toBeUndefined();
  });

  it("names a space's Hermes bot in lowercase letters and digits", () => {
    expect(spaceBotName({ name: "Moai" })).toBe("moai");
    expect(spaceBotName({ name: " fanta 2 " })).toBe("fanta2");
    expect(spaceBotName({ name: "СК" })).toBeUndefined();
  });
});

describe("newThreadCwd", () => {
  const space = ["/p/doi", "/p/fanta"];
  it("keeps the open project when it is in the space", () => {
    expect(newThreadCwd("/p/fanta", space, "s", "/p/doi")).toBe("/p/fanta");
  });
  it("falls back to the space's last project, then its first", () => {
    expect(newThreadCwd("~", space, "s", "/p/fanta")).toBe("/p/fanta");
    expect(newThreadCwd("/other", space, "s", "/gone")).toBe("/p/doi");
  });
  it("leaves other layouts alone", () => {
    expect(newThreadCwd("/other", undefined, undefined)).toBe("/other");
  });
});
