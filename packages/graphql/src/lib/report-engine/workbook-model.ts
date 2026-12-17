/**
 * A workbook as cells: each sheet's blocks placed down the sheet, one under another
 * with a blank row between, as the Excel writer (xlsx.ts) writes them and the PDF and
 * preview draw them (workbook-layout.ts). Pure.
 *
 * Every cell keeps its raw value (dollars, a ratio, a date) with the Excel number
 * format of the report's format, so Excel shows it as printed and can compute with it.
 * A column worked out from other columns of its row, and a table's subtotals and total,
 * are real Excel formulas over the sheet's cells; the value the report worked out is
 * kept as the formula's result. With `tap`, a figure read from a record is written as
 * =TAPESTRAI.TAP(attribute, record, as of, known), so the add-in can refresh it. The add-in
 * writes each such cell again as =TAP(...), and each table function as =TAPROW, =TAPROWS or
 * =TAPCOUNT, once it lands in a workbook (tapCellsToReenter): the file keeps the functions'
 * own stored names, which Excel ties to the add-in on open.
 */
import type { Binding } from './bindings';
import { SETTINGS_SHEET_NAME, SHEET_SEPARATOR, STAMP_LABELS } from '../report-workbook-stamp';
import type { ChartBlock } from './chart-layout';
import type { ChartDef, ColumnDef, ReportDefinition, TableDef } from './definition';
import { atPointer } from './interpret';
import { cellRef, colLetter, columnAggregate, toExcelFormula } from './excel-formula';
import { excelKeepsValue, excelNumberFormat } from './office-format';
import { toNumber } from './format';
import type { DocBlock, Row, SheetSpec } from './layout';
import { LiveCells } from './workbook-live';
import { Follow, type RowAt } from './workbook-follow';
import type { Align } from './model';

export type CellStyle = 'title' | 'h2' | 'body' | 'muted' | 'note' | 'head' | 'cell' | 'group' | 'subtotal' | 'total' | 'kpiLabel' | 'kpiValue' | 'label';

export interface WbCell {
  r: number;
  c: number;
  /** The raw value: a number, text, or a date. */
  v: number | string | Date | null;
  /** An Excel formula without "=", when Excel works the cell out itself. */
  f?: string;
  /** The value as the report prints it. */
  display: string;
  numFmt?: string;
  style: CellStyle;
  align?: Align;
  wrap?: boolean;
  bind?: string;
  origin?: string;
  block?: string;
  /** A row kept for records with more rows (followRecord): blank in this run, so the PDF leaves it out. */
  spare?: boolean;
}

/**
 * A chart on a sheet: a native Excel chart anchored over cells r1..r2, c1..c2 (inclusive),
 * with its caption in the cell above. The PDF draws the same chart in the same cells.
 */
export interface WbChart {
  chart: ChartBlock;
  block?: string;
  r1: number;
  r2: number;
  c1: number;
  c2: number;
  /** When the chart reads a table's rows: the cells of its categories and of each series, so it follows them. */
  categoryRef?: string;
  seriesRefs?: Array<string | null>;
}

/** Rows a chart under the block above takes, at Excel's default row height in points. */
export const CHART_ROW_PT = 15;
/** The fewest rows a chart beside a block takes, so a short block still gets a readable chart. */
const BESIDE_MIN_ROWS = 8;
/** Row height in Excel for the rows a chart beside a block covers. */
const BESIDE_ROW_PT = 21;

export interface WbSheet {
  at: string;
  name: string;
  /** Column widths in characters, column 1 first. */
  widths: number[];
  cells: WbCell[];
  /** Row heights in points for rows taller than one line. */
  heights: Record<number, number>;
  merges: Array<[number, number, number, number]>;
  /** The header row to keep in view, if any. */
  freezeRow?: number;
  autoFilter?: string;
  tabColor?: string;
  charts: WbChart[];
  rows: number;
  /** The live workbook's settings sheet (As Of): in the .xlsx only, not drawn in the PDF. */
  settings?: boolean;
}

export interface Workbook {
  code: string;
  sheets: WbSheet[];
  /** How many cells Excel works out itself, and how many read Tapestrai live. */
  formulas: number;
  tapped: number;
  /** Workbook names to define. None today: =TAP points straight at the As of cell, so a reader can follow it. */
  names: Array<{ name: string; ref: string }>;
}

/** The sheet a live workbook keeps its As Of date in, and the cell every =TAP reads it from. */
export const SETTINGS_SHEET = SETTINGS_SHEET_NAME;
export const AS_OF_REF = `'${SETTINGS_SHEET}'!$B$4`;
/** The record a workbook that follows its record reads (followRecord), and the template whose queries it reads. */
export const RECORD_REF = `'${SETTINGS_SHEET}'!$B$5`;
/** The Known date every =TAP and table function reads: blank is what Tapestrai knows now. */
export const KNOWN_REF = `'${SETTINGS_SHEET}'!$B$6`;
export const TEMPLATE_REF = `'${SETTINGS_SHEET}'!$B$12`;
/** Rows a followed table keeps when its query has no limit and the template sets no reserve. */
export const DEFAULT_RESERVE = 10;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const CHAR_PT = 5.5;
const clampWidth = (w: number) => Math.max(8, Math.min(60, Math.round(w)));

/** A legal, unique sheet name: Excel allows 31 characters and none of \ / ? * [ ] :. */
function sheetName(raw: string, taken: Set<string>): string {
  const base = (raw.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim() || 'Sheet').slice(0, 31);
  let name = base;
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base.slice(0, 31 - ` (${i})`.length)} (${i})`;
  taken.add(name.toLowerCase());
  return name;
}

export function buildWorkbook(
  def: ReportDefinition,
  sheets: SheetSpec[],
  bindings: Record<string, Binding>,
  dates: { asOfDate: string; knowledgeDate?: string | null },
  data?: { results: Record<string, Array<Record<string, any>>>; subject: { name: string } },
): Workbook {
  const taken = new Set<string>();
  let formulas = 0;
  let tapped = 0;
  const [ay, am, ad] = dates.asOfDate.split('-').map(Number);
  const known = knownDay(dates.knowledgeDate);
  // Every =TAP reads its date from one cell, so changing it rolls the whole workbook to another date.
  if (def.tap) taken.add(SETTINGS_SHEET.toLowerCase());
  // Following the record: every query figure reads the Record cell on Live settings.
  const follow = def.tap && def.followRecord && data ? new Follow(def, data.results, { record: RECORD_REF, asOf: AS_OF_REF, template: TEMPLATE_REF, known: KNOWN_REF }) : null;
  /** Each followed table's data rows, by sheet, so a chart over them covers the rows kept for more records. */
  const followedBlocks: Array<{ sheet: number; r1: number; r2: number; printed: [number, number] }> = [];

  /** A bound figure's cell content: its raw value in Excel's terms, its format, and =TAP when asked. */
  const valueOf = (bind: string | undefined, display: string, format: string | undefined, query?: string | false): Pick<WbCell, 'v' | 'f' | 'numFmt' | 'display'> => {
    const b = bind ? bindings[bind] : undefined;
    const raw = b?.value;
    let v: WbCell['v'] = display;
    if (excelKeepsValue(format) && raw !== undefined && raw !== null && raw !== '') {
      const m = typeof raw === 'string' ? ISO_DATE.exec(raw) : null;
      const n = toNumber(raw);
      v = m && /^(date|month)/.test(format ?? '') ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : n !== null && typeof raw !== 'boolean' ? n : typeof raw === 'string' ? raw : display;
    }
    if (raw === null || raw === undefined) v = display === 'n/a' ? null : display;
    const out: Pick<WbCell, 'v' | 'f' | 'numFmt' | 'display'> = { v, display, numFmt: typeof v === 'number' || v instanceof Date ? excelNumberFormat(format) : undefined };
    const at = follow && query !== false ? follow.locate(b, query || undefined) : null;
    if (follow && at) {
      out.f = follow.cell(at.query, at.field, at.n, format);
      tapped++;
      return out;
    }
    // A field printed as words or a quarter stays as printed: =TAP would bring back its raw code or date.
    if (def.tap && excelKeepsValue(format) && b?.kind === 'attr' && b.entityId && b.entityName && !b.attribute.startsWith('entity_')) {
      const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
      // By code when the query returned one: two records can share a name (a fund's booked and proposed positions), and =TAP refuses a name that matches both.
      out.f = `TAPESTRAI.TAP(${q(b.attribute)},${q(b.entityCode || b.entityName)},${AS_OF_REF},${KNOWN_REF})`;
      tapped++;
    }
    return out;
  };

  const built = sheets.map((sheet, sheetIndex): WbSheet => {
    const cells: WbCell[] = [];
    const merges: WbSheet['merges'] = [];
    const heights: Record<number, number> = {};
    const widths: number[] = [];
    let freezeRow: number | undefined;
    let autoFilter: string | undefined;
    const widen = (c: number, w: number) => (widths[c - 1] = Math.max(widths[c - 1] ?? 10, clampWidth(w)));
    let r = 1;
    const charts: WbChart[] = [];
    // The block placed last: its rows, the columns it used and its caption's merge, so a chart can sit beside it.
    let prev: { start: number; end: number; maxCol: number; captionMerge?: number } | null = null;
    const put = (cell: Omit<WbCell, 'r' | 'c'> & { r?: number; c: number }) => cells.push({ r: cell.r ?? r, ...cell } as WbCell);

    // Text blocks span the sheet's table width.
    const span = () => Math.max(4, widths.length);
    const textRow = (text: string, style: CellStyle, block: DocBlock, extra: Partial<WbCell> = {}) => {
      put({ c: 1, v: text, display: text, style, block: block.at, wrap: style === 'body' || style === 'muted' || style === 'note', ...extra });
      return r;
    };

    /** A heading or text with fields in it, written as an Excel text formula over the Record cell when following. */
    const liveText = (row: number, b: DocBlock) => {
      if (!follow || !b.at) return;
      const source = atPointer(def, b.at) as { text?: unknown } | undefined;
      const f = typeof source?.text === 'string' ? follow.text(source.text) : null;
      const cell = f ? cells.find((x) => x.r === row && x.c === 1) : undefined;
      if (cell && f) {
        cell.f = f;
        formulas++;
      }
    };

    // Lay every table's widths first, so text above a table spans it.
    for (const b of sheet.blocks) {
      if (b.kind === 'table' && b.columns.length) b.columns.forEach((col, j) => widen(j + 1, col.width ? col.width / CHAR_PT : j === 0 ? 44 : 18));
      if (b.kind === 'kpis') b.items.forEach((_, j) => widen(j + 1, 18));
    }

    for (const b of sheet.blocks) {
      const startRow = r;
      const cellsBefore = cells.length;
      const mergesBefore = merges.length;
      switch (b.kind) {
        case 'heading': {
          // A heading spans the sheet, as text does, rather than squeezing into column A.
          const row = textRow(b.text, b.level === 1 ? 'title' : 'h2', b, { bind: b.bind, origin: b.origin });
          liveText(row, b);
          merges.push([row, 1, row, span()]);
          if (b.level === 1) heights[row] = 26;
          r += b.level === 1 ? 2 : 1;
          break;
        }
        case 'paragraph': {
          const style: CellStyle = b.tone === 'muted' ? 'muted' : b.tone === 'note' ? 'note' : 'body';
          const row = textRow(b.text, style, b, { bind: b.bind, origin: b.origin });
          liveText(row, b);
          const w = span();
          merges.push([row, 1, row, w]);
          const chars = widths.slice(0, w).reduce((s, x) => s + x, 0) || 60;
          const lines = b.text.split('\n').reduce((s, l) => s + Math.max(1, Math.ceil((l.length * 1.1) / chars)), 0);
          if (lines > 1) heights[row] = lines * 15;
          r += 2;
          break;
        }
        case 'kpis': {
          b.items.forEach((item, i) => {
            const format = atPointer(def, `${b.at}/items/${i}/format`) as string | undefined;
            put({ c: i + 1, v: item.label, display: item.label, style: 'kpiLabel', block: b.at });
            put({ r: r + 1, c: i + 1, ...valueOf(item.bind, item.value, format), style: 'kpiValue', bind: item.bind, origin: item.origin, block: b.at });
            widen(i + 1, Math.max(item.label.length, item.value.length) + 4);
          });
          r += 3;
          break;
        }
        case 'table': {
          const t = atPointer(def, b.at ?? '') as (TableDef & { kind: 'table' }) | (Record<string, unknown> & { kind: 'lines' }) | undefined;
          if (b.caption) {
            const row = textRow(b.caption, 'h2', b);
            merges.push([row, 1, row, Math.max(span(), b.columns.length)]);
            r++;
          }
          if (!b.rows.length) {
            textRow(b.empty, 'muted', b);
            r += 2;
            break;
          }
          if (t?.kind === 'lines') {
            // A statement: labels in A, figures in B; subtotals and totals bold.
            const lines = (t as unknown as { lines: Array<{ format?: string }> }).lines;
            widen(1, 44);
            widen(2, 18);
            const header = b.columns[1]?.header;
            if (header) {
              put({ c: 1, v: '', display: '', style: 'head', block: b.at });
              put({ c: 2, v: header, display: header, style: 'head', align: 'right', block: b.at });
              r++;
            }
            b.rows.forEach((row, i) => {
              const style: CellStyle = row.kind === 'total' ? 'total' : row.kind === 'subtotal' ? 'subtotal' : 'cell';
              put({ c: 1, v: row.cells[0], display: row.cells[0], style: style === 'cell' ? 'label' : style, block: b.at });
              put({ c: 2, ...valueOf(row.bind?.[1], row.cells[1], lines[i]?.format), style, align: 'right', bind: row.bind?.[1], origin: row.origin?.[1], block: b.at });
              r++;
            });
            r++;
            break;
          }
          const defs: ColumnDef[] = (t as TableDef | undefined)?.columns ?? b.columns.map((c) => ({ header: c.header, width: c.width, value: '' }));
          const headerRow = r;
          b.columns.forEach((col, j) => put({ c: j + 1, v: col.header, display: col.header, style: 'head', align: col.align, block: b.at }));
          r++;
          if (sheet.freezeHeader && freezeRow === undefined) freezeRow = headerRow;
          const firstData = r;
          // Which column shows a field bare, so a formula naming that field can point at its cell.
          const columnOf = new Map<string, number>();
          defs.forEach((d, j) => {
            if (d.value && /^[A-Za-z_][\w.]*$/.test(d.value.trim())) columnOf.set(d.value.trim(), j + 1);
          });
          let groupStart = firstData;
          let hasSubtotals = false;
          // Following the record: the table reads its query's rows by number, and keeps room for more rows.
          const tdef = t?.kind === 'table' ? (t as TableDef) : undefined;
          const spec = tdef ? def.queries.find((x) => x.key === tdef.from && !x.per) : undefined;
          const plain = !b.rows.some((x) => x.kind === 'group' || x.kind === 'subtotal');
          let query: string | undefined = follow && spec ? spec.key : undefined;
          const ns = query
            ? b.rows.filter((x) => x.kind === 'data').map((row) => {
                for (const k of row.bind ?? []) {
                  const at = follow!.locate(k ? bindings[k] : undefined, query);
                  if (at && at.query === query) return at.n;
                }
                return 0;
              })
            : [];
          const printed = ns.length;
          const direct = printed > 0 && ns.every((n, i) => n === i + 1);
          const reversed = !direct && printed > 0 && ns.every((n, i) => n === printed - i);
          // Groups, subtotals, a filter or limit of the table's own, or another order than the query's cannot be read by
          // row number: such a table keeps the run's records.
          const stays = !!query && (!!tdef?.where || !!tdef?.limit || !(plain && (direct || reversed)));
          if (stays) query = undefined;
          const reserve = query ? Math.max(printed, tdef?.reserve ?? spec?.limit ?? DEFAULT_RESERVE) : printed;
          const live = (f: string | null) => (f && query ? `IFERROR(${f},"")` : f);
          /** A row past this record's last: each field read by number, worked-out columns over them, blank until a record has that many rows. */
          const padRow = (n: number) => {
            const rowNow = r;
            b.columns.forEach((col, j) => {
              const d = defs[j];
              const value = d?.value?.trim() ?? '';
              let f: string | null = null;
              if (/^[A-Za-z_][\w.]*$/.test(value) && columnOf.get(value) === j + 1) f = follow!.cell(query!, value, n, d.format);
              else if (value) f = live(toExcelFormula(value, { ref: (name) => (columnOf.has(name) && columnOf.get(name) !== j + 1 ? cellRef(rowNow, columnOf.get(name)!) : null) }));
              if (f) formulas++;
              const numFmt = d?.format && !/^(quarter|words|text)/.test(d.format) ? excelNumberFormat(d.format) : undefined;
              put({ c: j + 1, v: '', display: '', ...(f ? { f } : {}), ...(numFmt ? { numFmt } : {}), style: 'cell', align: col.align, block: b.at, spare: true });
            });
            r++;
          };
          const pad = reserve - printed;
          if (pad > 0 && reversed) for (let n = reserve; n > printed; n--) padRow(n);
          const padAfter = () => {
            if (pad > 0 && direct) for (let n = printed + 1; n <= reserve; n++) padRow(n);
          };
          let padded = false;
          const writeTotal = (row: Row, from: number, to: number) => {
            b.columns.forEach((col, j) => {
              const cellText = row.cells[j] ?? '';
              const style: CellStyle = row.kind === 'total' ? 'total' : 'subtotal';
              if (j === 0) return put({ c: 1, v: cellText, display: cellText, style, block: b.at });
              const total = defs[j]?.total;
              const content = valueOf(row.bind?.[j], cellText, defs[j]?.format);
              const f =
                total && to >= from
                  ? toExcelFormula(total, {
                      ref: () => null,
                      aggregate: (fn, args) => {
                        const name = typeof args[0]?.ref === 'string' ? (args[0].ref as string) : null;
                        const c = name ? columnOf.get(name) : undefined;
                        if (!c) return null;
                        const range = `${colLetter(c)}${from}:${colLetter(c)}${to}`;
                        if (fn !== 'WAVG') return columnAggregate(fn, range);
                        // A weighted average over a range with subtotals in it would count them: keep the value.
                        if (hasSubtotals && row.kind === 'total') return null;
                        const wName = typeof args[1]?.ref === 'string' ? (args[1].ref as string) : null;
                        const wc = wName ? columnOf.get(wName) : undefined;
                        return wc ? columnAggregate('WAVG', range, `${colLetter(wc)}${from}:${colLetter(wc)}${to}`) : null;
                      },
                    })
                  : null;
              if (f && !content.f) formulas++;
              put({ c: j + 1, ...content, ...(f && !content.f ? { f } : {}), style, align: col.align, bind: row.bind?.[j], origin: row.origin?.[j], block: b.at });
            });
          };
          for (const row of b.rows) {
            if (row.kind === 'group') {
              groupStart = r + 1;
              b.columns.forEach((_, j) => put({ c: j + 1, v: j === 0 ? row.cells[0] : '', display: j === 0 ? row.cells[0] : '', style: 'group', bind: j === 0 ? row.bind?.[0] : undefined, origin: j === 0 ? row.origin?.[0] : undefined, block: b.at }));
            } else if (row.kind === 'subtotal') {
              writeTotal(row, groupStart, r - 1);
              hasSubtotals = true;
            } else if (row.kind === 'total') {
              if (!padded) padAfter();
              padded = true;
              writeTotal(row, firstData, r - 1);
            } else
              b.columns.forEach((col, j) => {
                const content = valueOf(row.bind?.[j], row.cells[j] ?? '', defs[j]?.format, stays ? false : query);
                const rowNow = r;
                const f = live(defs[j]?.value ? toExcelFormula(defs[j].value, { ref: (name) => (columnOf.has(name) && columnOf.get(name) !== j + 1 ? cellRef(rowNow, columnOf.get(name)!) : null) }) : null);
                if (f && !content.f) formulas++;
                put({ c: j + 1, ...content, ...(f && !content.f ? { f } : {}), style: 'cell', align: col.align, bind: row.bind?.[j], origin: row.origin?.[j], block: b.at });
              });
            r++;
          }
          if (!padded) padAfter();
          if (stays) {
            const text = `This table shows ${data?.subject.name ?? 'the record'} as the report ran and does not follow the Record cell. Run the report again for another record.`;
            put({ c: 1, v: text, display: text, style: 'note', block: b.at });
            r++;
          }
          if (query && pad > 0) {
            const first = reversed ? firstData + pad : firstData;
            followedBlocks.push({ sheet: sheetIndex, r1: firstData, r2: firstData + reserve - 1, printed: [first, first + printed - 1] });
            // Past the rows kept: say so, rather than leave rows out without a word.
            if (!spec?.limit) {
              const count = follow!.count(query);
              const f = `IF(IFERROR(${count},0)>${reserve},"Showing ${reserve} of "&${count}&" rows. Raise the table's reserve in the template to show more.","")`;
              put({ c: 1, v: '', display: '', f, style: 'note', block: b.at, spare: true });
              formulas++;
              r++;
            }
          }
          if (!autoFilter && !hasSubtotals && !b.rows.some((x) => x.kind === 'group')) autoFilter = `A${headerRow}:${colLetter(b.columns.length)}${r - 1 - (b.rows[b.rows.length - 1]?.kind === 'total' ? 1 : 0)}`;
          r++;
          break;
        }
        case 'chart': {
          const d = atPointer(def, b.at ?? '') as ChartDef | undefined;
          const width = span();
          if (d?.beside && prev && width - prev.maxCol >= 2) {
            // Over the block above's rows, in the columns to its right; that block's caption keeps to its own columns.
            const c1 = prev.maxCol + 1;
            if (prev.captionMerge !== undefined) {
              const m = merges[prev.captionMerge];
              if (prev.maxCol > m[1]) m[3] = prev.maxCol;
              else merges.splice(prev.captionMerge, 1);
            }
            put({ r: prev.start, c: c1, v: b.caption, display: b.caption, style: 'h2', block: b.at });
            merges.push([prev.start, c1, prev.start, width]);
            const r2 = Math.max(prev.end, prev.start + BESIDE_MIN_ROWS);
            // Excel's default rows are shorter than the PDF's; give the chart's rows room so it is not squat.
            for (let i = prev.start + 1; i <= r2; i++) heights[i] = Math.max(heights[i] ?? 0, BESIDE_ROW_PT);
            charts.push({ chart: b, block: b.at, r1: prev.start + 1, r2, c1, c2: width });
            if (r2 >= r) r = r2 + 2;
            prev = null;
            continue;
          }
          const row = textRow(b.caption, 'h2', b);
          merges.push([row, 1, row, width]);
          r++;
          const widthPt = widths.slice(0, width).reduce((t, w) => t + (w ?? 10), 0) * CHAR_PT;
          const heightPt = b.type === 'bar' ? b.categories.length * 16 * Math.max(1, b.series.length * 0.6) + 34 : b.height ?? Math.min(260, Math.max(160, Math.round(widthPt * 0.3)));
          const rows = Math.ceil(heightPt / CHART_ROW_PT);
          for (let i = 0; i < rows; i++) heights[r + i] = CHART_ROW_PT;
          charts.push({ chart: b, block: b.at, r1: r, r2: r + rows - 1, c1: 1, c2: width });
          r += rows + 1;
          break;
        }
        case 'pagebreak':
        case 'bars':
          break;
      }
      const added = cells.slice(cellsBefore);
      if (added.length && b.kind !== 'chart') {
        const caption = merges.slice(mergesBefore).findIndex((m) => m[0] === startRow);
        prev = {
          start: startRow,
          end: Math.max(...added.map((x) => x.r)),
          maxCol: Math.max(...added.map((x) => x.c)),
          captionMerge: caption >= 0 ? mergesBefore + caption : undefined,
        };
      }
    }
    // Long text in a cell wraps: widen to a point, then let the row grow.
    for (const cell of cells) if (cell.style === 'cell' && typeof cell.v === 'string' && cell.v.length > (widths[cell.c - 1] ?? 10) * 1.2) cell.wrap = true;
    return { at: sheet.at, name: sheetName(sheet.name, taken), widths: widths.map((w) => w ?? 10), cells, heights, merges, freezeRow, autoFilter, tabColor: sheet.tabColor, charts, rows: r - 1 };
  });
  const names: Workbook['names'] = [];
  if (def.tap) {
    const note = (r: number, text: string): WbCell => ({ r, c: 1, v: text, display: text, style: 'note', wrap: true });
    const asOf = new Date(Date.UTC(ay, am - 1, ad));
    const knownCell: WbCell = known
      ? { r: 6, c: 2, v: new Date(Date.UTC(Number(known.slice(0, 4)), Number(known.slice(5, 7)) - 1, Number(known.slice(8, 10)))), display: known, numFmt: 'd mmm yyyy', style: 'cell' }
      : { r: 6, c: 2, v: null, display: '', style: 'cell' };
    built.push({
      at: '/tap',
      name: SETTINGS_SHEET,
      widths: [22, 16, 70],
      cells: [
        { r: 1, c: 1, v: SETTINGS_SHEET, display: SETTINGS_SHEET, style: 'title' },
        { r: 3, c: 1, v: 'Report', display: 'Report', style: 'label' },
        { r: 3, c: 2, v: def.name, display: def.name, style: 'cell' },
        { r: 4, c: 1, v: 'As of', display: 'As of', style: 'label' },
        { r: 4, c: 2, v: asOf, display: dates.asOfDate, numFmt: 'd mmm yyyy', style: 'cell' },
        ...(follow && data
          ? [
              { r: 5, c: 1, v: STAMP_LABELS.record, display: STAMP_LABELS.record, style: 'label' as CellStyle },
              { r: 5, c: 2, v: data.subject.name, display: data.subject.name, style: 'cell' as CellStyle },
              note(9, "This workbook follows its Record: type another record's name or code in Record (B5), and every figure, table and chart reads that record. Tables keep room for more rows than this record has; rows past its last stay blank."),
            ]
          : []),
        { r: 6, c: 1, v: STAMP_LABELS.known, display: STAMP_LABELS.known, style: 'label' },
        knownCell,
        note(7, 'Figures read from Tapestrai are =TAP formulas (=TAPROW, =TAPROWS and =TAPCOUNT in tables) that read this As of cell (\'Live settings\'!$B$4) and this Known cell ($B$6). Known is the date Tapestrai\'s knowledge is read as at: blank reads what Tapestrai knows when you refresh. Change either and click Refresh TAP formulas in the Tapestrai add-in to read every figure again; the figures worked out from them follow. The rows, headings and text are as the report ran: a new quarter or position needs a new run, or Run in the add-in\'s Report.'),
        note(8, 'Open the Tapestrai add-in once after opening this file: it writes each figure as =TAP (or =TAPROW, =TAPROWS, =TAPCOUNT) and reads it.'),
      ],
      heights: follow ? { 7: 64, 8: 32, 9: 32 } : { 7: 64, 8: 32 },
      merges: follow ? [[7, 1, 7, 3], [8, 1, 8, 3], [9, 1, 9, 3]] : [[7, 1, 7, 3], [8, 1, 8, 3]],
      charts: [],
      rows: follow ? 9 : 8,
      settings: true,
    });
  }

  // Worked-out figures become formulas over the cells they came from, wherever in the workbook those are.
  const live = new LiveCells(def, built, bindings);
  // Following: a card or figure worked out from query rows reads them for the Record cell directly.
  if (follow) {
    for (const sheet of built) {
      for (const cell of sheet.cells) {
        const b = cell.bind ? bindings[cell.bind] : undefined;
        if (cell.f || b?.kind !== 'derived' || typeof cell.v !== 'number') continue;
        const f = follow.formula(b.formula);
        if (f) {
          cell.f = f;
          formulas++;
        }
      }
    }
  }
  formulas += live.liven();
  for (const sheet of built) for (const chart of sheet.charts) live.linkChart(chart);
  // A chart over a followed table covers the rows kept for more records, so it grows with the record.
  for (const block of followedBlocks) {
    const name = `'${built[block.sheet].name.replace(/'/g, "''")}'!`;
    const widen = (ref: string | undefined) => {
      const m = ref ? /^(.*!)?\$([A-Z]+)\$(\d+):\$([A-Z]+)\$(\d+)$/.exec(ref) : null;
      if (!m || m[1] !== name || Number(m[3]) !== block.printed[0] || Number(m[5]) !== block.printed[1]) return ref;
      return `${name}$${m[2]}$${block.r1}:$${m[4]}$${block.r2}`;
    };
    for (const other of built) {
      for (const chart of other.charts) {
        chart.categoryRef = widen(chart.categoryRef);
        if (chart.seriesRefs) chart.seriesRefs = chart.seriesRefs.map((x) => (x ? widen(x) ?? x : x));
      }
    }
  }
  return { code: def.code, sheets: built, formulas, tapped, names };
}

const STAMP_NOTE = 'The Tapestrai add-in reads these rows to build this report again for another record. Leave them as they are.';

/**
 * Record on the Live settings sheet which template and record the workbook was built
 * from, so the Tapestrai add-in can build it again for another record
 * (lib/report-workbook-stamp.ts). A workbook without a settings sheet is left as it is.
 */
export function stampWorkbook(book: Workbook, run: { templateId: string; subject: { id: string; name: string; domain: string } }): void {
  const settings = book.sheets.find((s) => s.settings);
  if (!settings) return;
  const label = (r: number, text: string): WbCell => ({ r, c: 1, v: text, display: text, style: 'label' });
  const value = (r: number, text: string, style: CellStyle = 'cell'): WbCell => ({ r, c: 2, v: text, display: text, style });
  const sheets = [...book.sheets.filter((s) => !s.settings).map((s) => s.name), settings.name].join(SHEET_SEPARATOR);
  // A workbook that follows its record already has Record, as the cell every figure reads.
  if (!settings.cells.some((x) => x.r === 5)) settings.cells.push(label(5, STAMP_LABELS.record), value(5, run.subject.name));
  settings.cells.push(
    { r: 10, c: 1, v: 'Run for another record', display: 'Run for another record', style: 'label' },
    { r: 11, c: 1, v: STAMP_NOTE, display: STAMP_NOTE, style: 'note', wrap: true },
    label(12, STAMP_LABELS.templateId),
    value(12, run.templateId, 'note'),
    label(13, STAMP_LABELS.recordId),
    value(13, run.subject.id, 'note'),
    label(14, STAMP_LABELS.recordType),
    value(14, run.subject.domain, 'note'),
    label(15, STAMP_LABELS.sheets),
    value(15, sheets, 'note'),
  );
  settings.heights[11] = 32;
  settings.merges.push([11, 1, 11, 3]);
  settings.rows = 15;
}

/** The Known day a run read at, YYYY-MM-DD, or null when it read what Tapestrai knows now. */
export function knownDay(knowledgeDate: string | null | undefined): string | null {
  const day = String(knowledgeDate ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('9999')) return null;
  return day;
}

