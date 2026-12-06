import { Bot, CircleDot } from "../../../shared/ui/icons";
import {
  FOLDER_ACCOUNT_INHERIT,
  clearProviderAccountSelection,
  explicitProviderAccountId,
  groupIdForProject,
  inheritedProviderAccountId,
  providerAccountChoiceLabel,
  providerAccountLabel,
  providerAccounts,
  selectProviderAccount,
  selectedProviderAccountId,
  supportsAccountProfiles,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import { preferredModelId } from "../../sessions/model/models";
import {
  clearProjectDefaultProvider,
  loadProjectProviderSettings,
  setProjectDefaultProvider,
} from "../../sessions/model/projectProviders";
import {
  HARNESSES,
  HARNESS_TITLE,
  type HarnessId,
} from "../../sessions/model/session";
import type { TabGroupMenuExtraItem } from "../../workspace/ui/TabGroupMenu";

const AGENT_PREFIX = "folder-agent:";
const ACCOUNT_PREFIX = "folder-account:";

function profileProviders(): ProviderAccountProvider[] {
  return (["claude", "codex"] as const).filter(
    (provider) =>
      supportsAccountProfiles(provider) &&
      providerAccounts(provider).length > 1,
  );
}

function isHarness(value: string): value is HarnessId {
  return (HARNESSES as readonly string[]).includes(value);
}

/** Project-menu rows that bind this folder's new chats to an agent and account. */
export function folderProviderMenuItems(
  project: string,
): TabGroupMenuExtraItem[] {
  const settings = loadProjectProviderSettings(project);
  const items: TabGroupMenuExtraItem[] = [
    {
      id: "folder-agent",
      label: "Default agent",
      description: settings.defaultHarness
        ? HARNESS_TITLE[settings.defaultHarness]
        : "Global default",
      icon: Bot,
      submenu: [
        {
          kind: "item",
          id: `${AGENT_PREFIX}inherit`,
          label: "Use global default",
          checked: settings.defaultHarness == null,
        },
        ...HARNESSES.map((harness) => ({
          kind: "item" as const,
          id: `${AGENT_PREFIX}${harness}`,
          label: HARNESS_TITLE[harness],
          checked: settings.defaultHarness === harness,
        })),
      ],
    },
  ];

  // doi fork: a grouped project without its own pick follows the group's, if
  // the group has one, so the "inherit" row names that instead of global.
  const groupId = groupIdForProject(project);
  for (const provider of profileProviders()) {
    const explicit = explicitProviderAccountId(provider, project);
    const resolved = selectedProviderAccountId(provider, project);
    const accounts = providerAccounts(provider);
    const labelFor = (accountId: string) => {
      const account = accounts.find((item) => item.id === accountId);
      return account
        ? providerAccountChoiceLabel(account)
        : providerAccountLabel(provider, accountId);
    };
    const resolvedLabel = labelFor(resolved);
    const inheritedLabel = labelFor(inheritedProviderAccountId(provider, project));
    const inheritRowLabel = groupId
      ? `Inherit from group (${inheritedLabel})`
      : `Use global default (${inheritedLabel})`;
    items.push({
      id: `folder-account-${provider}`,
      label: `${HARNESS_TITLE[provider]} account`,
      description:
        explicit != null
          ? resolvedLabel
          : groupId
            ? `From group · ${resolvedLabel}`
            : `Global default · ${resolvedLabel}`,
      icon: CircleDot,
      submenu: [
        {
          kind: "item",
          id: `${ACCOUNT_PREFIX}${provider}:${FOLDER_ACCOUNT_INHERIT}`,
          label: inheritRowLabel,
          checked: explicit == null,
        },
        ...accounts.map((account) => ({
          kind: "item" as const,
          id: `${ACCOUNT_PREFIX}${provider}:${account.id}`,
          label: providerAccountChoiceLabel(account),
          checked: explicit === account.id,
        })),
      ],
    });
  }

  return items;
}

/**
 * Apply a project-menu pick. Returns true when the id belongs to this menu,
 * including an unrecognized agent or account, so the caller does not treat it
 * as another command.
 */
export function applyFolderProviderAction(
  project: string,
  action: string,
): boolean {
  if (action.startsWith(AGENT_PREFIX)) {
    const harness = action.slice(AGENT_PREFIX.length);
    if (harness === "inherit") {
      clearProjectDefaultProvider(project);
      return true;
    }
    if (!isHarness(harness)) return true;
    const settings = loadProjectProviderSettings(project);
    setProjectDefaultProvider(
      project,
      harness,
      settings.models?.[harness] ?? preferredModelId(harness),
    );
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
  if (accountId === FOLDER_ACCOUNT_INHERIT) {
    clearProviderAccountSelection(profile, project);
  } else {
    selectProviderAccount(profile, project, accountId);
  }
  return true;
}
