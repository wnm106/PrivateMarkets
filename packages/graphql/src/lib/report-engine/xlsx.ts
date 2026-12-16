/**
 * The Excel writer (exceljs, MIT). Writes the workbook model as it is built
 * (workbook-model.ts): one worksheet per sheet, each cell's raw value with the Excel
 * number format of its report format, real formulas where Excel can work a cell out
 * (each with the value the report worked out as its cached result, so the file opens
 * with numbers), styles from the theme (fonts under their Office names), merged text,
 * frozen header rows, filters and tab colours. Charts on a sheet are added afterwards
 * as native Excel charts (xlsx-charts.ts). Node only.
 */
import ExcelJS from 'exceljs';
import { QUALIFIED_FUNCTION, STORED_FUNCTION } from '../tap-formula';
import { officeFont } from './fonts';
import type { Theme } from './theme';
import { addCharts } from './xlsx-charts';
import type { CellStyle, Workbook } from './workbook-model';

const argb = (hex: string) => `FF${hex.toUpperCase()}`;

export async function writeXlsx(book: Workbook, theme: Theme, info: { title: string; subject?: string }): Promise<Uint8Array> {
  const S = theme.styles;
  const c = theme.colors;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tapestrai report builder';
  wb.title = info.title;
  wb.subject = info.subject ?? '';
  wb.created = new Date(0);
  const fontFor = (style: CellStyle) => {
    const st = style === 'title' ? S.title : style === 'h2' ? S.h2 : style === 'head' ? S.head : style === 'kpiLabel' ? S.kpiLabel : style === 'kpiValue' ? S.kpiValue : style === 'muted' ? S.muted : style === 'note' ? S.note : style === 'body' ? S.body : style === 'cell' || style === 'label' ? S.cell : S.cellBold;
    // Excel's own sizes read a little larger than a page's: keep the theme's, never below 9pt.
    return { name: officeFont(st.family), size: Math.max(9, st.size), bold: st.font === 'bold', italic: st.font === 'italic', color: { argb: argb(st.color) } };
  };
  for (const sheet of book.sheets) {
    const ws = wb.addWorksheet(sheet.name, {
      properties: sheet.tabColor ? { tabColor: { argb: argb(sheet.tabColor) } } : {},
      views: [sheet.freezeRow ? { state: 'frozen', ySplit: sheet.freezeRow, showGridLines: false } : { showGridLines: false }],
      pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.5, right: 0.5, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 } },
    });
    ws.columns = sheet.widths.map((w) => ({ width: w }));
    for (const cell of sheet.cells) {
      const x = ws.getCell(cell.r, cell.c);
      // =TAPESTRAI.TAP goes into the file under the name Excel itself saves it as, so Excel ties it to the add-in on open.
      const formula = cell.f?.split(`${QUALIFIED_FUNCTION}(`).join(`${STORED_FUNCTION}(`).replace(/\bTAPESTRAI\.(ALLROWS|ROWFIELD|ROWCOUNT)\(/g, '_xldudf_TAPESTRAI_$1(');
      x.value = formula ? ({ formula, result: cell.v instanceof Date ? cell.v : (cell.v ?? cell.display) } as ExcelJS.CellFormulaValue) : (cell.v as ExcelJS.CellValue);
      if (cell.numFmt) x.numFmt = cell.numFmt;
      x.font = fontFor(cell.style);
      x.alignment = { horizontal: cell.align ?? (typeof cell.v === 'number' || cell.v instanceof Date ? 'right' : 'left'), vertical: 'top', wrapText: !!cell.wrap };
      if (cell.style === 'head') x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(c.accent) } };
      if (cell.style === 'group') x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(c.band) } };
      if (cell.style === 'kpiLabel' || cell.style === 'kpiValue') x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(c.band) } };
      if (cell.style === 'total') x.border = { top: { style: 'thin', color: { argb: argb(c.ink) } } };
      if (cell.style === 'subtotal') x.border = { top: { style: 'hair', color: { argb: argb(c.rule) } } };
      if (cell.style === 'cell' || cell.style === 'label') x.border = { bottom: { style: 'hair', color: { argb: argb(c.rule) } } };
    }
    for (const [r1, c1, r2, c2] of sheet.merges) ws.mergeCells(r1, c1, r2, c2);
    for (const [r, h] of Object.entries(sheet.heights)) ws.getRow(Number(r)).height = h;
    if (sheet.autoFilter) ws.autoFilter = sheet.autoFilter;
  }
  for (const n of book.names ?? []) wb.definedNames.add(n.ref, n.name);
  const buf = await wb.xlsx.writeBuffer();
  return addCharts(new Uint8Array(buf as ArrayBuffer), book, theme, officeFont(S.small.family ?? S.cell.family));
}
