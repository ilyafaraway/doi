import { describe, expect, it } from "vitest";
import { buildClaudeUserMessage } from "../../../integrations/harness/providers/claude/claudeProtocol";
import { buildTurnSteerParams } from "../../../integrations/harness/providers/codex/codexProtocol";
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
    const attachments = telegramAttachments({ monoId: "m", text: "", file: photo });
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
      telegramAttachments({ monoId: "m", text: "hi", file: null }),
    ).toEqual([]);
  });
});

describe("Telegram documents", () => {
  const file = {
    name: "Договор.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    size: 10,
    path: "/tmp/doi-attachments/1-2-.docx",
    data: null,
  };
  const pathLine = `Attached file (read from disk): "${file.path}"`;

  it.each([
    ["", ATTACHMENT_ONLY_PROMPT],
    ["перескажи", "перескажи"],
  ])("gives the model the path to read (caption %j)", (text, prompt) => {
    const attachments = telegramAttachments({ monoId: "m", text, file });
    expect(attachments).toMatchObject([{ kind: "file", name: file.name }]);
    expect(attachments[0]).not.toHaveProperty("data");
    expect(buildClaudeUserMessage({ text, attachments })).toMatchObject({
      message: {
        content: [
          { type: "text", text: prompt },
          { type: "text", text: pathLine },
        ],
      },
    });
    expect(JSON.stringify(
      buildTurnSteerParams({
        threadId: "t",
        expectedTurnId: "u",
        prompt: text,
        attachments,
      }),
    )).toContain(
      JSON.stringify(pathLine).slice(1, -1),
    );
  });
});
