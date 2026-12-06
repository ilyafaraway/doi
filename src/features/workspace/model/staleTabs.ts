// doi fork: auto-close chat tabs the owner has not opened for a while.
// The chat itself stays in the sidebar; only its tab goes away.

import { leafIds, type WorkspaceTab } from "./layout";
import { workspaceTabCwd } from "./workspaceTabGroups";
import type { Session } from "../../sessions/model/session";

export const STALE_TAB_MS = 15 * 60 * 1000;

type StaleSession = Pick<
  Session,
  | "id"
  | "cwd"
  | "busy"
  | "backgroundTasks"
  | "queuedMessages"
  | "worktreePreparing"
  | "ephemeral"
  | "inboxAsk"
>;

export type StaleTabInput = {
  tabs: readonly WorkspaceTab[];
  sessions: readonly StaleSession[];
  activeTabId: string;
  /** Last time each tab was the active one. */
  visitedAt: ReadonlyMap<string, number>;
  /** Last time each tab had an agent at work. */
  busyAt: ReadonlyMap<string, number>;
  now: number;
  isMono?: (sessionId: string) => boolean;
  /** Project and working copy a tab belongs to, for the per-project keeper. */
  groupOf?: (tab: WorkspaceTab) => string | null;
  idleMs?: number;
};

/** Chat tabs to close: one plain chat, idle, not opened for `idleMs`.
 * The active tab and each project's most recently opened tab stay, so
 * switching projects still lands where the owner left off. */
export function staleTabIds(input: StaleTabInput): string[] {
  const {
    tabs,
    sessions,
    activeTabId,
    visitedAt,
    busyAt,
    now,
    isMono,
    idleMs = STALE_TAB_MS,
  } = input;
  const groupOf =
    input.groupOf ?? ((tab) => workspaceTabCwd(tab, sessions));

  const keepers = new Map<string, { id: string; at: number }>();
  for (const tab of tabs) {
    const key = groupOf(tab) ?? "~";
    const at = visitedAt.get(tab.id) ?? 0;
    const best = keepers.get(key);
    if (!best || at > best.at) keepers.set(key, { id: tab.id, at });
  }
  const kept = new Set([...keepers.values()].map((entry) => entry.id));

  return tabs
    .filter((tab) => {
      if (tab.id === activeTabId || kept.has(tab.id)) return false;
      const session = plainChatSession(tab, sessions);
      if (!session || isMono?.(session.id)) return false;
      if (agentAtWork(session)) return false;
      const visited = visitedAt.get(tab.id);
      if (visited === undefined) return false;
      const last = Math.max(visited, busyAt.get(tab.id) ?? 0);
      return now - last >= idleMs;
    })
    .map((tab) => tab.id);
}

/** True while the tab's agent is running or has work lined up. */
export function tabAgentAtWork(
  tab: WorkspaceTab,
  sessions: readonly StaleSession[],
): boolean {
  return leafIds(tab.layout).some((id) => {
    const session = sessions.find((entry) => entry.id === id);
    return session ? agentAtWork(session) : false;
  });
}

function agentAtWork(session: StaleSession): boolean {
  return Boolean(
    session.busy ||
      session.worktreePreparing ||
      session.backgroundTasks?.length ||
      session.queuedMessages?.length,
  );
}

/** The tab's only session, when it holds nothing else: no split, files,
 * terminal or diff. Temporary chats are left alone since closing loses them. */
function plainChatSession(
  tab: WorkspaceTab,
  sessions: readonly StaleSession[],
): StaleSession | null {
  if (tab.editorPanes.some((pane) => pane.files.length > 0)) return null;
  if ((tab.terminalPanes ?? []).some((pane) => pane.files.length > 0))
    return null;
  if (tab.diffOpen) return null;
  const ids = leafIds(tab.layout);
  if (ids.length !== 1) return null;
  const session = sessions.find((entry) => entry.id === ids[0]);
  if (!session || session.ephemeral || session.inboxAsk) return null;
  return session;
}
