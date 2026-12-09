/**
 * doi fork: when a Mono's new thread is refused at its usage limit before it
 * did anything, restart it on the next subscription. One account at a time,
 * each at most once; a turn that did any work is never restarted.
 */
import type { ControlOutcome } from "../../features/orchestration/model/orchestration";
import {
  describeAccountPick,
  type AccountPick,
  type PriorityEntry,
  type SkippedAccount,
} from "../../features/providers/model/accountPriority";
import { refusedBeforeWork } from "../../features/monos/model/monoAccountRoute";
import {
  mergeModelSettings,
  preferredModelId,
  resolveModel,
} from "../../features/sessions/model/models";
import {
  formatSessionTitle,
  sessionDisplayTitle,
  type Session,
} from "../../features/sessions/model/session";

export const REFUSED_REASON = "refused at its usage limit before doing any work";

/** The same empty thread, pointed at another account. */
export function onAccount(session: Session, entry: PriorityEntry): Session {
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
    providerSessionId: undefined,
    pendingSwitch: undefined,
    context: undefined,
    usageLimit: undefined,
    queueStatus: undefined,
    blocks: [],
  };
}

export type AccountFallbackHost = {
  getSession(): Session | undefined;
  replaceSession(next: Session): void;
  accountName(entry: PriorityEntry): string;
  noteRefusal(entry: PriorityEntry, resetsAt: number | undefined): void;
  pick(entries: readonly PriorityEntry[]): Promise<AccountPick>;
  forget(session: Session): Promise<void>;
  /** Sends the launch prompt again; false when the workspace refused it. */
  submit(settle: (outcome: ControlOutcome) => void): Promise<boolean>;
  note(text: string): void;
  moved(session: Session, note: string): void;
  /** Lets the finished turn render before it is judged. */
  defer(run: () => void): void;
};

export function accountFallbackSettlement(options: {
  fallbacks: readonly PriorityEntry[];
  skipped: readonly SkippedAccount[];
  host: AccountFallbackHost;
  onSettled?: (outcome: ControlOutcome) => void;
}): (outcome: ControlOutcome) => void {
  const { host } = options;
  let fallbacks = options.fallbacks;
  const skipped = [...options.skipped];
  const done = (outcome: ControlOutcome) => options.onSettled?.(outcome);

  const recover = async (outcome: ControlOutcome) => {
    const refused = host.getSession();
    if (!refused?.providerAccountId || !refusedBeforeWork(refused))
      return done(outcome);
    const provider = refused.harness;
    if (provider !== "claude" && provider !== "codex") return done(outcome);
    const entry = { provider, accountId: refused.providerAccountId };
    host.noteRefusal(entry, refused.usageLimit?.resetsAt);
    if (!fallbacks.length) return done(outcome);
    skipped.push({ name: host.accountName(entry), reason: REFUSED_REASON });
    const pick = await host.pick(fallbacks);
    skipped.push(...pick.skipped);
    const note = describeAccountPick({ ...pick, skipped: [...skipped] });
    // The user may have taken the thread over while usage was being read.
    const current = host.getSession();
    if (!current || !refusedBeforeWork(current)) return done(outcome);
    if (!pick.chosen) {
      host.note(note);
      return done(outcome);
    }
    fallbacks = pick.rest;
    await host.forget(current);
    const latest = host.getSession();
    if (!latest || !refusedBeforeWork(latest)) return done(outcome);
    const next = onAccount(latest, pick.chosen.entry);
    host.replaceSession(next);
    if (!(await host.submit(settle))) {
      host.replaceSession(latest);
      return done(outcome);
    }
    host.note(note);
    host.moved(host.getSession() ?? next, note);
  };

  const settle = (outcome: ControlOutcome) => {
    if (outcome.status === "cancelled" || !host.getSession()?.usageLimit)
      return done(outcome);
    host.defer(() => {
      void recover(outcome).catch(() => done(outcome));
    });
  };
  return settle;
}
