// doi fork: reads an `.xlsx` with its look (fills, fonts, borders, alignment,
// number formats, sizes, merges) for the read-only table view. The Rust reader
// keeps only values, so the styled view parses the file here.
import {
  BUILTIN_FORMATS,
  formatGeneral,
  formatNumber,
  formatText,
} from "./xlsxFormat";

const MAX_ROWS = 5_000;
const MAX_COLS = 200;
/** One unpacked part; guards against a tiny file that inflates without end. */
const MAX_PART_BYTES = 64 * 1024 * 1024;
const DEFAULT_COLUMN_PX = 64;

export type XlsxFont = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  /** Points. */
  size?: number;
  family?: string;
};

export type XlsxStyle = {
  font: XlsxFont;
  fill?: string;
  align?: "left" | "center" | "right" | "justify";
  valign: "top" | "middle" | "bottom";
  wrap: boolean;
  indent: number;
  borders: { top?: string; right?: string; bottom?: string; left?: string };
  numberFormat: string;
};

export type XlsxRun = { text: string; font: XlsxFont };

export type XlsxCell = {
  text: string;
  kind: "empty" | "text" | "number" | "bool" | "error";
  style: number;
  /** Set by the number format, such as red negatives. */
  color?: string;
  /** Parts of a text cell with their own look. */
  runs?: XlsxRun[];
};

export type XlsxMerge = {
  top: number;
  left: number;
  bottom: number;
  right: number;
};

export type XlsxSheet = {
  name: string;
  /** Pixel width of each column; 0 for a hidden one. */
  columns: number[];
  /** `height` in pixels when the file sets one. */
  rows: { height?: number; hidden: boolean; cells: (XlsxCell | undefined)[] }[];
  merges: XlsxMerge[];
  gridLines: boolean;
  truncated: boolean;
};

export type XlsxWorkbook = { sheets: XlsxSheet[]; styles: XlsxStyle[] };

// ---- zip ------------------------------------------------------------------

type ReadPart = (name: string) => Promise<string | null>;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
  const reader = source
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_PART_BYTES) {
      await reader.cancel();
      throw new Error("Workbook is too large to preview");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function openZip(buffer: ArrayBuffer): ReadPart {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Not an xlsx file");
  const decoder = new TextDecoder();
  const entries = new Map<
    string,
    { method: number; size: number; offset: number }
  >();
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const nameLength = view.getUint16(at + 28, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, {
      method: view.getUint16(at + 10, true),
      size: view.getUint32(at + 20, true),
      offset: view.getUint32(at + 42, true),
    });
    at +=
      46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return async (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    const start =
      entry.offset +
      30 +
      view.getUint16(entry.offset + 26, true) +
      view.getUint16(entry.offset + 28, true);
    const data = bytes.subarray(start, start + entry.size);
    if (entry.method === 0) return decoder.decode(data);
    if (entry.method === 8) return decoder.decode(await inflate(data));
    throw new Error("Unsupported xlsx compression");
  };
}

// ---- xml ------------------------------------------------------------------

const localName = (node: Element) => node.tagName.split(":").pop()!;

function parseXml(text: string): Element {
  return new DOMParser().parseFromString(text, "application/xml")
    .documentElement;
}

function children(node: Element | undefined, name?: string): Element[] {
  if (!node) return [];
  const all = Array.from(node.children);
  return name ? all.filter((c) => localName(c) === name) : all;
}

function child(node: Element | undefined, name: string): Element | undefined {
  return children(node, name)[0];
}

/** `<b/>`, `<b val="true"/>` are on; `val="false"` or `0` are off. */
function flag(node: Element | undefined): boolean {
  if (!node) return false;
  const value = node.getAttribute("val");
  return value !== "false" && value !== "0" && value !== "none";
}

const isTrue = (value: string | null | undefined) =>
  value === "1" || value === "true";

// ---- colors ---------------------------------------------------------------

/** Excel's legacy 64-color palette. */
const INDEXED = (
  "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF " +
  "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF " +
  "800000 008000 000080 808000 800080 008080 C0C0C0 808080 " +
  "9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF " +
  "000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF " +
  "00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 " +
  "3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 " +
  "003366 339966 003300 333300 993300 993366 333399 333333"
).split(" ");

const OFFICE_THEME = [
  "FFFFFF", "000000", "E7E6E6", "44546A", "4472C4", "ED7D31",
  "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72",
];
/** Theme color numbers in styles swap the dark/light pairs of the theme file. */
const THEME_ORDER = [
  "lt1", "dk1", "lt2", "dk2", "accent1", "accent2",
  "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink",
];

type Palette = { theme: string[]; indexed: string[] };

function readTheme(text: string | null): string[] {
  if (!text) return OFFICE_THEME;
  const scheme = child(child(parseXml(text), "themeElements"), "clrScheme");
  return THEME_ORDER.map((name, index) => {
    const color = child(scheme, name)?.children[0];
    const value =
      color?.getAttribute("lastClr") ?? color?.getAttribute("val") ?? "";
    return /^[0-9a-f]{6}$/i.test(value) ? value : OFFICE_THEME[index];
  });
}

/** Lightens (tint > 0) or darkens a color the way Excel does, by lightness. */
export function applyTint(hex: string, tint: number): string {
  const [r, g, b] = [0, 2, 4].map(
    (i) => parseInt(hex.slice(i, i + 2), 16) / 255,
  );
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let light = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));
  const hue =
    delta === 0 ? 0
    : max === r ? ((g - b) / delta + 6) % 6
    : max === g ? (b - r) / delta + 2
    : (r - g) / delta + 4;
  light = tint < 0 ? light * (1 + tint) : light * (1 - tint) + tint;
  const chroma = (1 - Math.abs(2 * light - 1)) * saturation;
  const x = chroma * (1 - Math.abs((hue % 2) - 1));
  const rgb = [
    [chroma, x, 0], [x, chroma, 0], [0, chroma, x],
    [0, x, chroma], [x, 0, chroma], [chroma, 0, x],
  ][Math.floor(hue) % 6];
  return rgb
    .map((v) =>
      Math.round((v + light - chroma / 2) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
}

function color(
  node: Element | undefined,
  palette: Palette,
): string | undefined {
  if (!node) return undefined;
  const rgb = node.getAttribute("rgb");
  const theme = node.getAttribute("theme");
  const indexed = node.getAttribute("indexed");
  let hex: string | undefined;
  if (rgb) hex = rgb.slice(-6);
  else if (theme !== null) hex = palette.theme[Number(theme)];
  else if (indexed !== null)
    hex =
      indexed === "64" ? "000000"
      : indexed === "65" ? "FFFFFF"
      : palette.indexed[Number(indexed)];
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return undefined;
  const tint = Number(node.getAttribute("tint") ?? 0);
  return `#${(tint ? applyTint(hex, tint) : hex).toLowerCase()}`;
}

// ---- styles ---------------------------------------------------------------

function readFont(node: Element | undefined, palette: Palette): XlsxFont {
  const size = Number(child(node, "sz")?.getAttribute("val") ?? 0);
  const name = (child(node, "name") ?? child(node, "rFont"))?.getAttribute("val");
  return {
    bold: flag(child(node, "b")),
    italic: flag(child(node, "i")),
    underline: flag(child(node, "u")),
    strike: flag(child(node, "strike")),
    color: color(child(node, "color"), palette),
    size: size || undefined,
    family: name ?? undefined,
  };
}

function readFill(
  node: Element | undefined,
  palette: Palette,
): string | undefined {
  const pattern = child(node, "patternFill");
  if (pattern) {
    const type = pattern.getAttribute("patternType");
    if (!type || type === "none" || type === "gray125") return undefined;
    return (
      color(child(pattern, "fgColor"), palette) ??
      color(child(pattern, "bgColor"), palette)
    );
  }
  // Gradients are drawn as their first color.
  const stop = child(child(node, "gradientFill"), "stop");
  return color(child(stop, "color"), palette);
}

function readBorder(
  node: Element | undefined,
  palette: Palette,
): XlsxStyle["borders"] {
  const side = (...names: string[]) => {
    const edge = names.map((n) => child(node, n)).find(Boolean);
    const style = edge?.getAttribute("style");
    if (!style || style === "none") return undefined;
    const width =
      style === "thick" ? 3
      : style === "double" ? 3
      : style.startsWith("medium") ? 2
      : 1;
    const line =
      style === "double" ? "double"
      : /dash/i.test(style) ? "dashed"
      : style === "dotted" || style === "hair" ? "dotted"
      : "solid";
    return `${width}px ${line} ${color(child(edge, "color"), palette) ?? "#000000"}`;
  };
  return {
    top: side("top"),
    right: side("right", "end"),
    bottom: side("bottom"),
    left: side("left", "start"),
  };
}

const PLAIN_STYLE: XlsxStyle = {
  font: {},
  valign: "bottom",
  wrap: false,
  indent: 0,
  borders: {},
  numberFormat: "General",
};

function readStyles(text: string | null, theme: string[]) {
  const palette: Palette = { theme, indexed: INDEXED };
  if (!text) return { styles: [PLAIN_STYLE], palette };
  const root = parseXml(text);
  const custom = children(
    child(child(root, "colors"), "indexedColors"),
    "rgbColor",
  ).map((c) => c.getAttribute("rgb")?.slice(-6) ?? "");
  if (custom.length) palette.indexed = custom;

  const formats = new Map<number, string>(
    children(child(root, "numFmts"), "numFmt").map((f) => [
      Number(f.getAttribute("numFmtId")),
      f.getAttribute("formatCode") ?? "General",
    ]),
  );
  const fonts = children(child(root, "fonts"), "font").map((f) =>
    readFont(f, palette),
  );
  const fills = children(child(root, "fills"), "fill").map((f) =>
    readFill(f, palette),
  );
  const borders = children(child(root, "borders"), "border").map((b) =>
    readBorder(b, palette),
  );
  const styles = children(child(root, "cellXfs"), "xf").map((xf): XlsxStyle => {
    const id = (name: string) => Number(xf.getAttribute(name) ?? 0);
    const alignment = child(xf, "alignment");
    const horizontal = alignment?.getAttribute("horizontal");
    const vertical = alignment?.getAttribute("vertical");
    const format = id("numFmtId");
    return {
      font: fonts[id("fontId")] ?? {},
      fill: fills[id("fillId")],
      align:
        horizontal === "left" || horizontal === "right" || horizontal === "justify"
          ? horizontal
          : horizontal === "center" || horizontal === "centerContinuous"
            ? "center"
            : undefined,
      valign:
        vertical === "top" ? "top" : vertical === "center" ? "middle" : "bottom",
      wrap: isTrue(alignment?.getAttribute("wrapText")),
      indent: Number(alignment?.getAttribute("indent") ?? 0),
      borders: borders[id("borderId")] ?? {},
      numberFormat: formats.get(format) ?? BUILTIN_FORMATS[format] ?? "General",
    };
  });
  return { styles: styles.length ? styles : [PLAIN_STYLE], palette };
}

// ---- strings and sheets ---------------------------------------------------

type SharedString = { text: string; runs?: XlsxRun[] };

function readString(node: Element, palette: Palette): SharedString {
  const runs = children(node, "r").map((run) => ({
    text: child(run, "t")?.textContent ?? "",
    font: readFont(child(run, "rPr"), palette),
  }));
  if (runs.length) return { text: runs.map((r) => r.text).join(""), runs };
  return { text: child(node, "t")?.textContent ?? "" };
}

/** "B3" → zero-based `{ row: 2, column: 1 }`. */
function cellAddress(ref: string): { row: number; column: number } {
  const match = /^\$?([A-Z]+)\$?(\d+)$/.exec(ref);
  if (!match) return { row: -1, column: -1 };
  let column = 0;
  for (const letter of match[1]) column = column * 26 + letter.charCodeAt(0) - 64;
  return { row: Number(match[2]) - 1, column: column - 1 };
}

const columnPx = (width: number) => Math.floor(width * 7 + 0.5);

function readSheet(
  name: string,
  root: Element,
  styles: XlsxStyle[],
  strings: SharedString[],
  palette: Palette,
  date1904: boolean,
): XlsxSheet {
  const view = child(child(root, "sheetViews"), "sheetView");
  const format = child(root, "sheetFormatPr");
  const defaultWidth = Number(format?.getAttribute("defaultColWidth") ?? 0);
  const fallbackPx = defaultWidth ? columnPx(defaultWidth) : DEFAULT_COLUMN_PX;
  const columnSpecs = children(child(root, "cols"), "col").map((col) => ({
    from: Number(col.getAttribute("min")) - 1,
    to: Number(col.getAttribute("max")) - 1,
    width: Number(col.getAttribute("width") ?? 0),
    hidden: isTrue(col.getAttribute("hidden")),
    style: Number(col.getAttribute("style") ?? 0),
  }));
  const columnSpec = (column: number) =>
    columnSpecs.find((s) => column >= s.from && column <= s.to);

  const rows: XlsxSheet["rows"] = [];
  let width = 0;
  let truncated = false;
  const ensureRow = (index: number) => {
    while (rows.length <= index) rows.push({ hidden: false, cells: [] });
    return rows[index];
  };

  let rowIndex = -1;
  for (const rowNode of children(child(root, "sheetData"), "row")) {
    rowIndex = Number(rowNode.getAttribute("r") ?? rowIndex + 2) - 1;
    if (rowIndex >= MAX_ROWS) {
      // Only content past the limit counts as cut off, not stray styling.
      if (children(rowNode, "c").some((c) => c.children.length)) truncated = true;
      continue;
    }
    const cells = children(rowNode, "c");
    const height = Number(rowNode.getAttribute("ht") ?? 0);
    if (!cells.length && !height) continue;
    const row = ensureRow(rowIndex);
    row.hidden = isTrue(rowNode.getAttribute("hidden"));
    if (height) row.height = Math.round((height * 4) / 3);

    let column = -1;
    for (const node of cells) {
      const ref = node.getAttribute("r");
      column = ref ? cellAddress(ref).column : column + 1;
      const style = Number(node.getAttribute("s") ?? 0);
      const type = node.getAttribute("t") ?? "n";
      const raw = child(node, "v")?.textContent ?? "";
      const code = styles[style]?.numberFormat ?? "General";
      const cell: XlsxCell = { text: "", kind: "empty", style };
      if (type === "s" || type === "inlineStr" || type === "str") {
        const inline = child(node, "is");
        const value: SharedString | undefined =
          type === "s" ? (raw ? strings[Number(raw)] : undefined)
          : type === "inlineStr" && inline ? readString(inline, palette)
          : { text: raw };
        if (value?.text) {
          const shown = formatText(value.text, code);
          cell.kind = "text";
          cell.text = shown.text;
          cell.color = shown.color;
          if (shown.text === value.text) cell.runs = value.runs;
        }
      } else if (raw !== "") {
        if (type === "b") {
          cell.kind = "bool";
          cell.text = isTrue(raw) ? "TRUE" : "FALSE";
        } else if (type === "e") {
          cell.kind = "error";
          cell.text = raw;
        } else if (type === "d") {
          cell.kind = "text";
          cell.text = raw;
        } else {
          const number = Number(raw);
          const shown = Number.isFinite(number)
            ? formatNumber(number, code, date1904)
            : { text: formatGeneral(number) };
          cell.kind = "number";
          cell.text = shown.text;
          cell.color = shown.color;
        }
      }
      // An unstyled empty cell adds nothing; do not widen the sheet for it.
      if (cell.kind === "empty" && !style) continue;
      if (column >= MAX_COLS) {
        if (cell.kind !== "empty") truncated = true;
        continue;
      }
      row.cells[column] = cell;
      width = Math.max(width, column + 1);
    }
  }

  const merges: XlsxMerge[] = [];
  for (const node of children(child(root, "mergeCells"), "mergeCell")) {
    const [from, to = from] = (node.getAttribute("ref") ?? "").split(":");
    const start = cellAddress(from);
    const stop = cellAddress(to);
    if (start.row < 0 || start.row >= MAX_ROWS || start.column >= MAX_COLS)
      continue;
    const merge = {
      top: start.row,
      left: start.column,
      bottom: Math.min(stop.row, MAX_ROWS - 1),
      right: Math.min(stop.column, MAX_COLS - 1),
    };
    merges.push(merge);
    ensureRow(merge.bottom);
    width = Math.max(width, merge.right + 1);
  }

  // Whole-column styles paint the empty cells of the used area.
  for (let column = 0; column < width; column++) {
    const style = columnSpec(column)?.style;
    if (!style) continue;
    for (const row of rows)
      row.cells[column] ??= { text: "", kind: "empty", style };
  }

  const columns = Array.from({ length: width }, (_, column) => {
    const spec = columnSpec(column);
    if (spec?.hidden) return 0;
    return spec?.width ? columnPx(spec.width) : fallbackPx;
  });

  return {
    name,
    columns,
    rows,
    merges,
    gridLines: !["0", "false"].includes(
      view?.getAttribute("showGridLines") ?? "1",
    ),
    truncated,
  };
}

const attributeEndingWith = (node: Element, suffix: string) =>
  Array.from(node.attributes).find((a) => a.name.endsWith(suffix))?.value;

/** Resolves a relationship target against the `xl/` folder. */
const partPath = (target: string) =>
  target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;

export async function parseXlsx(buffer: ArrayBuffer): Promise<XlsxWorkbook> {
  const read = openZip(buffer);
  const workbookText = await read("xl/workbook.xml");
  if (!workbookText) throw new Error("Not an xlsx file");
  const workbook = parseXml(workbookText);
  const relations = await read("xl/_rels/workbook.xml.rels");
  const targets = new Map<string, { path: string; type: string }>(
    (relations ? children(parseXml(relations)) : []).map((r) => [
      r.getAttribute("Id") ?? "",
      {
        path: partPath(r.getAttribute("Target") ?? ""),
        type: r.getAttribute("Type") ?? "",
      },
    ]),
  );
  const byType = (type: string, fallback: string) =>
    [...targets.values()].find((t) => t.type.endsWith(`/${type}`))?.path ??
    fallback;

  const theme = readTheme(await read(byType("theme", "xl/theme/theme1.xml")));
  const { styles, palette } = readStyles(
    await read(byType("styles", "xl/styles.xml")),
    theme,
  );
  const shared = await read(byType("sharedStrings", "xl/sharedStrings.xml"));
  const strings = shared
    ? children(parseXml(shared), "si").map((si) => readString(si, palette))
    : [];
  const date1904 = isTrue(
    child(workbook, "workbookPr")?.getAttribute("date1904"),
  );

  const sheets: XlsxSheet[] = [];
  for (const node of children(child(workbook, "sheets"), "sheet")) {
    const target = targets.get(attributeEndingWith(node, ":id") ?? "");
    const text = target ? await read(target.path) : null;
    if (!text) throw new Error("Unreadable sheet");
    sheets.push(
      readSheet(
        node.getAttribute("name") ?? "",
        parseXml(text),
        styles,
        strings,
        palette,
        date1904,
      ),
    );
  }
  return { sheets, styles };
}
