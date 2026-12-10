// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TitleBar, type Tab } from "./TitleBar";

vi.mock("./WindowControls", () => ({ WindowControls: () => null }));

// doi fork: a chat with a file beside it is one tab of two sections.

let container: HTMLDivElement;
let root: Root;

const splitTab: Tab = {
  id: "tab",
  project: "doi",
  title: "Fix the tabs",
  more: [],
  sessionCount: 1,
  harnesses: ["claude"],
  busyHarnesses: [],
  files: ["notes.md"],
  multiPane: true,
  fileFocused: true,
  split: {
    chatId: "chat",
    paneId: "pane",
    file: "notes.md",
    fileId: "file",
    preview: true,
  },
};

function render(props: Record<string, unknown>) {
  act(() =>
    root.render(
      createElement(TitleBar, {
        tabs: [splitTab],
        activeId: "tab",
        cwd: "/doi",
        onToggleSidebar: vi.fn(),
        onSelect: vi.fn(),
        onClose: vi.fn(),
        onCloseMany: vi.fn(),
        onReorder: vi.fn(),
        ...props,
      }),
    ),
  );
}

function section(name: "chat" | "file"): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>(
    `[data-chat-file-section="${name}"]`,
  )!;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("chat-and-file title tab", () => {
  it("shows the chat and the file as two sections that focus their pane", () => {
    const onSelect = vi.fn();
    render({ onSelect });
    expect(section("chat").textContent).toContain("Fix the tabs");
    expect(section("file").textContent).toContain("notes.md");
    expect(section("file").getAttribute("aria-pressed")).toBe("true");

    act(() => section("chat").click());
    expect(onSelect).toHaveBeenLastCalledWith("tab", "chat");
    act(() => section("file").click());
    expect(onSelect).toHaveBeenLastCalledWith("tab", "pane");
  });

  it("closes the file, not the tab, from the file section's ×", () => {
    const onClose = vi.fn();
    const onCloseFilePane = vi.fn();
    render({ onClose, onCloseFilePane, onDetachFile: vi.fn() });
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Close notes.md"]')!
        .click(),
    );
    expect(onCloseFilePane).toHaveBeenCalledWith("tab", "pane");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("detaches the file from the file section's menu", () => {
    const onDetachFile = vi.fn();
    render({ onDetachFile, onCloseFilePane: vi.fn() });
    act(() => {
      section("file").dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    });
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    const detach = Array.from(menu.querySelectorAll("button")).find((button) =>
      button.textContent?.startsWith("Detach Tab"),
    );
    act(() => detach!.click());
    expect(onDetachFile).toHaveBeenCalledWith("tab", "pane");
  });
});
