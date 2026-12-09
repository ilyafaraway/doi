// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  accountFallbackSettlement,
  type AccountFallbackHost,
} from "./accountFallback";
import { newSession, type Block, type Session } from "../../features/sessions/model/session";
import type { PriorityEntry } from "../../features/providers/model/accountPriority";

const next: PriorityEntry = { provider: "codex", accountId: "c" };
const failed = { status: "failed" as const, text: "", error: "limit" };

function refused(extra: Block[] = []): Session {
  const session = newSession("claude", "/tmp/project");
  return {
    ...session,
    providerAccountId: "a",
    usageLimit: {},
    blocks: [
      { id: "u", role: "user", text: "task" },
      { id: "r", role: "assistant", text: "You've hit your session limit · resets 3pm" },
      ...extra,
    ],
  };
}

function fixture(initial: Session) {
  let session = initial;
  let settleRetry: Parameters<AccountFallbackHost["submit"]>[0] | undefined;
  const host: AccountFallbackHost = {
    getSession: () => session,
    replaceSession: (value) => (session = value),
    accountName: (entry) => entry.accountId,
    noteRefusal: vi.fn(),
    pick: vi.fn(async () => ({
      chosen: { entry: next, name: "Codex · c", usageKnown: true },
      skipped: [],
      rest: [],
    })),
    forget: vi.fn(async () => {}),
    submit: vi.fn(async (settle) => {
      settleRetry = settle;
      return true;
    }),
    note: vi.fn(),
    moved: vi.fn(),
    defer: (run) => run(),
  };
  const onSettled = vi.fn();
  const settle = accountFallbackSettlement({
    fallbacks: [next],
    skipped: [],
    host,
    onSettled,
  });
  return { host, onSettled, settle, session: () => session, retry: () => settleRetry! };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("accountFallbackSettlement", () => {
  it("restarts an untouched refused thread once on the next account", async () => {
    const test = fixture(refused());
    test.settle(failed);
    await flush();
    expect(test.host.submit).toHaveBeenCalledTimes(1);
    expect(test.session()).toMatchObject({
      harness: "codex",
      providerAccountId: "c",
      blocks: [],
    });
    expect(test.onSettled).not.toHaveBeenCalled();
    test.retry()({ status: "completed", text: "ok" });
    expect(test.onSettled).toHaveBeenCalledWith({ status: "completed", text: "ok" });
  });

  it("stops after the last account instead of looping", async () => {
    const test = fixture(refused());
    test.settle(failed);
    await flush();
    Object.assign(test.session(), { ...refused(), providerAccountId: "c", harness: "codex" });
    test.retry()(failed);
    await flush();
    expect(test.host.submit).toHaveBeenCalledTimes(1);
    expect(test.host.noteRefusal).toHaveBeenCalledTimes(2);
    expect(test.onSettled).toHaveBeenCalledWith(failed);
  });

  it.each<[string, Block]>([
    ["a tool ran", { id: "t", role: "tool", text: "edit" }],
    ["it was thinking", { id: "t", role: "reasoning", text: "plan" }],
    ["it replied", { id: "t", role: "assistant", text: "I changed the file." }],
  ])("never restarts after %s", async (_name, block) => {
    const test = fixture(refused([block]));
    test.settle(failed);
    await flush();
    expect(test.host.submit).not.toHaveBeenCalled();
    expect(test.onSettled).toHaveBeenCalledWith(failed);
  });

  it("leaves other failures and cancellations alone", async () => {
    const other = fixture({ ...refused(), usageLimit: undefined });
    other.settle(failed);
    const cancelled = fixture(refused());
    cancelled.settle({ status: "cancelled", text: "" });
    await flush();
    expect(other.host.pick).not.toHaveBeenCalled();
    expect(cancelled.host.pick).not.toHaveBeenCalled();
    expect(other.onSettled).toHaveBeenCalledTimes(1);
    expect(cancelled.onSettled).toHaveBeenCalledTimes(1);
  });
});
