import { useSyncExternalStore } from "react";
import { readFlag, writeFlag } from "../../settings/model/storageFlags";
import { leafIds, type WorkspaceTab } from "./layout";

/**
 * doi fork: "Top tabs per thread". The top bar shows only the current chat
 * tab and the file, site and terminal tabs opened from it. Every other chat
 * lives in the sidebar. A chat tab left for another chat in the same project
 * closes unless something was opened from it, so tabs do not pile up.
 *
 * Which chat tab a file tab belongs to is kept here, outside the author's
 * workspace snapshot, so upstream files stay untouched.
 */
const THREAD_TABS_KEY = "doi.threadTabs";
const THREAD_TABS_EVENT = "doi:thread-tabs-change";
const TAB_OWNERS_KEY = "doi.tabOwners";

export function loadThreadTabs(): boolean {
  return readFlag(THREAD_TABS_KEY) ?? true;
}

export function saveThreadTabs(value: boolean) {
  writeFlag(THREAD_TABS_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(THREAD_TABS_EVENT));
}

function subscribeThreadTabs(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(THREAD_TABS_EVENT, onStoreChange);
  return () => window.removeEventListener(THREAD_TABS_EVENT, onStoreChange);
}

export function useThreadTabs(): boolean {
  return useSyncExternalStore(subscribeThreadTabs, loadThreadTabs, () => true);
}

/** File tab id → id of the chat tab it was opened from. */
export type TabOwners = Readonly<Record<string, string>>;

export function loadTabOwners(): TabOwners {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(TAB_OWNERS_KEY) ?? "{}",
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

export function saveTabOwners(owners: TabOwners) {
  try {
    localStorage.setItem(TAB_OWNERS_KEY, JSON.stringify(owners));
  } catch {
    // Losing owners only shows a file tab beside another chat.
  }
}

/** A chat tab holds at least one conversation pane. File, site and terminal
 * tabs hold only editor or terminal panes. */
export function isChatTab(tab: WorkspaceTab): boolean {
  const surfaces = new Set([
    ...tab.editorPanes.map((pane) => pane.id),
    ...(tab.terminalPanes ?? []).map((pane) => pane.id),
  ]);
  return leafIds(tab.layout).some((id) => !surfaces.has(id));
}

/** The chat whose tabs the top bar shows: the active chat tab, else the
 * last chat tab used here, else the one the active file tab came from. */
export function currentThreadTabId({
  tabs,
  activeTabId,
  lastChatTabId,
  owners,
}: {
  tabs: readonly WorkspaceTab[];
  activeTabId: string;
  lastChatTabId: string | null;
  owners: TabOwners;
}): string | null {
  const active = tabs.find((tab) => tab.id === activeTabId);
  if (active && isChatTab(active)) return active.id;
  const has = (id: string | null | undefined) =>
    !!id && tabs.some((tab) => tab.id === id);
  if (has(lastChatTabId)) return lastChatTabId;
  const owner = owners[activeTabId];
  return has(owner) ? owner : null;
}

/** Project tabs narrowed to the current chat and what was opened from it.
 * Without a current chat the project's tabs show as before. */
export function filterThreadTabs(
  tabs: WorkspaceTab[],
  activeTabId: string,
  threadTabId: string | null,
  owners: TabOwners,
): WorkspaceTab[] {
  if (!threadTabId) return tabs;
  return tabs.filter(
    (tab) =>
      tab.id === activeTabId ||
      tab.id === threadTabId ||
      owners[tab.id] === threadTabId,
  );
}

/** Give new file tabs in `scope` (the current project's tabs) to `ownerId`
 * and forget closed tabs. File tabs whose chat was closed go to `ownerId`
 * too, so they never get lost. Returns the same object when nothing changed. */
export function stampTabOwners(
  tabs: readonly WorkspaceTab[],
  owners: TabOwners,
  ownerId: string | null,
  scope: readonly WorkspaceTab[] = tabs,
): TabOwners {
  const open = new Set(tabs.map((tab) => tab.id));
  const next: Record<string, string> = {};
  let changed = false;
  for (const [id, owner] of Object.entries(owners)) {
    if (open.has(id)) next[id] = owner;
    else changed = true;
  }
  const inScope = new Set(scope.map((tab) => tab.id));
  for (const tab of tabs) {
    if (isChatTab(tab)) {
      if (next[tab.id]) {
        delete next[tab.id];
        changed = true;
      }
      continue;
    }
    const owner = next[tab.id];
    if (owner && open.has(owner)) continue;
    if (!ownerId || !inScope.has(tab.id)) continue;
    next[tab.id] = ownerId;
    changed = true;
  }
  return changed ? next : owners;
}

/** A chat tab that can close quietly when the owner moves to another chat:
 * one conversation, nothing opened beside it or from it. */
export function isPlainChatTab(
  tab: WorkspaceTab,
  owners: TabOwners,
): boolean {
  if (!isChatTab(tab)) return false;
  if (leafIds(tab.layout).length !== 1) return false;
  if (tab.editorPanes.some((pane) => pane.files.length > 0)) return false;
  if ((tab.terminalPanes ?? []).some((pane) => pane.files.length > 0))
    return false;
  if (tab.diffOpen) return false;
  return !Object.values(owners).includes(tab.id);
}
