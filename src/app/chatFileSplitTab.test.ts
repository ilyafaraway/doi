// @vitest-environment happy-dom
// doi fork: a file link in a chat opens beside the chat, in the chat's tab,
// and the title bar shows that tab as `[ chat │ file ]`.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { newSession } from "../features/sessions/model/session";
import { newTab } from "../features/workspace/model/layout";
import App from "./App";

vi.mock("../integrations/harness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../integrations/harness")>()),
  refreshHarnessCatalogs: async () => {},
}));

const doi = "/Users/me/pro/doi";

function stubDesktop() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    transformCallback: () => 0,
    invoke: async (command: string) => {
      if (command.endsWith("session_upsert")) throw new Error("no disk");
      if (
        [
          "session_list_by_project",
          "list_project_files",
          "reminder_list",
          "list_skills",
        ].includes(command)
      )
        return [];
      if (command === "home_dir") return "/Users/me";
      if (command === "mobile_status") return { enabled: false };
      if (command === "plugin:event|listen") return 0;
      if (command === "read_text_file") return "";
      return null;
    },
  });
  vi.stubGlobal("__TAURI_EVENT_PLUGIN_INTERNALS__", {
    unregisterListener: () => {},
  });
  // The pane slide: happy-dom rejects a canceled animation unhandled.
  vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(
    () =>
      ({
        onfinish: null,
        cancel: () => {},
        pause: () => {},
        play: () => {},
        finish: () => {},
      }) as unknown as Animation,
  );
}

it("opens a chat's file beside it, then detaches or closes it", async () => {
  stubDesktop();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  try {
    const chat = {
      ...newSession("claude", doi),
      title: "Tabs chat",
      blocks: [
        { id: "ask", role: "user" as const, text: "Files?" },
        {
          id: "answer",
          role: "assistant" as const,
          text: `See [a.md](<${doi}/a.md>) and [b.md](<${doi}/b.md>)`,
        },
      ],
    };
    const chatTab = newTab(chat.id);
    for (const [key, value] of Object.entries({
      "doi.insetLayout": "1",
      "doi.sessionSidebarOpen": "1",
      "doi.threadTabs": "0",
      "doi.recentProjects": JSON.stringify([{ path: doi }]),
    }))
      localStorage.setItem(key, value);

    await act(async () => {
      root.render(
        createElement(App, {
          resumed: {
            sessions: [chat],
            tabs: [chatTab],
            activeTabId: chatTab.id,
            projectCwd: doi,
          },
        }),
      );
    });
    await settle();

    const tabs = () =>
      [...container.querySelectorAll<HTMLElement>("[data-title-tab-id]")].map(
        (tab) => tab.dataset.titleTabId!,
      );
    const section = (name: "chat" | "file") =>
      container.querySelector<HTMLButtonElement>(
        `[data-title-tab-id="${chatTab.id}"] [data-chat-file-section="${name}"]`,
      );
    const clickLink = async (name: string) => {
      const link = [
        ...container.querySelectorAll<HTMLElement>("[data-transcript-content] a"),
      ].find((anchor) => anchor.textContent === name)!;
      expect(link).toBeDefined();
      await act(async () => link.click());
      await settle();
    };

    expect(tabs()).toEqual([chatTab.id]);
    expect(section("file")).toBeNull();

    // One tab, two sections; the file has focus.
    await clickLink("a.md");
    expect(tabs()).toEqual([chatTab.id]);
    expect(section("chat")?.textContent).toContain("Tabs chat");
    expect(section("file")?.textContent).toContain("a.md");
    expect(section("file")?.getAttribute("aria-pressed")).toBe("true");

    // A section click moves focus; both panes stay.
    await act(async () => section("chat")!.click());
    expect(section("chat")?.getAttribute("aria-pressed")).toBe("true");
    expect(section("file")?.textContent).toContain("a.md");

    // Another file from the same chat replaces the first one.
    await clickLink("b.md");
    expect(tabs()).toEqual([chatTab.id]);
    expect(section("file")?.textContent).toContain("b.md");

    // Detach: the file becomes a tab of its own, after the chat's.
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Detach b.md to its own tab"]')!
        .click(),
    );
    await settle();
    const [first, detached] = tabs();
    expect(first).toBe(chatTab.id);
    expect(detached).toBeDefined();
    expect(section("file")).toBeNull();
    const detachedTab = container.querySelector(
      `[data-title-tab-id="${detached}"]`,
    );
    expect(detachedTab?.textContent).toContain("b.md");
    expect(
      detachedTab?.querySelector("[data-title-tab-active]"),
    ).not.toBeNull();

    // Back in the chat: a new file splits beside it again; × closes it.
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          `[data-title-tab-id="${chatTab.id}"] [data-title-tab]`,
        )!
        .click(),
    );
    await settle();
    await clickLink("a.md");
    expect(section("file")?.textContent).toContain("a.md");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Close a.md"]')!
        .click(),
    );
    await settle();
    expect(section("file")).toBeNull();
    expect(tabs()).toEqual([chatTab.id, detached]);

    // The detached file's link goes to its own tab, not a new split.
    await clickLink("b.md");
    expect(section("file")).toBeNull();
    expect(
      container
        .querySelector(`[data-title-tab-id="${detached}"]`)
        ?.querySelector("[data-title-tab-active]"),
    ).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
