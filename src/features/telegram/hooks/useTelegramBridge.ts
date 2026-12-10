import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { findMono } from "../../monos/model/mono";
import type { Attachment, Session } from "../../sessions/model/session";
import {
  telegramAttachments,
  type TelegramMessage,
} from "../model/telegramMessage";

const MESSAGE_EVENT = "doi-telegram-message";

type Options = {
  openSession: (sessionId: string) => Promise<Session | null>;
  submit: (
    sessionId: string,
    text: string,
    attachments: Attachment[],
    requestId: string,
  ) => boolean;
};

/**
 * Feeds a Telegram bot's incoming messages into its Mono's chat, as if typed
 * in the composer. Rust does the polling; this just routes the text to the
 * right conversation. Sending the reply back out is handled where a Mono's
 * turn finishes, not here.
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
        if (!sessionId) return;
        const opened = await current.current.openSession(sessionId);
        if (disposed || !opened) return;
        current.current.submit(
          sessionId,
          payload.text,
          telegramAttachments(payload),
          crypto.randomUUID(),
        );
      })();
    });
    return () => {
      disposed = true;
      void listening.then((unlisten) => unlisten());
    };
  }, []);
}

/** Best-effort: silently does nothing if this Mono has no bot configured. */
export function sendMonoReplyToTelegram(monoId: string, text: string): void {
  if (!text.trim()) return;
  void invoke("telegram_send", { monoId, text }).catch(() => undefined);
}
