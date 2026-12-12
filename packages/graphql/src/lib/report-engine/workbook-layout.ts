/**
 * A workbook drawn as pages: each sheet's print area, its columns fitted to a landscape
 * page's width, rows continuing onto further pages with the sheet's name and
 * "(continued)" at the top. This is the workbook's PDF and its preview; the .xlsx is
 * written from the same cells (xlsx.ts), so every figure is the same in both. Every
 * cell's figure keeps its binding, so it answers right-click on the page.
 */
import { drawChart } from './chart-layout';
import { noEvents, type Box, type LaidReport, type LayoutEvents, type Page, type TextStyle } from './model';
import type { Theme } from './theme';
import type { TypeSetter } from './typesetter';
import type { CellStyle, Workbook, WbCell } from './workbook-model';

export const SHEET_PAGE = { width: 792, height: 612, margin: 36 };
const CHAR_PT = 5.6;
const ROW_H = 17;
const PAD = 3;

const TABLE_STYLES = new Set<CellStyle>(['cell', 'label', 'head', 'group', 'subtotal', 'total']);
const rect = (x: number, y: number, w: number, h: number, fill: string, block?: string): Box => ({ kind: 'rect', x, y, w, h, fill, block });

export function layoutWorkbook(book: Workbook, ts: TypeSetter, theme: Theme, footer = ''): { report: LaidReport; events: LayoutEvents } {
  const S = theme.styles;
  const c = theme.colors;
  const events = noEvents();
  const pages: Page[] = [];
  const { width: W, height: H, margin: M } = SHEET_PAGE;
  const contentW = W - M * 2;
  const top = M + 22;
  const bottom = H - M - 14;

  const styleOf = (s: CellStyle): TextStyle => {
    switch (s) {
      case 'title':
        return S.title;
      case 'h2':
        return S.h2;
      case 'body':
        return S.body;
      case 'muted':
        return S.muted;
      case 'note':
        return S.note;
      case 'head':
        return S.head;
      case 'group':
      case 'subtotal':
      case 'total':
        return S.cellBold;
      case 'kpiLabel':
        return S.kpiLabel;
      case 'kpiValue':
        return { ...S.kpiValue, size: Math.min(S.kpiValue.size, 14), lineHeight: Math.min(S.kpiValue.lineHeight, 17) };
      default:
        return S.cell;
    }
  };

  for (const sheet of book.sheets) {
    if (sheet.settings) continue;
    const raw = sheet.widths.map((w) => w * CHAR_PT + PAD * 2);
    const total = raw.reduce((s, w) => s + w, 0) || contentW;
    // Fit all columns on the page's width, as Excel's "fit all columns on one page" prints them.
    const scale = Math.min(1, contentW / total);
    const colX: number[] = [M];
    raw.forEach((w, i) => colX.push(colX[i] + w * scale));
    const xOf = (col: number) => colX[Math.min(col - 1, colX.length - 1)] ?? M;
    const wOf = (col: number, to = col) => (colX[Math.min(to, colX.length - 1)] ?? M + contentW) - xOf(col);
    const byRow = new Map<number, WbCell[]>();
    for (const cell of sheet.cells) byRow.set(cell.r, [...(byRow.get(cell.r) ?? []), cell]);
    const mergeOf = (r: number, col: number) => sheet.merges.find((m) => m[0] === r && m[1] === col);

    // Rows a chart covers count as content, and a chart under a block keeps with its caption.
    const chartRows = new Set<number>();
    for (const ch of sheet.charts ?? []) for (let r = ch.r1; r <= ch.r2; r++) chartRows.add(r);
    const keepFrom = new Map<number, number>();
    for (const ch of sheet.charts ?? []) {
      if (ch.c1 !== 1) continue;
      let total = 0;
      for (let r = ch.r1; r <= ch.r2; r++) total += sheet.heights[r] ?? ROW_H;
      keepFrom.set(ch.r1 - 1, total);
    }
    const rowTop = new Map<number, { page: Page; y: number }>();
    const rowEnd = new Map<number, { page: Page; y: number }>();

    let page!: Page;
    let y = 0;
    let continued = false;
    const newPage = () => {
      page = { width: W, height: H, boxes: [] };
      pages.push(page);
      const head = ts.text(continued ? `${sheet.name} (continued)` : sheet.name, { ...S.small, font: 'bold', color: c.accent }, M, M, contentW / 2);
      page.boxes.push({ ...head, block: sheet.at });
      page.boxes.push(rect(M, M + 14, contentW, 0.5, c.rule, sheet.at));
      if (footer) page.boxes.push({ ...ts.text(footer, S.small, M, H - M, contentW * 0.8), block: '/footer' });
      y = top;
      continued = true;
    };
    newPage();

    for (let r = 1; r <= sheet.rows; r++) {
      const row = byRow.get(r) ?? [];
      // Rows kept blank for records with more rows are for Excel; the PDF shows this run's rows.
      if (row.length && row.every((cell) => cell.spare)) continue;
      // Lay the row's cells to find its height first.
      const laid = row.map((cell) => {
        const st = { ...styleOf(cell.style), align: cell.align ?? (typeof cell.v === 'number' || cell.v instanceof Date ? 'right' : 'left') };
        const m = mergeOf(r, cell.c);
        const w = m ? wOf(m[1], m[3]) : wOf(cell.c);
        const box = ts.text(cell.display, st, xOf(cell.c) + PAD, 0, Math.max(8, w - PAD * 2), cell.bind);
        // A cell too narrow for one line wraps only where Excel would (wrap set); elsewhere it shrinks to fit.
        let b = box;
        // Only a table's cells shrink to fit; titles and text span merged cells or wrap.
        if (!cell.wrap && !m && TABLE_STYLES.has(cell.style) && box.lines.length > 1 && st.size > 9) {
          let s2 = st;
          while (b.lines.length > 1 && s2.size > 9) {
            s2 = { ...s2, size: s2.size - 0.5 };
            b = ts.text(cell.display, s2, xOf(cell.c) + PAD, 0, Math.max(8, w - PAD * 2), cell.bind);
            events.shrunk++;
          }
        }
        return { cell, box: b, w };
      });
      const inChart = chartRows.has(r);
      const h = inChart && !row.length ? (sheet.heights[r] ?? ROW_H) : Math.max(row.length ? ROW_H : ROW_H * 0.6, sheet.heights[r] ? sheet.heights[r] * 0.75 : 0, ...laid.map((l) => l.box.h + PAD * 2));
      // A caption keeps with the header and first row under it, as a heading does in a document.
      const caption = row.some((x) => x.style === 'h2' || x.style === 'title');
      if (caption && y + h + ROW_H * 2.5 > bottom && y > top) {
        newPage();
        events.headingsMoved++;
      }
      const keep = keepFrom.get(r);
      if (keep !== undefined && y + h + keep > bottom && y > top) {
        newPage();
        events.tableContinued++;
      }
      // A blank row (the gap after a table) never starts a page: a sheet whose last
      // table fills its page would otherwise end on an empty "(continued)" page.
      if (!row.length && !inChart && y + h > bottom) {
        y = bottom;
        continue;
      }
      if (y + h > bottom && y > top) {
        newPage();
        events.tableContinued++;
      }
      for (const { cell, box, w } of laid) {
        const x = xOf(cell.c);
        if (cell.style === 'head') page.boxes.push(rect(x, y, w, h, c.accent, cell.block));
        else if (cell.style === 'group') page.boxes.push(rect(x, y, w, h, c.band, cell.block));
        else if (cell.style === 'total' || cell.style === 'subtotal') page.boxes.push(rect(x, y, w, cell.style === 'total' ? 0.75 : 0.5, cell.style === 'total' ? c.ink : c.rule, cell.block));
        else if (cell.style === 'cell') page.boxes.push(rect(x, y + h - 0.5, w, 0.5, c.rule, cell.block));
        const placed = ts.text(cell.display, box.style, x + PAD, y + PAD, Math.max(8, w - PAD * 2), cell.bind);
        page.boxes.push({ ...placed, block: cell.block, ...(cell.origin ? { origin: cell.origin } : {}) });
      }
      rowTop.set(r, { page, y });
      y += h;
      rowEnd.set(r, { page, y });
    }

    // Each chart in the cells it covers, drawn by the same code as a document's charts.
    for (const ch of sheet.charts ?? []) {
      const a = rowTop.get(ch.r1);
      const b = rowEnd.get(ch.r2);
      if (!a || !b) continue;
      const yEnd = b.page === a.page ? b.y : bottom;
      const x = xOf(ch.c1) + PAD * 2;
      const w = wOf(ch.c1, ch.c2) - PAD * 2;
      const h = Math.max(60, yEnd - a.y - 6);
      for (const box of drawChart(ch.chart, ts, theme, x, a.y + 4, w, h)) a.page.boxes.push({ ...box, block: ch.block });
    }
  }

  pages.forEach((p, i) => p.boxes.push({ ...ts.text(`Page ${i + 1} of ${pages.length}`, { ...S.small, align: 'right' }, W - M - 120, H - M, 120), block: '/footer' }));
  return { report: { code: book.code, canvas: 'workbook', pages }, events };
}
