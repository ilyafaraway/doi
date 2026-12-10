import { useSyncExternalStore } from "react";
import { pathKey } from "../../../shared/lib/paths";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupIdForPath,
} from "../../projects/model/projectGroups";
import { projectForCwd } from "../../projects/model/projectForCwd";
import { habitRunMono } from "../../monos/model/monoHabits";
import { TAB_GROUP_COLORS } from "../../workspace/model/tabGroupColors";
import {
  createMono,
  findMono,
  monoForSession,
  updateMono,
} from "../../monos/model/mono";
import type { HarnessId } from "../../sessions/model/session";
import { forgetLook } from "./spaceAppearance";

/**
 * doi fork: a space is the top level of the Mono layout — one job, or the
 * owner's own things. It holds project groups (each group lives in at most
 * one space, so two jobs never share a repository) and one Mono, the
 * space's entry point. Projects stay projects in the code; a space only
 * collects their groups.
 */
export type Space = {
  id: string;
  name: string;
  colorIndex: number;
  /** Project groups in this space, in the order they were added. */
  groupIds: string[];
  /** The space's Mono; created the first time the space is opened. */
  monoId?: string;
  /** The agent new chats in the space start on, unless a project says else. */
  defaultAgent?: HarnessId;
  /**
   * Default Claude/Codex account for the space's project folders that chose
   * none themselves (see `inheritedProviderAccountId`).
   */
  accounts?: Partial<Record<SpaceAccountProvider, string>>;
  /**
   * Legacy (before `providers`): agents hidden from the model picker in
   * this space. Ignored once `providers` is set.
   */
  hiddenProviders?: HarnessId[];
  /**
   * What chats in this space may use: `"<agent>"` for agents without
   * accounts, `"claude:<accountId>"` / `"codex:<accountId>"` per account.
   * Absent means "not set up yet" (legacy: everything but
   * `hiddenProviders`). An empty list means nothing — no chat can start.
   */
  providers?: string[];
  /**
   * Whether the space's Mono runs as the Hermes bot of the same name.
   * Defaults to true (existing spaces keep running on Hermes); set to
   * false to run the space's Mono like any other, on the model picked in
   * its own chat (Claude, Codex, ...).
   */
  hermesBot?: boolean;
  /**
   * The Hermes profile (bot) of the space's Mono. Pinned on first use so
   * renaming the space does not swap the bot and its memory.
   */
  hermesProfile?: string;
  /**
   * doi fork: the Yab browser space this space's agents browse in. Claude
   * Code and Codex sessions in its projects get a `yab` MCP locked to it
   * (`src-tauri/src/yab_mcp.rs`). Absent: no Yab.
   */
  yabSpace?: string;
};

export type SpaceAccountProvider = "claude" | "codex";

const SPACES_KEY = "doi.spaces";
const ACTIVE_SPACE_KEY = "doi.activeSpace";
const SPACES_CHANGED = "doi:spaces-changed";

function normalizeSpace(value: unknown): Space | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<Space>;
  if (typeof candidate.id !== "string" || !candidate.id.trim()) return null;
  if (typeof candidate.name !== "string" || !candidate.name.trim()) return null;
  const colorIndex =
    typeof candidate.colorIndex === "number" &&
    Number.isInteger(candidate.colorIndex) &&
    candidate.colorIndex >= 0 &&
    candidate.colorIndex < TAB_GROUP_COLORS.length
      ? candidate.colorIndex
      : 0;
  const groupIds = Array.isArray(candidate.groupIds)
    ? candidate.groupIds.filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      )
    : [];
  const hiddenProviders = Array.isArray(candidate.hiddenProviders)
    ? [
        ...new Set(
          candidate.hiddenProviders.filter(
            (id): id is HarnessId => typeof id === "string" && id.length > 0,
          ),
        ),
      ]
    : [];
  const {
    monoId: _monoId,
    accounts: _accounts,
    hiddenProviders: _hidden,
    providers: _providers,
    hermesBot: _hermesBot,
    hermesProfile: _hermesProfile,
    defaultAgent: _defaultAgent,
    yabSpace: _yabSpace,
    // Anything else a later build stored is kept as it is.
    ...unknown
  } = candidate;
  return {
    ...unknown,
    id: candidate.id,
    name: candidate.name.trim(),
    colorIndex,
    groupIds: [...new Set(groupIds)],
    ...(typeof candidate.defaultAgent === "string" && candidate.defaultAgent
      ? { defaultAgent: candidate.defaultAgent }
      : {}),
    ...(typeof candidate.hermesProfile === "string" &&
    botSlug(candidate.hermesProfile)
      ? { hermesProfile: botSlug(candidate.hermesProfile) }
      : {}),
    ...(typeof candidate.yabSpace === "string" && candidate.yabSpace
      ? { yabSpace: candidate.yabSpace }
      : {}),
    ...(typeof candidate.monoId === "string" && candidate.monoId
      ? { monoId: candidate.monoId }
      : {}),
    ...normalizeAccounts(candidate.accounts),
    ...(hiddenProviders.length ? { hiddenProviders } : {}),
    ...(Array.isArray(candidate.providers)
      ? {
          providers: [
            ...new Set(
              candidate.providers.filter(
                (key): key is string => typeof key === "string" && key.length > 0,
              ),
            ),
          ],
        }
      : {}),
    ...(candidate.hermesBot === false ? { hermesBot: false as const } : {}),
  };
}

function normalizeAccounts(value: unknown): Pick<Space, "accounts"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const accounts: Partial<Record<SpaceAccountProvider, string>> = {};
  for (const provider of ["claude", "codex"] as const) {
    const id = (value as Record<string, unknown>)[provider];
    if (typeof id === "string" && id) accounts[provider] = id;
  }
  return Object.keys(accounts).length ? { accounts } : {};
}

/** Sets (or clears, with undefined) a space's default account. */
export function setSpaceAccount(
  spaceId: string,
  provider: SpaceAccountProvider,
  accountId: string | undefined,
): void {
  updateSpace(spaceId, (space) => {
    const accounts = { ...space.accounts };
    if (accountId) accounts[provider] = accountId;
    else delete accounts[provider];
    const next: Space = { ...space, accounts };
    if (!Object.keys(accounts).length) delete next.accounts;
    return next;
  });
}

/** Allow-list key of one account (`claude:<id>`) or one agent (`cursor`). */
export function spaceProviderKey(harness: HarnessId, accountId?: string): string {
  return accountId ? `${harness}:${accountId}` : harness;
}

/** True when chats in `space` may use `harness` (any of its accounts). */
export function spaceAllowsProvider(space: Space, harness: HarnessId): boolean {
  if (!space.providers) return !space.hiddenProviders?.includes(harness);
  return space.providers.some(
    (key) => key === harness || key.startsWith(`${harness}:`),
  );
}

/** True when chats in `space` may run on this Claude/Codex account. */
export function spaceAllowsAccount(
  space: Space,
  provider: SpaceAccountProvider,
  accountId: string,
): boolean {
  if (!space.providers) return !space.hiddenProviders?.includes(provider);
  return space.providers.includes(spaceProviderKey(provider, accountId));
}

/**
 * Turns allow-list keys on or off. `everything` is every key the space
 * could allow right now: a space still on the legacy setting starts from it
 * (minus what it hid), so the first click changes only what was clicked.
 */
export function setSpaceProvidersAllowed(
  spaceId: string,
  keys: string[],
  allowed: boolean,
  everything: string[],
): void {
  updateSpace(spaceId, (space) => {
    const current = new Set(
      space.providers ??
        everything.filter(
          (key) =>
            !space.hiddenProviders?.includes(key.split(":")[0] as HarnessId),
        ),
    );
    for (const key of keys) {
      if (allowed) current.add(key);
      else current.delete(key);
    }
    const next: Space = { ...space, providers: [...current] };
    delete next.hiddenProviders;
    return next;
  });
}

/**
 * Sets whether the space's Mono runs on its Hermes bot (the default) or on
 * a model picked directly in its own chat, like any other Mono.
 */
export function setSpaceHermesBot(spaceId: string, enabled: boolean): void {
  updateSpace(spaceId, (space) => {
    const next: Space = { ...space, hermesBot: enabled };
    if (enabled) delete next.hermesBot;
    return next;
  });
}

/** doi fork: lock the space's agents to a Yab space, or turn Yab off. */
export function setSpaceYab(
  spaceId: string,
  yabSpace: string | undefined,
): void {
  updateSpace(spaceId, (space) => {
    const next: Space = { ...space, yabSpace };
    if (!yabSpace) delete next.yabSpace;
    return next;
  });
}

/** The space that owns the project folder's group (a worktree counts). */
export function spaceForProject(
  project: string | undefined,
  spaces = loadSpaces(),
): Space | undefined {
  if (!project) return undefined;
  const groupId = projectGroupIdForPath(
    projectForCwd(project),
    loadProjectGroupAssignments(),
  );
  return groupId ? spaceForGroup(groupId, spaces) : undefined;
}

/** Sets (or clears) the agent new chats in the space start on. */
export function setSpaceDefaultAgent(
  spaceId: string,
  agent: HarnessId | undefined,
): void {
  updateSpace(spaceId, (space) => ({ ...space, defaultAgent: agent }));
}

/** Names the space's Hermes bot; empty goes back to the space's name. */
export function setSpaceHermesProfile(spaceId: string, profile: string): void {
  updateSpace(spaceId, (space) => ({
    ...space,
    hermesProfile: botSlug(profile) || undefined,
  }));
}

/** A deleted project group leaves every space. */
export function removeGroupFromSpaces(groupId: string): void {
  const spaces = loadSpaces();
  if (!spaces.some((space) => space.groupIds.includes(groupId))) return;
  saveSpaces(
    spaces.map((space) => ({
      ...space,
      groupIds: space.groupIds.filter((id) => id !== groupId),
    })),
  );
}

/**
 * The default account of the space a project group belongs to, if any: the
 * one picked as default while the space still allows it, else the only
 * account the space allows. `accountIds` lists the provider's accounts.
 */
export function spaceAccountForGroup(
  provider: SpaceAccountProvider,
  groupId: string,
  accountIds: string[],
  spaces = loadSpaces(),
): string | undefined {
  const space = spaceForGroup(groupId, spaces);
  if (!space) return undefined;
  const picked = space.accounts?.[provider];
  if (
    picked &&
    accountIds.includes(picked) &&
    spaceAllowsAccount(space, provider, picked)
  )
    return picked;
  if (!space.providers) return undefined;
  const allowed = accountIds.filter((id) =>
    spaceAllowsAccount(space, provider, id),
  );
  return allowed.length === 1 ? allowed[0] : undefined;
}

export function loadSpaces(): Space[] {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(SPACES_KEY) ?? "[]",
    );
    if (!Array.isArray(parsed)) return [];
    const spaces: Space[] = [];
    const seen = new Set<string>();
    for (const value of parsed) {
      const space = normalizeSpace(value);
      if (!space || seen.has(space.id)) continue;
      seen.add(space.id);
      spaces.push(space);
    }
    return withExclusiveGroups(spaces);
  } catch {
    return [];
  }
}

/** A group claimed by an earlier space is dropped from later ones. */
function withExclusiveGroups(spaces: Space[]): Space[] {
  const taken = new Set<string>();
  return spaces.map((space) => {
    const groupIds = space.groupIds.filter((id) => !taken.has(id));
    for (const id of groupIds) taken.add(id);
    return groupIds.length === space.groupIds.length
      ? space
      : { ...space, groupIds };
  });
}

export function saveSpaces(spaces: Space[]): void {
  const normalized = withExclusiveGroups(
    spaces.flatMap((space) => normalizeSpace(space) ?? []),
  );
  try {
    localStorage.setItem(SPACES_KEY, JSON.stringify(normalized));
  } catch {
    return;
  }
  cachedSnapshot = undefined;
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(SPACES_CHANGED));
}

function newSpaceId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `space-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`
  );
}

export function createSpace(name: string): Space {
  const spaces = loadSpaces();
  const space: Space = {
    id: newSpaceId(),
    name: name.trim() || `Space ${spaces.length + 1}`,
    colorIndex: spaces.length % TAB_GROUP_COLORS.length,
    groupIds: [],
  };
  saveSpaces([...spaces, space]);
  return space;
}

export function updateSpace(
  id: string,
  change: (space: Space) => Space,
): Space | undefined {
  const spaces = loadSpaces();
  const index = spaces.findIndex((space) => space.id === id);
  if (index < 0) return undefined;
  const next = change(spaces[index]);
  spaces[index] = next;
  // The space just edited keeps a group it claims; others give it up.
  const claimed = new Set(next.groupIds);
  saveSpaces(
    spaces.map((space, at) =>
      at === index
        ? space
        : {
            ...space,
            groupIds: space.groupIds.filter((group) => !claimed.has(group)),
          },
    ),
  );
  return next;
}

export function deleteSpace(id: string): void {
  // Its Mono loses the space's projects and bot; the old chat stays in history.
  const monoId = loadSpaces().find((space) => space.id === id)?.monoId;
  if (monoId)
    updateMono(monoId, (mono) => {
      const next = { ...mono, projects: [] };
      delete next.harness;
      delete next.sessionId;
      return next;
    });
  saveSpaces(loadSpaces().filter((space) => space.id !== id));
  forgetLook(id);
  if (loadActiveSpaceId() === id) saveActiveSpaceId(undefined);
}

function botSlug(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * The Hermes bot (Hermes profile) a space's Mono runs as: the one pinned to
 * the space, else the space's name in lowercase letters and digits, as Hermes
 * profile names must be. Undefined runs Hermes's own shared profile.
 */
export function spaceBotName(
  space: Pick<Space, "name" | "hermesProfile">,
): string | undefined {
  return space.hermesProfile || botSlug(space.name) || undefined;
}

/**
 * The space's Mono's display name: the bot slug while it runs on Hermes,
 * the space's own name once that's switched off.
 */
export function spaceMonoName(
  space: Pick<Space, "name" | "hermesBot" | "hermesProfile">,
): string {
  if (space.hermesBot === false) return space.name;
  return spaceBotName(space) ?? space.name;
}

/**
 * The Hermes bot for a Mono chat, or a scheduled run of that Mono, that
 * belongs to a space. Throws when the space has no bot of its own: starting
 * Hermes without a profile, or with another space's, would mix their memories.
 */
export function hermesProfileForSession(sessionId: string): string | undefined {
  const runOf = habitRunMono(sessionId);
  const mono = runOf ? findMono(runOf) : monoForSession(sessionId);
  if (mono?.harness !== "hermes") return undefined;
  const spaces = loadSpaces();
  const space = spaces.find((item) => item.monoId === mono.id);
  if (!space) return undefined;
  const bot = spaceBotName(space);
  if (!bot)
    throw new Error(
      `The space “${space.name}” has no Hermes bot: bot names use Latin letters and digits. Name its bot in the space's settings, or turn off Hermes there.`,
    );
  const owner = spaces.find(
    (item) => item.hermesBot !== false && spaceBotName(item) === bot,
  );
  if (owner && owner.id !== space.id)
    throw new Error(
      `The spaces “${owner.name}” and “${space.name}” would share the Hermes bot “${bot}”. Give each its own bot in the space's settings.`,
    );
  return bot;
}

/**
 * Keeps every space's Mono on exactly its space's projects, so a project that
 * moved to another space is out of reach at once, not at the next visit.
 */
export function syncSpaceMonoProjects(projectPaths: readonly string[]): void {
  for (const space of loadSpaces()) {
    const mono = space.monoId ? findMono(space.monoId) : undefined;
    if (!mono) continue;
    const projects = spaceProjects(space, projectPaths);
    const same =
      projects.length === mono.projects.length &&
      projects.every((path, at) => pathKey(path) === pathKey(mono.projects[at]));
    if (!same) updateMono(mono.id, (current) => ({ ...current, projects }));
  }
}

/**
 * The space's Mono, made on first use and always given the space's current
 * projects. Runs as the Hermes bot of the same name unless the space opted
 * out (`hermesBot: false`), in which case it keeps whatever model its own
 * chat is set to, like any other Mono.
 */
export function ensureSpaceMono(
  space: Space,
  projectPaths: readonly string[],
): string {
  const projects = spaceProjects(space, projectPaths);
  const onHermes = space.hermesBot !== false;
  const bot = spaceMonoName(space);
  const slug = spaceBotName(space);
  // A placeholder name is about to be changed: do not pin its bot.
  if (onHermes && !space.hermesProfile && slug && !/^space\d+$/.test(slug))
    updateSpace(space.id, (current) => ({ ...current, hermesProfile: slug }));
  const existing =
    space.monoId && findMono(space.monoId) ? space.monoId : undefined;
  if (existing) {
    updateMono(existing, (mono) => {
      const next = { ...mono, projects, name: bot };
      if (onHermes === (mono.harness === "hermes")) return next;
      // Switching which bot runs this space's Mono: its chat starts afresh
      // on the new one; the old conversation stays in the history.
      delete next.sessionId;
      if (onHermes) return { ...next, harness: "hermes" as const };
      delete next.harness;
      return next;
    });
    return existing;
  }
  const id = createMono(projects).id;
  updateMono(id, (mono) => ({
    ...mono,
    name: bot,
    ...(onHermes ? { harness: "hermes" as const } : {}),
  }));
  updateSpace(space.id, (current) => ({ ...current, monoId: id }));
  return id;
}

const LAST_SESSION_KEY = "doi.spaceLastSession";

function readLastSessions(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(LAST_SESSION_KEY) ?? "{}",
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

/** The chat or thread last shown in a space, to show again on return. */
export function loadSpaceLastSession(spaceId: string): string | undefined {
  const value = readLastSessions()[spaceId];
  return typeof value === "string" && value ? value : undefined;
}

export function saveSpaceLastSession(spaceId: string, sessionId: string): void {
  const all = readLastSessions();
  if (all[spaceId] === sessionId) return;
  all[spaceId] = sessionId;
  try {
    localStorage.setItem(LAST_SESSION_KEY, JSON.stringify(all));
  } catch {
    // Returning to the space then opens its Mono instead.
  }
}

const LAST_PROJECT_KEY = "doi.spaceLastProject";

/** doi fork: the project a space last worked in, for its next new thread. */
export function loadSpaceLastProject(spaceId: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(LAST_PROJECT_KEY) ?? "{}",
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return undefined;
    const value = (parsed as Record<string, unknown>)[spaceId];
    return typeof value === "string" && value ? value : undefined;
  } catch {
    return undefined;
  }
}

export function saveSpaceLastProject(spaceId: string, cwd: string): void {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(LAST_PROJECT_KEY) ?? "{}",
    );
    const all =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, string>)
        : {};
    if (all[spaceId] === cwd) return;
    all[spaceId] = cwd;
    localStorage.setItem(LAST_PROJECT_KEY, JSON.stringify(all));
  } catch {
    // The next new thread then uses the open project.
  }
}

/** doi fork: where ⌘T starts a thread in the Mono layout — the open project
 * when it belongs to the space, else the space's last project, else its
 * first. Outside the Mono layout (`spaceCwds` unset) the open project. */
export function newThreadCwd(
  openCwd: string,
  spaceCwds: readonly string[] | undefined,
  spaceId: string | undefined,
  lastProject = spaceId ? loadSpaceLastProject(spaceId) : undefined,
): string {
  if (!spaceCwds?.length) return openCwd;
  const inSpace = (path: string | undefined) =>
    path ? spaceCwds.find((item) => pathKey(item) === pathKey(path)) : undefined;
  return inSpace(openCwd) ?? inSpace(lastProject) ?? spaceCwds[0];
}

export function spaceColor(space: Pick<Space, "colorIndex">): string {
  return TAB_GROUP_COLORS[space.colorIndex] ?? TAB_GROUP_COLORS[0];
}

/** The space a project group belongs to, if any. */
export function spaceForGroup(
  groupId: string,
  spaces = loadSpaces(),
): Space | undefined {
  return spaces.find((space) => space.groupIds.includes(groupId));
}

/**
 * The project folders in a space: every known project whose group is one of
 * the space's groups.
 */
export function spaceProjects(
  space: Pick<Space, "groupIds">,
  projectPaths: readonly string[],
  assignments: Record<string, string> = loadProjectGroupAssignments(
    loadProjectGroups(),
  ),
): string[] {
  const groups = new Set(space.groupIds);
  const seen = new Set<string>();
  return projectPaths.filter((path) => {
    const key = pathKey(path);
    const group = assignments[key];
    if (!group || !groups.has(group) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function loadActiveSpaceId(): string | undefined {
  try {
    return localStorage.getItem(ACTIVE_SPACE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

let activeSpaceStep: -1 | 1 | undefined;

export function saveActiveSpaceId(id: string | undefined, step?: -1 | 1): void {
  try {
    if (id) localStorage.setItem(ACTIVE_SPACE_KEY, id);
    else localStorage.removeItem(ACTIVE_SPACE_KEY);
  } catch {
    return;
  }
  activeSpaceStep = step;
  cachedSnapshot = undefined;
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(SPACES_CHANGED));
}

/** Moves to the next or previous space, wrapping around. */
export function stepActiveSpace(delta: number): void {
  const spaces = loadSpaces();
  if (spaces.length < 2) return;
  const current = resolveActiveSpaceId(spaces, loadActiveSpaceId());
  const index = Math.max(
    0,
    spaces.findIndex((space) => space.id === current),
  );
  const next =
    spaces[(index + (delta < 0 ? -1 : 1) + spaces.length) % spaces.length];
  saveActiveSpaceId(next.id, delta < 0 ? -1 : 1);
}

export function subscribeSpaces(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(SPACES_CHANGED, onChange);
  // Another window of the app shares the same storage.
  const onStorage = (event: StorageEvent) => {
    if (event.key === SPACES_KEY || event.key === ACTIVE_SPACE_KEY) {
      activeSpaceStep = undefined;
      cachedSnapshot = undefined;
      onChange();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(SPACES_CHANGED, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export type SpacesState = {
  spaces: Space[];
  activeId: string | undefined;
  step?: -1 | 1;
};

let cachedSnapshot: SpacesState | undefined;

/** The stored active space if it still exists, else the first space. */
export function resolveActiveSpaceId(
  spaces: readonly Pick<Space, "id">[],
  stored: string | undefined,
): string | undefined {
  return spaces.some((space) => space.id === stored) ? stored : spaces[0]?.id;
}

function spacesSnapshot(): SpacesState {
  if (!cachedSnapshot) {
    const spaces = loadSpaces();
    cachedSnapshot = {
      spaces,
      activeId: resolveActiveSpaceId(spaces, loadActiveSpaceId()),
      step: activeSpaceStep,
    };
  }
  return cachedSnapshot;
}

const EMPTY: SpacesState = { spaces: [], activeId: undefined };

export function useSpaces(): SpacesState {
  return useSyncExternalStore(subscribeSpaces, spacesSnapshot, () => EMPTY);
}
