/** How the fund surface writes its figures. The page and its "how it is worked out" panels share these. */

function digitsOf(amount: number, digits: number): string {
  return Math.abs(amount / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** $M with no sign, negatives in parentheses. */
export function paren(amount: number | null | undefined, digits = 1): string {
  if (amount == null || !Number.isFinite(amount)) return '\u2014';
  const text = digitsOf(amount, digits);
  return amount < -0.5 ? `(${text})` : text;
}

export function dollars(amount: number | null | undefined, digits = 1): string {
  if (amount == null || !Number.isFinite(amount)) return '\u2014';
  return amount < -0.5 ? `($${digitsOf(amount, digits)}M)` : `$${digitsOf(amount, digits)}M`;
}

export function pct(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '\u2014';
  return `${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}

export function multiple(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '\u2014';
  return `${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}x`;
}

export function points(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '\u2014';
  const text = value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${text} pts`;
}

/** A number to one decimal, or a dash. */
export function one(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '\u2014';
  return value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function count(value: number): string {
  return value.toLocaleString('en-US');
}

export function when(value?: string | null): string {
  if (!value) return '\u2014';
  const parsed = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function monthYear(value?: string | null): string {
  if (!value) return '\u2014';
  const parsed = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function plainMillions(amount: number | null | undefined): string {
  if (amount == null) return '';
  return String(Math.round(amount / 1_000_000 * 1000) / 1000);
}

/** NAV per $100 committed, as the page shows it. */
export function per100(nav: number, commitments: number): string {
  return commitments ? `$${((nav / commitments) * 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '\u2014';
}
