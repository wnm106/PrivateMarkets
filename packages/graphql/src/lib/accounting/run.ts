/**
 * One run of a book's ledger on one basis, as the accounting.process job does
 * it: record the book's events from what is on file, read them back with the
 * setup and what is already posted, compute, split at the day lock, and write.
 * The database refuses a run whose lock moved while it worked (see
 * 20261204100000_accounting_core.sql); the job retries it.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { MarketData } from '../cashflow-engine';
import { positionAccrualTerms, type PositionAccrualTerms } from './accruals';
import { withElections } from './elections';
import { borrowingTerms, type BorrowingSegment, type BorrowingSweep, type BorrowingTerms } from './borrowings';
import { borrowingOpenings, eventsFromCashFlows, facilityEvents, markEvents, openingEvents, openingExtras, type SkippedFlow } from './cash-events';
import { positionCommitment, type PositionCommitment } from './commitments';
import { splitAtLock, type PostedLine } from './days';
import { FxRates, type FxQuote } from './fx';
import { computeLedger } from './ledger';
import { settledEvents, settlementFromDetail } from './cash-settled';
import type { InterestTrueUp } from './true-up';
import { BORROWING_OPENING_TYPE, CASH_SETTLED_TYPE, ENGINE_EVENT_TYPES, OPENING_EVENT_TYPE } from './standard-setup';
import type { StatementLineDef } from './statement-lines';
import { carrySources, carryTargets, loadBookFacts, type BookFacts } from './store';
import type {
  Account, AccountMapRow, AccountingEvent, AccrualSegment, AmortizationSegment, Basis, Carry, CommitmentSegment, CoverageMode, EventType, FaceMove, JournalEntry, LedgerFlag, Lot, LotRelief,
  PolicyRow, PostingRule,
} from './types';

export interface Setup {
  bases: Array<Basis & { engineReady: boolean }>;
  eventTypes: EventType[];
  accounts: Account[];
  accountMap: AccountMapRow[];
  rules: PostingRule[];
  policies: PolicyRow[];
  roles: Array<{ code: string; label: string }>;
  /** The NAV chart the fund's statements are laid out in (accounting.setup_for). */
  statementLines?: StatementLineDef[];
}

export interface CoverageRow {
  basis: string;
  positionId: string | null;
  mode: CoverageMode;
  startsOn: string;
  note?: string | null;
  setAt?: string;
}

export interface RunInputs {
  clientId: string;
  bookId: string;
  basis: string;
  lockedThrough: string | null;
  setup: Setup;
  coverage: CoverageRow[];
  events: AccountingEvent[];
  posted: PostedLine[];
  /** From this day a cash flow's cash waits for the bank (the client's engine setting as known then); none: it posts on the cash flow. */
  cashWaitsForBankFrom?: string | null;
}

/** The client's engine setting as known at an instant (accounting.engine_settings, docs/CASH_POSTING.md). */
export interface EngineState {
  on: boolean;
  cashWaitsForBankFrom: string | null;
  setAt: string | null;
}

/** Events in the shape accounting_record_events takes. */
export interface RecordedEvent {
  key: string;
  typeCode: string;
  positionId: string;
  effectiveDate: string;
  settleDate: string;
  amount: number;
  face: number | null;
  currency: string;
  detail: Record<string, unknown>;
  sourceKind: string;
  sourceId: string | null;
  sourceLabel: string | null;
}

/**
 * Source kinds the run gives whole: an event of these kinds the run no longer gives is cancelled. They
 * are worked out from what is on file, so a run as known at an earlier instant works them out again
 * from the values as known then rather than reading them back.
 */
export const COMPLETE_SOURCE_KINDS = ['POSITION_CASHFLOW', 'OPENING_BALANCE', 'POSITION_MARK', 'FACILITY_DRAW', 'BORROWING_OPENING', 'CASH_MATCH'];

/** The book's own coverage on a basis, and the positions taken out of it. */
export function coverageOn(coverage: readonly CoverageRow[], basis: string): { book: CoverageRow | null; reportingOnly: Set<string> } {
  const rows = coverage.filter((row) => row.basis === basis);
  const book = rows.find((row) => !row.positionId) || null;
  const reportingOnly = new Set(rows.filter((row) => row.positionId && row.mode === 'REPORTING_ONLY').map((row) => row.positionId as string));
  return { book, reportingOnly };
}

export function eventsToRecord(facts: Pick<BookFacts, 'flows' | 'openings'> & Partial<Pick<BookFacts, 'marks' | 'facilityMoves' | 'borrowingOpenings' | 'bookCurrency' | 'cashMatches'>>, eventTypes: readonly EventType[]): { events: RecordedEvent[]; skipped: SkippedFlow[] } {
  const fromFlows = eventsFromCashFlows(facts.flows, eventTypes);
  const fromFacilities = facilityEvents(facts.facilityMoves || [], eventTypes);
  const known = new Set(eventTypes.map((type) => type.code));
  // Marks and what the opening brings in are recorded only where the setup has their event types.
  const extras = [
    ...(known.has(ENGINE_EVENT_TYPES.openingAccrued) && known.has(ENGINE_EVENT_TYPES.openingMark)
      ? openingExtras(facts.openings, { accrued: ENGINE_EVENT_TYPES.openingAccrued, mark: ENGINE_EVENT_TYPES.openingMark })
      : []),
    ...(known.has(ENGINE_EVENT_TYPES.mark) ? markEvents(facts.marks || [], ENGINE_EVENT_TYPES.mark) : []),
    // What the book owes its facilities, where the setup keeps borrowings.
    ...(known.has(BORROWING_OPENING_TYPE) ? borrowingOpenings((facts.borrowingOpenings || []).map((item) => ({ ...item, currency: facts.bookCurrency })), BORROWING_OPENING_TYPE) : []),
    ...fromFacilities.events,
    // Approved cash rec pairs, where the setup has the event type for them.
    ...(known.has(CASH_SETTLED_TYPE) ? settledEvents(facts.cashMatches || [], facts.flows, CASH_SETTLED_TYPE).events : []),
  ];
  const all = [...openingEvents(facts.openings, OPENING_EVENT_TYPE), ...extras, ...fromFlows.events];
  return {
    events: all.map((event) => ({
      key: event.id,
      typeCode: event.typeCode,
      positionId: event.positionId,
      effectiveDate: event.effectiveDate,
      settleDate: event.settleDate,
      amount: event.amount,
      face: event.face,
      currency: event.currency,
      detail: {
        ...(event.settleGiven ? { settleGiven: true } : {}),
        ...(event.accruedInterest != null ? { accruedInterest: event.accruedInterest } : {}),
        ...(event.carryFrom ? { carryFrom: event.carryFrom } : {}),
        ...(event.carryShare != null ? { carryShare: event.carryShare } : {}),
        ...(event.deferredProceeds != null ? { deferredProceeds: event.deferredProceeds } : {}),
        ...(event.settlement ? { settlement: event.settlement } : {}),
      },
      sourceKind: event.source.kind,
      sourceId: event.source.id,
      sourceLabel: event.source.label ?? null,
    })),
    skipped: [...fromFlows.skipped, ...fromFacilities.skipped],
  };
}

export interface ComputedRun {
  eventCount: number;
  commitments: CommitmentSegment[];
  entries: JournalEntry[];
  adjustments: number;
  lots: Lot[];
  reliefs: LotRelief[];
  faceMoves: FaceMove[];
  segments: AccrualSegment[];
  amortization: AmortizationSegment[];
  /** Each facility's balance, rate, interest and fees by stretch, and the waterfall's sweep. */
  borrowings: BorrowingSegment[];
  sweeps: BorrowingSweep[];
  /** Interest received against accrued, payment by payment. */
  trueUps: InterestTrueUp[];
  /** What each carry out took out of each lot, for carry ins in this book or another. */
  carries: Carry[];
  flags: LedgerFlag[];
}

/** What a run accrues on: each position's terms, the curves, and the last day accrued. */
export interface RunAccrual {
  through: string;
  terms: PositionAccrualTerms[];
  market: MarketData;
  /** Each position's commitment; none when the books keep no commitments. */
  commitments?: PositionCommitment[];
  /** The book's currency, each position's, and the spot quotes to translate what is in another. */
  bookCurrency?: string;
  currencies?: Record<string, string>;
  fxQuotes?: FxQuote[];
  /** The credit facilities the book borrows on, and the positions pledged to each. */
  borrowings?: BorrowingTerms[];
  pledged?: Record<string, string[]>;
}

/** The engine on what the database gave back. Pure. */
export function computeRun(inputs: RunInputs, accrual: RunAccrual | null = null, carries: ReadonlyMap<string, readonly Carry[]> | null = null): ComputedRun {
  const basis = inputs.setup.bases.find((item) => item.code === inputs.basis);
  if (!basis) throw new Error(`There is no basis ${inputs.basis}.`);
  const { book, reportingOnly } = coverageOn(inputs.coverage, inputs.basis);
  // A journal booked for a later day (a reversal on the first of next month) waits for its day.
  const manual = new Set(inputs.setup.eventTypes.filter((type) => type.effect === 'MANUAL').map((type) => type.code));
  const events = inputs.events
    .map((event) => ({ ...event, amount: Number(event.amount), face: event.face == null ? null : Number(event.face) }))
    .filter((event) => !reportingOnly.has(event.positionId))
    .filter((event) => !(accrual && manual.has(event.typeCode) && event.effectiveDate > accrual.through));
  const result = computeLedger({
    basis,
    bookId: inputs.bookId,
    events,
    eventTypes: inputs.setup.eventTypes,
    policies: inputs.setup.policies,
    rules: inputs.setup.rules,
    accountMap: inputs.setup.accountMap,
    accounts: inputs.setup.accounts,
    accrual: accrual && book
      ? {
        from: book.startsOn,
        through: accrual.through,
        terms: new Map(accrual.terms.filter((terms) => !reportingOnly.has(terms.positionId)).map((terms) => [terms.positionId, terms])),
        market: accrual.market,
        borrowings: new Map((accrual.borrowings || []).map((terms) => [terms.facilityId, terms])),
      }
      : null,
    pledged: new Map(Object.entries(accrual?.pledged || {})),
    commitments: new Map((accrual?.commitments || []).filter((item) => !reportingOnly.has(item.positionId)).map((item) => [item.positionId, item])),
    bookCurrency: accrual?.bookCurrency,
    currencies: new Map(Object.entries(accrual?.currencies || {})),
    fx: accrual?.fxQuotes?.length ? new FxRates(accrual.fxQuotes, accrual.bookCurrency || 'USD') : null,
    carries: carries || undefined,
    cashWaitsForBankFrom: inputs.cashWaitsForBankFrom ?? null,
  });
  const posted = inputs.posted.map((line) => ({ ...line, amount: Number(line.amount) }));
  const split = splitAtLock(result.entries, posted, inputs.lockedThrough, inputs.bookId, inputs.basis);
  return {
    eventCount: events.length,
    entries: [...split.open, ...split.adjustments],
    adjustments: split.adjustments.length,
    lots: result.lots,
    reliefs: result.reliefs,
    faceMoves: result.faceMoves,
    segments: result.segments,
    amortization: result.amortization,
    commitments: result.commitments,
    borrowings: result.borrowings,
    sweeps: result.sweeps,
    trueUps: result.trueUps,
    carries: result.carries,
    flags: result.flags,
  };
}

export interface RunSummary {
  bookId: string;
  basis: string;
  runId: string | null;
  skipped?: string;
  recorded?: Record<string, number>;
  events?: number;
  entries?: number;
  adjustments?: number;
  flags?: number;
  /** Position figures written back after the books (accounting_write_position_figures). */
  figures?: number;
}

async function rpc<T>(supabase: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data as T;
}

/** An event worked out from what is on file, in the shape accounting_run_inputs reads events back in. */
export function asInputEvent(event: RecordedEvent, bookId: string): AccountingEvent {
  return {
    id: event.key,
    typeCode: event.typeCode,
    bookId,
    positionId: event.positionId,
    effectiveDate: event.effectiveDate,
    settleDate: event.settleDate || event.effectiveDate,
    amount: event.amount,
    face: event.face,
    currency: event.currency || 'USD',
    settleGiven: Boolean(event.detail.settleGiven),
    accruedInterest: typeof event.detail.accruedInterest === 'number' ? event.detail.accruedInterest : null,
    ...(typeof event.detail.carryFrom === 'string' ? { carryFrom: event.detail.carryFrom } : {}),
    ...(typeof event.detail.carryShare === 'number' ? { carryShare: event.detail.carryShare } : {}),
    ...(typeof event.detail.deferredProceeds === 'number' ? { deferredProceeds: event.detail.deferredProceeds } : {}),
    ...(event.detail.settlement ? { settlement: settlementFromDetail(event.detail) } : {}),
    source: { kind: event.sourceKind, id: event.sourceId, label: event.sourceLabel },
  };
}

/**
 * The database gives events back without what a carry in names; put it back from the events worked out
 * from what is on file, by key.
 */
export function withCarryFields(events: readonly AccountingEvent[], recorded: readonly RecordedEvent[]): AccountingEvent[] {
  const byKey = new Map(recorded.filter((event) => event.detail.carryFrom || event.detail.carryShare != null || event.detail.settlement || event.detail.deferredProceeds != null).map((event) => [event.key, event]));
  if (!byKey.size) return [...events];
  return events.map((event) => {
    const from = byKey.get(event.id);
    if (!from) return event;
    return {
      ...event,
      ...(from.detail.carryFrom || from.detail.carryShare != null ? {
        carryFrom: typeof from.detail.carryFrom === 'string' ? from.detail.carryFrom : null,
        carryShare: typeof from.detail.carryShare === 'number' ? from.detail.carryShare : null,
      } : {}),
      // Proceeds a sale left in escrow.
      ...(typeof from.detail.deferredProceeds === 'number' ? { deferredProceeds: from.detail.deferredProceeds } : {}),
      // A cash rec pair's bank and expected cash.
      ...(from.detail.settlement ? { settlement: settlementFromDetail(from.detail) } : {}),
    };
  });
}

/** How many books deep a carry is followed back: a transfer of a holding that was itself transferred in. */
const CARRY_DEPTH = 4;

/**
 * What the carry outs a book's carry ins name took out of their lots on this basis, when the outs are in
 * other books: each of those books worked out on its own events as on file at the same knowledge, without
 * writing anything. A carry out in this book is taken in the same run, so it is not read here.
 */
async function externalCarries(
  supabase: SupabaseClient,
  bookId: string,
  basis: string,
  facts: BookFacts,
  through: string,
  knowledge: string | null,
  seen: ReadonlySet<string> = new Set(),
): Promise<Map<string, Carry[]>> {
  const out = new Map<string, Carry[]>();
  const own = new Set(facts.flows.map((flow) => flow.id));
  const wanted = [...new Set(facts.flows.map((flow) => flow.carryFrom).filter((id): id is string => Boolean(id) && !own.has(id as string)))];
  if (!wanted.length || seen.size >= CARRY_DEPTH) return out;
  const sources = await carrySources(supabase, wanted, through, knowledge);
  const books = [...new Set([...sources.values()].map((row) => row.bookId))].filter((id) => id !== bookId && !seen.has(id));
  for (const sourceBook of books) {
    const inputs = await rpc<RunInputs>(supabase, 'accounting_run_inputs', knowledge
      ? { p_book_id: sourceBook, p_basis_code: basis, p_knowledge: knowledge, p_derived_kinds: COMPLETE_SOURCE_KINDS }
      : { p_book_id: sourceBook, p_basis_code: basis });
    const { book } = coverageOn(inputs.coverage, basis);
    if (!book || book.mode === 'REPORTING_ONLY') continue;
    const sourceFacts = await loadBookFacts(supabase, sourceBook, book.startsOn, through, knowledge);
    const { events } = eventsToRecord(sourceFacts, inputs.setup.eventTypes);
    // The source's events as on file now (or then), so a transfer not yet run in its own book still counts.
    const kept = inputs.events.filter((event) => !COMPLETE_SOURCE_KINDS.includes(event.source.kind));
    const elected = await withRecordElections(supabase, { ...inputs, events: [...kept, ...events.map((event) => asInputEvent(event, sourceBook))] }, sourceFacts, through, knowledge || new Date().toISOString());
    const deeper = await externalCarries(supabase, sourceBook, basis, sourceFacts, through, knowledge, new Set([...seen, bookId]));
    const run = computeFromFacts(elected, sourceFacts, through, deeper);
    for (const carry of run.carries) out.set(carry.eventId, [...(out.get(carry.eventId) || []), carry]);
  }
  return out;
}

/** After a book runs, the books whose carry ins take from its carry outs run again, so they follow it. */
async function followCarries(supabase: SupabaseClient, bookId: string, basis: string, facts: BookFacts, eventTypes: readonly EventType[], today: string): Promise<string[]> {
  const outCodes = new Set(eventTypes.filter((type) => type.effect === 'CARRY_OUT').flatMap((type) => type.cashflowTypes.map((code) => code.toUpperCase())));
  const outs = facts.flows.filter((flow) => outCodes.has((flow.type || '').toUpperCase())).map((flow) => flow.id);
  if (!outs.length) return [];
  const targets = (await carryTargets(supabase, outs, today)).filter((id) => id !== bookId);
  for (const target of targets) {
    const { error } = await supabase.rpc('accounting_request_run', { p_book_id: target, p_basis_code: basis });
    if (error) console.warn(`accounting: could not ask ${target} to run after ${bookId}: ${error.message}`);
  }
  return targets;
}

/** The engine over a book's facts and what the database gave back, through the run day. */
function computeFromFacts(inputs: RunInputs, facts: BookFacts, through: string, carries: ReadonlyMap<string, readonly Carry[]> | null = null): ComputedRun {
  const terms = facts.terms.map(positionAccrualTerms);
  const dayCountOf = new Map(terms.map((item) => [item.positionId, item.dayCount]));
  return computeRun(inputs, {
    through,
    terms,
    market: { curves: facts.curves, flat: null },
    commitments: facts.commitments.map((item) => positionCommitment({ ...item, dayCount: dayCountOf.get(item.positionId) })),
    bookCurrency: facts.bookCurrency,
    currencies: facts.currencies,
    fxQuotes: facts.fxQuotes,
    borrowings: facts.facilities.map(borrowingTerms),
    pledged: facts.pledged,
  }, carries);
}

/**
 * The run's inputs with the elections of the book, its positions and their securities in front of the
 * client's policies, as known at the run's knowledge (elections.ts).
 */
async function withRecordElections(supabase: SupabaseClient, inputs: RunInputs, facts: BookFacts, through: string, knowledge: string): Promise<RunInputs> {
  const securities = [...new Set(facts.terms.map((item) => item.security?.id).filter((id): id is string => Boolean(id)))];
  const policies = await withElections(supabase, inputs.setup.policies, {
    books: [inputs.bookId], positions: facts.positions.map((position) => position.id), securities,
  }, [inputs.basis], through, knowledge);
  return { ...inputs, setup: { ...inputs.setup, policies } };
}

/** What accounting_write_run and accounting_write_known_run take. */
function runPayload(run: ComputedRun, notTaken: unknown[]) {
  return {
    eventCount: run.eventCount,
    entries: run.entries,
    lots: run.lots,
    reliefs: run.reliefs,
    faceMoves: run.faceMoves,
    segments: run.segments,
    amortization: run.amortization,
    commitments: run.commitments,
    borrowings: run.borrowings,
    sweeps: run.sweeps,
    // Kept on the run, the latest 2,000 payments across the book.
    trueUps: [...run.trueUps].sort((a, b) => b.payDate.localeCompare(a.payDate)).slice(0, 2000),
    flags: run.flags,
    skipped: notTaken.slice(0, 500),
  };
}

/** Positions a call writes the figures of: each writes up to a year of daily values for each figure. */
export const FIGURE_BATCH = 4;

/** The positions the run's books hold lines or face for: the ones whose figures it writes. */
export function figurePositions(run: Pick<ComputedRun, 'entries' | 'faceMoves'>): string[] {
  const ids = new Set<string>();
  for (const entry of run.entries) for (const line of entry.lines) if (line.positionId) ids.add(line.positionId);
  for (const move of run.faceMoves) if (move.positionId) ids.add(move.positionId);
  return [...ids].sort();
}

/**
 * Each position's figures, written back after the books (accounting_write_position_figures), a few
 * positions a call so no one call holds a whole book's: when a run moves a year of a figure, each
 * position is a few hundred values. A failed call leaves the books written; the next run writes the
 * figures again from the first day that differs.
 */
async function writeFigures(supabase: SupabaseClient, bookId: string, basis: string, positionIds: string[]): Promise<number> {
  let written = 0;
  for (let index = 0; index < positionIds.length; index += FIGURE_BATCH) {
    written += await rpc<number>(supabase, 'accounting_write_position_figures', {
      p_book_id: bookId, p_basis_code: basis, p_position_ids: positionIds.slice(index, index + FIGURE_BATCH),
    }) || 0;
  }
  return written;
}

/**
 * Run one book on one basis. Uses the service-role client: the functions it calls are the worker's.
 *
 * With no knowledge it runs the live books: records the events worked out from what is on file now,
 * and replaces the open days. With a knowledge instant it works out the books as known then, beside
 * the live books (accounting_write_known_run): the values, links and FX as known then, the coverage set
 * by then, the days locked by then, the entries posted by then and the manual events recorded by then,
 * through the earlier of today and that day. It records nothing and changes nothing live.
 */
export async function runBook(
  supabase: SupabaseClient,
  bookId: string,
  basis: string,
  options: { today?: string; jobRunId?: string | null; knowledge?: string | null } = {},
): Promise<RunSummary> {
  if (options.knowledge) return runKnownBook(supabase, bookId, basis, options.knowledge, options);
  const today = options.today || new Date().toISOString().slice(0, 10);
  const first = await rpc<RunInputs>(supabase, 'accounting_run_inputs', { p_book_id: bookId, p_basis_code: basis });
  const { book } = coverageOn(first.coverage, basis);
  if (!book || book.mode === 'REPORTING_ONLY') return { bookId, basis, runId: null, skipped: 'Reported on only: the engine does not keep this book.' };
  const engine = await engineState(supabase, first.clientId, null);
  if (!engine.on) return { bookId, basis, runId: null, skipped: ENGINE_OFF };

  const facts = await loadBookFacts(supabase, bookId, book.startsOn, today);
  const { events, skipped } = eventsToRecord(facts, first.setup.eventTypes);
  const recorded = await rpc<Record<string, number>>(supabase, 'accounting_record_events', {
    p_book_id: bookId, p_events: events, p_complete_kinds: COMPLETE_SOURCE_KINDS,
  });

  // Recurring journals whose period has ended are booked first, so this run posts them. A database
  // without schedules answers with an error, which changes nothing.
  await supabase.rpc('accounting_book_due_schedules', { p_book_id: bookId, p_through: today });

  const read = await rpc<RunInputs>(supabase, 'accounting_run_inputs', { p_book_id: bookId, p_basis_code: basis });
  const inputs = await withRecordElections(supabase, { ...read, events: withCarryFields(read.events, events), cashWaitsForBankFrom: engine.cashWaitsForBankFrom }, facts, today, new Date().toISOString());
  const run = computeFromFacts(inputs, facts, today, await externalCarries(supabase, bookId, basis, facts, today, null));
  const runId = await rpc<string>(supabase, 'accounting_write_run', {
    p_book_id: bookId,
    p_basis_code: basis,
    p_locked_through: inputs.lockedThrough,
    p_job_run_id: options.jobRunId ?? null,
    p_run: runPayload(run, [...facts.notTaken, ...skipped]),
    p_write_figures: false,
  });
  await followCarries(supabase, bookId, basis, facts, inputs.setup.eventTypes, today);
  const figures = await writeFigures(supabase, bookId, basis, figurePositions(run));
  return { bookId, basis, runId, recorded, events: run.eventCount, entries: run.entries.length, adjustments: run.adjustments, flags: run.flags.length, figures };
}

/** The books as known at an instant: see runBook. */
async function runKnownBook(
  supabase: SupabaseClient,
  bookId: string,
  basis: string,
  knowledge: string,
  options: { today?: string; jobRunId?: string | null },
): Promise<RunSummary> {
  const instant = new Date(knowledge);
  if (Number.isNaN(instant.getTime()) || instant.getTime() >= Date.now()) throw new Error('The books as known now are the live books; give an earlier time.');
  const known = instant.toISOString();
  const today = options.today || new Date().toISOString().slice(0, 10);
  const through = known.slice(0, 10) < today ? known.slice(0, 10) : today;
  const inputs = await rpc<RunInputs>(supabase, 'accounting_run_inputs', {
    p_book_id: bookId, p_basis_code: basis, p_knowledge: known, p_derived_kinds: COMPLETE_SOURCE_KINDS,
  });
  const { book } = coverageOn(inputs.coverage, basis);
  if (!book || book.mode === 'REPORTING_ONLY') return { bookId, basis, runId: null, skipped: 'The engine did not keep this book on this basis at that time.' };
  const engine = await engineState(supabase, inputs.clientId, known);
  if (!engine.on) return { bookId, basis, runId: null, skipped: 'The accounting engine was off for this client at that time.' };

  const facts = await loadBookFacts(supabase, bookId, book.startsOn, through, known);
  const { events, skipped } = eventsToRecord(facts, inputs.setup.eventTypes);
  const elected = await withRecordElections(supabase, { ...inputs, cashWaitsForBankFrom: engine.cashWaitsForBankFrom }, facts, through, known);
  const run = computeFromFacts({ ...elected, events: [...elected.events, ...events.map((event) => asInputEvent(event, bookId))] }, facts, through,
    await externalCarries(supabase, bookId, basis, facts, through, known));
  const runId = await rpc<string>(supabase, 'accounting_write_known_run', {
    p_book_id: bookId,
    p_basis_code: basis,
    p_knowledge: known,
    p_locked_through: inputs.lockedThrough,
    p_job_run_id: options.jobRunId ?? null,
    p_run: runPayload(run, [...facts.notTaken, ...skipped]),
  });
  return { bookId, basis, runId, events: run.eventCount, entries: run.entries.length, adjustments: run.adjustments, flags: run.flags.length };
}

/** Why a run did nothing for a client whose engine is off. */
export const ENGINE_OFF = 'The accounting engine is off for this client: its books are not run.';

/** The client's engine setting as known at an instant, or now. */
export async function engineState(supabase: SupabaseClient, clientId: string, knowledge: string | null): Promise<EngineState> {
  const state = await rpc<Partial<EngineState> | null>(supabase, 'accounting_engine_state', { p_client_id: clientId, p_knowledge: knowledge });
  return { on: state?.on !== false, cashWaitsForBankFrom: state?.cashWaitsForBankFrom || null, setAt: state?.setAt || null };
}

/** Every book and basis the engine keeps for a client, or one book's bases. */
export async function runCoveredBooks(
  supabase: SupabaseClient,
  clientId: string | null,
  only: { bookId?: string | null; basis?: string | null } = {},
  options: { today?: string; jobRunId?: string | null } = {},
): Promise<RunSummary[]> {
  const books = await rpc<Array<{ clientId: string; bookId: string; basis: string }>>(supabase, 'accounting_engine_books', { p_client_id: clientId });
  const chosen = books.filter((row) => (!only.bookId || row.bookId === only.bookId) && (!only.basis || row.basis === only.basis));
  const out: RunSummary[] = [];
  for (const row of chosen) {
    try {
      out.push(await runBook(supabase, row.bookId, row.basis, options));
    } catch (error) {
      // A lock taken while the run worked: run it once more against the new lock.
      if ((error as { code?: string }).code !== '40001') throw error;
      out.push(await runBook(supabase, row.bookId, row.basis, options));
    }
  }
  return out;
}
