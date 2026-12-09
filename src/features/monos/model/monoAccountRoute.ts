/**
 * doi fork: connects the subscription priority to doi's accounts and shared
 * usage cache, and decides when a refused thread may move to the next one.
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
import { usageLimitFromError } from "../../sessions/model/usageLimit";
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
const UNKNOWN_RESET_MS = 15 * 60_000;

export function noteAccountRefusal(
  entry: PriorityEntry,
  resetsAt: number | undefined,
  now = Date.now(),
): void {
  refusals.set(priorityKey(entry), resetsAt ?? now + UNKNOWN_RESET_MS);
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

const REFUSAL_REPLY_MAX = 300;
// "You've hit your session limit", "5-hour limit reached".
const REFUSAL_REPLY =
  /hit your [\w -]{0,20}limit|(?:usage |5-hour |session |weekly )limit reached/i;

/**
 * True only when the provider turned the first turn down at its usage limit
 * and nothing happened: no tool, no thinking, no reply of its own, nothing
 * waiting to be sent. Anything else is left for the user to resume.
 */
export function refusedBeforeWork(session: Session): boolean {
  if (!session.usageLimit || session.busy || session.queuedMessages?.length)
    return false;
  if (session.blocks.filter((block) => block.role === "user").length !== 1)
    return false;
  return session.blocks.every((block) => {
    if (block.role === "user" || block.role === "system") return true;
    if (block.role !== "assistant") return false;
    // Claude writes the refusal itself as a short reply.
    const text = block.text.trim();
    return (
      !text ||
      (text.length <= REFUSAL_REPLY_MAX &&
        (!!usageLimitFromError(text) || REFUSAL_REPLY.test(text)))
    );
  });
}
