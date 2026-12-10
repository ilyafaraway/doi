/**
 * doi fork: connects the subscription priority to doi's accounts and shared
 * usage cache, and says which threads it looks after. One order serves every
 * Mono; each Space still decides which of its accounts are allowed.
 */
import { invoke } from "@tauri-apps/api/core";
import {
  parseAccountPriority,
  pickAccount,
  priorityKey,
  usageVerdict,
  type AccountPick,
  type PriorityDeps,
  type PriorityEntry,
  type PriorityProvider,
  type UsageVerdict,
} from "../../providers/model/accountPriority";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccountLabel,
  providerAccounts,
  sameProviderAccountId,
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import {
  getCachedRateLimits,
  refreshRateLimits,
} from "../../providers/model/rateLimitsCache";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import {
  HARNESS_TITLE,
  type AccountRoute,
  type Session,
} from "../../sessions/model/session";
import { spaceProviderBlock } from "../../spaces/model/spaceProviders";
import { spentUntil } from "../../spaces/model/autoSwitch";
import { findMono, listMonos, monoForSession, type Mono } from "./mono";

/** Where the one order for every Mono's threads is kept. */
const ORDER_KEY = "doi.monoAccountPriority.v1";
const ORDER_EVENT = "doi-mono-account-priority-changed";

/**
 * The owner's preference, matched by account label: personal Claude first,
 * then the work Claude, then Codex. Other accounts follow in list order so a
 * Space that allows only them still gets one.
 */
const PREFERRED: readonly [PriorityProvider, string][] = [
  ["claude", "im"],
  ["claude", "eg"],
  ["codex", "im"],
];

export type SubscriptionAccount = PriorityEntry & { label: string };

/** Every Claude Code and Codex login doi knows; API routers are left out. */
export function subscriptionAccounts(): SubscriptionAccount[] {
  return (["claude", "codex"] as const).flatMap((provider) =>
    providerAccounts(provider)
      .filter((account) => account.mode !== "router")
      .map((account) => ({
        provider,
        accountId: account.id,
        label: account.label,
      })),
  );
}

/** The order used until the user saves one. */
export function defaultAccountPriority(): PriorityEntry[] {
  const rank = (entry: SubscriptionAccount) => {
    const at = PREFERRED.findIndex(
      ([provider, label]) =>
        provider === entry.provider &&
        label === entry.label.trim().toLowerCase(),
    );
    return at < 0 ? PREFERRED.length : at;
  };
  return subscriptionAccounts()
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => rank(a.entry) - rank(b.entry) || a.index - b.index)
    .map(({ entry }) => ({
      provider: entry.provider,
      accountId: entry.accountId,
    }));
}

/** The saved order; undefined until the user changes it. Empty means off. */
export function savedAccountPriority(): PriorityEntry[] | undefined {
  try {
    const raw = localStorage.getItem(ORDER_KEY);
    return raw == null ? undefined : parseAccountPriority(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/** The one order every Mono's threads follow; empty when it is off. */
export function monoAccountPriority(): PriorityEntry[] {
  const known = new Set(subscriptionAccounts().map(priorityKey));
  return (savedAccountPriority() ?? defaultAccountPriority()).filter((entry) =>
    known.has(priorityKey(entry)),
  );
}

/** Undefined goes back to the default order. */
export function saveMonoAccountPriority(
  entries: PriorityEntry[] | undefined,
): void {
  if (entries) localStorage.setItem(ORDER_KEY, JSON.stringify(entries));
  else localStorage.removeItem(ORDER_KEY);
  window.dispatchEvent(new Event(ORDER_EVENT));
}

export function subscribeMonoAccountPriority(listener: () => void): () => void {
  const storage = (event: StorageEvent) => {
    if (event.key === ORDER_KEY) listener();
  };
  window.addEventListener(ORDER_EVENT, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(ORDER_EVENT, listener);
    window.removeEventListener("storage", storage);
  };
}

/** The Mono whose work `sessionId` is: its chat, a habit run or a thread. */
function monoBehind(sessionId: string, habitMonoId?: string): Mono | undefined {
  const mono = monoForSession(sessionId) ?? findMono(habitMonoId ?? "");
  if (mono || !sessionId.startsWith("app-")) return mono;
  const origin = sessionId.replace(/^(app-)+/, "");
  return listMonos().find(
    (entry) => entry.sessionId && origin.startsWith(`${entry.sessionId}-`),
  );
}

/**
 * The order that applies to threads started from `sessionId` (a Mono's chat,
 * or a thread that Mono started, like its PM starting executors). With a
 * project, only what its Space allows: an order that leaves that Space
 * nothing falls back to the project's own account.
 */
export function accountPriorityFor(
  sessionId: string,
  habitMonoId?: string,
  project?: string,
): PriorityEntry[] | undefined {
  if (!monoBehind(sessionId, habitMonoId)) return undefined;
  const priority = monoAccountPriority().filter(
    (entry) =>
      project === undefined ||
      !spaceProviderBlock(project, entry.provider, entry.accountId),
  );
  return priority.length ? priority : undefined;
}

/** The latest account notice on the thread. */
export function accountRouteOf(session: Session): AccountRoute | undefined {
  for (let at = session.blocks.length - 1; at >= 0; at--) {
    const block = session.blocks[at];
    if (block.notice === "account") return block.accountRoute;
  }
  return undefined;
}

/**
 * A thread a Mono put on a named account: doi never moves it to another
 * subscription, not even when its limit runs out.
 */
export function accountPinned(session: Session): boolean {
  const route = accountRouteOf(session);
  return (
    !!route?.pinned &&
    route.provider === session.harness &&
    sameProviderAccountId(route.accountId, session.providerAccountId)
  );
}

/**
 * The account a Mono named, by ID or by its label. Throws a reason the Mono
 * can show when there is no single match; never guesses another account.
 */
export function namedAccount(
  name: string,
  provider?: PriorityProvider,
): SubscriptionAccount {
  const all = (["claude", "codex"] as const)
    .filter((entry) => !provider || entry === provider)
    .flatMap((entry) =>
      providerAccounts(entry).map((account) => ({
        provider: entry,
        accountId: account.id,
        label: account.label,
        router: account.mode === "router",
      })),
    );
  const wanted = name.trim();
  const byId = all.filter((entry) => entry.accountId === wanted);
  const matches = byId.length
    ? byId
    : all.filter(
        (entry) => entry.label.trim().toLowerCase() === wanted.toLowerCase(),
      );
  const list = (entries: typeof all) =>
    entries
      .map(
        (entry) =>
          `${deps.providerName(entry.provider)} “${entry.label}” (harness ${entry.provider}, accountId ${entry.accountId})`,
      )
      .join("; ");
  if (!matches.length)
    throw new Error(
      `No ${provider ? `${deps.providerName(provider)} ` : ""}account “${wanted}”. Run accounts.list; known: ${list(all) || "none"}.`,
    );
  if (matches.length > 1)
    throw new Error(
      `“${wanted}” matches several accounts: ${list(matches)}. Set harness, or pass the exact accountId.`,
    );
  const [match] = matches;
  return {
    provider: match.provider,
    accountId: match.accountId,
    label: match.label,
  };
}

export type AccountListing = {
  harness: PriorityProvider;
  accountId: string;
  label: string;
  /** Position in the shared order (1 first); absent when not in it. */
  order?: number;
  allowedHere: boolean;
  /** What doi last read, without asking the provider again. */
  usage: UsageVerdict["kind"];
  resetsAt?: number;
  projectDefault: boolean;
};

/**
 * What a Mono may see about the accounts for one project: names, IDs, order,
 * the Space's permission and the last usage reading. No tokens or emails.
 */
export function listAccounts(
  project: string,
  folderAccount: (provider: PriorityProvider) => string | undefined,
): { automatic: boolean; accounts: AccountListing[] } {
  const order = monoAccountPriority();
  const now = Date.now();
  return {
    automatic: order.length > 0,
    accounts: subscriptionAccounts().map((entry) => {
      const at = order.findIndex(
        (item) => priorityKey(item) === priorityKey(entry),
      );
      const verdict = usageVerdict(deps.cached(entry), now);
      return {
        harness: entry.provider,
        accountId: entry.accountId,
        label: entry.label,
        ...(at >= 0 ? { order: at + 1 } : {}),
        allowedHere:
          deps.providerAvailable(entry.provider) &&
          !spaceProviderBlock(project, entry.provider, entry.accountId),
        usage: verdict.kind,
        ...(verdict.kind === "exhausted" && verdict.resetsAt
          ? { resetsAt: verdict.resetsAt }
          : {}),
        projectDefault: sameProviderAccountId(
          folderAccount(entry.provider),
          entry.accountId,
        ),
      };
    }),
  };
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

/**
 * The account a session runs on, as "Claude Code · im": the one stamped on
 * it, else the one its next turn would take from its project.
 */
export function sessionAccountName(
  session: Pick<Session, "harness" | "cwd" | "providerAccountId" | "providerSessionId">,
): string | undefined {
  const provider = session.harness;
  if (!supportsProviderAccounts(provider)) return undefined;
  const accountId =
    session.providerAccountId ??
    (session.providerSessionId
      ? DEFAULT_PROVIDER_ACCOUNT_ID
      : selectedProviderAccountId(provider, session.cwd));
  return `${HARNESS_TITLE[provider]} · ${providerAccountLabel(provider, accountId)}`;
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
  // Also what a space thread found empty, so both paths agree.
  refusedUntil: (entry) =>
    Math.max(refusals.get(priorityKey(entry)) ?? 0, spentUntil(entry)) ||
    undefined,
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
    !session.blocks.some((block) => block.notice === "account") ||
    accountPinned(session)
  )
    return undefined;
  const priority = accountPriorityFor(session.id, habitMonoId, session.cwd);
  return priority?.some(
    (entry) =>
      entry.provider === session.harness &&
      entry.accountId === session.providerAccountId,
  )
    ? priority
    : undefined;
}
