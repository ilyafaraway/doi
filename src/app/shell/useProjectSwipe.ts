import { useCallback, useLayoutEffect, useRef } from "react";
import { sameProjectPath } from "../../features/projects/model/recents";

/** A live drag frame: the panel should sit exactly `x` px off its rest position. */
export type ProjectSwipeDrag = {
  x: number;
  direction: 1 | -1;
  /** The sidebar's own width, the reference the caller scales its animation to. */
  distance: number;
  neighborPath: string;
};

export type ProjectSwipeCommit = {
  direction: 1 | -1;
  neighborPath: string;
};

type ProjectSwipeOptions = {
  cwd: string;
  projects: readonly string[];
  /** Fired on every qualifying wheel tick while a drag is live; `null` clears it. */
  onDragChange?: (drag: ProjectSwipeDrag | null) => void;
  /** Fired once the gesture settles: a neighbor to commit to, or `null` to snap back. */
  onDragEnd?: (commit: ProjectSwipeCommit | null) => void;
};

// How long a gesture can go quiet before it counts as released. Trackpad
// momentum keeps firing decaying wheel events well after fingers lift, so
// this also doubles as the wait for that tail to settle.
const GESTURE_IDLE_MS = 220;
// How far, as a fraction of the sidebar's width, a released drag must have
// travelled to commit to the neighbor instead of snapping back.
const COMMIT_FRACTION = 1 / 3;
// How far the gesture must travel before its axis (horizontal swipe vs.
// vertical/diagonal scroll) is locked in. A trackpad's first few pixels are
// noisy (finger landing, slight diagonal drift), so deciding too early on a
// deliberate horizontal swipe can misread it as a scroll and ignore the rest
// of the gesture. Waiting for more distance lets that initial noise average
// out before the axis is committed.
const AXIS_DECISION_DISTANCE = 18;

function reservedTarget(root: HTMLElement, target: EventTarget | null) {
  let node = target instanceof Element ? target : null;
  while (node && node !== root) {
    if (
      node.matches(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="separator"]',
      )
    )
      return true;
    // Reserve horizontal scrollers for the entire gesture, even at an edge.
    if (
      node instanceof HTMLElement &&
      node.scrollWidth > node.clientWidth + 1 &&
      /auto|scroll|overlay/.test(getComputedStyle(node).overflowX)
    )
      return true;
    node = node.parentElement;
  }
  return false;
}

/** Attach once so switching projects cannot reset the momentum guard. */
export function attachProjectSwipe(
  root: HTMLElement,
  current: () => ProjectSwipeOptions,
): () => void {
  let x = 0;
  let y = 0;
  let axis: "pending" | "horizontal" | "reserved" = "pending";
  // Whether this gesture has actually shown a live drag (crossed the axis
  // decision as horizontal and landed on a real neighbor).
  let dragging = false;
  let idleTimer: number | undefined;

  const clearIdleTimer = () => {
    if (idleTimer === undefined) return;
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  // The gesture went quiet for a beat: decide whether it travelled far
  // enough to commit, or should snap back to where it started.
  const finishGesture = () => {
    idleTimer = undefined;
    if (!dragging) {
      x = y = 0;
      axis = "pending";
      return;
    }
    const { cwd, projects, onDragChange, onDragEnd } = current();
    const index = projects.findIndex((path) => sameProjectPath(path, cwd));
    const direction: 1 | -1 = x > 0 ? 1 : -1;
    const neighborPath =
      index >= 0 ? projects[index + direction] : undefined;
    const distance = Math.max(root.clientWidth, 1);
    const commit = !!neighborPath && Math.abs(x) >= distance * COMMIT_FRACTION;
    x = y = 0;
    axis = "pending";
    dragging = false;
    if (commit && neighborPath) {
      onDragEnd?.({ direction, neighborPath });
    } else {
      onDragChange?.(null);
      onDragEnd?.(null);
    }
  };

  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      axis = "reserved";
    } else if (axis === "pending" && reservedTarget(root, event.target)) {
      axis = "reserved";
    }
    const { cwd, projects, onDragChange } = current();
    if (axis === "reserved" || !onDragChange || projects.length < 2) {
      clearIdleTimer();
      return;
    }
    clearIdleTimer();
    idleTimer = window.setTimeout(finishGesture, GESTURE_IDLE_MS);
    const scale =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? root.clientWidth : 1;
    x += event.deltaX * scale;
    y += event.deltaY * scale;
    if (axis === "pending") {
      if (Math.max(Math.abs(x), Math.abs(y)) < AXIS_DECISION_DISTANCE) return;
      axis = Math.abs(x) > Math.abs(y) * 1.5 ? "horizontal" : "reserved";
      if (axis === "reserved") return;
    }
    // Also cancel momentum at a project boundary to avoid native navigation.
    event.preventDefault();
    event.stopPropagation();
    const index = projects.findIndex((path) => sameProjectPath(path, cwd));
    const direction: 1 | -1 = x > 0 ? 1 : -1;
    const neighborPath =
      index >= 0 ? projects[index + direction] : undefined;
    if (!neighborPath) {
      if (dragging) {
        dragging = false;
        onDragChange(null);
      }
      // Clamp so a dead end doesn't need a big compensating pull to leave.
      x = 0;
      return;
    }
    dragging = true;
    onDragChange({
      x,
      direction,
      distance: Math.max(root.clientWidth, 1),
      neighborPath,
    });
  };
  root.addEventListener("wheel", onWheel, { passive: false, capture: true });
  return () => {
    clearIdleTimer();
    if (dragging) current().onDragChange?.(null);
    root.removeEventListener("wheel", onWheel, true);
  };
}

/** Keep the gesture listener attached across project switches, using committed options. */
export function useProjectSwipe(
  enabled: boolean,
  options: ProjectSwipeOptions,
) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const detach = useRef<(() => void) | null>(null);
  return useCallback(
    (root: HTMLElement | null) => {
      detach.current?.();
      detach.current =
        enabled && root ? attachProjectSwipe(root, () => latest.current) : null;
    },
    [enabled],
  );
}
