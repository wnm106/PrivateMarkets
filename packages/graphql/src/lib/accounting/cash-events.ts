/**
 * Events from what is already on file: each position cash flow becomes one
 * event, by the event type that lists its cash flow type, and a book's
 * coverage start becomes an opening balance for each position. Pure.
 */

import { cashTypeKey, settlementAmount } from '../cash-rec';
import { money } from './money';
import type { AccountingEvent, EventEffect, EventType } from './types';

export interface CashFlowFact {
  id: string;
  code: string;
  positionId: string;
  bookId: string;
  date: string;
  type: string;
  amount: number;
  currency: string;
  /** A trade's settle date, when the cash flow gives one (CASHFLOW_SETTLE_DATE); its date is then the trade date. */
  settleDate?: string | null;
  /** Face (par) traded, for a purchase or sale (CASHFLOW_FACE_AMOUNT). */
  face?: number | null;
  /** Accrued interest bought or sold with a bond trade, or moved with a carry (CASHFLOW_ACCRUED_INTEREST). */
  accruedInterest?: number | null;
  /** A carry in: the out cash flow it takes its lots from (CASHFLOW_CARRY), and the share of them (CASHFLOW_CARRY_SHARE). */
  carryFrom?: string | null;
  carryShare?: number | null;
  /** Proceeds of a sale held in escrow or deferred, beside the cash received (CASHFLOW_DEFERRED_PROCEEDS). */
  deferredProceeds?: number | null;
}

/**
 * Effects an event may have with no cash: shares that change with no cost, a holding written off for
 * nothing, and a carry (a conversion or a cashless exercise moves what the lots already hold).
 */
export const CASHLESS_EFFECTS: ReadonlySet<EventEffect> = new Set<EventEffect>(['SPLIT', 'REVERSE_SPLIT', 'WRITE_OFF', 'CARRY_OUT', 'CARRY_IN']);

export interface SkippedFlow {
  id: string;
  code: string;
  positionId: string;
  type: string;
  reason: string;
}

/** The event type each cash flow type makes, from the event types' own lists. */
export function typeForCashFlow(eventTypes: readonly EventType[]): Map<string, EventType> {
  const out = new Map<string, EventType>();
  for (const type of eventTypes) for (const flow of type.cashflowTypes) out.set(cashTypeKey(flow), type);
  return out;
}

/** The event a cash flow becomes is keyed by its id. */
export const carryEventId = (flowId: string) => `cf:${flowId}`;

export function eventsFromCashFlows(flows: readonly CashFlowFact[], eventTypes: readonly EventType[]): { events: AccountingEvent[]; skipped: SkippedFlow[] } {
  const byFlow = typeForCashFlow(eventTypes);
  const events: AccountingEvent[] = [];
  const skipped: SkippedFlow[] = [];
  for (const flow of flows) {
    const key = cashTypeKey(flow.type || '');
    const type = byFlow.get(key);
    const skip = (reason: string) => skipped.push({ id: flow.id, code: flow.code, positionId: flow.positionId, type: flow.type, reason });
    if (!flow.date) { skip('No cash flow date.'); continue; }
    // A split moves shares and a write-off may bring nothing: neither needs an amount.
    const cashless = Boolean(type) && CASHLESS_EFFECTS.has(type!.effect);
    if (!cashless && (!Number.isFinite(flow.amount) || flow.amount === 0)) { skip('No amount.'); continue; }
    if (!type) {
      skip(settlementAmount(key, flow.amount) == null
        ? 'A valuation or roll-forward figure, not a cash event.'
        : `No event type takes cash flow type ${flow.type || '(blank)'}.`);
      continue;
    }
    events.push({
      id: `cf:${flow.id}`,
      typeCode: type.code,
      bookId: flow.bookId,
      positionId: flow.positionId,
      effectiveDate: flow.date,
      settleDate: flow.settleDate && flow.settleDate >= flow.date ? flow.settleDate : flow.date,
      ...(flow.settleDate ? { settleGiven: true } : {}),
      amount: Number.isFinite(flow.amount) ? money(Math.abs(flow.amount)) : 0,
      face: flow.face != null && Number.isFinite(flow.face) && flow.face !== 0 ? money(Math.abs(flow.face)) : null,
      ...(flow.accruedInterest != null && Number.isFinite(flow.accruedInterest) ? { accruedInterest: money(Math.abs(flow.accruedInterest)) } : {}),
      ...(flow.carryFrom ? { carryFrom: carryEventId(flow.carryFrom) } : {}),
      ...(flow.carryShare != null && Number.isFinite(flow.carryShare) && flow.carryShare > 0 ? { carryShare: flow.carryShare } : {}),
      ...(flow.deferredProceeds != null && Number.isFinite(flow.deferredProceeds) && flow.deferredProceeds !== 0 ? { deferredProceeds: money(Math.abs(flow.deferredProceeds)) } : {}),
      currency: flow.currency || 'USD',
      source: { kind: 'POSITION_CASHFLOW', id: flow.id, label: flow.code },
    });
  }
  return { events, skipped };
}

export interface OpeningFact {
  positionId: string;
  bookId: string;
  /** The day before coverage starts: the balances are as of the end of it. */
  date: string;
  face: number | null;
  cost: number | null;
  currency: string;
  /** Interest accrued and not received at the end of the day, as on file. */
  accrued?: number | null;
  /** Fair value at the end of the day, as on file. */
  marketValue?: number | null;
}

/** A position's fair value from a day on, as on file. */
export interface MarkFact {
  positionId: string;
  bookId: string;
  date: string;
  amount: number;
  currency: string;
}

/** Each mark becomes an event; a basis that marks posts the change in unrealized. */
export function markEvents(facts: readonly MarkFact[], markType: string): AccountingEvent[] {
  return facts
    .filter((fact) => Number.isFinite(fact.amount) && fact.amount >= 0)
    .map((fact) => ({
      id: `mark:${fact.bookId}:${fact.positionId}:${fact.date}`,
      typeCode: markType,
      bookId: fact.bookId,
      positionId: fact.positionId,
      effectiveDate: fact.date,
      settleDate: fact.date,
      amount: money(fact.amount),
      face: null,
      currency: fact.currency || 'USD',
      source: { kind: 'POSITION_MARK', id: fact.positionId, label: `Mark on ${fact.date}` },
    }));
}

/** What the opening brings in beside cost: accrued interest and the mark, each its own event. */
export function openingExtras(facts: readonly OpeningFact[], types: { accrued: string; mark: string }): AccountingEvent[] {
  const out: AccountingEvent[] = [];
  for (const fact of facts) {
    const held = (fact.cost != null && fact.cost > 0) || (fact.face != null && fact.face > 0);
    if (!held) continue;
    const base = { bookId: fact.bookId, positionId: fact.positionId, effectiveDate: fact.date, settleDate: fact.date, face: null, currency: fact.currency || 'USD' };
    if (fact.accrued != null && fact.accrued > 0) {
      out.push({ ...base, id: `openaccrued:${fact.bookId}:${fact.positionId}`, typeCode: types.accrued, amount: money(fact.accrued), source: { kind: 'OPENING_BALANCE', id: fact.positionId, label: 'Opening accrued interest' } });
    }
    if (fact.marketValue != null && fact.marketValue >= 0) {
      out.push({ ...base, id: `openmark:${fact.bookId}:${fact.positionId}`, typeCode: types.mark, amount: money(fact.marketValue), source: { kind: 'OPENING_BALANCE', id: fact.positionId, label: 'Opening mark' } });
    }
  }
  return out;
}

/** An opening balance for each position held when a book's coverage starts. */
export function openingEvents(facts: readonly OpeningFact[], openingType: string): AccountingEvent[] {
  return facts
    .filter((fact) => (fact.cost != null && fact.cost > 0) || (fact.face != null && fact.face > 0))
    .map((fact) => ({
      id: `open:${fact.bookId}:${fact.positionId}`,
      typeCode: openingType,
      bookId: fact.bookId,
      positionId: fact.positionId,
      effectiveDate: fact.date,
      settleDate: fact.date,
      amount: money(fact.cost != null && fact.cost > 0 ? fact.cost : fact.face || 0),
      face: fact.face != null && fact.face > 0 ? money(fact.face) : null,
      currency: fact.currency || 'USD',
      source: { kind: 'OPENING_BALANCE', id: fact.positionId, label: 'Opening balance' },
    }));
}

/**
 * A credit facility's settled movements: draws, repayments and interest or fees paid, as the event types that
 * list FACILITY_<kind> make them. The position is the facility.
 */
export function facilityEvents(moves: readonly CashFlowFact[], eventTypes: readonly EventType[]): { events: AccountingEvent[]; skipped: SkippedFlow[] } {
  const made = eventsFromCashFlows(moves, eventTypes);
  return {
    events: made.events.map((event) => ({ ...event, id: `fac:${event.source.id}`, source: { ...event.source, kind: 'FACILITY_DRAW' } })),
    skipped: made.skipped,
  };
}

export interface BorrowingOpeningFact {
  facilityId: string;
  bookId: string;
  /** The day before the books start: drawn at the end of it. */
  date: string;
  amount: number;
  basis: string;
  currency?: string;
}

/** What was drawn on each facility when the books start. */
export function borrowingOpenings(facts: readonly BorrowingOpeningFact[], openingType: string): AccountingEvent[] {
  return facts.filter((fact) => fact.amount > 0).map((fact) => ({
    id: `openborrow:${fact.bookId}:${fact.facilityId}`,
    typeCode: openingType,
    bookId: fact.bookId,
    positionId: fact.facilityId,
    effectiveDate: fact.date,
    settleDate: fact.date,
    amount: money(fact.amount),
    face: null,
    currency: fact.currency || 'USD',
    source: { kind: 'BORROWING_OPENING', id: fact.facilityId, label: fact.basis },
  }));
}
