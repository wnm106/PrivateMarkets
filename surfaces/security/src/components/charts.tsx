'use client';

import { ChartFrame } from '@tapestrai/ui';

/**
 * The surface's charts, drawn in ChartFrame in pixels at the size shown (docs/CHARTS.md). Each
 * mark carries its figure in a <title>; the same figures sit in the tables beside them, where
 * right-click opens their sources or how each is worked out.
 */

/** A tidy axis from lo to hi: 3 to 6 ticks at a round step. */
function ticks(lo: number, hi: number, count = 4): number[] {
  const span = hi - lo || Math.abs(hi) || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toFixed(10)));
  if (out.length && out[out.length - 1] < hi) out.push(Number((out[out.length - 1] + step).toFixed(10)));
  return out;
}

export interface Series { name: string; color: 1 | 2 | 3 | 4 | 5 | 6 | 7; values: Array<number | null> }

const LEFT = 64;
const BOTTOM = 24;
const TOP = 8;

function Legend({ series, line }: { series: Series[]; line?: boolean }) {
  if (series.length < 2) return null;
  return (
    <div className="x-legend" aria-hidden="true">
      {series.map((s) => <span key={s.name}><i className={`x-key x-c${s.color}${line ? ' is-line' : ''}`} />{s.name}</span>)}
    </div>
  );
}

/** Lines over a run of dates (oldest first), on one axis. */
export function LineChart({ labels, series, fmt, label, zero }: { labels: string[]; series: Series[]; fmt: (v: number) => string; label: string; /** Start the axis at zero when nothing is below it (balances). */ zero?: boolean }) {
  const values = series.flatMap((s) => s.values).filter((v): v is number => v != null && Number.isFinite(v));
  if (labels.length < 2 || !values.length) return <p className="acct-muted">Not enough history on file to draw this.</p>;
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const pad = (hi - lo || Math.abs(hi) || 1) * 0.08;
  const floorAtZero = zero && lo >= 0;
  lo -= pad; hi += pad;
  if (floorAtZero) lo = 0;
  const axis = ticks(lo, hi);
  lo = Math.min(lo, axis[0]); hi = Math.max(hi, axis[axis.length - 1]);
  return (
    <div>
      <ChartFrame label={label}>
        {({ width, height }) => {
          const x1 = width - 8;
          const y0 = height - BOTTOM;
          const x = (i: number) => LEFT + (i / Math.max(1, labels.length - 1)) * (x1 - LEFT);
          const y = (v: number) => y0 - ((v - lo) / (hi - lo || 1)) * (y0 - TOP);
          const slot = Math.max(70, Math.max(...labels.map((l) => l.length)) * 7 + 18);
          const stride = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor((x1 - LEFT) / slot))));
          return (
            <>
              {axis.map((t) => (
                <g key={t}>
                  <line className="acct-chart-grid" x1={LEFT} x2={x1} y1={y(t)} y2={y(t)} />
                  <text className="acct-chart-label" x={LEFT - 6} y={y(t) + 4} textAnchor="end">{fmt(t)}</text>
                </g>
              ))}
              {labels.map((l, i) => (i % stride === 0 || i === labels.length - 1) && (
                <text key={l} className="acct-chart-label" x={x(i)} y={height - 6} textAnchor={i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'}>{l}</text>
              ))}
              {series.map((s) => {
                const pts = s.values.map((v, i) => (v == null ? null : [x(i), y(v)] as const)).filter((p): p is readonly [number, number] => p != null);
                if (!pts.length) return null;
                const d = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
                return (
                  <g key={s.name}>
                    <path className={`x-line x-c${s.color}`} d={d} />
                    {s.values.map((v, i) => (v == null ? null : (
                      <circle key={i} className={`x-c${s.color}`} cx={x(i)} cy={y(v)} r={3.5}><title>{`${s.name}, ${labels[i]}: ${fmt(v)}`}</title></circle>
                    )))}
                  </g>
                );
              })}
            </>
          );
        }}
      </ChartFrame>
      <Legend series={series} line />
    </div>
  );
}

/** Bars per category, side by side for each series, above and below zero. */
export function BarChart({ labels, series, fmt, label }: { labels: string[]; series: Series[]; fmt: (v: number) => string; label: string }) {
  const values = series.flatMap((s) => s.values).filter((v): v is number => v != null && Number.isFinite(v));
  if (!labels.length || !values.length) return <p className="acct-muted">Nothing to draw in this period.</p>;
  const axis = ticks(Math.min(0, ...values), Math.max(0, ...values));
  const lo = axis[0];
  const hi = axis[axis.length - 1];
  return (
    <div>
      <ChartFrame label={label}>
        {({ width, height }) => {
          const x1 = width - 8;
          const y0 = height - BOTTOM;
          const y = (v: number) => y0 - ((v - lo) / (hi - lo || 1)) * (y0 - TOP);
          const band = (x1 - LEFT) / labels.length;
          const barW = Math.max(3, Math.min(28, (band * 0.7) / series.length));
          const stride = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor((x1 - LEFT) / 70))));
          return (
            <>
              {axis.map((t) => (
                <g key={t}>
                  <line className="acct-chart-grid" x1={LEFT} x2={x1} y1={y(t)} y2={y(t)} />
                  <text className="acct-chart-label" x={LEFT - 6} y={y(t) + 4} textAnchor="end">{fmt(t)}</text>
                </g>
              ))}
              <line className="x-zero" x1={LEFT} x2={x1} y1={y(0)} y2={y(0)} />
              {labels.map((l, i) => {
                const cx = LEFT + band * i + band / 2;
                const start = cx - (barW * series.length) / 2;
                return (
                  <g key={l}>
                    {series.map((s, k) => {
                      const v = s.values[i];
                      if (v == null || v === 0) return null;
                      const top = Math.min(y(v), y(0));
                      return <rect key={s.name} className={`x-bar x-c${s.color}`} x={start + k * barW} y={top} width={barW - 1} height={Math.max(1, Math.abs(y(v) - y(0)))}><title>{`${s.name}, ${l}: ${fmt(v)}`}</title></rect>;
                    })}
                    {(i % stride === 0 || i === labels.length - 1) && <text className="acct-chart-label" x={cx} y={height - 6} textAnchor="middle">{l}</text>}
                  </g>
                );
              })}
            </>
          );
        }}
      </ChartFrame>
      <Legend series={series} />
    </div>
  );
}
