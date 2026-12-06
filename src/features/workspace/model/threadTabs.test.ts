import { describe, expect, it } from "vitest";
import {
  newEditorWorkspaceTab,
  newFileTab,
  newTab,
  newTerminalFile,
  splitPane,
  type WorkspaceTab,
} from "./layout";
import {
  currentThreadTabId,
  filterThreadTabs,
  isChatTab,
  isPlainChatTab,
  stampTabOwners,
} from "./threadTabs";

function chat(id: string): WorkspaceTab {
  return { ...newTab(`s-${id}`), id };
}

function file(id: string, path = "a.html"): WorkspaceTab {
  return { ...newEditorWorkspaceTab(newFileTab(path, "/p")), id };
}

describe("threadTabs", () => {
  it("tells chat tabs from file and terminal tabs", () => {
    const terminal = {
      ...newEditorWorkspaceTab(newTerminalFile("/p")),
      id: "t",
    };
    const terminalTab: WorkspaceTab = {
      ...terminal,
      terminalPanes: terminal.editorPanes,
      editorPanes: [],
    };
    expect(isChatTab(chat("a"))).toBe(true);
    expect(isChatTab(file("f"))).toBe(false);
    expect(isChatTab(terminalTab)).toBe(false);
  });

  it("picks the active chat, then the last chat, then the file's owner", () => {
    const tabs = [chat("a"), chat("b"), file("f")];
    const owners = { f: "b" };
    expect(
      currentThreadTabId({ tabs, activeTabId: "a", lastChatTabId: "b", owners }),
    ).toBe("a");
    expect(
      currentThreadTabId({ tabs, activeTabId: "f", lastChatTabId: "a", owners }),
    ).toBe("a");
    expect(
      currentThreadTabId({ tabs, activeTabId: "f", lastChatTabId: "gone", owners }),
    ).toBe("b");
    expect(
      currentThreadTabId({ tabs, activeTabId: "f", lastChatTabId: null, owners: {} }),
    ).toBeNull();
  });

  it("shows the current chat and what was opened from it", () => {
    const tabs = [chat("a"), file("fa"), chat("b"), file("fb"), file("loose")];
    const owners = { fa: "a", fb: "b" };
    const ids = (list: WorkspaceTab[]) => list.map((tab) => tab.id);
    expect(ids(filterThreadTabs(tabs, "a", "a", owners))).toEqual(["a", "fa"]);
    expect(ids(filterThreadTabs(tabs, "fb", "b", owners))).toEqual(["b", "fb"]);
    expect(ids(filterThreadTabs(tabs, "loose", "a", owners))).toEqual([
      "a",
      "fa",
      "loose",
    ]);
    expect(ids(filterThreadTabs(tabs, "a", null, owners))).toEqual(ids(tabs));
  });

  it("stamps new file tabs in scope and forgets closed ones", () => {
    const a = chat("a");
    const f = file("f");
    const other = file("other");
    const owners = { gone: "a", f: "closed-chat" };
    const next = stampTabOwners([a, f, other], owners, "a", [a, f]);
    expect(next).toEqual({ f: "a" });
    expect(stampTabOwners([a, f], next, "a")).toBe(next);
  });

  it("closes only a lone chat with nothing opened from it", () => {
    const a = chat("a");
    expect(isPlainChatTab(a, {})).toBe(true);
    expect(isPlainChatTab(a, { f: "a" })).toBe(false);
    const split = {
      ...a,
      layout: splitPane(a.layout, "s-a", "right", "s-b"),
    };
    expect(isPlainChatTab(split, {})).toBe(false);
    const beside: WorkspaceTab = {
      ...a,
      editorPanes: file("x").editorPanes,
    };
    expect(isPlainChatTab(beside, {})).toBe(false);
    expect(isPlainChatTab(file("f"), {})).toBe(false);
  });
});
