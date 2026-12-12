/** Number formats shared by every tab. Money is in the fund's reporting currency, in millions. */
import type { Unit } from './data';

const finite = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);

export function fmtMoney(value: number | null | undefined): string {
  if (!finite(value)) return '—';
  const millions = value / 1e6;
  const digits = Math.abs(millions) >= 100 ? 0 : 1;
  return `${millions < 0 ? '−' : ''}$${Math.abs(millions).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}m`;
}

export function fmtSignedMoney(value: number | null | undefined): string {
  if (!finite(value)) return '—';
  return value > 0 ? `+${fmtMoney(value)}` : fmtMoney(value);
}

export function fmtPct(value: number | null | undefined, digits = 1): string {
  return finite(value) ? `${value.toFixed(digits)}%` : '—';
}

export function fmtX(value: number | null | undefined, digits = 2): string {
  return finite(value) ? `${value.toFixed(digits)}x` : '—';
}

export function fmtCount(value: number | null | undefined, noun: [string, string]): string {
  if (!finite(value)) return '—';
  return `${value.toLocaleString('en-US')} ${value === 1 ? noun[0] : noun[1]}`;
}

export function fmtUnit(value: number | null | undefined, unit: Unit): string {
  if (unit === 'currency') return fmtMoney(value);
  if (unit === 'percent') return fmtPct(value);
  return fmtX(value);
}

export function fmtDay(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** A stored code as words: SENIOR_SECURED reads "Senior secured". */
export function fmtCode(code: string | null | undefined): string {
  if (!code) return '—';
  const words = code.toLowerCase().split('_').filter(Boolean).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
