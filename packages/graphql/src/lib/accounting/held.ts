/**
 * What a position under a fund holds, named for the screen: the security, not the holding record.
 *
 * A book's positions are holding records named for their issuer ("Atlas Industrial Rentals"). The
 * Accounting tree, tabs and the assistant name each by the security it holds ("Atlas Industrial
 * Rentals loan") with a line of its terms (lien, coupon, maturity), read from the security's own
 * values. A position with no security keeps its own name.
 */

/** The security values the label reads. */
export const HELD_ATTRIBUTES = ['LIEN_PRIORITY', 'SPREAD_BPS', 'COUPON_RATE', 'IS_FIXED_RATE', 'MATURITY_DATE', 'BENCHMARK_REFERENCE_RATE'] as const;

export type HeldAttributes = Partial<Record<(typeof HELD_ATTRIBUTES)[number], unknown>>;

export interface HeldName {
  /** The security's name, else the position's. */
  name: string;
  /** The holding record's own name, when the security's is shown instead. */
  holding: string | null;
  /** Lien, coupon and maturity, such as "First lien · S + 4.50% · due Jun 2029". Empty when none is on file. */
  detail: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function words(code: string): string {
  const text = code.replace(/_/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function num(value: unknown): number | null {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** "S + 4.50%" over an index, "12.50% fixed", or nothing. */
export function couponText(attributes: HeldAttributes): string {
  const spread = num(attributes.SPREAD_BPS);
  const coupon = num(attributes.COUPON_RATE);
  const fixed = String(attributes.IS_FIXED_RATE ?? '').toLowerCase() === 'true' || (spread == null && coupon != null);
  if (!fixed && spread != null) {
    const index = String(attributes.BENCHMARK_REFERENCE_RATE || '');
    const base = !index || /SOFR/i.test(index) ? 'S' : words(index);
    return `${base} + ${(spread / 100).toFixed(2)}%`;
  }
  return coupon != null ? `${coupon.toFixed(2)}% fixed` : '';
}

export function heldName(input: { positionName: string; securityName?: string | null; attributes?: HeldAttributes | null }): HeldName {
  const attributes = input.attributes || {};
  const security = (input.securityName || '').trim();
  const lien = String(attributes.LIEN_PRIORITY || '').trim();
  const maturity = String(attributes.MATURITY_DATE || '').slice(0, 10);
  const due = /^\d{4}-\d{2}-\d{2}$/.test(maturity) ? `due ${MONTHS[Number(maturity.slice(5, 7)) - 1]} ${maturity.slice(0, 4)}` : '';
  const detail = [lien ? words(lien) : '', couponText(attributes), due].filter(Boolean).join(' · ');
  return security && security !== input.positionName
    ? { name: security, holding: input.positionName, detail }
    : { name: input.positionName, holding: null, detail };
}
