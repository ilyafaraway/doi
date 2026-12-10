// @vitest-environment happy-dom
import { act, createElement, Profiler } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { newSession } from "../features/sessions/model/session";
import { monoTabId } from "../features/workspace/model/appViewTabs";
import {
  newEditorWorkspaceTab,
  newTab,
} from "../features/workspace/model/layout";
import { IS_MAC } from "../platform/tauri/platform";
import App from "./App";

vi.mock("../integrations/harness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../integrations/harness")>()),
  refreshHarnessCatalogs: async () => {},
}));

it.each(["thread", "mono", "empty", "deleted"] as const)(
  "switches title tabs to a Space that restores %s and back",
  async (restore) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("__TAURI_INTERNALS__", {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main" },
      },
      transformCallback: () => 0,
      invoke: async (command: string) => {
        if (
          [
            "session_list_by_project",
            "list_project_files",
            "reminder_list",
            "list_skills",
          ].includes(command)
        )
          return [];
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
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      const thread = (name: string) => ({
        ...newSession("codex", `/fixture/${name.toLowerCase()}`),
        title: `Thread ${name}`,
        blocks: [{ id: "prompt", role: "user" as const, text: "Prompt" }],
      });
      const a = thread("A");
      const b = thread("B");
      const chat = { ...newSession("claude", "~"), title: "Mono chat" };
      const firstTab = newTab(a.id);
      const fileTab = newEditorWorkspaceTab({
        id: "notes",
        cwd: a.cwd,
        path: `${a.cwd}/notes.txt`,
      });
      const secondTab = newTab(b.id);
      const groups = ["A", "B"].map((id) => ({ id, name: id, groupIds: [id] }));
      for (const [key, value] of Object.entries({
        "doi.insetLayout": "1",
        "doi.sessionSidebarOpen": "1",
        "doi.monoLayout": "1",
        "doi.monosEnabled":
          restore === "mono" || restore === "deleted" ? "1" : "0",
        "doi.activeSpace": "A",
        "doi.spaces": JSON.stringify([
          groups[0],
          { ...groups[1], monoId: "mono-b", hermesBot: false },
        ]),
        "doi.projectGroups": JSON.stringify(groups),
        "doi.projectGroupAssignments": JSON.stringify({
          [a.cwd]: "A",
          [b.cwd]: "B",
        }),
        "doi.recentProjects": JSON.stringify([
          { path: a.cwd },
          { path: b.cwd },
        ]),
        "doi.spaceLastSession": JSON.stringify({
          B:
            restore === "thread"
              ? b.id
              : restore === "mono"
                ? chat.id
                : restore === "deleted"
                  ? "gone"
                  : undefined,
        }),
        "doi:mono-roster": JSON.stringify([
          { id: "mono-b", sessionId: chat.id, projects: [b.cwd], name: "B" },
        ]),
      }))
        localStorage.setItem(key, value);
      const readTabs = () => {
        const tabs = [
          ...container.querySelectorAll<HTMLElement>("[data-title-tab-id]"),
        ];
        return {
          ids: tabs.map((tab) => tab.dataset.titleTabId),
          active: tabs.find((tab) =>
            tab.querySelector("[data-title-tab-active]"),
          )?.dataset.titleTabId,
        };
      };
      const destinationCommits: ReturnType<typeof readTabs>[] = [];
      await act(async () => {
        root.render(
          createElement(
            Profiler,
            {
              id: "workspace",
              onRender: () => {
                if (
                  container.querySelector(
                    '[role="tab"][aria-label="B"][aria-selected="true"]',
                  )
                )
                  destinationCommits.push(readTabs());
              },
            },
            createElement(App, {
              resumed: {
                sessions: [a, b, chat],
                tabs:
                  restore === "thread"
                    ? [firstTab, fileTab, secondTab]
                    : [firstTab, fileTab],
                activeTabId: firstTab.id,
                projectCwd: a.cwd,
              },
            }),
          ),
        );
      });

      const file = container.querySelector<HTMLButtonElement>(
        `[data-title-tab-id="${fileTab.id}"] [data-title-tab]`,
      )!;
      await act(async () => file.click());
      const spaceATabs = { ids: [firstTab.id, fileTab.id], active: fileTab.id };
      expect(readTabs()).toEqual(spaceATabs);
      const switcher = container.querySelector(
        '[role="tablist"][aria-label="Spaces"]',
      )!;
      const spaceB =
        switcher.querySelector<HTMLButtonElement>('[aria-label="B"]')!;
      await act(async () => spaceB.click());
      expect(spaceB.getAttribute("aria-selected")).toBe("true");
      const destination =
        restore === "thread"
          ? secondTab.id
          : restore === "mono" || restore === "deleted"
            ? monoTabId("mono-b")
            : undefined;
      expect(readTabs()).toEqual({
        ids: destination ? [destination] : [],
        active: destination,
      });
      expect(destinationCommits.length).toBeGreaterThan(0);
      for (const { ids } of destinationCommits)
        expect(ids).not.toContain(firstTab.id);
      expect(destinationCommits.flatMap(({ ids }) => ids)).not.toContain(
        fileTab.id,
      );

      const spaceA =
        switcher.querySelector<HTMLButtonElement>('[aria-label="A"]')!;
      const step = (key: "ArrowLeft" | "ArrowRight") =>
        act(async () => {
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key,
              code: key,
              metaKey: IS_MAC,
              ctrlKey: !IS_MAC,
              shiftKey: true,
            }),
          );
        });
      await step("ArrowLeft");
      expect(spaceA.getAttribute("aria-selected")).toBe("true");
      expect(readTabs()).toEqual(spaceATabs);

      await step("ArrowRight");
      expect(spaceB.getAttribute("aria-selected")).toBe("true");
      expect(readTabs()).toEqual({
        ids: destination ? [destination] : [],
        active: destination,
      });
      await act(async () => spaceA.click());
      expect(spaceA.getAttribute("aria-selected")).toBe("true");
      expect(readTabs()).toEqual(spaceATabs);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      localStorage.clear();
      vi.unstubAllGlobals();
    }
  },
);
