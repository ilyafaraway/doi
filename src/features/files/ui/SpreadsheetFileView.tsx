// doi fork: Excel and OpenDocument tables open read-only as a grid. `.xlsx`
// keeps the file's own look; other kinds show plain values.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { readBinaryFile } from "../../../platform/tauri/fs";
import { watchFile } from "../model/fileWatch";
import { spreadsheetColumnName } from "../model/filePreview";
import { parseXlsx, type XlsxWorkbook } from "../model/xlsx";
import { XlsxSheetGrid } from "./XlsxSheetGrid";

type Sheet = { name: string; rows: string[][]; truncated: boolean };

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; sheets: Sheet[]; styled?: XlsxWorkbook };

async function readWorkbook(path: string): Promise<State> {
  if (/\.(xlsx|xlsm|xltx|xltm)$/i.test(path)) {
    try {
      const bytes = await readBinaryFile(path);
      const styled = await parseXlsx(bytes.buffer as ArrayBuffer);
      const sheets = styled.sheets.map(({ name, truncated }) => ({
        name,
        truncated,
        rows: [],
      }));
      return { status: "ready", sheets, styled };
    } catch (error) {
      // Show at least the values below.
      console.warn("Styled table preview failed", error);
    }
  }
  const sheets = await invoke<Sheet[]>("read_spreadsheet", { path });
  return { status: "ready", sheets };
}

/** Reads the workbook, and again whenever the file changes on disk. */
function useWorkbook(path: string): State {
  const [state, setState] = useState<State>({ status: "loading" });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let timer = 0;
    const stop = watchFile(path, () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setVersion((value) => value + 1), 300);
    });
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [path]);

  useEffect(() => {
    let cancelled = false;
    readWorkbook(path)
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: "error", message: String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [path, version]);

  return state;
}

export function SpreadsheetFileView({ path }: { path: string }) {
  const state = useWorkbook(path);
  const [active, setActive] = useState(0);

  if (state.status === "loading")
    return (
      <div className="grid h-full place-items-center text-[12px] text-content/45">
        Loading…
      </div>
    );
  if (state.status === "error")
    return (
      <div className="grid h-full place-items-center p-6 text-center text-[13px] text-content/60">
        Couldn’t read this table. {state.message}
      </div>
    );

  const sheets = state.sheets;
  const sheet = sheets[Math.min(active, sheets.length - 1)];
  const styled = state.styled?.sheets[Math.min(active, sheets.length - 1)];
  const width = sheet
    ? sheet.rows.reduce((max, row) => Math.max(max, row.length), 0)
    : 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
        {styled && styled.rows.length > 0 ? (
          <XlsxSheetGrid sheet={styled} styles={state.styled!.styles} />
        ) : !sheet || sheet.rows.length === 0 ? (
          <div className="grid h-full place-items-center text-[12px] text-content/45">
            This sheet is empty.
          </div>
        ) : (
          <table className="border-separate border-spacing-0 text-[12px] text-content/85 select-text">
            <thead>
              <tr>
                <th className="sticky top-0 left-0 z-20 min-w-10 border-r border-b border-stroke bg-background-base" />
                {Array.from({ length: width }, (_, column) => (
                  <th
                    key={column}
                    className="sticky top-0 z-10 border-r border-b border-stroke bg-background-base px-2 py-1 font-normal text-content/45"
                  >
                    {spreadsheetColumnName(column)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((row, index) => (
                <tr key={index}>
                  <th className="sticky left-0 z-10 border-r border-b border-stroke bg-background-base px-2 py-1 text-right font-normal text-content/45 tabular-nums">
                    {index + 1}
                  </th>
                  {Array.from({ length: width }, (_, column) => {
                    const value = row[column] ?? "";
                    return (
                      <td
                        key={column}
                        title={value.length > 60 ? value : undefined}
                        className={`max-w-[28rem] truncate border-r border-b border-stroke/60 px-2 py-1 whitespace-pre ${
                          /^-?[\d\s.,]+%?$/.test(value)
                            ? "text-right tabular-nums"
                            : ""
                        }`}
                      >
                        {value}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <footer className="flex h-8 shrink-0 items-center gap-1 overflow-x-auto border-t border-stroke px-2 text-[11px] text-content/50">
        {sheets.map((entry, index) => (
          <button
            key={`${index}:${entry.name}`}
            type="button"
            onClick={() => setActive(index)}
            className={`shrink-0 rounded px-2 py-0.5 ${
              entry === sheet
                ? "bg-content/10 text-content"
                : "hover:bg-content/5"
            }`}
          >
            {entry.name}
          </button>
        ))}
        <span className="flex-1" />
        {sheet?.truncated && (
          <span className="shrink-0">Showing the first 5,000 rows and 200 columns</span>
        )}
        <span className="shrink-0 pl-2">Read-only</span>
      </footer>
    </div>
  );
}
