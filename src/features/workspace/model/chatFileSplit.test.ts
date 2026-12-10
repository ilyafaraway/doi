import { describe, expect, it } from "vitest";
import {
  chatFileSplit,
  closeFileBesideChat,
  findChatTab,
  openFileBesideChat,
} from "./chatFileSplit";
import {
  leafIds,
  newEditorWorkspaceTab,
  newFileTab,
  newTab,
  pinEditorFile,
  splitPane,
  type WorkspaceTab,
} from "./layout";

const chat = (id: string): WorkspaceTab => ({ ...newTab(id), id: `tab-${id}` });
const file = (name: string) => newFileTab(`/p/${name}`, "/p");

describe("chatFileSplit", () => {
  it("opens a file to the right of the chat it came from", () => {
    const next = openFileBesideChat(chat("c"), "c", file("a.md"));
    const split = chatFileSplit(next);
    expect(split?.chatId).toBe("c");
    expect(split?.file.path).toBe("/p/a.md");
    expect(leafIds(next.layout)).toEqual(["c", split?.paneId]);
    expect(next.focusedId).toBe(split?.paneId);
  });

  it("replaces the file beside the chat instead of splitting again", () => {
    const first = openFileBesideChat(chat("c"), "c", file("a.md"));
    const back = { ...first, focusedId: "c" };
    const next = openFileBesideChat(back, "c", file("b.md"));
    expect(leafIds(next.layout)).toHaveLength(2);
    expect(next.editorPanes).toHaveLength(1);
    expect(next.editorPanes[0].files.map((entry) => entry.path)).toEqual([
      "/p/b.md",
    ]);
    expect(chatFileSplit(next)?.file.path).toBe("/p/b.md");
  });

  it("keeps an edited file as a second file of the same pane", () => {
    const first = openFileBesideChat(chat("c"), "c", file("a.md"));
    const kept = pinEditorFile(first, first.editorPanes[0].files[0].id);
    const next = openFileBesideChat(kept, "c", file("b.md"));
    expect(leafIds(next.layout)).toHaveLength(2);
    expect(next.editorPanes[0].files.map((entry) => entry.path)).toEqual([
      "/p/a.md",
      "/p/b.md",
    ]);
    expect(chatFileSplit(next)?.file.path).toBe("/p/b.md");
  });

  it("finds the tab of a chat, not of a file pane", () => {
    const tabs = [newEditorWorkspaceTab(file("x.md")), chat("c")];
    expect(findChatTab(tabs, "c")?.id).toBe("tab-c");
    expect(findChatTab(tabs, tabs[0].editorPanes[0].id)).toBeUndefined();
  });

  it("is no split for a lone chat, a lone file or two chats", () => {
    expect(chatFileSplit(chat("c"))).toBeUndefined();
    expect(chatFileSplit(newEditorWorkspaceTab(file("x.md")))).toBeUndefined();
    const twoChats = {
      ...chat("c"),
      layout: splitPane(chat("c").layout, "c", "right", "d"),
    };
    expect(chatFileSplit(twoChats)).toBeUndefined();
  });

  it("closing the file gives the chat the whole tab back", () => {
    const split = openFileBesideChat(chat("c"), "c", file("a.md"));
    const paneId = split.editorPanes[0].id;
    const next = closeFileBesideChat(split, paneId);
    expect(next && leafIds(next.layout)).toEqual(["c"]);
    expect(next?.editorPanes).toEqual([]);
    expect(next?.focusedId).toBe("c");
  });
});
