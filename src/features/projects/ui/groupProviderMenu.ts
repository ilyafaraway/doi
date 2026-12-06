/**
 * doi fork: group-menu rows that bind a project group's new projects to an
 * account. Mirrors `folderProviderMenu.ts`'s per-project rows, so a project
 * left on "inherit" follows its group instead of the global default.
 */
import { CircleDot } from "../../../shared/ui/icons";
import {
  GLOBAL_PROVIDER_ACCOUNT_SCOPE,
  clearGroupProviderAccountSelection,
  explicitGroupProviderAccountId,
  providerAccountChoiceLabel,
  providerAccountLabel,
  providerAccounts,
  selectGroupProviderAccount,
  selectedProviderAccountId,
  supportsAccountProfiles,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import type { TabGroupMenuExtraItem } from "../../workspace/ui/TabGroupMenu";

const ACCOUNT_PREFIX = "group-account:";
const INHERIT = "inherit";

function profileProviders(): ProviderAccountProvider[] {
  return (["claude", "codex"] as const).filter(
    (provider) =>
      supportsAccountProfiles(provider) &&
      providerAccounts(provider).length > 1,
  );
}

export function groupProviderMenuItems(groupId: string): TabGroupMenuExtraItem[] {
  return profileProviders().map((provider) => {
    const explicit = explicitGroupProviderAccountId(provider, groupId);
    const accounts = providerAccounts(provider);
    const labelFor = (accountId: string) => {
      const account = accounts.find((item) => item.id === accountId);
      return account
        ? providerAccountChoiceLabel(account)
        : providerAccountLabel(provider, accountId);
    };
    const globalLabel = labelFor(
      selectedProviderAccountId(provider, GLOBAL_PROVIDER_ACCOUNT_SCOPE),
    );
    const resolvedLabel = explicit != null ? labelFor(explicit) : globalLabel;
    return {
      id: `group-account-${provider}`,
      label: `${HARNESS_TITLE[provider]} account`,
      description:
        explicit != null ? resolvedLabel : `Global default · ${resolvedLabel}`,
      icon: CircleDot,
      submenu: [
        {
          kind: "item",
          id: `${ACCOUNT_PREFIX}${provider}:${INHERIT}`,
          label: `Use global default (${globalLabel})`,
          checked: explicit == null,
        },
        ...accounts.map((account) => ({
          kind: "item" as const,
          id: `${ACCOUNT_PREFIX}${provider}:${account.id}`,
          label: providerAccountChoiceLabel(account),
          checked: explicit === account.id,
        })),
      ],
    };
  });
}

/**
 * Apply a group-menu pick. Returns true when the id belongs to this menu, so
 * the caller does not treat it as another command.
 */
export function applyGroupProviderAction(groupId: string, action: string): boolean {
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
