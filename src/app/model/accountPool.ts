/**
 * doi fork: when the provider says a pooled thread's limit is used up, the
 * same thread carries on with the next subscription.
 *
 * A first turn that did nothing is simply sent again. Anything else is never
 * replayed: the agent is asked to continue, with the native conversation
 * carried over (same provider) or a record of what was already done (another
 * provider). Network and other errors do not come here.
 */
import type { ControlOutcome } from "../../features/orchestration/model/orchestration";
import {
  describeAccountPick,
  keptToNote,
  keptToProvider,
  priorityKey,
  type AccountPick,
  type PriorityEntry,
} from "../../features/providers/model/accountPriority";
import {
  MONO_RESULT_CONTRACT,
  withMonoResultContract,
} from "../../features/monos/model/monoSessionCompletion";
import {
  mergeModelSettings,
  preferredModelId,
  resolveModel,
} from "../../features/sessions/model/models";
import { operatorEnabledInThread } from "../../features/sessions/model/operatorCommand";
import {
  formatSessionTitle,
  sessionDisplayTitle,
  type Block,
  type Session,
} from "../../features/sessions/model/session";
import { usageLimitFromError } from "../../features/sessions/model/usageLimit";
import { limitSection } from "../../shared/lib/jsonText";

/** What the thread shows where doi asked the agent to carry on. */
export const CONTINUE_ON_ACCOUNT =
  "Continue — the previous account's usage limit ran out.";

const REFUSED_REASON = "usage limit used up";
const REFUSAL_REPLY_MAX = 300;
// "You've hit your session limit", "5-hour limit reached".
const REFUSAL_REPLY =
  /hit your [\w -]{0,20}limit|(?:usage |5-hour |session |weekly )limit reached/i;

function isRefusalReply(block: Block): boolean {
  const text = block.text.trim();
  return (
    !text ||
    (text.length <= REFUSAL_REPLY_MAX &&
      (!!usageLimitFromError(text) || REFUSAL_REPLY.test(text)))
  );
}

/**
 * True when the provider turned the first turn down and nothing happened: no
 * tool, no thinking, no reply of its own, nothing waiting to be sent.
 */
export function refusedBeforeWork(session: Session): boolean {
  if (!session.usageLimit || session.busy || session.queuedMessages?.length)
    return false;
  if (session.blocks.filter((block) => block.role === "user").length !== 1)
    return false;
  return session.blocks.every(
    (block) =>
      block.role === "user" ||
      block.role === "system" ||
      // Claude writes the refusal itself as a short reply.
      (block.role === "assistant" && isRefusalReply(block)),
  );
}

const TASK_MAX = 30_000;
const REQUEST_MAX = 4_000;
const ACTION_MAX = 300;
const ACTIONS_KEPT = 80;
const REPLY_MAX = 2_000;

function actionLine(block: Block): string {
  const status = block.tool?.status ?? "";
  const state = /^(completed|success)$/.test(status)
    ? "done"
    : /fail|error|denied|cancel/.test(status)
      ? "failed"
      : "unfinished, result unknown";
  const what =
    block.tool?.preview?.title || block.tool?.title || block.text || "tool";
  return `- [${state}] ${limitSection(what.replace(/\s+/g, " "), ACTION_MAX)}`;
}

/**
 * What the next account is told. With the native conversation carried over it
 * only needs the warning and the latest request; otherwise it also gets what
 * doi recorded of the thread.
 */
export function continuationPrompt(
  session: Session,
  contextKept: boolean,
): string {
  const requests = session.blocks.filter(
    (block) =>
      block.role === "user" &&
      !block.draft &&
      block.text !== CONTINUE_ON_ACCOUNT,
  );
  const first = requests[0]?.text ?? "";
  const last = requests[requests.length - 1]?.text ?? "";
  const section = (name: string, text: string) =>
    text ? `<${name}>\n${text}\n</${name}>` : "";
  const parts = [
    "The previous account hit its usage limit, so this thread now runs on another subscription. Carry on with the same task; do not start over. Some actions of the interrupted turn may already be done: check their results (files, git, anything external) before running something again, and never repeat one that succeeded. If the latest request below was not started yet, do it now.",
  ];
  if (contextKept) {
    parts.push(section("latest_request", limitSection(last, REQUEST_MAX)));
  } else {
    const actions = session.blocks
      .filter((block) => block.role === "tool")
      .slice(-ACTIONS_KEPT)
      .map(actionLine)
      .join("\n");
    const replies = session.blocks
      .filter((block) => block.role === "assistant" && !isRefusalReply(block))
      .slice(-3)
      .map((block) => limitSection(block.text.trim(), REPLY_MAX))
      .join("\n\n");
    parts.push(
      "You do not have the earlier conversation. This is what doi recorded of it.",
      section("original_task", limitSection(first, TASK_MAX)),
      section(
        "later_requests",
        requests
          .slice(1)
          .map((block) => limitSection(block.text, REQUEST_MAX))
          .join("\n\n"),
      ),
      section("actions_already_taken", actions),
      section("latest_replies", replies),
    );
  }
  const prompt = parts.filter(Boolean).join("\n\n");
  // The Mono reads only this block, so it must survive the rewrite.
  return first.includes(MONO_RESULT_CONTRACT.trim())
    ? withMonoResultContract(prompt)
    : prompt;
}

/** The same thread pointed at another account. */
export function onAccount(
  session: Session,
  entry: PriorityEntry,
  contextKept: boolean,
): Session {
  const same = session.harness === entry.provider;
  const model = same
    ? session.model
    : resolveModel(entry.provider, preferredModelId(entry.provider)).id;
  return {
    ...session,
    harness: entry.provider,
    model,
    modelSettings: same
      ? session.modelSettings
      : mergeModelSettings(resolveModel(entry.provider, model), {}),
    title: same
      ? session.title
      : formatSessionTitle(
          entry.provider,
          sessionDisplayTitle(session.title, session.harness),
        ),
    providerAccountId: entry.accountId,
    providerSessionId: contextKept ? session.providerSessionId : undefined,
    context: contextKept ? session.context : undefined,
    pendingSwitch: undefined,
    usageLimit: undefined,
  };
}

export type PoolTurn = {
  text: string;
  /** What the agent receives when it differs from what the thread shows. */
  sendText?: string;
  /** Accounts already refused in this chain of continuations. */
  tried: string[];
};

export type PoolHost = {
  getSession(): Session | undefined;
  replaceSession(next: Session): void;
  accountName(entry: PriorityEntry): string;
  noteRefusal(entry: PriorityEntry, resetsAt: number | undefined): void;
  pick(entries: PriorityEntry[]): Promise<AccountPick>;
  /** Ends the old account's process. */
  forget(session: Session): Promise<void>;
  /** Copies the native conversation to the other account; throws if it can't. */
  carry(session: Session, toAccountId: string): Promise<void>;
  /** The first turn again, unchanged. */
  resend(tried: string[]): Promise<boolean>;
  /** Asks the agent to carry on. */
  proceed(turn: PoolTurn): Promise<boolean>;
  /** Lets messages queued behind the limit go out again. */
  releaseQueue(): void;
  note(text: string): void;
  moved(session: Session, note: string): void;
};

async function moveOn(
  host: PoolHost,
  priority: PriorityEntry[],
  tried: string[],
  outcome: ControlOutcome,
  done: (outcome: ControlOutcome) => void,
): Promise<void> {
  const refused = host.getSession();
  if (!refused?.usageLimit || refused.busy) return done(outcome);
  const entry = priority.find(
    (item) =>
      item.provider === refused.harness &&
      item.accountId === refused.providerAccountId,
  );
  if (!entry) return done(outcome);
  host.noteRefusal(entry, refused.usageLimit.resetsAt);
  const nowTried = [...tried, priorityKey(entry)];

  const earlier =
    refused.blocks.find((block) => block.notice === "account")?.text ?? "";
  const kept = keptToProvider(earlier);
  const candidates = priority.filter(
    (item) =>
      !nowTried.includes(priorityKey(item)) &&
      (!kept || item.provider === kept),
  );
  const pick = await host.pick(candidates);
  const note = [
    describeAccountPick({
      ...pick,
      skipped: [
        { name: host.accountName(entry), reason: REFUSED_REASON },
        ...pick.skipped,
      ],
    }),
    ...(kept ? [keptToNote(kept)] : []),
  ].join(" ");

  // The user may have taken the thread over while usage was being read.
  const stillRefused = () => {
    const current = host.getSession();
    return current?.usageLimit &&
      !current.busy &&
      current.providerAccountId === entry.accountId &&
      current.harness === entry.provider
      ? current
      : undefined;
  };
  let current = stillRefused();
  if (!current) return done(outcome);
  if (!pick.chosen) {
    host.note(note);
    return done({
      ...outcome,
      error: [outcome.error, note].filter(Boolean).join(" "),
    });
  }
  const target = pick.chosen.entry;
  const fresh = refusedBeforeWork(current);

  let contextKept = false;
  if (
    !fresh &&
    current.providerSessionId &&
    current.harness === target.provider
  ) {
    try {
      await host.carry(current, target.accountId);
      contextKept = true;
    } catch (error) {
      console.warn("Could not carry the conversation to the account", error);
    }
  }
  if (!contextKept) await host.forget(current);
  current = stillRefused();
  if (!current) return done(outcome);

  const moved = onAccount(current, target, contextKept);
  host.replaceSession(
    fresh ? { ...moved, blocks: [], queueStatus: undefined } : moved,
  );
  let accepted: boolean;
  if (fresh) {
    accepted = await host.resend(nowTried);
  } else {
    const operator = !contextKept && operatorEnabledInThread(current.blocks);
    accepted = await host.proceed({
      // A new provider session needs the app CLI instructions again.
      text: operator ? `/operator ${CONTINUE_ON_ACCOUNT}` : CONTINUE_ON_ACCOUNT,
      sendText: continuationPrompt(current, contextKept),
      tried: nowTried,
    });
  }
  if (!accepted) {
    // Back to the refused thread, with its usual usage-limit notice.
    host.replaceSession(current);
    return done(outcome);
  }
  host.note(note);
  if (!fresh) host.releaseQueue();
  host.moved(host.getSession() ?? moved, note);
}

/**
 * Called as a turn settles. True means the pool is carrying the thread on and
 * will report the final outcome itself.
 */
export function takeOverRefusedTurn(input: {
  host: PoolHost;
  priority: PriorityEntry[] | undefined;
  tried: string[];
  outcome: ControlOutcome;
  done: (outcome: ControlOutcome) => void;
  /** Lets the finished turn render before it is judged. */
  defer: (run: () => void) => void;
}): boolean {
  const { host, priority, tried, outcome, done } = input;
  if (
    !priority ||
    outcome.status === "cancelled" ||
    !host.getSession()?.usageLimit
  )
    return false;
  input.defer(() => {
    void moveOn(host, priority, tried, outcome, done).catch((error) => {
      console.error("Could not move the thread to another account", error);
      done(outcome);
    });
  });
  return true;
}
