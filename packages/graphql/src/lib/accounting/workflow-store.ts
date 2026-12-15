/**
 * Accounting workflows on file: the holdings and contracts a plan is worked out from, the booking that
 * writes it, and the rollback that undoes it (workflows.ts plans; docs/INVESTMENT_ACCOUNTING.md, "Workflows").
 *
 * A booking writes records with the caller's own client, so row security and accounting.manage hold:
 * the batch is opened by accounting_workflow_begin (which checks the caller manages every book it
 * touches), the records go in, and accounting_workflow_finish says what was written. The values go in
 * one golden_master.write_values call, so they all change together. Every book touched is then asked
 * to run.
 *
 * Nothing is deleted. A rollback writes PAYMENT_STATUS Rolled back on the cash flows it wrote (the
 * ledger reads none), CANCELLED on the contracts it added (the terms read none), and each value it
 * changed back to what it was, from the same day, as current knowledge. As known before, the booking
 * still stands; a locked day takes the change as a prior-day adjustment at the next run.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { TERM_ATTRIBUTES } from '../cashflow-engine';
import { loadSecurityTermRecords } from '../cashflow-engine-store';
import { links, loadEntitiesOfDomain, loadEntityStates, numeric, read, text, valuesFor, type Def } from '../fund-surface';
import { writeGoldenValues, type GoldenListItem } from '../golden-write';
import { money } from './money';
import { loadAccountingBooks, loadAccountingFacilities, loadAccountingSetup, type AccountingFacilitySummary } from './read';
import { planJournal, type PlanJournal } from './workflow-journal';
import { addDays, DUE_DAYS, workflowInbox, type PaymentDue, type Receivable } from './workflow-inbox';
import type { InterestTrueUp } from './true-up';
import { positionRolls, type RollforwardData } from './rollforward';
import { CARRY_LINK, ROLLED_BACK_STATUS } from './store';
import {
  planPaydown, planRestructure, planRoll, planTransfer, refKey, rollCandidates, WORKFLOW_KINDS,
  type BatchKind, type ContractOnFile, type Holding, type PaydownInput, type RestructureInput, type RollInput,
  type TransferInput, type WorkflowInput, type WorkflowKind, type WorkflowPlan,
} from './workflows';
import { allWorkflowTabs, approvalOn, booksNotManaged, checksOf, summaryOf, type WorkflowCheck, type WorkflowsView } from './workflow-tabs';
import { planNewLoan, type NewLoanInput } from './new-loan';
import { flagOn, NON_ACCRUAL_ATTRIBUTE, planInterestShortfall, planNonAccrual, type InterestShortfallInput, type NonAccrualInput } from './interest-shortfalls';
import { FLOWS } from '../onboarding/flows';
import { nodeLayout } from '../onboarding/plan';
import { loadOnboardingCatalog } from '../onboarding/store';

const LATEST = '9999-12-30T00:00:00.000Z';
const FLOW_LINK = 'POSITION_CASHFLOW';
const BOOK_LINK = 'POSITION_FUND';
const SECURITY_LINK = 'POSITION_SECURITY';
const CONTRACT_LINK = 'SECURITY_CONTRACT';
const ISSUER_LINKS = [{ code: 'SECURITY_ISSUER', side: 'parent' as const }, { code: 'ISSUER_SECURITY', side: 'child' as const }];
const NUMERIC_TYPES = new Set(['NUMBER', 'DECIMAL', 'CURRENCY', 'INTEGER', 'PERCENTAGE', 'PERCENT', 'FLOAT']);
const CANCELLED = 'CANCELLED';
/** Flows that bring value in: written as received, the rest as paid. */
const RECEIVED_TYPES = new Set(['PAYDOWN', 'PREPAYMENT', 'EXCHANGE_SALE', 'INTEREST', 'PIK', 'FEE', 'COMMITMENT_FEE', 'ORIGINATION_FEE', 'CLOSING_FEE', 'ARRANGEMENT_FEE', 'UNDERWRITING_FEE', 'UPFRONT_FEE']);

export interface CreatedRecord { id: string; domain: string; code: string; name: string; valuesFrom: string | null; reused?: boolean }
export interface ChangedValue { entityId: string; entityName?: string; attributeCode: string; before: string | null; after: string | null; validFrom: string }
export interface BatchRecords { created: CreatedRecord[]; changed: ChangedValue[] }

export interface WorkflowBatch {
  id: string;
  kind: BatchKind;
  title: string;
  effectiveDate: string;
  params: Record<string, unknown>;
  legs: unknown[];
  records: BatchRecords;
  bookIds: string[];
  status: BatchStatus;
  error: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  bookedAt: string | null;
  rolledBackBy: string | null;
  rolledBackByName: string | null;
  rolledBackAt: string | null;
  rollbackReason: string | null;
  rollbackRecords: ChangedValue[] | null;
  canManage?: boolean;
  /** What was filled in on Set up, so the booking can be planned and opened again. Null before drafts were kept. */
  input?: { kind: WorkflowKind; input: unknown } | null;
  approverId?: string | null;
  approverName?: string | null;
  requestedAt?: string | null;
  approvedBy?: string | null;
  approvedByName?: string | null;
  approvedAt?: string | null;
  /** The approver's note when sending it back, or the maker's when asking. */
  decisionNote?: string | null;
  decidedByName?: string | null;
  reopenedFrom?: string | null;
  updatedAt?: string | null;
  /** The caller made it. */
  isMine?: boolean;
  /** The caller may approve it: awaiting approval, not theirs, asked of them or of anyone, and they manage every book. */
  canApprove?: boolean;
}

export type BatchStatus = 'DRAFT' | 'AWAITING_APPROVAL' | 'DISCARDED' | 'BOOKING' | 'BOOKED' | 'FAILED' | 'ROLLED_BACK';

/** Maker-checker in a client the caller sees (accounting.workflow_settings). */
export interface WorkflowApproval { clientId: string; approvalRequired: boolean; canChange: boolean; updatedAt: string | null; updatedByName: string | null }
/** Someone who can approve a booking in a client: they hold accounting.manage there. */
export interface WorkflowApprover { userId: string; name: string; clientId: string }

const fail = (error: { message: string; code?: string }) => Object.assign(new Error(error.message), { code: error.code });
const dayOf = (value: unknown) => String(value ?? '').slice(0, 10);
const earlier = (a: string, b: string) => (a < b ? a : b);

async function rpc<T>(supabase: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw fail(error);
  return data as T;
}

/** Attribute ids and data types, by code. */
export async function attributeTypes(supabase: SupabaseClient, codes: string[]): Promise<Map<string, Def & { type: string }>> {
  const { data, error } = await supabase.from('attribute_register').select('id, attribute_code, data_type').in('attribute_code', [...new Set(codes)]);
  if (error) throw fail(error);
  return new Map((data || []).map((row: { id: string; attribute_code: string; data_type: string | null }) => [row.attribute_code, { id: row.id, code: row.attribute_code, type: String(row.data_type || '').toUpperCase() }]));
}

/** A value in the columns its attribute's type reads. */
function valueColumns(type: string, raw: string, override: string | null): NonNullable<GoldenListItem['value']> {
  const marked = override ? { precedence_rank: 1, is_manual_override: true, override_reason: override.slice(0, 900) } : {};
  if (NUMERIC_TYPES.has(type) && raw !== '' && Number.isFinite(Number(raw))) return { golden_value: raw, golden_value_numeric: Number(raw), ...marked };
  if (type === 'DATE' && /^\d{4}-\d{2}-\d{2}/.test(raw)) return { golden_value: raw.slice(0, 10), golden_value_date: raw.slice(0, 10), ...marked };
  return { golden_value: raw, golden_value_numeric: null, ...marked };
}

// ---------------------------------------------------------------------------------------------------
// Reading

/**
 * What the engine's positions hold at an event on a day, each basis's carrying value from its roll-forward:
 * face, cost and unrealized at the day's close, and amortization and accrued interest before that day's
 * accrual, as the engine carries or relieves them. Narrowed to a facility or a book.
 */
export async function loadHoldings(
  supabase: SupabaseClient,
  filter: { securityIds?: string[] | null; bookId?: string | null },
  date: string,
): Promise<Holding[]> {
  const facilities = (await loadAccountingFacilities(supabase, date))
    .filter((facility) => !filter.securityIds?.length || filter.securityIds.includes(facility.securityId));
  const rows = facilities.flatMap((facility) => facility.holders
    .filter((holder) => !filter.bookId || holder.bookId === filter.bookId)
    .map((holder) => ({ ...holder, securityId: facility.securityId, securityName: facility.name, securityCode: facility.code })));
  if (!rows.length) return [];
  const bases = [...new Set(rows.map((row) => row.basis))].sort((a, b) => Number(b === 'GAAP') - Number(a === 'GAAP') || a.localeCompare(b));
  const carrying = new Map<string, Holding['bases']>();
  const books = new Map<string, string>();
  await Promise.all(bases.map(async (basis) => {
    const positionIds = [...new Set(rows.filter((row) => row.basis === basis).map((row) => row.positionId))];
    const data = await rpc<RollforwardData>(supabase, 'accounting_rollforward', { p_basis_code: basis, p_from: date, p_to: date, p_book_id: filter.bookId || null, p_position_ids: positionIds });
    for (const book of data.books) books.set(book.bookId, book.bookName);
    for (const roll of positionRolls(data, data.setup?.accounts || [], data.setup?.accountMap || [])) {
      if (!roll.positionId) continue;
      // The engine takes an event on a day before that day's accrual and amortization, which go to whoever
      // holds the position at the day's end: the day's closing less what accrued and amortized on it.
      const balance = (key: string) => roll.balances.find((row) => row.key === key);
      const closing = (key: string) => balance(key)?.closing ?? 0;
      const atEvent = (key: string, column: 'accrued' | 'amortized') => money(closing(key) - (balance(key)?.moves[column] ?? 0));
      const key = `${roll.bookId}|${roll.positionId}`;
      carrying.set(key, [...(carrying.get(key) || []), {
        basis, face: closing('par'), cost: closing('cost'), amortization: atEvent('amortization', 'amortized'), unrealized: closing('unrealized'), interestReceivable: atEvent('interestReceivable', 'accrued'),
        // The reserve is a credit (negative on the roll-forward), carried as a positive amount held.
        interestReserve: money(-closing('interestReserve')),
      }]);
    }
  }));
  const ids = [...new Set(rows.flatMap((row) => [row.bookId, row.positionId]))];
  const [states, currencies] = await Promise.all([loadEntityStates(supabase, ids), currenciesOf(supabase, rows, date)]);
  const named = new Map(states.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const out: Holding[] = [];
  for (const row of rows) {
    const key = `${row.bookId}|${row.positionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const held = (carrying.get(key) || []).sort((a, b) => bases.indexOf(a.basis) - bases.indexOf(b.basis));
    if (!held.length) continue;
    out.push({
      bookId: row.bookId, bookName: books.get(row.bookId) || named.get(row.bookId)?.entity_name || row.bookId, bookCode: named.get(row.bookId)?.entity_code || row.bookId.slice(0, 8),
      positionId: row.positionId, positionName: named.get(row.positionId)?.entity_name || named.get(row.positionId)?.entity_code || row.positionId,
      securityId: row.securityId, securityName: row.securityName, securityCode: row.securityCode || row.securityId.slice(0, 8),
      currency: currencies.get(row.positionId) || 'USD', face: money(held[0].face), bases: held,
    });
  }
  return out.sort((a, b) => a.securityName.localeCompare(b.securityName) || a.bookName.localeCompare(b.bookName));
}

async function currenciesOf(supabase: SupabaseClient, rows: Array<{ positionId: string; securityId: string; bookId: string }>, date: string): Promise<Map<string, string>> {
  const defs = await attributeTypes(supabase, ['POSITION_CURRENCY', 'CURRENCY', 'FUND_BASE_CURRENCY']);
  const ids = [...new Set(rows.flatMap((row) => [row.positionId, row.securityId, row.bookId]))];
  const values = await valuesFor(supabase, ids, defs, date, LATEST, { concurrency: 4 });
  const code = (id: string, attribute: string) => text(read(values, id, defs.get(attribute))).trim().toUpperCase().slice(0, 3);
  return new Map(rows.map((row) => [row.positionId, code(row.positionId, 'POSITION_CURRENCY') || code(row.securityId, 'CURRENCY') || code(row.bookId, 'FUND_BASE_CURRENCY') || 'USD']));
}

/** The contracts on the engine's facilities, each with the facility's maturity and the books holding it. */
export async function loadContractsOnFile(supabase: SupabaseClient, date: string, securityIds?: string[] | null): Promise<ContractOnFile[]> {
  const facilities = (await loadAccountingFacilities(supabase, date)).filter((facility) => !securityIds?.length || securityIds.includes(facility.securityId));
  if (!facilities.length) return [];
  const terms = await loadSecurityTermRecords(supabase, { securityIds: facilities.map((facility) => facility.securityId), asOf: date });
  const out: ContractOnFile[] = [];
  for (const facility of facilities) {
    const maturity = dayOf(terms.securities.get(facility.securityId)?.attributes.MATURITY_DATE) || null;
    for (const contract of terms.contracts.get(facility.securityId) || []) {
      out.push({
        id: contract.id, name: contract.name || contract.id, securityId: facility.securityId, securityName: facility.name, maturityDate: maturity,
        attributes: contract.attributes as Record<string, string | null>, bookIds: [...new Set(facility.holders.map((holder) => holder.bookId))],
      });
    }
  }
  return out;
}

/** What the Workflows screens pick from: the books, the facilities and the contracts up for roll. */
export async function loadWorkflowChoices(supabase: SupabaseClient, date: string, window: { from: string; to: string }) {
  const [books, facilities, contracts] = await Promise.all([
    loadAccountingBooks(supabase),
    loadAccountingFacilities(supabase, date),
    loadContractsOnFile(supabase, date),
  ]);
  const bookRows = new Map<string, { bookId: string; bookCode: string; bookName: string; bases: string[]; canManage: boolean; lockedThrough: string | null }>();
  for (const book of books) {
    if (book.mode === 'REPORTING_ONLY') continue;
    const row = bookRows.get(book.bookId) || { bookId: book.bookId, bookCode: book.bookCode, bookName: book.bookName, bases: [], canManage: false, lockedThrough: null };
    row.bases.push(book.basis);
    row.canManage = row.canManage || book.canManage;
    if (book.lockedThrough && (!row.lockedThrough || book.lockedThrough > row.lockedThrough)) row.lockedThrough = book.lockedThrough;
    bookRows.set(book.bookId, row);
  }
  return {
    summaries: books,
    allFacilities: facilities,
    contracts,
    books: [...bookRows.values()].sort((a, b) => a.bookName.localeCompare(b.bookName)),
    facilities: facilities.filter((facility) => !facility.outsideScope).map((facility) => ({
      securityId: facility.securityId, code: facility.code, name: facility.name,
      books: [...new Set(facility.holders.map((holder) => holder.bookId))].length,
    })),
    rolls: rollCandidates(contracts, window),
    window,
  };
}

/** A facility's global outstanding on file (CURRENT_OUTSTANDING_AMOUNT), if any. */
async function outstandingOnFile(supabase: SupabaseClient, securityId: string, date: string): Promise<number | null> {
  const defs = await attributeTypes(supabase, ['CURRENT_OUTSTANDING_AMOUNT']);
  const values = await valuesFor(supabase, [securityId], defs, date, LATEST);
  return numeric(read(values, securityId, defs.get('CURRENT_OUTSTANDING_AMOUNT')));
}

// ---------------------------------------------------------------------------------------------------
// Planning

/** The issuer picked for a new loan, if it is one the caller sees. */
async function issuerById(supabase: SupabaseClient, id: string): Promise<Array<{ id: string; name: string }>> {
  const [row] = await loadEntityStates(supabase, [id]);
  return row && row.domain_code === 'ISSUER' && row.is_active !== false ? [{ id: row.id, name: row.entity_name || row.entity_code }] : [];
}

/** The fields the Issuer template requires that a new borrower was not given (the New security flow's issuer, docs/ONBOARDING.md). */
async function newBorrowerMissing(supabase: SupabaseClient, input: NewLoanInput): Promise<string[]> {
  if (input.borrowerId) return [];
  const [row] = await loadEntityStates(supabase, [input.bookId]).catch(() => []);
  const catalog = await loadOnboardingCatalog(supabase, 'SECURITY', row?.client_id || null);
  const issuerNode = FLOWS.SECURITY.root.children!.find((child) => child.domain === 'ISSUER')!;
  const given = input.borrowerAttributes || {};
  return nodeLayout(issuerNode, catalog.domains[issuerNode.domain]).upFront
    .filter((field) => field.mustFill && !String(given[field.code] ?? '').trim())
    .map((field) => field.name);
}

/** Issuers on file the caller sees, named exactly this (case aside): a new loan to a borrower on file joins it. */
async function issuersNamed(supabase: SupabaseClient, name: string): Promise<Array<{ id: string; name: string }>> {
  const wanted = name.trim().toLowerCase();
  const rows = await loadEntitiesOfDomain(supabase, 'ISSUER');
  return rows.filter((row) => (row.entity_name || '').trim().toLowerCase() === wanted).map((row) => ({ id: row.id, name: row.entity_name || name }));
}

/** Work out what a workflow will write, from what is on file on its day. Writes nothing. */
export async function planWorkflow(supabase: SupabaseClient, workflow: WorkflowInput, today: string): Promise<WorkflowPlan> {
  switch (workflow.kind) {
    case 'NEW_LOAN': {
      const input = workflow.input as NewLoanInput;
      const borrower = String(input.borrower || '').trim();
      const [books, terms, issuers, borrowerMissing] = await Promise.all([
        loadAccountingBooks(supabase),
        loadSecurityTermRecords(supabase, { securityIds: [], asOf: today }),
        input.borrowerId ? issuerById(supabase, String(input.borrowerId)) : borrower ? issuersNamed(supabase, borrower) : Promise.resolve([]),
        newBorrowerMissing(supabase, input),
      ]);
      const book = books.find((row) => row.bookId === input.bookId && row.mode !== 'REPORTING_ONLY');
      const bases = [...new Set(books.filter((row) => row.bookId === input.bookId && row.mode !== 'REPORTING_ONLY').map((row) => row.basis))];
      return planNewLoan(input, {
        book: book ? { bookId: book.bookId, bookName: book.bookName, bookCode: book.bookCode, bases, startsOn: books.filter((row) => row.bookId === input.bookId && row.mode !== 'REPORTING_ONLY').map((row) => row.startsOn).sort()[0] || book.startsOn } : null,
        issuer: issuers[0] || null,
        borrowerMissing,
        market: { curves: terms.curves, flat: null },
      }, today);
    }
    case 'GLOBAL_PAYDOWN': {
      const input = workflow.input as PaydownInput;
      const [holdings, onFile, [security]] = await Promise.all([
        loadHoldings(supabase, { securityIds: [input.securityId] }, input.date),
        outstandingOnFile(supabase, input.securityId, input.date),
        loadEntityStates(supabase, [input.securityId]),
      ]);
      return planPaydown(input, holdings, { name: security?.entity_name || security?.entity_code || 'the facility', outstandingOnFile: onFile });
    }
    case 'CONTRACT_ROLL': {
      const input = workflow.input as RollInput;
      const [contracts, books] = await Promise.all([loadContractsOnFile(supabase, today), loadAccountingBooks(supabase)]);
      const bookNames = new Map(books.map((book) => [book.bookId, book.bookName]));
      const picked = contracts.filter((contract) => input.rolls.some((roll) => roll.contractId === contract.id));
      const securities = new Set(picked.map((contract) => contract.securityId));
      const onFacilities = contracts.filter((contract) => securities.has(contract.securityId));
      return planRoll(input, rollCandidates(onFacilities, { from: '0001-01-01', to: '9999-12-31' }).filter((row) => picked.some((contract) => contract.id === row.contractId)), onFacilities, today, bookNames);
    }
    case 'CROSS_TRANSFER': {
      const input = workflow.input as TransferInput;
      const [from, to, books] = await Promise.all([
        loadHoldings(supabase, { bookId: input.fromBookId }, input.date),
        loadHoldings(supabase, { bookId: input.toBookId }, input.date),
        loadAccountingBooks(supabase),
      ]);
      const target = books.find((book) => book.bookId === input.toBookId && book.mode !== 'REPORTING_ONLY');
      if (!target) {
        return { ...planTransfer({ ...input, items: [] }, from, { bookId: input.toBookId, bookName: 'the fund', bookCode: '', positions: new Map() }), blocking: ['Pick a fund the engine keeps books for to transfer into.'] };
      }
      const positions = new Map(to.map((holding) => [holding.securityId, { id: holding.positionId, name: holding.positionName }]));
      return planTransfer(input, from, { bookId: target.bookId, bookName: target.bookName, bookCode: target.bookCode, positions });
    }
    case 'RESTRUCTURING': {
      const input = workflow.input as RestructureInput;
      const trancheIds = input.tranches.map((tranche) => tranche.securityId).filter((id): id is string => Boolean(id));
      const [holdings, trancheHoldings, terms, states] = await Promise.all([
        loadHoldings(supabase, { securityIds: [input.securityId] }, input.date),
        trancheIds.length ? loadHoldings(supabase, { securityIds: trancheIds }, input.date) : Promise.resolve([] as Holding[]),
        loadSecurityTermRecords(supabase, { securityIds: [input.securityId], asOf: input.date }),
        loadEntityStates(supabase, [input.securityId, ...trancheIds]),
      ]);
      const named = new Map(states.map((row) => [row.id, { name: row.entity_name || row.entity_code, code: row.entity_code }]));
      const securityAttributes: Record<string, string | null> = {};
      const onFile = terms.securities.get(input.securityId)?.attributes || {};
      for (const code of TERM_ATTRIBUTES.SECURITY) securityAttributes[code] = (onFile as Record<string, string | null>)[code] ?? null;
      const contract = contractInForce(terms.contracts.get(input.securityId) || [], input.date);
      return planRestructure(input, holdings, {
        security: { id: input.securityId, name: named.get(input.securityId)?.name || 'the note', code: named.get(input.securityId)?.code || input.securityId.slice(0, 8) },
        securityAttributes,
        contract: contract ? { id: contract.id, attributes: contract.attributes as Record<string, string | null> } : null,
        positions: new Map(trancheHoldings.map((holding) => [`${holding.bookId}|${holding.securityId}`, { id: holding.positionId, name: holding.positionName }])),
        securityNames: named,
      }, today);
    }
    case 'INTEREST_SHORTFALL': {
      const input = workflow.input as InterestShortfallInput;
      const holdings = input.bookId ? await loadHoldings(supabase, { bookId: input.bookId }, input.date) : [];
      return planInterestShortfall(input, holdings.find((holding) => holding.positionId === input.positionId) || null);
    }
    case 'NON_ACCRUAL': {
      const input = workflow.input as NonAccrualInput;
      const [holdings, flags] = await Promise.all([
        input.bookId ? loadHoldings(supabase, { bookId: input.bookId }, input.date) : Promise.resolve([] as Holding[]),
        input.positionId && /^\d{4}-\d{2}-\d{2}$/.test(String(input.date)) ? currentValues(supabase, [input.positionId], NON_ACCRUAL_ATTRIBUTE, input.date) : Promise.resolve(new Map<string, string | null>()),
      ]);
      const raw = flags.get(input.positionId) ?? null;
      return planNonAccrual(input, holdings.find((holding) => holding.positionId === input.positionId) || null, { on: flagOn(raw), raw });
    }
    default:
      throw new Error('There is no such workflow.');
  }
}

/** A workflow's kind and input as the API or the assistant gives them, checked for kind; the plan checks the rest. */
export function workflowInputOf(kind: string, input: unknown): WorkflowInput {
  if (!(WORKFLOW_KINDS as readonly string[]).includes(kind)) throw Object.assign(new Error(`There is no workflow ${kind}.`), { code: '22023' });
  if (!input || typeof input !== 'object') throw Object.assign(new Error('Give the workflow its input.'), { code: '22023' });
  const list = { CONTRACT_ROLL: 'rolls', CROSS_TRANSFER: 'items', RESTRUCTURING: 'tranches', NEW_LOAN: 'pricing' }[kind as 'CONTRACT_ROLL'];
  if (list && !Array.isArray((input as Record<string, unknown>)[list])) throw Object.assign(new Error(`Give the workflow its ${list}.`), { code: '22023' });
  return { kind, input } as WorkflowInput;
}

/** A plan with the journal entries its cash flows book: what the Check step shows. */
export type CheckedPlan = WorkflowPlan & { journal: PlanJournal | null };

/**
 * Work a workflow out for the Check step: the plan, and the journal entries its cash flows book on each
 * basis each book keeps, by the client's posting rules. A plan with no cash flows, or a setup that cannot
 * be read, has no journal; the plan is still given.
 */
export async function previewWorkflow(supabase: SupabaseClient, workflow: WorkflowInput, today: string): Promise<CheckedPlan> {
  const plan = await planWorkflow(supabase, workflow, today);
  if (!plan.flows.length) return { ...plan, journal: null };
  try {
    const [setup, books] = await Promise.all([loadAccountingSetup(supabase), loadAccountingBooks(supabase)]);
    const bases = new Map<string, string[]>();
    for (const book of books) {
      if (book.mode === 'REPORTING_ONLY') continue;
      bases.set(book.bookId, [...(bases.get(book.bookId) || []), book.basis]);
    }
    return { ...plan, journal: planJournal(plan, setup.setup, bases) };
  } catch (error) {
    console.warn(`accounting workflow: the journal preview could not be worked out: ${error instanceof Error ? error.message : String(error)}`);
    return { ...plan, journal: null };
  }
}

/** The contract in force on a day: live, not an adjustment, started by then, the latest such. */
function contractInForce<T extends { id: string; attributes: Record<string, unknown> }>(contracts: readonly T[], date: string): T | null {
  const status = (contract: T) => String(contract.attributes.CONTRACT_STATUS ?? '').toUpperCase();
  const live = contracts.filter((contract) => status(contract) !== CANCELLED && String(contract.attributes.CONTRACT_KIND ?? '').toUpperCase() !== 'ADJUSTMENT'
    && dayOf(contract.attributes.CONTRACT_EFFECTIVE_DATE) <= date);
  return [...live].sort((a, b) => dayOf(a.attributes.CONTRACT_EFFECTIVE_DATE).localeCompare(dayOf(b.attributes.CONTRACT_EFFECTIVE_DATE))).pop() || null;
}

// ---------------------------------------------------------------------------------------------------
// Booking

async function relationshipNames(supabase: SupabaseClient, codes: string[]): Promise<Map<string, string>> {
  const { data, error } = await supabase.from('relationship_types').select('relationship_code, relationship_name').in('relationship_code', codes);
  if (error) throw fail(error);
  return new Map((data || []).map((row: { relationship_code: string; relationship_name: string }) => [row.relationship_code, row.relationship_name]));
}

async function templateIds(supabase: SupabaseClient, codes: string[]): Promise<Map<string, string>> {
  const { data, error } = await supabase.from('domain_templates').select('id, template_code').in('template_code', codes);
  if (error) throw fail(error);
  return new Map((data || []).map((row: { id: string; template_code: string }) => [row.template_code, row.id]));
}

async function manualSource(supabase: SupabaseClient): Promise<string> {
  const { data, error } = await supabase.schema('entity_instances').from('source_registry').select('id').eq('source_code', 'MANUAL').maybeSingle();
  if (error) throw fail(error);
  if (!data) throw new Error('The MANUAL source must be registered to book a workflow.');
  return (data as { id: string }).id;
}

/** A batch's summary for the screen and the assistant. */
function batchOf(data: unknown): WorkflowBatch {
  return data as WorkflowBatch;
}

/**
 * Book a workflow: plan it again from what is on file now (so a stale preview cannot be booked), refuse
 * it while anything blocks, then write it and ask every book it touches to run.
 */
export async function bookWorkflow(supabase: SupabaseClient, workflow: WorkflowInput, options: { userId: string | null; today: string }): Promise<{ batch: WorkflowBatch; plan: WorkflowPlan }> {
  const plan = await planToBook(supabase, workflow, options.today);
  const batchId = await rpc<string>(supabase, 'accounting_workflow_begin', {
    p_kind: plan.kind, p_title: plan.title, p_effective_date: plan.effectiveDate, p_book_ids: plan.bookIds,
    p_params: plan.params, p_legs: plan.legs, p_input: { kind: workflow.kind, input: workflow.input },
  });
  return { batch: await writeAndFinish(supabase, plan, batchId, options), plan };
}

/** Plan a workflow from what is on file now, and refuse it while anything blocks or there is nothing to book. */
async function planToBook(supabase: SupabaseClient, workflow: WorkflowInput, today: string): Promise<WorkflowPlan> {
  const plan = await planWorkflow(supabase, workflow, today);
  if (plan.blocking.length) throw Object.assign(new Error(plan.blocking[0]), { code: '22023' });
  if (!plan.flows.length && !plan.contracts.length && !plan.changes.length) throw Object.assign(new Error('There is nothing to book.'), { code: '22023' });
  return plan;
}

/** Write a started booking, record what it wrote, and ask every book it touches to run. */
async function writeAndFinish(supabase: SupabaseClient, plan: WorkflowPlan, batchId: string, options: { userId: string | null; today: string }): Promise<WorkflowBatch> {
  const records: BatchRecords = { created: [], changed: [] };
  let error: string | null = null;
  try {
    await writePlan(supabase, plan, batchId, records, options);
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  const batch = batchOf(await rpc<unknown>(supabase, 'accounting_workflow_finish', { p_batch_id: batchId, p_records: records, p_error: error }));
  if (!error) await requestRuns(supabase, plan.bookIds);
  if (error) throw Object.assign(new Error(`The booking stopped part way: ${error} What was written is listed on the booking; roll it back before booking again.`), { code: 'WORKFLOW_FAILED', batch });
  return batch;
}

// ---------------------------------------------------------------------------------------------------
// Drafts and maker-checker approval

/**
 * Keep a workflow as a draft, new or saved again, with what was filled in. A draft is planned so the
 * list can show its title, date and books, but is kept even while something blocks it.
 */
export async function saveWorkflowDraft(supabase: SupabaseClient, workflow: WorkflowInput, options: { batchId?: string | null; today: string }): Promise<WorkflowBatch> {
  const plan = await planWorkflow(supabase, workflow, options.today);
  if (!plan.bookIds.length) throw Object.assign(new Error('Choose what the workflow touches before saving it: a draft is kept against its books.'), { code: '22023' });
  return batchOf(await rpc<unknown>(supabase, 'accounting_workflow_save_draft', {
    p_batch_id: options.batchId || null, p_kind: plan.kind, p_title: plan.title, p_effective_date: plan.effectiveDate, p_book_ids: plan.bookIds,
    p_input: { kind: workflow.kind, input: workflow.input }, p_params: plan.params, p_legs: plan.legs,
  }));
}

/** Send a workflow for approval: saved as a draft (refused while anything blocks), then asked of the approver. */
export async function requestWorkflowApproval(supabase: SupabaseClient, workflow: WorkflowInput, options: { batchId?: string | null; approverId?: string | null; note?: string | null; today: string }): Promise<WorkflowBatch> {
  await planToBook(supabase, workflow, options.today);
  const draft = await saveWorkflowDraft(supabase, workflow, options);
  return batchOf(await rpc<unknown>(supabase, 'accounting_workflow_request_approval', { p_batch_id: draft.id, p_approver_id: options.approverId || null, p_note: options.note || null }));
}

/** One booking the caller can see. */
export async function loadWorkflowBatch(supabase: SupabaseClient, batchId: string): Promise<WorkflowBatch | null> {
  const data = await rpc<unknown>(supabase, 'accounting_workflow_batch', { p_batch_id: batchId });
  return data ? batchOf(data) : null;
}

/**
 * Approve a booking: planned again from its inputs and what is on file now (so a stale check cannot be
 * booked), then booked under the approver. The database refuses the maker and anyone not asked.
 */
export async function approveWorkflow(supabase: SupabaseClient, batchId: string, options: { userId: string | null; today: string }): Promise<{ batch: WorkflowBatch; plan: WorkflowPlan }> {
  const waiting = await loadWorkflowBatch(supabase, batchId);
  if (!waiting) throw Object.assign(new Error('There is no such booking, or you cannot see it.'), { code: 'P0002' });
  if (!waiting.input) throw Object.assign(new Error('This booking kept no inputs, so it cannot be planned again.'), { code: '22023' });
  const plan = await planToBook(supabase, waiting.input as WorkflowInput, options.today);
  await rpc<string>(supabase, 'accounting_workflow_approve_begin', {
    p_batch_id: batchId, p_title: plan.title, p_effective_date: plan.effectiveDate, p_book_ids: plan.bookIds, p_params: plan.params, p_legs: plan.legs,
  });
  return { batch: await writeAndFinish(supabase, plan, batchId, options), plan };
}

/** Take a booking back from approval (its maker), or send it back with a reason (its approver): a draft again. */
export async function sendBackWorkflow(supabase: SupabaseClient, batchId: string, note: string | null): Promise<WorkflowBatch> {
  return batchOf(await rpc<unknown>(supabase, 'accounting_workflow_send_back', { p_batch_id: batchId, p_note: note || null }));
}

/** Let one of the caller's drafts go. */
export async function discardWorkflowDraft(supabase: SupabaseClient, batchId: string): Promise<WorkflowBatch> {
  return batchOf(await rpc<unknown>(supabase, 'accounting_workflow_discard', { p_batch_id: batchId }));
}

/** Reopen a rolled back booking as a new draft of the caller's, with its inputs. */
export async function reopenWorkflow(supabase: SupabaseClient, batchId: string): Promise<WorkflowBatch> {
  return batchOf(await rpc<unknown>(supabase, 'accounting_workflow_reopen', { p_batch_id: batchId }));
}

/** Turn maker-checker on or off for a client. */
export async function setWorkflowApproval(supabase: SupabaseClient, clientId: string, required: boolean): Promise<{ clientId: string; approvalRequired: boolean }> {
  return rpc(supabase, 'accounting_set_workflow_approval', { p_client_id: clientId, p_required: required });
}

/** Maker-checker in each client the caller sees, and who can approve there. */
export async function loadApprovalSettings(supabase: SupabaseClient): Promise<{ approval: WorkflowApproval[]; approvers: WorkflowApprover[] }> {
  const [approval, approvers] = await Promise.all([
    rpc<WorkflowApproval[]>(supabase, 'accounting_workflow_settings', {}),
    rpc<WorkflowApprover[]>(supabase, 'accounting_workflow_approvers', {}),
  ]);
  return { approval: Array.isArray(approval) ? approval : [], approvers: Array.isArray(approvers) ? approvers : [] };
}

async function requestRuns(supabase: SupabaseClient, bookIds: readonly string[]) {
  for (const bookId of bookIds) {
    const { error } = await supabase.rpc('accounting_request_run', { p_book_id: bookId, p_basis_code: null });
    if (error) console.warn(`accounting workflow: could not ask ${bookId} to run: ${error.message}`);
  }
}

async function writePlan(supabase: SupabaseClient, plan: WorkflowPlan, batchId: string, records: BatchRecords, options: { userId: string | null; today: string }) {
  const [book] = await loadEntityStates(supabase, [plan.bookIds[0]]);
  const clientId = book?.client_id;
  if (!clientId) throw new Error('The book has no client.');
  const short = batchId.replace(/-/g, '').slice(0, 8).toUpperCase();
  const [names, templates, sourceId, types] = await Promise.all([
    relationshipNames(supabase, [FLOW_LINK, BOOK_LINK, SECURITY_LINK, CONTRACT_LINK, CARRY_LINK, ...ISSUER_LINKS.map((row) => row.code)]),
    templateIds(supabase, ['POSITION_STANDARD', 'STANDARD_CASHFLOW', 'INTEREST_CONTRACT_STANDARD', 'SECURITY_STANDARD', 'ISSUER_STANDARD']),
    manualSource(supabase),
    attributeTypes(supabase, [
      'CASHFLOW_DATE', 'CASHFLOW_TYPE', 'AMOUNT', 'CURRENCY', 'PAYMENT_STATUS', 'CASHFLOW_FACE_AMOUNT', 'CASHFLOW_SETTLE_DATE', 'CASHFLOW_ACCRUED_INTEREST', 'CASHFLOW_CARRY_SHARE',
      'TRADE_DATE', 'POSITION_CURRENCY',
      ...plan.contracts.flatMap((contract) => Object.keys(contract.attributes)),
      ...plan.securities.flatMap((security) => [...Object.keys(security.attributes), ...Object.keys(security.issuerAttributes || {})]),
      ...plan.positions.flatMap((position) => Object.keys(position.attributes || {})),
      ...plan.changes.map((change) => change.attributeCode),
    ]),
  ]);
  const ids = new Map<string, string>();
  const idOf = (ref: { id: string } | { key: string }) => ('id' in ref ? ref.id : ids.get(ref.key) || (() => { throw new Error(`Record ${refKey(ref)} was not created.`); })());
  const items: GoldenListItem[] = [];
  const write = (entityId: string, code: string, raw: string | number | null | undefined, validFrom: string, override: string | null = null) => {
    if (raw == null || String(raw).trim() === '') return;
    const def = types.get(code);
    if (!def) return;
    items.push({ entityId, attributeId: def.id, sourceId, validFrom, value: valueColumns(def.type, String(raw), override) });
  };
  const link = async (code: string, parentId: string, childId: string, validFrom: string) => {
    const { error } = await supabase.from('entity_relationships').insert({
      parent_entity_id: parentId, child_entity_id: childId, relationship_type: names.get(code) || code, relationship_code: code, is_primary: true, valid_from: validFrom,
    });
    if (error && error.code !== '23505' && !/duplicate key/.test(error.message || '')) throw fail(error);
  };
  const create = async (row: { code: string; name: string; domain: string; templateId: string | null; description: string }, valuesFrom: string | null): Promise<string> => {
    const { data, error } = await supabase.from('master_entities').insert({
      entity_code: row.code, entity_name: row.name, domain_code: row.domain, template_id: row.templateId, description: row.description, client_id: clientId, created_by: options.userId,
    }).select('id').single();
    if (error || !data) {
      if (error && (error.code === '23505' || /duplicate key/.test(error.message || ''))) throw new Error(`A record with the code ${row.code} is already on file; give another code.`);
      throw error ? fail(error) : new Error(`${row.name} could not be created.`);
    }
    const id = (data as { id: string }).id;
    records.created.push({ id, domain: row.domain, code: row.code, name: row.name, valuesFrom });
    return id;
  };
  const why = `${plan.title} (booking ${short})`;

  // The fund's position in a security, read through the shared link reader both ways round.
  const heldPosition = async (bookId: string, securityId: string, on: string): Promise<string | null> => {
    const [inFundUp, inFundDown] = await Promise.all([
      links(supabase, BOOK_LINK, 'child_entity_id', [bookId], on, LATEST),
      links(supabase, BOOK_LINK, 'parent_entity_id', [bookId], on, LATEST),
    ]);
    const candidates = [...new Set([...inFundUp.map((row) => row.parent_entity_id), ...inFundDown.map((row) => row.child_entity_id)])];
    if (!candidates.length) return null;
    const [down, up] = await Promise.all([
      links(supabase, SECURITY_LINK, 'parent_entity_id', candidates, on, LATEST),
      links(supabase, SECURITY_LINK, 'child_entity_id', candidates, on, LATEST),
    ]);
    const match = down.find((row) => row.child_entity_id === securityId)?.parent_entity_id || up.find((row) => row.parent_entity_id === securityId)?.child_entity_id || null;
    if (!match) return null;
    const [state] = await loadEntityStates(supabase, [match]);
    return state && state.is_active !== false && state.domain_code === 'POSITION' ? match : null;
  };

  // New tranches: the standard security template, the old note's terms and issuer.
  for (const security of plan.securities) {
    const from = plan.effectiveDate;
    const id = await create({ code: security.code, name: security.name, domain: 'SECURITY', templateId: templates.get('SECURITY_STANDARD') || null, description: why }, earlier(from, options.today));
    ids.set(security.key, id);
    // A new loan's borrower: one on file, or a new issuer.
    if (security.issuer) {
      const issuerRef = security.issuer;
      let issuerId = 'id' in issuerRef ? issuerRef.id : ids.get(issuerRef.key) || null;
      if (!issuerId && 'key' in issuerRef) {
        const issuerName = (security.issuerName || security.name).trim();
        issuerId = await create({ code: security.issuerCode || `ISS-${short}-${issuerName.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)}`, name: issuerName, domain: 'ISSUER', templateId: templates.get('ISSUER_STANDARD') || null, description: why }, earlier(from, options.today));
        ids.set(issuerRef.key, issuerId);
        for (const [code, value] of Object.entries(security.issuerAttributes || {})) write(issuerId, code, value, earlier(from, options.today));
      }
      if (issuerId) await link(ISSUER_LINKS[0].code, id, issuerId, from);
    }
    for (const { code, side } of security.copyFrom ? ISSUER_LINKS : []) {
      const rows = await links(supabase, code, side === 'parent' ? 'parent_entity_id' : 'child_entity_id', [security.copyFrom], from, LATEST);
      for (const row of rows) {
        if (side === 'parent') await link(code, id, row.child_entity_id, from);
        else await link(code, row.parent_entity_id, id, from);
      }
    }
    for (const [code, value] of Object.entries(security.attributes)) write(id, code, value, earlier(from, options.today));
  }
  // Contracts: a rolled version, or a new tranche's copy of the old note's.
  for (const contract of plan.contracts) {
    const securityId = idOf(contract.security);
    const id = await create({ code: `INT-${short}-${records.created.filter((row) => row.domain === 'INTEREST_CONTRACT').length + 1}`, name: contract.name, domain: 'INTEREST_CONTRACT', templateId: templates.get('INTEREST_CONTRACT_STANDARD') || null, description: why }, contract.valuesFrom);
    ids.set(contract.key, id);
    await link(CONTRACT_LINK, securityId, id, contract.valuesFrom);
    for (const [code, value] of Object.entries(contract.attributes)) write(id, code, value, contract.valuesFrom);
  }
  // Positions in the funds that take a holding they do not hold yet.
  for (const position of plan.positions) {
    const from = earlier(plan.effectiveDate, options.today);
    const securityId = idOf(position.security);
    // A position the fund already holds in the security (one the engine has not kept yet, such as a deal booking's) is used.
    let id = await heldPosition(position.bookId, securityId, plan.effectiveDate);
    if (id) records.created.push({ id, domain: 'POSITION', code: position.code, name: position.name, valuesFrom: from, reused: true });
    else id = await create({ code: position.code, name: position.name, domain: 'POSITION', templateId: templates.get('POSITION_STANDARD') || null, description: why }, from);
    ids.set(position.key, id);
    await link(BOOK_LINK, id, position.bookId, plan.effectiveDate);
    await link(SECURITY_LINK, id, securityId, plan.effectiveDate);
    write(id, 'TRADE_DATE', plan.effectiveDate, from);
    for (const [code, value] of Object.entries(position.attributes || {})) write(id, code, value, from);
  }
  // The cash flows the ledger reads, and the carry links between them.
  let flowNumber = 0;
  for (const flow of plan.flows) {
    flowNumber += 1;
    const from = earlier(flow.date, options.today);
    const id = await create({ code: `CF-WF-${short}-${String(flowNumber).padStart(3, '0')}`, name: flow.label, domain: 'CASH_FLOW', templateId: templates.get('STANDARD_CASHFLOW') || null, description: why }, from);
    ids.set(flow.key, id);
    await link(FLOW_LINK, idOf(flow.position), id, flow.date);
    write(id, 'CASHFLOW_DATE', flow.date, from);
    write(id, 'CASHFLOW_SETTLE_DATE', flow.date, from);
    write(id, 'CASHFLOW_TYPE', flow.type, from);
    write(id, 'AMOUNT', flow.amount, from);
    write(id, 'CURRENCY', flow.currency, from);
    write(id, 'PAYMENT_STATUS', RECEIVED_TYPES.has(flow.type) ? 'RECEIVED' : 'PAID', from);
    write(id, 'CASHFLOW_FACE_AMOUNT', flow.face, from);
    write(id, 'CASHFLOW_ACCRUED_INTEREST', flow.accruedInterest, from);
    write(id, 'CASHFLOW_CARRY_SHARE', flow.carryShare, from);
  }
  for (const flow of plan.flows) if (flow.carryFrom) await link(CARRY_LINK, idOf({ key: flow.carryFrom }), idOf({ key: flow.key }), flow.date);
  // Values on records on file: a rolled contract's status.
  for (const change of plan.changes) {
    write(change.entityId, change.attributeCode, change.after, change.validFrom, why);
    records.changed.push({ entityId: change.entityId, entityName: change.entityName, attributeCode: change.attributeCode, before: change.before, after: change.after, validFrom: change.validFrom });
  }
  if (items.length) await writeGoldenValues(supabase, items);
}

// ---------------------------------------------------------------------------------------------------
// Rollback

/** The bookings the caller can see, newest first. */
export async function loadWorkflowBatches(supabase: SupabaseClient, kind?: BatchKind | null, limit = 200): Promise<WorkflowBatch[]> {
  const data = await rpc<unknown[]>(supabase, 'accounting_workflow_batches', { p_kind: kind || null, p_limit: limit });
  return (Array.isArray(data) ? data : []).map(batchOf);
}

async function writeRollback(supabase: SupabaseClient, writes: Array<{ entityId: string; entityName?: string; attributeCode: string; before: string | null; after: string | null; validFrom: string }>, reason: string) {
  const [types, sourceId] = await Promise.all([attributeTypes(supabase, writes.map((row) => row.attributeCode)), manualSource(supabase)]);
  const items: GoldenListItem[] = [];
  for (const row of writes) {
    const def = types.get(row.attributeCode);
    if (!def) continue;
    items.push({
      entityId: row.entityId, attributeId: def.id, sourceId, validFrom: row.validFrom,
      value: row.after == null ? null : valueColumns(def.type, row.after, `Rolled back: ${reason}`),
    });
  }
  if (items.length) await writeGoldenValues(supabase, items);
}

/** Each record's current value of one attribute, for the rollback's own record of what it changed. */
async function currentValues(supabase: SupabaseClient, ids: string[], code: string, date: string): Promise<Map<string, string | null>> {
  const defs = await attributeTypes(supabase, [code]);
  const values = await valuesFor(supabase, ids, defs, date, LATEST);
  return new Map(ids.map((id) => [id, text(read(values, id, defs.get(code))) || null]));
}

/**
 * The books a booking touches whose effective day is locked, on any basis the engine keeps: a booking can
 * be rolled back until its effective day is locked (docs/INVESTMENT_ACCOUNTING.md, "Workflows").
 */
export function lockedOver(books: ReadonlyArray<{ bookId: string; bookName: string; basis: string; mode: string; lockedThrough: string | null }>, batch: Pick<WorkflowBatch, 'bookIds' | 'effectiveDate'>) {
  return books.filter((book) => book.mode !== 'REPORTING_ONLY' && batch.bookIds.includes(book.bookId) && book.lockedThrough && book.lockedThrough >= batch.effectiveDate);
}

/**
 * The booking a rollback would undo, once it may be: the database says the caller may roll it back (it is
 * booked, they manage its books, a reason is given) and no book it touches has locked its effective day.
 * Writes nothing: the rollback makes this check first, and the assistant makes it before it asks.
 */
export async function checkRollback(supabase: SupabaseClient, batchId: string, reason: string): Promise<WorkflowBatch> {
  const batch = batchOf(await rpc<unknown>(supabase, 'accounting_workflow_rollback_check', { p_batch_id: batchId, p_reason: reason }));
  const locked = lockedOver(await loadAccountingBooks(supabase), batch);
  if (locked.length) {
    throw Object.assign(new Error(`${batch.title} cannot be rolled back: its effective day ${batch.effectiveDate} is locked in ${locked.map((row) => `${row.bookName} (${row.basis}, through ${row.lockedThrough})`).join(', ')}. Book a correcting workflow instead.`), { code: '22023' });
  }
  return batch;
}

/**
 * Roll a booking back, with the reason. The cash flows it wrote are marked rolled back and the contracts
 * it added cancelled; what it changed is put back. Positions and tranches it created stay on file, holding
 * nothing once the books run.
 */
export async function rollBackWorkflow(supabase: SupabaseClient, batchId: string, reason: string, today: string): Promise<WorkflowBatch> {
  const batch = await checkRollback(supabase, batchId, reason);
  const created = (batch.records?.created || []).filter((row) => !row.reused);
  const flows = created.filter((row) => row.domain === 'CASH_FLOW');
  const contracts = created.filter((row) => row.domain === 'INTEREST_CONTRACT');
  const [flowStatus, contractStatus] = await Promise.all([
    currentValues(supabase, flows.map((row) => row.id), 'PAYMENT_STATUS', today),
    currentValues(supabase, contracts.map((row) => row.id), 'CONTRACT_STATUS', today),
  ]);
  const writes: ChangedValue[] = [
    ...flows.map((row) => ({ entityId: row.id, entityName: row.name, attributeCode: 'PAYMENT_STATUS', before: flowStatus.get(row.id) ?? null, after: ROLLED_BACK_STATUS, validFrom: row.valuesFrom || batch.effectiveDate })),
    ...contracts.map((row) => ({ entityId: row.id, entityName: row.name, attributeCode: 'CONTRACT_STATUS', before: contractStatus.get(row.id) ?? null, after: CANCELLED, validFrom: row.valuesFrom || batch.effectiveDate })),
    ...(batch.records?.changed || []).map((row) => ({ entityId: row.entityId, entityName: row.entityName, attributeCode: row.attributeCode, before: row.after, after: row.before, validFrom: row.validFrom })),
  ];
  await writeRollback(supabase, writes, reason.trim());
  const done = batchOf(await rpc<unknown>(supabase, 'accounting_workflow_rolled_back', { p_batch_id: batchId, p_reason: reason, p_changes: writes }));
  await requestRuns(supabase, batch.bookIds);
  return done;
}

/**
 * Roll back one cash flow booked by hand or loaded from a file. One a workflow wrote goes back with its
 * whole booking (its carry in and out belong together), so it is refused here and the booking named.
 */
export async function rollBackTransaction(supabase: SupabaseClient, cashFlowId: string, reason: string, today: string): Promise<{ batch: WorkflowBatch | null; bookedBy: WorkflowBatch | null }> {
  if (reason.trim().length < 3) throw Object.assign(new Error('Say why it is being rolled back.'), { code: '22023' });
  const bookedBy = await rpc<unknown>(supabase, 'accounting_workflow_batch_of', { p_entity_id: cashFlowId });
  if (bookedBy) return { batch: null, bookedBy: batchOf(bookedBy) };
  const [carriedIn, carriedOut] = await Promise.all([
    links(supabase, CARRY_LINK, 'child_entity_id', [cashFlowId], today, LATEST),
    links(supabase, CARRY_LINK, 'parent_entity_id', [cashFlowId], today, LATEST),
  ]);
  if (carriedIn.length || carriedOut.length) throw Object.assign(new Error('This cash flow carries into (or from) another; roll back both together from the booking that wrote them.'), { code: '22023' });
  const [flowLink] = await links(supabase, FLOW_LINK, 'child_entity_id', [cashFlowId], today, LATEST);
  if (!flowLink) throw Object.assign(new Error('There is no such cash flow on a position, or you cannot see it.'), { code: 'P0002' });
  const [asChild, asParent] = await Promise.all([
    links(supabase, BOOK_LINK, 'parent_entity_id', [flowLink.parent_entity_id], today, LATEST),
    links(supabase, BOOK_LINK, 'child_entity_id', [flowLink.parent_entity_id], today, LATEST),
  ]);
  const bookId = asChild[0]?.child_entity_id || asParent[0]?.parent_entity_id;
  if (!bookId) throw Object.assign(new Error('The cash flow\'s position is in no fund.'), { code: 'P0002' });
  const defs = await attributeTypes(supabase, ['PAYMENT_STATUS', 'CASHFLOW_DATE']);
  const values = await valuesFor(supabase, [cashFlowId], defs, today, LATEST);
  const status = text(read(values, cashFlowId, defs.get('PAYMENT_STATUS'))) || null;
  if ((status || '').toUpperCase() === ROLLED_BACK_STATUS) throw Object.assign(new Error('This cash flow is already rolled back.'), { code: '22023' });
  const date = dayOf(text(read(values, cashFlowId, defs.get('CASHFLOW_DATE')))) || today;
  const [flow] = await loadEntityStates(supabase, [cashFlowId]);
  const change: ChangedValue = { entityId: cashFlowId, entityName: flow?.entity_name || flow?.entity_code, attributeCode: 'PAYMENT_STATUS', before: status, after: ROLLED_BACK_STATUS, validFrom: earlier(date, today) };
  const batchId = await rpc<string>(supabase, 'accounting_workflow_begin', {
    p_kind: 'TRANSACTION_ROLLBACK', p_title: `Rolled back ${flow?.entity_code || 'a cash flow'}`, p_effective_date: date, p_book_ids: [bookId],
    p_params: { cashFlowId, reason: reason.trim() }, p_legs: [],
  });
  let error: string | null = null;
  try {
    await writeRollback(supabase, [change], reason.trim());
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  const batch = batchOf(await rpc<unknown>(supabase, 'accounting_workflow_finish', { p_batch_id: batchId, p_records: { created: [], changed: [change] }, p_error: error }));
  if (error) throw new Error(error);
  await requestRuns(supabase, [bookId]);
  return { batch, bookedBy: null };
}

export type { WorkflowKind };

// ---------------------------------------------------------------------------------------------------
// The Workflows items' view

const shiftDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The roll window the Contract roll item opens on: 45 days either side of the As Of day. */
export const defaultRollWindow = (date: string) => ({ from: shiftDays(date, -45), to: shiftDays(date, 45) });

/** What the Workflows items read on the As Of day: the choices and every booking the caller can see. */
export async function loadWorkflowsView(supabase: SupabaseClient, date: string, window?: { from?: string | null; to?: string | null } | null): Promise<WorkflowsView> {
  const fallback = defaultRollWindow(date);
  const rollWindow = { from: window?.from || fallback.from, to: window?.to || fallback.to };
  const [choices, batches, settings] = await Promise.all([loadWorkflowChoices(supabase, date, rollWindow), loadWorkflowBatches(supabase), loadApprovalSettings(supabase)]);
  const { summaries, allFacilities, contracts, ...picked } = choices;
  const [receivables, paymentsDue] = await Promise.all([loadReceivables(supabase, allFacilities, date), loadPaymentsDue(supabase, allFacilities, date, new Map(summaries.map((book) => [book.bookId, book.bookName])))]);
  const inbox = workflowInbox({
    date, books: summaries, facilities: allFacilities.filter((facility) => !facility.outsideScope), contracts,
    rolls: rollCandidates(contracts, { from: fallback.from, to: addDays(date, DUE_DAYS) }), receivables, paymentsDue, batches,
    approvalRequired: settings.approval.some((row) => row.approvalRequired),
  });
  const locks = summaries.filter((book) => book.mode !== 'REPORTING_ONLY').map((book) => ({
    bookId: book.bookId, bookName: book.bookName, basis: book.basis, lockedThrough: book.lockedThrough, lastRunOn: book.lastRun?.finishedAt?.slice(0, 10) || null,
  }));
  return { ...picked, date, batches, inbox, locks, ...settings };
}

/** The Check step as the page shows it: the plan with its journal, the checks beside it and what it will book. */
export interface CheckedWorkflow {
  plan: CheckedPlan;
  /** The plan's own stops and warnings, and what is on file around it. A stop blocks Book. */
  checks: WorkflowCheck[];
  summary: ReturnType<typeof summaryOf>;
  /** Maker-checker is on: the booking is asked of a second person, who books it. */
  approvalRequired: boolean;
  approvers: WorkflowApprover[];
  /** Books the plan touches that the caller may not manage, by name. Booking needs every one. */
  cannotManage: string[];
}

/**
 * Work a workflow out for the Check step, whole: what the Check screen shows beside a plan, from the
 * functions it shows it with (previewWorkflow, checksOf, summaryOf) and the Workflows view read on the
 * day. Writes nothing. The assistant reads this before it offers to book.
 */
export async function checkWorkflow(supabase: SupabaseClient, workflow: WorkflowInput, today: string): Promise<CheckedWorkflow> {
  const [plan, view] = await Promise.all([previewWorkflow(supabase, workflow, today), loadWorkflowsView(supabase, today)]);
  return {
    plan,
    checks: checksOf(plan, view),
    summary: summaryOf(plan, view),
    approvalRequired: approvalOn(view),
    approvers: view.approvers,
    cannotManage: booksNotManaged(plan, view),
  };
}

/**
 * Each kept position's interest receivable at the end of the day, on each engine basis: what the Inbox
 * reads for a negative accrual. One roll-forward call per basis, for the one day.
 */
async function loadReceivables(supabase: SupabaseClient, facilities: readonly AccountingFacilitySummary[], date: string): Promise<Receivable[]> {
  const rows = facilities.filter((facility) => !facility.outsideScope).flatMap((facility) => facility.holders.map((holder) => ({ ...holder, securityId: facility.securityId, securityName: facility.name })));
  if (!rows.length) return [];
  const out: Receivable[] = [];
  const bases = [...new Set(rows.map((row) => row.basis))];
  await Promise.all(bases.map(async (basis) => {
    const positionIds = [...new Set(rows.filter((row) => row.basis === basis).map((row) => row.positionId))];
    let data: RollforwardData;
    try {
      data = await rpc<RollforwardData>(supabase, 'accounting_rollforward', { p_basis_code: basis, p_from: date, p_to: date, p_book_id: null, p_position_ids: positionIds });
    } catch {
      return;
    }
    const names = new Map(data.books.map((book) => [book.bookId, book.bookName]));
    for (const roll of positionRolls(data, data.setup?.accounts || [], data.setup?.accountMap || [])) {
      if (!roll.positionId) continue;
      const held = rows.find((row) => row.positionId === roll.positionId && row.bookId === roll.bookId && row.basis === basis);
      if (!held) continue;
      out.push({
        bookId: roll.bookId, bookName: names.get(roll.bookId) || roll.bookId, positionId: roll.positionId, securityId: held.securityId, securityName: held.securityName, basis,
        interestReceivable: money(roll.balances.find((row) => row.key === 'interestReceivable')?.closing ?? 0),
      });
    }
  }));
  // The engine's first basis leads: GAAP before the rest.
  return out.sort((a, b) => Number(b.basis === 'GAAP') - Number(a.basis === 'GAAP') || a.basis.localeCompare(b.basis));
}

/** Positions per accounting_activity call: it takes at most 200. */
const ACTIVITY_CHUNK = 200;

/**
 * Payments whose day has passed by the As Of day with less cash than was accrued for them: the true-ups of
 * each book's last run on each engine basis, short or unpaid. What the Inbox reads for interest short or unpaid.
 */
async function loadPaymentsDue(supabase: SupabaseClient, facilities: readonly AccountingFacilitySummary[], date: string, bookNames: ReadonlyMap<string, string>): Promise<PaymentDue[]> {
  const rows = facilities.filter((facility) => !facility.outsideScope).flatMap((facility) => facility.holders.map((holder) => ({ ...holder, securityName: facility.name })));
  if (!rows.length) return [];
  const out: PaymentDue[] = [];
  const bases = [...new Set(rows.map((row) => row.basis))];
  await Promise.all(bases.map(async (basis) => {
    const positionIds = [...new Set(rows.filter((row) => row.basis === basis).map((row) => row.positionId))];
    const chunks: string[][] = [];
    for (let i = 0; i < positionIds.length; i += ACTIVITY_CHUNK) chunks.push(positionIds.slice(i, i + ACTIVITY_CHUNK));
    await Promise.all(chunks.map(async (chunk) => {
      let data: { trueUps?: Array<InterestTrueUp & { bookId: string }> };
      try {
        data = await rpc(supabase, 'accounting_activity', { p_basis_code: basis, p_from: date, p_to: date, p_book_id: null, p_position_ids: chunk });
      } catch {
        return;
      }
      for (const trueUp of data.trueUps || []) {
        if (trueUp.status !== 'SHORT' && trueUp.status !== 'UNPAID') continue;
        if (!trueUp.payDate || trueUp.payDate > date) continue;
        const held = rows.find((row) => row.positionId === trueUp.positionId && row.bookId === trueUp.bookId && row.basis === basis);
        if (!held) continue;
        out.push({
          bookId: trueUp.bookId, bookName: bookNames.get(trueUp.bookId) || trueUp.bookId, positionId: trueUp.positionId, positionName: held.securityName,
          securityName: held.securityName, basis, payDate: trueUp.payDate, accrued: money(trueUp.accrued), received: money(trueUp.received),
          owed: money(-trueUp.difference), status: trueUp.status,
        });
      }
    }));
  }));
  return out.sort((a, b) => Number(b.basis === 'GAAP') - Number(a.basis === 'GAAP') || a.basis.localeCompare(b.basis));
}

/** read_surface for the Workflows branch, read with a book's id: every item's tabs on the As Of day. */
export async function readAccountingWorkflowTabs(supabase: SupabaseClient, asOfDate?: string | null) {
  const date = asOfDate && /^\d{4}-\d{2}-\d{2}/.test(asOfDate) ? asOfDate.slice(0, 10) : new Date().toISOString().slice(0, 10);
  return allWorkflowTabs(await loadWorkflowsView(supabase, date));
}
