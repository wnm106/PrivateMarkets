/**
 * Accounting on the page: the queries and changes the Accounting page makes.
 * What each tab shows and tells the assistant is built in
 * packages/graphql/src/lib/accounting/tabs.ts. See docs/INVESTMENT_ACCOUNTING.md.
 */

import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { CREATE_ENTITY_MUTATION, UPDATE_ENTITY_MUTATION } from '@/lib/graphql';
import type { AccountingFacilityView, AccountingPositionView, facilityTabs, positionTabs } from '@tapestrai/graphql/src/lib/accounting/position-tabs';
import type { AccountingFacilitySummary } from '@tapestrai/graphql/src/lib/accounting/read';
import type { AccountingBookSummary, AccountingBookView, accountingTabs } from '@tapestrai/graphql/src/lib/accounting/tabs';
import type { lotTabs } from '@tapestrai/graphql/src/lib/accounting/lot-tabs';
import type { AccountingSetupView, setupTabs } from '@tapestrai/graphql/src/lib/accounting/setup-tabs';

export type AccountingTabs = ReturnType<typeof accountingTabs>;
export type PositionTabs = ReturnType<typeof positionTabs>;
export type FacilityTabs = ReturnType<typeof facilityTabs>;
export type LotTabs = ReturnType<typeof lotTabs>;
export type SetupTabs = ReturnType<typeof setupTabs>;
export type { AccountingFacilitySummary };

const BOOKS = `query AccountingBooks { accountingBooks }`;
const BOOK = `query AccountingBook($bookId: ID!, $basis: String!, $from: Date, $to: Date) { accountingBook(bookId: $bookId, basis: $basis, from: $from, to: $to) }`;
const POSITION = `query AccountingPosition($bookId: ID!, $positionId: ID!, $basis: String!, $from: Date, $to: Date) { accountingPosition(bookId: $bookId, positionId: $positionId, basis: $basis, from: $from, to: $to) }`;
const FACILITIES = `query AccountingFacilities($asOf: Date) { accountingFacilities(asOf: $asOf) }`;
const FACILITY = `query AccountingFacility($securityId: ID!, $basis: String, $from: Date, $to: Date) { accountingFacility(securityId: $securityId, basis: $basis, from: $from, to: $to) }`;
const SETUP = `query AccountingSetup { accountingSetup }`;
const FUNDS = `query AccountingFunds { funds(pagination: { first: 500 }) { edges { node { id entityCode entityName } } } }`;

const RESULT = `ok data errors { message code }`;
const SET_COVERAGE = `mutation SetAccountingCoverage($bookId: ID!, $basis: String!, $mode: String!, $startsOn: Date!, $positionId: ID, $note: String) {
  setAccountingCoverage(bookId: $bookId, basis: $basis, mode: $mode, startsOn: $startsOn, positionId: $positionId, note: $note) { ${RESULT} }
}`;
const RUN = `mutation RunAccounting($bookId: ID!, $basis: String) { runAccounting(bookId: $bookId, basis: $basis) { ${RESULT} } }`;
const LOCK = `mutation LockAccountingDay($bookId: ID!, $basis: String!, $through: Date!, $note: String) {
  lockAccountingDay(bookId: $bookId, basis: $basis, through: $through, note: $note) { ${RESULT} }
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

export async function loadAccountingBooks(): Promise<{ books: AccountingBookSummary[]; bases: AccountingBasis[]; error: string }> {
  const result = await graphqlQuery<{ accountingBooks: { books: AccountingBookSummary[]; bases: AccountingBasis[] } }>(BOOKS, {}, 'network-only');
  return { books: result.data?.accountingBooks?.books || [], bases: result.data?.accountingBooks?.bases || [], error: problem(result.error) };
}

export async function loadAccountingBook(bookId: string, basis: string, from: string | null, to: string | null): Promise<{ view: AccountingBookView | null; tabs: AccountingTabs | null; error: string }> {
  const result = await graphqlQuery<{ accountingBook: { view: AccountingBookView; tabs: AccountingTabs } | null }>(BOOK, { bookId, basis, from, to }, 'network-only');
  return { view: result.data?.accountingBook?.view || null, tabs: result.data?.accountingBook?.tabs || null, error: problem(result.error) };
}

export async function loadAccountingPosition(bookId: string, positionId: string, basis: string, from: string, to: string): Promise<{ view: AccountingPositionView | null; tabs: PositionTabs | null; error: string }> {
  const result = await graphqlQuery<{ accountingPosition: { view: AccountingPositionView; tabs: PositionTabs } | null }>(POSITION, { bookId, positionId, basis, from, to }, 'network-only');
  return { view: result.data?.accountingPosition?.view || null, tabs: result.data?.accountingPosition?.tabs || null, error: problem(result.error) };
}

export async function loadAccountingFacilities(asOf: string | null): Promise<{ facilities: AccountingFacilitySummary[]; error: string }> {
  const result = await graphqlQuery<{ accountingFacilities: AccountingFacilitySummary[] }>(FACILITIES, { asOf }, 'network-only');
  return { facilities: result.data?.accountingFacilities || [], error: problem(result.error) };
}

export async function loadAccountingFacility(securityId: string, basis: string | null, from: string, to: string): Promise<{ view: AccountingFacilityView | null; tabs: FacilityTabs | null; error: string }> {
  const result = await graphqlQuery<{ accountingFacility: { view: AccountingFacilityView; tabs: FacilityTabs } | null }>(FACILITY, { securityId, basis, from, to }, 'network-only');
  return { view: result.data?.accountingFacility?.view || null, tabs: result.data?.accountingFacility?.tabs || null, error: problem(result.error) || (result.data && !result.data.accountingFacility ? 'No position the engine keeps is linked to this facility, or you cannot see it.' : '') };
}

export async function loadAccountingSetup(): Promise<{ view: AccountingSetupView | null; tabs: SetupTabs | null; error: string }> {
  const result = await graphqlQuery<{ accountingSetup: { view: AccountingSetupView; tabs: SetupTabs } | null }>(SETUP, {}, 'network-only');
  return { view: result.data?.accountingSetup?.view || null, tabs: result.data?.accountingSetup?.tabs || null, error: problem(result.error) };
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
export const lockAccountingDay = (bookId: string, basis: string, through: string, note: string | null) => change(LOCK, 'lockAccountingDay', { bookId, basis, through, note });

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
