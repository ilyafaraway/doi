import { useSyncExternalStore } from "react";

/**
 * doi fork: Mono layout — each space keeps its own look. The app reads its
 * appearance from fixed storage keys; switching spaces saves the current
 * values under the space being left and puts back the ones saved for the
 * space being entered. The look outside the Mono layout is kept the same way
 * under APP_LOOK, so leaving the layout brings the usual look back.
 */
export const SPACE_APPEARANCE_KEYS = [
  "doi.colorScheme",
  "doi.workspaceTheme",
  "doi.accentColor",
  "doi.themeHue",
  "doi.themeSaturation",
  "doi.themeDarkLightness",
  "doi.sidebarOpacity",
  "doi.sidebarBlur",
  "doi.bodyGlass",
  "doi.chatBackgroundPath",
  "doi.chatBackgroundOpacity",
  "doi.chatBackgroundEmptyOpacity",
  "doi.chatBackgroundSessionOpacity",
  "doi.chatBackgroundScope",
  "doi.newThreadBackgroundEffect",
  "doi.diffPalette",
] as const;

/** Where the look outside the Mono layout is kept. */
export const APP_LOOK = "__app__";

const LOOKS_KEY = "doi.spaceAppearance";
/** Whose look the live keys hold. Shared by every window, like the keys. */
const LIVE_OWNER_KEY = "doi.spaceAppearanceLive";

export function markLiveLook(owner: string): void {
  try {
    localStorage.setItem(LIVE_OWNER_KEY, owner);
  } catch {
    // Then the next switch trusts the window's own idea of the owner.
  }
}

function liveLook(): string | undefined {
  try {
    return localStorage.getItem(LIVE_OWNER_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

type Look = Record<string, string | null>;

function readLooks(): Record<string, Look> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(LOOKS_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, Look>)
      : {};
  } catch {
    return {};
  }
}

function writeLooks(looks: Record<string, Look>): void {
  try {
    localStorage.setItem(LOOKS_KEY, JSON.stringify(looks));
  } catch {
    // Quota: the space keeps whatever look is on screen.
  }
}

/** Saves the look on screen as this space's (or the app's) look. */
export function captureLook(owner: string): void {
  const look: Look = {};
  for (const key of SPACE_APPEARANCE_KEYS) {
    try {
      look[key] = localStorage.getItem(key);
    } catch {
      look[key] = null;
    }
  }
  writeLooks({ ...readLooks(), [owner]: look });
}

/**
 * Puts this owner's saved look into the live keys. Returns false when it has
 * none yet, leaving the look on screen as its starting point.
 */
export function restoreLook(owner: string): boolean {
  const look = readLooks()[owner];
  if (!look) return false;
  for (const key of SPACE_APPEARANCE_KEYS) {
    const value = look[key];
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // Keep going; the rest of the look still applies.
    }
  }
  return true;
}

/** Every saved look's background image and effect, for warming up. */
export function savedBackgrounds(): { path: string; effect: string }[] {
  const seen = new Set<string>();
  const out: { path: string; effect: string }[] = [];
  for (const look of Object.values(readLooks())) {
    const path = look["doi.chatBackgroundPath"];
    if (!path) continue;
    const effect = look["doi.newThreadBackgroundEffect"] ?? "none";
    const key = `${path}|${effect}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path, effect });
  }
  return out;
}

export function forgetLook(owner: string): void {
  const looks = readLooks();
  if (!(owner in looks)) return;
  delete looks[owner];
  writeLooks(looks);
}

/**
 * The look owner on screen: the active space in the Mono layout, otherwise
 * the app. Moving from one owner to another saves the old look first; the
 * very first call only records, since storage already holds the newest look
 * of whoever was on screen when the app last closed.
 */
export function switchLook(from: string | undefined, to: string): boolean {
  if (from === to) return false;
  // Another window may have made this switch already: then the live keys are
  // `to`'s, and saving them as `from`'s would overwrite that space's look.
  const live = liveLook() ?? from;
  if (live === to) return false;
  if (live) captureLook(live);
  markLiveLook(to);
  return restoreLook(to);
}

// The space whose settings the Settings rail has opened (second level).
const SETTINGS_SPACE_EVENT = "doi:settings-space-change";
let settingsSpaceId: string | null = null;

export function openSettingsSpace(id: string | null): void {
  settingsSpaceId = id;
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(SETTINGS_SPACE_EVENT));
}

function subscribeSettingsSpace(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(SETTINGS_SPACE_EVENT, onChange);
  return () => window.removeEventListener(SETTINGS_SPACE_EVENT, onChange);
}

export function useSettingsSpace(): string | null {
  return useSyncExternalStore(
    subscribeSettingsSpace,
    () => settingsSpaceId,
    () => null,
  );
}
