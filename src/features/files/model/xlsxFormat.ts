// doi fork: Excel number format codes ("0.0%", "\$#,##0;[Red]…", dates) for
// the read-only table view. Separators are the en-US ones the owner's Mac uses.

export type Formatted = { text: string; color?: string };

/** Formats Excel keeps by number only, without writing the code into the file. */
export const BUILTIN_FORMATS: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  5: "$#,##0_);($#,##0)",
  6: "$#,##0_);[Red]($#,##0)",
  7: "$#,##0.00_);($#,##0.00)",
  8: "$#,##0.00_);[Red]($#,##0.00)",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  12: "# ?/?",
  13: "# ??/??",
  14: "m/d/yyyy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yyyy h:mm",
  37: "#,##0_);(#,##0)",
  38: "#,##0_);[Red](#,##0)",
  39: "#,##0.00_);(#,##0.00)",
  40: "#,##0.00_);[Red](#,##0.00)",
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)',
  42: '_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
  44: '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)',
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
  48: "##0.0E+0",
  49: "@",
};

const NAMED_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#b58900",
  magenta: "#ff00ff",
  cyan: "#008b8b",
};

type Token =
  | { type: "lit"; text: string }
  | { type: "digit"; char: "0" | "#" | "?" }
  | { type: "point" | "comma" | "percent" | "text" | "general" }
  | { type: "exp"; sign: "+" | "-" }
  | { type: "date"; code: string };

type Section = {
  tokens: Token[];
  color?: string;
  condition?: (value: number) => boolean;
};

function splitSections(code: string): string[] {
  const parts: string[] = [""];
  let quoted = false;
  for (let i = 0; i < code.length; i++) {
    const char = code[i];
    if (!quoted && (char === "\\" || char === "_" || char === "*")) {
      parts[parts.length - 1] += char + (code[++i] ?? "");
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (char === ";" && !quoted) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts;
}

function parseSection(code: string): Section {
  const section: Section = { tokens: [] };
  const push = (token: Token) => section.tokens.push(token);
  const lit = (text: string) => push({ type: "lit", text });

  for (let i = 0; i < code.length; ) {
    const rest = code.slice(i);
    const char = code[i];
    if (char === '"') {
      const end = code.indexOf('"', i + 1);
      lit(code.slice(i + 1, end < 0 ? code.length : end));
      i = end < 0 ? code.length : end + 1;
    } else if (char === "\\") {
      lit(code[i + 1] ?? "");
      i += 2;
    } else if (char === "_") {
      lit(" ");
      i += 2;
    } else if (char === "*") {
      i += 2;
    } else if (char === "[") {
      const end = code.indexOf("]", i);
      if (end < 0) break;
      const body = code.slice(i + 1, end);
      const named = NAMED_COLORS[body.toLowerCase()];
      const condition = /^(<=|>=|<>|<|>|=)(-?[\d.]+)$/.exec(body);
      if (named) section.color = named;
      else if (body.startsWith("$")) lit(body.slice(1).split("-")[0]);
      else if (/^(h+|m+|s+)$/i.test(body))
        push({ type: "date", code: `[${body.toLowerCase()}]` });
      else if (condition) {
        const [, op, raw] = condition;
        const limit = Number(raw);
        section.condition = (value) =>
          op === "<" ? value < limit
          : op === ">" ? value > limit
          : op === "<=" ? value <= limit
          : op === ">=" ? value >= limit
          : op === "=" ? value === limit
          : value !== limit;
      }
      i = end + 1;
    } else if (/^general/i.test(rest)) {
      push({ type: "general" });
      i += 7;
    } else if (/^(am\/pm|a\/p)/i.test(rest)) {
      const code = /^am\/pm/i.test(rest) ? "am/pm" : "a/p";
      push({ type: "date", code });
      i += code.length;
    } else if (/^[ymdhs]/i.test(rest)) {
      const run = new RegExp(`^${char}+`, "i").exec(rest)![0];
      push({ type: "date", code: run.toLowerCase() });
      i += run.length;
    } else if (/^e[+-]/i.test(rest)) {
      push({ type: "exp", sign: code[i + 1] as "+" | "-" });
      i += 2;
    } else {
      if (char === "0" || char === "#" || char === "?")
        push({ type: "digit", char });
      else if (char === ".") push({ type: "point" });
      else if (char === ",") push({ type: "comma" });
      else if (char === "%") push({ type: "percent" });
      else if (char === "@") push({ type: "text" });
      else lit(char);
      i += 1;
    }
  }
  return section;
}

export function formatGeneral(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  return String(Number(value.toPrecision(10))).replace("e", "E");
}

function roundTo(value: number, decimals: number): number {
  const scale = 10 ** decimals;
  return Math.round(Number((value * scale).toPrecision(15))) / scale;
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December",
];
const DAYS = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];

function formatDate(serial: number, tokens: Token[], date1904: boolean): string {
  const days = serial + (date1904 ? 1462 : 0);
  const date = new Date(Date.UTC(1899, 11, 30) + Math.round(days * 86_400_000));
  const twelve = tokens.some(
    (t) => t.type === "date" && (t.code === "am/pm" || t.code === "a/p"),
  );
  const dates = tokens.flatMap((t) => (t.type === "date" ? [t.code] : []));
  const pad = (value: number, length: number) =>
    String(value).padStart(length, "0");
  let seen = 0;
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== "date") {
      if (token.type === "lit") out += token.text;
      else if (token.type === "comma") out += ",";
      else if (token.type === "point") {
        let places = 0;
        while (tokens[i + 1]?.type === "digit") {
          places++;
          i++;
        }
        out += places
          ? `.${pad(date.getUTCMilliseconds(), 3).slice(0, places)}`
          : ".";
      }
      continue;
    }
    const code = token.code;
    const index = seen++;
    const minutes =
      (code === "m" || code === "mm") &&
      (/^\[?h/.test(dates[index - 1] ?? "") || /^s/.test(dates[index + 1] ?? ""));
    const hours = date.getUTCHours();
    const hour = twelve ? hours % 12 || 12 : hours;
    if (code.startsWith("[")) {
      const unit = code[1] === "h" ? 24 : code[1] === "m" ? 1440 : 86400;
      out += pad(Math.floor(serial * unit + 1e-6), code.length - 2);
    } else if (code === "am/pm") out += hours < 12 ? "AM" : "PM";
    else if (code === "a/p") out += hours < 12 ? "A" : "P";
    else if (code[0] === "y")
      out +=
        code.length > 2
          ? String(date.getUTCFullYear())
          : pad(date.getUTCFullYear() % 100, 2);
    else if (minutes) out += pad(date.getUTCMinutes(), code.length);
    else if (code[0] === "m") {
      const month = date.getUTCMonth();
      out +=
        code.length === 3 ? MONTHS[month].slice(0, 3)
        : code.length === 4 ? MONTHS[month]
        : code.length > 4 ? MONTHS[month][0]
        : pad(month + 1, code.length);
    } else if (code[0] === "d") {
      const weekday = DAYS[date.getUTCDay()];
      out +=
        code.length === 3 ? weekday.slice(0, 3)
        : code.length > 3 ? weekday
        : pad(date.getUTCDate(), code.length);
    } else if (code[0] === "h") out += pad(hour, code.length);
    else out += pad(date.getUTCSeconds(), code.length);
  }
  return out;
}

function formatDigits(value: number, tokens: Token[]): string {
  const first = tokens.findIndex((t) => t.type === "digit");
  const literal = (list: Token[]) =>
    list
      .map((t) =>
        t.type === "lit" ? t.text : t.type === "percent" ? "%" : "",
      )
      .join("");
  if (first < 0) return literal(tokens);
  let last = first;
  tokens.forEach((t, i) => {
    if (t.type === "digit") last = i;
  });

  const body = tokens.slice(first, last + 1);
  const expAt = body.findIndex((t) => t.type === "exp");
  const mantissa = expAt < 0 ? body : body.slice(0, expAt);
  const pointAt = mantissa.findIndex((t) => t.type === "point");
  const whole = pointAt < 0 ? mantissa : mantissa.slice(0, pointAt);
  const fraction = pointAt < 0 ? [] : mantissa.slice(pointAt + 1);
  const minWhole = whole.filter((t) => t.type === "digit" && t.char !== "#").length;
  const maxDecimals = fraction.filter((t) => t.type === "digit").length;
  const minDecimals = fraction.filter(
    (t) => t.type === "digit" && t.char === "0",
  ).length;
  const grouped = whole.some((t) => t.type === "comma");
  // Commas right after the digits scale by a thousand each ("#,##0,").
  let tail = last + 1;
  while (tokens[tail]?.type === "comma") tail++;
  let scaled = value / 1000 ** (tail - last - 1);
  if (tokens.some((t) => t.type === "percent")) scaled *= 100;

  let exponent = "";
  if (expAt >= 0) {
    const power = scaled === 0 ? 0 : Math.floor(Math.log10(Math.abs(scaled)));
    scaled /= 10 ** power;
    const sign = body[expAt] as { sign: "+" | "-" };
    const width = body.slice(expAt + 1).filter((t) => t.type === "digit").length;
    exponent = `E${power < 0 ? "-" : sign.sign === "+" ? "+" : ""}${String(Math.abs(power)).padStart(width, "0")}`;
  }

  const [rawWhole, rawFraction = ""] = roundTo(Math.abs(scaled), maxDecimals)
    .toFixed(maxDecimals)
    .split(".");
  let integer = rawWhole === "0" ? "" : rawWhole;
  integer = integer.padStart(minWhole, "0");
  if (grouped) integer = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let decimals = rawFraction;
  while (decimals.length > minDecimals && decimals.endsWith("0"))
    decimals = decimals.slice(0, -1);
  const number = integer + (decimals ? `.${decimals}` : "") + exponent;
  return literal(tokens.slice(0, first)) + number + literal(tokens.slice(tail));
}

export function formatNumber(
  value: number,
  code: string,
  date1904 = false,
): Formatted {
  const sections = splitSections(code || "General").map(parseSection);
  const numeric = sections.slice(0, 3);
  let section = numeric[0];
  // A negative section carries its own sign (brackets or a literal minus).
  let signed = value < 0;
  if (numeric.some((s) => s.condition)) {
    section =
      numeric.find((s) => s.condition?.(value)) ??
      numeric.find((s) => !s.condition) ??
      numeric[0];
  } else if (value < 0 && numeric[1]) {
    section = numeric[1];
    signed = false;
  } else if (value === 0 && numeric[2]) {
    section = numeric[2];
  }
  const { tokens, color } = section;

  if (tokens.some((t) => t.type === "date")) {
    return value < 0
      ? { text: formatGeneral(value), color }
      : { text: formatDate(value, tokens, date1904), color };
  }
  if (tokens.some((t) => t.type === "general" || t.type === "text")) {
    const text = tokens
      .map((t) =>
        t.type === "general" || t.type === "text"
          ? formatGeneral(Math.abs(value))
          : t.type === "lit" ? t.text : "",
      )
      .join("");
    return { text: signed ? `-${text}` : text, color };
  }
  // Fractions ("# ?/?") are not drawn; show the plain number.
  if (
    tokens.some((t) => t.type === "lit" && t.text === "/") &&
    tokens.some((t) => t.type === "digit")
  )
    return { text: formatGeneral(value), color };
  const text = formatDigits(value, tokens);
  return { text: signed && /[1-9]/.test(text) ? `-${text}` : text, color };
}

/** The fourth section of a format (or a lone "@") wraps text cells. */
export function formatText(value: string, code: string): Formatted {
  const parts = splitSections(code || "General");
  const raw = parts[3] ?? (parts.length === 1 && code.includes("@") ? code : null);
  if (raw === null) return { text: value };
  const { tokens, color } = parseSection(raw);
  return {
    text: tokens
      .map((t) => (t.type === "text" ? value : t.type === "lit" ? t.text : ""))
      .join(""),
    color,
  };
}
