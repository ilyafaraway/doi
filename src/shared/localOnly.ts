/**
 * Fork switch for a from-source build that stays on this Mac.
 *
 * `localOnly()` is true in this fork. It turns off MonoCode's own update
 * feed, the GitHub star prompt, npm checks for newer CLIs, Devin, link
 * previews, and Expo push. Official local agent CLIs, git, Linear, Jira,
 * GitLab, and MCP stay. The phone protocol stays too; only the Expo hop is
 * off. Return false here to restore the upstream behavior.
 */
export function localOnly(): boolean {
  return true;
}

export function localOnlyReason(feature: string): string {
  return `${feature} is off in this local-only build.`;
}
