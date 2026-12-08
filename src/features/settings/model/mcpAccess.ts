/**
 * doi fork: per-project MCP access.
 *
 * doi keeps its own list of MCP connections (see `src-tauri/src/mcp_access.rs`).
 * Here lives who may use them: grants per project folder and per project
 * group. A project gets its own grants plus its group's. Nothing is granted
 * by default, so a new project starts with no MCP at all.
 *
 * Claude Code and Codex sessions are started with only the granted servers.
 * Other harnesses still read their own config files.
 */
import { invoke } from "@tauri-apps/api/core";
import { isEqualOrInside, pathKey } from "../../../shared/lib/paths";
import { loadProjectGroupAssignments } from "../../projects/model/projectGroups";

const KEY = "doi.mcpAccess.v1";
const CHANGE_EVENT = "doi-mcp-access-changed";

/** Grant id for the claude.ai connectors of the Claude account in use. */
export const CLAUDE_AI_CONNECTORS = "@claude.ai";

export type McpVaultEntry = {
  id: string;
  name: string;
  transport: string;
  /** Only projects in this group may use the connection. */
  ownerGroupId?: string;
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
  serverIds: string[];
  claudeAi: boolean;
  groupId?: string;
};

type Stored = {
  /** Off: sessions load MCP the old way, from the CLI config files. */
  enabled?: boolean;
  grants?: Record<string, string[]>;
};

function read(): Stored {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Stored) : {};
  } catch {
    return {};
  }
}

function write(next: Stored): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the change just does not stick.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function mcpAccessEnabled(): boolean {
  return read().enabled !== false;
}

export function setMcpAccessEnabled(enabled: boolean): void {
  write({ ...read(), enabled });
}

export function projectGrantKey(path: string): string {
  return `project:${pathKey(path)}`;
}

export function groupGrantKey(groupId: string): string {
  return `group:${groupId}`;
}

export function grantedIds(key: string): string[] {
  const ids = read().grants?.[key];
  return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
}

export function setGrant(key: string, id: string, granted: boolean): void {
  const stored = read();
  const grants = { ...stored.grants };
  const current = new Set(grants[key] ?? []);
  if (granted) current.add(id);
  else current.delete(id);
  if (current.size) grants[key] = [...current];
  else delete grants[key];
  write({ ...stored, grants });
}

/** Drop a removed connection from every project and group. */
export function forgetGrantedId(id: string): void {
  const stored = read();
  const grants: Record<string, string[]> = {};
  for (const [key, ids] of Object.entries(stored.grants ?? {})) {
    const kept = ids.filter((granted) => granted !== id);
    if (kept.length) grants[key] = kept;
  }
  write({ ...stored, grants });
}

/** Follow a project rename so its grants are not orphaned. */
export function rebaseMcpGrants(from: string, to: string): void {
  const stored = read();
  const fromKey = projectGrantKey(from);
  const moved = stored.grants?.[fromKey];
  if (!moved) return;
  const grants = { ...stored.grants };
  delete grants[fromKey];
  const toKey = projectGrantKey(to);
  grants[toKey] = [...new Set([...(grants[toKey] ?? []), ...moved])];
  write({ ...stored, grants });
}

export function clearMcpGrants(project: string): void {
  const stored = read();
  const key = projectGrantKey(project);
  if (!stored.grants?.[key]) return;
  const grants = { ...stored.grants };
  delete grants[key];
  write({ ...stored, grants });
}

/**
 * The project a session folder belongs to. A worktree counts as its
 * repository: doi puts them in `<repo>-worktrees/<name>`, Claude Code in
 * `<repo>/.claude/worktrees/<name>`.
 */
export function mcpProjectForCwd(cwd: string): string {
  const key = pathKey(cwd);
  const sibling = /^(.+)-worktrees\/[^/]+(?:\/.*)?$/.exec(key);
  if (sibling) return sibling[1];
  const known = new Set<string>(Object.keys(loadProjectGroupAssignments()));
  for (const grantKey of Object.keys(read().grants ?? {})) {
    if (grantKey.startsWith("project:")) known.add(grantKey.slice(8));
  }
  let best: string | undefined;
  for (const path of known) {
    if (isEqualOrInside(key, path) && (!best || path.length > best.length)) {
      best = path;
    }
  }
  return best ?? key;
}

/** What a session in `cwd` may load, or undefined when isolation is off. */
export function mcpAccessForCwd(cwd: string): McpAccess | undefined {
  if (!mcpAccessEnabled()) return undefined;
  const project = mcpProjectForCwd(cwd);
  const groupId = loadProjectGroupAssignments()[pathKey(project)];
  const ids = new Set(grantedIds(projectGrantKey(project)));
  if (groupId) for (const id of grantedIds(groupGrantKey(groupId))) ids.add(id);
  const claudeAi = ids.delete(CLAUDE_AI_CONNECTORS);
  return { serverIds: [...ids], claudeAi, ...(groupId ? { groupId } : {}) };
}

export function subscribeMcpAccess(listener: () => void): () => void {
  const storage = (event: StorageEvent) => {
    if (event.key === KEY) listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", storage);
  };
}

// ------------------------------------------------------------ vault calls

export function listMcpVault(): Promise<McpVaultEntry[]> {
  return invoke<McpVaultEntry[]>("mcp_vault_list");
}

export function addMcpVaultEntry(input: {
  name: string;
  config: string;
  ownerGroupId?: string;
}): Promise<McpVaultEntry> {
  return invoke<McpVaultEntry>("mcp_vault_add", {
    name: input.name,
    config: input.config,
    ownerGroupId: input.ownerGroupId ?? null,
  });
}

export function setMcpVaultOwner(
  id: string,
  ownerGroupId: string | undefined,
): Promise<void> {
  return invoke("mcp_vault_set_owner", { id, ownerGroupId: ownerGroupId ?? null });
}

export async function removeMcpVaultEntry(id: string): Promise<void> {
  await invoke("mcp_vault_remove", { id });
  forgetGrantedId(id);
}

export function listMcpVaultCandidates(cwd: string): Promise<McpVaultCandidate[]> {
  return invoke<McpVaultCandidate[]>("mcp_vault_candidates", { cwd });
}

export function importMcpVaultCandidate(
  cwd: string,
  candidate: McpVaultCandidate,
  options: { asName?: string; ownerGroupId?: string } = {},
): Promise<McpVaultEntry> {
  return invoke<McpVaultEntry>("mcp_vault_import", {
    cwd,
    provider: candidate.provider,
    accountId: candidate.accountId ?? null,
    scope: candidate.scope,
    path: candidate.path,
    name: candidate.name,
    asName: options.asName ?? null,
    ownerGroupId: options.ownerGroupId ?? null,
  });
}
