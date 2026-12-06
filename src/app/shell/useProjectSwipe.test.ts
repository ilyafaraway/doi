// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement, startTransition, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  attachProjectSwipe,
  useProjectSwipe,
  type ProjectSwipeCommit,
} from "./useProjectSwipe";

let root: HTMLDivElement;
let detach: () => void;
let cwd: string;
let change: ReturnType<typeof vi.fn>;
let end: ReturnType<typeof vi.fn>;
let reactRoot: Root | undefined;
const projects = ["/work/alpha", "remote://host/work/beta", "/work/gamma"];
// Wide enough that the commit threshold (a third of this) sits clear of the
// axis-lock distance, so a test can land a drag between the two on purpose.
const WIDTH = 150;

function wheel(
  deltaX: number,
  deltaY = 0,
  init: WheelEventInit = {},
  target: Element = root,
) {
  const event = new WheelEvent("wheel", {
    deltaX,
    deltaY,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  // happy-dom's WheelEvent extends UIEvent and omits mouse modifiers.
  for (const key of ["ctrlKey", "metaKey", "altKey", "shiftKey"] as const) {
    Object.defineProperty(event, key, { value: init[key] ?? false });
  }
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(performance, "now").mockImplementation(() => Date.now());
  root = document.createElement("div");
  Object.defineProperty(root, "clientWidth", {
    value: WIDTH,
    configurable: true,
  });
  document.body.append(root);
  cwd = projects[1];
  change = vi.fn();
  end = vi.fn((commit: ProjectSwipeCommit | null) => {
    if (commit) cwd = commit.neighborPath;
  });
  detach = attachProjectSwipe(root, () => ({
    cwd,
    projects,
    onDragChange: change,
    onDragEnd: end,
  }));
});
afterEach(() => {
  if (reactRoot) act(() => reactRoot!.unmount());
  reactRoot = undefined;
  detach();
  root.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("tracks the drag live, without committing until the gesture ends", () => {
  wheel(25);
  expect(change).toHaveBeenLastCalledWith({
    x: 25,
    direction: 1,
    distance: WIDTH,
    neighborPath: projects[2],
  });
  expect(end).not.toHaveBeenCalled();
  wheel(10);
  expect(change).toHaveBeenLastCalledWith({
    x: 35,
    direction: 1,
    distance: WIDTH,
    neighborPath: projects[2],
  });
  expect(end).not.toHaveBeenCalled();
});

it("commits to the neighbor once released past the commit distance", () => {
  wheel(25);
  expect(wheel(30).defaultPrevented).toBe(true);
  expect(end).not.toHaveBeenCalled();
  vi.advanceTimersByTime(250);
  expect(end).toHaveBeenCalledExactlyOnceWith({
    direction: 1,
    neighborPath: projects[2],
  });
});

it("snaps back instead of committing when released under the commit distance", () => {
  wheel(25);
  vi.advanceTimersByTime(250);
  expect(change).toHaveBeenLastCalledWith(null);
  expect(end).toHaveBeenCalledExactlyOnceWith(null);
});

it("keeps tracking through a momentum tail and resolves only once it goes quiet", () => {
  wheel(25);
  for (let i = 0; i < 10; i++) {
    vi.advanceTimersByTime(30); // well under the idle gap
    wheel(5);
  }
  expect(end).not.toHaveBeenCalled();
  vi.advanceTimersByTime(250);
  expect(end).toHaveBeenCalledExactlyOnceWith({
    direction: 1,
    neighborPath: projects[2],
  });

  cwd = projects[2];
  wheel(-70);
  vi.advanceTimersByTime(250);
  expect(end).toHaveBeenCalledTimes(2);
  expect(end).toHaveBeenLastCalledWith({
    direction: -1,
    neighborPath: projects[1],
  });
});

it("never starts a drag past either boundary or from a non-project view", () => {
  for (const [path, delta] of [
    [projects[0], -80],
    [projects[2], 80],
    ["~", 80],
  ] as const) {
    cwd = path;
    vi.advanceTimersByTime(250);
    expect(wheel(delta).defaultPrevented).toBe(true);
  }
  vi.advanceTimersByTime(250);
  expect(change).not.toHaveBeenCalled();
  expect(end).not.toHaveBeenCalled();
});

it("keeps a vertical or diagonal gesture scrolling even when its tail turns horizontal", () => {
  expect(wheel(3, 25).defaultPrevented).toBe(false);
  expect(wheel(90, 2).defaultPrevented).toBe(false);
  vi.advanceTimersByTime(250);
  expect(wheel(70, 60).defaultPrevented).toBe(false);
  expect(change).not.toHaveBeenCalled();
  expect(end).not.toHaveBeenCalled();
});

it.each(["ctrlKey", "metaKey", "altKey", "shiftKey"])(
  "preserves modified wheel gestures (%s)",
  (modifier) => {
    expect(wheel(80, 0, { [modifier]: true }).defaultPrevented).toBe(false);
    wheel(80);
    expect(change).not.toHaveBeenCalled();
  },
);

it.each(["input", "textarea", "select", "div"])(
  "preserves editing in %s",
  (tag) => {
    const target = document.createElement(tag);
    if (tag === "div") target.setAttribute("contenteditable", "true");
    root.append(target);
    expect(wheel(80, 0, {}, target).defaultPrevented).toBe(false);
    expect(change).not.toHaveBeenCalled();
  },
);

it("reserves a nested horizontal scroller, including at its edge and over SVGs", () => {
  const scroller = document.createElement("div");
  scroller.style.overflowX = "auto";
  Object.defineProperties(scroller, {
    clientWidth: { value: 100 },
    scrollWidth: { value: 200 },
    scrollLeft: { value: 100 },
  });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  scroller.append(svg);
  root.append(scroller);
  expect(wheel(80, 0, {}, svg).defaultPrevented).toBe(false);
  expect(change).not.toHaveBeenCalled();
});

it("normalizes line deltas and matches project paths with trailing slashes", () => {
  cwd = projects[0] + "/";
  wheel(4, 0, { deltaMode: 1 });
  expect(change).toHaveBeenLastCalledWith({
    x: 64,
    direction: 1,
    distance: WIDTH,
    neighborPath: projects[1],
  });
});

it("detaches the listener", () => {
  detach();
  expect(wheel(80).defaultPrevented).toBe(false);
  expect(change).not.toHaveBeenCalled();
});

it("only exposes committed project options to the wheel listener", async () => {
  detach();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  reactRoot = createRoot(root);
  const suspended = new Promise<never>(() => {});
  const attemptedRender = vi.fn();
  function View({
    project,
    suspend = false,
  }: {
    project: string;
    suspend?: boolean;
  }) {
    const ref = useProjectSwipe(true, {
      cwd: project,
      projects,
      onDragChange: change,
      onDragEnd: end,
    });
    if (suspend) {
      attemptedRender();
      throw suspended;
    }
    return createElement("div", { ref, "data-swipe-root": true });
  }
  const view = (project: string, suspend = false) =>
    createElement(
      Suspense,
      { fallback: "Loading" },
      createElement(View, { project, suspend }),
    );
  await act(async () => reactRoot!.render(view(projects[1])));
  await act(async () => {
    startTransition(() => reactRoot!.render(view(projects[0], true)));
  });
  expect(attemptedRender).toHaveBeenCalled();
  const target = root.querySelector("[data-swipe-root]")!;
  act(() => {
    wheel(60, 0, {}, target);
  });
  vi.advanceTimersByTime(250);
  expect(end).toHaveBeenCalledExactlyOnceWith({
    direction: 1,
    neighborPath: projects[2],
  });

  // A later committed update must become visible without reattaching/resetting
  // the listener's momentum guard.
  await act(async () => reactRoot!.render(view(projects[0])));
  act(() => {
    wheel(60, 0, {}, target);
  });
  vi.advanceTimersByTime(250);
  expect(end).toHaveBeenCalledTimes(2);
  expect(end).toHaveBeenLastCalledWith({
    direction: 1,
    neighborPath: projects[1],
  });
});
