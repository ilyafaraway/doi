// doi fork: Mono layout — which agents and accounts a space allows.
import { loadMonoLayout } from "../../settings/model/monoLayout";
import {
  providerAccountLabel,
  providerAccounts,
  selectedProviderAccountId,
  supportsAccountProfiles,
} from "../../providers/model/providerAccounts";
import { monoForSession } from "../../monos/model/mono";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  loadSpaces,
  spaceAllowsAccount,
  spaceAllowsProvider,
  spaceForProject,
  type SpaceAccountProvider,
} from "./spaces";

/**
 * Why a chat in `project` may not start on this agent and account, or null
 * when its space allows it (or it is in no space, or the layout is not Mono).
 */
export function spaceProviderBlock(
  project: string | undefined,
  harness: HarnessId,
  accountId: string | undefined,
): string | null {
  if (!loadMonoLayout()) return null;
  const space = spaceForProject(project);
  if (!space) return null;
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
  if (!loadMonoLayout()) return undefined;
  const mono = monoForSession(sessionId);
  if (!mono) return undefined;
  const space = spaces.find((item) => item.monoId === mono.id);
  if (!space?.providers) return undefined;
  const ids = providerAccounts(provider).map((account) => account.id);
  const current = currentAccountId ?? selectedProviderAccountId(provider, "~");
  if (spaceAllowsAccount(space, provider, current)) {
    // Not stamped yet: pin the allowed account so nothing changes it later.
    return currentAccountId ? undefined : current;
  }
  const picked = space.accounts?.[provider];
  if (picked && ids.includes(picked) && spaceAllowsAccount(space, provider, picked))
    return picked;
  return ids.find((id) => spaceAllowsAccount(space, provider, id));
}
