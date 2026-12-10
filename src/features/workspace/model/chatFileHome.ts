// doi fork: which project a file opened from a chat belongs to. The top bar
// shows only the tabs of one project (in the Mono layout: of one space), so a
// file attributed to whatever lay under the chat opens with no tab in sight.

import { isEqualOrInside, pathKey } from "../../../shared/lib/paths";

export type FileTabHome = {
  /** Working copy of the file tab. */
  cwd: string;
  /** Project the tab is listed under. */
  projectCwd: string;
};

export function chatFileHome({
  path,
  chat,
  home,
  spaceCwds,
  projects,
  fallback,
}: {
  path: string;
  /** Folders of the chat the file was opened from; none for a Mono. */
  chat?: FileTabHome;
  /** The user's home folder: a chat there has no project. */
  home?: string;
  /** Mono layout: the projects of the space on screen. */
  spaceCwds?: readonly string[];
  /** Every known project. */
  projects: readonly string[];
  /** Project to use when neither the chat nor the path names one. */
  fallback: string;
}): FileTabHome | undefined {
  const scope = spaceCwds ?? projects;
  const same = (a: string, b: string) => pathKey(a) === pathKey(b);
  const projectless = (cwd: string) =>
    !cwd || cwd === "~" || (!!home && same(cwd, home));

  if (
    chat &&
    !projectless(chat.projectCwd) &&
    (!spaceCwds || spaceCwds.some((item) => same(item, chat.projectCwd)))
  )
    return chat;

  const containing = scope
    .filter((item) => !projectless(item) && isEqualOrInside(path, item))
    .sort((a, b) => b.length - a.length)[0];
  const root =
    containing ??
    (!projectless(fallback) &&
    (!spaceCwds || spaceCwds.some((item) => same(item, fallback)))
      ? fallback
      : spaceCwds?.[0]);
  return root ? { cwd: root, projectCwd: root } : undefined;
}
