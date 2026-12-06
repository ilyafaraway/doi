import { useSyncExternalStore } from "react";
import { pathKey } from "../../../shared/lib/paths";
import { readFlag, writeFlag } from "./storageFlags";

/**
 * doi fork: the "Contexts" layout. It is the Focused (inset) layout plus a
 * project-group switcher: the sidebar title names the active group, a strip
 * under it lists that group's projects, and Settings moves to the title bar.
 * Turning it on also turns the inset layout on; turning Focused or Classic on
 * turns it off.
 */
const CONTEXTS_LAYOUT_KEY = "doi.contextsLayout";
const CONTEXTS_LAYOUT_EVENT = "doi:contexts-layout-change";
const LAST_PROJECT_KEY = "doi.contextLastProject";

export function loadContextsLayout(): boolean {
  return readFlag(CONTEXTS_LAYOUT_KEY) ?? false;
}

export function saveContextsLayout(value: boolean) {
  writeFlag(CONTEXTS_LAYOUT_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CONTEXTS_LAYOUT_EVENT));
}

export function subscribeContextsLayout(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(CONTEXTS_LAYOUT_EVENT, onStoreChange);
  return () => window.removeEventListener(CONTEXTS_LAYOUT_EVENT, onStoreChange);
}

export function useContextsLayout(): boolean {
  return useSyncExternalStore(
    subscribeContextsLayout,
    loadContextsLayout,
    () => false,
  );
}

/** Key for projects outside any group, which form their own context. */
export const UNGROUPED_CONTEXT = "";

function readLastProjects(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(LAST_PROJECT_KEY) ?? "{}",
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

/** The project last open in a context, so switching back returns to it. */
export function loadContextLastProject(contextId: string): string | undefined {
  const value = readLastProjects()[contextId];
  return typeof value === "string" && value ? value : undefined;
}

export function saveContextLastProject(contextId: string, path: string) {
  const all = readLastProjects();
  if (all[contextId] && pathKey(all[contextId]) === pathKey(path)) return;
  all[contextId] = path;
  try {
    localStorage.setItem(LAST_PROJECT_KEY, JSON.stringify(all));
  } catch {
    // Remembering is a convenience; switching still works without it.
  }
}
