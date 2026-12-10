import type { Attachment } from "../../sessions/model/session";

/** What `src-tauri/src/telegram.rs` emits for a message it admitted. */
export type TelegramMessage = {
  monoId: string;
  text: string;
  photo?: {
    name: string;
    mimeType: string;
    size: number;
    path: string;
    data: string;
  } | null;
};

/** A photo travels as an ordinary composer attachment, bytes included. */
export function telegramAttachments({ photo }: TelegramMessage): Attachment[] {
  if (!photo) return [];
  return [{ ...photo, id: crypto.randomUUID(), kind: "image" }];
}
