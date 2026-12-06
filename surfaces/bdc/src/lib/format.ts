/** Number and date formats used across the BDC surface. */
const nf = (digits: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const dash = '—';
const bad = (n: number | null | undefined): n is null | undefined => n == null || !Number.isFinite(n);

/** Dollars: billions with two decimals, millions with one, whole dollars below. */
export function fmtUsd(n: number | null | undefined): string {
  if (bad(n)) return dash;
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (a >= 1e9) return `${sign}$${nf(2).format(a / 1e9)}bn`;
  if (a >= 1e6) return `${sign}$${nf(1).format(a / 1e6)}m`;
  return `${sign}$${Math.round(a).toLocaleString('en-US')}`;
}

/** Dollars per share, to the cent (three places when asked, for NII per share). */
export function fmtPs(n: number | null | undefined, digits = 2): string {
  if (bad(n)) return dash;
  return `${n < 0 ? '-' : ''}$${nf(digits).format(Math.abs(n))}`;
}

export function fmtPct(n: number | null | undefined, digits = 1): string {
  return bad(n) ? dash : `${nf(digits).format(n)}%`;
}

/** A multiple, such as debt to equity or price to NAV. */
export function fmtX(n: number | null | undefined, digits = 2): string {
  return bad(n) ? dash : `${nf(digits).format(n)}x`;
}

export function fmtNum(n: number | null | undefined, digits = 0): string {
  return bad(n) ? dash : nf(digits).format(n);
}

/** Shares, in millions. */
export function fmtShares(n: number | null | undefined): string {
  return bad(n) ? dash : `${nf(2).format(n / 1e6)}m`;
}

export function fmtBps(n: number | null | undefined): string {
  return bad(n) ? dash : `${nf(n % 1 ? 1 : 0).format(n)} bps`;
}

export function fmtSigned(n: number | null | undefined, digits = 1, unit = ''): string {
  if (bad(n)) return dash;
  const shown = nf(digits).format(Math.abs(n));
  const zero = Number(shown.replace(/,/g, '')) === 0;
  return `${zero ? '' : n > 0 ? '+' : '-'}${shown}${unit}`;
}

export function fmtDay(d: string | null | undefined): string {
  if (!d) return dash;
  const t = new Date(`${d.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function fmtYears(n: number | null | undefined): string {
  return bad(n) ? dash : `${nf(1).format(n)} yrs`;
}

/** Words for an UPPER_SNAKE code. */
export function words(code: string | null | undefined): string {
  if (!code) return dash;
  const s = code.toLowerCase().replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const BASIS: Record<string, string> = { GROSS_ASSETS: 'average gross assets', GROSS_ASSETS_EX_CASH: 'average gross assets less cash', NET_ASSETS: 'average net assets' };
export const basisWords = (code: string | null | undefined) => (code ? BASIS[code] ?? words(code).toLowerCase() : 'its basis');
