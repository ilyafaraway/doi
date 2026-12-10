import { describe, expect, it } from "vitest";
import type { Block } from "../../sessions/model/session";
import {
  TELEGRAM_NO_REPLY,
  telegramMessageForTurn,
  telegramRoute,
  turnReplyText,
} from "./telegramReply";

const earlier: Block[] = [
  { id: "u0", role: "user", text: "старый вопрос" },
  { id: "a0", role: "assistant", text: "Старый ответ" },
];

function turn(...blocks: Block[]): Block[] {
  return [...earlier, ...blocks];
}

describe("which Mono turns answer in Telegram", () => {
  it("answers a Telegram message there with this turn's final reply only", () => {
    const route = telegramRoute(3, earlier, "telegram", false);
    const blocks = turn(
      {
        id: "u1",
        role: "user",
        text: "что нового?",
        messageSource: "telegram",
      },
      { id: "p1", role: "assistant", text: "Сейчас посмотрю." },
      { id: "t1", role: "tool", text: "Read file" },
      { id: "a1", role: "assistant", text: "**Две** новости." },
    );
    expect(telegramMessageForTurn(route, blocks, false)).toBe(
      "**Две** новости.",
    );
  });

  it("does not mirror a message typed in doi", () => {
    const route = telegramRoute(3, earlier, undefined, false);
    const blocks = turn(
      { id: "u1", role: "user", text: "в doi" },
      { id: "a1", role: "assistant", text: "Ответ" },
    );
    expect(telegramMessageForTurn(route, blocks, false)).toBeUndefined();
    expect(telegramMessageForTurn(undefined, blocks, false)).toBeUndefined();
  });

  it("still sends a launched session's report, as before", () => {
    const route = telegramRoute(3, earlier, undefined, true);
    const blocks = turn(
      { id: "u1", role: "user", text: "report", internal: true },
      { id: "a1", role: "assistant", text: "Тред готов." },
    );
    expect(telegramMessageForTurn(route, blocks, false)).toBe("Тред готов.");
    // A report that produced nothing says nothing.
    expect(telegramMessageForTurn(route, turn(), false)).toBeUndefined();
  });

  it("never resends an older reply after an empty or failed turn", () => {
    const route = telegramRoute(3, earlier, "telegram", false);
    expect(
      turnReplyText(turn({ id: "u1", role: "user", text: "?" }), route.before),
    ).toBe("");
    expect(
      telegramMessageForTurn(
        route,
        turn({ id: "u1", role: "user", text: "?" }),
        false,
      ),
    ).toBe(TELEGRAM_NO_REPLY);
    const failed = turn(
      { id: "u1", role: "user", text: "?" },
      { id: "a1", role: "assistant", text: "Частичный ответ" },
    );
    expect(telegramMessageForTurn(route, failed, true)).toBe(TELEGRAM_NO_REPLY);
  });

  it("sends a reaction as the emoji itself", () => {
    const route = telegramRoute(3, earlier, "telegram", false);
    const blocks = turn(
      { id: "u1", role: "user", text: "спасибо" },
      { id: "a1", role: "assistant", text: "<reaction>👍</reaction>" },
    );
    expect(telegramMessageForTurn(route, blocks, false)).toBe("👍");
  });
});
