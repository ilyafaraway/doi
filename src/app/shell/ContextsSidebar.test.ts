// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contextEntryProject, ContextPicker } from "./ContextsSidebar";
import {
  loadContextsLayout,
  saveContextLastProject,
  saveContextsLayout,
} from "../../features/settings/model/contextsLayout";
import {
  loadProjectGroupAssignments,
  projectGroupIdForPath,
  saveProjectGroups,
  setProjectGroupAssignment,
} from "../../features/projects/model/projectGroups";
import { UNGROUPED_CONTEXT } from "../../features/settings/model/contextsLayout";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => null),
  convertFileSrc: (path: string) => path,
}));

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

describe("dragging a project between groups", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function pointer(target: EventTarget, type: string, x: number, y: number) {
    act(() => {
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: x,
          clientY: y,
        }),
      );
    });
  }

  it("moves a project into the group it's dropped on", async () => {
    saveProjectGroups([
      { id: "a", name: "Alpha", collapsed: false },
      { id: "b", name: "Beta", collapsed: false },
    ]);
    const contexts = new Map([
      [
        "a",
        {
          id: "a",
          group: { id: "a", name: "Alpha", collapsed: false },
          projects: ["/work/a1"],
        },
      ],
      [
        "b",
        {
          id: "b",
          group: { id: "b", name: "Beta", collapsed: false },
          projects: ["/work/b1"],
        },
      ],
      [UNGROUPED_CONTEXT, { id: UNGROUPED_CONTEXT, projects: [] }],
    ]);

    await act(async () =>
      root.render(
        createElement(ContextPicker, {
          contexts,
          activeId: "a",
          cwd: "/work/a1",
          onActivate: vi.fn(),
          onSelectProject: vi.fn(),
          onProjectContextMenu: vi.fn(),
          onGroupContextMenu: vi.fn(),
        }),
      ),
    );

    const sections = [...container.querySelectorAll<HTMLElement>("section")];
    expect(sections).toHaveLength(2);
    const [sectionA, sectionB] = sections;
    sectionA.getBoundingClientRect = () => new DOMRect(0, 0, 200, 60);
    sectionB.getBoundingClientRect = () => new DOMRect(0, 100, 200, 60);

    const row = container.querySelector<HTMLButtonElement>(
      'button[title="/work/a1"]',
    )!;
    const captured = new Set<number>();
    row.setPointerCapture = (id) => void captured.add(id);
    row.hasPointerCapture = (id) => captured.has(id);
    row.releasePointerCapture = (id) => void captured.delete(id);
    row.getBoundingClientRect = () => new DOMRect(0, 10, 200, 28);

    pointer(row, "pointerdown", 20, 16);
    // Past the drag threshold, and over Beta's section.
    pointer(window, "pointermove", 20, 120);
    pointer(window, "pointerup", 20, 120);

    expect(
      projectGroupIdForPath("/work/a1", loadProjectGroupAssignments()),
    ).toBe("b");
  });

  it("leaves the project in place when dropped back over its own group", () => {
    saveProjectGroups([{ id: "a", name: "Alpha", collapsed: false }]);
    setProjectGroupAssignment("/work/a1", "a");
    const contexts = new Map([
      [
        "a",
        {
          id: "a",
          group: { id: "a", name: "Alpha", collapsed: false },
          projects: ["/work/a1"],
        },
      ],
      [UNGROUPED_CONTEXT, { id: UNGROUPED_CONTEXT, projects: [] }],
    ]);

    act(() =>
      root.render(
        createElement(ContextPicker, {
          contexts,
          activeId: "a",
          cwd: "/work/a1",
          onActivate: vi.fn(),
          onSelectProject: vi.fn(),
          onProjectContextMenu: vi.fn(),
          onGroupContextMenu: vi.fn(),
        }),
      ),
    );

    const [sectionA] = [...container.querySelectorAll<HTMLElement>("section")];
    sectionA.getBoundingClientRect = () => new DOMRect(0, 0, 200, 60);

    const row = container.querySelector<HTMLButtonElement>(
      'button[title="/work/a1"]',
    )!;
    row.setPointerCapture = () => {};
    row.hasPointerCapture = () => false;
    row.releasePointerCapture = () => {};
    row.getBoundingClientRect = () => new DOMRect(0, 10, 200, 28);

    pointer(row, "pointerdown", 20, 16);
    // Past the drag threshold, but still inside its own (excluded) section.
    pointer(window, "pointermove", 20, 30);
    pointer(window, "pointerup", 20, 30);

    expect(
      projectGroupIdForPath(
        "/work/a1",
        loadProjectGroupAssignments(),
      ),
    ).toBe("a");
  });
});
