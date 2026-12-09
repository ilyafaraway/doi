// doi fork: Mono layout — which agents and accounts a space allows.
import { loadMonoLayout } from "../../settings/model/monoLayout";
import {
  providerAccountLabel,
  supportsAccountProfiles,
} from "../../providers/model/providerAccounts";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  spaceAllowsAccount,
  spaceAllowsProvider,
  spaceForProject,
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
