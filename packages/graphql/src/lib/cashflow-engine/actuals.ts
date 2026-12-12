/**
 * What actually happened on a deal, for the months before the As Of date: the cash flows recorded on
 * our positions (POSITION_CASHFLOW), read as of As Of and Known, set against what the projection
 * expected. Cash flow types are read by the accounting engine's own event types, so a type means the
 * same here as in the books, and what was received is set against what was due by the accounting
 * true-up, not a second copy of it. The ledger is not read. Pure.
 */

import { settlementAmount } from '../cash-rec';
import { typeForCashFlow } from '../accounting/cash-events';
import { STANDARD_EVENT_TYPES } from '../accounting/standard-setup';
import { interestTrueUps, TRUE_UP_LABELS, type InterestTrueUp, type TrueUpStatus } from '../accounting/true-up';
import type { AccrualSegment } from '../accounting/types';
import { monthKey } from './dates';
import type { Projection } from './project';

/** One cash flow on file for one of our positions in a tranche. */
export interface RecordedFlow {
  id: string;
  name: string;
  /** The tranche the position is in. */
  partKey: string;
  positionId: string;
  date: string;
  type: string;
  /** As on file (AMOUNT). */
  amount: number;
  /** Face traded, for a purchase or sale (CASHFLOW_FACE_AMOUNT). */
  face?: number | null;
}

/** How the roll-forward reads a cash flow: principal in or out, interest or fees received, PIK, other cash, or nothing. */
export type RecordedKind = 'DRAW' | 'REPAY' | 'INTEREST' | 'FEE' | 'PIK' | 'OTHER_CASH' | 'NONE';

const BY_TYPE = typeForCashFlow(STANDARD_EVENT_TYPES);
const FEE_CODES = new Set(['FEE', 'COMMITMENT_FEE']);

export function recordedKind(type: string): RecordedKind {
  const event = BY_TYPE.get(type.trim().toUpperCase().replace(/[\s-]+/g, '_'));
  if (!event) return 'NONE';
  if (event.effect === 'BUY') return 'DRAW';
  if (event.effect === 'SELL' || event.effect === 'PAYDOWN') return 'REPAY';
  if (event.effect === 'PIK') return 'PIK';
  if (event.code === 'INTEREST') return 'INTEREST';
  if (FEE_CODES.has(event.code)) return 'FEE';
  return settlementAmount(type, 1) == null ? 'NONE' : 'OTHER_CASH';
}

/** Principal a flow moves: the face when one is given, else the amount. */
export function principalOf(flow: RecordedFlow): number {
  const face = flow.face != null && Number.isFinite(flow.face) && flow.face !== 0 ? flow.face : flow.amount;
  return Math.abs(face);
}

/** Cash in (positive) or out (negative), or 0 when no money moves. */
export function cashOf(flow: RecordedFlow): number {
  return settlementAmount(flow.type, flow.amount) ?? 0;
}

/** A payment the projection expected, against what was received for it. */
export interface PaymentActual {
  part: string;
  payDate: string;
  expected: number;
  received: number;
  difference: number;
  status: TrueUpStatus;
  label: string;
  receivedOn: string[];
  note?: string;
}

/**
 * Each payment due through As Of: interest and fees the projection accrued for it at our share,
 * and what our positions received for it, by the accounting true-up (a receipt pays the payment
 * period that ended before it came in; an excess first pays earlier payments still short).
 */
export function paymentActuals(
  parts: ReadonlyArray<{ key: string; projection: Projection; share: number }>,
  flows: readonly RecordedFlow[],
  input: { from: string; through: string },
): PaymentActual[] {
  const segments: AccrualSegment[] = [];
  for (const part of parts) {
    for (const period of part.projection.periods) {
      const cash = (period.cashInterest + period.fee) * part.share;
      segments.push({
        lotId: part.key, positionId: part.key, startsOn: period.start, endsOn: period.end,
        days: 0, face: period.opening * part.share, kind: period.rate.kind === 'FIXED' ? 'FIXED' : 'FLOATING',
        indexRate: null, indexFrom: null, index: null, spread: null, floor: null,
        allInRate: period.rate.allIn, pikRate: period.rate.pik, dayCount: '', yearFraction: period.yearFraction,
        cash, pik: period.pik * part.share, termsFrom: null, contractId: null, termLabel: '', note: null,
        payDate: period.payDate, paymentEnd: period.end,
      });
    }
  }
  const receipts = flows
    .filter((flow) => flow.date <= input.through && (recordedKind(flow.type) === 'INTEREST' || recordedKind(flow.type) === 'FEE'))
    .map((flow) => ({ positionId: flow.partKey, date: flow.date, amount: Math.abs(flow.amount) }));
  const trueUps: InterestTrueUp[] = interestTrueUps({ segments, receipts, from: input.from, through: input.through });
  return trueUps
    .filter((row) => row.payDate <= input.through)
    .map((row) => ({
      part: row.positionId,
      payDate: row.payDate,
      expected: row.accrued,
      received: row.received,
      difference: row.difference,
      status: row.status,
      label: TRUE_UP_LABELS[row.status],
      receivedOn: row.receivedOn,
      ...(row.note ? { note: row.note } : {}),
    }));
}

/** The worst status of several payments in one month, for one cell. */
export function worstStatus(statuses: readonly TrueUpStatus[]): TrueUpStatus | null {
  const order: TrueUpStatus[] = ['UNPAID', 'SHORT', 'NO_RATE', 'OWED_BACK', 'WRITTEN_OFF', 'REVERSED', 'PART_PERIOD', 'NOT_DUE', 'SETTLED'];
  for (const status of order) if (statuses.includes(status)) return status;
  return null;
}

/** The flows of a month, by kind. */
export function monthFlows(flows: readonly RecordedFlow[], key: string, partKeys: ReadonlySet<string>): RecordedFlow[] {
  return flows.filter((flow) => partKeys.has(flow.partKey) && monthKey(flow.date) === key && recordedKind(flow.type) !== 'NONE');
}

export { TRUE_UP_LABELS, type TrueUpStatus };
