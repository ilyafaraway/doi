// doi fork: Mono layout — the active space's Mono tab is pinned: always
// shown, always first, never closed from the tab strip.

/**
 * Mono ids with a tab. In the Mono layout the active space's Mono always has
 * one, even when it was never opened this run (a space switch lands on its
 * last thread) or its tab was closed (Close Others / Close All / ⌘W).
 */
export function withSpaceMonoTab(
  openMonoIds: readonly string[],
  spaceMonoId: string | undefined,
): string[] {
  if (!spaceMonoId || openMonoIds.includes(spaceMonoId))
    return [...openMonoIds];
  return [spaceMonoId, ...openMonoIds];
}

/** Moves the pinned tab to the front; the rest keep their order. */
export function pinTabFirst<T extends { id: string }>(
  tabs: readonly T[],
  pinnedId: string | undefined,
): T[] {
  const at = pinnedId ? tabs.findIndex((tab) => tab.id === pinnedId) : -1;
  if (at <= 0) return [...tabs];
  return [tabs[at], ...tabs.slice(0, at), ...tabs.slice(at + 1)];
}
