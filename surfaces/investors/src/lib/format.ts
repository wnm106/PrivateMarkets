/** Number and date formatting for the investor surface. Amounts are dollars. */

const trim = (s: string) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const has = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

export function money(v: number | null | undefined): string {
  if (!has(v)) return '—';
  if (v < 0) return `-${money(-v)}`;
  if (v >= 1e9) return `$${trim((v / 1e9).toFixed(2))}B`;
  if (v >= 1e6) return `$${trim((v / 1e6).toFixed(1))}M`;
  if (v >= 1e3) return `$${trim((v / 1e3).toFixed(0))}K`;
  return `$${Math.round(v)}`;
}

/** A statement figure: whole dollars, in thousands with a comma, negatives in brackets. */
export function exact(v: number | null | undefined): string {
  if (!has(v)) return '—';
  const text = Math.round(Math.abs(v)).toLocaleString('en-US');
  return v < 0 ? `($${text})` : `$${text}`;
}

export const pct = (v: number | null | undefined, digits = 1): string => (has(v) ? `${trim(v.toFixed(digits))}%` : '—');
export const multiple = (v: number | null | undefined): string => (has(v) ? `${v.toFixed(2)}x` : '—');
export const count = (v: number | null | undefined): string => (has(v) ? String(v) : '—');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A YYYY-MM-DD day as "30 Jun 2026". */
export function day(text: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
}

export const yearOf = (text: string | null | undefined): string => (/^\d{4}/.exec(text || '') || [''])[0];

/** Typed dollars: bare numbers are millions; K, M and B suffixes work. */
export function parseMoney(raw: string): number | null {
  const m = raw.trim().replace(/[,\s$]/g, '').match(/^(\d*\.?\d+)([kmb])?$/i);
  if (!m) return null;
  const scale = ({ k: 1e3, m: 1e6, b: 1e9 } as Record<string, number>)[(m[2] || 'm').toLowerCase()];
  const value = Math.round(parseFloat(m[1]) * scale);
  return value > 0 ? value : null;
}

export function parsePercent(raw: string): number | null {
  const body = raw.trim().replace(/%$/, '');
  if (!/^\d*\.?\d+$/.test(body)) return null;
  const value = Math.round(parseFloat(body) * 100) / 100;
  return value >= 0 && value <= 100 ? value : null;
}

export const parseDate = (raw: string): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) ? raw.trim() : null);
