/**
 * Layout: a document flows over pages, a deck places frames on slides. Rules every
 * report gets (docs/REPORT_BUILDER_SPIKE.md, part 2):
 *  - a table repeats its header on each page with "(continued)" in the caption;
 *  - a group's header row stays with its first row, and a total never starts a page alone;
 *  - a paragraph keeps two lines on each side of a page break; a heading stays with what follows;
 *  - an empty table is one quiet line under its caption, not a header over nothing;
 *  - a table may leave out columns with no value in any row;
 *  - text that does not fit a fixed slide frame shrinks, never below 9pt, and an overflow is counted.
 */
import { chartHeight, drawChart, type ChartBlock } from './chart-layout';
import { noEvents, type Align, type Box, type LaidReport, type LayoutEvents, type Page, type TextBox, type TextStyle } from './model';
import { MIN_TEXT_PT, type Theme } from './theme';
import type { TypeSetter } from './typesetter';

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

export interface Column {
  header: string;
  width: number;
  align: Align;
}

export type RowKind = 'data' | 'group' | 'subtotal' | 'total';
export interface Row {
  cells: string[];
  kind: RowKind;
  bind?: Array<string | undefined>;
  /** Where each cell's formula is in the definition. */
  origin?: Array<string | undefined>;
}

export interface BarItem {
  label: string;
  value: number;
  display: string;
  bind?: string;
  origin?: string;
}

export type { ChartBlock, ChartPoint, ChartSeries } from './chart-layout';

/** Every block carries `at`: where its band is in the definition (/body/3), for the designer. */
export type DocBlock = (
  | { kind: 'heading'; text: string; level: 1 | 2; bind?: string; origin?: string }
  | { kind: 'paragraph'; text: string; tone: 'body' | 'muted' | 'note'; bind?: string; origin?: string; after?: number }
  | { kind: 'kpis'; items: Array<{ label: string; value: string; bind?: string; origin?: string }> }
  | { kind: 'table'; caption: string; columns: Column[]; rows: Row[]; empty: string; hideEmpty?: boolean }
  | { kind: 'bars'; caption: string; items: BarItem[]; labelWidth?: number }
  | ChartBlock
  | { kind: 'pagebreak' }
) & { at?: string };

/** One slide as the interpreter built it: its frames each hold a built block. */
export interface SlideSpec {
  /** Where the slide is in the definition (/body/2). */
  at: string;
  title: string;
  subtitle?: string;
  master: 'content' | 'title' | 'section' | 'blank';
  frames: Array<{ at: string; x: number; y: number; w: number; h: number; overflow?: 'shrink' | 'continue' | 'fail'; block: DocBlock }>;
}

/** One sheet of a workbook as the interpreter built it: its blocks in order down the sheet. */
export interface SheetSpec {
  at: string;
  name: string;
  blocks: DocBlock[];
  freezeHeader: boolean;
  tabColor?: string;
}

export interface DocSpec {
  code: string;
  width: number;
  height: number;
  margin: { top: number; right: number; bottom: number; left: number };
  header: { left: string; right: string };
  footer: { left: string };
  blocks: DocBlock[];
  /** A deck's slides; a document has none. */
  slides?: SlideSpec[];
  /** A workbook's sheets. */
  sheets?: SheetSpec[];
}

const PAD_X = 4;

export interface TableStyles {
  cell: TextStyle;
  cellBold: TextStyle;
  head: TextStyle;
  padY: number;
}

/** Table rows laid out in a theme's styles: the header band, rules, group bands and totals. */
export class Tables {
  constructor(private readonly ts: TypeSetter, private readonly theme: Theme, private readonly styles: TableStyles) {}

  row(columns: Column[], row: Row | null, x: number, y: number): { boxes: Box[]; h: number } {
    const c = this.theme.colors;
    const texts: TextBox[] = [];
    let cx = x;
    let maxH = 0;
    columns.forEach((col, i) => {
      const content = row ? row.cells[i] ?? '' : col.header;
      const base = !row ? this.styles.head : row.kind === 'data' ? this.styles.cell : this.styles.cellBold;
      const box = this.ts.text(content, { ...base, align: col.align }, cx + PAD_X, y + this.styles.padY, col.width - PAD_X * 2, row?.bind?.[i]);
      if (row?.origin?.[i]) box.origin = row.origin[i];
      texts.push(box);
      maxH = Math.max(maxH, box.h);
      cx += col.width;
    });
    const h = maxH + this.styles.padY * 2;
    const w = columns.reduce((s, col) => s + col.width, 0);
    const boxes: Box[] = [];
    if (!row) boxes.push(rect(x, y, w, h, c.accent));
    else if (row.kind === 'group') boxes.push(rect(x, y, w, h, c.band));
    else if (row.kind === 'subtotal' || row.kind === 'total') boxes.push(rect(x, y, w, 0.75, row.kind === 'total' ? c.ink : c.rule));
    if (row && row.kind === 'data') boxes.push(rect(x, y + h - 0.5, w, 0.5, c.rule));
    boxes.push(...texts);
    return { boxes, h };
  }

  height(columns: Column[], row: Row | null): number {
    return this.row(columns, row, 0, 0).h;
  }
}

const rect = (x: number, y: number, w: number, h: number, fill: string): Box => ({ kind: 'rect', x, y, w, h, fill });
const withOrigin = (box: TextBox, origin: string | undefined): TextBox => (origin ? { ...box, origin } : box);

/** Leave out columns with no value in any row; share their width among the rest. The first column always stays. */
export function withoutEmptyColumns(columns: Column[], rows: Row[], blank: (s: string | undefined) => boolean): { columns: Column[]; rows: Row[] } {
  const keep = columns.map((_, i) => i === 0 || rows.some((r) => r.kind !== 'group' && !blank(r.cells[i])));
  if (keep.every(Boolean)) return { columns, rows };
  const kept = columns.filter((_, i) => keep[i]);
  const spare = columns.reduce((s, c, i) => s + (keep[i] ? 0 : c.width), 0);
  const keptW = kept.reduce((s, c) => s + c.width, 0);
  return {
    columns: kept.map((c) => ({ ...c, width: c.width + (spare * c.width) / keptW })),
    rows: rows.map((r) => ({ ...r, cells: r.cells.filter((_, i) => keep[i]), bind: r.bind?.filter((_, i) => keep[i]), origin: r.origin?.filter((_, i) => keep[i]) })),
  };
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export function layoutDocument(spec: DocSpec, ts: TypeSetter, theme: Theme, blank = (s: string | undefined) => !s || s === 'n/a'): { report: LaidReport; events: LayoutEvents } {
  const S = theme.styles;
  const tables = new Tables(ts, theme, { cell: S.cell, cellBold: S.cellBold, head: S.head, padY: 3 });
  const events = noEvents();
  const pages: Page[] = [];
  const left = spec.margin.left;
  const contentW = spec.width - spec.margin.left - spec.margin.right;
  const top = spec.margin.top;
  const bottom = spec.height - spec.margin.bottom;
  let page!: Page;
  let y = 0;
  const newPage = () => {
    page = { width: spec.width, height: spec.height, boxes: [] };
    pages.push(page);
    y = top;
  };
  const space = () => bottom - y;
  const toneStyle = (tone: 'body' | 'muted' | 'note') => (tone === 'muted' ? S.muted : tone === 'note' ? S.note : S.body);
  newPage();

  const minStart = (block: DocBlock | undefined): number => {
    if (!block) return 0;
    if (block.kind === 'paragraph') return toneStyle(block.tone).lineHeight * 2;
    if (block.kind === 'kpis') return 46;
    if (block.kind === 'heading') return 20;
    if (block.kind === 'pagebreak') return 0;
    if (block.kind === 'bars') return 20 + Math.min(3, block.items.length) * 16;
    if (block.kind === 'chart') return 20 + chartHeight(block, contentW, ts, theme);
    const cap = ts.text(block.caption, S.h2, 0, 0, contentW).h + 4;
    if (!block.rows.length) return cap + S.body.lineHeight;
    return cap + tables.height(block.columns, null) + block.rows.slice(0, 2).reduce((s, r) => s + tables.height(block.columns, r), 0);
  };

  spec.blocks.forEach((block, index) => {
    const startPage = pages.length - 1;
    const startLen = page.boxes.length;
    placeBlock(block, index);
    // Tag what the block drew with where it is in the definition, so the designer can select it on the page.
    if (block.at)
      for (let p = startPage; p < pages.length; p++) for (const b of pages[p].boxes.slice(p === startPage ? startLen : 0)) b.block ??= block.at;
  });

  function placeBlock(block: DocBlock, index: number) {
    const next = spec.blocks[index + 1];
    if (block.kind === 'pagebreak') {
      if (y > top) newPage();
      return;
    }
    if (block.kind === 'heading') {
      const st = block.level === 1 ? S.title : S.h2;
      const h = ts.text(block.text, st, left, 0, contentW).h;
      if (h + 6 + minStart(next) > space() && y > top) {
        events.headingsMoved++;
        newPage();
      }
      page.boxes.push(withOrigin(ts.text(block.text, st, left, y, contentW, block.bind), block.origin));
      y += h + 6;
      return;
    }
    if (block.kind === 'paragraph') {
      const st = toneStyle(block.tone);
      let remaining = ts.breakLines(block.text, st, contentW);
      while (remaining.length) {
        let fit = Math.floor((space() + 0.01) / st.lineHeight);
        if (fit >= remaining.length) {
          page.boxes.push(withOrigin(ts.text(remaining.join('\n'), st, left, y, contentW, block.bind), block.origin));
          y += remaining.length * st.lineHeight;
          break;
        }
        if (remaining.length - fit < 2) {
          fit = remaining.length - 2;
          events.widowsAvoided++;
        }
        if (fit < 2) {
          newPage();
          continue;
        }
        page.boxes.push(withOrigin(ts.text(remaining.slice(0, fit).join('\n'), st, left, y, contentW, block.bind), block.origin));
        remaining = remaining.slice(fit);
        newPage();
      }
      y += block.after ?? 8;
      return;
    }
    if (block.kind === 'kpis') {
      const gap = 8;
      const n = Math.max(1, block.items.length);
      const w = (contentW - gap * (n - 1)) / n;
      if (46 > space()) newPage();
      block.items.forEach((item, i) => {
        const x = left + i * (w + gap);
        page.boxes.push(rect(x, y, w, 44, theme.colors.band));
        page.boxes.push(ts.text(item.label, S.kpiLabel, x + 8, y + 6, w - 16));
        // A figure too long for its card shrinks, never below the minimum.
        let st = S.kpiValue;
        while (ts.measure(item.value, st.font, st.size, st.family) > w - 16 && st.size > MIN_TEXT_PT) {
          st = { ...st, size: st.size - 0.5 };
          events.shrunk++;
        }
        page.boxes.push(withOrigin(ts.text(item.value, st, x + 8, y + 19, w - 16, item.bind), item.origin));
      });
      y += 44 + 12;
      return;
    }
    if (block.kind === 'bars') {
      const capH = ts.text(block.caption, S.h2, left, 0, contentW).h;
      const rowH = 16;
      if (capH + 4 + block.items.length * rowH > space()) newPage();
      page.boxes.push(ts.text(block.caption, S.h2, left, y, contentW));
      y += capH + 4;
      const labelW = block.labelWidth ?? 180;
      const valueW = 64;
      const max = Math.max(1e-9, ...block.items.map((i) => Math.abs(i.value)));
      for (const item of block.items) {
        page.boxes.push(ts.text(item.label, { ...S.cell, align: 'right' }, left, y + 2, labelW - 8));
        const bw = Math.max(0.5, ((contentW - labelW - valueW) * Math.abs(item.value)) / max);
        page.boxes.push(rect(left + labelW, y + 2, bw, rowH - 5, theme.colors.accent));
        page.boxes.push(withOrigin(ts.text(item.display, S.cellBold, left + labelW + bw + 4, y + 2, valueW - 4, item.bind), item.origin));
        y += rowH;
      }
      y += 12;
      return;
    }
    if (block.kind === 'chart') {
      const capH = ts.text(block.caption, S.h2, left, 0, contentW).h;
      const h = chartHeight(block, contentW, ts, theme);
      if (capH + 4 + h > space() && y > top) newPage();
      page.boxes.push(ts.text(block.caption, S.h2, left, y, contentW));
      y += capH + 4;
      page.boxes.push(...drawChart(block, ts, theme, left, y, contentW, h));
      y += h + 14;
      return;
    }

    // Tables.
    if (!block.rows.length) {
      const capH = ts.text(block.caption, S.h2, left, 0, contentW).h;
      const emptyH = ts.text(block.empty, S.muted, left, 0, contentW).h;
      if (capH + 4 + emptyH > space()) newPage();
      page.boxes.push(ts.text(block.caption, S.h2, left, y, contentW));
      y += capH + 4;
      page.boxes.push(ts.text(block.empty, S.muted, left, y, contentW));
      y += emptyH + 14;
      return;
    }
    const { columns, rows } = block.hideEmpty ? withoutEmptyColumns(block.columns, block.rows, blank) : block;
    const placeHead = (continued: boolean) => {
      const cap = ts.text(continued ? `${block.caption} (continued)` : block.caption, S.h2, left, y, contentW);
      page.boxes.push(cap);
      y += cap.h + 4;
      const head = tables.row(columns, null, left, y);
      page.boxes.push(...head.boxes);
      y += head.h;
    };
    if (minStart({ ...block, columns, rows }) > space()) newPage();
    placeHead(false);
    rows.forEach((row, i) => {
      let need = tables.height(columns, row);
      if (row.kind === 'group' && rows[i + 1]) need += tables.height(columns, rows[i + 1]);
      if (i === rows.length - 2 && rows[i + 1].kind === 'total') need += tables.height(columns, rows[i + 1]);
      if (need > space()) {
        if (row.kind === 'group') events.groupsMoved++;
        events.tableContinued++;
        newPage();
        placeHead(true);
      }
      const laid = tables.row(columns, row, left, y);
      page.boxes.push(...laid.boxes);
      y += laid.h;
    });
    y += 14;
  }

  // Page masters: header and footer, "Page x of y" once every page is placed.
  pages.forEach((p, i) => {
    const hy = spec.margin.top - 30;
    if (spec.header.left) p.boxes.push(ts.text(spec.header.left, { ...S.small, font: 'bold', color: theme.colors.accent }, left, hy, contentW / 2));
    if (spec.header.right) p.boxes.push(ts.text(spec.header.right, { ...S.small, align: 'right' }, left + contentW / 2, hy, contentW / 2));
    p.boxes.push(rect(left, hy + 13, contentW, 0.5, theme.colors.rule));
    const fy = spec.height - spec.margin.bottom + 16;
    if (spec.footer.left) p.boxes.push(ts.text(spec.footer.left, S.small, left, fy, contentW * 0.75));
    p.boxes.push(ts.text(`Page ${i + 1} of ${pages.length}`, { ...S.small, align: 'right' }, left + contentW * 0.75, fy, contentW * 0.25));
    for (const b of p.boxes) if (!b.block && b.kind !== 'path') b.block = b.y >= fy - 1 ? '/footer' : b.y < spec.margin.top ? '/header' : undefined;
  });

  return { report: { code: spec.code, canvas: 'document', pages }, events };
}
