import { useSyncExternalStore } from "react";

/**
 * doi fork: Mono layout — the sidebar lists the space's threads by where they
 * stand instead of by age: Needs you, Working, Done, then a collapsed Archive.
 *
 * Done means finished and not yet read. Once read and left, a thread drops to
 * Archive; a new message sets it working again, so it climbs back by itself.
 * Nothing here archives a session for real: Archive also holds the sessions
 * archived the usual way.
 */
export type MonoWorkSection = "needs" | "working" | "done" | "archive";

export const MONO_WORK_SECTIONS: readonly MonoWorkSection[] = [
  "needs",
  "working",
  "done",
  "archive",
];

/** Worst first: a group shows the state that most needs a look. */
const RANK: Record<MonoWorkSection, number> = {
  needs: 0,
  working: 1,
  done: 2,
  archive: 3,
};

export type MonoWorkState = {
  needsInput: boolean;
  busy: boolean;
  unseenDone: boolean;
  draft: boolean;
};

/** Where one session stands on its own. */
export function monoWorkSection(state: MonoWorkState): MonoWorkSection {
  if (state.needsInput || state.draft) return "needs";
  if (state.busy) return "working";
  if (state.unseenDone) return "done";
  return "archive";
}

/** The worst of several sections, for a thread and the ones it started. */
export function worstMonoWorkSection(
  sections: readonly MonoWorkSection[],
): MonoWorkSection {
  let worst: MonoWorkSection = "archive";
  for (const section of sections)
    if (RANK[section] < RANK[worst]) worst = section;
  return worst;
}

/**
 * The open thread keeps the section it had when it was opened, so reading a
 * finished thread does not pull its row away mid-read. A state that needs
 * more attention (a question, new work) still moves it at once.
 */
export function stickyMonoWorkSection(
  live: MonoWorkSection,
  pinned: MonoWorkSection | undefined,
): MonoWorkSection {
  if (!pinned) return live;
  return RANK[live] < RANK[pinned] ? live : pinned;
}

// ── Counts for the badges over the Mono chat ─────────────────────────────

export type MonoWorkCounts = { needs: number; working: number; done: number };

const EMPTY: MonoWorkCounts = { needs: 0, working: 0, done: 0 };
let counts: MonoWorkCounts = EMPTY;
const listeners = new Set<() => void>();

/** The sidebar publishes what it lists, so the badges never disagree. */
export function publishMonoWorkCounts(next: MonoWorkCounts) {
  if (
    next.needs === counts.needs &&
    next.working === counts.working &&
    next.done === counts.done
  )
    return;
  counts = next;
  for (const listener of listeners) listener();
}

export function useMonoWorkCounts(): MonoWorkCounts {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => counts,
    () => EMPTY,
  );
}

// ── Repository filter ─────────────────────────────────────────────────────

const HIDDEN_REPOS_KEY = "doi.monoHiddenRepos.v1";

export function loadMonoHiddenRepos(): string[] {
  try {
    const raw = localStorage.getItem(HIDDEN_REPOS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export function saveMonoHiddenRepos(paths: readonly string[]) {
  try {
    localStorage.setItem(HIDDEN_REPOS_KEY, JSON.stringify(paths));
  } catch {
    // Storage full or unavailable: the filter lasts for this run only.
  }
}

const ARCHIVE_OPEN_KEY = "doi.monoArchiveOpen.v1";

export function loadMonoArchiveOpen(): boolean {
  try {
    return localStorage.getItem(ARCHIVE_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveMonoArchiveOpen(open: boolean) {
  try {
    localStorage.setItem(ARCHIVE_OPEN_KEY, open ? "1" : "0");
  } catch {
    // Ignore: it only remembers a fold.
  }
}
