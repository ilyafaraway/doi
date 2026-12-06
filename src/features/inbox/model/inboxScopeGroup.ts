/** doi fork: the Inbox's own group filter in the Contexts layout. Independent
 * of the sidebar's active group, so "All" stays reachable even though the
 * sidebar has no such option. */
const KEY = "doi.inboxScopeGroup";

/** Pseudo-group id meaning "every group, unfiltered". The default. */
export const ALL_PROJECTS_GROUP = "__all__";

export function loadInboxScopeGroup(): string {
  try {
    return localStorage.getItem(KEY) || ALL_PROJECTS_GROUP;
  } catch {
    return ALL_PROJECTS_GROUP;
  }
}

export function saveInboxScopeGroup(groupId: string): void {
  try {
    localStorage.setItem(KEY, groupId);
  } catch {
    // ignore
  }
}
