// doi fork: which project a session folder belongs to.
import { isEqualOrInside, pathKey } from "../../../shared/lib/paths";
import { loadProjectGroupAssignments } from "./projectGroups";

/**
 * A worktree counts as its repository: doi puts them in
 * `<repo>-worktrees/<name>`, Claude Code in `<repo>/.claude/worktrees/<name>`.
 * `extra` lists further folders that have settings of their own.
 */
export function projectForCwd(cwd: string, extra: readonly string[] = []): string {
  const key = pathKey(cwd);
  const sibling = /^(.+)-worktrees\/[^/]+(?:\/.*)?$/.exec(key);
  if (sibling) return sibling[1];
  let best: string | undefined;
  for (const path of [...Object.keys(loadProjectGroupAssignments()), ...extra]) {
    if (isEqualOrInside(key, path) && (!best || path.length > best.length)) {
      best = path;
    }
  }
  return best ?? key;
}
