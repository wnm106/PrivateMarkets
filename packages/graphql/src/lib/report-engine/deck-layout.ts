/**
 * Deck layout: each slide is a master (its chrome: title, rules, footer, number) and
 * frames at exact positions, in points from the top left. A frame holds one block,
 * built by the same interpreter as a document's, so it binds the same way.
 *
 * Rules (docs/REPORT_BUILDER.md, "Repeats and pagination"):
 *  - text that does not fit its frame shrinks half a point at a time, never below 9pt;
 *    what still does not fit is counted as an overflow, never clipped silently;
 *  - the slide's first table that may continue does: the slide is repeated with the next
 *    rows and "(continued)" in its title, and the other frames are shown on the first only;
 *  - a group's header row stays with its first row across a break;
 *  - an empty table is one quiet line under its caption, not a header over nothing.
 * Charts are drawn in points at their frame's size and also listed on the page, so the
 * PowerPoint writer can make them native, editable charts instead.
 */
import { chartHeight, drawChart, type ChartBlock } from './chart-layout';
import { noEvents, type Box, type LaidReport, type LayoutEvents, type Page, type TextBox, type TextStyle } from './model';
import { Tables, withoutEmptyColumns, type DocBlock, type DocSpec, type Row, type SlideSpec } from './layout';
import { makeTheme, MIN_TEXT_PT, style, type Theme } from './theme';
import type { TypeSetter } from './typesetter';

/** The house theme in slide sizes: the same colours and roles, read from across a room. */
export function deckTheme(base: Theme): Theme {
  const t = makeTheme(base.code, base.colors, base.series);
  const c = base.colors;
  return {
    ...t,
    code: `${base.code}_DECK`,
    styles: {
      title: style('bold', 24, 28, c.accent),
      h2: style('bold', 15, 18, c.accent),
      body: style('regular', 14, 18, c.ink),
      muted: style('regular', 14, 18, c.muted),
      note: style('regular', 11, 14, c.muted),
      small: style('regular', 10, 12, c.muted),
      cell: style('regular', 11, 14, c.ink),
      cellBold: style('bold', 11, 14, c.ink),
      head: style('bold', 11, 14, c.onAccent),
      kpiLabel: style('regular', 11, 13, c.muted),
      kpiValue: style('bold', 22, 26, c.accent),
    },
  };
}

const rect = (x: number, y: number, w: number, h: number, fill: string): Box => ({ kind: 'rect', x, y, w, h, fill });
const smaller = (st: TextStyle): TextStyle => ({ ...st, size: st.size - 0.5, lineHeight: Math.max(st.size - 0.5, st.lineHeight - (st.lineHeight / st.size) * 0.5) });

export function layoutDeck(spec: DocSpec, ts: TypeSetter, theme: Theme, blank = (s: string | undefined) => !s || s === 'n/a'): { report: LaidReport; events: LayoutEvents } {
  const S = theme.styles;
  const c = theme.colors;
  const W = spec.width;
  const H = spec.height;
  const events = noEvents();
  const pages: Page[] = [];
  const tables = new Tables(ts, theme, { cell: S.cell, cellBold: S.cellBold, head: S.head, padY: 4 });
  let groups = 0;

  /** Text in a box: shrinks to fit the height, never below the minimum; what still does not fit is an overflow. */
  const fitText = (source: string, st: TextStyle, x: number, y: number, w: number, h: number, bind?: string, origin?: string): TextBox => {
    let s = st;
    let box = ts.text(source, s, x, y, w, bind);
    while (box.h > h + 0.5 && s.size - 0.5 >= MIN_TEXT_PT) {
      s = smaller(s);
      box = ts.text(source, s, x, y, w, bind);
      events.shrunk++;
    }
    if (box.h > h + 0.5) events.overflow++;
    if (origin) box.origin = origin;
    return box;
  };

  /** The slide's chrome, by master. */
  const chrome = (slide: SlideSpec, title: string): Page => {
    const p: Page = { width: W, height: H, boxes: [], slide: slide.at, frames: [], charts: [] };
    const push = (b: Box) => p.boxes.push({ ...b, block: slide.at });
    if (slide.master === 'title') {
      push(rect(0, 0, W, H * 0.58, c.accent));
      const st = { ...S.title, size: Math.max(S.title.size, 32), lineHeight: Math.max(S.title.lineHeight, 38), color: c.onAccent };
      push(fitText(title, st, 56, H * 0.58 - 150, W - 112, 110));
      if (slide.subtitle) push(fitText(slide.subtitle, { ...S.body, color: c.onAccent }, 56, H * 0.58 - 34, W - 112, 22));
    } else if (slide.master === 'section') {
      push(rect(0, 0, 12, H, c.accent));
      push(fitText(title, { ...S.title, size: Math.max(S.title.size, 28), lineHeight: Math.max(S.title.lineHeight, 34) }, 56, H / 2 - 44, W - 112, 70));
      if (slide.subtitle) push(fitText(slide.subtitle, S.muted, 56, H / 2 + 30, W - 112, 40));
    } else if (slide.master === 'content') {
      push(rect(0, 0, W, 6, c.accent));
      // One line of title: a long one shrinks rather than running into the frames below.
      push(fitText(title, S.title, 40, 26, W - 80, S.title.lineHeight));
      push(rect(40, 62, W - 80, 0.75, c.rule));
    }
    return p;
  };

  const placeFrame = (p: Page, f: SlideSpec['frames'][number], rows?: Row[]) => {
    const b = f.block;
    const out: Box[] = [];
    const caption = (text: string) => {
      if (!text) return 0;
      const box = ts.text(text, S.h2, f.x, f.y, f.w);
      out.push(box);
      return box.h + 4;
    };
    switch (b.kind) {
      case 'heading':
        out.push(fitText(b.text, b.level === 1 ? S.title : S.h2, f.x, f.y, f.w, f.h, b.bind, b.origin));
        break;
      case 'paragraph':
        out.push(fitText(b.text, b.tone === 'muted' ? S.muted : b.tone === 'note' ? S.note : S.body, f.x, f.y, f.w, f.h, b.bind, b.origin));
        break;
      case 'kpis': {
        const gap = 10;
        const n = Math.max(1, b.items.length);
        const cw = (f.w - gap * (n - 1)) / n;
        const ch = Math.min(f.h, 76);
        b.items.forEach((item, i) => {
          const x = f.x + i * (cw + gap);
          out.push(rect(x, f.y, cw, ch, c.band));
          out.push(fitText(item.label, S.kpiLabel, x + 12, f.y + 10, cw - 24, S.kpiLabel.lineHeight * 2));
          let st = S.kpiValue;
          while (ts.measure(item.value, st.font, st.size, st.family) > cw - 24 && st.size > MIN_TEXT_PT) {
            st = smaller(st);
            events.shrunk++;
          }
          const v = ts.text(item.value, st, x + 12, f.y + ch - st.lineHeight - 10, cw - 24, item.bind);
          if (item.origin) v.origin = item.origin;
          out.push(v);
        });
        break;
      }
      case 'table': {
        const capH = caption(b.caption);
        const own = rows ?? b.rows;
        if (!b.rows.length) {
          out.push(ts.text(b.empty, S.muted, f.x, f.y + capH, f.w));
          break;
        }
        const { columns, rows: shown } = b.hideEmpty ? withoutEmptyColumns(b.columns, own, blank) : { columns: b.columns, rows: own };
        // Columns are sized for the frame: widths keep their proportions across its width.
        const total = columns.reduce((s, col) => s + col.width, 0) || 1;
        const cols = columns.map((col) => ({ ...col, width: (col.width / total) * f.w }));
        let y = f.y + capH;
        // A list of labelled figures with no column headers has no header band.
        if (cols.some((col) => col.header)) {
          const head = tables.row(cols, null, f.x, y);
          out.push(...head.boxes);
          y += head.h;
        }
        for (const row of shown) {
          const laid = tables.row(cols, row, f.x, y);
          out.push(...laid.boxes);
          y += laid.h;
        }
        if (y - f.y > f.h + 0.5) events.overflow++;
        break;
      }
      case 'chart':
      case 'bars': {
        const chart: ChartBlock =
          b.kind === 'chart'
            ? b
            : { kind: 'chart', type: 'bar', caption: b.caption, categories: b.items.map((i) => i.label), series: [{ label: b.caption, points: b.items.map((i) => ({ value: i.value, display: i.display, bind: i.bind, origin: i.origin })) }], stack: 'grouped', labels: true };
        const capH = caption(chart.caption);
        const ph = f.h - capH;
        const drawn = drawChart(chart, ts, theme, f.x, f.y + capH, f.w, ph).map((x) => ({ ...x, group: f.at }));
        if (chart.type === 'bar' && chartHeight(chart, f.w, ts, theme) > ph + 0.5) events.overflow++;
        out.push(...drawn);
        p.charts!.push({ group: f.at, x: f.x, y: f.y + capH, w: f.w, h: ph, chart });
        break;
      }
      case 'pagebreak':
        break;
    }
    for (const box of out) p.boxes.push({ ...box, block: f.at });
    p.frames!.push({ at: f.at, x: f.x, y: f.y, w: f.w, h: f.h });
  };

  /** Split a table's rows into what each slide's frame holds, a group header never left at the foot. */
  const chunksOf = (f: SlideSpec['frames'][number]): Row[][] => {
    const b = f.block as Extract<DocBlock, { kind: 'table' }>;
    const capH = b.caption ? ts.text(b.caption, S.h2, 0, 0, f.w).h + 4 : 0;
    const total = b.columns.reduce((s, col) => s + col.width, 0) || 1;
    const cols = b.columns.map((col) => ({ ...col, width: (col.width / total) * f.w }));
    const room = f.h - capH - (cols.some((col) => col.header) ? tables.height(cols, null) : 0);
    const chunks: Row[][] = [];
    let chunk: Row[] = [];
    let used = 0;
    b.rows.forEach((row) => {
      const h = tables.height(cols, row);
      if (used + h > room && chunk.length) {
        const carry: Row[] = [];
        while (chunk.length > 1 && chunk[chunk.length - 1].kind === 'group') carry.unshift(chunk.pop()!);
        if (carry.length) groups++;
        chunks.push(chunk);
        chunk = carry;
        used = carry.reduce((s, r) => s + tables.height(cols, r), 0);
      }
      chunk.push(row);
      used += h;
    });
    chunks.push(chunk);
    return chunks;
  };

  for (const slide of spec.slides ?? []) {
    const continuing = slide.frames.find((f) => f.block.kind === 'table' && f.block.rows.length && (f.overflow ?? 'continue') === 'continue');
    const chunks = continuing ? chunksOf(continuing) : [null];
    events.tableContinued += chunks.length - 1;
    chunks.forEach((rows, ci) => {
      const p = chrome(slide, ci === 0 ? slide.title : `${slide.title} (continued)`);
      for (const f of slide.frames) {
        if (f === continuing) placeFrame(p, f, rows ?? undefined);
        else if (ci === 0) placeFrame(p, f);
      }
      pages.push(p);
    });
  }
  events.groupsMoved += groups;

  // Footer and slide number on every slide but a title slide, once every slide is placed.
  pages.forEach((p, i) => {
    const slide = (spec.slides ?? []).find((s) => s.at === p.slide);
    if (slide?.master === 'title' || slide?.master === 'blank') return;
    if (spec.footer.left) p.boxes.push({ ...ts.text(spec.footer.left, S.small, 40, H - 26, W - 160), block: '/footer' });
    p.boxes.push({
      ...ts.text(`${i + 1}`, { ...S.small, align: 'right' }, W - 80, H - 26, 40),
      block: '/footer',
      explain: { title: 'Slide number', text: `This slide's place in the deck: ${i + 1} of ${pages.length}, counting continued slides, numbered once every slide is laid out.` },
    });
  });

  return { report: { code: spec.code, canvas: 'deck', pages }, events };
}
