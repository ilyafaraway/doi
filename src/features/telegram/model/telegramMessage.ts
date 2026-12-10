import type { Attachment } from "../../sessions/model/session";

/** What `src-tauri/src/telegram.rs` emits for a message it admitted. */
export type TelegramMessage = {
  monoId: string;
  text: string;
  /** A photo or document, already saved to disk. */
  file?: {
    name: string;
    mimeType: string;
    size: number;
    path: string;
    /** Images only. */
    data?: string | null;
  } | null;
};

/** A file travels as an ordinary composer attachment. */
export function telegramAttachments({ file }: TelegramMessage): Attachment[] {
  if (!file) return [];
  const { data, ...rest } = file;
  return [
    {
      ...rest,
      ...(data ? { data } : {}),
      id: crypto.randomUUID(),
      kind: file.mimeType.startsWith("image/") ? "image" : "file",
    },
  ];
}
