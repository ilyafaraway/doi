/**
 * doi fork: subscription priority for the threads a Mono starts. The user
 * orders accounts; a thread takes the first one that is not used up, and
 * moves on only when a limit is used up or the provider says so. Unknown
 * usage and network errors never move it. Only subscription logins qualify,
 * never API-key billing.
 */
import {
  formatResetDuration,
  RATE_LIMIT_MIN_REFETCH_MS,
  RATE_LIMIT_POLL_MS,
  type ProviderRateLimits,
} from "./rateLimits";

export type PriorityProvider = "claude" | "codex";

export type PriorityEntry = { provider: PriorityProvider; accountId: string };

export const MAX_PRIORITY_ENTRIES = 12;

export function parseAccountPriority(value: unknown): PriorityEntry[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value
    .flatMap((item): PriorityEntry[] => {
      const provider = item?.provider;
      const accountId = item?.accountId;
      if (provider !== "claude" && provider !== "codex") return [];
      if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(accountId))
        return [];
      const key = priorityKey({ provider, accountId });
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ provider, accountId }];
    })
    .slice(0, MAX_PRIORITY_ENTRIES);
}

export function priorityKey(entry: PriorityEntry): string {
  return `${entry.provider}:${entry.accountId}`;
}

export type UsageVerdict =
  | { kind: "available" }
  | { kind: "exhausted"; window: "5h" | "weekly" | "monthly"; resetsAt: number | null }
  | { kind: "unknown" }
  | { kind: "signed-out" };

// Narrow on purpose: "certificate has expired" is a network error, not a
// sign-out.
const SIGNED_OUT =
  /not signed in|sign-in expired|authentication required|not authenticated/i;

export function usageVerdict(
  limits: ProviderRateLimits,
  now: number,
): UsageVerdict {
  if (
    (limits.status === "unavailable" || limits.status === "error") &&
    SIGNED_OUT.test(limits.error ?? "")
  )
    return { kind: "signed-out" };
  const windows = [
    ["5h", limits.session],
    ["weekly", limits.weekly],
    ["monthly", limits.monthly],
  ] as const;
  let spent: Extract<UsageVerdict, { kind: "exhausted" }> | undefined;
  for (const [name, window] of windows) {
    if (!window || window.usedPercent < 100) continue;
    if (window.resetsAt != null && window.resetsAt <= now) continue;
    // A failed refresh keeps the old windows; without a reset time they say
    // nothing about now.
    if (limits.status !== "ok" && window.resetsAt == null) continue;
    // The window that blocks longest is the one to report.
    if (!spent || (window.resetsAt ?? 0) > (spent.resetsAt ?? 0))
      spent = { kind: "exhausted", window: name, resetsAt: window.resetsAt };
  }
  if (spent) return spent;
  if (limits.status !== "ok") return { kind: "unknown" };
  const read = windows.some(
    ([, window]) =>
      window && (window.resetsAt == null || window.resetsAt > now),
  );
  return read ? { kind: "available" } : { kind: "unknown" };
}

/** Whether the shared reading can be trusted without asking again. */
export function usageIsFresh(limits: ProviderRateLimits, now: number): boolean {
  if (limits.status === "idle" || limits.status === "fetching") return false;
  const age = now - limits.updatedAt;
  const windows = [limits.session, limits.weekly, limits.monthly];
  if (windows.some((w) => w?.resetsAt != null && w.resetsAt <= now && w.resetsAt > limits.updatedAt))
    return false;
  // A spent window stays spent until it resets, so it is trusted longer.
  const spent = usageVerdict(limits, now).kind === "exhausted";
  return age < (spent ? RATE_LIMIT_POLL_MS : RATE_LIMIT_MIN_REFETCH_MS);
}

export type PriorityAccount = { label: string; router: boolean };

export type PriorityDeps = {
  /** Undefined once the account was removed. */
  account(entry: PriorityEntry): PriorityAccount | undefined;
  providerName(provider: PriorityProvider): string;
  providerAvailable(provider: PriorityProvider): boolean;
  /** The project's Space does not allow chats on this account. */
  spaceForbids(entry: PriorityEntry): boolean;
  /** The shared cache behind doi's usage indicators. */
  cached(entry: PriorityEntry): ProviderRateLimits;
  /** One usage read (no model request); joins one already running. */
  refresh(entry: PriorityEntry): Promise<ProviderRateLimits>;
  /** The CLI's own login is redirected to an API key by the environment. */
  apiKeyOverride(entry: PriorityEntry): Promise<boolean>;
  /** A ChatGPT login is on disk; asked only for Codex with unknown usage. */
  signedIn(entry: PriorityEntry): Promise<boolean>;
  /** Until when this account's last refusal still holds. */
  refusedUntil(entry: PriorityEntry): number | undefined;
  now(): number;
};

export type SkippedAccount = { name: string; reason: string };

export type AccountPick = {
  chosen?: {
    entry: PriorityEntry;
    name: string;
    /** False when its usage could not be read. */
    usageKnown: boolean;
  };
  skipped: SkippedAccount[];
  /**
   * The account the walk stopped at without choosing it: signed out is not
   * "used up", so the thread does not move past it.
   */
  stoppedAt?: string;
};

function resetPhrase(resetsAt: number | null | undefined, now: number): string {
  return resetsAt != null && resetsAt > now
    ? `, resets in ${formatResetDuration(resetsAt - now)}`
    : "";
}

/** Walks the list in order and reads usage only as far as it has to. */
export async function pickAccount(
  entries: readonly PriorityEntry[],
  deps: PriorityDeps,
): Promise<AccountPick> {
  const skipped: SkippedAccount[] = [];
  for (const entry of entries) {
    const account = deps.account(entry);
    const name = `${deps.providerName(entry.provider)} · ${account?.label ?? "removed account"}`;
    const skip = (reason: string) => skipped.push({ name, reason });
    if (!account) {
      skip("account was removed");
      continue;
    }
    if (!deps.providerAvailable(entry.provider)) {
      skip("provider is not available");
      continue;
    }
    if (deps.spaceForbids(entry)) {
      skip("not allowed in this project's Space");
      continue;
    }
    if (account.router) {
      skip("API billing, not a subscription");
      continue;
    }
    if (await deps.apiKeyOverride(entry)) {
      skip("an API key in the environment would bill this login");
      continue;
    }
    const refused = deps.refusedUntil(entry);
    if (refused != null && refused > deps.now()) {
      skip(`refused at its usage limit${resetPhrase(refused, deps.now())}`);
      continue;
    }
    let limits = deps.cached(entry);
    if (!usageIsFresh(limits, deps.now())) limits = await deps.refresh(entry);
    const verdict = usageVerdict(limits, deps.now());
    if (verdict.kind === "exhausted") {
      skip(`${verdict.window} limit used up${resetPhrase(verdict.resetsAt, deps.now())}`);
      continue;
    }
    // Codex with an API-key login would bill that key, so unknown usage
    // still needs a ChatGPT login on disk. Claude only reports unknown for
    // an account that has a subscription token.
    if (
      verdict.kind === "signed-out" ||
      (verdict.kind === "unknown" &&
        entry.provider === "codex" &&
        !(await deps.signedIn(entry)))
    )
      return { skipped, stoppedAt: name };
    return {
      chosen: { entry, name, usageKnown: verdict.kind === "available" },
      skipped,
    };
  }
  return { skipped };
}

/** The line shown on the thread and its card. */
export function describeAccountPick(pick: AccountPick): string {
  const skipped = pick.skipped
    .map((item) => `${item.name} (${item.reason})`)
    .join("; ");
  if (pick.stoppedAt)
    return `${pick.stoppedAt} is not signed in with a subscription, and doi moves past an account only when its limit is used up. Sign it in under Settings → Providers, or take it off the list.${skipped ? ` Skipped: ${skipped}.` : ""}`;
  if (!pick.chosen)
    return `No subscription is available for this thread. Skipped: ${skipped || "nothing in the list"}.`;
  const unknown = pick.chosen.usageKnown ? "" : " (usage unknown)";
  return `Account: ${pick.chosen.name}${unknown}.${skipped ? ` Skipped: ${skipped}.` : ""}`;
}

/**
 * A launch that named its provider stays with it, also after a restart, so
 * the note on the thread carries that.
 */
export function keptToNote(provider: PriorityProvider): string {
  return `Kept to ${provider === "claude" ? "Claude Code" : "Codex"} accounts, as the launch asked.`;
}

export function keptToProvider(note: string): PriorityProvider | undefined {
  const name = /Kept to (Claude Code|Codex) accounts/.exec(note)?.[1];
  return name ? (name === "Codex" ? "codex" : "claude") : undefined;
}
