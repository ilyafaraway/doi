import { describe, expect, it } from "vitest";
import type { Block } from "../../sessions/model/session";
import {
  collectSpaceTasks,
  groupSpaceTasks,
  lastReplyText,
  parseTaskResult,
  resultNeedsYou,
  spaceTaskState,
  threadFailed,
  taskMention,
} from "./spaceTasks";

describe("collectSpaceTasks", () => {
  it("makes each Mono launch a task and nests what it started and split off", () => {
    const sessions = [
      { id: "app-mono1-r1" }, // task
      { id: "app-app-mono1-r1-r2" }, // started by the task
      { id: "split-1", subThreadParentId: "app-app-mono1-r1-r2" },
      { id: "app-mono1-r9" }, // second task
      { id: "lonely" }, // not the Mono's
      { id: "app-other-r1" }, // another caller
    ];
    const tasks = collectSpaceTasks(["mono1"], sessions);
    expect(tasks.map((task) => task.root.id).sort()).toEqual([
      "app-mono1-r1",
      "app-mono1-r9",
    ]);
    const first = tasks.find((task) => task.root.id === "app-mono1-r1")!;
    expect(first.threads.map((thread) => thread.id).sort()).toEqual([
      "app-app-mono1-r1-r2",
      "split-1",
    ]);
  });

  it("is empty without a Mono chat and survives a sub-thread loop", () => {
    expect(collectSpaceTasks([], [{ id: "app-x-1" }])).toEqual([]);
    expect(
      collectSpaceTasks(
        ["m"],
        [
          { id: "a", subThreadParentId: "b" },
          { id: "b", subThreadParentId: "a" },
        ],
      ),
    ).toEqual([]);
  });
});

describe("parseTaskResult", () => {
  it("reads the RESULT block of a reply", () => {
    const text = [
      "Fixed the login form.",
      "",
      "**RESULT**",
      "- **Done:** login fixed, tests pass",
      "- Needs you: review PR",
      "- Risk: low",
      "- Links: https://example.com/pr/1",
    ].join("\n");
    expect(parseTaskResult(text)).toEqual({
      done: "login fixed, tests pass",
      needsYou: "review PR",
      risk: "low",
      links: "https://example.com/pr/1",
    });
  });

  it("takes the last block, joins wrapped lines, and ignores replies without one", () => {
    const text =
      "RESULT\nDone: old\n\nmore\n\nRESULT\nDone: new work\n  across two lines\nNeeds you: nothing";
    expect(parseTaskResult(text)).toEqual({
      done: "new work across two lines",
      needsYou: "nothing",
    });
    expect(parseTaskResult("All good, nothing else.")).toBeUndefined();
    expect(parseTaskResult(undefined)).toBeUndefined();
  });
});

describe("task state", () => {
  it("treats 'nothing' as nothing to do", () => {
    expect(resultNeedsYou({ needsYou: "Nothing." })).toBe(false);
    expect(resultNeedsYou({ needsYou: "—" })).toBe(false);
    expect(resultNeedsYou({ needsYou: "merge the PR" })).toBe(true);
    expect(resultNeedsYou(undefined)).toBe(false);
  });

  it("puts waiting before working before a RESULT asking for the owner", () => {
    expect(spaceTaskState(["working", "needs"], undefined)).toBe("needs");
    expect(spaceTaskState([undefined, "working"], { needsYou: "x" })).toBe(
      "working",
    );
    expect(spaceTaskState([undefined], { needsYou: "merge" })).toBe("needs");
    expect(spaceTaskState([undefined], { needsYou: "nothing" })).toBe("done");
  });

  it("groups by state, latest first", () => {
    const groups = groupSpaceTasks([
      { id: "a", state: "done" as const, updatedAt: 1 },
      { id: "b", state: "done" as const, updatedAt: 3 },
      { id: "c", state: "working" as const, updatedAt: 2 },
    ]);
    expect(groups.done.map((task) => task.id)).toEqual(["b", "a"]);
    expect(groups.working.map((task) => task.id)).toEqual(["c"]);
    expect(groups.needs).toEqual([]);
  });
});

describe("lastReplyText and taskMention", () => {
  it("finds the last assistant prose", () => {
    const blocks = [
      { id: "1", role: "assistant", text: "first" },
      { id: "2", role: "user", text: "next" },
      { id: "3", role: "assistant", text: "second" },
      { id: "4", role: "assistant", text: "", tool: { title: "ls" } },
    ] as unknown as Block[];
    expect(lastReplyText(blocks)).toBe("second");
  });

  it("names the task and its session", () => {
    expect(taskMention({ id: "app-m-1", title: 'Fix "login"' })).toBe(
      `@task "Fix 'login'" (session app-m-1)`,
    );
  });
});

describe("a failed task", () => {
  it("asks for the owner instead of counting as done", () => {
    const blocks = [
      { id: "u", role: "user", text: "go" },
      { id: "e", role: "system", notice: "error", text: "boom" },
    ] as never;
    expect(threadFailed(blocks)).toBe(true);
    expect(spaceTaskState([undefined], undefined, true)).toBe("needs");
    expect(spaceTaskState(["working"], undefined, true)).toBe("working");
  });
});
