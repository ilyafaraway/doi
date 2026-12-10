/**
 * doi fork: when a subscription runs out, a thread in a space continues on
 * another one its space allows: first another account of the same agent (the
 * conversation is carried over whole), then the other agent with a summary.
 * Never outside the space, and never changing any folder's settings.
 */
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import {
  providerAccountExists,
  providerAccounts,
  sameProviderAccountId,
  supportsAccountProfiles,
  type ProfileAccountProvider,
  type ProviderAccount,
} from "../../providers/model/providerAccounts";
import type { ProviderRateLimits } from "../../providers/model/rateLimits";
import type { Session } from "../../sessions/model/session";
import { spaceForRun, spaceProviderBlock } from "./spaceProviders";

export type Subscription = {
  provider: ProfileAccountProvider;
  accountId: string;
};

/** A limit with no known reset is not retried for this long. */
const UNKNOWN_RESET_MS = 30 * 60_000;
const MIN_REST_MS = 5 * 60_000;

const spent = new Map<string, number>();
const keyOf = ({ provider, accountId }: Subscription) =>
  `${provider}:${accountId}`;

/** Remembers an empty subscription, so threads do not bounce back to it. */
export function markSpent(
  subscription: Subscription,
  resetsAt: number | undefined | null,
  now = Date.now(),
): void {
  spent.set(
    keyOf(subscription),
    resetsAt == null
      ? now + UNKNOWN_RESET_MS
      : Math.max(resetsAt, now + MIN_REST_MS),
  );
}

/** Until when a subscription counts as empty; 0 when it does not. */
export function spentUntil(subscription: Subscription): number {
  return spent.get(keyOf(subscription)) ?? 0;
}

export function isSpent(
  subscription: Subscription,
  now = Date.now(),
): boolean {
  return (spent.get(keyOf(subscription)) ?? 0) > now;
}

export function forgetSpent(): void {
  spent.clear();
}

type Thread = Pick<Session, "id" | "cwd" | "harness" | "providerAccountId">;

/** Every other subscription the thread's space allows, best first. */
export function subscriptionCandidates(thread: Thread): Subscription[] {
  const own = thread.harness;
  if (!supportsAccountProfiles(own)) return [];
  const { space } = spaceForRun(thread.cwd, thread.id);
  if (!space) return [];
  const other: ProfileAccountProvider = own === "claude" ? "codex" : "claude";
  return [own, other].flatMap((provider) => {
    if (provider !== own && !isHarnessAvailable(provider)) return [];
    const preferred = space.accounts?.[provider];
    return providerAccounts(provider)
      .map((account) => account.id)
      .sort((a, b) => Number(b === preferred) - Number(a === preferred))
      .filter(
        (accountId) =>
          !(
            provider === own &&
            sameProviderAccountId(thread.providerAccountId, accountId)
          ) &&
          !spaceProviderBlock(thread.cwd, provider, accountId, thread.id),
      )
      .map((accountId) => ({ provider, accountId }));
  });
}

function full(limits: ProviderRateLimits): number | null | undefined {
  const windows = [limits.session, limits.weekly, limits.monthly].filter(
    (window) => window && window.usedPercent >= 100,
  );
  if (!windows.length) return undefined;
  return Math.max(...windows.map((window) => window?.resetsAt ?? 0)) || null;
}

/**
 * The subscription to continue on: the first candidate that is signed in and
 * has quota left. `fetchLimits` asks the provider.
 */
export async function nextSubscription(
  thread: Thread,
  fetchLimits: (subscription: Subscription) => Promise<ProviderRateLimits>,
): Promise<Subscription | undefined> {
  for (const candidate of subscriptionCandidates(thread)) {
    const { provider, accountId } = candidate;
    if (isSpent(candidate) || !providerAccountExists(provider, accountId))
      continue;
    const account: ProviderAccount | undefined = providerAccounts(
      provider,
    ).find((entry) => entry.id === accountId);
    // An API router has no plan limits to ask about.
    if (account?.mode === "router") return candidate;
    const limits = await fetchLimits(candidate).catch(() => undefined);
    // Not signed in.
    if (limits?.status === "unavailable") continue;
    const reset = limits ? full(limits) : undefined;
    if (reset !== undefined) {
      markSpent(candidate, reset);
      continue;
    }
    return candidate;
  }
  return undefined;
}
