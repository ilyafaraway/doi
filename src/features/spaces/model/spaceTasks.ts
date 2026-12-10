import { useSyncExternalStore } from "react";
import {
  sessionNeedsInput,
  type Block,
  type Session,
} from "../../sessions/model/session";

/**
 * doi fork: Mono layout — the Tasks panel. A task is a thread the space's
 * Mono started; the threads that thread started in turn (`app-<caller>-…`
 * ids) and the sub-threads split off from any of them belong to the task.
 */

export type SpaceTaskState = "needs" | "working" | "done";

/** The `RESULT` block an agent ends its last reply with. */
export type TaskResult = {
  done?: string;
  needsYou?: string;
  risk?: string;
  links?: string;
};

type Node = { id: string; subThreadParentId?: string };

export type SpaceTaskTree<T extends Node> = {
  root: T;
  /** Threads inside the task, the root not counted. */
  threads: T[];
};

/** The session among `ids` that started `id` through the app CLI, if any. */
export function taskCaller(
  id: string,
  ids: ReadonlySet<string>,
): string | undefined {
  if (!id.startsWith("app-")) return undefined;
  const rest = id.slice("app-".length);
  // The longest listed prefix, since ids and request ids both use hyphens.
  for (let index = rest.lastIndexOf("-"); index > 0; ) {
    const candidate = rest.slice(0, index);
    if (candidate !== id && ids.has(candidate)) return candidate;
    index = rest.lastIndexOf("-", index - 1);
  }
  return undefined;
}

/**
 * The tasks among `sessions`: each session started by one of the Mono's
 * chats is a task, and every session that leads up to it (by a sub-thread
 * link or by being started from it) is one of its threads. Sessions that
 * lead to no Mono chat are left out.
 */
export function collectSpaceTasks<T extends Node>(
  monoChatIds: readonly string[],
  sessions: readonly T[],
): SpaceTaskTree<T>[] {
  const monoIds = new Set(monoChatIds.filter(Boolean));
  if (monoIds.size === 0) return [];
  const byId = new Map<string, T>();
  for (const session of sessions)
    if (!monoIds.has(session.id) && !byId.has(session.id))
      byId.set(session.id, session);
  const ids = new Set([...byId.keys(), ...monoIds]);
  const parentOf = (session: T): string | undefined => {
    const split = session.subThreadParentId;
    if (split && split !== session.id && ids.has(split)) return split;
    return taskCaller(session.id, ids);
  };
  /** The task a session belongs to, by its root's id. */
  const rootOf = new Map<string, string | null>();
  const findRoot = (session: T): string | null => {
    const known = rootOf.get(session.id);
    if (known !== undefined) return known;
    const path: T[] = [];
    const seen = new Set<string>();
    let current: T | undefined = session;
    let root: string | null = null;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      path.push(current);
      const cached = rootOf.get(current.id);
      if (cached !== undefined) {
        root = cached;
        break;
      }
      const parent = parentOf(current);
      if (!parent) break;
      if (monoIds.has(parent)) {
        root = current.id;
        break;
      }
      current = byId.get(parent);
    }
    for (const step of path) rootOf.set(step.id, root);
    return root;
  };
  const tasks = new Map<string, SpaceTaskTree<T>>();
  for (const session of byId.values()) {
    const root = findRoot(session);
    if (!root) continue;
    let task = tasks.get(root);
    if (!task) {
      task = { root: byId.get(root)!, threads: [] };
      tasks.set(root, task);
    }
    if (session.id !== root) task.threads.push(session);
  }
  return [...tasks.values()];
}

const RESULT_KEYS: [RegExp, keyof TaskResult][] = [
  [/^done$/i, "done"],
  [/^needs[\s-]*you$/i, "needsYou"],
  [/^risks?$/i, "risk"],
  [/^links?$/i, "links"],
];

function resultKey(label: string): keyof TaskResult | undefined {
  return RESULT_KEYS.find(([pattern]) => pattern.test(label.trim()))?.[1];
}

/** Markdown emphasis and list marks around a line, gone. */
function plainLine(line: string): string {
  return line
    .trim()
    .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/\*\*|__/g, "")
    .replace(/^`+|`+$/g, "")
    .trim();
}

/**
 * The last `RESULT` block in a reply: a line that starts with RESULT, then
 * `Done:`, `Needs you:`, `Risk:` and `Links:` lines in any order.
 */
export function parseTaskResult(text: string | undefined): TaskResult | undefined {
  if (!text) return undefined;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let start = lines.length - 1; start >= 0; start--) {
    const head = plainLine(lines[start]).replace(/^#+\s*/, "");
    if (!/^RESULT\b/.test(head)) continue;
    const result: TaskResult = {};
    let last: keyof TaskResult | undefined;
    // "RESULT: Done: …" on one line counts too.
    const rest = head.replace(/^RESULT\b[:\s-]*/, "");
    const body = rest ? [rest, ...lines.slice(start + 1)] : lines.slice(start + 1);
    for (const raw of body) {
      const line = plainLine(raw);
      if (/^```/.test(raw.trim())) {
        if (last || Object.keys(result).length) break;
        continue;
      }
      if (!line) {
        if (Object.keys(result).length) break;
        continue;
      }
      const match = /^([A-Za-z][A-Za-z\s-]{0,20}):\s*(.*)$/.exec(line);
      const key = match ? resultKey(match[1]) : undefined;
      if (key) {
        result[key] = match![2].trim();
        last = key;
      } else if (last) {
        // A wrapped value continues on the next line.
        result[last] = `${result[last]} ${line}`.trim();
      } else break;
    }
    if (Object.keys(result).length) return result;
  }
  return undefined;
}

/** "Needs you: nothing" and its kin mean the owner has nothing to do. */
export function resultNeedsYou(result: TaskResult | undefined): boolean {
  const value = result?.needsYou?.trim().replace(/[.!]+$/, "");
  if (!value) return false;
  return !/^(nothing|none|no|nope|n\/a|na|-+|—|–|ничего|нет|ничего не нужно)$/i.test(
    value,
  );
}

/** The text of the last assistant reply in a thread. */
export function lastReplyText(blocks: readonly Block[]): string | undefined {
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index];
    if (block.role === "assistant" && !block.tool && block.text?.trim())
      return block.text;
  }
  return undefined;
}

/** True when a thread's last turn ended in an error. */
export function threadFailed(blocks: readonly Block[]): boolean {
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index];
    if (block.role === "system" && block.notice === "error") return true;
    if (block.role === "user") return false;
    if (block.role === "assistant" && !block.tool && block.text?.trim())
      return false;
  }
  return false;
}

/** What a live thread is doing; a closed one is done. */
export function liveThreadState(
  session: Pick<Session, "busy" | "blocks" | "pendingQuestion" | "worktreeRemoved"> | undefined,
): "needs" | "working" | undefined {
  if (!session) return undefined;
  if (sessionNeedsInput(session as Session)) return "needs";
  if (session.busy) return "working";
  return undefined;
}

/**
 * A task's state: a thread waiting on the owner wins, then one still
 * working, then a finished root that failed or whose RESULT asks for the
 * owner.
 */
export function spaceTaskState(
  threadStates: readonly ("needs" | "working" | undefined)[],
  result: TaskResult | undefined,
  failed = false,
): SpaceTaskState {
  if (threadStates.includes("needs")) return "needs";
  if (threadStates.includes("working")) return "working";
  return failed || resultNeedsYou(result) ? "needs" : "done";
}

/** Tasks by state, the latest first in each. */
export function groupSpaceTasks<T extends { state: SpaceTaskState; updatedAt: number }>(
  tasks: readonly T[],
): Record<SpaceTaskState, T[]> {
  const groups: Record<SpaceTaskState, T[]> = { needs: [], working: [], done: [] };
  for (const task of tasks) groups[task.state].push(task);
  for (const list of Object.values(groups))
    list.sort((a, b) => b.updatedAt - a.updatedAt);
  return groups;
}

/** The text "@" puts in the Mono's composer to point at a task. */
export function taskMention(task: { id: string; title: string }): string {
  return `@task "${task.title.replace(/"/g, "'")}" (session ${task.id})`;
}

// The panel's open state, kept across launches.
const OPEN_KEY = "doi.spaceTasksOpen";
const OPEN_CHANGED = "doi:space-tasks-open";

export function loadSpaceTasksOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveSpaceTasksOpen(open: boolean): void {
  try {
    localStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    // Stays as it is for this launch.
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(OPEN_CHANGED));
}

export function subscribeSpaceTasksOpen(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(OPEN_CHANGED, onChange);
  return () => window.removeEventListener(OPEN_CHANGED, onChange);
}

export function useSpaceTasksOpen(): boolean {
  return useSyncExternalStore(
    subscribeSpaceTasksOpen,
    loadSpaceTasksOpen,
    () => false,
  );
}

export function toggleSpaceTasksOpen(): void {
  saveSpaceTasksOpen(!loadSpaceTasksOpen());
}
