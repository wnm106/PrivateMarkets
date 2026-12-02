/** How the reconciliation prints its figures, dates and statuses. */

/** Whole dollars to $ millions. Negatives in parentheses, the way the statements print them. */
export function millions(amount: number | null | undefined, digits = 2): string {
  if (amount == null || !Number.isFinite(amount)) return '—';
  const value = amount / 1e6;
  if (Math.abs(value) < 0.5 * 10 ** -digits) return (0).toFixed(digits);
  const text = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return value < 0 ? `(${text})` : text;
}

export function signedMillions(amount: number | null | undefined, digits = 2): string {
  if (amount == null || !Number.isFinite(amount)) return '—';
  const value = amount / 1e6;
  if (Math.abs(value) < 0.5 * 10 ** -digits) return '—';
  return `${value < 0 ? '−' : '+'}${Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function percent(value: number | null | undefined, digits = 1, withSign = false): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const text = `${Math.abs(value).toFixed(digits)}%`;
  if (!withSign) return value < 0 ? `−${text}` : text;
  return `${value < 0 ? '−' : '+'}${text}`;
}

export function shortDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function longDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function dayCount(days: number): string {
  if (days === 0) return 'due today';
  return days > 0 ? `${days} day${days === 1 ? '' : 's'} left` : `${-days} day${days === -1 ? '' : 's'} late`;
}

export const HEALTH_LABEL: Record<string, string> = {
  CERTIFIED: 'Certified',
  BLOCKED: 'Blocked',
  AWAITING_PACK: 'Awaiting pack',
  IN_REVIEW: 'In review',
};

/** Status chip class from the dashboard baseline: ok, near, breach, na. */
export function healthTone(health: string, atRisk: boolean): 'ok' | 'near' | 'breach' | 'na' {
  if (health === 'CERTIFIED') return 'ok';
  if (health === 'BLOCKED') return 'breach';
  if (atRisk) return 'breach';
  if (health === 'AWAITING_PACK') return 'na';
  return 'near';
}

export function stepTone(state: string): 'ok' | 'near' | 'breach' | 'na' {
  if (state === 'Done') return 'ok';
  if (state === 'Blocked') return 'breach';
  if (state === 'In progress') return 'near';
  return 'na';
}

export function cashMoney(amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return '—';
  return amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

export function cashTypeLabel(type: string): string {
  const words = type.trim().toLowerCase().replace(/[_-]+/g, ' ');
  return words.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** The record pages the surface links to. */
const ROUTES: Record<string, string> = {
  FUND: 'funds',
  CASH_FLOW: 'cash_flows',
  BANK_TRANSACTION: 'bank-transactions',
  CASH_ADJUSTMENT: 'cash-adjustments',
};

export const recordPath = (domainCode: string, id: string) => `/${ROUTES[domainCode] ?? `${domainCode.toLowerCase()}s`}/${id}`;
