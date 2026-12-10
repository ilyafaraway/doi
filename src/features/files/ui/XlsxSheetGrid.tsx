// doi fork: one xlsx sheet drawn with the file's own look. The page stays white
// in every app theme, as the file's colors are made for white paper; only the
// column letters and row numbers follow the theme.
import type { CSSProperties } from "react";
import { spreadsheetColumnName } from "../model/filePreview";
import type {
  XlsxCell,
  XlsxFont,
  XlsxMerge,
  XlsxSheet,
  XlsxStyle,
} from "../model/xlsx";

const GRID_COLOR = "#d9d9d9";
const ROW_HEADER_PX = 40;
const DEFAULT_ROW_PX = 20;

function fontCss(font: XlsxFont): CSSProperties {
  const decoration = [font.underline && "underline", font.strike && "line-through"]
    .filter(Boolean)
    .join(" ");
  return {
    fontWeight: font.bold ? 700 : undefined,
    fontStyle: font.italic ? "italic" : undefined,
    textDecorationLine: decoration || undefined,
    color: font.color,
    fontSize: font.size ? `${(font.size * 4) / 3}px` : undefined,
    fontFamily: font.family
      ? `"${font.family.replace(/["\\]/g, "")}", ${/cambria|times|georgia/i.test(font.family) ? "serif" : "sans-serif"}`
      : undefined,
  };
}

/** Merged areas: the top-left cell spans, the rest are not drawn. */
function mergeMap(sheet: XlsxSheet) {
  const anchors = new Map<string, XlsxMerge>();
  const covered = new Set<string>();
  for (const merge of sheet.merges) {
    // A merge that starts in a hidden row or column is drawn as plain cells.
    if (sheet.rows[merge.top]?.hidden || !sheet.columns[merge.left]) continue;
    for (let row = merge.top; row <= merge.bottom; row++)
      for (let column = merge.left; column <= merge.right; column++)
        covered.add(`${row}:${column}`);
    covered.delete(`${merge.top}:${merge.left}`);
    anchors.set(`${merge.top}:${merge.left}`, merge);
  }
  return { anchors, covered };
}

export function XlsxSheetGrid({
  sheet,
  styles,
}: {
  sheet: XlsxSheet;
  styles: XlsxStyle[];
}) {
  const { anchors, covered } = mergeMap(sheet);
  const shown = sheet.columns.flatMap((width, column) =>
    width > 0 ? [column] : [],
  );
  const styleOf = (cell: XlsxCell | undefined) =>
    styles[cell?.style ?? 0] ?? styles[0];
  const grid = (fill: string | undefined) =>
    `1px solid ${fill ?? (sheet.gridLines ? GRID_COLOR : "transparent")}`;

  /** Long unwrapped text runs over the empty cells to its right, as in Excel. */
  const spill = (row: number, column: number) => {
    let extra = 0;
    for (let next = column + 1; next < sheet.columns.length; next++) {
      const key = `${row}:${next}`;
      const cell = sheet.rows[row].cells[next];
      if ((cell && cell.kind !== "empty") || covered.has(key) || anchors.has(key))
        break;
      extra += sheet.columns[next];
    }
    return extra;
  };

  return (
    <table
      className="table-fixed border-separate border-spacing-0 select-text"
      style={{
        width: shown.reduce(
          (sum, column) => sum + sheet.columns[column],
          ROW_HEADER_PX,
        ),
      }}
    >
      <colgroup>
        <col style={{ width: ROW_HEADER_PX }} />
        {shown.map((column) => (
          <col key={column} style={{ width: sheet.columns[column] }} />
        ))}
      </colgroup>
      <thead>
        <tr className="text-[12px]">
          <th className="sticky top-0 left-0 z-20 border-r border-b border-stroke bg-background-base" />
          {shown.map((column) => (
            <th
              key={column}
              className="sticky top-0 z-10 border-r border-b border-stroke bg-background-base py-1 font-normal text-content/45"
            >
              {spreadsheetColumnName(column)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody
        style={{
          background: "#ffffff",
          color: "#000000",
          colorScheme: "light",
          fontFamily: "Calibri, Arial, sans-serif",
          fontSize: "13.33px",
          lineHeight: 1.2,
        }}
      >
        {sheet.rows.map((row, index) =>
          row.hidden ? null : (
            <tr key={index} style={{ height: row.height ?? DEFAULT_ROW_PX }}>
              <th className="sticky left-0 z-10 border-r border-b border-stroke bg-background-base px-1 text-right font-sans text-[12px] font-normal text-content/45 tabular-nums">
                {index + 1}
              </th>
              {shown.map((column) => {
                const key = `${index}:${column}`;
                if (covered.has(key)) return null;
                const cell = row.cells[column];
                const style = styleOf(cell);
                const merge = anchors.get(key);
                const right = merge?.right ?? column;
                const bottom = merge?.bottom ?? index;
                const align =
                  style.align ??
                  (cell?.kind === "number"
                    ? "right"
                    : cell?.kind === "bool" || cell?.kind === "error"
                      ? "center"
                      : "left");
                const extra =
                  cell?.kind === "text" &&
                  !style.wrap &&
                  !merge &&
                  align === "left"
                    ? spill(index, column)
                    : 0;
                return (
                  <td
                    key={column}
                    colSpan={
                      merge
                        ? shown.filter((c) => c >= column && c <= right).length
                        : undefined
                    }
                    rowSpan={
                      merge
                        ? sheet.rows
                            .slice(index, bottom + 1)
                            .filter((r) => !r.hidden).length
                        : undefined
                    }
                    title={cell && cell.text.length > 60 ? cell.text : undefined}
                    style={{
                      ...fontCss(style.font),
                      ...(cell?.color ? { color: cell.color } : null),
                      background: style.fill,
                      textAlign: align,
                      verticalAlign: style.valign,
                      padding: "1px 3px",
                      paddingLeft:
                        align === "left" ? 3 + style.indent * 9 : 3,
                      paddingRight:
                        align === "right" ? 3 + style.indent * 9 : 3,
                      borderTop: style.borders.top,
                      borderLeft: style.borders.left,
                      borderRight:
                        style.borders.right ??
                        styleOf(row.cells[right + 1]).borders.left ??
                        grid(style.fill),
                      borderBottom:
                        style.borders.bottom ??
                        styleOf(sheet.rows[bottom + 1]?.cells[column]).borders
                          .top ??
                        grid(style.fill),
                    }}
                  >
                    {cell?.text ? (
                      <div
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: style.wrap ? "pre-wrap" : "nowrap",
                          overflowWrap: style.wrap ? "anywhere" : undefined,
                          ...(extra
                            ? {
                                position: "relative",
                                zIndex: 1,
                                width: sheet.columns[column] - 7 + extra,
                              }
                            : null),
                        }}
                      >
                        {cell.runs
                          ? cell.runs.map((run, i) => (
                              <span key={i} style={fontCss(run.font)}>
                                {run.text}
                              </span>
                            ))
                          : cell.text}
                      </div>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}
