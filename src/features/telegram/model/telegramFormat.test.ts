import { describe, expect, it } from "vitest";
import {
  inlineToTelegram,
  markdownToTelegram,
  splitTelegram,
  telegramParts,
  type TelegramPart,
} from "./telegramFormat";

/** The text each entity covers, to check offsets without counting by hand. */
function spans(part: TelegramPart) {
  return part.entities.map((entity) => ({
    type: entity.type,
    text: part.text.slice(entity.offset, entity.offset + entity.length),
    ...(entity.url ? { url: entity.url } : {}),
    ...(entity.language ? { language: entity.language } : {}),
  }));
}

describe("Markdown for Telegram", () => {
  it("turns emphasis, code and links into entities over plain text", () => {
    const part = inlineToTelegram(
      "**Готово** — см. [PR #12](https://github.com/a/b/pull/12), `npm test` и _важно_.",
    );
    expect(part.text).toBe("Готово — см. PR #12, npm test и важно.");
    expect(spans({ ...part })).toEqual([
      { type: "bold", text: "Готово" },
      {
        type: "text_link",
        text: "PR #12",
        url: "https://github.com/a/b/pull/12",
      },
      { type: "code", text: "npm test" },
      { type: "italic", text: "важно" },
    ]);
  });

  it("leaves what is not formatting as typed, with nothing to escape", () => {
    for (const text of [
      "2 * 3 = 6, a_b_c, snake_case_name",
      "<b>not html</b> & 5 > 3",
      "**unclosed bold",
      "price: $5 [not a link]",
    ]) {
      const part = inlineToTelegram(text);
      expect(part.text).toBe(text);
      expect(part.entities).toEqual([]);
    }
    expect(inlineToTelegram("\\*literal\\*").text).toBe("*literal*");
  });

  it("drops links Telegram should not open", () => {
    const part = inlineToTelegram(
      "[run](javascript:alert(1)) and [file](/etc/hosts)",
    );
    expect(part.text).toBe("run and file");
    expect(part.entities).toEqual([]);
  });

  it("counts offsets in UTF-16 units, as Telegram does", () => {
    const part = inlineToTelegram("😀 **жирный** 🎉 `код`");
    expect(spans(part)).toEqual([
      { type: "bold", text: "жирный" },
      { type: "code", text: "код" },
    ]);
    expect(part.entities[0].offset).toBe(3);
  });

  it("makes headings bold, lists bulleted and tables one line per row", () => {
    const part = markdownToTelegram(
      [
        "## Итог",
        "",
        "- первое",
        "  - вложенное",
        "* [x] сделано",
        "1. шаг",
        "",
        "| Файл | Статус |",
        "| --- | :---: |",
        "| `a.ts` | **ok** |",
        "| b.ts | fail |",
        "",
        "---",
        "> цитата",
        "",
        "```ts",
        "const a = 1;",
        "```",
      ].join("\n"),
    );
    expect(part.text).toBe(
      [
        "Итог",
        "",
        "• первое",
        "  • вложенное",
        "☑ сделано",
        "1. шаг",
        "",
        "Файл · Статус",
        "• a.ts · ok",
        "• b.ts · fail",
        "",
        "цитата",
        "",
        "const a = 1;",
      ].join("\n"),
    );
    expect(spans(part)).toEqual([
      { type: "bold", text: "Итог" },
      { type: "bold", text: "Файл · Статус" },
      { type: "code", text: "a.ts" },
      { type: "bold", text: "ok" },
      { type: "blockquote", text: "цитата" },
      { type: "pre", text: "const a = 1;", language: "ts" },
    ]);
  });
});

describe("splitting a long reply", () => {
  it("keeps short replies whole", () => {
    expect(telegramParts("Привет")).toEqual([{ text: "Привет", entities: [] }]);
    expect(telegramParts("  \n ")).toEqual([]);
  });

  it("cuts on paragraph, then line, then word boundaries", () => {
    const parts = splitTelegram(
      { text: "aaaa bbbb\n\ncccc dddd\neeee", entities: [] },
      12,
    );
    expect(parts.map((part) => part.text)).toEqual([
      "aaaa bbbb",
      "cccc dddd",
      "eeee",
    ]);
    expect(
      splitTelegram({ text: "one two three four", entities: [] }, 9).map(
        (part) => part.text,
      ),
    ).toEqual(["one two", "three", "four"]);
  });

  it("clips formatting into each part and never splits an emoji", () => {
    const text = `**${"слово ".repeat(30).trim()}**`;
    const parts = telegramParts(text, 64);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(part.text.length).toBeLessThanOrEqual(64);
      expect(part.entities).toEqual([
        { type: "bold", offset: 0, length: part.text.length },
      ]);
    }
    const emoji = splitTelegram({ text: "😀".repeat(10), entities: [] }, 5);
    expect(emoji.map((part) => part.text)).toEqual([
      "😀😀",
      "😀😀",
      "😀😀",
      "😀😀",
      "😀😀",
    ]);
  });

  it("stops at a few messages and points to doi for the rest", () => {
    const parts = telegramParts("word ".repeat(400), 100, 3);
    expect(parts).toHaveLength(3);
    expect(parts[2].text.endsWith("полный ответ в doi")).toBe(true);
    expect(parts[2].text.length).toBeLessThanOrEqual(100);
  });
});
