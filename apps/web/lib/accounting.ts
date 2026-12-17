/**
 * Accounting on the page: the queries and changes the Accounting page makes.
 * What each tab shows and tells the assistant is built in
 * packages/graphql/src/lib/accounting/tabs.ts. See docs/INVESTMENT_ACCOUNTING.md.
 */

import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { CREATE_ENTITY_MUTATION, UPDATE_ENTITY_MUTATION } from '@/lib/graphql';
import type { AccountingFacilityView, AccountingPositionView, facilityTabs, positionParts, positionTabs } from '@tapestrai/graphql/src/lib/accounting/position-tabs';
import type { AccountingFacilitySummary } from '@tapestrai/graphql/src/lib/accounting/read';
import type { GlBatchFile } from '@tapestrai/graphql/src/lib/accounting/gl-feed';
import type { NavStatementRead } from '@tapestrai/graphql/src/lib/accounting/nav-statement';
import type { BookHolding } from '@tapestrai/graphql/src/lib/accounting/book-tree';
import type { AccountingBookSummary, AccountingBookView, accountingTabs, bookParts } from '@tapestrai/graphql/src/lib/accounting/tabs';
import type { lotTabs } from '@tapestrai/graphql/src/lib/accounting/lot-tabs';
import type { AccountingSetupView, EngineView, setupTabs } from '@tapestrai/graphql/src/lib/accounting/setup-tabs';
import type { WorkflowsView } from '@tapestrai/graphql/src/lib/accounting/workflow-tabs';
import type { Holding, WorkflowPlan } from '@tapestrai/graphql/src/lib/accounting/workflows';
import type { JournalDeskView, journalDeskTabs } from '@tapestrai/graphql/src/lib/accounting/journal-desk';
import type { NoticeCorrections, NoticeDeskView, NoticeView, noticeDeskTabs, noticeTabs } from '@tapestrai/graphql/src/lib/accounting/notice-desk';
import { supabaseBrowserClient } from '@/lib/supabase-browser';
import { storageFileName } from '@/lib/support';

export type AccountingTabs = ReturnType<typeof accountingTabs>;
export type PositionTabs = ReturnType<typeof positionTabs>;
/** The figure sets a book's and a position's tabs are drawn from, taken back out of the published tabs. */
export type AccountingParts = ReturnType<typeof bookParts>;
export type PositionParts = ReturnType<typeof positionParts>;
export type FacilityTabs = ReturnType<typeof facilityTabs>;
export type LotTabs = ReturnType<typeof lotTabs>;
export type SetupTabs = ReturnType<typeof setupTabs>;
export type { AccountingFacilitySummary };

const BOOKS = `query AccountingBooks($asOfDate: Date, $knowledgeDate: DateTime) { accountingBooks(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const BOOK = `query AccountingBook($bookId: ID!, $basis: String!, $from: Date, $asOfDate: Date, $knowledgeDate: DateTime) { accountingBook(bookId: $bookId, basis: $basis, from: $from, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const NAV_STATEMENT = `query AccountingNavStatement($bookId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) { accountingNavStatement(bookId: $bookId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const POSITION = `query AccountingPosition($bookId: ID!, $positionId: ID!, $basis: String!, $from: Date, $asOfDate: Date, $knowledgeDate: DateTime) { accountingPosition(bookId: $bookId, positionId: $positionId, basis: $basis, from: $from, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const FACILITIES = `query AccountingFacilities($asOfDate: Date, $knowledgeDate: DateTime) { accountingFacilities(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const FACILITY = `query AccountingFacility($securityId: ID!, $basis: String, $from: Date, $asOfDate: Date, $knowledgeDate: DateTime) { accountingFacility(securityId: $securityId, basis: $basis, from: $from, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;

/** The top bar's dates: As Of ends the period read, Known says which version of the books is read. */
export interface AccountingDates { asOfDate: string; knowledgeDate: string }
const SETUP = `query AccountingSetup { accountingSetup }`;
const ENGINE = `query AccountingEngine($knowledge: String) { accountingEngine(knowledge: $knowledge) }`;
const FUNDS = `query AccountingFunds { funds(pagination: { first: 500 }) { edges { node { id entityCode entityName } } } }`;

const RESULT = `ok data errors { message code }`;
const SET_COVERAGE = `mutation SetAccountingCoverage($bookId: ID!, $basis: String!, $mode: String!, $startsOn: Date!, $positionId: ID, $note: String) {
  setAccountingCoverage(bookId: $bookId, basis: $basis, mode: $mode, startsOn: $startsOn, positionId: $positionId, note: $note) { ${RESULT} }
}`;
const RUN = `mutation RunAccounting($bookId: ID!, $basis: String) { runAccounting(bookId: $bookId, basis: $basis) { ${RESULT} } }`;
const LOCK = `mutation LockAccountingDay($bookId: ID!, $basis: String!, $through: Date!, $note: String) {
  lockAccountingDay(bookId: $bookId, basis: $basis, through: $through, note: $note) { ${RESULT} }
}`;
const CLOSE_PERIOD = `mutation CloseAccountingPeriod($bookId: ID!, $basis: String!, $periodEnd: Date!, $action: String!, $note: String) {
  closeAccountingPeriod(bookId: $bookId, basis: $basis, periodEnd: $periodEnd, action: $action, note: $note) { ${RESULT} }
}`;

const SET_POLICY = `mutation SetAccountingPolicy($basis: String!, $key: String!, $value: String!, $bookId: ID, $positionId: ID, $validFrom: Date, $securityId: ID) {
  setAccountingPolicy(basis: $basis, key: $key, value: $value, bookId: $bookId, positionId: $positionId, validFrom: $validFrom, securityId: $securityId) { ${RESULT} }
}`;

interface Result { ok: boolean; data: unknown; errors: Array<{ message: string; code: string }> }

function problem(error: unknown): string {
  if (!error) return '';
  const message = (error as { message?: string }).message || String(error);
  return message.replace(/^\[GraphQL\]\s*/, '');
}

export interface AccountingBasis { code: string; label: string; kind: string; engineReady: boolean }

export async function loadAccountingBooks(dates: AccountingDates): Promise<{ books: AccountingBookSummary[]; outside: AccountingBookSummary[]; holdings: BookHolding[]; bases: AccountingBasis[]; outsideScope: number; error: string }> {
  const result = await graphqlQuery<{ accountingBooks: { books: AccountingBookSummary[]; outside?: AccountingBookSummary[]; holdings?: BookHolding[]; bases: AccountingBasis[]; outsideScope?: number } }>(BOOKS, { ...dates }, 'network-only');
  const list = result.data?.accountingBooks;
  return { books: list?.books || [], outside: list?.outside || [], holdings: list?.holdings || [], bases: list?.bases || [], outsideScope: list?.outsideScope || 0, error: problem(result.error) };
}

const GL_LEDGER_SET = `mutation($bookId: ID!, $code: String!, $name: String!, $grain: String) { setExternalLedger(bookId: $bookId, code: $code, name: $name, grain: $grain) { ${RESULT} } }`;
const GL_CHART_LOAD = `mutation($bookId: ID!, $ledgerId: ID!, $accounts: JSON!) { loadExternalAccounts(bookId: $bookId, ledgerId: $ledgerId, accounts: $accounts) { ${RESULT} } }`;
const GL_ENTITY_SET = `mutation($bookId: ID!, $ledgerId: ID!, $entity: String!) { setGlEntity(bookId: $bookId, ledgerId: $ledgerId, entity: $entity) { ${RESULT} } }`;
const GL_MAPPING_SET = `mutation($bookId: ID!, $ledgerId: ID!, $account: String!, $theirAccount: String!, $validFrom: Date, $everyBook: Boolean) { setGlMapping(bookId: $bookId, ledgerId: $ledgerId, account: $account, theirAccount: $theirAccount, validFrom: $validFrom, everyBook: $everyBook) { ${RESULT} } }`;
const GL_BATCH_BUILD = `mutation($bookId: ID!, $basis: String!, $ledgerId: ID!, $through: Date!) { buildGlBatch(bookId: $bookId, basis: $basis, ledgerId: $ledgerId, through: $through) { ${RESULT} } }`;
const GL_BATCH_MARK = `mutation($batchId: ID!, $status: String!, $note: String) { markGlBatch(batchId: $batchId, status: $status, note: $note) { ${RESULT} } }`;
const GL_BATCH = `query AccountingGlBatch($batchId: ID!) { accountingGlBatch(batchId: $batchId) }`;
/** Records or changes a general ledger the client keeps outside the platform. */
export const setExternalLedger = (bookId: string, code: string, name: string, grain: string) => change(GL_LEDGER_SET, 'setExternalLedger', { bookId, code, name, grain });
/** Loads the other ledger's chart of accounts, replacing the one loaded before. */
export const loadExternalAccounts = (bookId: string, ledgerId: string, accounts: Array<{ code: string; name: string }>) => change(GL_CHART_LOAD, 'loadExternalAccounts', { bookId, ledgerId, accounts });
export const setGlEntity = (bookId: string, ledgerId: string, entity: string) => change(GL_ENTITY_SET, 'setGlEntity', { bookId, ledgerId, entity });
/** Maps one of our accounts to the other ledger's from a day; a new row, never a change. */
export const setGlMapping = (bookId: string, ledgerId: string, account: string, theirAccount: string, validFrom: string | null) => change(GL_MAPPING_SET, 'setGlMapping', { bookId, ledgerId, account, theirAccount, validFrom, everyBook: true });
export const buildGlBatch = (bookId: string, basis: string, ledgerId: string, through: string) => change(GL_BATCH_BUILD, 'buildGlBatch', { bookId, basis, ledgerId, through });
export const markGlBatch = (batchId: string, status: string, note: string | null) => change(GL_BATCH_MARK, 'markGlBatch', { batchId, status, note });
/** One batch with its lines, for the file. */
export async function loadGlBatch(batchId: string): Promise<{ batch: GlBatchFile | null; error: string }> {
  const result = await graphqlQuery<{ accountingGlBatch: GlBatchFile }>(GL_BATCH, { batchId }, 'network-only');
  return { batch: result.data?.accountingGlBatch || null, error: problem(result.error) };
}

const ADMIN_BALANCES = `query AccountingAdminBalances($bookId: ID!, $to: Date!, $excludingRef: String) { accountingAdminBalances(bookId: $bookId, to: $to, excludingRef: $excludingRef) }`;
/** What is loaded from the administrator on each of its accounts to a day, leaving one journal out. */
export async function loadAdminBalances(bookId: string, to: string, excludingRef: string | null): Promise<{ balances: Array<{ adminAccount: string; balance: number }>; laterJournals: number; error: string }> {
  const result = await graphqlQuery<{ accountingAdminBalances: { balances: Array<{ adminAccount: string; balance: number }>; laterJournals: number } }>(ADMIN_BALANCES, { bookId, to, excludingRef }, 'network-only');
  return { balances: result.data?.accountingAdminBalances?.balances || [], laterJournals: Number(result.data?.accountingAdminBalances?.laterJournals) || 0, error: problem(result.error) };
}

/** Where the books as known at a past Known stand: the live books, worked out, or being worked out. */
export type KnownBooks =
  | { status: 'LIVE' }
  | { status: 'READY'; runId: string; knowledgeAt: string }
  | { status: 'PENDING'; knowledgeAt: string }
  | { status: 'NONE' | 'FAILED'; knowledgeAt: string; reason: string };

/** What the page says while it has no books to show for a past Known; null when it is simply loading. */
export function knownNote(known: KnownBooks): string | null {
  const at = 'knowledgeAt' in known ? new Date(known.knowledgeAt).toLocaleString() : '';
  if (known.status === 'PENDING') return `Working out the books as known at ${at} from what was on record then…`;
  if (known.status === 'NONE') return `No books as known at ${at}: ${known.reason} Set Known later, or clear it for the live books.`;
  if (known.status === 'FAILED') return `The books as known at ${at} could not be worked out: ${known.reason}`;
  return null;
}

export async function loadAccountingBook(bookId: string, basis: string, from: string | null, dates: AccountingDates): Promise<{ view: AccountingBookView | null; tabs: AccountingTabs | null; known: KnownBooks; error: string }> {
  const result = await graphqlQuery<{ accountingBook: { view: AccountingBookView | null; tabs: AccountingTabs; known?: KnownBooks } | null }>(BOOK, { bookId, basis, from, ...dates }, 'network-only');
  const book = result.data?.accountingBook;
  return { view: book?.view || null, tabs: book?.view ? book.tabs : null, known: book?.known || { status: 'LIVE' }, error: problem(result.error) };
}

/** The fund's full NAV statement for a book (the Reconciliation page's), read apart from the book so the book shows first. */
export async function loadBookNavStatement(bookId: string, dates: AccountingDates): Promise<NavStatementRead> {
  const result = await graphqlQuery<{ accountingNavStatement: NavStatementRead | null }>(NAV_STATEMENT, { bookId, ...dates }, 'network-only');
  return result.data?.accountingNavStatement || { status: 'UNAVAILABLE', reason: problem(result.error) || 'The NAV statement could not be read.' };
}

export async function loadAccountingPosition(bookId: string, positionId: string, basis: string, from: string, dates: AccountingDates): Promise<{ view: AccountingPositionView | null; tabs: PositionTabs | null; known: KnownBooks; error: string }> {
  const result = await graphqlQuery<{ accountingPosition: { view: AccountingPositionView | null; tabs: PositionTabs; known?: KnownBooks } | null }>(POSITION, { bookId, positionId, basis, from, ...dates }, 'network-only');
  const position = result.data?.accountingPosition;
  return { view: position?.view || null, tabs: position?.view ? position.tabs : null, known: position?.known || { status: 'LIVE' }, error: problem(result.error) };
}

export async function loadAccountingFacilities(dates: AccountingDates): Promise<{ facilities: AccountingFacilitySummary[]; error: string }> {
  const result = await graphqlQuery<{ accountingFacilities: AccountingFacilitySummary[] }>(FACILITIES, { ...dates }, 'network-only');
  return { facilities: result.data?.accountingFacilities || [], error: problem(result.error) };
}

export async function loadAccountingFacility(securityId: string, basis: string | null, from: string, dates: AccountingDates): Promise<{ view: AccountingFacilityView | null; tabs: FacilityTabs | null; known: KnownBooks; error: string }> {
  const result = await graphqlQuery<{ accountingFacility: { view: AccountingFacilityView | null; tabs: FacilityTabs; known?: KnownBooks } | null }>(FACILITY, { securityId, basis, from, ...dates }, 'network-only');
  const facility = result.data?.accountingFacility;
  return { view: facility?.view || null, tabs: facility?.view ? facility.tabs : null, known: facility?.known || { status: 'LIVE' }, error: problem(result.error) || (result.data && !facility ? 'No position the engine keeps is linked to this facility, or you cannot see it.' : '') };
}

export async function loadAccountingSetup(): Promise<{ view: AccountingSetupView | null; tabs: SetupTabs | null; error: string }> {
  const result = await graphqlQuery<{ accountingSetup: { view: AccountingSetupView; tabs: SetupTabs } | null }>(SETUP, {}, 'network-only');
  return { view: result.data?.accountingSetup?.view || null, tabs: result.data?.accountingSetup?.tabs || null, error: problem(result.error) };
}

/** The client's accounting engine as known at the Known date: shown as a banner on every Accounting screen while it is off. */
export async function loadAccountingEngine(knowledge: string | null): Promise<EngineView | null> {
  const result = await graphqlQuery<{ accountingEngine: EngineView | null }>(ENGINE, { knowledge }, 'network-only');
  return result.data?.accountingEngine || null;
}

interface EntityResult { entity: { id: string } | null; errors: Array<{ message: string }> }

/**
 * Saves a facility's interest contract: changes one, or adds one under the security. Blank fields are
 * left as they are on a change. The holders' books take it at their next run.
 */
export async function saveInterestContract(input: { securityId: string; contractId: string | null; name: string; attributes: Record<string, string>; asOf: string }): Promise<{ id: string | null; error: string }> {
  const attributes = Object.fromEntries(Object.entries(input.attributes).filter(([, value]) => value.trim() !== '').map(([code, value]) => [code, value.trim()]));
  if (input.contractId) {
    const result = await graphqlMutation<{ updateEntity: EntityResult }>(UPDATE_ENTITY_MUTATION, { input: { id: input.contractId, entityName: input.name, attributes, asOfDate: input.asOf } });
    return { id: input.contractId, error: problem(result.error) || result.data?.updateEntity?.errors?.[0]?.message || '' };
  }
  // The contract's values hold from its effective day, or the screen's day when that is earlier, so a
  // contract added for a past period is read for that period and a future one still lists today.
  const effective = attributes.CONTRACT_EFFECTIVE_DATE || input.asOf;
  const valuesFrom = effective < input.asOf ? effective : input.asOf;
  const relationship = { parentEntityId: input.securityId, childEntityId: input.securityId, relationshipType: 'SECURITY_CONTRACT', relationshipCode: 'SECURITY_CONTRACT', isPrimary: false, validFrom: valuesFrom };
  const result = await graphqlMutation<{ createEntity: EntityResult }>(CREATE_ENTITY_MUTATION, {
    input: {
      entityCode: `INT-${Date.now().toString(36).toUpperCase()}`,
      entityName: input.name,
      domainCode: 'INTEREST_CONTRACT',
      templateCode: 'INTEREST_CONTRACT_STANDARD',
      description: '',
      attributes,
      asOfDate: valuesFrom,
      parentRelationships: [relationship],
    },
  });
  return { id: result.data?.createEntity?.entity?.id || null, error: problem(result.error) || result.data?.createEntity?.errors?.[0]?.message || (result.data?.createEntity?.entity ? '' : 'The contract was not added.') };
}

export async function loadFunds(): Promise<Array<{ id: string; code: string; name: string }>> {
  const result = await graphqlQuery<{ funds: { edges: Array<{ node: { id: string; entityCode: string; entityName: string } }> } }>(FUNDS, {}, 'cache-first');
  return (result.data?.funds?.edges || []).map((edge) => ({ id: edge.node.id, code: edge.node.entityCode, name: edge.node.entityName })).sort((a, b) => a.name.localeCompare(b.name));
}

async function change(query: string, field: string, variables: Record<string, unknown>): Promise<{ data: unknown; error: string }> {
  const result = await graphqlMutation<Record<string, Result>>(query, variables);
  const outcome = result.data?.[field];
  return { data: outcome?.data ?? null, error: problem(result.error) || outcome?.errors?.[0]?.message || (outcome?.ok ? '' : 'The change was not made.') };
}

export const setAccountingCoverage = (variables: { bookId: string; basis: string; mode: string; startsOn: string; positionId?: string | null; note?: string | null }) =>
  change(SET_COVERAGE, 'setAccountingCoverage', variables);
export const runAccounting = (bookId: string, basis: string | null) => change(RUN, 'runAccounting', { bookId, basis });
/** One step of a month's close: SUBMIT, RETURN, CLOSE or REOPEN. */
export const closeAccountingPeriod = (bookId: string, basis: string, periodEnd: string, action: 'SUBMIT' | 'RETURN' | 'CLOSE' | 'REOPEN', note: string | null) =>
  change(CLOSE_PERIOD, 'closeAccountingPeriod', { bookId, basis, periodEnd, action, note });
const MANUAL_POST = `mutation($bookId: ID!, $date: Date!, $description: String!, $lines: JSON!, $positionId: ID, $options: JSON) {
  postManualJournal(bookId: $bookId, date: $date, description: $description, lines: $lines, positionId: $positionId, options: $options) { ${RESULT} }
}`;
const MANUAL_DECIDE = `mutation($bookId: ID!, $key: String!, $approve: Boolean!, $note: String) {
  decideManualJournal(bookId: $bookId, key: $key, approve: $approve, note: $note) { ${RESULT} }
}`;
const MANUAL_VOID = `mutation($bookId: ID!, $key: String!, $reason: String!) {
  voidManualJournal(bookId: $bookId, key: $key, reason: $reason) { ${RESULT} }
}`;
/** Books a manual journal: lines are { account, amount }, debits positive, adding to zero. */
export const postManualJournal = (bookId: string, date: string, description: string, lines: Array<{ account: string; amount: number }>) =>
  change(MANUAL_POST, 'postManualJournal', { bookId, date, description, lines, positionId: null });
export const decideManualJournal = (bookId: string, key: string, approve: boolean, note: string | null) => change(MANUAL_DECIDE, 'decideManualJournal', { bookId, key, approve, note });
export const voidManualJournal = (bookId: string, key: string, reason: string) => change(MANUAL_VOID, 'voidManualJournal', { bookId, key, reason });
const FUND_BOOK_SET = `mutation($bookId: ID!, $parts: JSON!, $startsOn: Date!, $note: String) { setFundBook(bookId: $bookId, parts: $parts, startsOn: $startsOn, note: $note) { ${RESULT} } }`;
const ADMIN_MAP = `mutation($bookId: ID!, $adminAccount: String!, $account: String!, $everyBook: Boolean) { mapAdminAccount(bookId: $bookId, adminAccount: $adminAccount, account: $account, everyBook: $everyBook) { ${RESULT} } }`;
const ADMIN_LOAD = `mutation($bookId: ID!, $file: JSON!, $entries: JSON!, $checkOnly: Boolean) { loadAdminEntries(bookId: $bookId, file: $file, entries: $entries, checkOnly: $checkOnly) { ${RESULT} } }`;
/** What a load (or a check of one) answers: while anything is unmapped or wrong, nothing is written. */
export interface AdminLoadResult {
  loaded: boolean; entries: number; firstDate: string | null; lastDate: string | null;
  unmapped: Array<{ adminAccount: string; lines: number; debits: number; credits: number }>;
  problems: string[]; problemCount: number; posts?: number; keptBeside?: number; new?: number; changed?: number; same?: number;
}
export const setFundBook = (bookId: string, parts: Record<string, string>, startsOn: string, note: string | null) => change(FUND_BOOK_SET, 'setFundBook', { bookId, parts, startsOn, note });
export const mapAdminAccount = (bookId: string, adminAccount: string, account: string) => change(ADMIN_MAP, 'mapAdminAccount', { bookId, adminAccount, account, everyBook: true });
export const loadAdminEntries = async (bookId: string, file: { name: string }, entries: unknown[], checkOnly: boolean) => {
  const result = await change(ADMIN_LOAD, 'loadAdminEntries', { bookId, file, entries, checkOnly });
  return { data: result.data as AdminLoadResult | null, error: result.error };
};
const HOLDING_SET = `mutation($bookId: ID!, $investeeId: ID!, $method: String!, $share: Float!, $startsOn: Date!, $note: String) { setEntityHolding(bookId: $bookId, investeeId: $investeeId, method: $method, share: $share, startsOn: $startsOn, note: $note) { ${RESULT} } }`;
const PICKUP_POST = `mutation($bookId: ID!, $investeeId: ID!, $basis: String!, $from: Date!, $to: Date!, $capital: Float) { postEntityPickup(bookId: $bookId, investeeId: $investeeId, basis: $basis, from: $from, to: $to, capital: $capital) { ${RESULT} } }`;
/** Records or changes what a book holds in another entity; share is a fraction. */
export const setEntityHolding = (bookId: string, investeeId: string, method: string, share: number, startsOn: string, note: string | null) => change(HOLDING_SET, 'setEntityHolding', { bookId, investeeId, method, share, startsOn, note });
const SELL_DOWN_SET = `mutation($bookId: ID!, $interestCode: String!, $fraction: Float!, $dueOn: Date, $toName: String, $bridge: Boolean, $note: String) { setSellDownPlan(bookId: $bookId, interestCode: $interestCode, fraction: $fraction, dueOn: $dueOn, toName: $toName, bridge: $bridge, note: $note) { ${RESULT} } }`;
/** Records or changes the plan to sell part of an owner's interest on; fraction is the part still to sell, and 0 ends the plan. */
export const setSellDownPlan = (bookId: string, interestCode: string, fraction: number, dueOn: string | null, toName: string | null, bridge: boolean, note: string | null) => change(SELL_DOWN_SET, 'setSellDownPlan', { bookId, interestCode, fraction, dueOn, toName, bridge, note });
/** Books the period's pickup from an entity the book holds. */
const READY_PICKUPS_POST = `mutation($bookId: ID!, $basis: String!, $from: Date!, $to: Date!) { postReadyPickups(bookId: $bookId, basis: $basis, from: $from, to: $to) { ${RESULT} } }`;
/** Books every pickup in the fund's family that is ready for the period. */
export const postReadyPickups = (bookId: string, basis: string, from: string, to: string) => change(READY_PICKUPS_POST, 'postReadyPickups', { bookId, basis, from, to });
export const postEntityPickup = (bookId: string, investeeId: string, basis: string, from: string, to: string, capital: number | null) => change(PICKUP_POST, 'postEntityPickup', { bookId, investeeId, basis, from, to, capital });
const FUND_CLASS_SET = `mutation($bookId: ID!, $input: JSON!) { setFundClass(bookId: $bookId, input: $input) { ${RESULT} } }`;
const FUND_INTEREST_SET = `mutation($bookId: ID!, $input: JSON!) { setFundInterest(bookId: $bookId, input: $input) { ${RESULT} } }`;
const CAPITAL_POST = `mutation($bookId: ID!, $kind: String!, $date: Date!, $amount: Float, $lines: JSON, $detail: JSON, $key: String) { postCapitalEvent(bookId: $bookId, kind: $kind, date: $date, amount: $amount, lines: $lines, detail: $detail, key: $key) { ${RESULT} } }`;
const CAPITAL_CANCEL = `mutation($bookId: ID!, $key: String!, $reason: String!) { cancelCapitalEvent(bookId: $bookId, key: $key, reason: $reason) { ${RESULT} } }`;
/** Records or changes a class of a fund's owners. */
export const setFundClass = (bookId: string, input: Record<string, unknown>) => change(FUND_CLASS_SET, 'setFundClass', { bookId, input });
/** Records or changes one owner's interest in a class. */
export const setFundInterest = (bookId: string, input: Record<string, unknown>) => change(FUND_INTEREST_SET, 'setFundInterest', { bookId, input });
/** Records a capital event; a call or distribution given as one amount is shared among the owners on the server. */
export const postCapitalEvent = (bookId: string, variables: { kind: string; date: string; amount?: number | null; lines?: Array<{ interest: string; amount: number }> | null; detail?: Record<string, unknown> | null; key?: string | null }) => change(CAPITAL_POST, 'postCapitalEvent', { bookId, ...variables });
const INVESTOR_CLOSE = `mutation($bookId: ID!, $date: Date!, $admissions: JSON!, $rate: Float, $interestTo: String, $feeCatchUp: Boolean) { postInvestorClose(bookId: $bookId, date: $date, admissions: $admissions, rate: $rate, interestTo: $interestTo, feeCatchUp: $feeCatchUp) { ${RESULT} } }`;
/** Books an investor close; the server works out the rebalancing, equalisation and fee catch-up. */
export const postInvestorClose = (bookId: string, variables: { date: string; admissions: Array<{ interest: string; amount: number }>; rate: number; interestTo: string; feeCatchUp: boolean }) => change(INVESTOR_CLOSE, 'postInvestorClose', { bookId, ...variables });
const CARRY_TERMS_SET = `mutation($bookId: ID!, $input: JSON!) { setCarryTerms(bookId: $bookId, input: $input) { ${RESULT} } }`;
const FUND_ACCRUAL_POST = `mutation($bookId: ID!, $kind: String!, $basis: String!, $from: Date!, $to: Date!) { postFundAccrual(bookId: $bookId, kind: $kind, basis: $basis, from: $from, to: $to) { ${RESULT} } }`;
/** Records or changes a fund's waterfall terms; rates are fractions. */
const OWNER_ALLOCATION_KEEP = `mutation($bookId: ID!, $basis: String!, $from: Date!, $to: Date!) { keepOwnerAllocation(bookId: $bookId, basis: $basis, from: $from, to: $to) { ${RESULT} } }`;
const OWNER_ALLOCATION_CANCEL = `mutation($bookId: ID!, $basis: String!, $periodEnd: Date!, $reason: String!) { cancelOwnerAllocation(bookId: $bookId, basis: $basis, periodEnd: $periodEnd, reason: $reason) { ${RESULT} } }`;
/** Keeps the period's result as shared among the owners; the server works the shares out. */
export const keepOwnerAllocation = (bookId: string, basis: string, from: string, to: string) => change(OWNER_ALLOCATION_KEEP, 'keepOwnerAllocation', { bookId, basis, from, to });
export const cancelOwnerAllocation = (bookId: string, basis: string, periodEnd: string, reason: string) => change(OWNER_ALLOCATION_CANCEL, 'cancelOwnerAllocation', { bookId, basis, periodEnd, reason });
export const setCarryTerms = (bookId: string, input: Record<string, unknown>) => change(CARRY_TERMS_SET, 'setCarryTerms', { bookId, input });
/** Books the period's management fee or carry accrual; the server works the amount out. */
export const postFundAccrual = (bookId: string, kind: 'MANAGEMENT_FEE' | 'CARRY', basis: string, from: string, to: string) => change(FUND_ACCRUAL_POST, 'postFundAccrual', { bookId, kind, basis, from, to });
/** Cancels a capital event with a reason. */
export const cancelCapitalEvent = (bookId: string, key: string, reason: string) => change(CAPITAL_CANCEL, 'cancelCapitalEvent', { bookId, key, reason });
export const lockAccountingDay = (bookId: string, basis: string, through: string, note: string | null) => change(LOCK, 'lockAccountingDay', { bookId, basis, through, note });

const SET_ENGINE = `mutation SetAccountingEngine($on: Boolean!, $note: String!, $cashWaitsForBankFrom: Date) {
  setAccountingEngine(on: $on, note: $note, cashWaitsForBankFrom: $cashWaitsForBankFrom) { ${RESULT} }
}`;
/** Turns the client's accounting engine on or off, with a reason, and sets from which day cash waits for the bank. */
export const setAccountingEngine = (variables: { on: boolean; note: string; cashWaitsForBankFrom: string | null }) =>
  change(SET_ENGINE, 'setAccountingEngine', variables);

/** Sets a policy on a basis from a day, for the client, a book, a facility or a position. The books take it at their next run. */
export const setAccountingPolicy = (variables: { basis: string; key: string; value: string; bookId?: string | null; positionId?: string | null; validFrom?: string | null; securityId?: string | null }) =>
  change(SET_POLICY, 'setAccountingPolicy', variables);

export function formatMoney(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const text = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return value < 0 ? `(${text})` : text;
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

// Workflows (docs/INVESTMENT_ACCOUNTING.md, "Workflows"): preview, book and roll back.
const WORKFLOWS = `query AccountingWorkflows($asOfDate: Date, $knowledgeDate: DateTime, $rollFrom: Date, $rollTo: Date) { accountingWorkflows(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, rollFrom: $rollFrom, rollTo: $rollTo) }`;
const WORKFLOW_PREVIEW = `query AccountingWorkflowPreview($kind: String!, $input: JSON!, $asOfDate: Date) { accountingWorkflowPreview(kind: $kind, input: $input, asOfDate: $asOfDate) }`;
const BOOK_WORKFLOW = `mutation BookAccountingWorkflow($kind: String!, $input: JSON!) { bookAccountingWorkflow(kind: $kind, input: $input) { ${RESULT} } }`;
const ROLL_BACK_WORKFLOW = `mutation RollBackAccountingWorkflow($batchId: ID!, $reason: String!) { rollBackAccountingWorkflow(batchId: $batchId, reason: $reason) { ${RESULT} } }`;
const ROLL_BACK_TRANSACTION = `mutation RollBackAccountingTransaction($cashFlowId: ID!, $reason: String!) { rollBackAccountingTransaction(cashFlowId: $cashFlowId, reason: $reason) { ${RESULT} } }`;

export type { WorkflowsView, WorkflowPlan };

export async function loadAccountingWorkflows(dates: AccountingDates, window?: { from?: string | null; to?: string | null }): Promise<{ view: WorkflowsView | null; error: string }> {
  const result = await graphqlQuery<{ accountingWorkflows: WorkflowsView | null }>(WORKFLOWS, { ...dates, rollFrom: window?.from || null, rollTo: window?.to || null }, 'network-only');
  return { view: result.data?.accountingWorkflows || null, error: problem(result.error) };
}

export async function previewAccountingWorkflow(kind: string, input: unknown, asOfDate: string): Promise<{ plan: WorkflowPlan | null; error: string }> {
  const result = await graphqlQuery<{ accountingWorkflowPreview: WorkflowPlan | null }>(WORKFLOW_PREVIEW, { kind, input, asOfDate }, 'network-only');
  return { plan: result.data?.accountingWorkflowPreview || null, error: problem(result.error) };
}

export const bookAccountingWorkflow = (kind: string, input: unknown) => change(BOOK_WORKFLOW, 'bookAccountingWorkflow', { kind, input });
const SAVE_DRAFT = `mutation SaveAccountingWorkflowDraft($kind: String!, $input: JSON!, $batchId: ID) { saveAccountingWorkflowDraft(kind: $kind, input: $input, batchId: $batchId) { ${RESULT} } }`;
const REQUEST_APPROVAL = `mutation RequestAccountingWorkflowApproval($kind: String!, $input: JSON!, $batchId: ID, $approverId: ID, $note: String) { requestAccountingWorkflowApproval(kind: $kind, input: $input, batchId: $batchId, approverId: $approverId, note: $note) { ${RESULT} } }`;
const APPROVE_WORKFLOW = `mutation ApproveAccountingWorkflow($batchId: ID!) { approveAccountingWorkflow(batchId: $batchId) { ${RESULT} } }`;
const SEND_BACK_WORKFLOW = `mutation SendBackAccountingWorkflow($batchId: ID!, $note: String) { sendBackAccountingWorkflow(batchId: $batchId, note: $note) { ${RESULT} } }`;
const DISCARD_DRAFT = `mutation DiscardAccountingWorkflowDraft($batchId: ID!) { discardAccountingWorkflowDraft(batchId: $batchId) { ${RESULT} } }`;
const REOPEN_WORKFLOW = `mutation ReopenAccountingWorkflow($batchId: ID!) { reopenAccountingWorkflow(batchId: $batchId) { ${RESULT} } }`;
const SET_WORKFLOW_APPROVAL = `mutation SetAccountingWorkflowApproval($clientId: ID!, $required: Boolean!) { setAccountingWorkflowApproval(clientId: $clientId, required: $required) { ${RESULT} } }`;
export const saveAccountingWorkflowDraft = (kind: string, input: unknown, batchId?: string | null) => change(SAVE_DRAFT, 'saveAccountingWorkflowDraft', { kind, input, batchId: batchId || null });
export const requestAccountingWorkflowApproval = (kind: string, input: unknown, options: { batchId?: string | null; approverId?: string | null; note?: string | null }) =>
  change(REQUEST_APPROVAL, 'requestAccountingWorkflowApproval', { kind, input, batchId: options.batchId || null, approverId: options.approverId || null, note: options.note || null });
export const approveAccountingWorkflow = (batchId: string) => change(APPROVE_WORKFLOW, 'approveAccountingWorkflow', { batchId });
export const sendBackAccountingWorkflow = (batchId: string, note?: string | null) => change(SEND_BACK_WORKFLOW, 'sendBackAccountingWorkflow', { batchId, note: note || null });
export const discardAccountingWorkflowDraft = (batchId: string) => change(DISCARD_DRAFT, 'discardAccountingWorkflowDraft', { batchId });
export const reopenAccountingWorkflow = (batchId: string) => change(REOPEN_WORKFLOW, 'reopenAccountingWorkflow', { batchId });
export const setAccountingWorkflowApproval = (clientId: string, required: boolean) => change(SET_WORKFLOW_APPROVAL, 'setAccountingWorkflowApproval', { clientId, required });
export const rollBackAccountingWorkflow = (batchId: string, reason: string) => change(ROLL_BACK_WORKFLOW, 'rollBackAccountingWorkflow', { batchId, reason });
export const rollBackAccountingTransaction = (cashFlowId: string, reason: string) => change(ROLL_BACK_TRANSACTION, 'rollBackAccountingTransaction', { cashFlowId, reason });

const WORKFLOW_HOLDINGS = `query AccountingWorkflowHoldings($bookId: ID, $securityId: ID, $asOfDate: Date) { accountingWorkflowHoldings(bookId: $bookId, securityId: $securityId, asOfDate: $asOfDate) }`;
export type { Holding as WorkflowHolding };
export async function loadWorkflowHoldings(filter: { bookId?: string | null; securityId?: string | null }, asOfDate: string): Promise<{ holdings: Holding[]; error: string }> {
  const result = await graphqlQuery<{ accountingWorkflowHoldings: Holding[] | null }>(WORKFLOW_HOLDINGS, { bookId: filter.bookId || null, securityId: filter.securityId || null, asOfDate }, 'network-only');
  return { holdings: result.data?.accountingWorkflowHoldings || [], error: problem(result.error) };
}

// Journals (docs/JOURNALS.md): every posting a person makes by hand, across the books.
export type JournalTabs = ReturnType<typeof journalDeskTabs>;
export type { JournalDeskView };
const JOURNALS = `query AccountingJournals($asOfDate: Date, $knowledgeDate: DateTime) { accountingJournals(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
export async function loadAccountingJournals(dates: AccountingDates): Promise<{ view: JournalDeskView | null; tabs: JournalTabs | null; error: string }> {
  const result = await graphqlQuery<{ accountingJournals: { view: JournalDeskView; tabs: JournalTabs } | null }>(JOURNALS, dates, 'network-only');
  return { view: result.data?.accountingJournals?.view || null, tabs: result.data?.accountingJournals?.tabs || null, error: problem(result.error) };
}
export type JournalLineInput = { account: string; amount: number; memo?: string; position?: string; subledger?: boolean };
export interface JournalOptions { basis?: string | null; reversesOn?: string | null; reversalOf?: string | null; draftId?: string | null; templateKey?: string | null; adjustment?: boolean; currency?: string | null }
/** Books a journal from Accounting > Journals, with its options (basis, reversal day, the draft it came from). */
export const postJournal = (bookId: string, date: string, description: string, lines: JournalLineInput[], options: JournalOptions) =>
  change(MANUAL_POST, 'postManualJournal', { bookId, date, description, lines, positionId: null, options: Object.fromEntries(Object.entries(options).filter(([, value]) => value !== null && value !== undefined && value !== '')) });
const POST_MANY = `mutation($bookId: ID!, $journals: JSON!, $file: JSON) { postManualJournals(bookId: $bookId, journals: $journals, file: $file) { ${RESULT} } }`;
export const postJournals = (bookId: string, journals: unknown[], file: { name: string }) => change(POST_MANY, 'postManualJournals', { bookId, journals, file });
const REVERSE = `mutation($bookId: ID!, $key: String!, $date: Date!, $reason: String!) { reverseManualJournal(bookId: $bookId, key: $key, date: $date, reason: $reason) { ${RESULT} } }`;
export const reverseJournal = (bookId: string, key: string, date: string, reason: string) => change(REVERSE, 'reverseManualJournal', { bookId, key, date, reason });
const SAVE_JOURNAL_DRAFT = `mutation($id: ID, $bookId: ID!, $date: Date, $description: String, $lines: JSON!, $options: JSON) { saveJournalDraft(id: $id, bookId: $bookId, date: $date, description: $description, lines: $lines, options: $options) { ${RESULT} } }`;
export const saveJournalDraft = (input: { id: string | null; bookId: string; date: string | null; description: string; lines: unknown[]; options: Record<string, unknown> }) => change(SAVE_JOURNAL_DRAFT, 'saveJournalDraft', input);
const DISCARD_JOURNAL_DRAFT = `mutation($id: ID!) { discardJournalDraft(id: $id) { ${RESULT} } }`;
export const discardJournalDraft = (id: string) => change(DISCARD_JOURNAL_DRAFT, 'discardJournalDraft', { id });
const SAVE_TEMPLATE = `mutation($clientId: ID!, $bookId: ID, $name: String!, $description: String, $lines: JSON!, $options: JSON) { saveJournalTemplate(clientId: $clientId, bookId: $bookId, name: $name, description: $description, lines: $lines, options: $options) { ${RESULT} } }`;
export const saveJournalTemplate = (input: { clientId: string; bookId: string | null; name: string; description: string; lines: unknown[]; options: Record<string, unknown> }) => change(SAVE_TEMPLATE, 'saveJournalTemplate', input);
const RETIRE_TEMPLATE = `mutation($id: ID!) { retireJournalTemplate(id: $id) { ${RESULT} } }`;
export const retireJournalTemplate = (id: string) => change(RETIRE_TEMPLATE, 'retireJournalTemplate', { id });
const ADD_DOCUMENT = `mutation($bookId: ID!, $key: String, $draftId: ID, $storagePath: String!, $fileName: String!, $contentType: String, $sizeBytes: Float) {
  addJournalDocument(bookId: $bookId, key: $key, draftId: $draftId, storagePath: $storagePath, fileName: $fileName, contentType: $contentType, sizeBytes: $sizeBytes) { ${RESULT} }
}`;
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
/** Uploads supporting documents to the book's folder and records each against a journal or a draft. Returns the names that failed, with why. */
export async function attachJournalDocuments(target: { clientId: string; bookId: string; key?: string | null; draftId?: string | null }, files: File[]): Promise<string[]> {
  const failed: string[] = [];
  const storage = supabaseBrowserClient().storage.from('accounting-support');
  for (const file of files) {
    if (file.size > MAX_DOCUMENT_BYTES) { failed.push(`${file.name} (larger than 20 MB)`); continue; }
    const path = `${target.clientId}/${target.bookId}/${crypto.randomUUID().slice(0, 8)}-${storageFileName(file.name)}`;
    const uploaded = await storage.upload(path, file, { contentType: file.type || undefined, upsert: false });
    if (uploaded.error) { failed.push(`${file.name} (${uploaded.error.message})`); continue; }
    const recorded = await change(ADD_DOCUMENT, 'addJournalDocument', {
      bookId: target.bookId, key: target.key || null, draftId: target.draftId || null, storagePath: path, fileName: file.name, contentType: file.type || null, sizeBytes: file.size,
    });
    if (recorded.error) failed.push(`${file.name} (${recorded.error})`);
  }
  return failed;
}
/** A link to open a journal's document, good for a minute. */
export async function journalDocumentLink(storagePath: string): Promise<string | null> {
  const { data } = await supabaseBrowserClient().storage.from('accounting-support').createSignedUrl(storagePath, 60);
  return data?.signedUrl || null;
}
const APPROVAL_OVER = `mutation($clientId: ID!, $amount: Float) { setJournalApprovalOver(clientId: $clientId, amount: $amount) { ${RESULT} } }`;
export const setJournalApprovalOver = (clientId: string, amount: number | null) => change(APPROVAL_OVER, 'setJournalApprovalOver', { clientId, amount });
const SET_SCHEDULE = `mutation($bookId: ID!, $name: String!, $kind: String!, $debitAccount: String!, $creditAccount: String!, $amount: Float!, $frequency: String!, $startsOn: Date!, $endsOn: Date, $options: JSON) {
  setJournalSchedule(bookId: $bookId, name: $name, kind: $kind, debitAccount: $debitAccount, creditAccount: $creditAccount, amount: $amount, frequency: $frequency, startsOn: $startsOn, endsOn: $endsOn, options: $options) { ${RESULT} }
}`;
export const setJournalSchedule = (input: { bookId: string; name: string; kind: 'FIXED' | 'AMORTIZE'; debitAccount: string; creditAccount: string; amount: number; frequency: 'MONTHLY' | 'QUARTERLY'; startsOn: string; endsOn: string | null; options: Record<string, unknown> }) =>
  change(SET_SCHEDULE, 'setJournalSchedule', input);
const DECIDE_SCHEDULE = `mutation($id: ID!, $approve: Boolean!, $note: String) { decideJournalSchedule(id: $id, approve: $approve, note: $note) { ${RESULT} } }`;
export const decideJournalSchedule = (id: string, approve: boolean, note: string | null) => change(DECIDE_SCHEDULE, 'decideJournalSchedule', { id, approve, note });
const END_SCHEDULE = `mutation($id: ID!, $endsOn: Date!, $reason: String!) { endJournalSchedule(id: $id, endsOn: $endsOn, reason: $reason) { ${RESULT} } }`;
export const endJournalSchedule = (id: string, endsOn: string, reason: string) => change(END_SCHEDULE, 'endJournalSchedule', { id, endsOn, reason });
const BOOK_DUE = `mutation($bookId: ID, $through: Date) { bookDueSchedules(bookId: $bookId, through: $through) { ${RESULT} } }`;
export const bookDueSchedules = (bookId: string | null, through: string | null) => change(BOOK_DUE, 'bookDueSchedules', { bookId, through });
const DECIDE_PENDING = `mutation($id: ID!, $action: String!, $note: String) { decidePendingPosting(id: $id, action: $action, note: $note) { ${RESULT} } }`;
export const decidePendingPosting = (id: string, action: 'APPROVE' | 'REJECT' | 'WITHDRAW', note: string | null) => change(DECIDE_PENDING, 'decidePendingPosting', { id, action, note });

// Agent notices (docs/AGENT_NOTICES.md): notices from loan agents read, matched to a facility and drafted into a workflow.
export type NoticeDeskTabsShape = ReturnType<typeof noticeDeskTabs>;
export type NoticeTabsShape = ReturnType<typeof noticeTabs>;
const AGENT_NOTICES = `query AccountingAgentNotices($asOfDate: Date, $knowledgeDate: DateTime) { accountingAgentNotices(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
export async function loadAgentNotices(dates: AccountingDates): Promise<{ view: NoticeDeskView | null; tabs: NoticeDeskTabsShape | null; error: string }> {
  const result = await graphqlQuery<{ accountingAgentNotices: { view: NoticeDeskView; tabs: NoticeDeskTabsShape } | null }>(AGENT_NOTICES, dates, 'network-only');
  return { view: result.data?.accountingAgentNotices?.view || null, tabs: result.data?.accountingAgentNotices?.tabs || null, error: problem(result.error) };
}
const AGENT_NOTICE = `query AccountingAgentNotice($id: ID!, $asOfDate: Date, $knowledgeDate: DateTime) { accountingAgentNotice(id: $id, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
export async function loadAgentNotice(id: string, dates: AccountingDates): Promise<{ view: NoticeView | null; tabs: NoticeTabsShape | null; error: string }> {
  const result = await graphqlQuery<{ accountingAgentNotice: { view: NoticeView; tabs: NoticeTabsShape } | null }>(AGENT_NOTICE, { id, ...dates }, 'network-only');
  return { view: result.data?.accountingAgentNotice?.view || null, tabs: result.data?.accountingAgentNotice?.tabs || null, error: problem(result.error) || (result.data && !result.data.accountingAgentNotice ? 'There is no such notice, or you cannot see it.' : '') };
}
const CONFIRM_NOTICE = `mutation($id: ID!, $securityId: ID) { confirmAgentNoticeFacility(id: $id, securityId: $securityId) { ${RESULT} } }`;
export const confirmAgentNoticeFacility = (id: string, securityId: string | null) => change(CONFIRM_NOTICE, 'confirmAgentNoticeFacility', { id, securityId });
const CORRECT_NOTICE = `mutation($id: ID!, $corrections: JSON!, $note: String) { correctAgentNotice(id: $id, corrections: $corrections, note: $note) { ${RESULT} } }`;
export const correctAgentNotice = (id: string, corrections: NoticeCorrections, note: string | null = null) => change(CORRECT_NOTICE, 'correctAgentNotice', { id, corrections, note });
const DECIDE_NOTICE = `mutation($id: ID!, $status: String!, $note: String) { decideAgentNotice(id: $id, status: $status, note: $note) { ${RESULT} } }`;
export const decideAgentNotice = (id: string, status: 'FILED' | 'REJECTED' | 'RECEIVED', note: string | null) => change(DECIDE_NOTICE, 'decideAgentNotice', { id, status, note });
const DRAFT_NOTICE = `mutation($id: ID!, $asOfDate: Date, $knowledgeDate: DateTime) { draftFromAgentNotice(id: $id, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { ${RESULT} } }`;
export async function draftFromAgentNotice(id: string, dates: AccountingDates): Promise<{ batch: WorkflowBatchShape | null; error: string }> {
  const result = await change(DRAFT_NOTICE, 'draftFromAgentNotice', { id, ...dates });
  return { batch: (result.data as { batch?: WorkflowBatchShape } | null)?.batch || null, error: result.error };
}
type WorkflowBatchShape = WorkflowsView['batches'][number];

/** Sends notice files, or pasted words, to be read and queued. Each file answers on its own. */
export async function receiveAgentNotices(input: { files?: File[]; text?: string }): Promise<{ received: Array<{ fileName: string; id: string | null; duplicate: boolean; error: string | null }>; error: string }> {
  const form = new FormData();
  for (const file of input.files || []) form.append('files', file);
  if (input.text) form.append('text', input.text);
  try {
    const response = await fetch('/api/accounting/agent-notices', { method: 'POST', body: form });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) return { received: [], error: body.error || `The notices were not received (${response.status}).` };
    return { received: body.received || [], error: '' };
  } catch (error) {
    return { received: [], error: error instanceof Error ? error.message : 'The notices were not received.' };
  }
}
/** A link to open a notice's kept file, good for a minute. */
export async function agentNoticeFileLink(storagePath: string): Promise<string | null> {
  const { data } = await supabaseBrowserClient().storage.from('documents').createSignedUrl(storagePath, 60);
  return data?.signedUrl || null;
}
