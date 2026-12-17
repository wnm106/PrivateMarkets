/**
 * Which choice a basis makes for a position on a date. A policy is set for the
 * client and can be narrowed to a book, a facility (the security a position
 * holds) or one position; the narrowest row in force wins (position, then
 * facility, then book, then client), and of those the latest valid-from. Pure.
 */

import type { PolicyRow } from './types';

export const POLICY_KEYS = {
  tradeRecognition: 'TRADE_RECOGNITION',
  lotRelief: 'LOT_RELIEF',
  paydownRelief: 'PAYDOWN_RELIEF',
  amortization: 'AMORTIZATION_METHOD',
  amortizationRecast: 'AMORTIZATION_RECAST',
  valuation: 'VALUATION',
} as const;

function scopeRank(row: PolicyRow): number {
  if (row.positionId) return 3;
  if (row.securityId) return 2;
  if (row.bookId) return 1;
  return 0;
}

/** The policy row in force for a position on a date: the narrowest scope, then the latest valid-from. Null when none is set. */
export function policyRow(
  rows: readonly PolicyRow[],
  basis: string,
  key: string,
  at: { bookId: string | null; positionId: string | null; securityId?: string | null; date: string },
): PolicyRow | null {
  let best: PolicyRow | null = null;
  for (const row of rows) {
    if (row.basis !== basis || row.key !== key) continue;
    if (row.validFrom > at.date) continue;
    if (row.bookId && row.bookId !== at.bookId) continue;
    if (row.positionId && row.positionId !== at.positionId) continue;
    if (row.securityId && row.securityId !== (at.securityId ?? null)) continue;
    if (!best || scopeRank(row) > scopeRank(best) || (scopeRank(row) === scopeRank(best) && row.validFrom > best.validFrom)) best = row;
  }
  return best;
}

export function policyValue(
  rows: readonly PolicyRow[],
  basis: string,
  key: string,
  at: { bookId: string; positionId: string; securityId?: string | null; date: string },
  fallback: string,
): string {
  return policyRow(rows, basis, key, at)?.value ?? fallback;
}

/** How a basis carries an investment against its value: at value, at cost written down to a lower value, or at cost. */
export type ValuationChoice = 'FAIR_VALUE' | 'LOWER_OF_COST' | 'NONE';
export const VALUATION_CHOICES: readonly ValuationChoice[] = ['FAIR_VALUE', 'LOWER_OF_COST', 'NONE'];
export const valuationChoice = (value: string | null | undefined): ValuationChoice => {
  const key = String(value || '').trim().toUpperCase() as ValuationChoice;
  return VALUATION_CHOICES.includes(key) ? key : 'FAIR_VALUE';
};
