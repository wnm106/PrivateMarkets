/**
 * Number and date formatting. Amounts are in the security's currency (dollars unless it says
 * otherwise). The book sends rates in two forms: IRR as a decimal (0.0812), every other percent as
 * a percent (8.12). Each formatter says which it takes.
 */

const trim = (s: string) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

export function fmtUsd(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v)) return '—';
  if (v < 0) return `-${fmtUsd(-v)}`;
  if (v >= 1e9) return `$${trim((v / 1e9).toFixed(2))}B`;
  if (v >= 1e6) return `$${trim((v / 1e6).toFixed(2))}M`;
  if (v >= 1e3) return `$${trim((v / 1e3).toFixed(1))}K`;
  return `$${Math.round(v)}`;
}

/** A whole amount with separators: $1,234,567. */
export function fmtMoney(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const s = `$${Math.abs(Math.round(v)).toLocaleString('en-US')}`;
  return v < 0 ? `-${s}` : s;
}

/** A signed amount, for changes and gains: +$1.2M or -$340K. */
export const fmtSignedUsd = (v: number | null | undefined): string => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${fmtUsd(v)}`);

/** A decimal rate as a percent: 0.1234 is 12.3%. */
export const fmtRate = (v: number | null | undefined): string => (v == null || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(1)}%`);
/** A value already in percent (12.5 means 12.5%). */
export const fmtPct = (v: number | null | undefined, places = 2): string => (v == null || !Number.isFinite(v) ? '—' : `${trim(v.toFixed(places))}%`);
export const fmtSignedPct = (v: number | null | undefined, places = 1): string => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(places)}%`);
export const fmtX = (v: number | null | undefined): string => (v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(2)}x`);
export const fmtBps = (v: number | null | undefined): string => (v == null || !Number.isFinite(v) ? '—' : `${Math.round(v)}bps`);
/** A price per 100 of par, or a share price. */
export const fmtPrice = (v: number | null | undefined): string => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(2));
export const fmtNum = (v: number | null | undefined, places = 2): string => (v == null || !Number.isFinite(v) ? '—' : trim(v.toFixed(places)));
export const fmtYears = (v: number | null | undefined): string => (v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(1)} yrs`);
export const fmtShares = (v: number | null | undefined): string => (v == null || !Number.isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US'));
export const fmtCount = (v: number | null | undefined): string => (v == null || !Number.isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US'));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function fmtDay(text: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '—';
}

/** A quarter end as Q3 2026. */
export function fmtQuarter(text: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})/.exec(text || '');
  return m ? `Q${Math.ceil(Number(m[2]) / 3)} ${m[1]}` : '—';
}

/** Tone for a gain or return: up when positive, down when negative. */
export const tone = (v: number | null | undefined) => (v == null || v === 0 ? '' : v < 0 ? 'x-dn' : 'x-up');

/** A stored code such as SENIOR_SECURED as words ("Senior secured"). Anything else is shown as stored. */
export function words(value: string | null | undefined): string {
  const text = (value || '').trim();
  if (!/^[A-Z0-9]+(_[A-Z0-9]+)*$/.test(text) || /^\d+$/.test(text)) return text;
  const lower = text.replace(/_/g, ' ').toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}
