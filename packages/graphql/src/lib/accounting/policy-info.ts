/**
 * What each accounting policy is, its choices and its default, and which choice is in force for a
 * book or a position: for the Policies tab, a lot's Relief tab and the assistant. The ledger reads the
 * same rows through policyValue, with the same defaults. Pure.
 */

import { AMORTIZATION_METHOD_INFO, AMORTIZATION_METHODS, AMORTIZATION_RECAST_INFO, AMORTIZATION_RECASTS } from './amortization';
import { RELIEF_METHOD_INFO, RELIEF_METHODS } from './lots';
import { POLICY_KEYS, VALUATION_CHOICES, policyRow } from './policies';
import type { Basis, PolicyRow } from './types';

type Choice = { label: string; description: string };

export interface PolicyInfo {
  key: string;
  label: string;
  description: string;
  /** What the ledger uses when no row is set. */
  default: string;
  choices: readonly string[];
  info: Record<string, Choice>;
  /** False when the policy does nothing on a basis of this kind. */
  appliesTo: (basis: Pick<Basis, 'kind'>) => boolean;
}

const TRADE_RECOGNITION_INFO: Record<string, Choice> = {
  TRADE_DATE: { label: 'Trade date', description: 'A purchase or sale is booked on the day it is traded.' },
  SETTLE_DATE: { label: 'Settle date', description: 'A purchase or sale is booked on the day it settles.' },
};

const VALUATION_INFO: Record<string, Choice> = {
  FAIR_VALUE: { label: 'At value', description: 'A mark moves the investment to its value: the gain or loss over amortized cost is unrealized until it is sold.' },
  LOWER_OF_COST: { label: 'Lower of cost and value', description: 'A mark below amortized cost writes the investment down to its value, and a later mark writes it back up no further than cost. A gain over cost is not booked until it is realized.' },
  NONE: { label: 'At cost', description: 'Marks post nothing: the investment stays at amortized cost and a gain or loss is booked only when it is realized.' },
};

/** In the order the Policies tab lists them. */
export const POLICY_INFO: readonly PolicyInfo[] = [
  {
    key: POLICY_KEYS.lotRelief, label: 'Lot relief on a sale', default: 'FIFO', choices: RELIEF_METHODS, info: RELIEF_METHOD_INFO,
    description: 'Which tax lots a sale comes out of, and so the cost relieved and the gain.', appliesTo: () => true,
  },
  {
    key: POLICY_KEYS.paydownRelief, label: 'Lot relief on a paydown', default: 'PRO_RATA', choices: RELIEF_METHODS, info: RELIEF_METHOD_INFO,
    description: 'Which tax lots a principal repayment or call comes out of.', appliesTo: () => true,
  },
  {
    key: POLICY_KEYS.amortization, label: 'Discount and premium amortization', default: 'EFFECTIVE_INTEREST', choices: AMORTIZATION_METHODS, info: AMORTIZATION_METHOD_INFO,
    description: "How a lot's discount or premium moves into income until amortized cost reaches face at maturity.", appliesTo: (basis) => basis.kind !== 'CASH',
  },
  {
    key: POLICY_KEYS.amortizationRecast, label: 'Amortization when cash flows change', default: 'PROSPECTIVE', choices: AMORTIZATION_RECASTS, info: AMORTIZATION_RECAST_INFO,
    description: "What effective interest does when a lot's expected cash flows change (a prepayment, a PIK, a new coupon or maturity): carry on from today, or re-solve the yield from the day the lot was bought and book the catch-up.", appliesTo: (basis) => basis.kind !== 'CASH',
  },
  {
    key: POLICY_KEYS.tradeRecognition, label: 'Trade recognition', default: 'TRADE_DATE', choices: ['TRADE_DATE', 'SETTLE_DATE'], info: TRADE_RECOGNITION_INFO,
    description: 'The day purchases and sales are booked. A cash basis always books on the cash day.', appliesTo: (basis) => basis.kind !== 'CASH',
  },
  {
    key: POLICY_KEYS.valuation, label: 'Carrying investments at value', default: 'FAIR_VALUE', choices: VALUATION_CHOICES, info: VALUATION_INFO,
    description: 'What a mark does to the books: carry the investment at its value, write it down when value is below cost, or leave it at cost. A cash basis never books marks.', appliesTo: (basis) => basis.kind !== 'CASH',
  },
];

export const policyInfo = (key: string) => POLICY_INFO.find((item) => item.key === key) || null;
export const choiceLabel = (key: string, value: string) => policyInfo(key)?.info[value]?.label || value;

export type PolicyScope = 'Default' | 'Client' | 'Book' | 'Facility' | 'Position';
export const scopeOf = (row: Pick<PolicyRow, 'bookId' | 'positionId' | 'securityId'> | null): PolicyScope => (!row ? 'Default' : row.positionId ? 'Position' : row.securityId ? 'Facility' : row.bookId ? 'Book' : 'Client');

export interface PolicyInForce {
  key: string;
  policy: string;
  value: string;
  choice: string;
  description: string;
  /** Where the choice is set: the default, the client, the book, the facility or the position. */
  scope: PolicyScope;
  validFrom: string | null;
  applies: boolean;
}

/** Each policy's choice in force for a book (and a position, if given) on a basis on a day. */
export function policiesInForce(
  rows: readonly PolicyRow[],
  basis: Pick<Basis, 'code' | 'kind'>,
  at: { bookId: string | null; positionId: string | null; securityId?: string | null; date: string },
): PolicyInForce[] {
  return POLICY_INFO.map((item) => {
    const row = policyRow(rows, basis.code, item.key, at);
    const value = row?.value || item.default;
    return {
      key: item.key, policy: item.label, value, choice: item.info[value]?.label || value, description: item.info[value]?.description || '',
      scope: scopeOf(row), validFrom: row?.validFrom || null, applies: item.appliesTo(basis),
    };
  });
}
