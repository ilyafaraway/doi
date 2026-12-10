import {
  keybindingPressed,
  matchCustomKeybinding,
  type ShortcutEvent,
} from "./settings";

type AppShortcutEvent = ShortcutEvent & {
  key: string;
  isComposing: boolean;
};

/** command, key, and whether Shift must be held. */
const APP_SHORTCUTS: [string, string, boolean][] = [
  ["App: New Window", "n", true],
  ["App: Open Project", "o", false],
  ["App: Toggle Sidebar", "s", false],
  ["App: Toggle Session Sidebar", "b", true],
  ["App: Toggle Mono", "i", false],
  ["App: Go to File", "p", false],
  ["App: Command Palette", "p", true],
  ["View: Reload", "r", true],
  ["App: Search", "k", false],
  ["App: Settings", ",", false],
  ["App: Find in Files", "f", true],
];

const APP_COMMANDS = new Set(APP_SHORTCUTS.map(([command]) => command));

/**
 * Which app command a key press should run, or null. Ignores the event during
 * IME composition so a chord cannot interrupt a composition, and honours a
 * rebound or disabled shortcut through `keybindingPressed`.
 */
export function resolveAppShortcut(event: AppShortcutEvent): string | null {
  if (event.isComposing) return null;
  // A rebound chord is resolved before the default table, otherwise recording
  // a new combination could never fire, and it may legitimately be Alt-only.
  const custom = matchCustomKeybinding(event);
  if (custom && APP_COMMANDS.has(custom))
    return keybindingPressed(custom, event, false) ? custom : null;
  if (!event.metaKey && !event.ctrlKey) return null;
  if (event.altKey) return null;
  const key = event.key.toLowerCase();
  for (const [command, expected, shift] of APP_SHORTCUTS) {
    if (key !== expected || event.shiftKey !== shift) continue;
    return keybindingPressed(command, event, true) ? command : null;
  }
  return null;
}

/**
 * doi fork: Toggle Sidebar sits on ⌘S, which the file editor uses to save.
 * True when that chord is pressed inside the editor, so the app leaves it to
 * the editor's own keymap.
 */
export function isEditorSaveChord(
  command: string,
  event: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "target">,
): boolean {
  if (command !== "App: Toggle Sidebar") return false;
  if (event.code !== "KeyS" || event.altKey || event.shiftKey) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  const target = event.target;
  return (
    typeof Element !== "undefined" &&
    target instanceof Element &&
    !!target.closest(".cm-editor")
  );
}

let editorSaveAt = -Infinity;

/** The editor just took ⌘S; the native menu's copy of it must not toggle. */
export function noteEditorSave() {
  editorSaveAt = performance.now();
}

export function editorSaveJustPressed(): boolean {
  return performance.now() - editorSaveAt < 500;
}
