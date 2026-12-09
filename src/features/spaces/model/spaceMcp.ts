/**
 * doi fork: Mono layout — MCP for a whole space. Connections live in
 * profiles (see `profiles.ts`): a project gets its profile's connections
 * minus the ones it switched off. A space works on top of that: it sets the
 * profile of all its groups at once, and switches a connection on or off in
 * every project of the space at once.
 */
import {
  excludedConnections,
  groupProfileId,
  profileIdForProject,
  setConnectionExcluded,
  setGroupProfile,
} from "../../profiles/model/profiles";
import { loadProjectGroupAssignments } from "../../projects/model/projectGroups";
import { spaceProjects, type Space } from "./spaces";

/** The project folders of a space (keys as stored for project groups). */
export function spaceProjectKeys(space: Pick<Space, "groupIds">): string[] {
  const assignments = loadProjectGroupAssignments();
  return spaceProjects(space, Object.keys(assignments), assignments);
}

/** The profile all groups of the space use: an id, "" for none, or "mixed". */
export function spaceProfile(space: Pick<Space, "groupIds">): string {
  const ids = new Set(space.groupIds.map((id) => groupProfileId(id) ?? ""));
  if (ids.size === 0) return "";
  return ids.size === 1 ? [...ids][0] : "mixed";
}

/** Gives every group of the space this profile (undefined: none). */
export function setSpaceProfile(
  space: Pick<Space, "groupIds">,
  profileId: string | undefined,
): void {
  for (const id of space.groupIds) setGroupProfile(id, profileId);
}

/** Profiles used anywhere in the space, by groups or by single projects. */
export function spaceProfileIds(space: Pick<Space, "groupIds">): string[] {
  const ids = new Set<string>();
  for (const id of space.groupIds) {
    const profile = groupProfileId(id);
    if (profile) ids.add(profile);
  }
  for (const project of spaceProjectKeys(space)) {
    const profile = profileIdForProject(project);
    if (profile) ids.add(profile);
  }
  return [...ids];
}

export type SpaceConnectionState = "on" | "off" | "partial";

function reaches(project: string, connection: SpaceConnection): boolean {
  return (
    profileIdForProject(project) === connection.profileId &&
    !excludedConnections(project).includes(connection.id)
  );
}

type SpaceConnection = { id: string; profileId?: string };

/**
 * Whether a connection reaches the space's projects: all of them, some, or
 * none. A space with no projects yet goes by its groups' profile.
 */
export function spaceConnectionState(
  space: Pick<Space, "groupIds">,
  connection: SpaceConnection,
): SpaceConnectionState {
  // A connection without a profile is never loaded anywhere.
  if (!connection.profileId) return "off";
  const projects = spaceProjectKeys(space);
  const hits = projects.length
    ? projects.filter((project) => reaches(project, connection)).length
    : space.groupIds.filter(
        (id) => groupProfileId(id) === connection.profileId,
      ).length;
  const total = projects.length || space.groupIds.length;
  if (!total || hits === 0) return "off";
  return hits === total ? "on" : "partial";
}

/**
 * Switches a connection on or off in every project of the space that runs on
 * the connection's profile. Projects on another profile cannot get it.
 */
export function setSpaceConnection(
  space: Pick<Space, "groupIds">,
  connection: SpaceConnection,
  on: boolean,
): void {
  if (!connection.profileId) return;
  for (const project of spaceProjectKeys(space)) {
    if (profileIdForProject(project) !== connection.profileId) continue;
    setConnectionExcluded(project, connection.id, !on);
  }
}
