import { describe, expect, it } from "vitest";
import type { Block } from "./session";
import { doiToolCall, doiWorkSummary } from "./doiToolCall";

function shell(text: string): Block {
  return { id: text, role: "tool", text, tool: { kind: "shell" } };
}

describe("doi CLI tool calls", () => {
  it("recognizes app actions with absolute, quoted, or bare executables", () => {
    expect(
      doiToolCall(
        shell(
          "/repo/target/debug/doi.app/Contents/MacOS/doi app notes.list --json '{}'",
        ),
      )?.label,
    ).toBe("List notes");
    expect(
      doiToolCall(
        shell(
          "'/Applications/doi App/doi' app folders.move --input -",
        ),
      )?.label,
    ).toBe("Move a session");
    expect(
      doiToolCall(
        shell('"C:\\Program Files\\doi\\doi.exe" app notes.list'),
      )?.label,
    ).toBe("List notes");
    expect(doiToolCall(shell("doi app --help"))?.label).toBe(
      "View CLI commands",
    );
    expect(
      doiToolCall(shell("doi app sessions.read --json '{}'"))?.label,
    ).toBe("Read a session");
    expect(
      doiToolCall(shell("doi app sessions.send --json '{}'"))?.label,
    ).toBe("Continue a session");
    expect(
      doiToolCall(shell("doi app sessions.draft --json '{}'"))?.label,
    ).toBe("Save a draft");
    for (const [action, label] of [
      ["sessions.stop", "Stop a session"],
      ["sessions.archive", "Archive a session"],
      ["sessions.delete", "Delete a session"],
    ]) {
      expect(
        doiToolCall(shell(`doi app ${action} --json '{}'`))?.label,
      ).toBe(label);
    }
    expect(
      doiToolCall(shell("doi app notes.write --input -"))?.label,
    ).toBe("Write a note");
    expect(
      doiToolCall({
        id: "generic",
        role: "tool",
        text: "Run command:",
        tool: { kind: "other", title: "doi app sessions.start" },
      })?.label,
    ).toBe("Start a session");
    expect(
      doiToolCall({
        id: "codex-action",
        role: "tool",
        text: "List",
        tool: {
          kind: "execute",
          preview: { kind: "shell", title: "doi app notes.list" },
        },
      })?.label,
    ).toBe("List notes");
  });

  it("does not restyle unrelated commands or text mentioning the CLI", () => {
    expect(
      doiToolCall(shell("echo doi app notes.list")),
    ).toBeUndefined();
    expect(doiToolCall(shell("doi control list"))).toBeUndefined();
    expect(
      doiToolCall({
        id: "prose",
        role: "assistant",
        text: "doi app notes.list",
      }),
    ).toBeUndefined();
  });

  it("does not compact compound shell commands or hide a longer shell preview", () => {
    for (const command of [
      "doi app notes.list && echo extra",
      "doi app notes.list; echo extra",
      "doi app notes.list | cat",
      "doi app notes.list\necho extra",
      "doi app notes.list --json \"$(echo extra)\"",
    ]) {
      expect(doiToolCall(shell(command))).toBeUndefined();
    }
    expect(
      doiToolCall({
        id: "short-title",
        role: "tool",
        text: "doi app notes.list",
        tool: {
          kind: "shell",
          title: "doi app notes.list",
          preview: {
            kind: "shell",
            title: "doi app notes.list && echo extra",
          },
        },
      }),
    ).toBeUndefined();
    expect(
      doiToolCall(
        shell("doi app sessions.send --json '{\"prompt\":\"a; b\"}'"),
      )?.command,
    ).toBe("doi app sessions.send --json '{\"prompt\":\"a; b\"}'");
  });

  it("names a group only when all its tool calls use doi", () => {
    const calls = [
      shell("doi app --help"),
      shell("doi app notes.list"),
    ];
    expect(doiWorkSummary(calls, true)).toBe("Using doi");
    expect(doiWorkSummary(calls, false)).toBe("Used doi");
    expect(
      doiWorkSummary([...calls, shell("git status")], true),
    ).toBeUndefined();
  });
});
