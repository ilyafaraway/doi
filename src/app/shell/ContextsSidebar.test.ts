// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { contextEntryProject } from "./ContextsSidebar";
import {
  loadContextsLayout,
  saveContextLastProject,
  saveContextsLayout,
} from "../../features/settings/model/contextsLayout";

describe("Contexts layout", () => {
  beforeEach(() => localStorage.clear());

  it("is off until chosen", () => {
    expect(loadContextsLayout()).toBe(false);
    saveContextsLayout(true);
    expect(loadContextsLayout()).toBe(true);
  });

  it("returns to the project last open in a group", () => {
    const context = { id: "work", projects: ["/a", "/b", "/c"] };
    expect(contextEntryProject(context)).toBe("/a");
    saveContextLastProject("work", "/b");
    expect(contextEntryProject(context)).toBe("/b");
  });

  it("falls back to the first project when the last one left the group", () => {
    saveContextLastProject("work", "/gone");
    expect(contextEntryProject({ id: "work", projects: ["/a"] })).toBe("/a");
    expect(contextEntryProject({ id: "work", projects: [] })).toBeUndefined();
  });
});
