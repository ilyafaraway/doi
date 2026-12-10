// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  CONTINUE_ON_ACCOUNT,
  continuationPrompt,
  takeOverRefusedTurn,
  type PoolHost,
  type PoolTurn,
} from "./accountPool";
import { MONO_RESULT_CONTRACT } from "../../features/monos/model/monoSessionCompletion";
import {
  newSession,
  type Block,
  type Session,
} from "../../features/sessions/model/session";
import {
  keptToNote,
  priorityKey,
  type AccountPick,
  type PriorityEntry,
} from "../../features/providers/model/accountPriority";

const A: PriorityEntry = { provider: "claude", accountId: "a" };
const B: PriorityEntry = { provider: "claude", accountId: "b" };
const C: PriorityEntry = { provider: "codex", accountId: "c" };
const priority = [A, B, C];
const failed = { status: "failed" as const, text: "", error: "limit" };

const user: Block = {
  id: "u",
  role: "user",
  text: `Ship the fix${MONO_RESULT_CONTRACT}`,
};
const refusal: Block = {
  id: "r",
  role: "assistant",
  text: "You've hit your session limit · resets 3pm",
};
const work: Block[] = [
  {
    id: "t1",
    role: "tool",
    text: "Bash",
    tool: { status: "completed", title: "git commit -m fix" },
  },
  {
    id: "t2",
    role: "tool",
    text: "Bash",
    tool: { status: "running", title: "gh pr create" },
  },
];

function thread(blocks: Block[], extra: Partial<Session> = {}): Session {
  return {
    ...newSession("claude", "/tmp/project"),
    providerAccountId: "a",
    providerSessionId: "native",
    usageLimit: {},
    blocks: [
      ...blocks,
      { id: "n", role: "system", text: "Account: a.", notice: "account" },
    ],
    ...extra,
  };
}

function fixture(initial: Session, chosen: PriorityEntry | null = B) {
  let session = initial;
  const proceeded: PoolTurn[] = [];
  const host: PoolHost = {
    getSession: () => session,
    replaceSession: (next) => (session = next),
    accountName: (entry) => entry.accountId,
    noteRefusal: vi.fn(),
    pick: vi.fn(
      async (): Promise<AccountPick> =>
        chosen
          ? {
              chosen: {
                entry: chosen,
                name: chosen.accountId,
                usageKnown: true,
              },
              skipped: [],
            }
          : { skipped: [] },
    ),
    forget: vi.fn(async () => {}),
    carry: vi.fn(async () => {}),
    resend: vi.fn(async () => true),
    proceed: vi.fn(async (turn) => {
      proceeded.push(turn);
      return true;
    }),
    releaseQueue: vi.fn(),
    note: vi.fn(),
    moved: vi.fn(),
  };
  const done = vi.fn();
  const run = async (tried: string[] = [], outcome = failed) => {
    const taken = takeOverRefusedTurn({
      host,
      priority,
      tried,
      outcome,
      done,
      defer: (task) => task(),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return taken;
  };
  return { host, done, run, proceeded, session: () => session };
}

describe("takeOverRefusedTurn", () => {
  it("sends an untouched first turn again on the next account", async () => {
    const test = fixture(thread([user, refusal]));
    expect(await test.run()).toBe(true);
    expect(test.host.resend).toHaveBeenCalledWith([priorityKey(A)]);
    expect(test.host.proceed).not.toHaveBeenCalled();
    expect(test.session()).toMatchObject({
      providerAccountId: "b",
      providerSessionId: undefined,
      blocks: [],
    });
    expect(test.done).not.toHaveBeenCalled();
  });

  it("keeps the conversation and never replays a turn that did work", async () => {
    const test = fixture(thread([user, ...work, refusal]));
    await test.run();
    expect(test.host.resend).not.toHaveBeenCalled();
    expect(test.host.carry).toHaveBeenCalledWith(expect.anything(), "b");
    expect(test.host.forget).not.toHaveBeenCalled();
    expect(test.session()).toMatchObject({
      providerAccountId: "b",
      providerSessionId: "native",
    });
    expect(test.session().blocks).toHaveLength(5);
    expect(test.proceeded[0].text).toBe(CONTINUE_ON_ACCOUNT);
    expect(test.proceeded[0].sendText).toContain("never repeat one that succeeded");
    expect(test.proceeded[0].sendText).not.toContain("<actions_already_taken>");
    expect(test.host.releaseQueue).toHaveBeenCalled();
  });

  it("hands another provider the record of what was done", async () => {
    const test = fixture(thread([user, ...work, refusal]), C);
    await test.run();
    expect(test.host.carry).not.toHaveBeenCalled();
    expect(test.host.forget).toHaveBeenCalled();
    expect(test.session()).toMatchObject({
      harness: "codex",
      providerSessionId: undefined,
    });
    const sent = test.proceeded[0].sendText!;
    expect(sent).toContain("Ship the fix");
    expect(sent).toContain("- [done] git commit -m fix");
    expect(sent).toContain("- [unfinished, result unknown] gh pr create");
    expect(sent.endsWith(MONO_RESULT_CONTRACT)).toBe(true);
  });

  it("falls back to the record when the conversation can't be copied", async () => {
    const test = fixture(thread([user, ...work]));
    vi.mocked(test.host.carry).mockRejectedValue(new Error("no transcript"));
    await test.run();
    expect(test.session().providerSessionId).toBeUndefined();
    expect(test.proceeded[0].sendText).toContain("<original_task>");
  });

  it("does not return to accounts already refused, and stops at the end", async () => {
    const test = fixture(thread([user, ...work]), null);
    await test.run([priorityKey(B)]);
    expect(test.host.pick).toHaveBeenCalledWith([C]);
    expect(test.host.proceed).not.toHaveBeenCalled();
    expect(test.session().usageLimit).toBeDefined();
    expect(test.done).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        error: expect.stringContaining("No subscription is available"),
      }),
    );
  });

  it("stays with the provider the launch asked for", async () => {
    const session = thread([user, ...work]);
    session.blocks[session.blocks.length - 1].text = keptToNote("claude");
    const test = fixture(session);
    await test.run();
    expect(test.host.pick).toHaveBeenCalledWith([B]);
  });

  it("leaves network errors, cancellations and other threads alone", async () => {
    const network = fixture(thread([user], { usageLimit: undefined }));
    expect(await network.run()).toBe(false);
    const cancelled = fixture(thread([user]));
    expect(
      await cancelled.run([], { status: "cancelled" as never, text: "", error: "" }),
    ).toBe(false);
    expect(
      takeOverRefusedTurn({
        host: fixture(thread([user])).host,
        priority: undefined,
        tried: [],
        outcome: failed,
        done: vi.fn(),
        defer: (task) => task(),
      }),
    ).toBe(false);
    expect(network.host.pick).not.toHaveBeenCalled();
    expect(cancelled.host.pick).not.toHaveBeenCalled();
  });

  it("gives up if the user took the thread over meanwhile", async () => {
    const test = fixture(thread([user, ...work]));
    vi.mocked(test.host.pick).mockImplementation(async () => {
      test.host.replaceSession({ ...test.session(), busy: true });
      return {
        chosen: { entry: B, name: "b", usageKnown: true },
        skipped: [],
      };
    });
    await test.run();
    expect(test.host.proceed).not.toHaveBeenCalled();
    expect(test.done).toHaveBeenCalledWith(failed);
  });
});

describe("continuationPrompt", () => {
  it("does not treat earlier continuations as requests", () => {
    const prompt = continuationPrompt(
      thread([user, { id: "c", role: "user", text: CONTINUE_ON_ACCOUNT }]),
      false,
    );
    expect(prompt).not.toContain("<later_requests>");
  });
});
