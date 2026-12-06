import { looksLikeProject, sameProjectPath } from "./recents";

/**
 * Whether something filed under `path` belongs in a view scoped to `scope`.
 * No scope keeps everything. Anything not filed under a project (a project-
 * less note, a team-level Linear or Jira issue) belongs to every project, so
 * scoping never hides it.
 */
export function inProjectScope(
  path: string | null | undefined,
  scope: string | undefined,
): boolean {
  if (!scope) return true;
  if (!path || !looksLikeProject(path)) return true;
  return sameProjectPath(path, scope);
}

/** Same as {@link inProjectScope}, but the scope is a group's project paths
 * (`null`/empty keeps everything, like no scope). */
export function inProjectGroupScope(
  path: string | null | undefined,
  scope: readonly string[] | null | undefined,
): boolean {
  if (scope == null) return true;
  if (!path || !looksLikeProject(path)) return true;
  return scope.some((candidate) => sameProjectPath(path, candidate));
}
