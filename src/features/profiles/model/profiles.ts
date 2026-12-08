/**
 * doi fork: profiles. A profile is one job or area of life ("fanta", "sk",
 * "im"). It holds the Claude/Codex accounts and the MCP connections for that
 * job. A project group picks a profile; every project in the group follows
 * it. A project may pick another profile or switch single connections off.
 *
 * Connections themselves live in the Rust vault (`mcp_access.rs`), each
 * tagged with its profile id; this file only stores who uses which profile.
 */
import { isEqualOrInside, pathKey } from "../../../shared/lib/paths";
import { loadProjectGroupAssignments } from "../../projects/model/projectGroups";

const KEY = "doi.profiles.v1";
const CHANGE_EVENT = "doi-profiles-changed";

export type ProfileProvider = "claude" | "codex";

export type Profile = {
  id: string;
  name: string;
  /** Account id per provider; missing = not chosen. */
  accounts?: Partial<Record<ProfileProvider, string>>;
  /** Let Claude load the claude.ai connectors of the profile's account. */
  claudeAi?: boolean;
};

type Stored = {
  /** Off: sessions load MCP the old way, from each CLI's own config. */
  isolate?: boolean;
  profiles?: Profile[];
  /** groupId → profileId */
  groups?: Record<string, string>;
  /** project pathKey → profileId, only where it differs from the group */
  projects?: Record<string, string>;
  /** project pathKey → connection ids switched off for that project */
  excluded?: Record<string, string[]>;
};

/** The owner's three jobs, created on first use. */
const SEED: Profile[] = [
  { id: "fanta", name: "fanta" },
  { id: "sk", name: "sk" },
  { id: "im", name: "im" },
];

function read(): Stored {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null) return { profiles: SEED };
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Stored) : {};
  } catch {
    return {};
  }
}

function write(next: Stored): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the change just does not stick.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function update(change: (stored: Stored) => Stored): void {
  write(change(read()));
}

export function subscribeProfiles(listener: () => void): () => void {
  const storage = (event: StorageEvent) => {
    if (event.key === KEY) listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", storage);
  };
}

// ------------------------------------------------------------ profiles

export function loadProfiles(): Profile[] {
  const list = read().profiles;
  return Array.isArray(list)
    ? list.filter((p) => p && typeof p.id === "string" && typeof p.name === "string")
    : [];
}

export function profileById(id: string | undefined): Profile | undefined {
  return id ? loadProfiles().find((profile) => profile.id === id) : undefined;
}

function slug(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "profile"
  );
}

export function addProfile(name: string): Profile {
  const profiles = loadProfiles();
  const base = slug(name);
  let id = base;
  for (let n = 2; profiles.some((p) => p.id === id); n += 1) id = `${base}-${n}`;
  const profile: Profile = { id, name: name.trim() || id };
  update((stored) => ({ ...stored, profiles: [...profiles, profile] }));
  return profile;
}

function patchProfile(id: string, patch: (profile: Profile) => Profile): void {
  update((stored) => ({
    ...stored,
    profiles: loadProfiles().map((p) => (p.id === id ? patch(p) : p)),
  }));
}

export function renameProfile(id: string, name: string): void {
  if (!name.trim()) return;
  patchProfile(id, (p) => ({ ...p, name: name.trim() }));
}

export function setProfileAccount(
  id: string,
  provider: ProfileProvider,
  accountId: string | undefined,
): void {
  patchProfile(id, (p) => {
    const accounts = { ...p.accounts };
    if (accountId) accounts[provider] = accountId;
    else delete accounts[provider];
    return { ...p, accounts };
  });
}

export function setProfileClaudeAi(id: string, on: boolean): void {
  patchProfile(id, (p) => ({ ...p, claudeAi: on }));
}

/** Remove a profile; groups and projects that used it are left without one. */
export function removeProfile(id: string): void {
  const stored = read();
  const drop = (map: Record<string, string> = {}) =>
    Object.fromEntries(Object.entries(map).filter(([, value]) => value !== id));
  write({
    ...stored,
    profiles: loadProfiles().filter((p) => p.id !== id),
    groups: drop(stored.groups),
    projects: drop(stored.projects),
  });
}

// ------------------------------------------------------------ who uses what

export function groupProfileId(groupId: string): string | undefined {
  const id = read().groups?.[groupId];
  return profileById(id) ? id : undefined;
}

export function setGroupProfile(groupId: string, profileId: string | undefined): void {
  update((stored) => {
    const groups = { ...stored.groups };
    if (profileId) groups[groupId] = profileId;
    else delete groups[groupId];
    return { ...stored, groups };
  });
}

/** A project's own pick, when it differs from its group. */
export function projectProfileOverride(project: string): string | undefined {
  const id = read().projects?.[pathKey(project)];
  return profileById(id) ? id : undefined;
}

export function setProjectProfile(project: string, profileId: string | undefined): void {
  update((stored) => {
    const projects = { ...stored.projects };
    if (profileId) projects[pathKey(project)] = profileId;
    else delete projects[pathKey(project)];
    return { ...stored, projects };
  });
}

export function projectGroupId(project: string): string | undefined {
  return loadProjectGroupAssignments()[pathKey(project)];
}

/** The profile a project runs under: its own pick, else its group's. */
export function profileIdForProject(project: string | undefined): string | undefined {
  if (!project) return undefined;
  const own = projectProfileOverride(project);
  if (own) return own;
  const groupId = projectGroupId(project);
  return groupId ? groupProfileId(groupId) : undefined;
}

export function excludedConnections(project: string): string[] {
  const ids = read().excluded?.[pathKey(project)];
  return Array.isArray(ids) ? ids : [];
}

export function setConnectionExcluded(project: string, id: string, off: boolean): void {
  update((stored) => {
    const excluded = { ...stored.excluded };
    const key = pathKey(project);
    const set = new Set(excluded[key] ?? []);
    if (off) set.add(id);
    else set.delete(id);
    if (set.size) excluded[key] = [...set];
    else delete excluded[key];
    return { ...stored, excluded };
  });
}

/** Projects with their own settings, for the exceptions list. */
export function projectsWithExceptions(): string[] {
  const stored = read();
  return [
    ...new Set([
      ...Object.keys(stored.projects ?? {}),
      ...Object.keys(stored.excluded ?? {}),
    ]),
  ];
}

export function clearProjectProfile(project: string): void {
  const stored = read();
  const key = pathKey(project);
  const projects = { ...stored.projects };
  const excluded = { ...stored.excluded };
  delete projects[key];
  delete excluded[key];
  write({ ...stored, projects, excluded });
}

export function rebaseProjectProfile(from: string, to: string): void {
  const stored = read();
  const fromKey = pathKey(from);
  const toKey = pathKey(to);
  if (fromKey === toKey) return;
  const projects = { ...stored.projects };
  const excluded = { ...stored.excluded };
  if (projects[fromKey]) projects[toKey] = projects[fromKey];
  if (excluded[fromKey]) excluded[toKey] = excluded[fromKey];
  delete projects[fromKey];
  delete excluded[fromKey];
  write({ ...stored, projects, excluded });
}

// ------------------------------------------------------------ isolation

export function profilesIsolate(): boolean {
  return read().isolate !== false;
}

export function setProfilesIsolate(on: boolean): void {
  update((stored) => ({ ...stored, isolate: on }));
}

/**
 * The project a session folder belongs to. A worktree counts as its
 * repository: doi puts them in `<repo>-worktrees/<name>`, Claude Code in
 * `<repo>/.claude/worktrees/<name>`.
 */
export function projectForCwd(cwd: string): string {
  const key = pathKey(cwd);
  const sibling = /^(.+)-worktrees\/[^/]+(?:\/.*)?$/.exec(key);
  if (sibling) return sibling[1];
  const stored = read();
  const known = new Set<string>([
    ...Object.keys(loadProjectGroupAssignments()),
    ...Object.keys(stored.projects ?? {}),
    ...Object.keys(stored.excluded ?? {}),
  ]);
  let best: string | undefined;
  for (const path of known) {
    if (isEqualOrInside(key, path) && (!best || path.length > best.length)) {
      best = path;
    }
  }
  return best ?? key;
}

/** The account a project's profile picked for `provider`, if any. */
export function profileAccountId(
  provider: ProfileProvider,
  project: string | undefined,
): string | undefined {
  return profileById(profileIdForProject(project))?.accounts?.[provider];
}
