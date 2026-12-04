/**
 * Rate adjustments: a rate added for a stretch of days without a new interest period (default interest,
 * a covenant step-up, a pricing grid step). Read from interest contracts of kind ADJUSTMENT, which
 * never cut the interest or payment periods: the ledger's accrual and the projection split their
 * accrual at the adjustment's dates and add its rate, keeping the period's fixing, pay date and PIK date.
 */

import type { RateAdjustment } from './types';

/** The interest contract kind that adds a rate for a stretch instead of setting the period's rate. */
export const ADJUSTMENT_KIND = 'ADJUSTMENT';

export const ADJUSTMENT_REASON_LABELS: Record<RateAdjustment['reason'], string> = {
  DEFAULT: 'Default interest', COVENANT: 'Covenant step-up', GRID: 'Pricing grid step', OTHER: 'Rate adjustment',
};

export interface AdjustmentRates {
  /** Added to the cash rate. */
  cash: number;
  /** Added to the PIK rate. */
  pik: number;
  /** The adjustments in force, for the segment's description. */
  applying: RateAdjustment[];
}

/** The adjustments on the whole principal in force on a day, added up into cash and PIK rates. */
export function adjustmentsOn(list: readonly RateAdjustment[] | null | undefined, date: string, appliesTo: RateAdjustment['appliesTo'] = 'ALL'): AdjustmentRates {
  const applying = (list || []).filter((item) => item.appliesTo === appliesTo && item.from <= date && date < item.to);
  return {
    cash: applying.filter((item) => !item.inKind).reduce((sum, item) => sum + item.rate, 0),
    pik: applying.filter((item) => item.inKind).reduce((sum, item) => sum + item.rate, 0),
    applying,
  };
}

/** The days an accrual must be cut at for the adjustments, inside (start, end). */
export function adjustmentCuts(list: readonly RateAdjustment[] | null | undefined, start: string, end: string): string[] {
  const out: string[] = [];
  for (const item of list || []) for (const day of [item.from, item.to]) if (day > start && day < end) out.push(day);
  return out;
}

const pct = (rate: number) => `${rate < 0 ? '-' : '+'}${(Math.abs(rate) * 100).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}%`;

/** One line describing the adjustments in force, such as "Default interest +2% from 2026-10-15 (paid in kind)". */
export function describeAdjustments(applying: readonly RateAdjustment[]): string {
  return applying.map((item) => {
    const parts = [`${item.label || ADJUSTMENT_REASON_LABELS[item.reason]} ${pct(item.rate)} from ${item.from}`];
    if (item.appliesTo === 'OVERDUE') parts.push('on overdue interest');
    if (item.inKind) parts.push('paid in kind');
    if (item.pays === 'ON_DEMAND') parts.push('paid on demand');
    return parts.length > 1 ? `${parts[0]} (${parts.slice(1).join(', ')})` : parts[0];
  }).join('; ');
}
