/**
 * doi fork: MCP connections kept by doi, and what a session may load.
 *
 * Each connection belongs to one profile (see `profiles.ts`). A Claude Code
 * or Codex session gets its project's profile's connections, minus the ones
 * that project switched off. A project without a profile gets none.
 */
import { invoke } from "@tauri-apps/api/core";
import {
  excludedConnections,
  profileById,
  profileIdForProject,
  profilesIsolate,
  projectForCwd,
} from "../../profiles/model/profiles";
import { spaceForProject } from "../../spaces/model/spaces";

export type McpVaultEntry = {
  id: string;
  name: string;
  transport: string;
  profileId?: string;
  source?: string;
};

export type McpVaultCandidate = {
  provider: "claude" | "codex" | "cursor";
  accountId?: string;
  scope: string;
  path: string;
  name: string;
  transport: string;
  imported: boolean;
};

/** What `harness_spawn` gets. */
export type McpAccess = {
  profileId?: string;
  excludedIds: string[];
  claudeAi: boolean;
  /** doi fork: the Yab space the session's browser is locked to. */
  yabSpace?: string;
};

/** What a session in `cwd` may load, or undefined when isolation is off. */
export function mcpAccessForCwd(cwd: string): McpAccess | undefined {
  if (!profilesIsolate()) return undefined;
  const project = projectForCwd(cwd);
  const profileId = profileIdForProject(project);
  const yabSpace = spaceForProject(project)?.yabSpace;
  const yab = yabSpace ? { yabSpace } : {};
  if (!profileId) return { excludedIds: [], claudeAi: false, ...yab };
  return {
    ...yab,
    profileId,
    excludedIds: excludedConnections(project),
    claudeAi: profileById(profileId)?.claudeAi === true,
  };
}

/** doi fork: the spaces in the Yab browser; empty without Yab. */
export function listYabSpaces(): Promise<string[]> {
  return invoke<string[]>("yab_space_names");
}

export function listMcpVault(): Promise<McpVaultEntry[]> {
  return invoke<McpVaultEntry[]>("mcp_vault_list");
}

export function addMcpVaultEntry(input: {
  name: string;
  config: string;
  profileId: string;
}): Promise<McpVaultEntry> {
  return invoke<McpVaultEntry>("mcp_vault_add", input);
}

export function moveMcpVaultEntry(id: string, profileId: string): Promise<void> {
  return invoke("mcp_vault_set_profile", { id, profileId });
}

export function removeMcpVaultEntry(id: string): Promise<void> {
  return invoke("mcp_vault_remove", { id });
}

export function listMcpVaultCandidates(cwd: string): Promise<McpVaultCandidate[]> {
  return invoke<McpVaultCandidate[]>("mcp_vault_candidates", { cwd });
}

export function importMcpVaultCandidate(
  cwd: string,
  candidate: McpVaultCandidate,
  options: { asName?: string; profileId: string },
): Promise<McpVaultEntry> {
  return invoke<McpVaultEntry>("mcp_vault_import", {
    cwd,
    provider: candidate.provider,
    accountId: candidate.accountId ?? null,
    scope: candidate.scope,
    path: candidate.path,
    name: candidate.name,
    asName: options.asName ?? null,
    profileId: options.profileId,
  });
}
