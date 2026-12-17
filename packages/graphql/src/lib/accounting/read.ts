/**
 * Reads a book's ledger as the caller, for the Accounting page and for
 * read_surface. The accounting_* functions decide what the caller may see.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { aalRulesOf } from '../cashflow-engine';
import { loadSecurityTermRecords } from '../cashflow-engine-store';
import { links, loadEntityStates, numeric, read, text, valuesFor } from '../fund-surface';
import { defsFor } from '../performance-store';
import { knowledgeInstant } from '../temporal-attributes';
import { bondCouponsOf } from './bond-trades';
import { globalReadDays, type GlobalOnFile } from './facility-global';
import { withElections } from './elections';
import { HELD_ATTRIBUTES, heldName, type HeldAttributes } from './held';
import { facilityTabs, positionTabs, type AccountingFacilityView, type AccountingPositionView, type ActivityData, type OnFileValue } from './position-tabs';
import type { RollforwardData } from './rollforward';
import type { Setup } from './run';
import type { PolicyRow } from './types';
import { setupTabs, type AccountingSetupView, type EngineView } from './setup-tabs';
import type { AccountingPeriods } from './period-close';
import type { PriorPeriodRead } from './prior-period';
import type { ManualJournalsRead } from './manual-journals';
import type { AdminBookRead } from './fund-book';
import type { StructureRead } from '../fund-accounting/holdings';
import type { CapitalRead } from '../fund-accounting/capital';
import type { FeesCarryRead } from '../fund-accounting/fees';
import type { OwnerAllocationsRead } from '../fund-accounting/capital-accounts';
import type { CloseOrderRead } from '../fund-accounting/close-order';
import type { ConsolidationRead } from '../fund-accounting/consolidation';
import type { SellDownRead } from '../fund-accounting/cap-table';
import type { BookHolding } from './book-tree';
import type { GlFeedRead } from './gl-feed';
import { navStatementFromReview, type NavStatementRead } from './nav-statement';
import { loadFundRec } from '../fund-rec-store';
import { accountingTabs, facilityIdsOf, type AccountingBookSummary, type AccountingBookView, type BorrowingsRead, type RestatedRead, type TransactionsData } from './tabs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The Known instant asked for, or null for now: a Known day of today or later, or none, reads the books as known now. */
export function knownOf(knowledgeDate?: string | null): string | null {
  if (!knowledgeDate) return null;
  const instant = knowledgeInstant(knowledgeDate);
  return Date.parse(instant) < Date.now() - 1000 ? instant : null;
}

export function periodFor(from: string | null | undefined, to: string | null | undefined, asOf?: string | null): { from: string | null; to: string | null } {
  const end = to && DATE.test(to) ? to : asOf && DATE.test(asOf.slice(0, 10)) ? asOf.slice(0, 10) : null;
  const start = from && DATE.test(from) ? from : end ? `${end.slice(0, 7)}-01` : null;
  return { from: start, to: end };
}

/** Where the books as known at an earlier instant stand: worked out (a run to read), being worked out, or the live books. */
export type KnownBooks =
  | { status: 'LIVE' }
  | { status: 'READY'; runId: string; knowledgeAt: string; finishedAt: string }
  | { status: 'PENDING'; jobRunId: string | null; knowledgeAt: string }
  /** Nothing to show as known then (the engine kept no books for it), or working it out failed a moment ago. */
  | { status: 'NONE' | 'FAILED'; knowledgeAt: string; reason: string };

/**
 * The run to read a book with at a Known instant: the cached as-known run for that minute, or a job
 * queued to work it out (accounting_request_known_run). A Known of now, or none, is the live books.
 */
export async function knownBooksFor(supabase: SupabaseClient, bookId: string, basis: string, knowledge: string | null | undefined): Promise<KnownBooks> {
  if (!knowledge) return { status: 'LIVE' };
  const { data, error } = await supabase.rpc('accounting_request_known_run', { p_book_id: bookId, p_basis_code: basis, p_knowledge: knowledge });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return (data || { status: 'LIVE' }) as KnownBooks;
}

export async function loadAccountingBooks(supabase: SupabaseClient): Promise<AccountingBookSummary[]> {
  const { data, error } = await supabase.rpc('accounting_books');
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return (Array.isArray(data) ? data : []) as AccountingBookSummary[];
}

/** The holdings between the books the reader can see, for the tree's families. None on a database without the read. */
export async function loadBookHoldings(supabase: SupabaseClient): Promise<BookHolding[]> {
  const { data, error } = await supabase.rpc('accounting_book_holdings');
  return error || !Array.isArray(data) ? [] : (data as BookHolding[]);
}

/** Each fund's strategy as its record says it on a day, read through the shared value reader. A fund with none set is left out. */
export async function loadBookStrategies(supabase: SupabaseClient, bookIds: string[], asOf: string, knowledge: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!bookIds.length) return out;
  try {
    const { data, error } = await supabase.from('attribute_register').select('id, attribute_code').eq('attribute_code', 'FUND_STRATEGY');
    if (error || !data?.length) return out;
    const defs = new Map(data.map((row: { id: string; attribute_code: string }) => [row.attribute_code, { id: row.id, code: row.attribute_code }]));
    const values = await valuesFor(supabase, [...new Set(bookIds)], defs, asOf, knowledge, { concurrency: 4 });
    for (const id of bookIds) {
      const value = text(read(values, id, defs.get('FUND_STRATEGY')));
      if (value) out.set(id, value);
    }
  } catch {
    // The tree still lists every fund without its strategy.
  }
  return out;
}

export async function loadAccountingBook(
  supabase: SupabaseClient,
  bookId: string,
  basis: string,
  from: string | null,
  to: string | null,
  runId: string | null = null,
): Promise<AccountingBookView> {
  // An as-known run's id reads that run's rows; none reads the live books.
  const run = runId ? { p_run_id: runId } : {};
  const [book, roll, transactions, borrowings, restated, periods, adjustments, manual, adminBook, structure, capital, feesCarry, ownerAllocations, closeOrder, glFeed, consolidation, sellDowns] = await Promise.all([
    supabase.rpc('accounting_book', { p_book_id: bookId, p_basis_code: basis, p_from: from, p_to: to, ...run }),
    from && to ? supabase.rpc('accounting_rollforward', { p_basis_code: basis, p_from: from, p_to: to, p_book_id: bookId, ...run }) : Promise.resolve({ data: null, error: null }),
    from && to ? supabase.rpc('accounting_transactions', { p_book_id: bookId, p_basis_code: basis, p_from: from, p_to: to, ...run }) : Promise.resolve({ data: null, error: null }),
    from && to ? supabase.rpc('accounting_borrowings', { p_book_id: bookId, p_basis_code: basis, p_from: from, p_to: to, ...run }) : Promise.resolve({ data: null, error: null }),
    supabase.rpc('accounting_restated', { p_book_id: bookId, p_basis_code: basis, ...run }),
    // The month-end close is where the books stand now, whatever Known is read.
    supabase.rpc('accounting_periods', { p_book_id: bookId, p_basis_code: basis }),
    // The prior-period schedule is the live books' whole history, whatever period or Known is read.
    supabase.rpc('accounting_prior_period_adjustments', { p_book_id: bookId, p_basis_code: basis }),
    // Manual journals are listed as they stand now: waiting ones are in no run yet.
    supabase.rpc('accounting_manual_journals', { p_book_id: bookId }),
    // The fund book: who keeps each part, and the administrator's side to the end day, as known at the run's instant.
    supabase.rpc('accounting_admin_book', { p_book_id: bookId, p_to: to, ...run }),
    // The structure: what the book holds and who holds it, with each investee's figures for the period.
    from && to ? supabase.rpc('accounting_structure', { p_book_id: bookId, p_basis_code: basis, p_from: from, p_to: to, ...run }) : Promise.resolve({ data: null, error: null }),
    // The owners: classes, interests and capital events to the end day, with the ledger accounts they must agree to.
    from && to ? supabase.rpc('accounting_capital', { p_book_id: bookId, p_basis_code: basis, p_from: from, p_to: to, ...run }) : Promise.resolve({ data: null, error: null }),
    // Fees and carry: the terms, the accruals booked and the accounts they must agree to.
    from && to ? supabase.rpc('accounting_fees_and_carry', { p_book_id: bookId, p_basis_code: basis, p_from: from, p_to: to, ...run }) : Promise.resolve({ data: null, error: null }),
    // The allocations kept at each close, and the ledger's figures for the days after the last one kept.
    from && to ? supabase.rpc('accounting_owner_allocations', { p_book_id: bookId, p_basis_code: basis, p_from: from, p_to: to, ...run }) : Promise.resolve({ data: null, error: null }),
    // The family of entities joined to this book by holdings, with each one's lock, for the close order.
    to ? supabase.rpc('accounting_close_order', { p_book_id: bookId, p_basis_code: basis, p_to: to }) : Promise.resolve({ data: null, error: null }),
    // The general ledger feed: the client's external ledgers, what waits for each and the batches built.
    supabase.rpc('accounting_gl_feed', { p_book_id: bookId, p_basis_code: basis }),
    // The fund and every entity under it, each with its balances, for the consolidated view.
    from && to ? supabase.rpc('accounting_consolidation', { p_book_id: bookId, p_basis_code: basis, p_from: from, p_to: to, ...run }) : Promise.resolve({ data: null, error: null }),
    // The plans to sell part of an owner's interest on, as they stand now, for the cap table.
    supabase.rpc('accounting_sell_downs', { p_book_id: bookId }),
  ]);
  if (book.error) throw Object.assign(new Error(book.error.message), { code: book.error.code });
  // The roll-forward and transactions are read beside the book; a database without them yet leaves those tabs empty.
  const view = {
    ...(book.data as Omit<AccountingBookView, 'positions'>),
    rollforward: roll.error ? null : (roll.data as RollforwardData | null),
    transactions: transactions.error ? null : (transactions.data as TransactionsData | null),
    borrowings: borrowings.error ? null : (borrowings.data as BorrowingsRead | null),
    restated: restated.error ? null : ((restated.data as { restated?: RestatedRead } | null)?.restated ?? null),
    periods: periods.error ? null : ((periods.data as AccountingPeriods | null) ?? null),
    adjustments: adjustments.error ? null : ((adjustments.data as PriorPeriodRead | null) ?? null),
    manualJournals: manual.error ? null : ((manual.data as ManualJournalsRead | null) ?? null),
    adminBook: adminBook.error ? null : ((adminBook.data as AdminBookRead | null) ?? null),
    structure: structure.error ? null : ((structure.data as StructureRead | null) ?? null),
    capital: capital.error ? null : ((capital.data as CapitalRead | null) ?? null),
    feesCarry: feesCarry.error ? null : ((feesCarry.data as FeesCarryRead | null) ?? null),
    ownerAllocations: ownerAllocations.error ? null : ((ownerAllocations.data as OwnerAllocationsRead | null) ?? null),
    closeOrder: closeOrder.error ? null : ((closeOrder.data as CloseOrderRead | null) ?? null),
    glFeed: glFeed.error ? null : ((glFeed.data as GlFeedRead | null) ?? null),
    consolidation: consolidation.error ? null : ((consolidation.data as ConsolidationRead | null) ?? null),
    sellDowns: sellDowns.error ? null : ((sellDowns.data as SellDownRead | null) ?? null),
  };
  const ids = new Set<string>();
  for (const line of view.lines || []) if (line.positionId) ids.add(line.positionId);
  for (const lot of view.lots || []) ids.add(lot.positionId);
  for (const row of view.rollforward?.moves || []) if (row.positionId) ids.add(row.positionId);
  for (const row of view.rollforward?.opening || []) if (row.positionId) ids.add(row.positionId);
  for (const row of view.coverage || []) if (row.positionId) ids.add(row.positionId);
  for (const row of view.transactions?.entries || []) if (row.positionId) ids.add(row.positionId);
  for (const row of view.transactions?.accruals || []) if (row.positionId) ids.add(row.positionId);
  for (const id of facilityIdsOf(view)) ids.add(id);
  // The structure names its entities here, through the shared record reader.
  for (const row of view.structure?.holds || []) ids.add(row.investeeId);
  for (const row of view.structure?.heldBy || []) if (row.canSee !== false) ids.add(row.holderId);
  for (const row of view.structure?.entities || []) ids.add(row.id);
  for (const row of view.closeOrder?.entities || []) if (row.canSee !== false) ids.add(row.id);
  for (const row of view.consolidation?.entities || []) if (row.canSee !== false) ids.add(row.id);
  for (const event of view.restated?.events || []) if (event.positionId) ids.add(event.positionId);
  const flags = Array.isArray(view.lastRun?.flags) ? view.lastRun!.flags : [];
  for (const flag of flags) if (flag.positionId) ids.add(flag.positionId);
  const positions: AccountingBookView['positions'] = {};
  const asOf = to || new Date().toISOString().slice(0, 10);
  const states = await loadEntityStates(supabase, [...ids]);
  const held = await heldNames(supabase, states.filter((row) => row.domain_code === 'POSITION').map((row) => row.id), asOf, view.asKnown?.knowledgeAt || new Date().toISOString());
  for (const row of states) {
    const named = held.get(row.id);
    const own = row.entity_name || row.entity_code;
    positions[row.id] = named ? { code: row.entity_code, ...heldName({ positionName: own, securityName: named.name, attributes: named.attributes }) } : { code: row.entity_code, name: own };
  }
  if (view.consolidation) view.consolidation = { ...view.consolidation, entities: view.consolidation.entities.map((row) => ({ ...row, name: row.canSee === false ? undefined : positions[row.id]?.name || undefined })) };
  if (view.closeOrder) view.closeOrder = { ...view.closeOrder, entities: view.closeOrder.entities.map((row) => ({ ...row, name: row.canSee === false ? undefined : positions[row.id]?.name || undefined })) };
  if (view.structure) {
    const nameOf = (id: string) => positions[id]?.name || null;
    view.structure = {
      ...view.structure,
      holds: view.structure.holds.map((row) => ({ ...row, investee: nameOf(row.investeeId) || 'An entity' })),
      heldBy: view.structure.heldBy.map((row) => ({ ...row, holder: row.canSee === false ? 'An entity you cannot see' : nameOf(row.holderId) || 'An entity' })),
      entities: view.structure.entities.map((row) => ({ ...row, name: nameOf(row.id) || row.id })).sort((a, b) => a.name.localeCompare(b.name)),
    };
    for (const row of [...view.structure.holds.map((item) => item.investeeId), ...view.structure.heldBy.map((item) => item.holderId), ...view.structure.entities.map((item) => item.id)]) delete positions[row];
  }
  // The book's own elections, as known at the books' knowledge, in front of the client's policies.
  const setup = view.setup && {
    ...view.setup,
    policies: await withElections(supabase, view.setup.policies, { books: [bookId] }, [basis], to || new Date().toISOString().slice(0, 10),
      view.asKnown?.knowledgeAt || new Date().toISOString()),
  };
  return { ...view, setup, positions };
}

/** The bases a book has coverage on, the engine's first. */
export function basesOf(books: readonly AccountingBookSummary[], bookId: string): string[] {
  return books.filter((book) => book.bookId === bookId).sort((a, b) => Number(b.mode !== 'REPORTING_ONLY') - Number(a.mode !== 'REPORTING_ONLY') || a.basis.localeCompare(b.basis)).map((book) => book.basis);
}

/**
 * read_surface for the Accounting page: the book's tabs on its first basis, for the month to As Of, as
 * known at Known. Books as known at an earlier time not worked out yet are queued, and the tabs say so.
 */
/**
 * A book as known at a past Known also reads the entities its structure and consolidation reach, each from
 * its own as-known run for the same instant. Asks for the runs not worked out yet; PENDING while any is.
 */
export async function knownFamilyFor(supabase: SupabaseClient, view: AccountingBookView, basis: string, knowledge: string | null): Promise<Extract<KnownBooks, { status: 'PENDING' }> | null> {
  if (!knowledge || !view.asKnown) return null;
  const missing = new Set<string>();
  for (const row of view.structure?.holds || []) if ((row as { knownRunMissing?: boolean }).knownRunMissing) missing.add(row.investeeId);
  for (const row of view.consolidation?.entities || []) if ((row as { knownRunMissing?: boolean }).knownRunMissing) missing.add(row.id);
  if (!missing.size) return null;
  const asked = await Promise.all([...missing].map((bookId) => knownBooksFor(supabase, bookId, basis, knowledge).catch(() => null)));
  return (asked.find((known) => known?.status === 'PENDING') as Extract<KnownBooks, { status: 'PENDING' }> | undefined) || null;
}

export async function readAccountingTabs(supabase: SupabaseClient, bookId: string, asOfDate?: string | null, knowledgeDate?: string | null) {
  const books = await loadAccountingBooks(supabase);
  const basis = basesOf(books, bookId)[0];
  if (!basis) return accountingTabs(null);
  const period = periodFor(null, null, asOfDate || new Date().toISOString().slice(0, 10));
  const known = await knownBooksFor(supabase, bookId, basis, knownOf(knowledgeDate));
  if (known.status === 'PENDING') return accountingTabs(null, { pending: known.knowledgeAt });
  if (known.status === 'NONE' || known.status === 'FAILED') return accountingTabs(null, { unavailable: { at: known.knowledgeAt, reason: known.reason } });
  const asOf = asOfDate || new Date().toISOString().slice(0, 10);
  const [view, navStatement] = await Promise.all([
    loadAccountingBook(supabase, bookId, basis, period.from, period.to, known.status === 'READY' ? known.runId : null),
    loadBookNavStatement(supabase, bookId, asOf, knowledgeDate),
  ]);
  const family = await knownFamilyFor(supabase, view, basis, knownOf(knowledgeDate));
  if (family?.status === 'PENDING') return accountingTabs(null, { pending: family.knowledgeAt });
  return accountingTabs({ ...view, navStatement });
}

/**
 * The fund's full NAV statement for a book, read the way the Reconciliation page reads it (loadFundRec):
 * the close period the As Of falls in, at Known. A book is its fund. A fund with no close calendar,
 * or a read that fails, gives the reason instead.
 */
export async function loadBookNavStatement(supabase: SupabaseClient, bookId: string, asOfDate: string, knowledgeDate?: string | null): Promise<NavStatementRead> {
  try {
    return navStatementFromReview(await loadFundRec(supabase, bookId, null, asOfDate, knowledgeDate || null));
  } catch (error) {
    return { status: 'UNAVAILABLE', reason: error instanceof Error ? error.message : 'The NAV statement could not be read.' };
  }
}

/** The caller's client's chart, posting rules and policies (accounting_setup). */
/**
 * The client's accounting engine: on or off, from which day cash waits for the bank, its history and its
 * jobs, as known at an instant (accounting_engine). A database without the setting reads as on.
 */
export async function loadAccountingEngine(supabase: SupabaseClient, knowledge: string | null = null): Promise<EngineView | null> {
  const { data, error } = await supabase.rpc('accounting_engine', { p_client_id: null, p_knowledge: knowledge });
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') return null;
    throw Object.assign(new Error(error.message), { code: error.code });
  }
  return data as EngineView;
}

export async function loadAccountingSetup(supabase: SupabaseClient): Promise<AccountingSetupView> {
  const [{ data, error }, engine] = await Promise.all([
    supabase.rpc('accounting_setup', { p_client_id: null }),
    loadAccountingEngine(supabase),
  ]);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  const view = { ...(data as AccountingSetupView), engine };
  // Each book's own elections, beside the client's policies, named.
  const books = view.books || [];
  const policies = await withElections(supabase, view.setup.policies, { books: books.map((book) => book.bookId) },
    view.setup.bases.map((basis) => basis.code), new Date().toISOString().slice(0, 10), new Date().toISOString());
  const names = { ...view.names };
  for (const book of books) names[book.bookId] = names[book.bookId] || book.bookName;
  return { ...view, setup: { ...view.setup, policies }, names };
}

/** read_surface for the Setup item: the chart, posting rules and policies the book's client runs on. */
export async function readAccountingSetupTabs(supabase: SupabaseClient) {
  return setupTabs(await loadAccountingSetup(supabase));
}

export async function coversBook(supabase: SupabaseClient, bookId: string): Promise<boolean> {
  return basesOf(await loadAccountingBooks(supabase), bookId).length > 0;
}

// ---------------------------------------------------------------------------------------------
// Position and facility views (docs/INVESTMENT_ACCOUNTING.md, "Built from the position up").

const fail = (error: { message: string; code?: string }) => Object.assign(new Error(error.message), { code: error.code });

/** The values on file each view sets beside its own: what was loaded for the position at the end day. */
const ON_FILE: Record<string, string> = {
  FUNDED_PAR_AMOUNT: 'Funded par',
  POSITION_COST: 'Cost',
  ACCRUED_CASH_INTEREST_AMOUNT: 'Accrued interest',
  MARKET_VALUE: 'Market value',
  UNFUNDED_COMMITMENT_AMOUNT: 'Unfunded commitment',
  POSITION_COUPON: 'Coupon',
  POSITION_AAL_PIECE: 'Unitranche piece',
};
const TEXT_ON_FILE = new Set(['POSITION_COUPON', 'POSITION_AAL_PIECE']);

async function onFileFor(supabase: SupabaseClient, positionIds: string[], asOf: string, knowledge: string): Promise<Record<string, Record<string, OnFileValue>>> {
  const out: Record<string, Record<string, OnFileValue>> = {};
  if (!positionIds.length) return out;
  const defs = await defsFor(supabase, Object.keys(ON_FILE));
  const values = await valuesFor(supabase, positionIds, defs, asOf, knowledge, { concurrency: 4 });
  for (const id of positionIds) {
    out[id] = {};
    for (const [code, name] of Object.entries(ON_FILE)) {
      const row = read(values, id, defs.get(code));
      out[id][code] = { code, name, value: TEXT_ON_FILE.has(code) ? text(row) || null : numeric(row) };
    }
  }
  return out;
}

/** Each position's security, read both ways round. */
/** Each position's security, its name and the values its label reads (held.ts). */
async function heldNames(supabase: SupabaseClient, positionIds: string[], asOf: string, knowledge: string): Promise<Map<string, { name: string; attributes: HeldAttributes }>> {
  const out = new Map<string, { name: string; attributes: HeldAttributes }>();
  if (!positionIds.length) return out;
  const securityOf = await securitiesOf(supabase, positionIds, asOf, knowledge);
  const securityIds = [...new Set(securityOf.values())];
  if (!securityIds.length) return out;
  const [rows, terms] = await Promise.all([loadEntityStates(supabase, securityIds), heldTerms(supabase, securityIds, asOf, knowledge)]);
  const names = new Map(rows.map((row) => [row.id, row.entity_name || row.entity_code]));
  for (const [positionId, securityId] of securityOf) out.set(positionId, { name: names.get(securityId) || '', attributes: terms.get(securityId) || {} });
  return out;
}

/** The security values a held name reads, by security. */
async function heldTerms(supabase: SupabaseClient, securityIds: string[], asOf: string, knowledge: string): Promise<Map<string, HeldAttributes>> {
  const out = new Map<string, HeldAttributes>();
  if (!securityIds.length) return out;
  const defs = await defsFor(supabase, [...HELD_ATTRIBUTES]);
  const values = await valuesFor(supabase, securityIds, defs, asOf, knowledge);
  for (const securityId of securityIds) {
    const attributes: HeldAttributes = {};
    for (const code of HELD_ATTRIBUTES) {
      const value = text(read(values, securityId, defs.get(code)));
      if (value) attributes[code] = value;
    }
    out.set(securityId, attributes);
  }
  return out;
}

async function securitiesOf(supabase: SupabaseClient, positionIds: string[], asOf: string, knowledge: string): Promise<Map<string, string>> {
  const [down, up] = await Promise.all([
    links(supabase, 'POSITION_SECURITY', 'parent_entity_id', positionIds, asOf, knowledge),
    links(supabase, 'POSITION_SECURITY', 'child_entity_id', positionIds, asOf, knowledge),
  ]);
  const ids = new Set(positionIds);
  const out = new Map<string, string>();
  for (const row of down) if (ids.has(row.parent_entity_id)) out.set(row.parent_entity_id, row.child_entity_id);
  for (const row of up) if (ids.has(row.child_entity_id) && !out.has(row.child_entity_id)) out.set(row.child_entity_id, row.parent_entity_id);
  return out;
}

/** The positions the engine keeps, by book and basis. */
export async function loadKeptPositions(supabase: SupabaseClient, basis?: string | null): Promise<Array<{ bookId: string; basis: string; positionId: string }>> {
  const { data, error } = await supabase.rpc('accounting_kept_positions', { p_basis_code: basis || null });
  if (error) throw fail(error);
  return (Array.isArray(data) ? data : []) as Array<{ bookId: string; basis: string; positionId: string }>;
}

export interface AccountingFacilitySummary {
  securityId: string;
  code: string;
  name: string;
  holders: Array<{ bookId: string; positionId: string; basis: string }>;
  /** Left out of the list by the caller's view scope: still opened by a link, never listed. */
  outsideScope?: boolean;
}

/** The facilities the engine's positions hang off, each with its holders across books. */
export async function loadAccountingFacilities(supabase: SupabaseClient, asOf?: string | null, knowledge?: string | null): Promise<AccountingFacilitySummary[]> {
  const kept = await loadKeptPositions(supabase);
  if (!kept.length) return [];
  const day = (asOf || new Date().toISOString()).slice(0, 10);
  const security = await securitiesOf(supabase, [...new Set(kept.map((row) => row.positionId))], day, knowledge || new Date().toISOString());
  const byFacility = new Map<string, AccountingFacilitySummary['holders']>();
  for (const row of kept) {
    const id = security.get(row.positionId);
    if (!id) continue;
    byFacility.set(id, [...(byFacility.get(id) || []), row]);
  }
  const names = new Map((await loadEntityStates(supabase, [...byFacility.keys()])).map((row) => [row.id, row]));
  return [...byFacility.entries()]
    .map(([securityId, holders]) => ({ securityId, code: names.get(securityId)?.entity_code || '', name: names.get(securityId)?.entity_name || names.get(securityId)?.entity_code || securityId, holders }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One position in one book: its roll-forward, activity, terms and values on file. */
export async function loadAccountingPosition(
  supabase: SupabaseClient,
  input: { bookId: string; positionId: string; basis: string; from: string; to: string; knowledge?: string | null; runId?: string | null },
): Promise<AccountingPositionView> {
  const knowledge = input.knowledge || new Date().toISOString();
  const args = { p_basis_code: input.basis, p_from: input.from, p_to: input.to, p_book_id: input.bookId, p_position_ids: [input.positionId], ...(input.runId ? { p_run_id: input.runId } : {}) };
  const [roll, activity, states, onFile, security] = await Promise.all([
    supabase.rpc('accounting_rollforward', args),
    supabase.rpc('accounting_activity', args),
    loadEntityStates(supabase, [input.positionId, input.bookId]),
    onFileFor(supabase, [input.positionId], input.to, knowledge),
    securitiesOf(supabase, [input.positionId], input.to, knowledge),
  ]);
  if (roll.error) throw fail(roll.error);
  if (activity.error) throw fail(activity.error);
  const rollforward = roll.data as RollforwardData;
  const securityId = security.get(input.positionId) || null;
  const securityRow = securityId ? (await loadEntityStates(supabase, [securityId]))[0] : null;
  const [held, principal] = await Promise.all([
    securityId ? heldTerms(supabase, [securityId], input.to, knowledge) : null,
    // The loan's terms and dated principal rows, for the forward principal schedule (no curves: it holds the index where it is).
    securityId ? loadSecurityTermRecords(supabase, { securityIds: [securityId], asOf: input.to, knowledge: input.knowledge || null, schedule: true, curves: false }) : null,
  ]);
  const securityTerms = securityId ? held?.get(securityId) : undefined;
  const position = states.find((row) => row.id === input.positionId);
  const book = rollforward.books.find((row) => row.bookId === input.bookId);
  return {
    bookId: input.bookId,
    bookName: book?.bookName || states.find((row) => row.id === input.bookId)?.entity_name || '',
    basis: input.basis,
    from: input.from,
    to: input.to,
    canManage: Boolean(book?.canManage),
    position: { id: input.positionId, code: position?.entity_code || '', ...heldName({ positionName: position?.entity_name || position?.entity_code || input.positionId, securityName: securityRow?.entity_name, attributes: securityTerms }) },
    security: securityRow ? { id: securityRow.id, name: securityRow.entity_name || securityRow.entity_code } : null,
    setup: {
      ...(rollforward.setup || { accounts: [], accountMap: [] }),
      policies: await withElections(supabase, rollforward.setup?.policies, {
        books: [input.bookId], positions: [input.positionId], securities: securityId ? [securityId] : [],
      }, [input.basis], input.to, knowledge),
    },
    rollforward,
    activity: activity.data as ActivityData,
    onFile: onFile[input.positionId] || {},
    principalTerms: securityId && principal ? { security: principal.securities.get(securityId) || null, contracts: principal.contracts.get(securityId) || [], schedule: principal.schedules.get(securityId) || [] } : null,
  };
}

/** The facility's holders on the basis asked for (GAAP first when none is), as known at an instant. */
async function facilityHolders(supabase: SupabaseClient, securityId: string, basisAsked: string | null | undefined, to: string, knowledge: string) {
  const facilities = await loadAccountingFacilities(supabase, to, knowledge);
  const facility = facilities.find((row) => row.securityId === securityId);
  if (!facility) return null;
  const bases = [...new Set(facility.holders.map((holder) => holder.basis))].sort((a, b) => Number(b === 'GAAP') - Number(a === 'GAAP') || a.localeCompare(b));
  const basis = basisAsked && bases.includes(basisAsked) ? basisAsked : bases[0];
  return { facility, basis, holders: facility.holders.filter((holder) => holder.basis === basis) };
}

/** Per-book reads added together: every list is rows that carry their book, so they concatenate. */
function mergeByBook<T extends object>(parts: T[]): T {
  if (parts.length === 1) return parts[0];
  const out: Record<string, unknown> = {};
  for (const part of parts) {
    for (const [key, value] of Object.entries(part as Record<string, unknown>)) {
      if (Array.isArray(value)) out[key] = [...((out[key] as unknown[]) || []), ...value];
      else if (out[key] == null) out[key] = value;
    }
  }
  return out as T;
}

/**
 * A facility as the top bar's Known reads it. Known now (or none) is the live books. An earlier Known
 * reads each holder's book as known then (its as-known run, worked out by a job like a book's), and the
 * facility's contracts and values as they were on record then, so a rate changed later is in neither.
 */
export async function readAccountingFacility(
  supabase: SupabaseClient,
  input: { securityId: string; basis?: string | null; from: string; to: string; knowledge?: string | null },
): Promise<{ view: AccountingFacilityView | null; known: KnownBooks }> {
  if (!input.knowledge) return { view: await loadAccountingFacility(supabase, input), known: { status: 'LIVE' } };
  const found = await facilityHolders(supabase, input.securityId, input.basis, input.to, input.knowledge);
  if (!found) return { view: null, known: { status: 'LIVE' } };
  const bookIds = [...new Set(found.holders.map((holder) => holder.bookId))];
  const each = await Promise.all(bookIds.map((bookId) => knownBooksFor(supabase, bookId, found.basis, input.knowledge)));
  const pending = each.find((known) => known.status === 'PENDING');
  if (pending) return { view: null, known: pending };
  const failed = each.find((known) => known.status === 'FAILED');
  if (failed) return { view: null, known: failed };
  // A holder's book the engine did not keep then is left out; with none kept, there is nothing to read.
  const runs: Record<string, { runId: string; knowledgeAt: string; finishedAt: string }> = {};
  each.forEach((known, index) => { if (known.status === 'READY') runs[bookIds[index]] = known; });
  if (!Object.keys(runs).length) return { view: null, known: each.find((known) => known.status === 'NONE') || { status: 'LIVE' } };
  const ready = Object.values(runs);
  return {
    view: await loadAccountingFacility(supabase, { ...input, basis: found.basis, runs }),
    known: { status: 'READY', runId: ready[0].runId, knowledgeAt: ready[0].knowledgeAt, finishedAt: ready.map((run) => run.finishedAt).sort().slice(-1)[0] },
  };
}

/**
 * A facility across the books that hold it: their roll-forwards, accrual segments, the facility's contracts.
 * With `runs` (by book), each holder's book is read from its as-known run and books without one are left
 * out; the contracts and values are read as known at `knowledge` either way.
 */
export async function loadAccountingFacility(
  supabase: SupabaseClient,
  input: { securityId: string; basis?: string | null; from: string; to: string; knowledge?: string | null; runs?: Record<string, { runId: string; knowledgeAt: string; finishedAt: string }> | null },
): Promise<AccountingFacilityView | null> {
  const knowledge = input.knowledge || new Date().toISOString();
  const found = await facilityHolders(supabase, input.securityId, input.basis, input.to, knowledge);
  if (!found) return null;
  const { facility, basis } = found;
  const runs = input.runs || null;
  const holders = runs ? found.holders.filter((holder) => runs[holder.bookId]) : found.holders;
  const positionIds = [...new Set(holders.map((holder) => holder.positionId))];
  const bookIds = [...new Set(holders.map((holder) => holder.bookId))];
  const period = { p_basis_code: basis, p_from: input.from, p_to: input.to };
  // Live: one read over every holder's position. As known: one read per book, each from its own run.
  const ledgerReads = (fn: string) => (runs
    ? bookIds.map((bookId) => supabase.rpc(fn, { ...period, p_book_id: bookId, p_position_ids: holders.filter((holder) => holder.bookId === bookId).map((holder) => holder.positionId), p_run_id: runs[bookId].runId }))
    : [supabase.rpc(fn, { ...period, p_book_id: null, p_position_ids: positionIds })]);
  const [rolls, activities, states, onFile, terms, setup, listings] = await Promise.all([
    Promise.all(ledgerReads('accounting_rollforward')),
    Promise.all(ledgerReads('accounting_activity')),
    loadEntityStates(supabase, [...positionIds, ...bookIds]),
    onFileFor(supabase, positionIds, input.to, knowledge),
    loadSecurityTermRecords(supabase, { securityIds: [input.securityId], asOf: input.to, knowledge: input.knowledge || null, schedule: true }),
    supabase.rpc('accounting_setup', { p_client_id: null }),
    // Each holder's book's transaction listing, kept to the holders' positions below.
    Promise.all(bookIds.map((bookId) => supabase.rpc('accounting_transactions', { p_book_id: bookId, p_basis_code: basis, p_from: input.from, p_to: input.to, ...(runs ? { p_run_id: runs[bookId].runId } : {}) }))),
  ]);
  for (const read of [...rolls, ...activities]) if (read.error) throw fail(read.error);
  const rollforward = mergeByBook(rolls.map((read) => read.data as RollforwardData));
  const held = mergeByBook(activities.map((read) => read.data as ActivityData));
  const asKnown = runs ? Object.values(runs) : [];
  const name = (id: string) => states.find((row) => row.id === id)?.entity_name || states.find((row) => row.id === id)?.entity_code || id;
  const books = new Map(rollforward.books.map((book) => [book.bookId, book]));
  const visible = holders.filter((holder) => books.has(holder.bookId));
  const transactions = holderTransactions(listings, new Set(positionIds));
  // The global facility on file on each day the share is drawn for: the period's ends, month ends and each day our face moved.
  const moveDays = [
    ...(held.lots || []).map((lot) => String(lot.tradeDate || '').slice(0, 10)),
    ...(held.faceMoves || []).filter((item) => Math.abs(Number(item.face)) >= 0.005).map((item) => String(item.date).slice(0, 10)),
  ].filter(Boolean);
  const global = await globalOnFile(supabase, input.securityId, globalReadDays(input.from, input.to, moveDays), input.to, knowledge).catch(() => null);
  // The facility's own elections, and its holders' books', in front of the client's policies.
  const policies = setup.error ? [] : await withElections(supabase,
    (setup.data as { setup?: { policies?: PolicyRow[] } } | null)?.setup?.policies,
    { securities: [input.securityId], books: bookIds }, [basis], input.to, knowledge);
  return {
    security: { id: input.securityId, code: facility.code, name: facility.name },
    asKnown: asKnown.length ? { knowledgeAt: asKnown[0].knowledgeAt, finishedAt: asKnown.map((run) => run.finishedAt).sort().slice(-1)[0] } : null,
    basis,
    from: input.from,
    to: input.to,
    canManage: visible.some((holder) => books.get(holder.bookId)?.canManage),
    holders: visible
      .map((holder) => ({ bookId: holder.bookId, bookName: books.get(holder.bookId)?.bookName || name(holder.bookId), positionId: holder.positionId, positionName: name(holder.positionId), canManage: Boolean(books.get(holder.bookId)?.canManage) }))
      .sort((a, b) => a.bookName.localeCompare(b.bookName) || a.positionName.localeCompare(b.positionName)),
    setup: rollforward.setup || { accounts: [], accountMap: [] },
    rollforward,
    segments: held.segments,
    split: aalRulesOf(terms.securities.get(input.securityId)),
    securityTerms: securityTermsOf(terms.securities.get(input.securityId)?.attributes),
    // What the forward principal schedule is run from: the security's terms and its dated principal rows.
    principalTerms: { security: terms.securities.get(input.securityId) || null, contracts: terms.contracts.get(input.securityId) || [], schedule: terms.schedules.get(input.securityId) || [] },
    coupons: bondCouponsOf(terms.securities.get(input.securityId), input.to),
    // The policies in force, so the facility's own discount amortization choice can be shown and set.
    policies,
    bases: setup.error ? [] : (((setup.data as { setup?: { bases?: Array<{ code: string; label: string; kind: string }> } } | null)?.setup?.bases) || []),
    contracts: (terms.contracts.get(input.securityId) || []).map((contract) => ({ id: contract.id, name: contract.name || contract.id, attributes: contract.attributes as Record<string, string | null> })),
    onFile,
    ledger: {
      lines: held.lines || [],
      broughtForward: held.broughtForward || [],
      accrualDays: held.accrualDays || [],
      lots: held.lots || [],
      reliefs: held.reliefs || [],
      faceMoves: held.faceMoves || [],
    },
    transactions,
    global,
    eventTypes: setup.error ? [] : (((setup.data as { setup?: { eventTypes?: Setup['eventTypes'] } } | null)?.setup?.eventTypes) || []),
  };
}

const GLOBAL_CODES = ['CURRENT_OUTSTANDING_AMOUNT', 'GLOBAL_COMMITMENT_AMOUNT', 'FACILITY_ROLE'];

/**
 * The facility's global values on file (outstanding, commitment, our role) on each day asked for, as known
 * on the Knowledge date. The last day asked for is the end day, whose values the page shows with their dates.
 */
async function globalOnFile(supabase: SupabaseClient, securityId: string, days: string[], endDay: string, knowledge: string): Promise<GlobalOnFile> {
  const defs = await defsFor(supabase, GLOBAL_CODES);
  const reads = await Promise.all(days.map(async (day) => ({ day, values: await valuesFor(supabase, [securityId], defs, day, knowledge) })));
  const at = (values: Awaited<ReturnType<typeof valuesFor>>, code: string) => read(values, securityId, defs.get(code));
  const end = reads.find((item) => item.day === endDay)?.values || new Map();
  const outstanding = numeric(at(end, 'CURRENT_OUTSTANDING_AMOUNT'));
  const commitment = numeric(at(end, 'GLOBAL_COMMITMENT_AMOUNT'));
  const role = text(at(end, 'FACILITY_ROLE'));
  const fromOf = (code: string) => { const row = at(end, code); return row?.valid_from ? String(row.valid_from).slice(0, 10) : null; };
  return {
    outstanding: outstanding == null ? null : { value: outstanding, from: fromOf('CURRENT_OUTSTANDING_AMOUNT') },
    commitment: commitment == null ? null : { value: commitment, from: fromOf('GLOBAL_COMMITMENT_AMOUNT') },
    role: role ? { value: role, from: fromOf('FACILITY_ROLE') } : null,
    history: reads.map(({ day, values }) => ({ date: day, outstanding: numeric(at(values, 'CURRENT_OUTSTANDING_AMOUNT')), commitment: numeric(at(values, 'GLOBAL_COMMITMENT_AMOUNT')) })),
  };
}

/** The security's own maturity, currency and payment frequency, as the facility's tabs read them. */
function securityTermsOf(attributes: Record<string, unknown> | undefined): { maturity: string | null; currency: string | null; frequency: string | null } {
  const text = (code: string) => { const value = attributes?.[code]; return value == null || String(value).trim() === '' ? null : String(value).trim(); };
  return { maturity: text('MATURITY_DATE')?.slice(0, 10) || null, currency: text('CURRENCY'), frequency: text('INTEREST_PAYMENT_FREQUENCY')?.toUpperCase() || null };
}

/** The holders' books' transaction listings added together, kept to the holders' positions; null when none could be read. */
function holderTransactions(listings: ReadonlyArray<{ data: unknown; error: unknown }>, positionIds: Set<string>): TransactionsData | null {
  const read = listings.filter((listing) => !listing.error && listing.data).map((listing) => listing.data as TransactionsData);
  if (!read.length) return null;
  const held = (id: string | null) => Boolean(id && positionIds.has(id));
  return {
    entries: read.flatMap((data) => data.entries.filter((entry) => held(entry.positionId))).sort((a, b) => a.date.localeCompare(b.date)),
    accruals: read.flatMap((data) => data.accruals.filter((row) => held(row.positionId))),
    reliefs: read.flatMap((data) => data.reliefs.filter((relief) => held(relief.positionId))),
  };
}

/** The book a position is read in when none is named: a book keeping it on GAAP, else any. */
async function keptIn(supabase: SupabaseClient, positionId: string): Promise<{ bookId: string; basis: string } | null> {
  const kept = (await loadKeptPositions(supabase)).filter((row) => row.positionId === positionId);
  return kept.find((row) => row.basis === 'GAAP') || kept[0] || null;
}

/** read_surface for a position: its tabs in the book that keeps it, for the month to As Of. */
export async function readAccountingPositionTabs(supabase: SupabaseClient, positionId: string, asOfDate?: string | null, knowledgeDate?: string | null) {
  const period = periodFor(null, null, asOfDate || new Date().toISOString().slice(0, 10));
  const kept = await keptIn(supabase, positionId);
  if (!kept || !period.from || !period.to) return positionTabs(null);
  const knowledge = knownOf(knowledgeDate);
  const known = await knownBooksFor(supabase, kept.bookId, kept.basis, knowledge);
  if (known.status !== 'LIVE' && known.status !== 'READY') return positionTabs(null);
  return positionTabs(await loadAccountingPosition(supabase, { bookId: kept.bookId, positionId, basis: kept.basis, from: period.from, to: period.to, knowledge, runId: known.status === 'READY' ? known.runId : null }));
}

export async function coversPosition(supabase: SupabaseClient, positionId: string): Promise<boolean> {
  return Boolean(await keptIn(supabase, positionId));
}

/** Whether a security has a position the engine keeps linked to it, either way round. */
export async function coversFacility(supabase: SupabaseClient, securityId: string): Promise<boolean> {
  const day = new Date().toISOString();
  const [down, up] = await Promise.all([
    links(supabase, 'POSITION_SECURITY', 'child_entity_id', [securityId], day.slice(0, 10), day),
    links(supabase, 'POSITION_SECURITY', 'parent_entity_id', [securityId], day.slice(0, 10), day),
  ]);
  const positions = new Set([...down.map((row) => row.parent_entity_id), ...up.map((row) => row.child_entity_id)]);
  if (!positions.size) return false;
  return (await loadKeptPositions(supabase)).some((row) => positions.has(row.positionId));
}

/** read_surface for a facility: its tabs for the month to As Of. */
export async function readAccountingFacilityTabs(supabase: SupabaseClient, securityId: string, asOfDate?: string | null, knowledgeDate?: string | null) {
  const period = periodFor(null, null, asOfDate || new Date().toISOString().slice(0, 10));
  if (!period.from || !period.to) return facilityTabs(null);
  return facilityTabs((await readAccountingFacility(supabase, { securityId, from: period.from, to: period.to, knowledge: knownOf(knowledgeDate) })).view);
}
