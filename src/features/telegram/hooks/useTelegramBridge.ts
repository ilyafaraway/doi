import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { findMono } from "../../monos/model/mono";
import type { Attachment, Session } from "../../sessions/model/session";
import {
  telegramAttachments,
  type TelegramMessage,
} from "../model/telegramMessage";
import { telegramParts, type TelegramPart } from "../model/telegramFormat";

const MESSAGE_EVENT = "doi-telegram-message";

/** Said in Telegram when doi could not take a message in. */
export const TELEGRAM_NOT_ACCEPTED =
  "Сообщение не дошло до моно в doi. Пришлите его ещё раз чуть позже.";

type Options = {
  openSession: (sessionId: string) => Promise<Session | null>;
  /** Submits as a Telegram message; false when doi did not take it. */
  submit: (
    sessionId: string,
    text: string,
    attachments: Attachment[],
    requestId: string,
  ) => boolean;
};

/**
 * Feeds a Telegram bot's incoming messages into its Mono's chat, marked as
 * coming from Telegram. Rust does the polling; this just routes the text to
 * the right conversation. Sending the reply back out is handled where a
 * Mono's turn finishes, not here.
 */
export function useTelegramBridge(options: Options) {
  const current = useRef(options);
  current.current = options;

  useEffect(() => {
    let disposed = false;
    const listening = listen<TelegramMessage>(MESSAGE_EVENT, ({ payload }) => {
      void (async () => {
        if (disposed) return;
        const mono = findMono(payload.monoId);
        const sessionId = mono?.sessionId;
        let accepted = false;
        try {
          const opened = sessionId
            ? await current.current.openSession(sessionId)
            : null;
          if (disposed) return;
          accepted =
            !!sessionId &&
            !!opened &&
            current.current.submit(
              sessionId,
              payload.text,
              telegramAttachments(payload),
              crypto.randomUUID(),
            );
        } catch (error) {
          console.warn("[doi] telegram message not delivered", error);
        }
        // The sender would otherwise wait for an answer that never comes.
        if (!accepted && !disposed)
          void sendTelegramText(payload.monoId, TELEGRAM_NOT_ACCEPTED);
      })();
    });
    return () => {
      disposed = true;
      void listening.then((unlisten) => unlisten());
    };
  }, []);
}

/** What Rust reports for one reply. */
export type TelegramSendOutcome = {
  status: "sent" | "skipped" | "rejected" | "unknown";
  sent: number;
  total: number;
  reason: string;
};

async function sendParts(
  monoId: string,
  parts: TelegramPart[],
): Promise<TelegramSendOutcome> {
  if (parts.length === 0)
    return { status: "skipped", sent: 0, total: 0, reason: "" };
  try {
    return await invoke<TelegramSendOutcome>("telegram_send", {
      monoId,
      parts,
    });
  } catch (error) {
    // The command itself broke off: the message may or may not have gone.
    return {
      status: "unknown",
      sent: 0,
      total: parts.length,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Sends a Mono's Markdown reply to its Telegram chat, formatted and split for
 * Telegram. `skipped` when the Mono has no paired bot. Never retried here:
 * after an unknown outcome a retry could post the reply twice.
 */
export function sendMonoReplyToTelegram(
  monoId: string,
  markdown: string,
): Promise<TelegramSendOutcome> {
  return sendParts(monoId, telegramParts(markdown));
}

/** A short notice of the app's own, sent as is. */
export function sendTelegramText(
  monoId: string,
  text: string,
): Promise<TelegramSendOutcome> {
  return sendParts(monoId, [{ text, entities: [] }]);
}

/** How a failed send reads in the Mono's chat; undefined when nothing failed. */
export function telegramFailureNotice(
  outcome: TelegramSendOutcome,
): string | undefined {
  if (outcome.status === "sent" || outcome.status === "skipped")
    return undefined;
  const reason = outcome.reason.trim() || "без подробностей";
  const progress =
    outcome.total > 1
      ? ` Дошло частей: ${outcome.sent} из ${outcome.total}.`
      : "";
  return outcome.status === "rejected"
    ? `Ответ не ушёл в Telegram: ${reason}.${progress}`
    : `Неизвестно, дошёл ли ответ в Telegram: ${reason}.${progress} Повторно не отправляю, чтобы не задвоить.`;
}
