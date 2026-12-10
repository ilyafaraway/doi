/**
 * doi fork: connects the subscription priority to doi's accounts and shared
 * usage cache, and says which threads it looks after.
 */
import { invoke } from "@tauri-apps/api/core";
import {
  pickAccount,
  priorityKey,
  type AccountPick,
  type PriorityDeps,
  type PriorityEntry,
} from "../../providers/model/accountPriority";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccounts,
} from "../../providers/model/providerAccounts";
import {
  getCachedRateLimits,
  refreshRateLimits,
} from "../../providers/model/rateLimitsCache";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import type { Session } from "../../sessions/model/session";
import { spaceProviderBlock } from "../../spaces/model/spaceProviders";
import { findMono, listMonos, monoForSession, type Mono } from "./mono";

/**
 * The priority that applies to threads started from `sessionId`: a Mono's
 * chat, or a thread that Mono started (its PM starting executors).
 */
export function accountPriorityFor(
  sessionId: string,
  habitMonoId?: string,
): PriorityEntry[] | undefined {
  let mono: Mono | undefined =
    monoForSession(sessionId) ?? findMono(habitMonoId ?? "");
  if (!mono && sessionId.startsWith("app-")) {
    const origin = sessionId.replace(/^(app-)+/, "");
    mono = listMonos().find(
      (entry) => entry.sessionId && origin.startsWith(`${entry.sessionId}-`),
    );
  }
  return mono?.accountPriority?.length ? mono.accountPriority : undefined;
}

/** Refusals seen this run; kept apart so the usage indicators stay factual. */
const refusals = new Map<string, number>();
// A refusal may be for one model's own limit, and some carry no reset or a
// past one: hold it briefly, then let the usage reading decide.
const REFUSAL_MIN_MS = 5 * 60_000;
const REFUSAL_MAX_MS = 15 * 60_000;

export function noteAccountRefusal(
  entry: PriorityEntry,
  resetsAt: number | undefined,
  now = Date.now(),
): void {
  refusals.set(
    priorityKey(entry),
    Math.min(
      now + REFUSAL_MAX_MS,
      Math.max(now + REFUSAL_MIN_MS, resetsAt ?? Infinity),
    ),
  );
}

export function clearAccountRefusals(): void {
  refusals.clear();
}

export function accountName(entry: PriorityEntry): string {
  return `${deps.providerName(entry.provider)} · ${deps.account(entry)?.label ?? "removed account"}`;
}

const deps: Omit<PriorityDeps, "spaceForbids"> = {
  account(entry) {
    const found = providerAccounts(entry.provider).find(
      (account) => account.id === entry.accountId,
    );
    return found && { label: found.label, router: found.mode === "router" };
  },
  providerName: (provider) => (provider === "claude" ? "Claude Code" : "Codex"),
  providerAvailable: isHarnessAvailable,
  cached: (entry) => getCachedRateLimits(entry.provider, entry.accountId),
  refresh: (entry) => refreshRateLimits(entry.provider, entry.accountId),
  async apiKeyOverride(entry) {
    // Named profiles have API variables stripped when their CLI starts.
    if (entry.accountId !== DEFAULT_PROVIDER_ACCOUNT_ID) return false;
    try {
      return await invoke<boolean>("provider_default_login_overridden", {
        provider: entry.provider,
      });
    } catch {
      return true;
    }
  },
  async signedIn(entry) {
    try {
      return !!(await invoke("provider_account_identity", {
        provider: entry.provider,
        accountId: entry.accountId,
      }));
    } catch {
      return false;
    }
  },
  refusedUntil: (entry) => refusals.get(priorityKey(entry)),
  now: () => Date.now(),
};

export function pickMonoAccount(
  entries: readonly PriorityEntry[],
  project: string,
): Promise<AccountPick> {
  return pickAccount(entries, {
    ...deps,
    spaceForbids: (entry) =>
      !!spaceProviderBlock(project, entry.provider, entry.accountId),
  });
}

/**
 * The priority looking after this thread, or undefined. Only a thread it
 * routed (it carries the account note) and that still runs on a listed
 * account: a pick of another account by hand takes it out.
 */
export function pooledPriority(
  session: Session,
  habitMonoId?: string,
): PriorityEntry[] | undefined {
  if (
    !session.id.startsWith("app-") ||
    session.orchestrationLeadId ||
    session.inboxAsk ||
    !session.blocks.some((block) => block.notice === "account")
  )
    return undefined;
  const priority = accountPriorityFor(session.id, habitMonoId);
  return priority?.some(
    (entry) =>
      entry.provider === session.harness &&
      entry.accountId === session.providerAccountId,
  )
    ? priority
    : undefined;
}
