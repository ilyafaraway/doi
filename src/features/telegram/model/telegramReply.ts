import { monoReaction } from "../../monos/model/monoReaction";
import type { Block, MessageSource } from "../../sessions/model/session";

/**
 * doi fork: which Mono turns answer in Telegram. A message that came from
 * Telegram gets its reply there, and so does the report on a session the
 * Mono launched (a notification the owner wants on the phone too). A message
 * typed in doi is answered in doi only.
 */
export type TelegramRoute = {
  /** The turn this route belongs to. */
  gen: number;
  /** A message in this turn came from Telegram, opening it or steered in. */
  fromTelegram: boolean;
  /** The turn reports on a session the Mono launched. */
  completion: boolean;
  /** Blocks that existed before the turn: none of them is its reply. */
  before: ReadonlySet<string>;
};

export function telegramRoute(
  gen: number,
  blocks: readonly Pick<Block, "id">[],
  source: MessageSource | undefined,
  completion: boolean,
): TelegramRoute {
  return {
    gen,
    fromTelegram: source === "telegram",
    completion,
    before: new Set(blocks.map((block) => block.id)),
  };
}

/** Said in Telegram when a turn it asked for ended without an answer. */
export const TELEGRAM_NO_REPLY =
  "Не получилось ответить: ход в doi закончился ошибкой. Подробности в doi.";

/**
 * The Mono's final answer in this turn, as Telegram should get it. Only text
 * the turn itself wrote counts: an empty or failed turn must not resend an
 * older reply.
 */
export function turnReplyText(
  blocks: readonly Block[],
  before: ReadonlySet<string>,
): string {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (before.has(block.id)) break;
    if (block.role !== "assistant" || block.internal || !block.text.trim())
      continue;
    return monoReaction(block.text) ?? block.text.trim();
  }
  return "";
}

/** What, if anything, a finished turn sends to Telegram. */
export function telegramMessageForTurn(
  route: TelegramRoute | undefined,
  blocks: readonly Block[],
  failed: boolean,
): string | undefined {
  if (!route || (!route.fromTelegram && !route.completion)) return undefined;
  const reply = failed ? "" : turnReplyText(blocks, route.before);
  if (reply) return reply;
  return route.fromTelegram ? TELEGRAM_NO_REPLY : undefined;
}
