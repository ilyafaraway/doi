/**
 * doi fork: who may use which MCP connection. Connections are added to doi
 * once (Settings → MCP); a space ticks the ones its repositories get. Nothing
 * is allowed until ticked, so one job's connection cannot reach another.
 *
 * Stored apart from `doi.spaces`. `groups` and `repos` only hold what was
 * carried over from the former profiles (see `policyMigration.ts`).
 */
import { pathKey } from "../../../shared/lib/paths";
import {
  loadProjectGroupAssignments,
  projectGroupIdForPath,
} from "../../projects/model/projectGroups";
import { loadSpaces, spaceForGroup } from "./spaces";

export type McpGrant = { connections: string[]; claudeAi?: boolean };

/**
 * A repository that differs from its space. Valid only while it stays where
 * it was (`scope`): moved to another space, it follows that space.
 */
export type McpRepoGrant = McpGrant & { scope: string };

export type McpPolicy = {
  /** Off: sessions load MCP the old way, from each CLI's own config. */
  isolate?: boolean;
  spaces?: Record<string, McpGrant>;
  /** Project groups outside any space. */
  groups?: Record<string, McpGrant>;
  repos?: Record<string, McpRepoGrant>;
};

export const MCP_POLICY_KEY = "doi.mcpPolicy.v1";
const CHANGE_EVENT = "doi-mcp-policy-changed";

const NONE: McpGrant = { connections: [] };

export function hasMcpPolicy(): boolean {
  try {
    return localStorage.getItem(MCP_POLICY_KEY) != null;
  } catch {
    return false;
  }
}

export function loadMcpPolicy(): McpPolicy {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(MCP_POLICY_KEY) ?? "{}",
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as McpPolicy)
      : {};
  } catch {
    return {};
  }
}

export function saveMcpPolicy(policy: McpPolicy): void {
  try {
    localStorage.setItem(MCP_POLICY_KEY, JSON.stringify(policy));
  } catch {
    // Storage full or blocked: the change just does not stick.
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function subscribeMcpPolicy(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const storage = (event: StorageEvent) => {
    if (event.key === MCP_POLICY_KEY) listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", storage);
  };
}

function clean(grant: McpGrant | undefined): McpGrant {
  if (!grant) return NONE;
  return {
    connections: Array.isArray(grant.connections) ? grant.connections : [],
    ...(grant.claudeAi === true ? { claudeAi: true } : {}),
  };
}

/** `space:<id>`, `group:<id>` outside spaces, or "" for an ungrouped repo. */
export function mcpScope(repo: string): string {
  const groupId = projectGroupIdForPath(repo, loadProjectGroupAssignments());
  if (!groupId) return "";
  const space = spaceForGroup(groupId);
  return space ? `space:${space.id}` : `group:${groupId}`;
}

function scopeGrant(policy: McpPolicy, scope: string): McpGrant {
  const [kind, id] = scope.split(/:(.*)/s);
  if (kind === "space") return clean(policy.spaces?.[id]);
  if (kind === "group") return clean(policy.groups?.[id]);
  return NONE;
}

/** What a repository may load: its own exception, else its space's ticks. */
export function mcpGrantFor(repo: string): McpGrant {
  const policy = loadMcpPolicy();
  const scope = mcpScope(repo);
  const own = policy.repos?.[pathKey(repo)];
  return own && own.scope === scope ? clean(own) : scopeGrant(policy, scope);
}

export function spaceMcpGrant(spaceId: string): McpGrant {
  return clean(loadMcpPolicy().spaces?.[spaceId]);
}

/** Changes a space's ticks; `revoke` also applies to its exceptions. */
function changeSpace(
  spaceId: string,
  change: (grant: McpGrant) => McpGrant,
  revoke?: (grant: McpGrant) => McpGrant,
): void {
  const policy = loadMcpPolicy();
  const scope = `space:${spaceId}`;
  const repos = revoke
    ? Object.fromEntries(
        Object.entries(policy.repos ?? {}).map(([path, own]) => [
          path,
          own.scope === scope ? { ...revoke(clean(own)), scope } : own,
        ]),
      )
    : policy.repos;
  saveMcpPolicy({
    ...policy,
    spaces: {
      ...policy.spaces,
      [spaceId]: change(clean(policy.spaces?.[spaceId])),
    },
    ...(repos ? { repos } : {}),
  });
}

export function setSpaceMcpConnection(
  spaceId: string,
  connectionId: string,
  on: boolean,
): void {
  const without = (grant: McpGrant): McpGrant => ({
    ...grant,
    connections: grant.connections.filter((id) => id !== connectionId),
  });
  changeSpace(
    spaceId,
    (grant) =>
      on
        ? {
            ...grant,
            connections: [...new Set([...grant.connections, connectionId])],
          }
        : without(grant),
    on ? undefined : without,
  );
}

export function setSpaceClaudeAi(spaceId: string, on: boolean): void {
  const set = (grant: McpGrant): McpGrant => ({
    connections: grant.connections,
    ...(on ? { claudeAi: true } : {}),
  });
  changeSpace(spaceId, set, on ? undefined : set);
}

/** Spaces (by id) that tick this connection, directly or in an exception. */
export function spacesUsingConnection(connectionId: string): string[] {
  const policy = loadMcpPolicy();
  return loadSpaces()
    .filter(
      (space) =>
        clean(policy.spaces?.[space.id]).connections.includes(connectionId) ||
        Object.values(policy.repos ?? {}).some(
          (own) =>
            own.scope === `space:${space.id}` &&
            clean(own).connections.includes(connectionId),
        ),
    )
    .map((space) => space.id);
}

/** Exceptions that currently apply, as `[repository, grant]`. */
export function activeRepoGrants(): [string, McpRepoGrant][] {
  return Object.entries(loadMcpPolicy().repos ?? {}).filter(
    ([path, own]) => own.scope === mcpScope(path),
  );
}

export function clearRepoGrant(repo: string): void {
  const policy = loadMcpPolicy();
  const repos = { ...policy.repos };
  if (!repos[pathKey(repo)]) return;
  delete repos[pathKey(repo)];
  saveMcpPolicy({ ...policy, repos });
}

export function clearGroupGrant(groupId: string): void {
  const policy = loadMcpPolicy();
  if (!policy.groups?.[groupId]) return;
  const groups = { ...policy.groups };
  delete groups[groupId];
  saveMcpPolicy({ ...policy, groups });
}

export function rebaseRepoGrant(from: string, to: string): void {
  const policy = loadMcpPolicy();
  const own = policy.repos?.[pathKey(from)];
  if (!own || pathKey(from) === pathKey(to)) return;
  const repos = { ...policy.repos, [pathKey(to)]: own };
  delete repos[pathKey(from)];
  saveMcpPolicy({ ...policy, repos });
}

/** A connection removed from doi leaves every grant. */
export function forgetConnection(connectionId: string): void {
  const policy = loadMcpPolicy();
  const strip = <T extends McpGrant>(map: Record<string, T> | undefined) =>
    Object.fromEntries(
      Object.entries(map ?? {}).map(([key, grant]) => [
        key,
        {
          ...grant,
          connections: (grant.connections ?? []).filter(
            (id) => id !== connectionId,
          ),
        },
      ]),
    ) as Record<string, T>;
  saveMcpPolicy({
    ...policy,
    spaces: strip(policy.spaces),
    groups: strip(policy.groups),
    repos: strip(policy.repos),
  });
}

export function mcpIsolate(): boolean {
  return loadMcpPolicy().isolate !== false;
}

export function setMcpIsolate(on: boolean): void {
  saveMcpPolicy({ ...loadMcpPolicy(), isolate: on });
}
