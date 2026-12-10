/**
 * doi fork: one-time move away from "profiles". A profile held a job's
 * Claude/Codex accounts and MCP connections; both now belong to spaces. Every
 * repository keeps what it had. The old keys are left untouched.
 */
import { invoke } from "@tauri-apps/api/core";
import { pathKey } from "../../../shared/lib/paths";
import { loadProjectGroupAssignments } from "../../projects/model/projectGroups";
import {
  explicitGroupProviderAccountId,
  explicitProviderAccountId,
  providerAccountExists,
  providerAccounts,
  selectedProviderAccountId,
  selectGroupProviderAccount,
  selectProviderAccount,
} from "../../providers/model/providerAccounts";
import {
  hasMcpPolicy,
  saveMcpPolicy,
  type McpGrant,
  type McpPolicy,
} from "./mcpPolicy";
import {
  loadSpaces,
  setSpaceAccount,
  spaceAccountForGroup,
  spaceAllowsAccount,
  spaceForGroup,
  type Space,
} from "./spaces";

const LEGACY_KEY = "doi.profiles.v1";
const ACCOUNTS_DONE_KEY = "doi.profileAccountsMigrated.v1";
export const POLICY_BACKUP_KEY = "doi.preSpacePolicyBackup.v1";

type LegacyProfiles = {
  isolate?: boolean;
  profiles?: {
    id: string;
    accounts?: Partial<Record<"claude" | "codex", string>>;
    claudeAi?: boolean;
  }[];
  groups?: Record<string, string>;
  projects?: Record<string, string>;
  excluded?: Record<string, string[]>;
};

function readLegacy(): LegacyProfiles | undefined {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(LEGACY_KEY) ?? "null",
    );
    return parsed && typeof parsed === "object"
      ? (parsed as LegacyProfiles)
      : undefined;
  } catch {
    return undefined;
  }
}

function legacyReader(legacy: LegacyProfiles) {
  const byId = new Map(
    (legacy.profiles ?? []).map((profile) => [profile.id, profile]),
  );
  const known = (id: string | undefined) =>
    id && byId.has(id) ? id : undefined;
  const ofGroup = (groupId: string | undefined) =>
    groupId ? known(legacy.groups?.[groupId]) : undefined;
  const ofRepo = (repo: string, groupId: string | undefined) =>
    known(legacy.projects?.[repo]) ?? ofGroup(groupId);
  return { byId, ofGroup, ofRepo };
}

/** Old MCP access, rewritten as space ticks plus the repos that differ. */
export function planMcpPolicy(
  legacy: LegacyProfiles,
  vault: readonly { id: string; profileId?: string }[],
  assignments: Record<string, string>,
  spaces: readonly Pick<Space, "id" | "groupIds">[],
): McpPolicy {
  const { byId, ofGroup, ofRepo } = legacyReader(legacy);
  const grantOf = (profileId: string): McpGrant => ({
    connections: vault
      .filter((entry) => entry.profileId === profileId)
      .map((entry) => entry.id),
    ...(byId.get(profileId)?.claudeAi === true ? { claudeAi: true } : {}),
  });
  const spaceOf = (groupId: string | undefined) =>
    groupId
      ? spaces.find((space) => space.groupIds.includes(groupId))
      : undefined;

  const policy: Required<Omit<McpPolicy, "isolate">> & McpPolicy = {
    ...(legacy.isolate === false ? { isolate: false } : {}),
    spaces: {},
    groups: {},
    repos: {},
  };
  // A space starts with what all of its groups that had a profile shared.
  for (const space of spaces) {
    const grants = space.groupIds.flatMap((groupId) => {
      const profile = ofGroup(groupId);
      return profile ? [grantOf(profile)] : [];
    });
    if (!grants.length) continue;
    const claudeAi = grants.every((grant) => grant.claudeAi);
    policy.spaces[space.id] = {
      connections: grants[0].connections.filter((id) =>
        grants.every((grant) => grant.connections.includes(id)),
      ),
      ...(claudeAi ? { claudeAi: true } : {}),
    };
  }
  for (const groupId of Object.keys(legacy.groups ?? {})) {
    const profile = ofGroup(groupId);
    if (profile && !spaceOf(groupId))
      policy.groups[groupId] = grantOf(profile);
  }
  const repos = new Set([
    ...Object.keys(assignments),
    ...Object.keys(legacy.projects ?? {}),
    ...Object.keys(legacy.excluded ?? {}),
  ]);
  for (const repo of repos) {
    const groupId = assignments[repo];
    const profile = ofRepo(repo, groupId);
    const had: McpGrant = profile ? grantOf(profile) : { connections: [] };
    const off = legacy.excluded?.[repo] ?? [];
    had.connections = had.connections.filter((id) => !off.includes(id));
    const space = spaceOf(groupId);
    const scope = space
      ? `space:${space.id}`
      : groupId
        ? `group:${groupId}`
        : "";
    const now = space
      ? policy.spaces[space.id]
      : groupId
        ? policy.groups[groupId]
        : undefined;
    const same =
      !!had.claudeAi === !!now?.claudeAi &&
      had.connections.length === (now?.connections.length ?? 0) &&
      had.connections.every((id) => now?.connections.includes(id));
    if (!same) policy.repos[repo] = { ...had, scope };
  }
  return policy;
}

let pending: Promise<void> | undefined;

/**
 * Builds the MCP policy once. Until it exists a session gets no MCP, so a
 * failure here closes access rather than opening it.
 */
export function ensureMcpPolicy(): Promise<void> {
  // Without old profiles there is nothing to carry over.
  const legacy = hasMcpPolicy() ? undefined : readLegacy();
  if (!legacy) return Promise.resolve();
  pending ??= (async () => {
    const vault = await invoke<{ id: string; profileId?: string }[]>(
      "mcp_vault_list",
    );
    if (hasMcpPolicy()) return;
    saveMcpPolicy(
      planMcpPolicy(
        legacy,
        Array.isArray(vault) ? vault : [],
        loadProjectGroupAssignments(),
        loadSpaces(),
      ),
    );
  })()
    .catch((error) => console.warn("[doi] MCP policy migration", error))
    .finally(() => {
      pending = undefined;
    });
  return pending;
}

/** Moves profile accounts to spaces and groups, keeping every folder's account. */
export function migrateProfileAccounts(): void {
  try {
    if (localStorage.getItem(ACCOUNTS_DONE_KEY)) return;
    const legacy = readLegacy();
    if (legacy) {
      backup();
      moveAccounts(legacy);
    }
    localStorage.setItem(ACCOUNTS_DONE_KEY, "1");
  } catch (error) {
    console.warn("[doi] profile account migration", error);
  }
}

/** Copies of the keys the migration writes to, for a way back. */
function backup(): void {
  if (localStorage.getItem(POLICY_BACKUP_KEY)) return;
  const keys = ["doi.spaces", "doi.providerAccountSelections.v1", LEGACY_KEY];
  localStorage.setItem(
    POLICY_BACKUP_KEY,
    JSON.stringify(
      Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])),
    ),
  );
}

function moveAccounts(legacy: LegacyProfiles): void {
  const { byId, ofGroup, ofRepo } = legacyReader(legacy);
  const assignments = loadProjectGroupAssignments();
  const repos = [
    ...new Set([
      ...Object.keys(assignments),
      ...Object.keys(legacy.projects ?? {}),
    ]),
  ];
  for (const provider of ["claude", "codex"] as const) {
    const accountOf = (profileId: string | undefined) => {
      const id = profileId
        ? byId.get(profileId)?.accounts?.[provider]
        : undefined;
      return id && providerAccountExists(provider, id) ? id : undefined;
    };
    // The old order: folder, profile, group, space.
    const before = new Map(
      repos.map((repo) => {
        const groupId = assignments[repo];
        const accounts = [
          explicitProviderAccountId(provider, repo),
          accountOf(ofRepo(repo, groupId)),
          groupId
            ? explicitGroupProviderAccountId(provider, groupId)
            : undefined,
          groupId
            ? spaceAccountForGroup(
                provider,
                groupId,
                providerAccounts(provider).map((account) => account.id),
              )
            : undefined,
        ];
        return [repo, accounts.find((id) => id !== undefined)] as const;
      }),
    );
    for (const groupId of Object.keys(legacy.groups ?? {})) {
      const id = accountOf(ofGroup(groupId));
      if (id) selectGroupProviderAccount(provider, groupId, id);
    }
    for (const space of loadSpaces()) {
      if (space.accounts?.[provider]) continue;
      const ids = new Set(
        space.groupIds.flatMap((groupId) => accountOf(ofGroup(groupId)) ?? []),
      );
      const [only] = ids;
      if (ids.size === 1 && spaceAllowsAccount(space, provider, only))
        setSpaceAccount(space.id, provider, only);
    }
    for (const [repo, id] of before) {
      if (!id) continue;
      const groupId = assignments[pathKey(repo)];
      const space = groupId ? spaceForGroup(groupId) : undefined;
      // An account its space forbids could not run before either.
      if (space && !spaceAllowsAccount(space, provider, id)) continue;
      if (selectedProviderAccountId(provider, repo) !== id)
        selectProviderAccount(provider, repo, id);
    }
  }
}
