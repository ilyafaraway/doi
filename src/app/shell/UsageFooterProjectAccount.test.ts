// @vitest-environment happy-dom
// Keep this as .ts because the project test glob intentionally excludes .test.tsx.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { ProviderRateLimits } from "../../features/providers/model/rateLimits";
import {
  clearCachedRateLimits,
  setCachedRateLimits,
} from "../../features/providers/model/rateLimitsCache";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  renameProviderAccount,
  saveProviderAccount,
  selectedProviderAccountId,
} from "../../features/providers/model/providerAccounts";
import {
  newSession,
  retargetSessionToProject,
  type Session,
} from "../../features/sessions/model/session";
import { UsageFooter } from "./UsageFooter";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => null),
}));

const WORK_ACCOUNT_ID = "account-work";
const PROJECT_A = "/repo/a";
const PROJECT_B = "/repo/b";

function claudeLimits(): ProviderRateLimits {
  return {
    provider: "claude",
    session: {
      usedPercent: 10,
      windowMinutes: 300,
      resetsAt: Date.now() + 3_600_000,
    },
    weekly: null,
    monthly: null,
    resetCredits: null,
    updatedAt: Date.now(),
    error: null,
    status: "ok",
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(invoke).mockReset().mockResolvedValue(null);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  renameProviderAccount("claude", DEFAULT_PROVIDER_ACCOUNT_ID, "Personal");
  saveProviderAccount({
    id: WORK_ACCOUNT_ID,
    provider: "claude",
    label: "Work",
  });
  setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, claudeLimits());
  setCachedRateLimits("claude", WORK_ACCOUNT_ID, claudeLimits());
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  clearCachedRateLimits();
  vi.unstubAllGlobals();
});

function button(label: string): HTMLButtonElement {
  const result = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
  );
  expect(result, label).toBeDefined();
  return result!;
}

/** The footer as App renders it for the focused session. */
async function renderFooter(
  session: Session,
  onSelectAccount: (provider: string, accountId: string) => void = () => {},
) {
  await act(async () =>
    root.render(
      createElement(UsageFooter, {
        providers: ["claude"],
        project: session.cwd,
        session: {
          id: session.id,
          harness: session.harness,
          model: session.model,
          providerAccountId: session.providerAccountId,
        },
        onSelectAccount,
      }),
    ),
  );
}

async function openAccountPicker() {
  const usage = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find((item) =>
    (item.getAttribute("aria-label") ?? "").startsWith("Claude Code usage"),
  );
  expect(usage).toBeDefined();
  await act(async () => usage!.click());
  await act(async () => button("Switch Claude Code account").click());
}

describe("UsageFooter account per project", () => {
  it("keeps another project on its own account after a blank session moves there", async () => {
    let session = newSession("claude", PROJECT_A, "claude:opus-5");

    // Project A: the user picks Work. App stamps the blank session
    // (onSelectProviderAccount). doi fork: the folder default stays as it
    // was; a chat's account never rewrites the folder's.
    await renderFooter(session, (_provider, accountId) => {
      session = { ...session, providerAccountId: accountId };
    });
    await openAccountPicker();
    await act(async () => button("Work").click());
    expect(selectedProviderAccountId("claude", PROJECT_A)).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
    expect(session.providerAccountId).toBe(WORK_ACCOUNT_ID);

    // The user opens project B. App reuses the blank session (onCwdChange).
    session = retargetSessionToProject(session, PROJECT_B);
    expect(selectedProviderAccountId("claude", PROJECT_B)).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );

    await renderFooter(session);
    await openAccountPicker();
    expect(button("Personal").getAttribute("aria-pressed")).toBe("true");
    expect(button("Work").getAttribute("aria-pressed")).toBe("false");
  });
});

describe("UsageFooter every account (doi fork)", () => {
  it("shows each signed-in account and plates the chat's own", async () => {
    setCachedRateLimits("codex", DEFAULT_PROVIDER_ACCOUNT_ID, {
      ...claudeLimits(),
      provider: "codex",
      status: "unavailable",
      session: null,
      error: "Not signed in",
    });
    const session = {
      ...newSession("claude", PROJECT_A, "claude:opus-5"),
      providerAccountId: WORK_ACCOUNT_ID,
    };
    await act(async () =>
      root.render(
        createElement(UsageFooter, {
          providers: ["claude"],
          project: session.cwd,
          session: {
            id: session.id,
            harness: session.harness,
            model: session.model,
            providerAccountId: session.providerAccountId,
          },
          allAccounts: true,
        }),
      ),
    );
    const chips = [
      ...document.querySelectorAll<HTMLButtonElement>("button"),
    ].filter((item) =>
      (item.getAttribute("aria-label") ?? "").includes(" usage, "),
    );
    const labels = chips.map((item) => item.getAttribute("aria-label"));
    expect(labels).toEqual([
      "Claude Code usage, Personal",
      "Claude Code usage, Work",
    ]);
    expect(chips[0]!.getAttribute("aria-current")).toBeNull();
    expect(chips[1]!.getAttribute("aria-current")).toBe("true");
    expect(selectedProviderAccountId("claude", PROJECT_A)).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });
  it("moves the chat with a click on another account, never while busy", async () => {
    const picked: string[] = [];
    const render = (busy: boolean) =>
      act(async () =>
        root.render(
          createElement(UsageFooter, {
            providers: ["claude"],
            project: PROJECT_A,
            session: {
              id: "chat",
              harness: "claude",
              model: "claude:opus-5",
              providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
              busy,
            },
            onSelectAccount: (_provider, accountId) => picked.push(accountId),
            allAccounts: true,
          }),
        ),
      );
    await render(true);
    await act(async () => button("Claude Code usage, Work").click());
    expect(picked).toEqual([]);

    await render(false);
    await act(async () => button("Claude Code usage, Work").click());
    expect(picked).toEqual([WORK_ACCOUNT_ID]);
    expect(selectedProviderAccountId("claude", PROJECT_A)).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );

    // The chat's own chip opens the same usage card as any other, with no
    // account picker inside.
    await act(async () => button("Claude Code usage, Personal").click());
    expect(
      [...document.querySelectorAll("button")].some(
        (item) =>
          item.getAttribute("aria-label") === "Switch Claude Code account",
      ),
    ).toBe(false);
  });
});
