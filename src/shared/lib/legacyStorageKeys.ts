/**
 * doi fork: settings were saved under `monocode.` / `monocode:` keys before
 * the rename. Copy each one to the same name with a `doi` prefix, once,
 * before anything reads settings. The old keys are never changed or removed
 * and stay behind as a backup.
 *
 * One-time on purpose: the app deletes some keys on purpose (cleared
 * settings, finished internal migrations). Copying on every launch would
 * bring those back from the old keys.
 */
export const LEGACY_STORAGE_MIGRATED_KEY = "doi.legacyStorageMigrated.v1";

const LEGACY = "monocode";
const CURRENT = "doi";

function isLegacyKey(key: string): boolean {
  return key.startsWith(`${LEGACY}.`) || key.startsWith(`${LEGACY}:`);
}

export function migrateLegacyStorageKeys(
  storage: Storage | null | undefined = globalThis.localStorage,
): void {
  try {
    if (!storage || storage.getItem(LEGACY_STORAGE_MIGRATED_KEY) != null)
      return;
    // Collect first: writing while walking by index shifts the indexes.
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key != null && isLegacyKey(key)) keys.push(key);
    }
    let complete = true;
    for (const key of keys) {
      const next = CURRENT + key.slice(LEGACY.length);
      try {
        if (storage.getItem(next) != null) continue;
        const value = storage.getItem(key);
        if (value != null) storage.setItem(next, value);
      } catch {
        complete = false;
      }
    }
    // Only a full copy counts as done; otherwise try again next launch.
    if (complete) storage.setItem(LEGACY_STORAGE_MIGRATED_KEY, "1");
  } catch {
    // Storage unavailable: nothing to carry over in this window.
  }
}
