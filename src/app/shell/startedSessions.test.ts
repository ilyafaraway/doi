import { describe, expect, it } from "vitest";
import {
  groupStartedSessions,
  groupSubThreads,
  mergeStartedGroups,
  startedSessionCaller,
} from "./Sidebar";

const rows = (...ids: string[]) => ids.map((id) => ({ id }));

describe("groupStartedSessions", () => {
  it("hangs a session started through the app CLI under its caller", () => {
    const { byParent, childIds } = groupStartedSessions(
      rows(
        "4f1c-9a2b",
        "app-4f1c-9a2b-review-ui",
        "app-4f1c-9a2b-review_api-2",
        "other",
      ),
    );
    expect(byParent.get("4f1c-9a2b")?.map((row) => row.id)).toEqual([
      "app-4f1c-9a2b-review-ui",
      "app-4f1c-9a2b-review_api-2",
    ]);
    expect([...childIds].sort()).toEqual([
      "app-4f1c-9a2b-review-ui",
      "app-4f1c-9a2b-review_api-2",
    ]);
  });

  it("joins a launch's own launches to the top-level session", () => {
    const { byParent } = groupStartedSessions(
      rows("lead", "app-lead-a", "app-app-lead-a-b"),
    );
    expect(byParent.get("lead")?.map((row) => row.id)).toEqual([
      "app-lead-a",
      "app-app-lead-a-b",
    ]);
    expect(byParent.has("app-lead-a")).toBe(false);
  });

  it("leaves a launch whose caller is not listed where it is", () => {
    const { byParent, childIds } = groupStartedSessions(
      rows("app-mono-session-1-task", "plain"),
    );
    expect(byParent.size).toBe(0);
    expect(childIds.size).toBe(0);
  });

  it("finds a launch's caller only among the given sessions", () => {
    const ids = new Set(["ab3c-98dc", "plain"]);
    expect(startedSessionCaller("app-ab3c-98dc-3a64-6702", ids)).toBe(
      "ab3c-98dc",
    );
    expect(startedSessionCaller("app-mono-1-task", ids)).toBeUndefined();
    expect(startedSessionCaller("plain", ids)).toBeUndefined();
  });
});

const withParents = (
  ...entries: [id: string, parentId?: string][]
) =>
  entries.map(([id, subThreadParentId]) => ({ id, subThreadParentId }));

describe("groupSubThreads", () => {
  it("nests a session split off from another under it", () => {
    const { byParent, childIds } = groupSubThreads(
      withParents(["parent", undefined], ["child", "parent"], ["other"]),
    );
    expect(byParent.get("parent")?.map((row) => row.id)).toEqual(["child"]);
    expect([...childIds]).toEqual(["child"]);
  });

  it("leaves a sub-thread whose parent is not listed where it is", () => {
    const { byParent, childIds } = groupSubThreads(
      withParents(["child", "missing-parent"]),
    );
    expect(byParent.size).toBe(0);
    expect(childIds.size).toBe(0);
  });

  it("ignores a session that names itself as its own parent", () => {
    const { byParent, childIds } = groupSubThreads(
      withParents(["loop", "loop"]),
    );
    expect(byParent.size).toBe(0);
    expect(childIds.size).toBe(0);
  });
});

describe("mergeStartedGroups", () => {
  it("combines an operator's launches with a session's sub-threads under the same parent", () => {
    const operator = groupStartedSessions(
      rows("lead", "app-lead-task"),
    );
    const subThreads = groupSubThreads(
      withParents(["lead", undefined], ["split", "lead"]),
    );
    const merged = mergeStartedGroups(operator, subThreads);
    expect(merged.byParent.get("lead")?.map((row) => row.id)).toEqual([
      "app-lead-task",
      "split",
    ]);
    expect([...merged.childIds].sort()).toEqual(["app-lead-task", "split"]);
  });

  it("returns the non-empty side untouched when the other has nothing", () => {
    const subThreads = groupSubThreads(
      withParents(["lead", undefined], ["split", "lead"]),
    );
    const merged = mergeStartedGroups(
      { byParent: new Map(), childIds: new Set() },
      subThreads,
    );
    expect(merged).toBe(subThreads);
  });
});
