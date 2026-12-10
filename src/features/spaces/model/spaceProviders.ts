// doi fork: which agents and accounts a space allows. This is the one gate:
// every start of an agent asks `spaceProviderBlock` (chats, Monos, their
// scheduled runs) or `helperAccountId` (commit messages and the like).
// A space's rules follow its repositories into every layout.
import {
  providerAccountLabel,
  providerAccountMissing,
  providerAccounts,
  selectedProviderAccountId,
  supportsAccountProfiles,
  type ProfileAccountProvider,
} from "../../providers/model/providerAccounts";
import { findMono, monoForSession } from "../../monos/model/mono";
import { habitRunMono } from "../../monos/model/monoHabits";
import { projectForCwd } from "../../projects/model/projectForCwd";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  loadSpaces,
  spaceAllowsAccount,
  spaceAllowsProvider,
  spaceForProject,
  type Space,
  type SpaceAccountProvider,
} from "./spaces";

/** The Mono a chat is, or runs a scheduled task for. */
export function monoOfRun(sessionId: string | undefined) {
  if (!sessionId) return undefined;
  const runOf = habitRunMono(sessionId);
  return runOf ? findMono(runOf) : monoForSession(sessionId);
}

/**
 * The space whose rules a run follows. A space's Mono (and its scheduled
 * runs) starts from the home folder, so its space comes from the Mono.
 */
export function spaceForRun(
  project: string | undefined,
  sessionId?: string,
): { space: Space | undefined; mono: boolean } {
  const mono = monoOfRun(sessionId);
  const own = mono
    ? loadSpaces().find((item) => item.monoId === mono.id)
    : undefined;
  return own
    ? { space: own, mono: true }
    : { space: spaceForProject(project), mono: false };
}

/**
 * Why a run may not start on this agent and account, or null when its space
 * allows it (or it is in no space). A space Mono's own Hermes bot is allowed
 * by the "Use Hermes for Mono" switch rather than the list of agents.
 */
export function spaceProviderBlock(
  project: string | undefined,
  harness: HarnessId,
  accountId: string | undefined,
  sessionId?: string,
): string | null {
  const { space, mono } = spaceForRun(project, sessionId);
  if (!space) return null;
  if (mono && harness === "hermes" && space.hermesBot !== false) return null;
  const where = `Settings → ${space.name} → Providers & Accounts`;
  if (space.providers?.length === 0) {
    return `No agents are allowed in ${space.name}. Turn some on in ${where}.`;
  }
  if (!spaceAllowsProvider(space, harness)) {
    return `${HARNESS_TITLE[harness]} is not allowed in ${space.name}. Pick another agent, or turn it on in ${where}.`;
  }
  if (
    accountId &&
    supportsAccountProfiles(harness) &&
    !spaceAllowsAccount(space, harness, accountId)
  ) {
    return `The ${HARNESS_TITLE[harness]} account “${providerAccountLabel(harness, accountId)}” is not allowed in ${space.name}. Switch accounts, or turn it on in ${where}.`;
  }
  return null;
}

/**
 * The account for a one-off request about a folder (commit message, branch
 * name, PR text). Throws rather than fall back to another subscription.
 */
export function helperAccountId(
  provider: ProfileAccountProvider,
  cwd: string,
): string {
  const project = projectForCwd(cwd);
  if (providerAccountMissing(provider, project)) {
    throw new Error(
      `No ${HARNESS_TITLE[provider]} account is chosen for this project.`,
    );
  }
  const accountId = selectedProviderAccountId(provider, project);
  const block = spaceProviderBlock(project, provider, accountId);
  if (block) throw new Error(block);
  return accountId;
}

/**
 * The account a space's own Mono chat must move to, or undefined when it is
 * fine as is. The Mono runs from `~`, so without this it would sit on the
 * global default account even when its space allows only another one.
 * Prefers the space's default account, else the first allowed one.
 */
export function spaceMonoAccountFix(
  sessionId: string,
  provider: SpaceAccountProvider,
  currentAccountId: string | undefined,
  spaces = loadSpaces(),
): string | undefined {
  const mono = monoForSession(sessionId);
  if (!mono) return undefined;
  const space = spaces.find((item) => item.monoId === mono.id);
  if (!space) return undefined;
  const ids = providerAccounts(provider).map((account) => account.id);
  const picked = space.accounts?.[provider];
  const preferred =
    picked && ids.includes(picked) && spaceAllowsAccount(space, provider, picked)
      ? picked
      : undefined;
  if (!currentAccountId) {
    // Not stamped yet: start on the space's account.
    if (preferred) return preferred;
    const current = selectedProviderAccountId(provider, "~");
    if (spaceAllowsAccount(space, provider, current)) {
      return space.providers ? current : undefined;
    }
  } else if (spaceAllowsAccount(space, provider, currentAccountId)) {
    return undefined;
  }
  return preferred ?? ids.find((id) => spaceAllowsAccount(space, provider, id));
}
