import { useSyncExternalStore } from "react";
import { readFlag, writeFlag } from "./storageFlags";

/**
 * doi fork: the "Mono" layout. It is the Focused (inset) layout with an
 * empty sidebar whose bottom switcher picks a space (see `spaces.ts`); each
 * space opens its own Mono's chat in the main area. Turning it on also turns
 * the inset layout on; Classic, Focused and Contexts turn it off.
 */
const MONO_LAYOUT_KEY = "doi.monoLayout";
const MONO_LAYOUT_EVENT = "doi:mono-layout-change";

export function loadMonoLayout(): boolean {
  return readFlag(MONO_LAYOUT_KEY) ?? false;
}

export function saveMonoLayout(value: boolean) {
  writeFlag(MONO_LAYOUT_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(MONO_LAYOUT_EVENT));
}

export function subscribeMonoLayout(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(MONO_LAYOUT_EVENT, onStoreChange);
  return () => window.removeEventListener(MONO_LAYOUT_EVENT, onStoreChange);
}

export function useMonoLayout(): boolean {
  return useSyncExternalStore(subscribeMonoLayout, loadMonoLayout, () => false);
}
