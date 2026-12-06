import { describe, expect, it } from "vitest";
import { newFileTab, newTab, splitPane, type WorkspaceTab } from "./layout";
import type { Session } from "../../sessions/model/session";
import { STALE_TAB_MS, staleTabIds, type StaleTabInput } from "./staleTabs";

const NOW = 10 * STALE_TAB_MS;
const OLD = NOW - STALE_TAB_MS - 1;
const RECENT = NOW - 60_000;

function session(id: string, cwd = "/p/a", extra: Partial<Session> = {}): Session {
  return {
    id,
    cwd,
    harness: "claude",
    title: "",
    blocks: [],
    busy: false,
    model: "",
    ...extra,
  } as Session;
}

function tab(sessionId: string): WorkspaceTab {
  return { ...newTab(sessionId), id: `t-${sessionId}` };
}

function run(overrides: Partial<StaleTabInput> & Pick<StaleTabInput, "tabs" | "sessions">) {
  const visitedAt = new Map<string, number>();
  for (const entry of overrides.tabs) visitedAt.set(entry.id, OLD);
  return staleTabIds({
    activeTabId: "t-active",
    visitedAt,
    busyAt: new Map(),
    now: NOW,
    ...overrides,
  });
}

describe("staleTabIds", () => {
  it("closes chats not opened for 15 minutes, keeping the active and latest per project", () => {
    const sessions = [session("active"), session("old"), session("older")];
    const tabs = [tab("active"), tab("old"), tab("older")];
    const visitedAt = new Map([
      ["t-active", NOW],
      ["t-old", OLD],
      ["t-older", OLD - 1000],
    ]);
    expect(run({ tabs, sessions, visitedAt })).toEqual(["t-old", "t-older"]);
  });

  it("keeps the latest opened tab of another project", () => {
    const sessions = [session("active"), session("b1", "/p/b"), session("b2", "/p/b")];
    const tabs = [tab("active"), tab("b1"), tab("b2")];
    const visitedAt = new Map([
      ["t-active", NOW],
      ["t-b1", OLD - 5000],
      ["t-b2", OLD],
    ]);
    expect(run({ tabs, sessions, visitedAt })).toEqual(["t-b1"]);
  });

  it("keeps tabs opened recently", () => {
    const sessions = [session("active"), session("x"), session("y")];
    const tabs = [tab("active"), tab("x"), tab("y")];
    const visitedAt = new Map([
      ["t-active", NOW],
      ["t-x", RECENT],
      ["t-y", RECENT - 1],
    ]);
    expect(run({ tabs, sessions, visitedAt })).toEqual([]);
  });

  it("keeps tabs whose agent works or finished recently", () => {
    const sessions = [
      session("active"),
      session("busy", "/p/a", { busy: true }),
      session("queued", "/p/a", {
        queuedMessages: [{ id: "q" }] as Session["queuedMessages"],
      }),
      session("done"),
      session("idle"),
    ];
    const tabs = sessions.map((entry) => tab(entry.id));
    const visitedAt = new Map(tabs.map((entry) => [entry.id, OLD]));
    visitedAt.set("t-active", NOW);
    const busyAt = new Map([["t-done", RECENT]]);
    expect(run({ tabs, sessions, visitedAt, busyAt })).toEqual(["t-idle"]);
  });

  it("leaves splits, files, temporary chats and Monos alone", () => {
    const sessions = [
      session("active"),
      session("split"),
      session("other"),
      session("file"),
      session("temp", "/p/a", { ephemeral: true }),
      session("mono"),
      session("plain"),
    ];
    const split = {
      ...tab("split"),
      layout: splitPane(tab("split").layout, "split", "right", "other"),
    };
    const withFile: WorkspaceTab = {
      ...tab("file"),
      editorPanes: [
        { id: "e", files: [newFileTab("a.html", "/p/a")], activeFileId: "" },
      ],
    };
    const tabs = [tab("active"), split, withFile, tab("temp"), tab("mono"), tab("plain")];
    const visitedAt = new Map(tabs.map((entry) => [entry.id, OLD]));
    visitedAt.set("t-active", NOW);
    expect(
      run({
        tabs,
        sessions,
        visitedAt,
        isMono: (id) => id === "mono",
      }),
    ).toEqual(["t-plain"]);
  });

  it("waits for a first visit stamp before judging a tab", () => {
    const sessions = [session("active"), session("new")];
    const tabs = [tab("active"), tab("new"), tab("active2")];
    const visitedAt = new Map([["t-active", NOW]]);
    expect(run({ tabs, sessions, visitedAt })).toEqual([]);
  });
});
