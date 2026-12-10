// doi fork: remembers which MCP access each agent process started with.
import { mcpAccessForCwd } from "../../../features/settings/model/mcpAccess";

const spawned = new Map<string, { cwd: string; access: string }>();

export function noteSpawnedMcp(sessionId: string, cwd: string): void {
  spawned.set(sessionId, {
    cwd,
    access: JSON.stringify(mcpAccessForCwd(cwd) ?? null),
  });
}

export function forgetSpawnedMcp(sessionId: string): void {
  spawned.delete(sessionId);
}

/** True when the running process no longer matches what is allowed now. */
export function mcpAccessChanged(sessionId: string): boolean {
  const known = spawned.get(sessionId);
  return (
    !!known &&
    JSON.stringify(mcpAccessForCwd(known.cwd) ?? null) !== known.access
  );
}
