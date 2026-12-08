/**
 * Assemble the fund surface from registered entities.
 * Stored facts are the editable inputs. Called capital, TVPI, variances,
 * coverage, and exposure are arithmetic on those facts.
 * A NAV line is an attribute of the NAV statement. Fund administrator and
 * internal are two sources of that amount.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  acceptedLineCodes, FUND_ADMIN_SOURCE, INTERNAL_SOURCE, loadNavLineAttributes, readSourceAmounts, sourceAmount,
} from './nav-statement-lines';
import { capitalFromShare, capitalFromStatements, statementsTo, type CapitalStatement } from './investor-capital';
import { readInBatches } from './read-batches';
import { knowledgeInstant } from './temporal-attributes';

export { knowledgeInstant };

const CODES = [
  'NAV', 'FUND_CASH_BALANCE', 'FUND_STRATEGY', 'FUND_VINTAGE', 'FUND_REPORTING_DATE',
  'FUND_TOTAL_COMMITMENTS', 'FUND_COMMITMENTS_CLOSED', 'FUND_INVESTMENT_PERIOD_END',
  'FUND_TARGET_CALLED_PCT', 'FUND_GROSS_IRR', 'FUND_FEE_DRAG_PTS', 'FUND_EXPENSE_DRAG_PTS',
  'FUND_CARRY_DRAG_PTS', 'FUND_UNFUNDED_BORROWER_COMMITMENTS', 'FUND_LIQUIDITY_COVERAGE_MIN',
  'INVESTOR_TYPE', 'COMMITMENT_AMOUNT', 'COMMITMENT_STATUS', 'COMMITMENT_PAST_DUE',
  'ACTIVITY_DATE', 'ACTIVITY_KIND', 'ACTIVITY_AMOUNT', 'ACTIVITY_STATUS', 'ACTIVITY_OUTSTANDING', 'ACTIVITY_NOTICE',
  'STATEMENT_PERIOD_END', 'STATEMENT_PERIOD_LABEL', 'STATEMENT_TOLERANCE_PCT', 'STATEMENT_CERTIFIED',
  'STATEMENT_ACCEPTED_LINES',
  'PLAN_QUARTER_END', 'PLAN_CALLED_PCT', 'PLAN_NAV', 'PLAN_CALL_AMOUNT', 'PLAN_ORDER',
  'FACILITY_COMMITMENT', 'FACILITY_DRAWN', 'FACILITY_BORROWING_BASE', 'FACILITY_MATURITY',
  'FORECAST_QUARTER_END', 'FORECAST_ORDER', 'FORECAST_INTEREST', 'FORECAST_REPAYMENTS',
  'FORECAST_NEW_FUNDINGS', 'FORECAST_FEES', 'FORECAST_DISTRIBUTIONS', 'FORECAST_CAPITAL_CALLS', 'FORECAST_FACILITY_PAYDOWN',
  'POSITION_STRATEGY', 'POSITION_COST', 'MARKET_VALUE', 'POSITION_INCOME', 'POSITION_REALIZED_GAIN',
  'POSITION_GROSS_IRR', 'POSITION_MARK', 'POSITION_AGENT_MARK', 'POSITION_COUPON', 'POSITION_LEVERAGE',
  'POSITION_IS_FLOATING', 'POSITION_MARK_RESOLVED', 'POSITION_IS_HYPOTHETICAL', 'SECTOR',
  'ISSUER_LEGAL_NAME',
  'CAPACCT_PERIOD_END', 'CAPACCT_CONTRIBUTIONS', 'CAPACCT_DISTRIBUTIONS', 'CAPACCT_CLOSING',
  'CAPACCT_CONTRIBUTED_ITD', 'CAPACCT_DISTRIBUTED_ITD', 'CAPACCT_UNFUNDED',
] as const;

/** The share-of-book dimensions a rule can carry as metadata.exposure_dimension. */
export type ExposureDimension = 'strategy' | 'sector' | 'issuer';
const EXPOSURE_DIMENSIONS: readonly ExposureDimension[] = ['strategy', 'sector', 'issuer'];

const FUND_STRATEGY: Record<string, string> = {
  DIRECT_LENDING: 'Direct lending',
  OPPORTUNISTIC_CREDIT: 'Opportunistic credit',
  ASSET_BASED_FINANCE: 'Asset-based finance',
  SPECIAL_SITUATIONS: 'Special situations',
};

const POSITION_STRATEGY: Record<string, string> = {
  SENIOR_SECURED: 'Senior secured',
  UNITRANCHE: 'Unitranche',
  MEZZANINE: 'Mezzanine',
  ASSET_BASED: 'Asset-based',
};

const INVESTOR_TYPE: Record<string, string> = {
  PENSION: 'Pension',
  INSURANCE: 'Insurance',
  FAMILY_OFFICE: 'Family office',
  ENDOWMENT: 'Endowment',
  FUND_OF_FUNDS: 'Fund of funds',
  FOUNDATION: 'Foundation',
  GENERAL_PARTNER: 'General partner',
};

const ACTIVITY_STATUS: Record<string, string> = {
  FUNDED: 'Funded',
  PAID: 'Paid',
  PROJECTED: 'Projected',
  SCHEDULED: 'Scheduled',
};

const STATEMENT_TITLES: Record<string, { title: string; period: (label: string) => string }> = {
  BS: {
    title: 'Statement of Assets and Liabilities',
    period: (label) => `As of ${label}. In millions of US dollars, unaudited`,
  },
  OPS: {
    title: 'Statement of Operations',
    period: (label) => `Three months ended ${label}. In millions of US dollars, unaudited`,
  },
  CHANGES: {
    title: 'Statement of Changes in Net Assets',
    period: (label) => `Three months ended ${label}. In millions of US dollars, unaudited`,
  },
  CASH: {
    title: 'Statement of Cash Flows',
    period: (label) => `Three months ended ${label}. In millions of US dollars, unaudited`,
  },
};

export type ValueRow = {
  entity_id: string;
  attribute_id: string;
  golden_value: string | null;
  golden_value_numeric: number | null;
  valid_from?: string | null;
  valid_to?: string | null;
};
export type Def = { id: string; code: string };
export type EntityRow = { id: string; entity_code: string; entity_name: string; domain_code?: string; client_id?: string; description?: string | null };
export type Rel = {
  parent_entity_id: string;
  child_entity_id: string;
  valid_from: string | null;
  valid_to: string | null;
  system_from: string | null;
  system_to: string | null;
};

export interface FundAmountCell {
  amount: number | null;
  entityId: string | null;
  attributeCode: string | null;
}

export interface FundLine {
  id: string;
  label: string;
  role: string;
  indent: number;
  administrator: number | null;
  shadow: number | null;
  variance: number | null;
  variancePct: number | null;
  status: string | null;
  reviewable: boolean;
  statement: string;
  signed: number | null;
}

export interface FundSurface {
  fundId: string;
  fundCode: string;
  fundName: string;
  strategyCode: string;
  strategyLabel: string;
  vintage: string;
  reportingDate: string;
  commitmentsClosed: string;
  investmentPeriodEnd: string;
  monthsRemaining: number | null;
  nav: number;
  commitments: number;
  called: number;
  distributed: number;
  unfunded: number;
  netPaidIn: number;
  grossIrr: number | null;
  feeDrag: number | null;
  expenseDrag: number | null;
  carryDrag: number | null;
  netIrr: number | null;
  tvpi: number | null;
  dpi: number | null;
  rvpi: number | null;
  cash: number;
  unfundedBorrower: number;
  liquidityMin: number;
  targetCalledPct: number;
  facilityAvailability: number;
  availableLiquidity: number;
  liquidityCoverage: number | null;
  investmentsFairValue: number;
  activePositions: number;
  sectorCount: number;
  floatingRatePct: number | null;
  weightedLeverage: number | null;
  weightedMark: number | null;
  marksBelow: number;
  reviewOpen: number;
  reviewFlagged: number;
  certified: boolean;
  tolerancePct: number;
  statementId: string | null;
  periodLabel: string;
  facility: null | {
    id: string;
    name: string;
    commitment: number;
    drawn: number;
    borrowingBase: number;
    availability: number;
    utilization: number | null;
    maturity: string;
  };
  navChart: { labels: string[]; values: Array<number | null> };
  pacingChart: { labels: string[]; plan: Array<number | null>; actual: Array<number | null>; projected: Array<number | null> };
  activityChart: { labels: string[]; calls: number[]; distributions: number[] };
  rollforward: FundLine[];
  composition: FundLine[];
  plans: Array<{
    id: string;
    label: string;
    quarterEnd: string;
    callAmount: number | null;
    cumulative: number | null;
    calledPct: number | null;
    unfunded: number | null;
    planPct: number | null;
    versusPts: number | null;
    future: boolean;
  }>;
  activities: Array<{
    id: string;
    date: string;
    label: string;
    kind: string;
    amount: number;
    signed: number;
    status: string;
    statusLabel: string;
    outstanding: number | null;
    notice: string;
    pctOfCommitments: number | null;
  }>;
  statements: Array<{ kind: string; title: string; period: string; comparable: boolean; rows: FundLine[] }>;
  marks: Array<{
    id: string;
    name: string;
    mark: number | null;
    agent: number | null;
    difference: number | null;
    impact: number | null;
    status: string | null;
  }>;
  positions: Array<{
    id: string;
    name: string;
    strategyCode: string;
    strategy: string;
    sector: string;
    issuer: string;
    issuerId: string | null;
    cost: number;
    fairValue: number;
    income: number;
    realized: number;
    gain: number;
    moic: number | null;
    grossIrr: number | null;
    mark: number | null;
    coupon: string;
    leverage: number | null;
    floating: boolean;
    active: boolean;
  }>;
  forecastLabels: string[];
  forecastRows: Array<{ label: string; emphasize: boolean; cells: FundAmountCell[] }>;
  investors: Array<{
    id: string;
    investorId: string;
    name: string;
    typeCode: string;
    typeLabel: string;
    commitment: number;
    sharePct: number | null;
    called: number;
    unfunded: number;
    distributions: number;
    nav: number;
    status: string;
    pastDue: number;
    /** STATEMENT: from the investor's latest capital account statement. ESTIMATE: its commitment share of the fund. */
    source: string;
    statementDate: string | null;
    statementId: string | null;
  }>;
  investorTypes: Array<{ label: string; amount: number; sharePct: number | null }>;
  exposure: {
    strategy: ExposureBar[];
    sector: ExposureBar[];
    issuer: ExposureBar[];
  };
  pacing: {
    calledPct: number | null;
    planPct: number | null;
    planLabel: string;
    behindPts: number | null;
    behindAmount: number | null;
    requiredCall: number | null;
    trailingCall: number | null;
    /** Plan quarters from the As Of date to the end of the investment period, the quarters requiredCall is spread over. */
    quartersRemaining: number;
    /** Capital still to call to reach the target called share. */
    callToTarget: number | null;
  };
  nextCall: { id: string; amount: number; notice: string; date: string } | null;
  largestInvestor: { name: string; sharePct: number | null } | null;
  pastDue: { amount: number; name: string } | null;
  investorCount: number;
}

interface ExposureBar {
  key: string;
  label: string;
  amount: number;
  sharePct: number | null;
  limitPct: number | null;
  status: string;
  ruleId: string | null;
  ruleCode: string | null;
  thresholdId: string | null;
}

export interface ExposureThreshold {
  id: string;
  entityId: string | null;
  groupValue: string | null;
  rankFrom: number | null;
  rankTo: number | null;
  soft: number | null;
  hard: number | null;
  applies: boolean;
  validFrom: string;
  validTo: string;
}

export interface ExposureLimitPick {
  limitPct: number | null;
  softPct: number | null;
  thresholdId: string | null;
}

export function asOfDate(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const match = String(value ?? '').match(/\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : new Date().toISOString().slice(0, 10);
}

export function inForce(row: Rel, asOf: string, knowledge: string): boolean {
  const validFrom = String(row.valid_from || '').slice(0, 10);
  const validTo = String(row.valid_to || '9999-12-31').slice(0, 10);
  if (validFrom && validFrom > asOf) return false;
  if (validTo && validTo < asOf) return false;
  const known = new Date(knowledge).getTime();
  const systemFrom = row.system_from ? new Date(row.system_from).getTime() : 0;
  const systemTo = row.system_to ? new Date(row.system_to).getTime() : Number.POSITIVE_INFINITY;
  return systemFrom <= known && systemTo >= known;
}

export function numeric(row: ValueRow | undefined): number | null {
  if (!row) return null;
  if (row.golden_value_numeric != null) return Number(row.golden_value_numeric);
  if (row.golden_value == null || row.golden_value === '') return null;
  const parsed = Number(row.golden_value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function text(row: ValueRow | undefined): string {
  return row?.golden_value?.trim() || '';
}

export function flag(row: ValueRow | undefined): boolean {
  const value = text(row).toLowerCase();
  return value === 'true' || value === 't' || value === '1';
}

function num(value: number | null | undefined): number {
  return value == null || !Number.isFinite(value) ? 0 : value;
}

function monthsBetween(from: string, to: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return null;
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  const months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + (end.getUTCMonth() - start.getUTCMonth());
  // A month-end reporting date has already closed, so that month is not still remaining.
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  const closed = start.getUTCDate() === lastDay ? 1 : 0;
  return Math.max(months - closed, 0);
}

function lineStatus(
  admin: number | null,
  shadow: number | null,
  resolved: boolean,
  reviewable: boolean,
  tolerance: number,
): string | null {
  if (!reviewable || admin == null || shadow == null) return null;
  const variance = admin - shadow;
  if (Math.abs(variance) <= 1) return 'OK';
  const base = Math.abs(shadow) > 1 ? shadow : admin;
  const pct = Math.abs(base) <= 1 ? 100 : Math.abs(variance / base) * 100;
  if (pct <= tolerance + 1e-9) return 'OK';
  return resolved ? 'RESOLVED' : 'REVIEW';
}

function markStatus(mark: number | null, agent: number | null, resolved: boolean): string | null {
  if (mark == null || agent == null) return null;
  if (Math.abs(mark - agent) <= 1) return 'OK';
  return resolved ? 'RESOLVED' : 'REVIEW';
}

function dayOn(value: string, asOf: string, side: 'from' | 'to'): boolean {
  const day = (value || (side === 'from' ? '0001-01-01' : '9999-12-31')).slice(0, 10);
  return side === 'from' ? day <= asOf : day >= asOf;
}

/**
 * The limit a compliance rule uses for one group, read only from the fund's
 * own rows, as compliance.resolve_threshold reads them: a named group before
 * a rank band, and a rank band before the plain limit. No row, or a row that
 * opts out, is no limit. There is no rule-wide limit.
 * The returned threshold id is only the fund's row for this exact group,
 * which is the row an edit of that name should update.
 */
export function resolveExposureLimit(
  rows: ExposureThreshold[],
  fundId: string,
  group: string,
  rank: number,
  asOf: string,
): ExposureLimitPick {
  const candidates = rows.filter((row) => {
    if (!dayOn(row.validFrom, asOf, 'from') || !dayOn(row.validTo, asOf, 'to')) return false;
    if (row.entityId !== fundId) return false;
    if (row.groupValue && row.groupValue !== group) return false;
    if (row.rankFrom == null) return true;
    if (rank < row.rankFrom) return false;
    return row.rankTo == null || rank <= row.rankTo;
  });
  candidates.sort((a, b) => {
    const grouped = (a.groupValue ? 0 : 1) - (b.groupValue ? 0 : 1);
    if (grouped) return grouped;
    return (a.rankFrom != null ? 0 : 1) - (b.rankFrom != null ? 0 : 1);
  });
  const picked = candidates[0];
  if (!picked || !picked.applies) return { limitPct: null, softPct: null, thresholdId: null };
  const specific = picked.groupValue === group && picked.rankFrom == null;
  return {
    limitPct: picked.hard,
    softPct: picked.soft,
    thresholdId: specific ? picked.id : null,
  };
}

export function exposureStatus(share: number | null, hard: number | null, soft: number | null = null): string {
  if (share == null || hard == null || hard <= 0) return 'OK';
  if (share >= hard) return 'OVER';
  const warn = soft != null && soft > 0 ? soft : hard * 0.85;
  if (share >= warn) return 'NEAR';
  return 'OK';
}

async function attributeDefs(supabase: SupabaseClient): Promise<Map<string, Def>> {
  const { data, error } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', [...CODES]);
  if (error) throw new Error(error.message);
  const defs = new Map<string, Def>();
  for (const row of data || []) defs.set(row.attribute_code, { id: row.id, code: row.attribute_code });
  return defs;
}

export async function valuesFor(
  supabase: SupabaseClient,
  entityIds: string[],
  defs: Map<string, Def>,
  asOf: string,
  knowledge: string,
  options: { concurrency?: number } = {},
) {
  const out = new Map<string, ValueRow>();
  const attributeIds = [...defs.values()].map((def) => def.id);
  if (!entityIds.length || !attributeIds.length) return out;
  // One call per 2,000 records, as one JSON array past the row cap (20270101120000): a page of
  // thousands of records is one or two round trips, not dozens. Until that function is on the
  // database, the batches below.
  if (await valuesInOneCall(supabase, entityIds, attributeIds, asOf, knowledge, out)) return out;
  // PostgREST caps a single response at 1,000 rows. A batch holds as many records as fit under it
  // with every attribute asked for (40 with the fund surface's full list, more with fewer).
  const size = Math.max(40, Math.min(400, Math.floor(900 / attributeIds.length)));
  const slices: string[][] = [];
  for (let index = 0; index < entityIds.length; index += size) slices.push(entityIds.slice(index, index + size));
  const runOne = async (slice: string[]) => {
    const { data, error } = await supabase.schema('golden_master').rpc('winning_attribute_values', {
      p_entity_ids: slice,
      p_attribute_ids: attributeIds,
      p_as_of: asOf,
      p_knowledge: knowledge,
      p_require_text: false,
    });
    if (error) throw new Error(error.message);
    for (const row of (data || []) as ValueRow[]) out.set(`${row.entity_id}|${row.attribute_id}`, row);
  };
  const lanes = Math.max(1, Math.min(options.concurrency ?? 1, slices.length));
  let next = 0;
  await Promise.all(Array.from({ length: lanes }, async () => {
    while (next < slices.length) await runOne(slices[next++]);
  }));
  return out;
}

const ONE_CALL_RECORDS = 2000;
let oneCallMissing = false;
const missingReaders = new Set<string>();

/**
 * Rows for many ids from a one-call reader (20270101120000): the ids go in the request body and
 * the rows come back as one JSON array, so neither the address length nor the 1,000-row cap
 * applies. Null when the database does not have the reader yet, so the caller reads in batches.
 */
export async function inOneCall<T>(
  supabase: SupabaseClient,
  fn: 'entity_rows_json' | 'relationship_rows_json',
  ids: string[],
  args: (batch: string[]) => Record<string, unknown>,
): Promise<T[] | null> {
  // A client without rpc (a test double of the table reads) reads in batches.
  if (missingReaders.has(fn) || typeof (supabase as { rpc?: unknown }).rpc !== 'function') return null;
  const unique = [...new Set(ids)].filter(Boolean);
  const slices: string[][] = [];
  for (let index = 0; index < unique.length; index += ONE_CALL_RECORDS) slices.push(unique.slice(index, index + ONE_CALL_RECORDS));
  const results = await Promise.all(slices.map((slice) => supabase.rpc(fn, args(slice))));
  for (const { error } of results) {
    if (!error) continue;
    if (isMissingFunction(error)) {
      missingReaders.add(fn);
      return null;
    }
    throw new Error(error.message);
  }
  return results.flatMap(({ data }) => (Array.isArray(data) ? data : []) as T[]);
}

/** Whether an error says the database has no such function yet (PostgREST or Postgres). */
export function isMissingFunction(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === 'PGRST202' || error.code === '42883' || /could not find the function|does not exist/i.test(error.message || '');
}

async function valuesInOneCall(
  supabase: SupabaseClient,
  entityIds: string[],
  attributeIds: string[],
  asOf: string,
  knowledge: string,
  out: Map<string, ValueRow>,
): Promise<boolean> {
  if (oneCallMissing) return false;
  const slices: string[][] = [];
  for (let index = 0; index < entityIds.length; index += ONE_CALL_RECORDS) slices.push(entityIds.slice(index, index + ONE_CALL_RECORDS));
  const results = await Promise.all(slices.map((slice) => supabase.schema('golden_master').rpc('winning_attribute_values_json', {
    p_entity_ids: slice,
    p_attribute_ids: attributeIds,
    p_as_of: asOf,
    p_knowledge: knowledge,
    p_require_text: false,
  })));
  for (const { error } of results) {
    if (!error) continue;
    if (isMissingFunction(error)) {
      oneCallMissing = true;
      return false;
    }
    throw new Error(error.message);
  }
  for (const { data } of results) {
    for (const row of (Array.isArray(data) ? data : []) as ValueRow[]) out.set(`${row.entity_id}|${row.attribute_id}`, row);
  }
  return true;
}

export function read(values: Map<string, ValueRow>, entityId: string, def: Def | undefined): ValueRow | undefined {
  if (!def) return undefined;
  return values.get(`${entityId}|${def.id}`);
}

export async function links(
  supabase: SupabaseClient,
  code: string,
  column: 'parent_entity_id' | 'child_entity_id',
  ids: string[],
  asOf: string,
  knowledge: string,
): Promise<Rel[]> {
  if (!ids.length) return [];
  const rows = (await inOneCall<Rel>(supabase, 'relationship_rows_json', ids, (batch) => ({ p_relationship_code: code, p_column: column, p_ids: batch })))
    ?? await readInBatches<Rel>(ids, (batch, from, to) => supabase
      .from('entity_relationships')
      .select('parent_entity_id, child_entity_id, valid_from, valid_to, system_from, system_to')
      .eq('relationship_code', code)
      .in(column, batch)
      .order('id')
      .range(from, to));
  return rows.filter((row) => inForce(row, asOf, knowledge));
}

/** Every version of a link as known now or before, without the date filter: for a reader that asks whether it held at any time in a window. */
export async function linkHistory(
  supabase: SupabaseClient,
  code: string,
  column: 'parent_entity_id' | 'child_entity_id',
  ids: string[],
): Promise<Rel[]> {
  if (!ids.length) return [];
  return readInBatches<Rel>(ids, (batch, from, to) => supabase
    .from('entity_relationships')
    .select('parent_entity_id, child_entity_id, valid_from, valid_to, system_from, system_to')
    .eq('relationship_code', code)
    .in(column, batch)
    .order('id')
    .range(from, to));
}

interface ExposureRule {
  id: string;
  code: string;
  thresholds: ExposureThreshold[];
}

/**
 * The share-of-book rules, found by metadata.exposure_dimension (strategy,
 * sector, issuer), and this fund's own limits for them.
 */
async function loadExposureRules(
  supabase: SupabaseClient,
  fundId: string,
): Promise<Map<ExposureDimension, ExposureRule>> {
  const out = new Map<ExposureDimension, ExposureRule>();
  const compliance = supabase.schema('compliance');
  const { data: tagged, error } = await compliance
    .from('rules')
    .select('id, rule_code, metadata')
    .not('metadata->>exposure_dimension', 'is', null);
  if (error) throw new Error(error.message);
  const dimensionOf = (rule: { metadata?: Record<string, unknown> | null }) => {
    const value = rule.metadata?.exposure_dimension;
    return EXPOSURE_DIMENSIONS.find((dimension) => dimension === value) || null;
  };
  const rules = (tagged || []).filter((rule) => dimensionOf(rule));
  const ids = (rules || []).map((rule) => rule.id as string);
  if (!ids.length) return out;
  const { data: thresholds, error: thresholdError } = await compliance
    .from('rule_thresholds')
    .select('id, rule_id, entity_id, group_value, rank_from, rank_to, soft_limit_value, hard_limit_value, applies, valid_from, valid_to')
    .in('rule_id', ids)
    .eq('entity_id', fundId);
  if (thresholdError) throw new Error(thresholdError.message);
  const numberOrNull = (value: unknown) => (value == null || value === '' ? null : Number(value));
  for (const rule of rules || []) {
    const dimension = dimensionOf(rule);
    if (!dimension || out.has(dimension)) continue;
    out.set(dimension, {
      id: rule.id,
      code: rule.rule_code,
      thresholds: (thresholds || []).filter((row) => row.rule_id === rule.id).map((row) => ({
        id: row.id,
        entityId: row.entity_id,
        groupValue: row.group_value,
        rankFrom: row.rank_from == null ? null : Number(row.rank_from),
        rankTo: row.rank_to == null ? null : Number(row.rank_to),
        soft: numberOrNull(row.soft_limit_value),
        hard: numberOrNull(row.hard_limit_value),
        applies: row.applies !== false,
        validFrom: String(row.valid_from || ''),
        validTo: String(row.valid_to || ''),
      })),
    });
  }
  return out;
}

export async function loadEntities(supabase: SupabaseClient, ids: string[]): Promise<EntityRow[]> {
  if (!ids.length) return [];
  const rows = await inOneCall<EntityRow>(supabase, 'entity_rows_json', ids, (batch) => ({ p_ids: batch }));
  if (rows) return rows;
  return readInBatches<EntityRow>(ids, (batch, from, to) => supabase
    .from('master_entities')
    .select('id, entity_code, entity_name, domain_code, client_id')
    .in('id', batch)
    .order('id')
    .range(from, to));
}

/** Records by id with whether each is active, for readers that must see inactive records too (a covenant to restate). */
export async function loadEntityStates(supabase: SupabaseClient, ids: string[]): Promise<Array<EntityRow & { is_active: boolean }>> {
  if (!ids.length) return [];
  return readInBatches<EntityRow & { is_active: boolean }>(ids, (batch, from, to) => supabase
    .from('master_entities')
    .select('id, entity_code, entity_name, domain_code, client_id, is_active')
    .in('id', batch)
    .order('id')
    .range(from, to));
}

/** Every active record of one entity type the caller may read. */
export async function loadEntitiesOfDomain(supabase: SupabaseClient, domainCode: string): Promise<EntityRow[]> {
  const out: EntityRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('master_entities')
      .select('id, entity_code, entity_name, description')
      .eq('domain_code', domainCode)
      .eq('is_active', true)
      .order('id')
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...((data || []) as EntityRow[]));
    if ((data || []).length < 1000) break;
  }
  return out;
}

/**
 * The live book: positions with a market value above zero that are not pre-trade scenarios.
 * The fund page and the fund list both count positions and sum market value through this.
 */
export function liveBook<T extends { fairValue: number; hypothetical: boolean }>(positions: readonly T[]): { live: T[]; count: number; fairValue: number } {
  const live = positions.filter((item) => !item.hypothetical && item.fairValue > 0);
  return { live, count: live.length, fairValue: live.reduce((sum, item) => sum + item.fairValue, 0) };
}

/** What a credit facility can still lend: the commitment, capped by the borrowing base, less what is drawn. */
export function facilityAvailable(commitment: number, borrowingBase: number, drawn: number): number {
  return Math.min(commitment, borrowingBase) - drawn;
}

/**
 * Dry powder: what the fund can put to work. Cash, plus commitments not yet called, plus what its
 * credit facility can still lend. A negative uncalled amount or availability counts as none.
 */
export function dryPowder(parts: { cash: number | null; uncalled: number | null; facilityAvailability: number | null }): number {
  return Math.max(0, parts.cash ?? 0) + Math.max(0, parts.uncalled ?? 0) + Math.max(0, parts.facilityAvailability ?? 0);
}

/**
 * What a fund has called and paid out by a date: funded calls and paid
 * distributions dated on or before it. The fund surface and the investor
 * surface both read capital to date through this.
 */
export function capitalToDate(
  activities: ReadonlyArray<{ kind: string; status: string; date: string; amount: number }>,
  asOf: string,
): { called: number; distributed: number } {
  const happened = (date: string) => !date || date.slice(0, 10) <= asOf;
  let called = 0;
  let distributed = 0;
  for (const item of activities) {
    if (!happened(item.date)) continue;
    if (item.kind === 'CAPITAL_CALL' && item.status === 'FUNDED') called += item.amount;
    else if (item.kind === 'DISTRIBUTION' && item.status === 'PAID') distributed += item.amount;
  }
  return { called, distributed };
}

/**
 * Every fund below this one (FUND_PARENT, followed down), as the compliance engine consolidates a
 * parent fund's positions by default. A parent's book is its own positions and its sleeves'.
 */
export async function descendantFunds(
  supabase: SupabaseClient,
  fundId: string,
  asOf: string,
  knowledge: string,
): Promise<string[]> {
  const seen = new Set<string>([fundId]);
  let frontier = [fundId];
  while (frontier.length) {
    const rels = await links(supabase, 'FUND_PARENT', 'parent_entity_id', frontier, asOf, knowledge);
    frontier = rels.map((row) => row.child_entity_id).filter((id) => !seen.has(id));
    for (const id of frontier) seen.add(id);
  }
  seen.delete(fundId);
  return [...seen];
}

export async function loadFundSurface(
  supabase: SupabaseClient,
  fundId: string,
  asOfInput: string | null | undefined,
  knowledgeInput?: string | null,
): Promise<FundSurface> {
  const asOf = asOfDate(asOfInput);
  const knowledge = knowledgeInstant(knowledgeInput);
  const lookup = /^[0-9a-f-]{36}$/i.test(fundId) ? 'id' : 'entity_code';
  const { data: fund, error: fundError } = await supabase
    .from('master_entities')
    .select('id, entity_code, entity_name, domain_code')
    .eq(lookup, fundId)
    .maybeSingle();
  if (fundError) throw new Error(fundError.message);
  if (!fund || fund.domain_code !== 'FUND') throw new Error('Fund not found');

  const tie = [asOf, knowledge] as const;
  // Independent reads: ask for them together. Each is filtered by the same dates.
  const [commitmentRels, activityRels, statementRels, planRels, facilityRels, forecastRels, positionRels] = await Promise.all([
    links(supabase, 'COMMITMENT_FUND', 'child_entity_id', [fund.id], ...tie),
    links(supabase, 'ACTIVITY_FUND', 'child_entity_id', [fund.id], ...tie),
    links(supabase, 'STATEMENT_FUND', 'child_entity_id', [fund.id], ...tie),
    links(supabase, 'PLAN_FUND', 'child_entity_id', [fund.id], ...tie),
    links(supabase, 'FACILITY_FUND', 'child_entity_id', [fund.id], ...tie),
    links(supabase, 'FORECAST_FUND', 'child_entity_id', [fund.id], ...tie),
    descendantFunds(supabase, fund.id, asOf, knowledge)
      .then((sleeves) => links(supabase, 'POSITION_FUND', 'child_entity_id', [fund.id, ...sleeves], ...tie)),
  ]);

  const commitmentIds = commitmentRels.map((row) => row.parent_entity_id);
  const activityIds = activityRels.map((row) => row.parent_entity_id);
  const statementIds = statementRels.map((row) => row.parent_entity_id);
  const planIds = planRels.map((row) => row.parent_entity_id);
  const facilityIds = facilityRels.map((row) => row.parent_entity_id);
  const forecastIds = forecastRels.map((row) => row.parent_entity_id);
  const positionIds = positionRels.map((row) => row.parent_entity_id);

  // Capital account statements (PCAPs) on file for the fund, each for one investor and one period.
  // The account chain, the commitment investors and the position securities do not depend on each other.
  const accountChain = (async () => {
    const accountRels = await links(supabase, 'CAPACCT_FUND', 'child_entity_id', [fund.id], ...tie);
    const ids = accountRels.map((row) => row.parent_entity_id);
    return { accountIds: ids, accountInvestorRels: await links(supabase, 'CAPACCT_INVESTOR', 'parent_entity_id', ids, asOf, knowledge) };
  })();
  const [{ accountIds, accountInvestorRels }, investorRels, securityRels] = await Promise.all([
    accountChain,
    links(supabase, 'COMMITMENT_INVESTOR', 'parent_entity_id', commitmentIds, asOf, knowledge),
    links(supabase, 'POSITION_SECURITY', 'parent_entity_id', positionIds, asOf, knowledge),
  ]);
  const investorOf = new Map(investorRels.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const investorIds = [...new Set(investorRels.map((row) => row.child_entity_id))];

  const securityOf = new Map(securityRels.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const securityIds = [...new Set(securityRels.map((row) => row.child_entity_id))];
  const issuerRels = await links(supabase, 'SECURITY_ISSUER', 'parent_entity_id', securityIds, asOf, knowledge);
  const issuerOfSecurity = new Map(issuerRels.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const issuerIds = [...new Set(issuerRels.map((row) => row.child_entity_id))];

  const rows = await loadEntities(supabase, [
    ...commitmentIds, ...activityIds, ...statementIds, ...planIds, ...facilityIds,
    ...forecastIds, ...positionIds, ...investorIds, ...issuerIds,
  ]);
  const named = new Map(rows.map((row) => [row.id, row]));

  const defs = await attributeDefs(supabase);
  const values = await valuesFor(supabase, [
    fund.id, ...commitmentIds, ...activityIds, ...statementIds, ...planIds, ...facilityIds,
    ...forecastIds, ...positionIds, ...investorIds, ...issuerIds, ...accountIds,
  ], defs, asOf, knowledge);
  const def = (code: string) => defs.get(code);
  const n = (id: string, code: string) => numeric(read(values, id, def(code)));
  const t = (id: string, code: string) => text(read(values, id, def(code)));
  const b = (id: string, code: string) => flag(read(values, id, def(code)));

  const reportingDate = t(fund.id, 'FUND_REPORTING_DATE') || asOf;
  const commitments = num(n(fund.id, 'FUND_TOTAL_COMMITMENTS'));
  const nav = num(n(fund.id, 'NAV'));
  const cash = num(n(fund.id, 'FUND_CASH_BALANCE'));
  const grossIrr = n(fund.id, 'FUND_GROSS_IRR');
  const feeDrag = n(fund.id, 'FUND_FEE_DRAG_PTS');
  const expenseDrag = n(fund.id, 'FUND_EXPENSE_DRAG_PTS');
  const carryDrag = n(fund.id, 'FUND_CARRY_DRAG_PTS');
  const netIrr = [grossIrr, feeDrag, expenseDrag, carryDrag].every((item) => item != null)
    ? num(grossIrr) - num(feeDrag) - num(expenseDrag) - num(carryDrag)
    : null;
  const targetCalledPct = num(n(fund.id, 'FUND_TARGET_CALLED_PCT') ?? 90);
  const unfundedBorrower = num(n(fund.id, 'FUND_UNFUNDED_BORROWER_COMMITMENTS'));
  const liquidityMin = num(n(fund.id, 'FUND_LIQUIDITY_COVERAGE_MIN') ?? 1.25);
  const investmentPeriodEnd = t(fund.id, 'FUND_INVESTMENT_PERIOD_END');
  const strategyCode = t(fund.id, 'FUND_STRATEGY');

  const activities = activityIds.map((id) => {
    const kind = t(id, 'ACTIVITY_KIND');
    const amount = num(n(id, 'ACTIVITY_AMOUNT'));
    const status = t(id, 'ACTIVITY_STATUS');
    return {
      id,
      date: t(id, 'ACTIVITY_DATE'),
      label: named.get(id)?.entity_name || 'Activity',
      kind,
      amount,
      signed: kind === 'DISTRIBUTION' ? -amount : amount,
      status,
      statusLabel: ACTIVITY_STATUS[status] || status || '—',
      outstanding: n(id, 'ACTIVITY_OUTSTANDING'),
      notice: t(id, 'ACTIVITY_NOTICE'),
      code: named.get(id)?.entity_code || '',
    };
  }).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.code.localeCompare(b.code)));

  const happened = (date: string) => !date || date.slice(0, 10) <= asOf;
  const { called, distributed } = capitalToDate(activities, asOf);
  const unfunded = commitments - called;
  const ratio = (top: number) => (called > 0 ? top / called : null);

  const plans = planIds.map((id) => ({
    id,
    label: named.get(id)?.entity_name || '',
    quarterEnd: t(id, 'PLAN_QUARTER_END'),
    planPct: n(id, 'PLAN_CALLED_PCT'),
    navAmount: n(id, 'PLAN_NAV'),
    callAmount: n(id, 'PLAN_CALL_AMOUNT'),
    order: num(n(id, 'PLAN_ORDER')),
  })).sort((a, b) => a.order - b.order || a.quarterEnd.localeCompare(b.quarterEnd));

  const calledThrough = (quarterEnd: string) => activities
    .filter((item) => item.kind === 'CAPITAL_CALL' && item.status === 'FUNDED' && item.date && item.date <= quarterEnd)
    .reduce((sum, item) => sum + item.amount, 0);

  let projectedCursor = called;
  const lastActual = plans.reduce((found, plan, index) => (plan.quarterEnd && plan.quarterEnd <= asOf ? index : found), -1);
  const pacingChart = {
    labels: plans.map((plan) => plan.label),
    plan: plans.map((plan) => plan.planPct),
    actual: plans.map((plan) => (plan.quarterEnd && plan.quarterEnd <= asOf && commitments ? calledThrough(plan.quarterEnd) / commitments * 100 : null)),
    projected: plans.map(() => null as number | null),
  };
  if (lastActual >= 0) {
    pacingChart.projected[lastActual] = pacingChart.actual[lastActual];
    projectedCursor = calledThrough(plans[lastActual].quarterEnd);
    for (let index = lastActual + 1; index < plans.length; index += 1) {
      projectedCursor += num(plans[index].callAmount);
      pacingChart.projected[index] = commitments ? projectedCursor / commitments * 100 : null;
    }
  }

  const historical = plans.filter((plan) => plan.quarterEnd && plan.quarterEnd <= asOf);
  const activityChart = {
    labels: historical.map((plan) => plan.label),
    calls: historical.map((plan, index) => {
      const prior = index === 0 ? '' : historical[index - 1].quarterEnd;
      return activities
        .filter((item) => item.kind === 'CAPITAL_CALL' && item.status === 'FUNDED' && item.date > prior && item.date <= plan.quarterEnd)
        .reduce((sum, item) => sum + item.amount, 0);
    }),
    distributions: historical.map((plan, index) => {
      const prior = index === 0 ? '' : historical[index - 1].quarterEnd;
      return activities
        .filter((item) => item.kind === 'DISTRIBUTION' && item.status === 'PAID' && item.date > prior && item.date <= plan.quarterEnd)
        .reduce((sum, item) => sum + item.amount, 0);
    }),
  };

  const currentPlan = lastActual >= 0 ? plans[lastActual] : null;
  const calledPct = commitments ? called / commitments * 100 : null;
  const behindPts = currentPlan?.planPct != null && calledPct != null ? currentPlan.planPct - calledPct : null;
  const callToTarget = commitments ? targetCalledPct / 100 * commitments - called : null;
  const futureQuarters = plans.filter((plan) => plan.quarterEnd > asOf && (!investmentPeriodEnd || plan.quarterEnd <= investmentPeriodEnd));
  const fundedCalls = activities.filter((item) => item.kind === 'CAPITAL_CALL' && item.status === 'FUNDED' && happened(item.date)).slice().sort((a, b) => a.date.localeCompare(b.date));
  const trailing = fundedCalls.slice(-4);
  const trailingCall = trailing.length ? trailing.reduce((sum, item) => sum + item.amount, 0) / trailing.length : null;

  const navShown = reportingDate > asOf
    ? plans.filter((plan) => plan.quarterEnd && plan.quarterEnd <= asOf && plan.navAmount != null).at(-1)?.navAmount ?? nav
    : nav;

  const planRows = plans.filter((plan) => plan.quarterEnd > asOf).map((plan) => {
    const cumulativePct = pacingChart.projected[plans.indexOf(plan)];
    const cumulative = cumulativePct != null && commitments ? cumulativePct / 100 * commitments : null;
    return {
      id: plan.id,
      label: plan.label,
      quarterEnd: plan.quarterEnd,
      callAmount: plan.callAmount,
      cumulative,
      calledPct: cumulativePct,
      unfunded: cumulative != null ? commitments - cumulative : null,
      planPct: plan.planPct,
      versusPts: cumulativePct != null && plan.planPct != null ? cumulativePct - plan.planPct : null,
      future: true,
    };
  });

  const facilityId = facilityIds[0] || null;
  const facilityCommitment = facilityId ? num(n(facilityId, 'FACILITY_COMMITMENT')) : 0;
  const facilityDrawn = facilityId ? num(n(facilityId, 'FACILITY_DRAWN')) : 0;
  const borrowingBase = facilityId ? num(n(facilityId, 'FACILITY_BORROWING_BASE')) : 0;
  const facilityAvailability = facilityId ? facilityAvailable(facilityCommitment, borrowingBase, facilityDrawn) : 0;
  const facility = facilityId ? {
    id: facilityId,
    name: named.get(facilityId)?.entity_name || 'Credit facility',
    commitment: facilityCommitment,
    drawn: facilityDrawn,
    borrowingBase,
    availability: facilityAvailability,
    utilization: facilityCommitment ? facilityDrawn / facilityCommitment * 100 : null,
    maturity: t(facilityId, 'FACILITY_MATURITY'),
  } : null;

  const positions = positionIds
    .map((id) => {
      const securityId = securityOf.get(id) || '';
      const issuerId = issuerOfSecurity.get(securityId) || '';
      const cost = num(n(id, 'POSITION_COST'));
      const fairValue = num(n(id, 'MARKET_VALUE'));
      const income = num(n(id, 'POSITION_INCOME'));
      const realized = num(n(id, 'POSITION_REALIZED_GAIN'));
      const strategy = t(id, 'POSITION_STRATEGY');
      return {
        id,
        code: named.get(id)?.entity_code || '',
        name: named.get(id)?.entity_name || 'Position',
        strategyCode: strategy,
        strategy: POSITION_STRATEGY[strategy] || strategy || '—',
        sector: t(issuerId, 'SECTOR') || '—',
        issuer: named.get(issuerId)?.entity_name || '—',
        issuerKey: t(issuerId, 'ISSUER_LEGAL_NAME') || named.get(issuerId)?.entity_name || '—',
        issuerId: issuerId || null,
        cost,
        fairValue,
        income,
        realized,
        gain: fairValue + income + realized - cost,
        moic: cost ? (fairValue + income + realized) / cost : null,
        grossIrr: n(id, 'POSITION_GROSS_IRR'),
        mark: n(id, 'POSITION_MARK'),
        agent: n(id, 'POSITION_AGENT_MARK'),
        coupon: t(id, 'POSITION_COUPON'),
        leverage: n(id, 'POSITION_LEVERAGE'),
        floating: b(id, 'POSITION_IS_FLOATING'),
        resolved: b(id, 'POSITION_MARK_RESOLVED'),
        hypothetical: b(id, 'POSITION_IS_HYPOTHETICAL'),
        active: fairValue > 0,
      };
    })
    .filter((item) => !item.hypothetical)
    .sort((a, b) => a.code.localeCompare(b.code));

  const { live, fairValue: investmentsFairValue } = liveBook(positions);
  const floatingValue = live.filter((item) => item.floating).reduce((sum, item) => sum + item.fairValue, 0);
  const weightedLeverage = investmentsFairValue
    ? live.reduce((sum, item) => sum + item.fairValue * num(item.leverage), 0) / investmentsFairValue
    : null;
  const weightedMark = investmentsFairValue
    ? live.reduce((sum, item) => sum + item.fairValue * num(item.mark), 0) / investmentsFairValue
    : null;

  const exposureRules = await loadExposureRules(supabase, fund.id);
  const bars = (dimension: ExposureDimension): ExposureBar[] => {
    const rule = exposureRules.get(dimension);
    const grouped = new Map<string, { label: string; amount: number }>();
    for (const position of live) {
      const key = dimension === 'strategy' ? position.strategyCode : dimension === 'sector' ? position.sector : position.issuerKey;
      const label = dimension === 'strategy' ? position.strategy : dimension === 'issuer' ? position.issuer : key;
      const current = grouped.get(key) || { label, amount: 0 };
      current.amount += position.fairValue;
      grouped.set(key, current);
    }
    return [...grouped.entries()]
      .map(([key, value]) => ({
        key,
        label: value.label,
        amount: value.amount,
        sharePct: investmentsFairValue ? value.amount / investmentsFairValue * 100 : null,
      }))
      .sort((a, b) => b.amount - a.amount || a.key.localeCompare(b.key))
      .map((bar, index) => {
        const pick = rule
          ? resolveExposureLimit(rule.thresholds, fund.id, bar.key, index + 1, asOf)
          : { limitPct: null, softPct: null, thresholdId: null };
        return {
          ...bar,
          limitPct: pick.limitPct,
          status: exposureStatus(bar.sharePct, pick.limitPct, pick.softPct),
          ruleId: rule?.id || null,
          ruleCode: rule?.code || null,
          thresholdId: pick.thresholdId,
        };
      });
  };

  const statementChoices = statementIds.map((id) => ({
    id,
    periodEnd: t(id, 'STATEMENT_PERIOD_END'),
    label: t(id, 'STATEMENT_PERIOD_LABEL'),
    tolerance: n(id, 'STATEMENT_TOLERANCE_PCT'),
    certified: b(id, 'STATEMENT_CERTIFIED'),
  })).sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
  const statement = statementChoices.find((item) => item.periodEnd && item.periodEnd <= asOf)
    || statementChoices.find((item) => !item.periodEnd)
    || null;
  const tolerancePct = statement?.tolerance ?? 0.5;
  const periodLabel = statement?.label || reportingDate;

  const lineAttributes = statement ? await loadNavLineAttributes(supabase) : [];
  const lineAmounts = statement
    ? await readSourceAmounts(
      supabase,
      [statement.id],
      lineAttributes.map((line) => line.attributeId),
      [FUND_ADMIN_SOURCE, INTERNAL_SOURCE],
      asOf,
      knowledge,
    )
    : new Map();
  const accepted = acceptedLineCodes(statement ? t(statement.id, 'STATEMENT_ACCEPTED_LINES') : '');
  const lines = lineAttributes.map((line) => {
    const administrator = statement ? sourceAmount(lineAmounts, statement.id, line.attributeId, FUND_ADMIN_SOURCE) : null;
    const shadow = statement ? sourceAmount(lineAmounts, statement.id, line.attributeId, INTERNAL_SOURCE) : null;
    const variance = administrator != null && shadow != null ? administrator - shadow : null;
    const variancePct = variance != null && shadow != null && Math.abs(shadow) > 1 ? Math.abs(variance / shadow) * 100 : null;
    return {
      id: line.code,
      label: line.name,
      role: line.role,
      indent: line.indent,
      administrator,
      shadow,
      variance,
      variancePct,
      status: lineStatus(administrator, shadow, accepted.has(line.code), line.reviewable, tolerancePct),
      reviewable: line.reviewable,
      statement: line.section,
      signed: administrator == null ? null : administrator * (line.section === 'BS_LIABILITY' ? -1 : 1),
      order: line.order,
      composition: line.composition,
    };
  });

  const marks = live.map((position) => ({
    id: position.id,
    name: position.name,
    mark: position.mark,
    agent: position.agent,
    difference: position.mark != null && position.agent != null ? position.mark - position.agent : null,
    impact: position.mark != null && position.agent != null ? position.cost * (position.mark - position.agent) / 100 : null,
    status: markStatus(position.mark, position.agent, position.resolved),
  }));

  const reviewItems = [
    ...lines.map((line) => line.status),
    ...marks.map((mark) => mark.status),
  ].filter((status) => status === 'REVIEW' || status === 'RESOLVED');
  const reviewOpen = reviewItems.filter((status) => status === 'REVIEW').length;

  const statementGroups: Array<{ kind: string; sections: string[] }> = [
    { kind: 'BS', sections: ['BS_ASSET', 'BS_LIABILITY', 'BS_NET'] },
    { kind: 'OPS', sections: ['OPS'] },
    { kind: 'CHANGES', sections: ['CHANGES'] },
    { kind: 'CASH', sections: ['CASH'] },
  ];
  const statements = statementGroups.map((group) => {
    const rows = lines.filter((line) => group.sections.includes(line.statement));
    const meta = STATEMENT_TITLES[group.kind];
    return {
      kind: group.kind,
      title: meta.title,
      period: meta.period(periodLabel || 'the period'),
      comparable: rows.some((row) => row.shadow != null),
      rows,
    };
  }).filter((group) => group.rows.length);

  const forecasts = forecastIds.map((id) => ({
    id,
    label: named.get(id)?.entity_name || '',
    order: num(n(id, 'FORECAST_ORDER')),
    interest: num(n(id, 'FORECAST_INTEREST')),
    repayments: num(n(id, 'FORECAST_REPAYMENTS')),
    fundings: num(n(id, 'FORECAST_NEW_FUNDINGS')),
    fees: num(n(id, 'FORECAST_FEES')),
    distributions: num(n(id, 'FORECAST_DISTRIBUTIONS')),
    calls: num(n(id, 'FORECAST_CAPITAL_CALLS')),
    paydown: num(n(id, 'FORECAST_FACILITY_PAYDOWN')),
  })).sort((a, b) => a.order - b.order);

  let runningCash = cash;
  let runningFacility = facilityDrawn;
  const forecastComputed = forecasts.map((item) => {
    const beginning = runningCash;
    runningCash += item.interest + item.repayments + item.fundings + item.fees + item.distributions + item.calls + item.paydown;
    runningFacility += item.paydown;
    return { ...item, beginning, ending: runningCash, facilityBalance: runningFacility };
  });
  const editableForecast = (code: string, pick: (item: typeof forecastComputed[number]) => number) => (
    forecastComputed.map((item) => ({ amount: pick(item), entityId: item.id, attributeCode: code }))
  );
  const plainForecast = (pick: (item: typeof forecastComputed[number]) => number) => (
    forecastComputed.map((item) => ({ amount: pick(item), entityId: null, attributeCode: null }))
  );
  const forecastRows = forecastComputed.length ? [
    { label: 'Beginning cash', emphasize: false, cells: plainForecast((item) => item.beginning) },
    { label: 'Interest income', emphasize: false, cells: editableForecast('FORECAST_INTEREST', (item) => item.interest) },
    { label: 'Repayments', emphasize: false, cells: editableForecast('FORECAST_REPAYMENTS', (item) => item.repayments) },
    { label: 'New fundings', emphasize: false, cells: editableForecast('FORECAST_NEW_FUNDINGS', (item) => item.fundings) },
    { label: 'Fees, expenses, interest', emphasize: false, cells: editableForecast('FORECAST_FEES', (item) => item.fees) },
    { label: 'Distributions', emphasize: false, cells: editableForecast('FORECAST_DISTRIBUTIONS', (item) => item.distributions) },
    { label: 'Capital calls', emphasize: false, cells: editableForecast('FORECAST_CAPITAL_CALLS', (item) => item.calls) },
    { label: 'Facility paydown', emphasize: false, cells: editableForecast('FORECAST_FACILITY_PAYDOWN', (item) => item.paydown) },
    { label: 'Ending cash', emphasize: true, cells: plainForecast((item) => item.ending) },
    { label: 'Facility balance', emphasize: false, cells: plainForecast((item) => item.facilityBalance) },
  ] : [];

  const statementsOf = new Map<string, CapitalStatement[]>();
  for (const rel of accountInvestorRels) {
    const id = rel.parent_entity_id;
    const periodEnd = t(id, 'CAPACCT_PERIOD_END').slice(0, 10);
    if (!periodEnd) continue;
    const list = statementsOf.get(rel.child_entity_id) || [];
    list.push({
      id, periodEnd,
      contributions: n(id, 'CAPACCT_CONTRIBUTIONS'), distributions: n(id, 'CAPACCT_DISTRIBUTIONS'), closing: n(id, 'CAPACCT_CLOSING'),
      contributedItd: n(id, 'CAPACCT_CONTRIBUTED_ITD'), distributedItd: n(id, 'CAPACCT_DISTRIBUTED_ITD'), unfunded: n(id, 'CAPACCT_UNFUNDED'),
    });
    statementsOf.set(rel.child_entity_id, list);
  }

  const investors = commitmentIds.map((id) => {
    const investorId = investorOf.get(id) || '';
    const commitment = num(n(id, 'COMMITMENT_AMOUNT'));
    const share = commitments ? commitment / commitments : null;
    const typeCode = t(investorId, 'INVESTOR_TYPE');
    const pastDue = num(n(id, 'COMMITMENT_PAST_DUE'));
    // The investor's own statement when one is on file, else its commitment share of the fund (investor-capital.ts).
    const capital = capitalFromStatements(statementsTo(statementsOf.get(investorId) || [], asOf), commitment)
      ?? (share != null ? capitalFromShare(share, { called, distributed, nav: navShown }, commitment) : null);
    return {
      id,
      investorId,
      name: named.get(investorId)?.entity_name || named.get(id)?.entity_name || 'Investor',
      typeCode,
      typeLabel: INVESTOR_TYPE[typeCode] || typeCode || '—',
      commitment,
      sharePct: share != null ? share * 100 : null,
      called: num(capital?.called),
      unfunded: num(capital?.unfunded),
      distributions: num(capital?.distributed),
      nav: num(capital?.nav),
      status: t(id, 'COMMITMENT_STATUS') || 'CURRENT',
      pastDue,
      source: capital?.source || 'ESTIMATE',
      statementDate: capital?.statementDate || null,
      statementId: capital?.statementId || null,
    };
  }).sort((a, b) => b.commitment - a.commitment || a.name.localeCompare(b.name));

  const typeTotals = new Map<string, number>();
  for (const investor of investors) typeTotals.set(investor.typeLabel, (typeTotals.get(investor.typeLabel) || 0) + investor.commitment);
  const investorTypes = [...typeTotals.entries()]
    .map(([label, amount]) => ({ label, amount, sharePct: commitments ? amount / commitments * 100 : null }))
    .sort((a, b) => b.amount - a.amount);

  const largest = investors[0] || null;
  const pastDueInvestors = investors.filter((item) => item.status === 'PAST_DUE' || item.pastDue > 0);
  const next = activities.filter((item) => item.kind === 'CAPITAL_CALL' && item.status === 'PROJECTED' && item.date > asOf).sort((a, b) => a.date.localeCompare(b.date))[0] || null;
  const visibleActivities = activities.filter((item) => happened(item.date) || item.status === 'PROJECTED' || item.status === 'SCHEDULED');

  return {
    fundId: fund.id,
    fundCode: fund.entity_code,
    fundName: fund.entity_name,
    strategyCode,
    strategyLabel: FUND_STRATEGY[strategyCode] || strategyCode || 'Fund',
    vintage: t(fund.id, 'FUND_VINTAGE'),
    reportingDate,
    commitmentsClosed: t(fund.id, 'FUND_COMMITMENTS_CLOSED'),
    investmentPeriodEnd,
    monthsRemaining: monthsBetween(asOf, investmentPeriodEnd),
    nav: navShown,
    commitments,
    called,
    distributed,
    unfunded,
    netPaidIn: called - distributed,
    grossIrr,
    feeDrag,
    expenseDrag,
    carryDrag,
    netIrr,
    tvpi: ratio(navShown + distributed),
    dpi: ratio(distributed),
    rvpi: ratio(navShown),
    cash,
    unfundedBorrower,
    liquidityMin,
    targetCalledPct,
    facilityAvailability,
    availableLiquidity: cash + facilityAvailability,
    liquidityCoverage: unfundedBorrower ? (cash + facilityAvailability) / unfundedBorrower : null,
    investmentsFairValue,
    activePositions: live.length,
    sectorCount: new Set(live.map((item) => item.sector)).size,
    floatingRatePct: investmentsFairValue ? floatingValue / investmentsFairValue * 100 : null,
    weightedLeverage,
    weightedMark,
    marksBelow: live.filter((item) => item.mark != null && item.mark < 97).length,
    reviewOpen,
    reviewFlagged: reviewItems.length,
    certified: Boolean(statement?.certified),
    tolerancePct,
    statementId: statement?.id || null,
    periodLabel,
    facility,
    navChart: {
      labels: historical.map((plan) => plan.label),
      values: historical.map((plan) => plan.navAmount),
    },
    pacingChart,
    activityChart,
    rollforward: lines.filter((line) => line.statement === 'ROLL'),
    composition: lines.filter((line) => line.composition),
    plans: planRows,
    activities: visibleActivities.map((item) => ({
      ...item,
      pctOfCommitments: commitments ? item.amount / commitments * 100 : null,
    })),
    statements,
    marks,
    positions: positions.map(({ agent: _agent, resolved: _resolved, hypothetical: _hypothetical, code: _code, issuerKey: _issuerKey, ...position }) => position),
    forecastLabels: forecastComputed.map((item) => item.label),
    forecastRows,
    investors,
    investorTypes,
    exposure: {
      strategy: bars('strategy'),
      sector: bars('sector'),
      issuer: bars('issuer'),
    },
    pacing: {
      calledPct,
      planPct: currentPlan?.planPct ?? null,
      planLabel: currentPlan?.label || '',
      behindPts,
      behindAmount: behindPts != null && commitments ? behindPts / 100 * commitments : null,
      requiredCall: futureQuarters.length && callToTarget != null ? callToTarget / futureQuarters.length : null,
      trailingCall,
      quartersRemaining: futureQuarters.length,
      callToTarget,
    },
    nextCall: next ? { id: next.id, amount: next.amount, notice: next.notice, date: next.date } : null,
    largestInvestor: largest ? { name: largest.name, sharePct: largest.sharePct } : null,
    pastDue: pastDueInvestors.length
      ? { amount: pastDueInvestors.reduce((sum, item) => sum + item.pastDue, 0), name: pastDueInvestors.map((item) => item.name).join(', ') }
      : null,
    investorCount: investors.length,
  };
}
