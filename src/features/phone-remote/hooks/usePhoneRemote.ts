import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import { buildQuestionReply } from "../../sessions/model/userQuestion";
import type { UserQuestionReply } from "../../sessions/model/userQuestion";
import { pendingApprovalForSession } from "../../notifications/model/approvalToast";
import {
  newDefaultSession,
  type RuntimeMode,
  type Session,
} from "../../sessions/model/session";
import type { ApprovalDecision } from "../../../integrations/harness";
import {
  buildPhoneSnapshot,
  initialPhoneState,
  listPhoneProjects,
  planPhoneCommand,
  type PhoneQuestion,
  type PhoneSnapshot,
  type PhoneState,
} from "../model/phoneRemote";

type Request = {
  id: string;
  action: string;
  text?: string;
  path?: string;
  decision?: string;
  optionId?: string;
  skip?: boolean;
  projectPath?: string;
  sessionId?: string;
};

type Actions = {
  stop: (sessionId: string) => void;
  approve: (
    sessionId: string,
    requestId: number,
    decision: ApprovalDecision,
  ) => void;
  answer: (
    sessionId: string,
    requestId: number,
    reply: UserQuestionReply,
  ) => void;
};

type Options = {
  runtimeMode?: RuntimeMode;
  currentSessions: () => readonly Session[];
  addSession: (session: Session) => void;
  submit: (
    sessionId: string,
    text: string,
    requestId: string,
    followsUp: boolean,
  ) => boolean;
  persist: (session: Session) => Promise<void>;
  openSession: (sessionId: string) => Promise<Session | null>;
  actions: MutableRefObject<Actions>;
};

function questionView(session: Session | undefined): PhoneQuestion | null {
  const pending = session?.pendingQuestion;
  const first = pending?.questions[0];
  if (!pending || !first) return null;
  return {
    requestId: pending.requestId,
    title: pending.title ?? "",
    prompt: first.prompt,
    allowCustom: first.allowCustom && !first.multiSelect,
    multiSelect: first.multiSelect,
    options: first.multiSelect
      ? []
      : first.options.slice(0, 8).map((option) => ({
          id: option.id,
          label: option.label,
        })),
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// doi fork: отключено по просьбе владельца вместе с «Mobile» —
// обе функции про телефон временно убраны из интерфейса.
// Чтобы включить обратно — верни true.
const PHONE_REMOTE_ENABLED = false;
export function usePhoneRemote(options: Options) {
  const current = useRef(options);
  current.current = options;
  const state = useRef<PhoneState | null>(null);

  useEffect(() => {
    if (!PHONE_REMOTE_ENABLED) return;
    let disposed = false;
    const listening = listen<Request>(
      "monocode-phone-remote-request",
      ({ payload }) => {
        void (async () => {
          const reply = async (response: {
            ok: boolean;
            error: string;
            snapshot: PhoneSnapshot;
          }) => {
            if (disposed) return;
            await invoke("phone_remote_reply", {
              id: payload.id,
              response,
            }).catch(() => undefined);
          };
          try {
            if (!state.current) {
              state.current = initialPhoneState({
                projectPath: payload.projectPath,
                sessionId: payload.sessionId,
              });
            }
            const projects = listPhoneProjects();
            let phone = state.current;
            if (
              phone.sessionId &&
              !current.current
                .currentSessions()
                .some((session) => session.id === phone.sessionId)
            ) {
              const opened = await current.current.openSession(phone.sessionId);
              if (!opened) {
                phone = { ...phone, sessionId: "", fresh: true };
              }
            }
            const live = current.current
              .currentSessions()
              .find((session) => session.id === phone.sessionId);
            const approvalNotice = live
              ? pendingApprovalForSession(live)
              : null;
            const approval =
              approvalNotice?.kind === "approval"
                ? {
                    requestId: approvalNotice.requestId,
                    label: approvalNotice.label,
                  }
                : null;
            const question = questionView(live);
            const planned = planPhoneCommand(
              phone,
              payload.action,
              payload,
              projects,
              approval,
              question,
            );
            if (planned.error) {
              state.current = planned.state;
              await reply({
                ok: false,
                error: planned.error,
                snapshot: buildPhoneSnapshot({
                  state: planned.state,
                  projects,
                  title: live?.title ?? "",
                  busy: !!live?.busy,
                  blocks: live?.blocks ?? [],
                  approval,
                  question,
                }),
              });
              return;
            }
            const effect = planned.effect;
            if (effect.type === "send") {
              if (effect.followsUp && effect.sessionId) {
                const opened = await current.current.openSession(effect.sessionId);
                if (!opened) throw new Error("Чат недоступен. Нажмите «Новый чат».");
                const duplicate = opened.blocks.some(
                  (block) => block.appRequestId === payload.id,
                );
                if (
                  !duplicate &&
                  !current.current.submit(
                    effect.sessionId,
                    effect.text,
                    payload.id,
                    true,
                  )
                ) {
                  throw new Error(
                    "Сообщение не принято. Подождите и попробуйте снова.",
                  );
                }
              } else {
                const session = newDefaultSession(
                  effect.cwd,
                  current.current.runtimeMode,
                );
                session.id = crypto.randomUUID();
                current.current.addSession(session);
                if (
                  !current.current.submit(session.id, effect.text, payload.id, false)
                ) {
                  throw new Error("Не удалось отправить сообщение.");
                }
                const saved =
                  current.current
                    .currentSessions()
                    .find((item) => item.id === session.id) ?? session;
                await current.current.persist(saved).catch(() => undefined);
                planned.state = {
                  ...planned.state,
                  sessionId: session.id,
                  fresh: false,
                };
              }
              if (effect.followsUp && effect.sessionId) {
                planned.state = {
                  ...planned.state,
                  sessionId: effect.sessionId,
                  fresh: false,
                };
              }
            } else if (effect.type === "stop") {
              current.current.actions.current.stop(effect.sessionId);
            } else if (effect.type === "approve") {
              current.current.actions.current.approve(
                effect.sessionId,
                effect.requestId,
                effect.decision,
              );
            } else if (effect.type === "answer") {
              const opened = await current.current.openSession(effect.sessionId);
              const pending = opened?.pendingQuestion;
              if (!pending || pending.requestId !== effect.requestId) {
                throw new Error("Этот вопрос уже закрыт");
              }
              const first = pending.questions[0];
              if (!first) throw new Error("Этот вопрос уже закрыт");
              const answer = effect.skip
                ? ({ kind: "skipped" } as const)
                : effect.optionId
                  ? buildQuestionReply(
                      pending.questions,
                      { [first.id]: [effect.optionId] },
                    )
                  : buildQuestionReply(pending.questions, {}, {
                      [first.id]: effect.text,
                    });
              if (answer.kind === "skipped" && !effect.skip) {
                throw new Error("Выберите ответ кнопкой");
              }
              current.current.actions.current.answer(
                effect.sessionId,
                pending.requestId,
                answer,
              );
            }
            state.current = planned.state;
            const after = current.current
              .currentSessions()
              .find((session) => session.id === planned.state.sessionId);
            const nextApproval = after
              ? pendingApprovalForSession(after)
              : null;
            await reply({
              ok: true,
              error: "",
              snapshot: buildPhoneSnapshot({
                state: planned.state,
                projects,
                title: after?.title ?? live?.title ?? "",
                busy: !!after?.busy,
                blocks: after?.blocks ?? live?.blocks ?? [],
                approval:
                  nextApproval?.kind === "approval"
                    ? {
                        requestId: nextApproval.requestId,
                        label: nextApproval.label,
                      }
                    : after
                      ? null
                      : approval,
                question: questionView(after) ?? question,
              }),
            });
          } catch (error) {
            const phone = state.current ?? initialPhoneState();
            const projects = listPhoneProjects();
            await reply({
              ok: false,
              error: message(error),
              snapshot: buildPhoneSnapshot({
                state: phone,
                projects,
                title: "",
                busy: false,
                blocks: [],
                approval: null,
                question: null,
              }),
            });
          }
        })();
      },
    );
    return () => {
      disposed = true;
      void listening.then((unlisten) => unlisten());
    };
  }, []);
}
