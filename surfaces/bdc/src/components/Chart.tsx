'use client';

import { ChartFrame, labelStride } from '@tapestrai/ui';

export interface Series { name: string; tone: string; values: Array<number | null> }

/**
 * Quarters across, stacked bars and lines over them, drawn in pixels at the size shown
 * (docs/CHARTS.md). The figures are in the table beside it; the chart only draws, with each
 * value in a hover title.
 */
export function QuarterChart({ label, categories, bars = [], lines = [], fmt, min = 200, max = 260, fromZero = false }: {
  label: string;
  categories: string[];
  bars?: Series[];
  lines?: Series[];
  fmt: (n: number) => string;
  min?: number;
  max?: number;
  /** Start the axis at zero even with lines only, so a small move is not drawn as a large one. */
  fromZero?: boolean;
}) {
  const totals = categories.map((_, i) => bars.reduce((a, s) => a + Math.max(0, s.values[i] ?? 0), 0));
  const all = [...(bars.length ? totals : []), ...lines.flatMap((s) => s.values)].filter((n): n is number => n != null && Number.isFinite(n));
  const hi = Math.max(0, ...all);
  const lo = bars.length || fromZero ? 0 : Math.min(...all);
  const pad = (hi - lo) * 0.12 || Math.abs(hi) * 0.1 || 1;
  const top = hi + pad;
  // Lines only: the axis follows the values, below zero too, so a negative quarter stays inside the frame.
  const bottom = bars.length || fromZero ? Math.min(0, lo) : (lo >= 0 ? Math.max(0, lo - pad) : lo - pad);
  const ticks = [0, 1, 2, 3].map((k) => bottom + ((top - bottom) * k) / 3);
  return (
    <>
      <ChartFrame label={label} min={min} max={max}>
        {({ width, height }) => {
          const left = 64, right = 12, head = 12, foot = 26;
          const slot = (width - left - right) / Math.max(1, categories.length);
          const stride = labelStride(slot);
          const barW = Math.min(36, slot * 0.6);
          const y = (v: number) => head + (height - head - foot) * (1 - (v - bottom) / (top - bottom || 1));
          const cx = (i: number) => left + slot * i + slot / 2;
          const path = (s: Series) => s.values.map((v, i) => (v == null ? '' : `${i === 0 || s.values[i - 1] == null ? 'M' : 'L'}${cx(i).toFixed(1)},${y(v).toFixed(1)}`)).join(' ');
          return (
            <>
              {ticks.map((t) => <line key={`g${t}`} className="x-gl" x1={left} x2={width - right} y1={y(t)} y2={y(t)} />)}
              {ticks.map((t) => <text key={`a${t}`} className="x-ax" x={left - 6} y={y(t) + 4} textAnchor="end">{fmt(t)}</text>)}
              {categories.map((c, i) => {
                let base = 0;
                return (
                  <g key={c}>
                    {bars.map((s) => {
                      const v = Math.max(0, s.values[i] ?? 0);
                      if (!v) return null;
                      const y0 = y(base + v), h = y(base) - y0;
                      base += v;
                      return <rect key={s.name} className={`x-bar ${s.tone}`} x={cx(i) - barW / 2} y={y0} width={barW} height={Math.max(1, h)}><title>{`${c} ${s.name}: ${fmt(v)}`}</title></rect>;
                    })}
                    {(categories.length - 1 - i) % stride === 0 && <text className="x-ax" x={cx(i)} y={height - 8} textAnchor="middle">{c}</text>}
                  </g>
                );
              })}
              {lines.map((s) => (
                <g key={s.name}>
                  <path className={`x-line ${s.tone}`} d={path(s)} />
                  {s.values.map((v, i) => (v == null ? null : <circle key={i} className={`x-dot ${s.tone}`} cx={cx(i)} cy={y(v)} r={3}><title>{`${categories[i]} ${s.name}: ${fmt(v)}`}</title></circle>))}
                </g>
              ))}
            </>
          );
        }}
      </ChartFrame>
      <div className="x-legend">
        {bars.map((s) => <span key={s.name}><i className={`x-key bar ${s.tone}`} />{s.name}</span>)}
        {lines.map((s) => <span key={s.name}><i className={`x-key line ${s.tone}`} />{s.name}</span>)}
      </div>
    </>
  );
}
