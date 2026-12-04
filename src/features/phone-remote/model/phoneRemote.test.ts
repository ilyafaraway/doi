import { describe, expect, it } from "vitest";
import {
  buildPhoneSnapshot,
  initialPhoneState,
  linesFromBlocks,
  planPhoneCommand,
  type PhoneProject,
  type PhoneState,
} from "./phoneRemote";

const projects: PhoneProject[] = [
  { path: "/work/app", name: "app" },
  { path: "/work/notes", name: "notes" },
];

function plan(
  state: PhoneState,
  action: string,
  input: { text?: string; path?: string; decision?: string; optionId?: string; skip?: boolean } = {},
  approval: { requestId: number; label: string } | null = null,
) {
  return planPhoneCommand(state, action, input, projects, approval, null);
}

describe("phone remote commands", () => {
  it("starts in the only folder and then continues that chat", () => {
    const only = [projects[0]];
    const first = planPhoneCommand(
      initialPhoneState(),
      "send",
      { text: "поправь вход" },
      only,
      null,
      null,
    );
    expect(first.error).toBe("");
    expect(first.effect).toMatchObject({
      type: "send",
      cwd: "/work/app",
      followsUp: false,
      sessionId: null,
    });
    const next = planPhoneCommand(
      { projectPath: "/work/app", sessionId: "s1", fresh: false },
      "send",
      { text: "ещё раз" },
      only,
      null,
      null,
    );
    expect(next.effect).toMatchObject({
      type: "send",
      sessionId: "s1",
      followsUp: true,
    });
  });

  it("asks for a folder when several are open", () => {
    const result = plan(initialPhoneState(), "send", { text: "привет" });
    expect(result.effect.type).toBe("none");
    expect(result.error).toBe("Сначала выберите папку");
  });

  it("switches folder and starts a new chat there", () => {
    const picked = plan(
      { projectPath: "/work/app", sessionId: "s1", fresh: false },
      "use",
      { path: "/work/notes" },
    );
    expect(picked.state).toMatchObject({
      projectPath: "/work/notes",
      sessionId: "",
      fresh: true,
    });
    expect(plan(picked.state, "use", { path: "/etc/passwd" }).error).toBe(
      "Этой папки нет в списке",
    );
  });

  it("approves only the action that is waiting", () => {
    const state = { projectPath: "/work/app", sessionId: "s1", fresh: false };
    expect(plan(state, "approve", { decision: "allow" }).error).toBe(
      "Сейчас нечего разрешать",
    );
    const waiting = plan(state, "approve", { decision: "deny" }, {
      requestId: 7,
      label: "удалить файл",
    });
    expect(waiting.effect).toEqual({
      type: "approve",
      sessionId: "s1",
      requestId: 7,
      decision: "deny",
    });
    expect(plan(state, "send", { text: "дальше" }, {
      requestId: 7,
      label: "удалить файл",
    }).error).toBe("Сначала разрешите или отклоните действие");
  });

  it("answers a custom question with the typed text", () => {
    const state = { projectPath: "/work/app", sessionId: "s1", fresh: false };
    const result = planPhoneCommand(
      state,
      "send",
      { text: "синий" },
      projects,
      null,
      {
        requestId: 3,
        title: "",
        prompt: "Какой цвет?",
        allowCustom: true,
        multiSelect: false,
        options: [],
      },
    );
    expect(result.effect).toMatchObject({
      type: "answer",
      requestId: 3,
      text: "синий",
      skip: false,
    });
  });

  it("keeps the transcript short", () => {
    const blocks = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      text: `m${index}`,
    }));
    blocks.push({ role: "tool", text: "secret tool output" });
    const lines = linesFromBlocks(blocks);
    expect(lines).toHaveLength(8);
    expect(lines.some((line) => line.text.includes("secret"))).toBe(false);
    const snapshot = buildPhoneSnapshot({
      state: initialPhoneState({ projectPath: "/work/app", sessionId: "s1" }),
      projects,
      title: "app",
      busy: true,
      blocks,
      approval: null,
      question: null,
    });
    expect(snapshot.lines).toEqual(lines);
    expect(snapshot.fresh).toBe(false);
    expect(snapshot.busy).toBe(true);
  });
});
