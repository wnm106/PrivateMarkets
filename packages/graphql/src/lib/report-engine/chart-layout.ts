/**
 * Charts, drawn in points at the size they print (the rule in docs/CHARTS.md, in
 * points rather than pixels). Every bar, marker and value label carries the figure
 * it draws, so right-click opens it. Category labels thin out rather than collide,
 * and bars are capped in width so a wide page does not fatten them.
 */
import type { ChartType } from './definition';
import { formatValue } from './format';
import type { Box, TextBox } from './model';
import type { Theme } from './theme';
import type { TypeSetter } from './typesetter';

export interface ChartPoint {
  value: number | null;
  display: string;
  bind?: string;
  origin?: string;
}

export interface ChartSeries {
  label: string;
  /** Hex without #; the theme's series colour when not given. */
  color?: string;
  points: ChartPoint[];
}

export interface ChartBlock {
  kind: 'chart';
  type: ChartType;
  caption: string;
  categories: string[];
  categoryBinds?: Array<string | undefined>;
  series: ChartSeries[];
  stack: 'grouped' | 'stacked';
  /** Waterfall: what each step is. */
  stepKinds?: Array<'start' | 'change' | 'total'>;
  axisFormat?: string;
  height?: number;
  labels: boolean;
}

const CHART_MIN_H = 160;
const CHART_MAX_H = 260;
const LEGEND_H = 16;

const rect = (x: number, y: number, w: number, h: number, fill: string): Box => ({ kind: 'rect', x, y, w, h, fill });
const seriesColor = (block: ChartBlock, theme: Theme, i: number) => block.series[i]?.color ?? theme.series[i % theme.series.length];

function barLayout(block: ChartBlock, w: number, ts: TypeSetter, theme: Theme) {
  const S = theme.styles;
  const n = block.series.length;
  const grouped = n > 1 && block.stack === 'grouped';
  const barH = grouped ? 8 : 11;
  const minRow = grouped ? n * (barH + 1) + 5 : 16;
  const labelW = Math.min(180, w * 0.34);
  const rows = block.categories.map((c) => Math.max(minRow, ts.breakLines(c, S.cell, labelW - 8).length * S.cell.lineHeight + 4));
  return { barH, labelW, rows, grouped };
}

/** The height a chart takes on the page, below its caption. */
export function chartHeight(block: ChartBlock, width: number, ts: TypeSetter, theme: Theme): number {
  const legend = block.series.length > 1 ? LEGEND_H : 0;
  if (block.type === 'bar') return barLayout(block, width, ts, theme).rows.reduce((a, b) => a + b, 0) + 18 + legend;
  return block.height ?? Math.min(CHART_MAX_H, Math.max(CHART_MIN_H, Math.round(width * 0.3)));
}

/** Round ticks covering lo..hi, always including zero. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  lo = Math.min(0, lo);
  hi = Math.max(0, hi);
  if (hi === lo) hi = lo + 1;
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const ticks: number[] = [];
  const first = Math.floor(lo / step + 1e-9);
  const last = Math.ceil(hi / step - 1e-9);
  for (let i = first; i <= last; i++) ticks.push(i === 0 ? 0 : i * step);
  return ticks;
}

/** Tick labels in the axis format, with as few decimals as keep them distinct. */
export function tickLabels(ticks: number[], format: string | undefined): string[] {
  const base = (format ?? 'num').split(':')[0];
  if (['date', 'month', 'quarter', 'words', 'text', 'int'].includes(base)) return ticks.map((t) => formatValue(t, 'num:0'));
  // As few decimals as show every step exactly (steps of 2.5 need one), in the format's own unit.
  const unit = base === 'usd_m' || base === 'm' || base === 'spread' ? 1e6 : base === 'k' ? 1e3 : base === 'ratio_pct' ? 0.01 : 1;
  for (const d of [0, 1, 2]) {
    const exact = ticks.every((t) => Math.abs((t / unit) * 10 ** d - Math.round((t / unit) * 10 ** d)) < 1e-6);
    const out = ticks.map((t) => formatValue(t, `${base}:${d}`));
    if (exact && new Set(out).size === out.length) return out;
  }
  return ticks.map((t) => formatValue(t, base));
}

function legend(block: ChartBlock, ts: TypeSetter, theme: Theme, x: number, y: number, w: number): Box[] {
  if (block.series.length < 2) return [];
  const st = theme.styles.small;
  const out: Box[] = [];
  let cx = x;
  block.series.forEach((s, i) => {
    const lw = ts.measure(s.label, st.font, st.size, st.family);
    if (cx + 12 + lw > x + w && cx > x) return;
    out.push(rect(cx, y + 3, 8, 8, seriesColor(block, theme, i)));
    out.push(ts.text(s.label, st, cx + 12, y, lw + 1));
    cx += 12 + lw + 14;
  });
  return out;
}

const bound = (box: TextBox, p: ChartPoint): TextBox => {
  box.bind = p.bind;
  if (p.origin) box.origin = p.origin;
  return box;
};
const boundRect = (r: Box, p: ChartPoint): Box => (r.kind === 'rect' && p.bind ? { ...r, bind: p.bind } : r);

/** The extent of what the chart draws, stacked or running as the chart adds it up. */
function extent(block: ChartBlock): [number, number] {
  let lo = 0;
  let hi = 0;
  if (block.type === 'waterfall') {
    let run = 0;
    block.series[0].points.forEach((p, i) => {
      const kind = block.stepKinds?.[i] ?? 'change';
      run = kind === 'change' ? run + (p.value ?? 0) : p.value ?? run;
      lo = Math.min(lo, run);
      hi = Math.max(hi, run);
    });
    return [lo, hi];
  }
  block.categories.forEach((_, ci) => {
    if (block.stack === 'stacked' && block.type !== 'line') {
      let pos = 0;
      let neg = 0;
      for (const s of block.series) {
        const v = s.points[ci]?.value ?? 0;
        if (v >= 0) pos += v;
        else neg += v;
      }
      lo = Math.min(lo, neg);
      hi = Math.max(hi, pos);
    } else
      for (const s of block.series) {
        const v = s.points[ci]?.value;
        if (v === null || v === undefined) continue;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
  });
  return [lo, hi];
}

/** Draw a chart in the box (x, y, w, h), h from chartHeight. */
export function drawChart(block: ChartBlock, ts: TypeSetter, theme: Theme, x: number, y: number, w: number, h: number): Box[] {
  return block.type === 'bar' ? drawBars(block, ts, theme, x, y, w) : drawVertical(block, ts, theme, x, y, w, h);
}

function drawVertical(block: ChartBlock, ts: TypeSetter, theme: Theme, x: number, y: number, w: number, h: number): Box[] {
  const S = theme.styles;
  const c = theme.colors;
  const out: Box[] = [];
  const legendH = block.series.length > 1 ? LEGEND_H : 0;
  out.push(...legend(block, ts, theme, x, y, w));
  const [lo0, hi0] = extent(block);
  const ticks = niceTicks(lo0, hi0);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const labels = tickLabels(ticks, block.axisFormat);
  const tickSt = { ...S.small, align: 'right' as const };
  const axisW = Math.max(...labels.map((l) => ts.measure(l, tickSt.font, tickSt.size, tickSt.family))) + 6;
  const n = Math.max(1, block.categories.length);
  const x0 = x + axisW;
  const x1 = x + w;
  const band = (x1 - x0) / n;
  // Category labels: every k-th when they would collide, at most two lines each.
  const catSt = { ...S.small, align: 'center' as const };
  const widest = Math.max(0, ...block.categories.map((cat) => ts.measure(cat, catSt.font, catSt.size, catSt.family)));
  const stride = Math.max(1, Math.ceil(widest / (band * 2 - 4)));
  const catLines = Math.min(2, Math.max(1, ...block.categories.map((cat) => ts.breakLines(cat, catSt, band * stride - 4).length)));
  const catH = catLines * catSt.lineHeight + 4;
  const y0 = y + legendH + 10;
  const y1 = y + h - catH;
  const yOf = (v: number) => y1 - ((v - lo) / (hi - lo)) * (y1 - y0);
  ticks.forEach((t, i) => {
    const ty = yOf(t);
    out.push(rect(x0, ty - (t === 0 ? 0.4 : 0.25), x1 - x0, t === 0 ? 0.8 : 0.5, t === 0 ? c.muted : c.rule));
    out.push({ ...ts.text(labels[i], tickSt, x, ty - tickSt.lineHeight / 2, axisW - 6), axis: true });
  });
  block.categories.forEach((cat, ci) => {
    if (ci % stride) return;
    const lw = band * stride - 4;
    const box = ts.text(cat, catSt, x0 + band * ci + band / 2 - lw / 2, y1 + 4, lw, block.categoryBinds?.[ci]);
    box.lines = box.lines.slice(0, catLines);
    box.h = box.lines.length * catSt.lineHeight;
    out.push(box);
  });
  const valueSt = { ...S.small, color: c.ink, align: 'center' as const };
  const fits = (p: ChartPoint, room: number) => ts.measure(p.display, valueSt.font, valueSt.size, valueSt.family) <= room + 2;

  if (block.type === 'line') {
    block.series.forEach((s, si) => {
      const color = seriesColor(block, theme, si);
      let run: Array<[number, number]> = [];
      const flush = () => {
        if (run.length > 1) out.push({ kind: 'path', points: run, stroke: color, width: 1.75 });
        run = [];
      };
      s.points.forEach((p, ci) => {
        if (p.value === null) return flush();
        const px = x0 + band * ci + band / 2;
        const py = yOf(p.value);
        run.push([px, py]);
        out.push(boundRect(rect(px - 2, py - 2, 4, 4, color), p));
        if (block.labels && fits(p, band)) out.push(bound(ts.text(p.display, valueSt, px - band / 2, py - valueSt.lineHeight - 3, band), p));
      });
      flush();
      // Without labels, each series' last figure is printed at its end, so it is on the page.
      if (!block.labels) {
        const last = [...s.points.keys()].reverse().find((i) => s.points[i].value !== null);
        if (last === undefined) return;
        const p = s.points[last];
        const px = x0 + band * last + band / 2;
        const st = { ...valueSt, color, font: 'bold' as const, align: 'right' as const };
        out.push(bound(ts.text(p.display, st, px - band * 1.5, yOf(p.value!) - st.lineHeight - 4, band * 1.5 + 2), p));
      }
    });
    return out;
  }

  if (block.type === 'waterfall') {
    const pts = block.series[0].points;
    const barW = Math.min(band * 0.62, 44);
    let run = 0;
    let prevEnd: [number, number] | null = null;
    pts.forEach((p, ci) => {
      const kind = block.stepKinds?.[ci] ?? 'change';
      const v = p.value ?? 0;
      const from = kind === 'change' ? run : 0;
      const to = kind === 'change' ? run + v : p.value ?? run;
      run = to;
      const color = kind !== 'change' ? theme.series[0] : v >= 0 ? theme.series[4 % theme.series.length] : theme.series[5 % theme.series.length];
      const cx = x0 + band * ci + band / 2;
      const top = yOf(Math.max(from, to));
      const bottom = yOf(Math.min(from, to));
      // A connector runs level at the running total, from one bar's end to the next bar.
      if (prevEnd) out.push({ kind: 'path', points: [prevEnd, [cx - barW / 2, prevEnd[1]]], stroke: c.muted, width: 0.5, dash: 1.5 });
      out.push(boundRect(rect(cx - barW / 2, top, barW, Math.max(0.75, bottom - top), color), p));
      prevEnd = [cx + barW / 2, yOf(to)];
      if (block.labels && fits(p, band)) {
        const ly = to >= from ? top - valueSt.lineHeight - 1 : bottom + 1;
        out.push(bound(ts.text(p.display, valueSt, cx - band / 2, ly, band), p));
      }
    });
    return out;
  }

  // Columns.
  const ns = block.series.length;
  if (block.stack === 'stacked') {
    const barW = Math.min(band * 0.6, 44);
    const onBar = { ...valueSt, color: c.onAccent };
    block.categories.forEach((_, ci) => {
      const cx = x0 + band * ci + band / 2;
      let pos = 0;
      let neg = 0;
      block.series.forEach((s, si) => {
        const p = s.points[ci];
        if (!p || p.value === null) return;
        const from = p.value >= 0 ? pos : neg;
        const to = from + p.value;
        if (p.value >= 0) pos = to;
        else neg = to;
        const top = yOf(Math.max(from, to));
        const segH = Math.max(0.5, yOf(Math.min(from, to)) - top);
        out.push(boundRect(rect(cx - barW / 2, top, barW, segH, seriesColor(block, theme, si)), p));
        if (block.labels && segH >= onBar.lineHeight + 1 && fits(p, barW - 2)) out.push(bound(ts.text(p.display, onBar, cx - barW / 2, top + (segH - onBar.lineHeight) / 2, barW), p));
      });
    });
    return out;
  }
  const barW = Math.min((band * 0.72) / ns, 36);
  const groupW = barW * ns;
  const room = ns > 1 ? barW + 4 : band - 2;
  const showLabels = block.labels && block.series.every((s) => s.points.every((p) => p.value === null || fits(p, room)));
  block.categories.forEach((_, ci) => {
    const start = x0 + band * ci + (band - groupW) / 2;
    block.series.forEach((s, si) => {
      const p = s.points[ci];
      if (!p || p.value === null) return;
      const bx = start + barW * si;
      const top = yOf(Math.max(0, p.value));
      const bottom = yOf(Math.min(0, p.value));
      out.push(boundRect(rect(bx + 0.5, top, barW - 1, Math.max(0.5, bottom - top), seriesColor(block, theme, si)), p));
      if (showLabels) {
        const ly = p.value >= 0 ? top - valueSt.lineHeight - 1 : bottom + 1;
        out.push(bound(ts.text(p.display, valueSt, bx + barW / 2 - room / 2, ly, room), p));
      }
    });
  });
  return out;
}

function drawBars(block: ChartBlock, ts: TypeSetter, theme: Theme, x: number, y: number, w: number): Box[] {
  const S = theme.styles;
  const c = theme.colors;
  const out: Box[] = [];
  const legendH = block.series.length > 1 ? LEGEND_H : 0;
  out.push(...legend(block, ts, theme, x, y, w));
  const { barH, labelW, rows, grouped } = barLayout(block, w, ts, theme);
  const valueSt = S.cellBold;
  const single = block.series.length === 1;
  const all = block.series.flatMap((s) => s.points);
  const valueW = block.labels && (grouped || single) ? Math.max(0, ...all.map((p) => ts.measure(p.display, valueSt.font, valueSt.size, valueSt.family))) + 8 : 0;
  const [lo0, hi0] = extent(block);
  const ticks = niceTicks(lo0, hi0, 4);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const x0 = x + labelW;
  const x1 = x + w - valueW;
  const xOf = (v: number) => x0 + ((v - lo) / (hi - lo)) * (x1 - x0);
  const plotTop = y + legendH;
  const plotBottom = plotTop + rows.reduce((a, b) => a + b, 0);
  const labels = tickLabels(ticks, block.axisFormat);
  const tickSt = { ...S.small, align: 'center' as const };
  ticks.forEach((t, i) => {
    const tx = xOf(t);
    out.push(rect(tx - (t === 0 ? 0.4 : 0.25), plotTop, t === 0 ? 0.8 : 0.5, plotBottom - plotTop, t === 0 ? c.muted : c.rule));
    out.push({ ...ts.text(labels[i], tickSt, tx - 30, plotBottom + 4, 60), axis: true });
  });
  let cy = plotTop;
  const onBar = { ...S.small, color: c.onAccent, align: 'center' as const };
  block.categories.forEach((cat, ci) => {
    const rh = rows[ci];
    const labelSt = { ...S.cell, align: 'right' as const };
    const lh = ts.breakLines(cat, labelSt, labelW - 8).length * labelSt.lineHeight;
    out.push(ts.text(cat, labelSt, x, cy + (rh - lh) / 2, labelW - 8, block.categoryBinds?.[ci]));
    let pos = 0;
    let neg = 0;
    block.series.forEach((s, si) => {
      const p = s.points[ci];
      if (!p || p.value === null) return;
      const by = grouped ? cy + (rh - block.series.length * (barH + 1)) / 2 + si * (barH + 1) : cy + (rh - barH) / 2;
      let from = 0;
      let to = p.value;
      if (!grouped && !single) {
        from = p.value >= 0 ? pos : neg;
        to = from + p.value;
        if (p.value >= 0) pos = to;
        else neg = to;
      }
      const a = xOf(Math.min(from, to));
      const b = xOf(Math.max(from, to));
      out.push(boundRect(rect(a, by, Math.max(0.5, b - a), barH, seriesColor(block, theme, si)), p));
      if (!block.labels) return;
      if (grouped || single) out.push(bound(ts.text(p.display, valueSt, b + 4, by + (barH - valueSt.lineHeight) / 2, valueW), p));
      else if (b - a >= ts.measure(p.display, onBar.font, onBar.size, onBar.family) + 4) out.push(bound(ts.text(p.display, onBar, a, by + (barH - onBar.lineHeight) / 2, b - a), p));
    });
    cy += rh;
  });
  return out;
}
