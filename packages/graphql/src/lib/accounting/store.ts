/**
 * What the ledger is run on, read from the entity model: a book's positions
 * over the time it is accounted for, their cash flows, and each position's par
 * and cost the day before accounting starts. Reads only; the shared readers in
 * fund-surface.ts and performance-store.ts do the bitemporal work.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { normalCurrency, type Curve } from '../cashflow-engine';
import { loadFacilityContracts, loadSecurityTermRecords } from '../cashflow-engine-store';
import { FACILITY_TERM_ATTRIBUTES, type FacilityRecords } from './borrowings';
import { inForce, linkHistory, links, loadEntityStates, numeric, read, text, valuesFor, type Def, type Rel, type ValueRow } from '../fund-surface';
import { loadFxQuotes } from '../fx-quotes';
import type { FxQuote } from './fx';
import type { NonAccrualPeriod, PositionTermRecords } from './accruals';
import type { CashFlowFact, MarkFact, OpeningFact } from './cash-events';
import type { CashMatchFact } from './cash-settled';
import type { CommitmentRecords } from './commitments';
import { dayBefore } from './days';

const CODES = [
  'CASHFLOW_DATE', 'CASHFLOW_TYPE', 'AMOUNT', 'CURRENCY', 'PAYMENT_STATUS', 'CASHFLOW_SETTLE_DATE', 'CASHFLOW_FACE_AMOUNT', 'CASHFLOW_ACCRUED_INTEREST', 'CASHFLOW_CARRY_SHARE', 'CASHFLOW_DEFERRED_PROCEEDS',
  'FUNDED_PAR_AMOUNT', 'POSITION_COST', 'COST_BASIS', 'POSITION_CURRENCY',
  'MARKET_VALUE', 'ACCRUED_CASH_INTEREST_AMOUNT', 'POSITION_COUPON', 'IS_NON_ACCRUAL', 'MATURITY_DATE', 'UNFUNDED_COMMITMENT_AMOUNT', 'POSITION_AAL_PIECE',
  'FUND_BASE_CURRENCY',
  'MATCH_STATUS', 'BANK_TXN_DATE', 'BANK_TXN_AMOUNT',
  ...FACILITY_TERM_ATTRIBUTES, 'FACDRAW_DATE', 'FACDRAW_KIND', 'FACDRAW_AMOUNT', 'FACDRAW_STATUS',
] as const;

/** The book currency when the book names none. */
export const DEFAULT_BOOK_CURRENCY = 'USD';

/** A position's security can be linked either way round. */
const SECURITY_LINK = 'POSITION_SECURITY';

/** A position belongs to a book by this link, read both ways (some books link it the other way). */
const BOOK_LINK = 'POSITION_FUND';
const FLOW_LINK = 'POSITION_CASHFLOW';
/** A carry in names the carry out it takes its lots from: the out cash flow is the parent, the in the child. */
export const CARRY_LINK = 'CASHFLOW_CARRY';
/** A credit facility the book borrows on, read both ways; its movements; and the loans pledged to it. */
const FACILITY_LINK = 'FACILITY_FUND';
const MOVEMENT_LINK = 'FACDRAW_FACILITY';
const PLEDGE_LINK = 'POSITION_PLEDGED_FACILITY';
/** A facility movement's kind, as the event types' cash flow lists name it: FACILITY_DRAW, FACILITY_REPAYMENT and so on. */
export const facilityMoveType = (kind: string) => `FACILITY_${kind.trim().toUpperCase()}`;
/** Movements not settled yet are left out. */
const NOT_SETTLED = new Set(['PROPOSED', 'NOTICED']);

/** Cash a cash ledger does not take yet: due but not paid. */
const NOT_PAID = new Set(['EXPECTED', 'PROJECTED', 'SCHEDULED', 'FORECAST', 'PENDING']);
/** A transaction rolled back: its status says so from its own date, so the books as known before still have it. */
export const ROLLED_BACK_STATUS = 'REVERSED';
const ROLLED_BACK = new Set([ROLLED_BACK_STATUS, 'CANCELLED']);

export interface BookFacts {
  book: { id: string; code: string; name: string; clientId: string | null };
  positions: Array<{ id: string; code: string; name: string }>;
  flows: CashFlowFact[];
  openings: OpeningFact[];
  /** Cash flows left out before they reach the engine, and why. */
  notTaken: Array<{ id: string; code: string; positionId: string; type: string; reason: string }>;
  /** Each position's fair value on each day it changed, from the day accounting starts. */
  marks: MarkFact[];
  /** What each position accrues on, read from its facility's contracts, its security and its coupon. */
  terms: PositionTermRecords[];
  /** What each position may still draw: the unfunded commitment on file at the opening and now, and its facility's contracts. */
  commitments: CommitmentRecords[];
  curves: Curve[];
  /** The currency the books are kept in: the fund's base currency, else USD. */
  bookCurrency: string;
  /** Each position's currency: its own, else its security's, else the book's. */
  currencies: Record<string, string>;
  /** Spot quotes on file, read only when something is in another currency than the book's. */
  fxQuotes: FxQuote[];
  /** The credit facilities the book borrows on: their terms on file and their own contracts. */
  facilities: FacilityRecords[];
  /** Each facility's settled movements in the books' window, as cash flows of type FACILITY_<kind>; the position is the facility. */
  facilityMoves: CashFlowFact[];
  /** What was drawn on each facility when the books start: drawn on file now less the movements since, else the movements before. */
  borrowingOpenings: Array<{ facilityId: string; bookId: string; date: string; amount: number; basis: string }>;
  /** The positions pledged to each facility, by facility id. */
  pledged: Record<string, string[]>;
  /** Approved cash rec pairs on the book's cash flows, as of the run's day and Known (docs/CASH_POSTING.md). */
  cashMatches?: CashMatchFact[];
}

/** A cash rec pair names its bank transaction and its cash flows by these links (20261105190000_cash_reconciliation). */
const MATCH_FLOW_LINK = 'MATCH_CASHFLOW';
const MATCH_BANK_LINK = 'MATCH_BANK_TXN';
const APPROVED = 'APPROVED';

/**
 * The approved pairs that take any of the book's cash flows: each one's bank transaction (date and amount) and
 * every cash flow it pairs, as of a day and Known. A pair approved later than Known, or unmatched (Rejected)
 * by the day, is not there.
 */
export async function loadCashMatches(
  supabase: SupabaseClient,
  bookId: string,
  flowIds: string[],
  defs: Map<string, Def>,
  today: string,
  knowledge: string,
  currency: string,
): Promise<CashMatchFact[]> {
  if (!flowIds.length || !defs.get('MATCH_STATUS')) return [];
  const toFlows = await links(supabase, MATCH_FLOW_LINK, 'child_entity_id', flowIds, today, knowledge);
  const matchIds = [...new Set(toFlows.map((row) => row.parent_entity_id))];
  if (!matchIds.length) return [];
  const [matchRows, allFlows, banks] = await Promise.all([
    loadEntityStates(supabase, matchIds),
    links(supabase, MATCH_FLOW_LINK, 'parent_entity_id', matchIds, today, knowledge),
    links(supabase, MATCH_BANK_LINK, 'parent_entity_id', matchIds, today, knowledge),
  ]);
  const bankOf = new Map(banks.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const bankIds = [...new Set(bankOf.values())];
  const [values, bankRows] = await Promise.all([
    valuesFor(supabase, [...matchIds, ...bankIds], defs, today, knowledge),
    loadEntityStates(supabase, bankIds),
  ]);
  const bankCode = new Map(bankRows.map((row) => [row.id, row.entity_code]));
  const value = (id: string, code: string) => read(values, id, defs.get(code));
  const out: CashMatchFact[] = [];
  for (const row of matchRows) {
    if (row.is_active === false) continue;
    if (text(value(row.id, 'MATCH_STATUS')).toUpperCase() !== APPROVED) continue;
    const bankTxnId = bankOf.get(row.id);
    if (!bankTxnId) continue;
    out.push({
      id: row.id,
      code: row.entity_code,
      bookId,
      bankTxnId,
      bankCode: bankCode.get(bankTxnId) || row.entity_code,
      bankDate: text(value(bankTxnId, 'BANK_TXN_DATE')).slice(0, 10),
      bankAmount: numeric(value(bankTxnId, 'BANK_TXN_AMOUNT')) ?? Number.NaN,
      flowIds: allFlows.filter((link) => link.parent_entity_id === row.id).map((link) => link.child_entity_id),
      currency,
    });
  }
  return out;
}

/** Month ends from a day to another, and the last day: the dates marks are read at. */
export function markReadDates(from: string, to: string): string[] {
  const out: string[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  for (;;) {
    const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    if (last >= to) break;
    if (last >= from) out.push(last);
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  out.push(to);
  return out;
}

/** Whether a link was in force at any time from `from` to `to`, as known now. */
export function heldBetween(row: Rel, from: string, to: string, knowledge: string): boolean {
  const validFrom = String(row.valid_from || '0000-01-01').slice(0, 10);
  const validTo = String(row.valid_to || '9999-12-31').slice(0, 10);
  const start = validFrom > from ? validFrom : from;
  const end = validTo < to ? validTo : to;
  return start <= end && inForce(row, start, knowledge);
}

/** A flag's stretches as read (each from its first day, on or off) as the periods it is on: to the day it went off (excluded), null while on. Pure. */
export function flagPeriods(stretches: ReadonlyArray<{ from: string; on: boolean }>): NonAccrualPeriod[] {
  const byDay = new Map<string, boolean>();
  for (const stretch of [...stretches].sort((a, b) => a.from.localeCompare(b.from))) byDay.set(stretch.from, stretch.on);
  const out: NonAccrualPeriod[] = [];
  let open: NonAccrualPeriod | null = null;
  for (const [day, on] of byDay) {
    if (on && !open) {
      open = { from: day, to: null };
      out.push(open);
    } else if (!on && open) {
      open.to = day;
      open = null;
    }
  }
  return out;
}

/**
 * A flag's history on each record from `from` through `to`, as known at `knowledge`: the winning value
 * on `to`, then the one in force the day before each found value began, back to `from`. One read per
 * change, for every record still going back, so a flag that never changed is one read.
 */
async function flagHistory(supabase: SupabaseClient, ids: readonly string[], def: Def | undefined, from: string, to: string, knowledge: string): Promise<Map<string, NonAccrualPeriod[]>> {
  const out = new Map<string, NonAccrualPeriod[]>();
  if (!def || !ids.length) return out;
  const stretches = new Map<string, Array<{ from: string; on: boolean }>>();
  let pending = new Map<string, string[]>([[to, [...ids]]]);
  for (let step = 0; step < 24 && pending.size; step += 1) {
    const next = new Map<string, string[]>();
    await Promise.all([...pending.entries()].map(async ([day, list]) => {
      const values = await valuesFor(supabase, list, new Map([[def.code, def]]), day, knowledge);
      for (const id of list) {
        const row = read(values, id, def);
        if (!row) continue;
        const began = String(row.valid_from || '').slice(0, 10) || from;
        const on = text(row).toLowerCase() === 'true';
        stretches.set(id, [...(stretches.get(id) || []), { from: began > from ? began : from, on }]);
        if (began > from) {
          const before = dayBefore(began);
          next.set(before, [...(next.get(before) || []), id]);
        }
      }
    }));
    pending = next;
  }
  for (const [id, list] of stretches) {
    const periods = flagPeriods(list);
    if (periods.length) out.set(id, periods);
  }
  return out;
}

async function defsFor(supabase: SupabaseClient): Promise<Map<string, Def>> {
  const { data, error } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', [...CODES]);
  if (error) throw new Error(error.message);
  return new Map((data || []).map((row) => [row.attribute_code as string, { id: row.id as string, code: row.attribute_code as string }]));
}

/** What a book's run reads from the entity model, through a day, as known now or at an earlier instant. */
export async function loadBookFacts(supabase: SupabaseClient, bookId: string, startsOn: string, today: string, knownAt?: string | null): Promise<BookFacts> {
  const knowledge = knownAt || new Date().toISOString();
  const [book] = await loadEntityStates(supabase, [bookId]);
  if (!book) throw new Error('There is no such book.');

  const opening = dayBefore(startsOn);
  const [asChild, asParent] = await Promise.all([
    linkHistory(supabase, BOOK_LINK, 'child_entity_id', [bookId]),
    linkHistory(supabase, BOOK_LINK, 'parent_entity_id', [bookId]),
  ]);
  const held = new Set<string>();
  const heldAtOpening = new Set<string>();
  for (const [rows, other] of [[asChild, 'parent_entity_id'], [asParent, 'child_entity_id']] as const) {
    for (const row of rows) {
      const positionId = row[other];
      if (heldBetween(row, opening, today, knowledge)) held.add(positionId);
      if (inForce(row, opening, knowledge)) heldAtOpening.add(positionId);
    }
  }

  const positionIds = [...held];
  const positions = (await loadEntityStates(supabase, positionIds)).map((row) => ({ id: row.id, code: row.entity_code, name: row.entity_name }));

  const flowLinks = await links(supabase, FLOW_LINK, 'parent_entity_id', positionIds, today, knowledge);
  const positionOf = new Map(flowLinks.map((row) => [row.child_entity_id, row.parent_entity_id]));
  const flowIds = [...positionOf.keys()];
  const flowRows = await loadEntityStates(supabase, flowIds);

  const defs = await defsFor(supabase);
  const [now, before, carryLinks] = await Promise.all([
    valuesFor(supabase, [...flowIds, ...positionIds, bookId], defs, today, knowledge, { concurrency: 4 }),
    valuesFor(supabase, [...heldAtOpening], defs, opening, knowledge, { concurrency: 4 }),
    links(supabase, CARRY_LINK, 'child_entity_id', flowIds, today, knowledge),
  ]);
  const carriedFrom = new Map(carryLinks.map((row) => [row.child_entity_id, row.parent_entity_id]));
  const value = (values: Map<string, ValueRow>, id: string, code: string) => read(values, id, defs.get(code));

  // Each position's security and its interest contracts, as the cashflow engine reads them.
  const [securityDown, securityUp] = positionIds.length
    ? await Promise.all([
      links(supabase, SECURITY_LINK, 'parent_entity_id', positionIds, today, knowledge),
      links(supabase, SECURITY_LINK, 'child_entity_id', positionIds, today, knowledge),
    ])
    : [[], []];
  const securityOf = new Map<string, string>();
  for (const row of securityDown) securityOf.set(row.parent_entity_id, row.child_entity_id);
  for (const row of securityUp) if (!securityOf.has(row.child_entity_id)) securityOf.set(row.child_entity_id, row.parent_entity_id);
  const termRecords = securityOf.size
    ? await loadSecurityTermRecords(supabase, { securityIds: [...securityOf.values()], asOf: today, knowledge: knownAt })
    : { securities: new Map(), contracts: new Map(), curves: [] as Curve[] };

  // Currencies: the book's, and each position's own, else its security's, else the book's.
  const bookCurrency = normalCurrency(text(value(now, bookId, 'FUND_BASE_CURRENCY'))) || DEFAULT_BOOK_CURRENCY;
  const currencies: Record<string, string> = {};
  for (const position of positions) {
    const security = securityOf.has(position.id) ? termRecords.securities.get(securityOf.get(position.id)!) : null;
    currencies[position.id] = normalCurrency(text(value(now, position.id, 'POSITION_CURRENCY')))
      || normalCurrency(text(value(before, position.id, 'POSITION_CURRENCY')))
      || normalCurrency(security?.attributes.CURRENCY)
      || bookCurrency;
  }
  const currencyOf = (positionId: string) => currencies[positionId] || bookCurrency;

  const flows: CashFlowFact[] = [];
  const notTaken: BookFacts['notTaken'] = [];
  for (const row of flowRows) {
    if (row.is_active === false) continue;
    const positionId = positionOf.get(row.id) || '';
    const date = text(value(now, row.id, 'CASHFLOW_DATE')).slice(0, 10);
    const type = text(value(now, row.id, 'CASHFLOW_TYPE'));
    const status = text(value(now, row.id, 'PAYMENT_STATUS')).toUpperCase();
    const skip = (reason: string) => notTaken.push({ id: row.id, code: row.entity_code, positionId, type, reason });
    if (date && date < startsOn) continue; // in the opening balance
    if (date && date > today) { skip('Dated after today.'); continue; }
    if (NOT_PAID.has(status)) { skip(`Not paid yet (${status}).`); continue; }
    if (ROLLED_BACK.has(status)) { skip(`Rolled back (${status}).`); continue; }
    flows.push({
      id: row.id,
      code: row.entity_code,
      positionId,
      bookId,
      date,
      type,
      amount: numeric(value(now, row.id, 'AMOUNT')) ?? Number.NaN,
      currency: normalCurrency(text(value(now, row.id, 'CURRENCY'))) || currencyOf(positionId),
      settleDate: text(value(now, row.id, 'CASHFLOW_SETTLE_DATE')).slice(0, 10) || null,
      face: numeric(value(now, row.id, 'CASHFLOW_FACE_AMOUNT')),
      accruedInterest: numeric(value(now, row.id, 'CASHFLOW_ACCRUED_INTEREST')),
      carryFrom: carriedFrom.get(row.id) || null,
      carryShare: numeric(value(now, row.id, 'CASHFLOW_CARRY_SHARE')),
      deferredProceeds: numeric(value(now, row.id, 'CASHFLOW_DEFERRED_PROCEEDS')),
    });
  }

  const openings: OpeningFact[] = [...heldAtOpening].map((positionId) => ({
    positionId,
    bookId,
    date: opening,
    face: numeric(value(before, positionId, 'FUNDED_PAR_AMOUNT')),
    cost: numeric(value(before, positionId, 'POSITION_COST')) ?? numeric(value(before, positionId, 'COST_BASIS')),
    currency: currencyOf(positionId),
    accrued: numeric(value(before, positionId, 'ACCRUED_CASH_INTEREST_AMOUNT')),
    marketValue: numeric(value(before, positionId, 'MARKET_VALUE')),
  }));

  // Marks: the fair value in force at each month end and today. A value that took effect inside the
  // window is a mark on the day it took effect; the one in force at the opening is the opening mark.
  const markDef = defs.get('MARKET_VALUE');
  const marks: MarkFact[] = [];
  if (markDef && positionIds.length) {
    const seen = new Set<string>();
    const reads = await Promise.all(markReadDates(startsOn, today).map((date) =>
      valuesFor(supabase, positionIds, new Map([['MARKET_VALUE', markDef]]), date, knowledge)));
    for (const values of reads) {
      for (const positionId of positionIds) {
        const row = read(values, positionId, markDef);
        const amount = numeric(row);
        const date = String(row?.valid_from || '').slice(0, 10);
        if (amount == null || !date || date < startsOn || date > today) continue;
        const key = `${positionId}|${date}`;
        if (seen.has(key)) continue;
        seen.add(key);
        marks.push({ positionId, bookId, date, amount, currency: currencyOf(positionId) });
      }
    }
  }

  // Non-accrual, dated: the flag's history over the books, as known at the run's Known. A position on it
  // over all of the books keeps the undated flag.
  const nonAccrualHistory = await flagHistory(supabase, positionIds, defs.get('IS_NON_ACCRUAL'), startsOn, today, knowledge);

  // Terms: what each position accrues on.
  const terms: PositionTermRecords[] = positions.map((position) => {
    const securityId = securityOf.get(position.id) ?? null;
    const periods = nonAccrualHistory.get(position.id) || [];
    const wholeBooks = periods.length === 1 && periods[0].from <= startsOn && periods[0].to === null;
    return {
      positionId: position.id,
      name: position.name,
      startDate: opening,
      coupon: text(value(now, position.id, 'POSITION_COUPON')) || null,
      security: securityId ? termRecords.securities.get(securityId) ?? null : null,
      contracts: securityId ? termRecords.contracts.get(securityId) ?? [] : [],
      nonAccrual: wholeBooks,
      ...(periods.length && !wholeBooks ? { nonAccrualPeriods: periods } : {}),
      maturity: text(value(now, position.id, 'MATURITY_DATE')).slice(0, 10) || null,
      piece: text(value(now, position.id, 'POSITION_AAL_PIECE')) || null,
    };
  });

  const commitments: CommitmentRecords[] = terms.map((term) => ({
    positionId: term.positionId,
    openingDate: opening,
    undrawnAtOpening: heldAtOpening.has(term.positionId) ? numeric(value(before, term.positionId, 'UNFUNDED_COMMITMENT_AMOUNT')) : null,
    undrawnOnFile: numeric(value(now, term.positionId, 'UNFUNDED_COMMITMENT_AMOUNT')),
    security: term.security,
    contracts: term.contracts,
    maturity: String(term.security?.attributes.MATURITY_DATE || term.maturity || '').slice(0, 10) || null,
    // The unfunded fee reads non-accrual as it stands at the end of the books.
    nonAccrual: term.nonAccrual || Boolean(term.nonAccrualPeriods?.some((period) => period.to === null)),
  }));

  // Credit facilities the book borrows on, their movements and the loans pledged to them.
  const [facilityAsChild, facilityAsParent] = await Promise.all([
    linkHistory(supabase, FACILITY_LINK, 'child_entity_id', [bookId]),
    linkHistory(supabase, FACILITY_LINK, 'parent_entity_id', [bookId]),
  ]);
  const facilityIds = [...new Set([
    ...facilityAsChild.filter((row) => heldBetween(row, opening, today, knowledge)).map((row) => row.parent_entity_id),
    ...facilityAsParent.filter((row) => heldBetween(row, opening, today, knowledge)).map((row) => row.child_entity_id),
  ])];
  const facilities: FacilityRecords[] = [];
  const facilityMoves: CashFlowFact[] = [];
  const borrowingOpenings: BookFacts['borrowingOpenings'] = [];
  const pledged: Record<string, string[]> = {};
  if (facilityIds.length) {
    const [facilityRows, moveDown, moveUp, pledgeDown, pledgeUp, facilityContracts] = await Promise.all([
      loadEntityStates(supabase, facilityIds),
      links(supabase, MOVEMENT_LINK, 'parent_entity_id', facilityIds, today, knowledge),
      links(supabase, MOVEMENT_LINK, 'child_entity_id', facilityIds, today, knowledge),
      links(supabase, PLEDGE_LINK, 'parent_entity_id', facilityIds, today, knowledge),
      links(supabase, PLEDGE_LINK, 'child_entity_id', facilityIds, today, knowledge),
      loadFacilityContracts(supabase, { facilityIds, asOf: today, knowledge: knownAt }),
    ]);
    const facilityOf = new Map<string, string>();
    for (const row of moveDown) facilityOf.set(row.child_entity_id, row.parent_entity_id);
    for (const row of moveUp) facilityOf.set(row.parent_entity_id, row.child_entity_id);
    for (const row of pledgeDown) pledged[row.parent_entity_id] = [...(pledged[row.parent_entity_id] || []), row.child_entity_id];
    for (const row of pledgeUp) pledged[row.child_entity_id] = [...(pledged[row.child_entity_id] || []), row.parent_entity_id];
    const moveIds = [...facilityOf.keys()];
    const [moveRows, facilityValues, moveValues] = await Promise.all([
      loadEntityStates(supabase, moveIds),
      valuesFor(supabase, facilityIds, defs, today, knowledge, { concurrency: 4 }),
      valuesFor(supabase, moveIds, defs, today, knowledge, { concurrency: 4 }),
    ]);
    const net = new Map<string, { before: number; since: number }>();
    for (const row of moveRows) {
      if (row.is_active === false) continue;
      const facilityId = facilityOf.get(row.id) || '';
      const date = text(value(moveValues, row.id, 'FACDRAW_DATE')).slice(0, 10);
      const kind = text(value(moveValues, row.id, 'FACDRAW_KIND')).toUpperCase();
      const status = text(value(moveValues, row.id, 'FACDRAW_STATUS')).toUpperCase();
      const amount = numeric(value(moveValues, row.id, 'FACDRAW_AMOUNT'));
      const skip = (reason: string) => notTaken.push({ id: row.id, code: row.entity_code, positionId: facilityId, type: facilityMoveType(kind || 'MOVEMENT'), reason });
      if (NOT_SETTLED.has(status)) { skip(`Not settled yet (${status}).`); continue; }
      if (!date || amount == null) { skip('No value date or amount.'); continue; }
      if (date > today) { skip('Dated after today.'); continue; }
      const sign = kind === 'DRAW' ? 1 : kind === 'REPAYMENT' ? -1 : 0;
      const held = net.get(facilityId) || { before: 0, since: 0 };
      if (date < startsOn) { held.before += sign * amount; net.set(facilityId, held); continue; }
      held.since += sign * amount;
      net.set(facilityId, held);
      facilityMoves.push({ id: row.id, code: row.entity_code, positionId: facilityId, bookId, date, type: facilityMoveType(kind), amount, currency: bookCurrency });
    }
    for (const row of facilityRows) {
      const attributes = Object.fromEntries(FACILITY_TERM_ATTRIBUTES.map((code) => [code, value(facilityValues, row.id, code)?.golden_value ?? numeric(value(facilityValues, row.id, code))]).filter(([, raw]) => raw != null && raw !== ''));
      facilities.push({ facilityId: row.id, name: row.entity_name, startDate: opening, facility: { id: row.id, name: row.entity_name, attributes }, contracts: facilityContracts.get(row.id) || [], currency: bookCurrency });
      const moved = net.get(row.id) || { before: 0, since: 0 };
      const drawnNow = numeric(value(facilityValues, row.id, 'FACILITY_DRAWN'));
      const amount = drawnNow != null ? drawnNow - moved.since : moved.before;
      if (amount > 0.005) {
        borrowingOpenings.push({
          facilityId: row.id, bookId, date: opening, amount,
          basis: drawnNow != null ? `Drawn on file now, ${drawnNow.toFixed(2)}, less ${moved.since.toFixed(2)} drawn net of repayments since the books start.` : 'The movements on file before the books start.',
        });
      }
    }
  }

  // Quotes only when something is in another currency, or a contract is.
  const foreign = flows.some((flow) => flow.currency !== bookCurrency)
    || Object.values(currencies).some((code) => code !== bookCurrency)
    || terms.some((term) => term.contracts.some((contract) => { const code = normalCurrency(contract.attributes.CONTRACT_CURRENCY); return Boolean(code) && code !== bookCurrency; }));
  const fxQuotes: FxQuote[] = foreign
    ? (await loadFxQuotes(supabase, today, knowledge)).map((quote) => ({ base: quote.base, quote: quote.quote, date: quote.date, rate: quote.rate, id: quote.id }))
    : [];

  const cashMatches = await loadCashMatches(supabase, bookId, flows.map((flow) => flow.id), defs, today, knowledge, bookCurrency);

  return {
    bookCurrency,
    currencies,
    fxQuotes,
    cashMatches,
    book: { id: book.id, code: book.entity_code, name: book.entity_name, clientId: book.client_id ?? null },
    positions,
    flows,
    openings,
    notTaken,
    marks,
    terms,
    commitments,
    curves: termRecords.curves,
    facilities,
    facilityMoves,
    borrowingOpenings,
    pledged,
  };
}


/**
 * Where carry outs live: for each out cash flow, its position and the book holding that position, as known
 * at the instant. A carry in another book is worked out from that book's own events.
 */
export async function carrySources(supabase: SupabaseClient, flowIds: string[], today: string, knownAt?: string | null): Promise<Map<string, { positionId: string; bookId: string }>> {
  const out = new Map<string, { positionId: string; bookId: string }>();
  if (!flowIds.length) return out;
  const knowledge = knownAt || new Date().toISOString();
  const flowLinks = await links(supabase, FLOW_LINK, 'child_entity_id', flowIds, today, knowledge);
  const positionIds = [...new Set(flowLinks.map((row) => row.parent_entity_id))];
  const [asChild, asParent] = await Promise.all([
    links(supabase, BOOK_LINK, 'parent_entity_id', positionIds, today, knowledge),
    links(supabase, BOOK_LINK, 'child_entity_id', positionIds, today, knowledge),
  ]);
  const bookOf = new Map<string, string>();
  for (const row of asChild) bookOf.set(row.parent_entity_id, row.child_entity_id);
  for (const row of asParent) if (!bookOf.has(row.child_entity_id)) bookOf.set(row.child_entity_id, row.parent_entity_id);
  for (const row of flowLinks) {
    const bookId = bookOf.get(row.parent_entity_id);
    if (bookId) out.set(row.child_entity_id, { positionId: row.parent_entity_id, bookId });
  }
  return out;
}

/** The books whose carry ins take from these out cash flows: they run again when the books the outs are in do. */
export async function carryTargets(supabase: SupabaseClient, outFlowIds: string[], today: string): Promise<string[]> {
  if (!outFlowIds.length) return [];
  const knowledge = new Date().toISOString();
  const inLinks = await links(supabase, CARRY_LINK, 'parent_entity_id', outFlowIds, today, knowledge);
  const sources = await carrySources(supabase, inLinks.map((row) => row.child_entity_id), today, knowledge);
  return [...new Set([...sources.values()].map((row) => row.bookId))];
}
