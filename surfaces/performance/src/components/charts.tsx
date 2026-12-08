'use client';

import { ChartFrame } from '@tapestrai/ui';
import { fmtBps, fmtRate } from '../lib/format';

/**
 * The surface's charts, drawn in ChartFrame in pixels at the size shown (docs/CHARTS.md). Each
 * mark carries its figure in a <title>; the same figures sit in the tables beside them, where
 * right-click opens how each is worked out.
 */

const RIGHT_W = 96;

/** A tidy axis from lo to hi: 3 to 6 ticks at a round step. */
function ticks(lo: number, hi: number, count = 5): number[] {
  const span = hi - lo || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-12; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

export interface GrossNetRow { label: string; gross: number | null; net: number | null; reported?: number | null; right: string; warn?: boolean }

/** Gross and net IRR per family on one scale, joined by a line, with the spread at the right. */
export function GrossNetChart({ rows, label }: { rows: GrossNetRow[]; label: string }) {
  const values = rows.flatMap((r) => [r.gross, r.net, r.reported == null ? null : r.reported / 100]).filter((v): v is number => v != null);
  if (!values.length) return <p className="acct-muted">No family has a gross or a net IRR in this period.</p>;
  const pad = 0.01;
  const lo = Math.floor((Math.min(...values) - pad) * 100) / 100;
  const hi = Math.ceil((Math.max(...values) + pad) * 100) / 100;
  const ROW = 30;
  const top = 8;
  const height = top + rows.length * ROW + 26;
  return (
    <div>
      <div className="x-legend" aria-hidden="true"><span><i className="x-dot is-gross" />Gross</span><span><i className="x-dot is-net" />Net</span><span><i className="x-dot is-reported" />Reported net</span></div>
      <ChartFrame label={label} height={height}>
        {({ width }) => {
          // Room for the longest name at about 7px a character, up to 40% of the width.
          const longest = Math.max(...rows.map((r) => r.label.length));
          const x0 = Math.min(longest * 7 + 16, Math.round(width * 0.4));
          const fits = Math.floor((x0 - 16) / 7);
          const x1 = Math.max(x0 + 80, width - RIGHT_W);
          const x = (v: number) => x0 + ((v - lo) / (hi - lo || 1)) * (x1 - x0);
          const axisY = top + rows.length * ROW + 4;
          return (
            <>
              {ticks(lo, hi).map((t) => (
                <g key={t}>
                  <line className="acct-chart-grid" x1={x(t)} x2={x(t)} y1={top} y2={axisY} />
                  <text className="acct-chart-label" x={x(t)} y={axisY + 16} textAnchor="middle">{`${Number((t * 100).toFixed(1))}%`}</text>
                </g>
              ))}
              {rows.map((r, i) => {
                const y = top + i * ROW + ROW / 2;
                return (
                  <g key={r.label}>
                    <text className="acct-chart-label" x={0} y={y + 4}>{r.label.length > fits ? `${r.label.slice(0, fits - 1)}…` : r.label}<title>{r.label}</title></text>
                    {r.gross != null && r.net != null && <line className="x-join" x1={x(r.gross)} x2={x(r.net)} y1={y} y2={y} />}
                    {r.gross != null && <circle className="x-mark is-gross" cx={x(r.gross)} cy={y} r={6}><title>{`${r.label}: gross ${fmtRate(r.gross)}`}</title></circle>}
                    {r.net != null && <circle className="x-mark is-net" cx={x(r.net)} cy={y} r={6}><title>{`${r.label}: net ${fmtRate(r.net)}`}</title></circle>}
                    {r.net == null && r.reported != null && <circle className="x-mark is-reported" cx={x(r.reported / 100)} cy={y} r={6}><title>{`${r.label}: reported net ${r.reported}%`}</title></circle>}
                    <text className={`acct-chart-value${r.warn ? ' x-warn-text' : ''}`} x={width} y={y + 4} textAnchor="end">{r.right}</text>
                  </g>
                );
              })}
            </>
          );
        }}
      </ChartFrame>
    </div>
  );
}

export interface Dot { label: string; value: number }

/** One dot per item along a scale, stacked where they meet, with an optional marker line. */
export function DotStrip({ dots, label, kind, marker, zero }: { dots: Dot[]; label: string; kind: 'rate' | 'bps'; marker?: number | null; zero?: boolean }) {
  if (!dots.length) return <p className="acct-muted">Nothing to plot in this period.</p>;
  const vals = dots.map((d) => d.value);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (zero) { const m = Math.max(Math.abs(lo), Math.abs(hi), 0.005); lo = -m; hi = m; }
  const pad = (hi - lo || 0.01) * 0.08;
  lo -= pad; hi += pad;
  const fmt = kind === 'rate' ? fmtRate : fmtBps;
  return (
    <ChartFrame label={label} height={120}>
      {({ width }) => {
        const x = (v: number) => 10 + ((v - lo) / (hi - lo || 1)) * (width - 20);
        const base = 78;
        const stacks = new Map<number, number>();
        const marks = dots.map((d) => {
          const px = Math.round(x(d.value) / 12);
          const n = stacks.get(px) ?? 0;
          stacks.set(px, n + 1);
          return { d, cx: x(d.value), cy: base - 8 - n * 13 };
        });
        const tickVals = zero ? [lo + pad, 0, hi - pad] : ticks(lo + pad, hi - pad, 3);
        return (
          <>
            <line className="acct-chart-axis" x1={0} x2={width} y1={base} y2={base} />
            {zero && <line className="x-zero" x1={x(0)} x2={x(0)} y1={8} y2={base} />}
            {zero && <rect className="x-warn-zone" x={x(0)} y={8} width={Math.max(0, width - 10 - x(0))} height={base - 8} />}
            {marker != null && <line className="x-median" x1={x(marker)} x2={x(marker)} y1={8} y2={base}><title>{`Median ${fmt(marker)}`}</title></line>}
            {marks.map(({ d, cx, cy }) => (
              <circle key={d.label} className={`x-mark ${zero && d.value > 0 ? 'is-warn' : 'is-gross'}`} cx={cx} cy={cy} r={5}><title>{`${d.label}: ${fmt(d.value)}`}</title></circle>
            ))}
            {tickVals.map((t, i) => (
              <text key={i} className="acct-chart-label" x={x(t)} y={base + 18} textAnchor={i === 0 ? 'start' : i === tickVals.length - 1 ? 'end' : 'middle'}>{fmt(t)}</text>
            ))}
          </>
        );
      }}
    </ChartFrame>
  );
}
