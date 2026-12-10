// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { applyTint, parseXlsx } from "./xlsx";
import { formatNumber, formatText } from "./xlsxFormat";

/** A minimal zip: entries are deflated like a real xlsx. */
async function zip(files: Record<string, string>): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const source = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(content));
        controller.close();
      },
    });
    const reader = source
      .pipeThrough(new CompressionStream("deflate-raw"))
      .getReader();
    const chunks: number[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(...value);
    }
    const data = Uint8Array.from(chunks);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(18, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const header = new Uint8Array(46 + nameBytes.length);
    const hv = new DataView(header.buffer);
    hv.setUint32(0, 0x02014b50, true);
    hv.setUint16(10, 8, true);
    hv.setUint32(20, data.length, true);
    hv.setUint16(28, nameBytes.length, true);
    hv.setUint32(42, offset, true);
    header.set(nameBytes, 46);
    parts.push(local, data);
    central.push(header);
    offset += local.length + data.length;
  }
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out.buffer;
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const R =
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

const book = {
  "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?><workbook ${NS} ${R}><sheets><sheet name="Модель" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  "xl/styles.xml": `<?xml version="1.0"?><styleSheet ${NS}>
    <numFmts><numFmt numFmtId="164" formatCode="\\$#,##0;[RED]&quot;($&quot;#,##0\\)"/></numFmts>
    <fonts>
      <font><sz val="11"/><color theme="1"/><name val="Calibri"/></font>
      <font><b val="true"/><i/><sz val="13"/><color rgb="FF9C0006"/><name val="Cambria"/></font>
    </fonts>
    <fills>
      <fill><patternFill patternType="none"/></fill>
      <fill><patternFill patternType="gray125"/></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FFFFF2A8"/></patternFill></fill>
      <fill><patternFill patternType="solid"><fgColor theme="4" tint="0.8"/></patternFill></fill>
    </fills>
    <borders><border/><border><bottom style="thin"><color indexed="8"/></bottom></border></borders>
    <cellXfs>
      <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
      <xf numFmtId="9" fontId="0" fillId="2" borderId="1"/>
      <xf numFmtId="164" fontId="0" fillId="3" borderId="0"/>
      <xf numFmtId="0" fontId="1" fillId="0" borderId="0"><alignment wrapText="true" vertical="top" horizontal="center"/></xf>
    </cellXfs></styleSheet>`,
  "xl/sharedStrings.xml": `<?xml version="1.0"?><sst ${NS}><si><t>Вывод:
дорого</t></si><si><r><rPr><b/></rPr><t>Жирно </t></r><r><t xml:space="preserve">обычно</t></r></si></sst>`,
  "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet ${NS}>
    <sheetViews><sheetView showGridLines="false"/></sheetViews>
    <cols><col min="1" max="1" width="30"/><col min="3" max="3" width="9" hidden="true"/></cols>
    <sheetData>
      <row r="1" ht="30"><c r="A1" s="3" t="s"><v>0</v></c><c r="B1" s="3"/></row>
      <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="1"><v>0.2</v></c><c r="C2" s="2"><f>1+1</f><v>-1234.4</v></c></row>
    </sheetData>
    <mergeCells><mergeCell ref="A1:B1"/></mergeCells></worksheet>`,
};

describe("parseXlsx", () => {
  it("keeps fills, fonts, number formats, sizes and merges", async () => {
    const { sheets, styles } = await parseXlsx(await zip(book));
    const [sheet] = sheets;
    expect(sheet.name).toBe("Модель");
    expect(sheet.gridLines).toBe(false);
    expect(sheet.columns).toEqual([210, 64, 0]);
    expect(sheet.rows[0].height).toBe(40);
    expect(sheet.merges).toEqual([{ top: 0, left: 0, bottom: 0, right: 1 }]);

    const [title] = sheet.rows[0].cells;
    expect(title!.text).toBe("Вывод:\nдорого");
    expect(styles[title!.style]).toMatchObject({
      wrap: true,
      align: "center",
      valign: "top",
      font: { bold: true, italic: true, size: 13, color: "#9c0006" },
    });

    const [rich, share, money] = sheet.rows[1].cells;
    expect(rich!.runs?.map((r) => [r.text, r.font.bold])).toEqual([
      ["Жирно ", true],
      ["обычно", false],
    ]);
    expect(share!.text).toBe("20%");
    expect(styles[share!.style].fill).toBe("#fff2a8");
    expect(styles[share!.style].borders.bottom).toBe("1px solid #000000");
    expect(money).toMatchObject({ text: "($1,234)", color: "#ff0000" });
    expect(styles[money!.style].fill).toBe(`#${applyTint("4472C4", 0.8)}`);
  });

  it("rejects a file that is not a zip, so plain values are shown", async () => {
    await expect(parseXlsx(new ArrayBuffer(64))).rejects.toThrow();
  });
});

describe("formatNumber", () => {
  it.each([
    [0.2, "0%", "20%"],
    [0.1234, "0.0%", "12.3%"],
    [1234567.891, "#,##0", "1,234,568"],
    [1234.5, "\\$#,##0.00", "$1,234.50"],
    [-5, "\\$#,##0", "-$5"],
    [-0.001, "0.00", "0.00"],
    [1.005, "0.00", "1.01"],
    [0, '#,##0;-#,##0;"—"', "—"],
    [1500000, '#,##0.0,," млн"', "1.5 млн"],
    [42, "[$€-407]#,##0", "€42"],
    [0.1 + 0.2, "General", "0.3"],
    [12345, "0.00E+00", "1.23E+04"],
    [46365, "yyyy-mm-dd", "2026-12-09"],
    [46365.5, "d mmm yyyy h:mm", "9 Dec 2026 12:00"],
    [1.5, "[h]:mm", "36:00"],
  ])("%s as %s", (value, code, text) => {
    expect(formatNumber(value, code).text).toBe(text);
  });

  it("leaves text alone unless the format wraps it", () => {
    expect(formatText("abc", "0%").text).toBe("abc");
    expect(formatText("abc", '@" шт"').text).toBe("abc шт");
  });
});
