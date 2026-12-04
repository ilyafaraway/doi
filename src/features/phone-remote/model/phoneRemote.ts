import {
  isRemoteProjectPath,
  loadPinnedProjects,
  loadRecents,
  sameProjectPath,
} from "../../projects/model/recents";
import { projectName } from "../../../shared/lib/paths";

export type PhoneProject = { path: string; name: string };
export type PhoneLine = { role: "user" | "assistant"; text: string };
export type PhoneApproval = { requestId: number; label: string };
export type PhoneQuestion = {
  requestId: number;
  title: string;
  prompt: string;
  allowCustom: boolean;
  multiSelect: boolean;
  options: { id: string; label: string }[];
};
export type PhoneSnapshot = {
  projects: PhoneProject[];
  projectPath: string;
  sessionId: string;
  title: string;
  busy: boolean;
  fresh: boolean;
  lines: PhoneLine[];
  approval: PhoneApproval | null;
  question: PhoneQuestion | null;
};
export type PhoneState = {
  projectPath: string;
  sessionId: string;
  fresh: boolean;
};
export type PhoneEffect =
  | { type: "none" }
  | {
      type: "send";
      cwd: string;
      text: string;
      sessionId: string | null;
      followsUp: boolean;
    }
  | { type: "stop"; sessionId: string }
  | {
      type: "approve";
      sessionId: string;
      requestId: number;
      decision: "allow" | "deny";
    }
  | {
      type: "answer";
      sessionId: string;
      requestId: number;
      optionId: string;
      text: string;
      skip: boolean;
    };

export type PhoneCommandInput = {
  text?: string;
  path?: string;
  decision?: string;
  optionId?: string;
  skip?: boolean;
};

const MAX_TEXT = 100_000;
const LINE_CAP = 2_000;
const LINE_COUNT = 8;

export function initialPhoneState(saved?: {
  projectPath?: string;
  sessionId?: string;
}): PhoneState {
  const sessionId = saved?.sessionId?.trim() ?? "";
  return {
    projectPath: saved?.projectPath?.trim() ?? "",
    sessionId,
    fresh: sessionId.length === 0,
  };
}

/** Folders this Mac already opened. Remote machines are left out. */
export function listPhoneProjects(): PhoneProject[] {
  const paths: string[] = [];
  const add = (path: string) => {
    if (!path || path === "~" || isRemoteProjectPath(path)) return;
    if (paths.some((item) => sameProjectPath(item, path))) return;
    paths.push(path);
  };
  for (const project of loadRecents()) add(project.path);
  for (const path of loadPinnedProjects()) add(path);
  return paths.slice(0, 30).map((path) => ({ path, name: projectName(path) }));
}

export function linesFromBlocks(
  blocks: readonly { role: string; text: string }[],
): PhoneLine[] {
  const lines: PhoneLine[] = [];
  for (const block of blocks) {
    if (block.role !== "user" && block.role !== "assistant") continue;
    const text = block.text.trim();
    if (!text) continue;
    lines.push({
      role: block.role,
      text: text.length > LINE_CAP ? `${text.slice(0, LINE_CAP)}…` : text,
    });
  }
  return lines.slice(-LINE_COUNT);
}

export function buildPhoneSnapshot(input: {
  state: PhoneState;
  projects: PhoneProject[];
  title: string;
  busy: boolean;
  blocks: readonly { role: string; text: string }[];
  approval: PhoneApproval | null;
  question: PhoneQuestion | null;
}): PhoneSnapshot {
  return {
    projects: input.projects,
    projectPath: input.state.projectPath,
    sessionId: input.state.sessionId,
    title: input.title,
    busy: input.busy,
    fresh: input.state.fresh,
    lines: linesFromBlocks(input.blocks),
    approval: input.approval,
    question: input.question,
  };
}

function empty(state: PhoneState, error = ""): {
  state: PhoneState;
  effect: PhoneEffect;
  error: string;
} {
  return { state, effect: { type: "none" }, error };
}

function chosenProject(
  state: PhoneState,
  projects: readonly PhoneProject[],
): PhoneProject | undefined {
  return (
    projects.find((project) => project.path === state.projectPath) ??
    (projects.length === 1 ? projects[0] : undefined)
  );
}

/** Decide what a phone tap does. Execution stays in the desktop window. */
export function planPhoneCommand(
  state: PhoneState,
  action: string,
  input: PhoneCommandInput,
  projects: readonly PhoneProject[],
  approval: PhoneApproval | null,
  question: PhoneQuestion | null,
): { state: PhoneState; effect: PhoneEffect; error: string } {
  if (action === "state") return empty(state);
  if (action === "new") {
    return empty({ ...state, fresh: true, sessionId: "" });
  }
  if (action === "use") {
    const path = input.path ?? "";
    if (!projects.some((project) => project.path === path)) {
      return empty(state, "Этой папки нет в списке");
    }
    return empty({ ...state, projectPath: path, fresh: true, sessionId: "" });
  }
  if (!state.sessionId && (action === "stop" || action === "approve" || action === "answer")) {
    return empty(state, "Сначала отправьте задачу");
  }
  if (action === "stop") {
    return {
      state,
      effect: { type: "stop", sessionId: state.sessionId },
      error: "",
    };
  }
  if (action === "approve") {
    if (!approval) return empty(state, "Сейчас нечего разрешать");
    if (input.decision !== "allow" && input.decision !== "deny") {
      return empty(state, "Неизвестное решение");
    }
    return {
      state,
      effect: {
        type: "approve",
        sessionId: state.sessionId,
        requestId: approval.requestId,
        decision: input.decision,
      },
      error: "",
    };
  }
  if (action === "answer") {
    if (!question) return empty(state, "Сейчас нет вопроса");
    if (input.skip) {
      return {
        state,
        effect: {
          type: "answer",
          sessionId: state.sessionId,
          requestId: question.requestId,
          optionId: "",
          text: "",
          skip: true,
        },
        error: "",
      };
    }
    const optionId = input.optionId ?? "";
    if (optionId) {
      if (question.multiSelect) {
        return empty(state, "Этот вопрос нужно ответить на компьютере");
      }
      if (!question.options.some((option) => option.id === optionId)) {
        return empty(state, "Такого варианта нет");
      }
      return {
        state,
        effect: {
          type: "answer",
          sessionId: state.sessionId,
          requestId: question.requestId,
          optionId,
          text: "",
          skip: false,
        },
        error: "",
      };
    }
    return empty(state, "Выберите ответ кнопкой");
  }
  if (action !== "send") return empty(state, "Неизвестная команда");
  if (approval) return empty(state, "Сначала разрешите или отклоните действие");
  const text = (input.text ?? "").trim();
  if (!text) return empty(state, "Напишите задачу");
  if (text.length > MAX_TEXT) return empty(state, "Слишком длинное сообщение");
  if (question) {
    if (!question.allowCustom || question.multiSelect) {
      return empty(state, "Выберите ответ кнопкой");
    }
    return {
      state,
      effect: {
        type: "answer",
        sessionId: state.sessionId,
        requestId: question.requestId,
        optionId: "",
        text,
        skip: false,
      },
      error: "",
    };
  }
  const project = chosenProject(state, projects);
  if (!project) return empty(state, "Сначала выберите папку");
  const followsUp = !state.fresh && state.sessionId.length > 0;
  return {
    state: { ...state, projectPath: project.path },
    effect: {
      type: "send",
      cwd: project.path,
      text,
      sessionId: followsUp ? state.sessionId : null,
      followsUp,
    },
    error: "",
  };
}
