/**
 * doi fork: group-menu rows that bind a project group to an agent and an
 * account. Its projects follow these unless they pick their own. There is no
 * global default: a group nobody chose for shows "Not chosen", and chats in
 * it will not start until an account is picked.
 */
import { Bot, CircleDot } from "../../../shared/ui/icons";
import {
  clearGroupProviderAccountSelection,
  explicitGroupProviderAccountId,
  multiAccountProviders,
  providerAccountChoiceLabel,
  providerAccountLabel,
  providerAccounts,
  selectGroupProviderAccount,
  supportsAccountProfiles,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import {
  loadGroupDefaultHarness,
  setGroupDefaultHarness,
} from "../../sessions/model/projectProviders";
import {
  HARNESSES,
  HARNESS_TITLE,
  type HarnessId,
} from "../../sessions/model/session";
import type { TabGroupMenuExtraItem } from "../../workspace/ui/TabGroupMenu";
import { connectedHarnesses } from "./folderProviderMenu";

const AGENT_PREFIX = "group-agent:";
const ACCOUNT_PREFIX = "group-account:";
const INHERIT = "inherit";

export function groupProviderMenuItems(groupId: string): TabGroupMenuExtraItem[] {
  const harness = loadGroupDefaultHarness(groupId);
  const harnesses = connectedHarnesses(harness);
  const agent: TabGroupMenuExtraItem = {
    id: "group-agent",
    label: "Agent",
    description: harness ? HARNESS_TITLE[harness] : "Not chosen",
    icon: Bot,
    submenu: harnesses.map((id) => ({
      kind: "item" as const,
      id: `${AGENT_PREFIX}${id}`,
      label: HARNESS_TITLE[id],
      checked: harness === id,
    })),
  };
  const accounts = multiAccountProviders().map((provider) => {
    const explicit = explicitGroupProviderAccountId(provider, groupId);
    const list = providerAccounts(provider);
    const labelFor = (accountId: string) => {
      const account = list.find((item) => item.id === accountId);
      return account
        ? providerAccountChoiceLabel(account)
        : providerAccountLabel(provider, accountId);
    };
    return {
      id: `group-account-${provider}`,
      label: `${HARNESS_TITLE[provider]} account`,
      description: explicit != null ? labelFor(explicit) : "Not chosen",
      icon: CircleDot,
      submenu: list.map((account) => ({
        kind: "item" as const,
        id: `${ACCOUNT_PREFIX}${provider}:${account.id}`,
        label: providerAccountChoiceLabel(account),
        checked: explicit === account.id,
      })),
    };
  });
  // doi fork: with a single installed agent there is nothing to choose.
  return harnesses.length > 1 ? [agent, ...accounts] : accounts;
}

/**
 * Apply a group-menu pick. Returns true when the id belongs to this menu, so
 * the caller does not treat it as another command.
 */
export function applyGroupProviderAction(groupId: string, action: string): boolean {
  if (action.startsWith(AGENT_PREFIX)) {
    const harness = action.slice(AGENT_PREFIX.length);
    if ((HARNESSES as readonly string[]).includes(harness)) {
      setGroupDefaultHarness(groupId, harness as HarnessId);
    }
    return true;
  }
  if (!action.startsWith(ACCOUNT_PREFIX)) return false;
  const rest = action.slice(ACCOUNT_PREFIX.length);
  const split = rest.indexOf(":");
  if (split <= 0) return true;
  const provider = rest.slice(0, split);
  const accountId = rest.slice(split + 1);
  if (!supportsAccountProfiles(provider as HarnessId)) return true;
  const profile = provider as ProviderAccountProvider;
  if (accountId === INHERIT) {
    clearGroupProviderAccountSelection(profile, groupId);
  } else {
    selectGroupProviderAccount(profile, groupId, accountId);
  }
  return true;
}
