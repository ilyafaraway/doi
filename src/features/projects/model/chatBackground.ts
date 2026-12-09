import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
// doi fork: Mono layout — each space keeps its background in its own file.
import { loadMonoLayout } from "../../settings/model/monoLayout";
import { loadActiveSpaceId } from "../../spaces/model/spaces";
import { markChatBackgroundChanged } from "../../settings/model/appearance";

/** The file key of the active space's background, in the Mono layout. */
function spaceBackgroundKey(): string | undefined {
  const space = loadMonoLayout() ? loadActiveSpaceId() : undefined;
  return space ? `doi-space:${space}` : undefined;
}

export async function pickAndSaveChatBackground(): Promise<string | null> {
  const sourcePath = await open({
    multiple: false,
    directory: false,
    title: "Choose chat background",
    filters: [
      {
        name: "Images",
        extensions: ["png", "jpg", "jpeg", "gif", "webp"],
      },
    ],
  });
  if (typeof sourcePath !== "string" || !sourcePath) return null;
  const spaceKey = spaceBackgroundKey();
  const saved = spaceKey
    ? await invoke<string>("save_project_chat_background", {
        project: spaceKey,
        sourcePath,
      })
    : await invoke<string>("save_chat_background", { sourcePath });
  markChatBackgroundChanged(saved);
  return saved;
}

export function removeChatBackground(): Promise<void> {
  const spaceKey = spaceBackgroundKey();
  // A space's own file goes; the shared one stays for the other spaces.
  return spaceKey
    ? invoke<void>("remove_project_chat_background", { project: spaceKey })
    : invoke<void>("remove_chat_background");
}

export async function pickAndSaveProjectChatBackground(
  project: string,
): Promise<string | null> {
  const sourcePath = await open({
    multiple: false,
    directory: false,
    title: "Choose project chat background",
    filters: [
      {
        name: "Images",
        extensions: ["png", "jpg", "jpeg", "gif", "webp"],
      },
    ],
  });
  if (typeof sourcePath !== "string" || !sourcePath) return null;
  return invoke<string>("save_project_chat_background", {
    project,
    sourcePath,
  });
}

export function clearProjectChatBackground(project: string): Promise<void> {
  return invoke<void>("remove_project_chat_background", { project });
}

export function projectChatBackgroundSrc(
  path: string,
  revision: number,
): string {
  return `${convertFileSrc(path)}?v=${revision}`;
}
