import { describe, expect, it } from "vitest";
import { buildClaudeUserMessage } from "../../../integrations/harness/providers/claude/claudeProtocol";
import { ATTACHMENT_ONLY_PROMPT } from "../../sessions/model/attachments";
import { telegramAttachments } from "./telegramMessage";

const photo = {
  name: "telegram-photo.jpg",
  mimeType: "image/jpeg",
  size: 3,
  path: "/tmp/doi-attachments/telegram-photo.jpg",
  data: "/9j/",
};

describe("Telegram photos", () => {
  it("sends the image itself to the model, without a caption", () => {
    const attachments = telegramAttachments({ monoId: "m", text: "", photo });
    expect(
      buildClaudeUserMessage({ text: "", attachments }),
    ).toMatchObject({
      message: {
        content: [
          { type: "text", text: ATTACHMENT_ONLY_PROMPT },
          {
            type: "image",
            source: { type: "base64", media_type: "image/jpeg", data: "/9j/" },
          },
        ],
      },
    });
  });

  it("adds nothing to a text message", () => {
    expect(
      telegramAttachments({ monoId: "m", text: "hi", photo: null }),
    ).toEqual([]);
  });
});
