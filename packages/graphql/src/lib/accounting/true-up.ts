/**
 * Interest received against interest accrued, payment by payment: what each payment period accrued in
 * cash (its interest periods paid together, with any rate adjustment paid with them), what was received
 * for it, and the difference. A principal change dated back into a period already paid (a backdated
 * paydown, a correction) moves what it accrued but not what was paid: the difference is owed back, or
 * netted against the next payment, or still due. Pure.
 *
 * A receipt belongs to the payment period that had ended before it came in: on or after that period's
 * end and before the next one's. One before the first period's end belongs to the first. Accrued
 * interest bought or sold on a bond trade (within) belongs to the period its settle date is in: bought
 * counts against what the coupon pays (negative), sold as received. Interest
 * owed only on demand and default interest on overdue amounts are left out of what is due.
 *
 * What a receipt pays beyond its own payment first pays earlier payments that are due and still short,
 * oldest first (arrears caught up); only what is left is owed back. A payment period with no rate on
 * file accrues nothing, so what was received for it is not set against it: it says No rate on file.
 * A payment that began before the books neither gives nor takes.
 *
 * Interest written off, and interest reversed when the position went on non-accrual, settle what is
 * still owed without cash: each settles the oldest payments accrued before its day that are still short,
 * and what is left of it goes to the latest of them. A payment settled that way is Written off or
 * Reversed rather than Short or Unpaid.
 */

import { money } from './money';
import type { AccrualSegment } from './types';

const text = (amount: number) => amount.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export type TrueUpStatus = 'SETTLED' | 'OWED_BACK' | 'SHORT' | 'UNPAID' | 'NOT_DUE' | 'PART_PERIOD' | 'NO_RATE' | 'WRITTEN_OFF' | 'REVERSED';

export const TRUE_UP_LABELS: Record<TrueUpStatus, string> = {
  SETTLED: 'Settled', OWED_BACK: 'Owed back', SHORT: 'Short', UNPAID: 'Unpaid', NOT_DUE: 'Not yet due', PART_PERIOD: 'Began before the books', NO_RATE: 'No rate on file',
  WRITTEN_OFF: 'Written off', REVERSED: 'Reversed on non-accrual',
};

/** What settles interest owed without cash: a write-off, or the reversal made when the position went on non-accrual. */
export type SettlementKind = 'WRITE_OFF' | 'REVERSED';

export interface InterestTrueUp {
  positionId: string;
  /** The payment period's first day in the books, and its end (excluded). */
  from: string;
  paymentEnd: string;
  payDate: string;
  /** Cash interest accrued for the payment, on the principal as the books now have it. */
  accrued: number;
  received: number;
  /** Interest owed that was written off, and reversed on non-accrual, against this payment. */
  writtenOff?: number;
  reversed?: number;
  /** Received, written off and reversed less accrued: above zero is owed back (or netted against the next payment), below is still owed. */
  difference: number;
  status: TrueUpStatus;
  /** The days the receipts came in. */
  receivedOn: string[];
  /** When part of a later receipt paid this payment, or part of this one paid an earlier payment: what moved and where. */
  note?: string;
}

export interface TrueUpInput {
  segments: readonly AccrualSegment[];
  receipts: ReadonlyArray<{ positionId: string; date: string; amount: number; within?: boolean }>;
  /** Interest owed settled without cash: written off, or reversed on going on non-accrual, on a day. */
  settlements?: ReadonlyArray<{ positionId: string; date: string; amount: number; kind: SettlementKind }>;
  /** The books' first and last day. */
  from: string;
  through: string;
  /** The first day of the interest periods paid with a payment, so one that began before the books is said. */
  groupStartOf?: (positionId: string, paymentEnd: string) => string | null;
}

export function interestTrueUps(input: TrueUpInput): InterestTrueUp[] {
  const groups = new Map<string, InterestTrueUp>();
  const noRate = new Set<string>();
  for (const segment of input.segments) {
    if (!segment.payDate || !segment.paymentEnd || segment.adjustment?.appliesTo === 'OVERDUE') continue;
    const key = `${segment.positionId}|${segment.paymentEnd}`;
    const group = groups.get(key) || {
      positionId: segment.positionId, from: segment.startsOn, paymentEnd: segment.paymentEnd, payDate: segment.payDate,
      accrued: 0, received: 0, difference: 0, status: 'SETTLED' as TrueUpStatus, receivedOn: [],
    };
    if (segment.startsOn < group.from) group.from = segment.startsOn;
    if (segment.allInRate == null) noRate.add(key);
    group.accrued = money(group.accrued + segment.cash - (segment.adjustment?.onDemand || 0));
    groups.set(key, group);
  }
  const byPosition = new Map<string, InterestTrueUp[]>();
  for (const group of groups.values()) byPosition.set(group.positionId, [...(byPosition.get(group.positionId) || []), group]);
  for (const [positionId, list] of byPosition) {
    list.sort((a, b) => a.paymentEnd.localeCompare(b.paymentEnd));
    for (const receipt of input.receipts) {
      if (receipt.positionId !== positionId || (receipt.within ? receipt.amount === 0 : receipt.amount <= 0)) continue;
      const index = receipt.within
        ? list.findIndex((group) => receipt.date < group.paymentEnd)
        : list.findIndex((group, at) => receipt.date >= group.paymentEnd && (at === list.length - 1 || receipt.date < list[at + 1].paymentEnd));
      const group = index >= 0 ? list[index] : !receipt.within && receipt.date < list[0].paymentEnd ? list[0] : null;
      if (!group) continue;
      group.received = money(group.received + receipt.amount);
      if (!group.receivedOn.includes(receipt.date)) group.receivedOn.push(receipt.date);
    }
    const kindOf = (group: InterestTrueUp): TrueUpStatus | null => {
      const start = input.groupStartOf?.(positionId, group.paymentEnd) || group.from;
      return noRate.has(`${positionId}|${group.paymentEnd}`) ? 'NO_RATE' : start < input.from ? 'PART_PERIOD' : group.payDate > input.through ? 'NOT_DUE' : null;
    };
    const set = list.map((group) => ({ group, fixed: kindOf(group) }));
    // An excess pays earlier due payments still short, oldest first.
    set.forEach(({ group, fixed }, at) => {
      if (fixed) return;
      for (const earlier of set.slice(0, at)) {
        const excess = money(group.received - group.accrued);
        if (excess < 0.01) break;
        const short = money(earlier.group.accrued - earlier.group.received);
        if (earlier.fixed || short < 0.01) continue;
        const moved = Math.min(excess, short);
        group.received = money(group.received - moved);
        earlier.group.received = money(earlier.group.received + moved);
        group.note = [group.note, `${text(moved)} paid the payment due ${earlier.group.payDate}.`].filter(Boolean).join(' ');
        earlier.group.note = [earlier.group.note, `${text(moved)} came from the receipt for the payment due ${group.payDate}.`].filter(Boolean).join(' ');
        for (const day of group.receivedOn) if (!earlier.group.receivedOn.includes(day)) earlier.group.receivedOn.push(day);
      }
    });
    // Written off and reversed: the oldest payments accrued before the day and still short first.
    const settledBy = new Map<InterestTrueUp, { writtenOff: number; reversed: number }>();
    const owing = (group: InterestTrueUp) => {
      const settled = settledBy.get(group);
      return money(group.accrued - group.received - (settled ? settled.writtenOff + settled.reversed : 0));
    };
    const settlements = (input.settlements || []).filter((item) => item.positionId === positionId && item.amount > 0).sort((a, b) => a.date.localeCompare(b.date));
    for (const item of settlements) {
      const before = set.filter(({ group }) => group.from < item.date && !noRate.has(`${positionId}|${group.paymentEnd}`));
      if (!before.length) continue;
      let left = item.amount;
      const take = (group: InterestTrueUp, amount: number) => {
        const held = settledBy.get(group) || { writtenOff: 0, reversed: 0 };
        if (item.kind === 'WRITE_OFF') held.writtenOff = money(held.writtenOff + amount);
        else held.reversed = money(held.reversed + amount);
        settledBy.set(group, held);
        group.note = [group.note, `${text(amount)} ${item.kind === 'WRITE_OFF' ? 'written off' : 'reversed on non-accrual'} on ${item.date}.`].filter(Boolean).join(' ');
        left = money(left - amount);
      };
      for (const { group } of before) {
        if (left < 0.01) break;
        const short = owing(group);
        if (short >= 0.01) take(group, Math.min(left, short));
      }
      if (left >= 0.01) take(before[before.length - 1].group, left);
    }
    for (const { group, fixed } of set) {
      const settled = settledBy.get(group);
      if (settled?.writtenOff) group.writtenOff = settled.writtenOff;
      if (settled?.reversed) group.reversed = settled.reversed;
      const without = money(settled ? settled.writtenOff + settled.reversed : 0);
      group.difference = money(group.received + without - group.accrued);
      const settledStatus: TrueUpStatus | null = without >= 0.01 && group.difference > -0.01
        ? ((settled!.writtenOff >= settled!.reversed) ? 'WRITTEN_OFF' : 'REVERSED')
        : null;
      group.status = settledStatus
        || fixed
        || (Math.abs(group.difference) < 0.01 ? 'SETTLED' : group.difference > 0 ? 'OWED_BACK' : group.received === 0 && !without ? 'UNPAID' : 'SHORT');
    }
  }
  return [...groups.values()].sort((a, b) => a.positionId.localeCompare(b.positionId) || a.paymentEnd.localeCompare(b.paymentEnd));
}
