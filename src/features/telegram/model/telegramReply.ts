import { monoReplyText } from "../../monos/model/monoReaction";
import type { Session } from "../../sessions/model/session";

/** The text a finished turn would show in a notification, for Telegram too. */
export function lastMonoReplyText(session: Pick<Session, "blocks">): string {
  const reply = [...session.blocks]
    .reverse()
    .find((block) => block.role === "assistant" && block.text.trim());
  return reply ? monoReplyText(reply.text) : "";
}
