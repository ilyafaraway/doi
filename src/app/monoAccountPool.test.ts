// @vitest-environment happy-dom
// doi fork: the subscription pool wired through the whole app, from a Mono's
// `app sessions.start` to the thread carrying on after a refusal.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SendTurnInput } from "../integrations/harness/core/types";
import { newSession } from "../features/sessions/model/session";
import App from "./App";
import { CONTINUE_ON_ACCOUNT } from "./model/accountPool";
import { clearCachedRateLimits } from "../features/providers/model/rateLimitsCache";
import { clearAccountRefusals } from "../features/monos/model/monoAccountRoute";
import { forgetSpent } from "../features/spaces/model/autoSwitch";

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

const project = "/fixture/pool";
const chatId = "chat";
const ACCOUNTS = {
  claude: [
    { id: "account-im", provider: "claude", label: "im" },
    { id: "account-eg", provider: "claude", label: "eg" },
  ],
};
/** Usage percent per account; 40 unless set. */
const usage = new Map<string, number>();
let replies: unknown[] = [];
/** Every usage read fails, as with no network. */
let usageDown = false;

beforeEach(() => {
  harness.turns.length = 0;
  harness.carried.length = 0;
  usage.clear();
  replies = [];
  usageDown = false;
  clearCachedRateLimits();
  clearAccountRefusals();
  forgetSpent();
});
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** Renders doi with a Mono whose chat is `chat`, then runs `body`. */
async function withMono(
  storage: Record<string, string>,
  body: (call: (requestId: string, action: string, input: object) => Promise<void>) => Promise<void>,
) {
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
      if (command === "fetch_claude_usage" && usageDown)
        return { status: "error", error: "network down" };
      if (command === "fetch_claude_usage")
        return {
          status: "ok",
          body: JSON.stringify({
            five_hour: {
              utilization: usage.get(String(args.accountId)) ?? 40,
              ...(usage.get(String(args.accountId)) === 100
                ? { resets_at: new Date(Date.now() + 3_600_000).toISOString() }
                : {}),
            },
          }),
        };
      if (command === "app_cli_path") return "/fixture/doi";
      if (command === "control_reply") replies.push(args.response);
      return null;
    },
  });
  vi.stubGlobal("__TAURI_EVENT_PLUGIN_INTERNALS__", {
    unregisterListener: () => {},
  });
  const chat = { ...newSession("claude", "~"), id: chatId, title: "Mono" };
  for (const [key, value] of Object.entries({
    "doi.monosEnabled": "1",
    "doi.recentProjects": JSON.stringify([{ path: project }]),
    "doi.providerAccounts.v1": JSON.stringify(ACCOUNTS),
    "doi:mono-roster": JSON.stringify([
      { id: "mono-1", sessionId: chat.id, projects: [project] },
    ]),
    ...storage,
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
    await body(async (requestId, action, input) => {
      await act(async () => {
        harness.listeners.get("doi-control-request")!({
          payload: {
            id: `call-${requestId}`,
            namespace: "app",
            sessionId: chat.id,
            requestId,
            action,
            input,
          },
        });
      });
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

const turnsOf = (id: string) =>
  harness.turns.filter((turn) => turn.sessionId === id);

it("carries a Mono's thread to the next subscription mid-task", async () => {
  // No saved order: the default puts im before eg.
  await withMono({}, async (call) => {
    await call("r1", "sessions.start", {
      prompt: "Ship the fix",
      runtimeMode: "full-access",
    });
    const threadTurns = () => turnsOf("app-chat-r1");
    await vi.waitFor(() => expect(threadTurns()).toHaveLength(2), {
      timeout: 4_000,
    });
    expect(replies).toMatchObject([
      {
        ok: true,
        result: {
          accountNote: "Account: Claude Code · im.",
          account: "Claude Code · im",
        },
      },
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
    await vi.waitFor(() => expect(turnsOf(chatId)).toHaveLength(1), {
      timeout: 8_000,
    });
    const report = turnsOf(chatId)[0];
    expect(report.text).toContain("Finished the rest.");
    expect(report.text).not.toContain(CONTINUE_ON_ACCOUNT);
    expect(threadTurns()).toHaveLength(2);
  });
}, 30_000);

it("starts on the named account although the project defaults to another, and never moves it", async () => {
  await withMono(
    {
      // The project's own account is eg, and the shared order prefers eg.
      "doi.providerAccountSelections.v1": JSON.stringify({
        [project]: { claude: "account-eg" },
      }),
      "doi.monoAccountPriority.v1": JSON.stringify([
        { provider: "claude", accountId: "account-eg" },
        { provider: "claude", accountId: "account-im" },
      ]),
    },
    async (call) => {
      await call("r1", "sessions.start", {
        prompt: "Ship the fix",
        accountId: "im",
        runtimeMode: "full-access",
      });
      await vi.waitFor(() => expect(replies).toHaveLength(1));
      expect(replies[0]).toMatchObject({
        ok: true,
        result: { account: "Claude Code · im", submitted: true },
      });
      expect(
        (replies[0] as { result: { accountNote: string } }).result.accountNote,
      ).toContain("does not switch");
      await vi.waitFor(() => expect(turnsOf("app-chat-r1")).toHaveLength(1));
      expect(turnsOf("app-chat-r1")[0].providerAccountId).toBe("account-im");
      // im runs out mid-task: the Mono hears it, the thread stays on im.
      await vi.waitFor(() => expect(turnsOf(chatId)).toHaveLength(1), {
        timeout: 8_000,
      });
      expect(turnsOf("app-chat-r1")).toHaveLength(1);
      expect(harness.carried).toEqual([]);
    },
  );
}, 30_000);

it("refuses a named account it cannot use, and starts nothing", async () => {
  usage.set("account-im", 100);
  await withMono({}, async (call) => {
    await call("r1", "sessions.start", {
      prompt: "Ship the fix",
      accountId: "im",
    });
    await call("r2", "sessions.start", {
      prompt: "Ship the fix",
      accountId: "nobody",
    });
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    const [used, unknown] = replies as { ok: boolean; error: string }[];
    expect(used.ok).toBe(false);
    expect(used.error).toMatch(/Not started on the named account.*5h limit used up/);
    expect(used.error).toContain("does not switch to another account");
    expect(unknown.ok).toBe(false);
    expect(unknown.error).toContain("No account “nobody”");
    expect(harness.turns.filter((turn) => turn.sessionId !== chatId)).toEqual(
      [],
    );
  });
}, 30_000);

it("tries the first account when its usage is unknown", async () => {
  usageDown = true;
  await withMono({}, async (call) => {
    await call("u1", "sessions.start", { prompt: "Look around" });
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toMatchObject({
      ok: true,
      result: {
        accountNote: "Account: Claude Code · im (usage unknown).",
        account: "Claude Code · im",
      },
    });
    // Let the thread settle so nothing carries over into the next test.
    await vi.waitFor(() => expect(turnsOf(chatId)).toHaveLength(1), {
      timeout: 8_000,
    });
  });
}, 30_000);

it("moves an idle thread to a named account before sending, carrying the conversation", async () => {
  await withMono({}, async (call) => {
    await call("r1", "sessions.start", {
      prompt: "Look around",
      accountId: "eg",
    });
    await vi.waitFor(() => expect(turnsOf("app-chat-r1")).toHaveLength(1));
    await vi.waitFor(() => expect(turnsOf(chatId)).toHaveLength(1), {
      timeout: 8_000,
    });
    await call("r2", "accounts.list", {});
    await call("r3", "sessions.send", {
      sessionId: "app-chat-r1",
      prompt: "Now the rest",
      accountId: "account-im",
    });
    await vi.waitFor(() => expect(replies).toHaveLength(3));
    const listing = replies[1] as {
      result: { automatic: boolean; accounts: object[] };
    };
    expect(listing.result.automatic).toBe(true);
    expect(listing.result.accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          harness: "claude",
          accountId: "account-im",
          label: "im",
          order: 1,
          allowedHere: true,
        }),
        expect.objectContaining({
          harness: "claude",
          accountId: "account-eg",
          label: "eg",
          order: 2,
        }),
      ]),
    );
    expect(JSON.stringify(listing)).not.toMatch(/token|email/i);
    expect(replies[2]).toMatchObject({
      ok: true,
      result: { account: "Claude Code · im" },
    });
    await vi.waitFor(() => expect(turnsOf("app-chat-r1")).toHaveLength(2));
    expect(turnsOf("app-chat-r1")[1].providerAccountId).toBe("account-im");
    expect(harness.carried).toMatchObject([
      { fromAccountId: "account-eg", toAccountId: "account-im" },
    ]);
  });
}, 30_000);
