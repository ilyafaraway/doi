import {
  rememberProject,
  type RecentProject,
} from "../../features/projects/model/recents";
import type { QuickLaunch } from "../../features/quick-composer/model/quickComposer";
import { applyQuickWorkspace } from "../../features/quick-composer/model/quickWorkspace";
import { prepareAttachments } from "../../features/sessions/model/attachments";
import { sameSubmittedPrompt } from "../../features/sessions/model/operatorCommand";
import {
  mergeModelSettings,
  resolveModel,
} from "../../features/sessions/model/models";
import {
  newSession,
  type AccountRoute,
  type Block,
  type Session,
  type Attachment,
} from "../../features/sessions/model/session";
import {
  newTab,
  type SplitDir,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import type { SubmissionAcceptance } from "./submissionAcceptance";

export function accountNoteBlock(text: string, route?: AccountRoute): Block {
  return {
    id: crypto.randomUUID(),
    role: "system",
    text,
    notice: "account",
    ...(route ? { accountRoute: route } : {}),
  };
}

/** Complete the workspace handoff before the receiver acknowledges the launch. */
export async function acceptQuickLaunch(
  launch: QuickLaunch,
  deliveryId: string,
  workspace: {
    getSessions: () => Session[];
    updateSessions: (update: (sessions: Session[]) => Session[]) => void;
    appendTab: (tab: WorkspaceTab, cwd: string) => void;
    placeSession?: (
      sessionId: string,
      placement: { direction: SplitDir; besideSessionId: string },
      cwd: string,
    ) => string;
    setProjectCwd: (cwd: string) => void;
    setRecents: (recents: RecentProject[]) => void;
    revealTab: (id: string, cwd: string) => void;
    submit: (
      sessionId: string,
      text: string,
      attachments: Attachment[],
      options?: { intent: "plan" | "orchestrate" },
    ) => SubmissionAcceptance;
    saveDraft?: (
      sessionId: string,
      text: string,
      attachments: Attachment[],
      requestId: string,
    ) => SubmissionAcceptance;
  },
  placement?: { direction: SplitDir; besideSessionId: string },
  /** Off for a session followed elsewhere, such as from the Mono that ran it. */
  openTab = true,
): Promise<void> {
  // Rehydrate image previews in this webview; the floating panel sends paths.
  const attachments = await prepareAttachments(launch.attachments ?? []);
  const existing = workspace
    .getSessions()
    .find((session) => session.id === deliveryId);
  const previous = existing?.blocks.find(
    (block) => block.appRequestId === deliveryId,
  );
  if (previous) {
    if (
      !sameSubmittedPrompt(previous, launch.prompt) ||
      (!launch.draft && !!previous.draft)
    )
      throw new Error("Request ID was already used for another session launch");
    return;
  }
  if (
    existing?.quickLaunchAccepted ||
    existing?.blocks.some((block) => block.role === "user" && !block.draft)
  )
    return;
  const session =
    existing ??
    applyQuickWorkspace(
      newSession(launch.harness, launch.cwd, launch.model, launch.runtimeMode),
      launch,
    );
  session.id = deliveryId;
  if (!existing && launch.sidebarHidden) session.sidebarHidden = true;
  // doi fork: only a brand-new session takes the priority's account.
  if (!existing && launch.providerAccountId)
    session.providerAccountId = launch.providerAccountId;
  if (launch.modelSettings) {
    session.modelSettings = mergeModelSettings(
      resolveModel(session.harness, session.model),
      launch.modelSettings,
    );
  }
  if (!existing) {
    const tab = newTab(session.id);
    // Resolve the target before adding the session, so a closed pane cannot
    // leave behind an orphaned launch if placement fails.
    const tabId = placement
      ? workspace.placeSession?.(session.id, placement, launch.cwd)
      : tab.id;
    if (!tabId) throw new Error("The target pane is unavailable");
    workspace.updateSessions((sessions) => [...sessions, session]);
    if (!placement && openTab) workspace.appendTab(tab, launch.cwd);
    if (launch.reveal && (placement || openTab)) {
      // The title bar filters tabs by this project. Select it before the tab.
      workspace.setProjectCwd(launch.cwd);
      workspace.setRecents(rememberProject(launch.cwd));
      workspace.revealTab(tabId, launch.cwd);
    }
  }
  if (launch.draft) {
    if (
      !workspace.saveDraft ||
      !(await workspace.saveDraft(
        session.id,
        launch.prompt,
        attachments,
        deliveryId,
      ))
    ) {
      throw new Error("The workspace could not save the session draft yet.");
    }
  } else if (
    !(await workspace.submit(
      session.id,
      launch.prompt,
      attachments,
      ...(launch.intent ? [{ intent: launch.intent }] : []),
    ))
  ) {
    throw new Error("The workspace could not accept the queued session yet.");
  }
  // doi fork: say on the thread which subscription it took.
  const note = launch.accountNote
    ? accountNoteBlock(launch.accountNote, launch.accountRoute)
    : undefined;
  workspace.updateSessions((sessions) =>
    sessions.map((item) =>
      item.id === deliveryId
        ? {
            ...item,
            quickLaunchAccepted: true,
            ...(note ? { blocks: [...item.blocks, note] } : {}),
          }
        : item,
    ),
  );
}
