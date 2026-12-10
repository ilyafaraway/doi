// doi fork: a file opened from a chat opens beside that chat, in the chat's
// own top tab. The top bar then shows the tab as two sections, chat and file.

import {
  closeLeaf,
  leafIds,
  openEditorTab,
  type FilePaneTab,
  type WorkspaceTab,
} from "./layout";

/** The chat and the file of a tab that holds exactly one of each. */
export type ChatFileSplit = {
  /** The conversation pane (a session id). */
  chatId: string;
  /** The editor pane beside it. */
  paneId: string;
  /** The editor pane's active file. */
  file: FilePaneTab;
};

/** The workspace tab that shows this chat as one of its panes. */
export function findChatTab(
  tabs: readonly WorkspaceTab[],
  sessionId: string,
): WorkspaceTab | undefined {
  return tabs.find((tab) => {
    const surfaces = new Set([
      ...tab.editorPanes.map((pane) => pane.id),
      ...(tab.terminalPanes ?? []).map((pane) => pane.id),
    ]);
    return !surfaces.has(sessionId) && leafIds(tab.layout).includes(sessionId);
  });
}

/**
 * Open `file` beside the chat `chatId` of `tab`. With no editor pane yet the
 * file splits off to the chat's right. Otherwise it lands in the editor pane
 * already there: a preview file is replaced, a kept one (edited or pinned)
 * stays as a second file tab of that pane, so no further split appears.
 */
export function openFileBesideChat(
  tab: WorkspaceTab,
  chatId: string,
  file: FilePaneTab,
  pin = false,
): WorkspaceTab {
  if (tab.editorPanes.length === 0)
    return openEditorTab({ ...tab, focusedId: chatId }, file, {
      pin,
      split: "right",
    });
  const pane =
    tab.editorPanes.find((entry) => entry.id === tab.focusedId) ??
    tab.editorPanes[0];
  return openEditorTab({ ...tab, focusedId: pane.id }, file, { pin });
}

/** The chat and file of a tab split into exactly one chat and one file. */
export function chatFileSplit(tab: WorkspaceTab): ChatFileSplit | undefined {
  const ids = leafIds(tab.layout);
  if (ids.length !== 2) return undefined;
  if ((tab.terminalPanes ?? []).some((pane) => ids.includes(pane.id)))
    return undefined;
  const pane = tab.editorPanes.find((entry) => ids.includes(entry.id));
  const chatId = ids.find((id) => id !== pane?.id);
  if (!pane || !chatId || tab.editorPanes.some((p) => p.id === chatId))
    return undefined;
  const file =
    pane.files.find((entry) => entry.id === pane.activeFileId) ??
    pane.files[0];
  if (!file || file.terminal) return undefined;
  return { chatId, paneId: pane.id, file };
}

/** Close the file pane of a chat-and-file tab; the chat takes the full width. */
export function closeFileBesideChat(
  tab: WorkspaceTab,
  paneId: string,
): WorkspaceTab | null {
  if (!tab.editorPanes.some((pane) => pane.id === paneId)) return null;
  const remaining = closeLeaf(tab, paneId);
  if (!remaining) return null;
  return {
    ...remaining,
    editorPanes: tab.editorPanes.filter((pane) => pane.id !== paneId),
    diffFocused: false,
  };
}
