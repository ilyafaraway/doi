// @vitest-environment happy-dom
// doi fork: the subscription pool wired through the whole app, from a Mono's
// `app sessions.start` to the thread carrying on after a refusal.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { SendTurnInput } from "../integrations/harness/core/types";
import { newSession } from "../features/sessions/model/session";
import App from "./App";
import { CONTINUE_ON_ACCOUNT } from "./model/accountPool";

const harness = vi.hoisted(() => ({
  turns: [] as SendTurnInput[],
  carried: [] as unknown[],
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/event", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/event")>()),
  listen: async (
    name: string,
    handler: (event: { payload: unknown }) => void,
  ) => {
    harness.listeners.set(name, handler);
    return () => {};
  },
}));

vi.mock("../features/projects/model/projectLocation", async (original) => ({
  ...(await original<
    typeof import("../features/projects/model/projectLocation")
  >()),
  synchronizeProjectLocation: async (path: string) => ({
    path,
    identity: "fixture",
    moved: false,
  }),
}));

vi.mock("../integrations/harness/core/availability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../integrations/harness/core/availability")
  >()),
  isHarnessAvailable: () => true,
}));

vi.mock("../integrations/harness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../integrations/harness")>()),
  refreshHarnessCatalogs: async () => {},
  isLiveHarness: () => true,
  forgetHarnessSession: async () => {},
  stopHarnessSession: async () => {},
  generateHarnessTitle: async () => null,
  transferHarnessSessionAccount: async (input: unknown) => {
    harness.carried.push(input);
  },
  sendHarnessTurn: async (input: SendTurnInput) => {
    harness.turns.push(input);
    if (input.sessionId === "chat") return;
    input.onEvent({
      type: "session.providerBound",
      providerSessionId: "native-1",
    });
    // The first account does some work and then runs out.
    if (input.providerAccountId === "account-im") {
      input.onEvent({
        type: "tool.started",
        callId: "1",
        title: "git commit",
        kind: "execute",
      });
      input.onEvent({
        type: "tool.updated",
        callId: "1",
        status: "completed",
      });
      input.onEvent({ type: "usage.limited" });
      input.onEvent({
        type: "session.error",
        message: "You've hit your session limit",
      });
      return;
    }
    input.onEvent({ type: "message.delta", text: "Finished the rest." });
  },
}));

it("carries a Mono's thread to the next subscription mid-task", async () => {
  const replies: unknown[] = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    transformCallback: () => 0,
    invoke: async (command: string, args: Record<string, unknown>) => {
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
      if (command === "fetch_claude_usage")
        return {
          status: "ok",
          body: JSON.stringify({ five_hour: { utilization: 40 } }),
        };
      if (command === "app_cli_path") return "/fixture/doi";
      if (command === "control_reply") replies.push(args.response);
      return null;
    },
  });
  vi.stubGlobal("__TAURI_EVENT_PLUGIN_INTERNALS__", {
    unregisterListener: () => {},
  });
  const project = "/fixture/pool";
  const chat = { ...newSession("claude", "~"), id: "chat", title: "Mono" };
  for (const [key, value] of Object.entries({
    "doi.monosEnabled": "1",
    "doi.recentProjects": JSON.stringify([{ path: project }]),
    "doi.providerAccounts.v1": JSON.stringify({
      claude: [
        { id: "account-im", provider: "claude", label: "im" },
        { id: "account-eg", provider: "claude", label: "eg" },
      ],
    }),
    "doi:mono-roster": JSON.stringify([
      {
        id: "mono-1",
        sessionId: chat.id,
        projects: [project],
        accountPriority: [
          { provider: "claude", accountId: "account-im" },
          { provider: "claude", accountId: "account-eg" },
        ],
      },
    ]),
  }))
    localStorage.setItem(key, value);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        createElement(App, {
          resumed: {
            sessions: [chat],
            tabs: [],
            activeTabId: "",
            projectCwd: project,
          },
        }),
      );
    });
    await act(async () => {
      harness.listeners.get("doi-control-request")!({
        payload: {
          id: "call-1",
          namespace: "app",
          sessionId: chat.id,
          requestId: "r1",
          action: "sessions.start",
          input: { prompt: "Ship the fix", runtimeMode: "full-access" },
        },
      });
    });
    const threadTurns = () =>
      harness.turns.filter((turn) => turn.sessionId === "app-chat-r1");
    await vi.waitFor(() => expect(threadTurns()).toHaveLength(2), {
      timeout: 4_000,
    });
    expect(replies).toMatchObject([
      { ok: true, result: { accountNote: "Account: Claude Code · im." } },
    ]);
    const [first, second] = threadTurns();
    expect(first.providerAccountId).toBe("account-im");
    expect(second.providerAccountId).toBe("account-eg");
    expect(harness.carried).toMatchObject([
      {
        providerSessionId: "native-1",
        fromAccountId: "account-im",
        toAccountId: "account-eg",
      },
    ]);
    expect(second.text).toContain("never repeat one that succeeded");
    expect(second.text).toContain("Ship the fix");
    // The Mono hears one outcome: the finished one.
    await vi.waitFor(
      () =>
        expect(
          harness.turns.filter((turn) => turn.sessionId === chat.id),
        ).toHaveLength(1),
      { timeout: 8_000 },
    );
    const report = harness.turns.find((turn) => turn.sessionId === chat.id)!;
    expect(report.text).toContain("Finished the rest.");
    expect(report.text).not.toContain(CONTINUE_ON_ACCOUNT);
    expect(threadTurns()).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
}, 30_000);
