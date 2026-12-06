import { describe, expect, it } from "vitest";
import {
  LEGACY_STORAGE_MIGRATED_KEY,
  migrateLegacyStorageKeys,
} from "./legacyStorageKeys";

function fakeStorage(entries: Record<string, string>) {
  const data = new Map(Object.entries(entries));
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
  return { data, storage: storage as Storage };
}

describe("migrateLegacyStorageKeys", () => {
  it("copies old keys to their doi names and leaves the old ones in place", () => {
    const { data, storage } = fakeStorage({
      "monocode.colorScheme": "light",
      "monocode:tab-group:labels": '{"a":"A"}',
      'monocode.remote-command.v1:["p","x"]': "1",
    });
    migrateLegacyStorageKeys(storage);
    expect(data.get("doi.colorScheme")).toBe("light");
    expect(data.get("doi:tab-group:labels")).toBe('{"a":"A"}');
    expect(data.get('doi.remote-command.v1:["p","x"]')).toBe("1");
    expect(data.get("monocode.colorScheme")).toBe("light");
    expect(data.get("monocode:tab-group:labels")).toBe('{"a":"A"}');
    expect(data.get(LEGACY_STORAGE_MIGRATED_KEY)).toBe("1");
  });

  it("never overwrites a value already saved under the new name", () => {
    const { data, storage } = fakeStorage({
      "monocode.colorScheme": "light",
      "doi.colorScheme": "dark",
    });
    migrateLegacyStorageKeys(storage);
    expect(data.get("doi.colorScheme")).toBe("dark");
    expect(data.get("monocode.colorScheme")).toBe("light");
  });

  it("leaves keys without the old prefix alone", () => {
    const { data, storage } = fakeStorage({
      "doi.contextsLayout": "focused",
      "monocodeExtra.value": "x",
      "other:monocode.value": "y",
    });
    migrateLegacyStorageKeys(storage);
    expect([...data.keys()].sort()).toEqual(
      [
        "doi.contextsLayout",
        "monocodeExtra.value",
        "other:monocode.value",
        LEGACY_STORAGE_MIGRATED_KEY,
      ].sort(),
    );
    expect(data.get("doi.contextsLayout")).toBe("focused");
  });

  it("runs once, so a key the app removed later is not brought back", () => {
    const { data, storage } = fakeStorage({ "monocode.chatBackgroundPath": "/a.png" });
    migrateLegacyStorageKeys(storage);
    data.delete("doi.chatBackgroundPath");
    migrateLegacyStorageKeys(storage);
    expect(data.has("doi.chatBackgroundPath")).toBe(false);
    expect(data.get("monocode.chatBackgroundPath")).toBe("/a.png");
  });

  it("retries next launch when a copy fails", () => {
    const { data, storage } = fakeStorage({
      "monocode.a": "1",
      "monocode.b": "2",
    });
    const setItem = storage.setItem.bind(storage);
    let failing = true;
    storage.setItem = (key, value) => {
      if (failing && key === "doi.b") throw new Error("quota");
      setItem(key, value);
    };
    migrateLegacyStorageKeys(storage);
    expect(data.get("doi.a")).toBe("1");
    expect(data.has(LEGACY_STORAGE_MIGRATED_KEY)).toBe(false);
    failing = false;
    migrateLegacyStorageKeys(storage);
    expect(data.get("doi.b")).toBe("2");
    expect(data.get(LEGACY_STORAGE_MIGRATED_KEY)).toBe("1");
  });

  it("does nothing without storage", () => {
    expect(() => migrateLegacyStorageKeys(null)).not.toThrow();
  });
});
