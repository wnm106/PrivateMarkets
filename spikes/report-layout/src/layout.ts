/**
 * The layout step: a document flows over pages; a deck places frames on slides
 * and continues a table that does not fit onto continuation slides.
 */
import type { Align, Box, LaidReport, Page, TextBox, TextStyle } from './model.ts';
import { placeText } from './text.ts';

// ---------------------------------------------------------------------------
// Styles shared by the sample reports
// ---------------------------------------------------------------------------

export const INK = '1B2430';
export const MUTED = '5B6573';
export const ACCENT = '1B3A4B';
export const RULE = 'C9D1DA';
export const BAND = 'EEF2F5';

export const style = (font: TextStyle['font'], size: number, lineHeight: number, color = INK, align: Align = 'left'): TextStyle => ({
  font,
  size,
  lineHeight,
  color,
  align,
});

export const S = {
  title: style('bold', 20, 24, ACCENT),
  h2: style('bold', 13, 16, ACCENT),
  body: style('regular', 10.5, 14),
  small: style('regular', 9, 11, MUTED),
  cell: style('regular', 9, 11.5),
  cellBold: style('bold', 9, 11.5),
  head: style('bold', 9, 11.5, 'FFFFFF'),
  kpiLabel: style('regular', 9, 11, MUTED),
  kpiValue: style('bold', 16, 19, ACCENT),
};

export function text(source: string, st: TextStyle, x: number, y: number, w: number, bind?: string): TextBox {
  const { lines, height } = placeText(source, st, x, y, w);
  return { kind: 'text', x, y, w, h: height, style: st, lines, source, bind };
}

const rect = (x: number, y: number, w: number, h: number, fill: string): Box => ({ kind: 'rect', x, y, w, h, fill });

// ---------------------------------------------------------------------------
// Tables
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
  bind?: string[];
}

const PAD_X = 4;
const PAD_Y = 3;

export interface TableStyles { cell: TextStyle; cellBold: TextStyle; head: TextStyle; pad?: number }
export const DOC_TABLE: TableStyles = { cell: S.cell, cellBold: S.cellBold, head: S.head };
export const SLIDE_TABLE: TableStyles = { cell: style('regular', 11, 14), cellBold: style('bold', 11, 14), head: style('bold', 11, 14, 'FFFFFF'), pad: 5 };

let TS: TableStyles = DOC_TABLE;
function cellStyle(kind: RowKind, align: Align): TextStyle {
  const base = kind === 'data' ? TS.cell : TS.cellBold;
  return { ...base, align };
}

/** Lay out one row at (x, y). Returns its boxes and height. */
function layRow(columns: Column[], row: Row | null, x: number, y: number): { boxes: Box[]; h: number } {
  const padY = TS.pad ?? PAD_Y;
  const boxes: Box[] = [];
  const texts: TextBox[] = [];
  let cx = x;
  let maxH = 0;
  columns.forEach((col, i) => {
    const content = row ? row.cells[i] ?? '' : col.header;
    const st = row ? cellStyle(row.kind, col.align) : { ...TS.head, align: col.align };
    const box = text(content, st, cx + PAD_X, y + padY, col.width - PAD_X * 2, row?.bind?.[i]);
    texts.push(box);
    maxH = Math.max(maxH, box.h);
    cx += col.width;
  });
  const h = maxH + padY * 2;
  const totalW = columns.reduce((s, c) => s + c.width, 0);
  if (!row) boxes.push(rect(x, y, totalW, h, ACCENT));
  else if (row.kind === 'group') boxes.push(rect(x, y, totalW, h, BAND));
  else if (row.kind === 'subtotal' || row.kind === 'total') boxes.push(rect(x, y, totalW, 0.75, row.kind === 'total' ? INK : RULE));
  if (row && row.kind === 'data') boxes.push(rect(x, y + h - 0.5, totalW, 0.5, RULE));
  boxes.push(...texts);
  return { boxes, h };
}

function rowHeight(columns: Column[], row: Row | null): number {
  return layRow(columns, row, 0, 0).h;
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export type DocBlock =
  | { kind: 'heading'; text: string; style?: TextStyle }
  | { kind: 'paragraph'; text: string; style?: TextStyle; after?: number; bind?: string }
  | { kind: 'kpis'; items: Array<{ label: string; value: string; bind: string }> }
  | { kind: 'table'; caption: string; columns: Column[]; rows: Row[]; empty?: string; hideEmpty?: boolean }
  | { kind: 'bars'; caption: string; items: BarItem[]; labelWidth?: number }
  | { kind: 'pagebreak' };

export interface BarItem { label: string; value: number; display: string; bind?: string }

export interface DocSpec {
  code: string;
  title: string;
  subject: string;
  footer: string;
  width: number;
  height: number;
  margin: { top: number; right: number; bottom: number; left: number };
  blocks: DocBlock[];
}

export interface LayoutEvents {
  tableContinued: number;
  groupsMoved: number;
  widowsAvoided: number;
  headingsMoved: number;
  shrunk: number;
}

export function layoutDocument(spec: DocSpec): { report: LaidReport; events: LayoutEvents } {
  TS = DOC_TABLE;
  const events: LayoutEvents = { tableContinued: 0, groupsMoved: 0, widowsAvoided: 0, headingsMoved: 0, shrunk: 0 };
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
  newPage();

  /** Height the next block needs at minimum on the page it starts on. */
  const minStart = (block: DocBlock | undefined): number => {
    if (!block) return 0;
    if (block.kind === 'paragraph') return (block.style ?? S.body).lineHeight * 2;
    if (block.kind === 'kpis') return 46;
    if (block.kind === 'heading') return 20;
    if (block.kind === 'pagebreak') return 0;
    if (block.kind === 'bars') return 20 + Math.min(3, block.items.length) * 16;
    const cap = text(block.caption, S.h2, 0, 0, contentW).h + 4;
    const first = block.rows.slice(0, 2).reduce((s, r) => s + rowHeight(block.columns, r), 0);
    return cap + rowHeight(block.columns, null) + first;
  };

  spec.blocks.forEach((block, index) => {
    const next = spec.blocks[index + 1];
    if (block.kind === 'heading') {
      const st = block.style ?? S.h2;
      const box = text(block.text, st, left, y, contentW);
      if (box.h + 6 + minStart(next) > space() && y > top) {
        events.headingsMoved++;
        newPage();
      }
      page.boxes.push(text(block.text, st, left, y, contentW));
      y += box.h + 6;
      return;
    }

    if (block.kind === 'paragraph') {
      const st = block.style ?? S.body;
      const all = text(block.text, st, left, 0, contentW).lines.map((l) => l.text);
      let remaining = all;
      while (remaining.length) {
        let fit = Math.floor((space() + 0.01) / st.lineHeight);
        if (fit >= remaining.length) {
          page.boxes.push(linesBox(remaining, st, left, y, contentW, block.bind));
          y += remaining.length * st.lineHeight;
          remaining = [];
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
        page.boxes.push(linesBox(remaining.slice(0, fit), st, left, y, contentW, block.bind));
        remaining = remaining.slice(fit);
        newPage();
      }
      y += block.after ?? 8;
      return;
    }

    if (block.kind === 'kpis') {
      const gap = 8;
      const w = (contentW - gap * (block.items.length - 1)) / block.items.length;
      if (46 > space()) newPage();
      block.items.forEach((item, i) => {
        const x = left + i * (w + gap);
        page.boxes.push(rect(x, y, w, 44, BAND));
        page.boxes.push(text(item.label, S.kpiLabel, x + 8, y + 6, w - 16));
        page.boxes.push(text(item.value, S.kpiValue, x + 8, y + 19, w - 16, item.bind));
      });
      y += 44 + 12;
      return;
    }

    if (block.kind === 'pagebreak') {
      if (y > top) newPage();
      return;
    }

    if (block.kind === 'bars') {
      const cap = text(block.caption, S.h2, left, 0, contentW);
      const rowH = 16;
      if (cap.h + 4 + block.items.length * rowH > space()) newPage();
      page.boxes.push(text(block.caption, S.h2, left, y, contentW));
      y += cap.h + 4;
      const labelW = block.labelWidth ?? 180;
      const valueW = 64;
      const max = Math.max(1e-9, ...block.items.map((i) => Math.abs(i.value)));
      for (const item of block.items) {
        page.boxes.push(text(item.label, { ...S.cell, align: 'right' }, left, y + 2, labelW - 8));
        const bw = Math.max(0.5, ((contentW - labelW - valueW) * Math.abs(item.value)) / max);
        page.boxes.push(rect(left + labelW, y + 2, bw, rowH - 5, ACCENT));
        page.boxes.push(text(item.display, S.cellBold, left + labelW + bw + 4, y + 2, valueW - 4, item.bind));
        y += rowH;
      }
      y += 12;
      return;
    }

    // An empty table is one quiet line under its caption, not a header over nothing.
    if (!block.rows.length) {
      const cap = text(block.caption, S.h2, left, 0, contentW);
      const empty = text(block.empty ?? 'Nothing to show.', { ...S.body, color: MUTED }, left, 0, contentW);
      if (cap.h + 4 + empty.h > space()) newPage();
      page.boxes.push(text(block.caption, S.h2, left, y, contentW));
      y += cap.h + 4;
      page.boxes.push(text(block.empty ?? 'Nothing to show.', { ...S.body, color: MUTED }, left, y, contentW));
      y += empty.h + 14;
      return;
    }
    // A column with no value in any row is left out, and its width shared among the rest.
    if (block.hideEmpty) {
      const blank = (c: string | undefined) => c === undefined || c === '' || c === 'n/a';
      const keep = block.columns.map((_, i) => i === 0 || block.rows.some((r) => (r.kind === 'data' || r.kind === 'subtotal' || r.kind === 'total') && !blank(r.cells[i])));
      if (keep.some((k) => !k)) {
        const kept = block.columns.filter((_, i) => keep[i]);
        const spare = block.columns.reduce((s, c, i) => s + (keep[i] ? 0 : c.width), 0);
        const keptW = kept.reduce((s, c) => s + c.width, 0);
        block = {
          ...block,
          columns: kept.map((c) => ({ ...c, width: c.width + (spare * c.width) / keptW })),
          rows: block.rows.map((r) => ({ ...r, cells: r.cells.filter((_, i) => keep[i]), bind: r.bind?.filter((_, i) => keep[i]) })),
        };
      }
    }
    const tb = block;
    // Table: header repeated on every page, "(continued)" in the caption, groups kept with their first row.
    const placeHead = (continued: boolean) => {
      const cap = text(continued ? `${tb.caption} (continued)` : tb.caption, S.h2, left, y, contentW);
      page.boxes.push(cap);
      y += cap.h + 4;
      const head = layRow(tb.columns, null, left, y);
      page.boxes.push(...head.boxes);
      y += head.h;
    };
    if (minStart(tb) > space()) newPage();
    placeHead(false);
    tb.rows.forEach((row, i) => {
      let need = rowHeight(tb.columns, row);
      if (row.kind === 'group' && tb.rows[i + 1]) need += rowHeight(tb.columns, tb.rows[i + 1]);
      // A total never stands alone at the head of a page: the last row before it goes with it.
      if (i === tb.rows.length - 2 && tb.rows[i + 1].kind === 'total') need += rowHeight(tb.columns, tb.rows[i + 1]);
      if (need > space()) {
        if (row.kind === 'group') events.groupsMoved++;
        events.tableContinued++;
        newPage();
        placeHead(true);
      }
      const laid = layRow(tb.columns, row, left, y);
      page.boxes.push(...laid.boxes);
      y += laid.h;
    });
    y += 14;
  });

  // Page masters: header and footer, with page x of y filled once every page is placed.
  pages.forEach((p, i) => {
    const hy = spec.margin.top - 30;
    p.boxes.push(text(spec.title, { ...S.small, font: 'bold', color: ACCENT }, left, hy, contentW / 2));
    p.boxes.push(text(spec.subject, { ...S.small, align: 'right' }, left + contentW / 2, hy, contentW / 2));
    p.boxes.push(rect(left, hy + 13, contentW, 0.5, RULE));
    const fy = spec.height - spec.margin.bottom + 16;
    p.boxes.push(text(spec.footer, S.small, left, fy, contentW * 0.7));
    p.boxes.push(text(`Page ${i + 1} of ${pages.length}`, { ...S.small, align: 'right' }, left + contentW * 0.7, fy, contentW * 0.3));
  });

  return { report: { code: spec.code, canvas: 'document', pages }, events };
}

/** A box of lines already broken (part of a paragraph split over pages). */
function linesBox(lines: string[], st: TextStyle, x: number, y: number, w: number, bind?: string): TextBox {
  const joined = lines.join('\n');
  return text(joined, st, x, y, w, bind);
}

// ---------------------------------------------------------------------------
// Decks
// ---------------------------------------------------------------------------

export const SLIDE_W = 960;
export const SLIDE_H = 540;

export type Frame =
  | { kind: 'text'; x: number; y: number; w: number; h: number; text: string; style: TextStyle; bind?: string }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill: string }
  | { kind: 'table'; x: number; y: number; w: number; h: number; columns: Column[]; rows: Row[]; continues?: boolean; empty?: string }
  | { kind: 'bars'; x: number; y: number; w: number; h: number; items: BarItem[]; labelWidth?: number };

export interface SlideSpec {
  title: string;
  frames: Frame[];
  /** One line at the foot of the slide (confidentiality, dates, source). */
  footer?: string;
}

/**
 * Text that does not fit its frame shrinks a half point at a time, no smaller
 * than 9pt here (12px). A table that does not fit continues on a copy of the slide.
 */
export function layoutDeck(code: string, slides: SlideSpec[]): { report: LaidReport; events: LayoutEvents & { overflow: number } } {
  const events = { tableContinued: 0, groupsMoved: 0, widowsAvoided: 0, headingsMoved: 0, shrunk: 0, overflow: 0 };
  const pages: Page[] = [];
  TS = SLIDE_TABLE;

  const chrome = (title: string, footer?: string): Page => {
    const p: Page = { width: SLIDE_W, height: SLIDE_H, boxes: [] };
    p.boxes.push(rect(0, 0, SLIDE_W, 6, ACCENT));
    p.boxes.push(text(title, style('bold', 24, 28, ACCENT), 40, 26, SLIDE_W - 80));
    p.boxes.push(rect(40, 62, SLIDE_W - 80, 0.75, RULE));
    if (footer) p.boxes.push(text(footer, S.small, 40, SLIDE_H - 24, SLIDE_W - 160));
    return p;
  };

  for (const slide of slides) {
    const tables = slide.frames.filter((f) => f.kind === 'table' && f.continues !== false) as Array<Extract<Frame, { kind: 'table' }>>;
    // Split the first table that may continue into the rows each slide can hold.
    const table = tables[0];
    const chunks: Row[][] = [];
    if (table) {
      const headH = rowHeight(table.columns, null);
      let chunk: Row[] = [];
      let used = headH;
      table.rows.forEach((row) => {
        const h = rowHeight(table.columns, row);
        if (used + h > table.h && chunk.length) {
          chunks.push(chunk);
          chunk = [];
          used = headH;
        }
        chunk.push(row);
        used += h;
      });
      chunks.push(chunk);
      events.tableContinued += chunks.length - 1;
    } else chunks.push([]);

    chunks.forEach((rows, ci) => {
      const p = chrome(ci === 0 ? slide.title : `${slide.title} (continued)`, slide.footer);
      for (const f of slide.frames) {
        if (f.kind === 'rect') p.boxes.push(rect(f.x, f.y, f.w, f.h, f.fill));
        else if (f.kind === 'text') {
          let st = f.style;
          let box = text(f.text, st, f.x, f.y, f.w, f.bind);
          while (box.h > f.h && st.size > 9) {
            st = { ...st, size: st.size - 0.5, lineHeight: st.lineHeight - 0.6 };
            box = text(f.text, st, f.x, f.y, f.w, f.bind);
            events.shrunk++;
          }
          p.boxes.push(box);
        } else if (f.kind === 'table') {
          if (f !== table && ci > 0) continue; // a fixed table is shown once, on the first slide
          const own = f === table ? rows : f.rows;
          if (!own.length) {
            // An empty table is one quiet line, not a header over nothing.
            p.boxes.push(text(f.empty ?? 'Nothing recorded.', { ...TS.cell, color: MUTED }, f.x, f.y, f.w));
            continue;
          }
          let y = f.y;
          const head = layRow(f.columns, null, f.x, y);
          p.boxes.push(...head.boxes);
          y += head.h;
          for (const row of own) {
            const laid = layRow(f.columns, row, f.x, y);
            p.boxes.push(...laid.boxes);
            y += laid.h;
          }
          if (y - f.y > f.h + 0.5) events.overflow++;
        } else if (f.kind === 'bars') {
          if (ci > 0) continue;
          const max = Math.max(1e-9, ...f.items.map((i) => Math.abs(i.value)));
          const labelW = f.labelWidth ?? 110;
          const rowH = Math.min(26, f.h / f.items.length);
          f.items.forEach((item, i) => {
            const y = f.y + i * rowH;
            p.boxes.push(text(item.label, { ...TS.cell, align: 'right' }, f.x, y + 4, labelW - 8));
            const bw = Math.max(0.5, ((f.w - labelW - 60) * Math.abs(item.value)) / max);
            p.boxes.push(rect(f.x + labelW, y + 3, bw, rowH - 8, ACCENT));
            p.boxes.push(text(item.display, TS.cellBold, f.x + labelW + bw + 4, y + 4, 56, item.bind));
          });
        }
      }
      pages.push(p);
    });
  }
  pages.forEach((p, i) => p.boxes.push(text(`${i + 1}`, { ...S.small, align: 'right' }, SLIDE_W - 80, SLIDE_H - 24, 40)));
  TS = DOC_TABLE;
  return { report: { code, canvas: 'deck', pages }, events };
}

/** Height a table will take (header and rows) in the given styles, for templates that stack frames. */
export function tableHeight(columns: Column[], rows: Row[], styles: TableStyles = DOC_TABLE): number {
  const prev = TS;
  TS = styles;
  const h = rowHeight(columns, null) + (rows.length ? rows.reduce((s, r) => s + rowHeight(columns, r), 0) : styles.cell.lineHeight + 8);
  TS = prev;
  return h;
}
