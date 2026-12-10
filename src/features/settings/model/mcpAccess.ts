/**
 * doi fork: MCP connections kept by doi, and what a session may load.
 *
 * Connections are added to doi once; each space ticks the ones its
 * repositories get (see `spaces/model/mcpPolicy.ts`). A Claude Code or Codex
 * session gets exactly those. A repository nothing was ticked for gets none.
 */
import { invoke } from "@tauri-apps/api/core";
import { projectForCwd } from "../../projects/model/projectForCwd";
import {
  loadMcpPolicy,
  mcpGrantFor,
  mcpIsolate,
} from "../../spaces/model/mcpPolicy";
import { spaceForProject } from "../../spaces/model/spaces";

export type McpVaultEntry = {
  id: string;
  name: string;
  transport: string;
  /** The profile it came from before profiles were removed; a hint only. */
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
  connectionIds: string[];
  claudeAi: boolean;
  /** doi fork: the Yab space the session's browser is locked to. */
  yabSpace?: string;
};

/** What a session in `cwd` may load, or undefined when isolation is off. */
export function mcpAccessForCwd(cwd: string): McpAccess | undefined {
  if (!mcpIsolate()) return undefined;
  const project = projectForCwd(cwd, Object.keys(loadMcpPolicy().repos ?? {}));
  const grant = mcpGrantFor(project);
  const yabSpace = spaceForProject(project)?.yabSpace;
  return {
    connectionIds: [...grant.connections].sort(),
    claudeAi: grant.claudeAi === true,
    ...(yabSpace ? { yabSpace } : {}),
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
}): Promise<McpVaultEntry> {
  return invoke<McpVaultEntry>("mcp_vault_add", input);
}

export function removeMcpVaultEntry(id: string): Promise<void> {
  return invoke("mcp_vault_remove", { id });
}

export function listMcpVaultCandidates(
  cwd: string,
): Promise<McpVaultCandidate[]> {
  return invoke<McpVaultCandidate[]>("mcp_vault_candidates", { cwd });
}

export function importMcpVaultCandidate(
  cwd: string,
  candidate: McpVaultCandidate,
  options: { asName?: string },
): Promise<McpVaultEntry> {
  return invoke<McpVaultEntry>("mcp_vault_import", {
    cwd,
    provider: candidate.provider,
    accountId: candidate.accountId ?? null,
    scope: candidate.scope,
    path: candidate.path,
    name: candidate.name,
    asName: options.asName ?? null,
  });
}
