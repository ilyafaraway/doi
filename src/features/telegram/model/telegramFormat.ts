/**
 * doi fork: a Mono's Markdown reply, rewritten for Telegram. Telegram gets
 * plain text plus its own formatting ranges ("entities") instead of a parse
 * mode, so nothing the Mono writes can break the message or need escaping.
 * Offsets and the length limit are in UTF-16 code units, which is exactly how
 * JavaScript counts string length.
 */

export type TelegramEntity = {
  type:
    | "bold"
    | "italic"
    | "strikethrough"
    | "code"
    | "pre"
    | "text_link"
    | "blockquote";
  offset: number;
  length: number;
  url?: string;
  language?: string;
};

export type TelegramPart = { text: string; entities: TelegramEntity[] };

/** Telegram's limit for one message. */
export const TELEGRAM_MESSAGE_LIMIT = 4096;
/** A reply longer than this many messages is cut, pointing to doi. */
export const TELEGRAM_MAX_PARTS = 8;
const CUT_NOTE = "\n\n… полный ответ в doi";

type Built = { text: string; entities: TelegramEntity[] };

class Builder {
  text = "";
  entities: TelegramEntity[] = [];

  append(part: Built) {
    const offset = this.text.length;
    this.text += part.text;
    for (const entity of part.entities)
      this.entities.push({ ...entity, offset: entity.offset + offset });
  }

  plain(text: string) {
    this.text += text;
  }

  wrap(
    type: TelegramEntity["type"],
    part: Built,
    extra?: Pick<TelegramEntity, "url" | "language">,
  ) {
    const offset = this.text.length;
    this.append(part);
    if (part.text.length > 0)
      this.entities.push({ type, offset, length: part.text.length, ...extra });
  }

  build(): Built {
    return { text: this.text, entities: this.entities };
  }
}

const plainPart = (text: string): Built => ({ text, entities: [] });

/** Only links Telegram opens safely; anything else stays plain text. */
function safeUrl(raw: string): string | undefined {
  const url = raw.trim().replace(/^<|>$/g, "");
  return /^(https?:\/\/|tg:\/\/|mailto:)\S+$/i.test(url) ? url : undefined;
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;

/** Where a `[text](url)` link that opens at `start` ends, or -1. */
function linkEnd(src: string, start: number): [number, number, number] | null {
  let depth = 0;
  let close = -1;
  for (let i = start; i < src.length; i += 1) {
    if (src[i] === "\\") {
      i += 1;
      continue;
    }
    if (src[i] === "[") depth += 1;
    else if (src[i] === "]") {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0 || src[close + 1] !== "(") return null;
  let parens = 0;
  for (let i = close + 1; i < src.length; i += 1) {
    if (src[i] === "(") parens += 1;
    else if (src[i] === ")") {
      parens -= 1;
      if (parens === 0) return [close, close + 2, i];
    }
  }
  return null;
}

function isWordChar(ch: string | undefined): boolean {
  return !!ch && /[\p{L}\p{N}]/u.test(ch);
}

/** Inline Markdown: emphasis, code, links. Unmatched markers stay as typed. */
export function inlineToTelegram(src: string): Built {
  const out = new Builder();
  let i = 0;
  let pending = "";
  const flush = () => {
    if (pending) out.plain(pending);
    pending = "";
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length && PUNCTUATION.test(src[i + 1])) {
      pending += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === "`") {
      let ticks = 0;
      while (src[i + ticks] === "`") ticks += 1;
      const fence = "`".repeat(ticks);
      const close = src.indexOf(fence, i + ticks);
      if (close > i + ticks) {
        flush();
        let code = src.slice(i + ticks, close);
        if (/^ .* $/.test(code)) code = code.slice(1, -1);
        out.wrap("code", plainPart(code));
        i = close + ticks;
        continue;
      }
      pending += fence;
      i += ticks;
      continue;
    }
    if (ch === "!" && src[i + 1] === "[") {
      const link = linkEnd(src, i + 1);
      if (link) {
        const [close, urlStart, urlEnd] = link;
        const alt = src.slice(i + 2, close) || "image";
        const url = safeUrl(src.slice(urlStart, urlEnd));
        flush();
        if (url) out.wrap("text_link", plainPart(alt), { url });
        else out.plain(alt);
        i = urlEnd + 1;
        continue;
      }
    }
    if (ch === "[") {
      const link = linkEnd(src, i);
      if (link) {
        const [close, urlStart, urlEnd] = link;
        const label = inlineToTelegram(src.slice(i + 1, close));
        const url = safeUrl(src.slice(urlStart, urlEnd).split(/\s+"/)[0]);
        flush();
        if (url) out.wrap("text_link", label, { url });
        else out.append(label);
        i = urlEnd + 1;
        continue;
      }
    }
    if (ch === "<") {
      const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(src.slice(i));
      if (auto) {
        pending += auto[1];
        i += auto[0].length;
        continue;
      }
    }
    const pair = src.slice(i, i + 2);
    if (pair === "**" || pair === "__" || pair === "~~") {
      const close = src.indexOf(pair, i + 2);
      const inner = close > i + 2 ? src.slice(i + 2, close) : "";
      const leftFlank =
        pair !== "__" ||
        (!isWordChar(src[i - 1]) && !isWordChar(src[close + 2]));
      if (inner && !/^\s|\s$/.test(inner) && leftFlank) {
        flush();
        out.wrap(
          pair === "~~" ? "strikethrough" : "bold",
          inlineToTelegram(inner),
        );
        i = close + 2;
        continue;
      }
      pending += pair;
      i += 2;
      continue;
    }
    if (ch === "*" || ch === "_") {
      let close = -1;
      for (let j = i + 1; j < src.length; j += 1) {
        if (src[j] === "\\") {
          j += 1;
          continue;
        }
        if (src[j] === ch && src[j + 1] !== ch && src[j - 1] !== ch) {
          close = j;
          break;
        }
      }
      const inner = close > i + 1 ? src.slice(i + 1, close) : "";
      const flank =
        ch === "*" || (!isWordChar(src[i - 1]) && !isWordChar(src[close + 1]));
      if (inner && !/^\s|\s$/.test(inner) && flank) {
        flush();
        out.wrap("italic", inlineToTelegram(inner));
        i = close + 1;
        continue;
      }
    }
    pending += ch;
    i += 1;
  }
  flush();
  return out.build();
}

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*(:?-{2,}:?\s*)?\|?\s*$/;

function tableCells(line: string): string[] {
  const body = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === "\\" && body[i + 1] === "|") {
      cell += "|";
      i += 1;
    } else if (body[i] === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += body[i];
  }
  cells.push(cell.trim());
  return cells;
}

/**
 * The whole reply as one Telegram text. Headings and a table's header become
 * bold lines, list markers bullets, a table one line per row; code blocks and
 * quotes keep their own formatting.
 */
export function markdownToTelegram(markdown: string): TelegramPart {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out = new Builder();
  let blank = 0;
  const line = (part: Built) => {
    if (out.text.length > 0) out.plain(blank > 0 ? "\n\n" : "\n");
    blank = 0;
    out.append(part);
  };
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const fence = /^\s*(```+|~~~+)\s*([\w+#.-]*)/.exec(raw);
    if (fence) {
      const code: string[] = [];
      let j = i + 1;
      while (j < lines.length && !lines[j].trim().startsWith(fence[1])) {
        code.push(lines[j]);
        j += 1;
      }
      i = j;
      const body = code.join("\n");
      if (body.trim())
        line(
          (() => {
            const b = new Builder();
            b.wrap(
              "pre",
              plainPart(body),
              fence[2] ? { language: fence[2] } : undefined,
            );
            return b.build();
          })(),
        );
      continue;
    }
    if (!raw.trim()) {
      blank += 1;
      continue;
    }
    if (TABLE_ROW.test(raw) && TABLE_RULE.test(lines[i + 1] ?? "")) {
      const header = tableCells(raw);
      const b = new Builder();
      b.wrap("bold", inlineToTelegram(header.filter(Boolean).join(" · ")));
      line(b.build());
      let j = i + 2;
      while (j < lines.length && TABLE_ROW.test(lines[j])) {
        const cells = tableCells(lines[j]).filter(Boolean);
        if (cells.length) line(inlineToTelegram(`• ${cells.join(" · ")}`));
        j += 1;
      }
      i = j - 1;
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(raw);
    if (heading) {
      const b = new Builder();
      b.wrap("bold", inlineToTelegram(heading[1]));
      line(b.build());
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(raw)) {
      blank += 1;
      continue;
    }
    if (/^\s*>/.test(raw)) {
      const quoted: string[] = [];
      let j = i;
      while (j < lines.length && /^\s*>/.test(lines[j])) {
        quoted.push(lines[j].replace(/^\s*>\s?/, ""));
        j += 1;
      }
      i = j - 1;
      const inner = markdownToTelegram(quoted.join("\n"));
      const b = new Builder();
      b.wrap("blockquote", inner);
      line(b.build());
      continue;
    }
    const bullet = /^(\s*)[-*+]\s+(\[([ xX])\]\s+)?(.*)$/.exec(raw);
    if (bullet) {
      const depth = Math.min(
        3,
        Math.floor(bullet[1].replace(/\t/g, "  ").length / 2),
      );
      const mark = bullet[2] ? (bullet[3] === " " ? "☐" : "☑") : "•";
      const b = new Builder();
      b.plain(`${"  ".repeat(depth)}${mark} `);
      b.append(inlineToTelegram(bullet[4]));
      line(b.build());
      continue;
    }
    const numbered = /^(\s*)(\d{1,3})[.)]\s+(.*)$/.exec(raw);
    if (numbered) {
      const depth = Math.min(3, Math.floor(numbered[1].length / 2));
      const b = new Builder();
      b.plain(`${"  ".repeat(depth)}${numbered[2]}. `);
      b.append(inlineToTelegram(numbered[3]));
      line(b.build());
      continue;
    }
    line(inlineToTelegram(raw.trim()));
  }
  return out.build();
}

function clip(part: TelegramPart, start: number, end: number): TelegramPart {
  return {
    text: part.text.slice(start, end),
    entities: part.entities.flatMap((entity) => {
      const from = Math.max(entity.offset, start);
      const to = Math.min(entity.offset + entity.length, end);
      return to > from
        ? [{ ...entity, offset: from - start, length: to - from }]
        : [];
    }),
  };
}

/** The best place to end a message at or before `limit` units in. */
function cutAt(text: string, start: number, limit: number): number {
  const max = start + limit;
  if (max >= text.length) return text.length;
  const window = text.slice(start, max);
  const floor = Math.floor(limit / 2);
  for (const separator of ["\n\n", "\n", " "]) {
    const at = window.lastIndexOf(separator);
    if (at >= floor) return start + at;
  }
  // No boundary at all: cut hard, but never inside a surrogate pair.
  const code = text.charCodeAt(max - 1);
  return code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
}

/**
 * Splits a long text into Telegram messages on paragraph, line or word
 * boundaries, each formatting range clipped to the message it falls in.
 */
export function splitTelegram(
  part: TelegramPart,
  limit = TELEGRAM_MESSAGE_LIMIT,
): TelegramPart[] {
  const parts: TelegramPart[] = [];
  let start = 0;
  while (start < part.text.length) {
    const end = cutAt(part.text, start, limit);
    const piece = clip(part, start, end);
    if (piece.text.trim()) parts.push(piece);
    start = end;
    while (start < part.text.length && /\s/.test(part.text[start])) start += 1;
  }
  return parts;
}

/** A Mono's reply, ready for `telegram_send`. */
export function telegramParts(
  markdown: string,
  limit = TELEGRAM_MESSAGE_LIMIT,
  maxParts = TELEGRAM_MAX_PARTS,
): TelegramPart[] {
  const whole = markdownToTelegram(markdown.trim());
  if (!whole.text.trim()) return [];
  const parts = splitTelegram(whole, limit);
  if (parts.length <= maxParts) return parts;
  const kept = parts.slice(0, maxParts);
  const last = kept[maxParts - 1];
  const room = limit - CUT_NOTE.length;
  const trimmed =
    last.text.length > room ? clip(last, 0, cutAt(last.text, 0, room)) : last;
  kept[maxParts - 1] = {
    text: trimmed.text + CUT_NOTE,
    entities: trimmed.entities,
  };
  return kept;
}
