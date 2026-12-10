import { Bot, CircleDot } from "../../../shared/ui/icons";
import {
  FOLDER_ACCOUNT_INHERIT,
  clearProviderAccountSelection,
  explicitProviderAccountId,
  groupIdForProject,
  inheritedProviderAccountId,
  multiAccountProviders,
  providerAccountChoiceLabel,
  providerAccountLabel,
  providerAccounts,
  selectProviderAccount,
  supportsAccountProfiles,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import {
  hasProbedHarnessAvailability,
  isHarnessAvailable,
} from "../../../integrations/harness/core/availability";
import { preferredModelId } from "../../sessions/model/models";
import {
  clearProjectDefaultProvider,
  loadGroupDefaultHarness,
  loadProjectProviderSettings,
  setProjectDefaultProvider,
} from "../../sessions/model/projectProviders";
import {
  HARNESSES,
  HARNESS_TITLE,
  type HarnessId,
} from "../../sessions/model/session";
import type { TabGroupMenuExtraItem } from "../../workspace/ui/TabGroupMenu";
import { spaceForProject } from "../../spaces/model/spaces";

const AGENT_PREFIX = "folder-agent:";
const ACCOUNT_PREFIX = "folder-account:";

function isHarness(value: string): value is HarnessId {
  return (HARNESSES as readonly string[]).includes(value);
}

/**
 * doi fork: agents worth offering in a picker — the ones whose CLI is
 * installed, plus `current` so an existing pick never vanishes.
 */
export function connectedHarnesses(current?: HarnessId): HarnessId[] {
  if (!hasProbedHarnessAvailability()) return [...HARNESSES];
  return HARNESSES.filter(
    (harness) => harness === current || isHarnessAvailable(harness),
  );
}

/**
 * Project-menu rows that bind this folder's new chats to an agent and
 * account. doi fork: no global default — a grouped project can follow its
 * group, an ungrouped one has to pick.
 */
export function folderProviderMenuItems(
  project: string,
): TabGroupMenuExtraItem[] {
  const settings = loadProjectProviderSettings(project);
  const groupId = groupIdForProject(project);
  const groupHarness = groupId ? loadGroupDefaultHarness(groupId) : undefined;
  const ownHarness = settings.defaultHarness;
  const agentDescription = ownHarness
    ? HARNESS_TITLE[ownHarness]
    : groupHarness
      ? `From group · ${HARNESS_TITLE[groupHarness]}`
      : "Not chosen";
  // doi fork: with a single installed agent there is nothing to choose.
  const harnesses = connectedHarnesses(ownHarness);
  const items: TabGroupMenuExtraItem[] = [];
  if (harnesses.length > 1)
    items.push({
      id: "folder-agent",
      label: "Agent",
      description: agentDescription,
      icon: Bot,
      submenu: [
        ...(groupId
          ? [
              {
                kind: "item" as const,
                id: `${AGENT_PREFIX}inherit`,
                label: groupHarness
                  ? `From group (${HARNESS_TITLE[groupHarness]})`
                  : "From group (not chosen)",
                checked: ownHarness == null,
              },
            ]
          : []),
        ...harnesses.map((harness) => ({
          kind: "item" as const,
          id: `${AGENT_PREFIX}${harness}`,
          label: HARNESS_TITLE[harness],
          checked: ownHarness === harness,
        })),
      ],
    });

  for (const provider of multiAccountProviders()) {
    const explicit = explicitProviderAccountId(provider, project);
    // doi fork: what the project gets without a pick of its own, which a
    // space may decide rather than the group.
    const inherited = groupId
      ? inheritedProviderAccountId(provider, project)
      : undefined;
    const from = spaceForProject(project) ? "space" : "group";
    const accounts = providerAccounts(provider);
    const labelFor = (accountId: string) => {
      const account = accounts.find((item) => item.id === accountId);
      return account
        ? providerAccountChoiceLabel(account)
        : providerAccountLabel(provider, accountId);
    };
    items.push({
      id: `folder-account-${provider}`,
      label: `${HARNESS_TITLE[provider]} account`,
      description:
        explicit != null
          ? labelFor(explicit)
          : inherited != null
            ? `From ${from} · ${labelFor(inherited)}`
            : "Not chosen",
      icon: CircleDot,
      submenu: [
        ...(groupId
          ? [
              {
                kind: "item" as const,
                id: `${ACCOUNT_PREFIX}${provider}:${FOLDER_ACCOUNT_INHERIT}`,
                label: inherited
                  ? `From ${from} (${labelFor(inherited)})`
                  : `From ${from} (not chosen)`,
                checked: explicit == null,
              },
            ]
          : []),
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
