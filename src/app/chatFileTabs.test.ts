// @vitest-environment happy-dom
// doi fork: a file link in a space's Mono chat gets a top tab in that space,
// whatever project's tab lies under the chat.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { newSession } from "../features/sessions/model/session";
import { monoTabId } from "../features/workspace/model/appViewTabs";
import {
  newEditorWorkspaceTab,
  newFileTab,
  newTab,
} from "../features/workspace/model/layout";
import App from "./App";

vi.mock("../integrations/harness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../integrations/harness")>()),
  refreshHarnessCatalogs: async () => {},
}));

const doi = "/Users/me/pro/doi";
const fanta = "/Users/me/jobs/fanta";
const files = [`${fanta}/shared/voltra.xlsx`, `${fanta}/inbox/notes.md`];

function stubDesktop() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    transformCallback: () => 0,
    invoke: async (command: string) => {
      // Nothing is saved here, so the history list stays empty.
      if (command.endsWith("session_upsert")) throw new Error("no disk");
      if (
        [
          "session_list_by_project",
          "list_project_files",
          "reminder_list",
          "list_skills",
          "read_spreadsheet",
        ].includes(command)
      )
        return [];
      if (command === "home_dir") return "/Users/me";
      if (command === "mobile_status") return { enabled: false };
      if (command === "plugin:event|listen") return 0;
      if (command === "read_text_file") return "";
      if (command === "mono_read") return { text: null, hash: "" };
      return null;
    },
  });
  vi.stubGlobal("__TAURI_EVENT_PLUGIN_INTERNALS__", {
    unregisterListener: () => {},
  });
}

it.each(files)("keeps a top tab for %s opened from a Mono chat", async (path) => {
  const name = path.split("/").pop()!;
  stubDesktop();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  try {
    const thread = {
      ...newSession("codex", doi),
      blocks: [{ id: "prompt", role: "user" as const, text: "Prompt" }],
    };
    const chat = {
      ...newSession("claude", "/Users/me"),
      title: "Mono chat",
      blocks: [
        { id: "ask", role: "user" as const, text: "Table?" },
        {
          id: "answer",
          role: "assistant" as const,
          text: `Here: [${name}](<${path}>)`,
        },
      ],
    };
    const doiTab = newTab(thread.id);
    // The wrong tab an earlier build left behind: the same file under doi.
    const strayTab = newEditorWorkspaceTab(
      newFileTab(path, doi, false, undefined, doi),
    );
    const groups = ["im", "in"].map((id) => ({ id, name: id }));
    for (const [key, value] of Object.entries({
      "doi.insetLayout": "1",
      "doi.sessionSidebarOpen": "1",
      "doi.monoLayout": "1",
      "doi.monosEnabled": "1",
      "doi.threadTabs": "0",
      "doi.fileTabMode": "workspace",
      "doi.activeSpace": "fanta",
      "doi.spaces": JSON.stringify([
        { id: "ilai", name: "ilai", groupIds: ["im"] },
        {
          id: "fanta",
          name: "fanta",
          groupIds: ["in"],
          monoId: "mono-fanta",
          hermesBot: false,
        },
      ]),
      "doi.projectGroups": JSON.stringify(groups),
      "doi.projectGroupAssignments": JSON.stringify({
        [doi]: "im",
        [fanta]: "in",
      }),
      "doi.recentProjects": JSON.stringify([{ path: doi }, { path: fanta }]),
      "doi:mono-roster": JSON.stringify([
        {
          id: "mono-fanta",
          sessionId: chat.id,
          projects: [fanta],
          name: "fanta",
        },
      ]),
      "doi:open-mono": "mono-fanta",
    }))
      localStorage.setItem(key, value);

    await act(async () => {
      root.render(
        createElement(App, {
          resumed: {
            sessions: [thread, chat],
            tabs: [doiTab, strayTab],
            activeTabId: doiTab.id,
            projectCwd: doi,
          },
        }),
      );
    });
    await settle();

    const monoTab = monoTabId("mono-fanta");
    const tabs = () =>
      [...container.querySelectorAll<HTMLElement>("[data-title-tab-id]")].map(
        (tab) => ({
          id: tab.dataset.titleTabId!,
          text: tab.textContent ?? "",
          active: !!tab.querySelector("[data-title-tab-active]"),
        }),
      );
    const press = (id: string) =>
      act(async () => {
        container
          .querySelector<HTMLButtonElement>(
            `[data-title-tab-id="${id}"] [data-title-tab]`,
          )!
          .click();
      });
    const clickLink = async () => {
      const link = [...container.querySelectorAll("a")].find(
        (anchor) => anchor.textContent?.includes(name),
      )!;
      expect(link).toBeDefined();
      await act(async () => link.click());
      await settle();
    };
    const expectFileTab = () => {
      const shown = tabs();
      expect(shown.map((tab) => tab.id)[0]).toBe(monoTab);
      expect(shown).toHaveLength(2);
      expect(shown[1].text).toContain(name);
      return shown[1];
    };

    // The Mono chat covers doi's tab, which stays the active one underneath.
    expect(tabs().map((tab) => tab.id)).toEqual([monoTab]);
    await press(monoTab);
    await settle();
    await clickLink();
    const opened = expectFileTab();
    expect(opened.active).toBe(true);
    expect(opened.id).not.toBe(strayTab.id);

    await press(monoTab);
    await settle();
    expect(expectFileTab().active).toBe(false);
    await press(opened.id);
    expect(expectFileTab().active).toBe(true);

    await press(monoTab);
    await settle();
    await clickLink();
    expect(expectFileTab()).toMatchObject({ id: opened.id, active: true });

    // Away to the other space and back.
    const space = (label: string) =>
      act(async () => {
        container
          .querySelector<HTMLButtonElement>(
            `[role="tablist"][aria-label="Spaces"] [aria-label="${label}"]`,
          )!
          .click();
      });
    await space("ilai");
    await settle();
    expect(tabs().map((tab) => tab.id)).not.toContain(opened.id);
    await space("fanta");
    await settle();
    expect(tabs().map((tab) => tab.id)).toContain(opened.id);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

// A space none of whose tabs has been on screen. Its saved layout may still
// hold an empty chat left by an older build.
async function openCleanSpace(options: { leftover: boolean }) {
  stubDesktop();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  const path = files[0];
  const name = path.split("/").pop()!;
  const thread = {
    ...newSession("codex", doi),
    blocks: [{ id: "prompt", role: "user" as const, text: "Prompt" }],
  };
  const leftover = newSession("cursor", fanta);
  const chat = {
    ...newSession("claude", "/Users/me"),
    title: "Mono chat",
    blocks: [
      { id: "ask", role: "user" as const, text: "Table?" },
      {
        id: "answer",
        role: "assistant" as const,
        text: `Here: [${name}](<${path}>)`,
      },
    ],
  };
  const doiTab = newTab(thread.id);
  const leftoverTab = newTab(leftover.id);
  for (const [key, value] of Object.entries({
    "doi.insetLayout": "1",
    "doi.sessionSidebarOpen": "1",
    "doi.monoLayout": "1",
    "doi.monosEnabled": "1",
    "doi.threadTabs": "0",
    "doi.fileTabMode": "workspace",
    "doi.activeSpace": "fanta",
    "doi.spaces": JSON.stringify([
      {
        id: "fanta",
        name: "fanta",
        groupIds: ["in"],
        monoId: "mono-fanta",
        hermesBot: false,
      },
    ]),
    "doi.projectGroups": JSON.stringify([{ id: "in", name: "in" }]),
    "doi.projectGroupAssignments": JSON.stringify({ [fanta]: "in" }),
    "doi.recentProjects": JSON.stringify([{ path: doi }, { path: fanta }]),
    "doi:mono-roster": JSON.stringify([
      {
        id: "mono-fanta",
        sessionId: chat.id,
        projects: [fanta],
        name: "fanta",
      },
    ]),
    "doi:open-mono": "mono-fanta",
  }))
    localStorage.setItem(key, value);

  await act(async () => {
    root.render(
      createElement(App, {
        resumed: {
          sessions: options.leftover
            ? [thread, leftover, chat]
            : [thread, chat],
          tabs: options.leftover ? [doiTab, leftoverTab] : [doiTab],
          activeTabId: doiTab.id,
          projectCwd: doi,
        },
      }),
    );
  });
  await settle();

  const press = async (selector: string) => {
    await act(async () => {
      container.querySelector<HTMLButtonElement>(selector)!.click();
    });
    await settle();
  };
  return {
    name,
    monoTab: monoTabId("mono-fanta"),
    /** Every tab on the strip, in order. */
    strip: () =>
      [...container.querySelectorAll<HTMLElement>("[data-title-tab-id]")].map(
        (tab) => tab.dataset.titleTabId!,
      ),
    label: (id: string) =>
      container.querySelector(`[data-title-tab-id="${id}"]`)!.textContent,
    select: (id: string) =>
      press(`[data-title-tab-id="${id}"] [data-title-tab]`),
    close: (id: string) =>
      press(`[data-title-tab-id="${id}"] [aria-label^="Close"]`),
    newSessionTab: () => press(`[aria-label^="New session ("]`),
    clickLink: async () => {
      const link = [...container.querySelectorAll("a")].find((anchor) =>
        anchor.textContent?.includes(name),
      )!;
      expect(link).toBeDefined();
      await act(async () => link.click());
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
      localStorage.clear();
      vi.unstubAllGlobals();
    },
  };
}

it("shows only the Mono and the file after the first click", async () => {
  const space = await openCleanSpace({ leftover: false });
  try {
    expect(space.strip()).toEqual([space.monoTab]);
    await space.select(space.monoTab);
    await space.clickLink();
    const [, file] = space.strip();
    expect(space.strip()).toEqual([space.monoTab, file]);
    expect(space.label(file)).toContain(space.name);
  } finally {
    await space.unmount();
  }
});

it("keeps an empty chat nobody was shown out of the strip", async () => {
  const space = await openCleanSpace({ leftover: true });
  try {
    expect(space.strip()).toEqual([space.monoTab]);
    await space.select(space.monoTab);
    await space.clickLink();
    const [, file] = space.strip();
    expect(space.strip()).toEqual([space.monoTab, file]);
    expect(space.label(file)).toContain(space.name);

    await space.select(space.monoTab);
    expect(space.strip()).toEqual([space.monoTab, file]);
    await space.select(file);
    await space.select(space.monoTab);
    await space.clickLink();
    expect(space.strip()).toEqual([space.monoTab, file]);

    // Closing the file leaves the Mono alone, and the next open is as clean.
    await space.close(file);
    expect(space.strip()).toEqual([space.monoTab]);
    await space.select(space.monoTab);
    await space.clickLink();
    const [, again] = space.strip();
    expect(space.strip()).toEqual([space.monoTab, again]);
    expect(space.label(again)).toContain(space.name);
  } finally {
    await space.unmount();
  }
});

it("keeps a New session the user asked for", async () => {
  const space = await openCleanSpace({ leftover: false });
  try {
    await space.newSessionTab();
    const asked = space.strip()[1];
    expect(space.label(asked)).toContain("New session");
    await space.select(space.monoTab);
    await space.clickLink();
    const [, , file] = space.strip();
    expect(space.strip()).toEqual([space.monoTab, asked, file]);
    expect(space.label(file)).toContain(space.name);
  } finally {
    await space.unmount();
  }
});
