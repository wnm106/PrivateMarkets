/**
 * An approved cash rec pair as a ledger event (docs/CASH_POSTING.md). A pair joins one bank transaction to
 * the position cash flows it settled; approved, it becomes one CASH_SETTLED event on the fund's book, dated
 * the bank's day, carrying what the bank paid and what each flow expected, each signed as cash into the book.
 * The ledger posts it only where the client's cash waits for the bank. Pure.
 */

import { cashTypeKey, settlementAmount } from '../cash-rec';
import { CASH_MATCH_SOURCE } from './ledger';
import { money } from './money';
import type { CashFlowFact } from './cash-events';
import type { AccountingEvent, CashSettlement } from './types';

/** An approved pair as read from the entity model, as of the run's day and Known. */
export interface CashMatchFact {
  id: string;
  code: string;
  bookId: string;
  bankTxnId: string;
  bankCode: string;
  bankDate: string;
  /** Signed as the bank shows it: money in positive. */
  bankAmount: number;
  flowIds: string[];
  currency: string;
}

export interface SkippedMatch {
  id: string;
  code: string;
  reason: string;
}

export const settledEventId = (matchId: string) => `match:${matchId}`;

export function settledEvents(
  matches: readonly CashMatchFact[],
  flows: readonly CashFlowFact[],
  typeCode: string,
): { events: AccountingEvent[]; skipped: SkippedMatch[] } {
  const byId = new Map(flows.map((flow) => [flow.id, flow]));
  const events: AccountingEvent[] = [];
  const skipped: SkippedMatch[] = [];
  for (const match of matches) {
    const skip = (reason: string) => skipped.push({ id: match.id, code: match.code, reason });
    if (!match.bankDate) { skip('The bank transaction has no date.'); continue; }
    if (!Number.isFinite(match.bankAmount)) { skip('The bank transaction has no amount.'); continue; }
    if (!match.flowIds.length) { skip('The pair has no cash flows.'); continue; }
    const paired: CashSettlement['flows'] = [];
    let missing = 0;
    for (const id of match.flowIds) {
      const flow = byId.get(id);
      const cash = flow ? settlementAmount(cashTypeKey(flow.type || ''), flow.amount) : null;
      if (!flow || cash == null) { missing += 1; continue; }
      paired.push({ id, positionId: flow.positionId, amount: money(cash), date: flow.date });
    }
    if (missing) {
      skip(`${missing} of its ${match.flowIds.length} cash flows are not cash this book takes (before the books start, not paid, or not cash).`);
      continue;
    }
    const expected = money(paired.reduce((sum, flow) => sum + flow.amount, 0));
    const earliestFlow = paired.map((flow) => flow.date).sort()[0];
    events.push({
      id: settledEventId(match.id),
      typeCode,
      bookId: match.bookId,
      positionId: '',
      effectiveDate: match.bankDate,
      settleDate: match.bankDate,
      amount: money(Math.abs(match.bankAmount)),
      face: null,
      currency: match.currency,
      settlement: { bank: money(match.bankAmount), expected, earliestFlow, flows: paired },
      source: { kind: CASH_MATCH_SOURCE, id: match.id, label: `Cash rec pair ${match.bankCode}` },
    });
  }
  return { events, skipped };
}

/** A pair's settlement as kept in an event's detail, read back. */
export function settlementFromDetail(detail: Record<string, unknown> | null | undefined): CashSettlement | null {
  const value = detail?.settlement as Partial<CashSettlement> | undefined;
  if (!value || typeof value.bank !== 'number' || typeof value.expected !== 'number' || !Array.isArray(value.flows)) return null;
  return {
    bank: value.bank,
    expected: value.expected,
    earliestFlow: String(value.earliestFlow || ''),
    flows: value.flows.map((flow) => ({ id: String(flow.id), positionId: String(flow.positionId || ''), amount: Number(flow.amount), date: String(flow.date || '') })),
  };
}
