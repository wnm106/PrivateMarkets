/**
 * Load a deal's tranches and fund tree, run the allocation engine, and write
 * the result through the same attribute ledger as a manual edit.
 *
 * Engine amounts are stored on the Allocation Engine source. A manual override
 * is a second value on the manual source, with the reason in override_reason.
 * The golden-record preference keeps the manual value in front.
 */

import { isMissingFunction } from './missing-function';
import type { SupabaseClient } from '@supabase/supabase-js';
import { OPEN_SYSTEM_TO, writeGoldenValues, type GoldenListItem } from './golden-write';
import {
  allocate,
  type AllocationAdjustment,
  type AllocationCapacityPool,
  type AllocationPortfolio,
  type AllocationRequest,
  type AllocationResult,
  type AllocationSleeve,
  type AllocationTranche,
} from './allocation-engine';
import { basketCapacity, exceptionBasketOf, solveDealObservations, walkRankedCapacity, withoutBookedPar, type DealCapacityLine, type DealObservationRow, type ExceptionBasket } from './compliance-capacity';
import { cachedCapacity, capacityCacheKey, forgetOtherDealsCapacity } from './capacity-cache';
import { knowledgeInstant } from './fund-surface';
import { knownAt } from './known-at';
import { bookedParByFund, bookedScenario, bookingSummary, isBookedScenario, isBookedStage, isDealProposalScenario, syncDealPositions } from './deal-bookings';


const VALUE_CODES = [
  'TRANCHE_SIZE', 'TRANCHE_HOLD_PCT', 'TRANCHE_IS_UNFUNDED', 'TRANCHE_IS_EQUITY_LINKED', 'TRANCHE_RANK',
  'TRANCHE_PRICING', 'TRANCHE_CALL_PROTECTION', 'TRANCHE_TICKING_FEE_PCT', 'TRANCHE_WARRANT_COVERAGE_PCT',
  'INSTRUMENT_TYPE',
  'NAV', 'FUND_CASH_BALANCE', 'FUND_UNDRAWN_COMMITMENTS', 'FUND_CREDIT_LINE_HEADROOM', 'FUND_PIPELINE_RESERVE',
  'FUND_ALLOWED_INSTRUMENT_TYPES', 'FUND_MANDATE_NOTE', 'FUND_IS_ALLOCATION_ELIGIBLE',
  'FUND_SINGLE_ISSUER_LIMIT_PCT', 'FUND_SPONSOR_LIMIT_PCT', 'FUND_UNFUNDED_LIMIT_PCT',
  'POSITION_IS_HYPOTHETICAL', 'POSITION_ALLOCATION_ADJUSTMENT', 'POSITION_ALLOCATION_REASON',
  'POSITION_ALLOCATION_NOTE', 'POSITION_ALLOCATION_ROLE', 'POSITION_ALLOCATION_CAP', 'MARKET_VALUE',
  'POSITION_SCENARIO_CODE', 'FUNDED_PAR_AMOUNT', 'UNFUNDED_COMMITMENT_AMOUNT', 'POSITION_BOOKED_AMOUNT',
  'DEAL_DESCRIPTION', 'DEAL_STAGE', 'DEAL_STRATEGY', 'DEAL_PRICING_SUMMARY', 'DEAL_OID_PRICE',
  'DEAL_LEVERAGE_SENIOR', 'DEAL_LEVERAGE_TOTAL', 'DEAL_MATURITY_DATE', 'DEAL_TARGET_CLOSE_DATE',
] as const;

export interface AllocationHold {
  trancheId: string;
  holdPct: number;
}

export interface AllocationDraft {
  dealId: string;
  dealCode: string;
  dealName: string;
  asOf: string;
  /** The knowledge instant the draft was read at. */
  knowledge: string;
  request: AllocationRequest;
  tranches: LoadedTranche[];
  positions: LoadedPosition[];
  portfolioIds: Set<string>;
  clientId: string | null;
  facts: AllocationFacts;
  faces: Record<string, TrancheFace>;
  /** Where each fund stands on each rule the deal's securities would worsen. */
  capacities?: CapacityReading[];
  /** What each proposal has booked into its fund's real position (deal-bookings.ts). */
  bookings?: AllocationBooking[];
}

/**
 * One proposal's amount booked into its fund's real position: the deal reached Closing
 * or Funded. The capacity this deal reads backs it out, since the allocation counts it.
 */
export interface AllocationBooking {
  proposalId: string;
  fundId: string;
  trancheId: string;
  amount: number;
  since: string | null;
}

/**
 * One fund's standing on one compliance rule and group that this deal would
 * worsen, read by the rule evaluator from the fund's book without this deal
 * (other deals' proposals in, the same book the pro forma panel scores). The
 * deal surface shows the current figure, the room and the pro forma figure
 * from this without writing positions.
 */
export interface CapacityReading {
  fundId: string;
  ruleCode: string;
  ruleName: string;
  groupValue: string | null;
  /** What a group of this rule is called, such as Issuer. From the rule, not the code. */
  groupLabel: string | null;
  /** MAX: the figure must stay at or below the limit. MIN: at or above. */
  limitDirection: 'MAX' | 'MIN';
  /** The deal's tranches this rule counts. */
  trancheIds: string[];
  /** The amount this fund can add before the rule's hard limit, in dollars. */
  room: number;
  numerator: number | null;
  denominator: number | null;
  hardLimit: number | null;
  softLimit: number | null;
  resultUnit: string | null;
  /** The new position also enters the denominator (a share of the fund's own book). */
  denominatorGrows: boolean;
}

export interface LoadedTranche {
  id: string;
  code: string;
  name: string;
  securityId: string | null;
}

export interface LoadedPosition {
  id: string;
  code: string;
  fundId: string;
  trancheId: string;
  role: string;
  /** Its amount is booked into the fund's real position, so it is tagged <deal>#BOOKED. */
  bookedTag?: boolean;
}

export interface AllocationFacts {
  description: string;
  stage: string;
  strategy: string;
  borrower: string;
  borrowerId: string;
  sponsor: string;
  sponsorId: string;
  pricing: string;
  oid: string;
  leverage: string;
  maturity: string;
  closeDate: string;
}

export interface TrancheFace {
  rank: number;
  label: string;
  pricing: string;
  callProtection: string;
  equityLinked: boolean;
  coverage: string;
  tickingFee: string;
  status: string;
  securityId: string;
}

export interface AllocationPreview extends AllocationResult {
  dealId: string;
  dealCode: string;
  dealName: string;
  facts: AllocationFacts;
  adjustments: AllocationAdjustment[];
  capacities: CapacityReading[];
  /** The deal is at Closing or Funded: its allocation is booked into positions. */
  confirmed: boolean;
  bookings: AllocationBooking[];
  /** What the last save booked or took back out, for the user. */
  bookingMessage?: string | null;
}

type ValueRow = {
  entity_id: string;
  attribute_id: string;
  golden_value: string | null;
  golden_value_numeric: number | null;
  valid_from?: string | null;
};

type AttributeDef = { id: string; code: string; precedence: number };

function asOfDate(value: string | null | undefined): string {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : new Date().toISOString().slice(0, 10);
}

function numeric(row: ValueRow | undefined): number | null {
  if (!row) return null;
  if (row.golden_value_numeric != null && row.golden_value_numeric !== undefined) return Number(row.golden_value_numeric);
  if (row.golden_value == null || row.golden_value === '') return null;
  const parsed = Number(row.golden_value);
  return Number.isFinite(parsed) ? parsed : null;
}

function text(row: ValueRow | undefined): string {
  return row?.golden_value?.trim() || '';
}

function flag(row: ValueRow | undefined): boolean {
  const value = text(row).toLowerCase();
  return value === 'true' || value === 't' || value === '1';
}

function list(row: ValueRow | undefined): string[] {
  const value = text(row);
  if (!value) return [];
  if (value.startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
    } catch {
      // A comma-separated list is the form the sample data writes.
    }
  }
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function limitFraction(row: ValueRow | undefined): number {
  const value = numeric(row);
  if (value == null) return Number.POSITIVE_INFINITY;
  return value / 100;
}

function slug(value: string): string {
  return value.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'X';
}

async function attributeDefs(supabase: SupabaseClient): Promise<Map<string, AttributeDef>> {
  const { data, error } = await supabase
    .from('attribute_register')
    .select('id, attribute_code, default_precedence_rank')
    .in('attribute_code', [...VALUE_CODES]);
  if (error) throw new Error(error.message);
  const defs = new Map<string, AttributeDef>();
  for (const row of data || []) {
    defs.set(row.attribute_code, {
      id: row.id,
      code: row.attribute_code,
      precedence: row.default_precedence_rank ?? 100,
    });
  }
  return defs;
}

async function valuesFor(
  supabase: SupabaseClient,
  entityIds: string[],
  defs: Map<string, AttributeDef>,
  asOf: string,
  knowledge: string,
): Promise<Map<string, ValueRow>> {
  const out = new Map<string, ValueRow>();
  const attributeIds = [...defs.values()].map((def) => def.id);
  if (!entityIds.length || !attributeIds.length) return out;
  for (let index = 0; index < entityIds.length; index += 150) {
    const slice = entityIds.slice(index, index + 150);
    const { data, error } = await supabase.schema('golden_master').rpc('winning_attribute_values', {
      p_entity_ids: slice,
      p_attribute_ids: attributeIds,
      p_as_of: asOf,
      p_knowledge: knowledge,
      p_require_text: false,
    });
    if (error) throw new Error(error.message);
    for (const row of (data || []) as ValueRow[]) out.set(`${row.entity_id}|${row.attribute_id}`, row);
  }
  return out;
}

function read(values: Map<string, ValueRow>, entityId: string, def: AttributeDef | undefined): ValueRow | undefined {
  if (!def) return undefined;
  return values.get(`${entityId}|${def.id}`);
}

/** The links of one type that were current knowledge at the knowledge instant. */
async function openRelationships(supabase: SupabaseClient, code: string, column: 'parent_entity_id' | 'child_entity_id', ids: string[], knowledge: string) {
  if (!ids.length) return [] as Array<{ parent_entity_id: string; child_entity_id: string; system_from: string | null; system_to: string | null }>;
  const { data, error } = await supabase
    .from('entity_relationships')
    .select('parent_entity_id, child_entity_id, system_from, system_to')
    .eq('relationship_code', code)
    .in(column, ids);
  if (error) throw new Error(error.message);
  return (data || []).filter((row) => knownAt(row.system_from, row.system_to, knowledge));
}

/**
 * Funds already holding a position on this deal, plus their portfolios.
 * Enough to score the saved book without rebuilding the allocation.
 */
export async function loadDealScoreAnchors(
  supabase: SupabaseClient,
  dealId: string,
  asOfInput: string | null | undefined,
  knowledgeInput?: string | null,
): Promise<{ asOf: string; knowledge: string; dealCode: string; clientId: string | null; fundIds: string[] }> {
  const asOf = asOfDate(asOfInput);
  const knowledge = knowledgeInstant(knowledgeInput);
  const { data: deal, error: dealError } = await supabase
    .from('master_entities')
    .select('id, entity_code, client_id')
    .eq('id', dealId)
    .maybeSingle();
  if (dealError) throw new Error(dealError.message);
  if (!deal) throw new Error('Deal not found');
  const trancheRels = await openRelationships(supabase, 'TRANCHE_DEAL', 'child_entity_id', [deal.id], knowledge);
  const trancheIds = trancheRels.map((row) => row.parent_entity_id);
  const positionRels = await openRelationships(supabase, 'POSITION_TRANCHE', 'child_entity_id', trancheIds, knowledge);
  const positionIds = positionRels.map((row) => row.parent_entity_id);
  const fundRels = await openRelationships(supabase, 'POSITION_FUND', 'parent_entity_id', positionIds, knowledge);
  const sleeveIds = [...new Set(fundRels.map((row) => row.child_entity_id))];
  const parentRels = await openRelationships(supabase, 'FUND_PARENT', 'child_entity_id', sleeveIds, knowledge);
  const fundIds = [...new Set([...sleeveIds, ...parentRels.map((row) => row.parent_entity_id)])];
  return { asOf, knowledge, dealCode: deal.entity_code, clientId: deal.client_id ?? null, fundIds };
}

export async function loadAllocationDraft(
  supabase: SupabaseClient,
  dealId: string,
  asOfInput: string | null | undefined,
  holds: AllocationHold[] | null | undefined,
  adjustments: AllocationAdjustment[] | null | undefined,
  knowledgeInput?: string | null,
  /** The caller's user id. With it, capacity read on open is reused by the edits that follow. */
  capacityCacheScope?: string | null,
): Promise<AllocationDraft> {
  const asOf = asOfDate(asOfInput);
  // What was known by the user's Knowledge date: a day means the end of it.
  const knowledge = knowledgeInstant(knowledgeInput);
  let fundQuery = supabase.from('master_entities').select('id, entity_code, entity_name, client_id').eq('domain_code', 'FUND').eq('is_active', true);
  const [dealResult, defs] = await Promise.all([
    supabase
      .from('master_entities')
      .select('id, entity_code, entity_name, client_id, domain_code')
      .eq('id', dealId)
      .maybeSingle(),
    attributeDefs(supabase),
  ]);
  if (dealResult.error) throw new Error(dealResult.error.message);
  const deal = dealResult.data;
  if (!deal) throw new Error('Deal not found');
  if (deal.client_id) fundQuery = fundQuery.eq('client_id', deal.client_id);

  const [trancheRels, issuerRels, sponsorRels, fundResult] = await Promise.all([
    openRelationships(supabase, 'TRANCHE_DEAL', 'child_entity_id', [dealId], knowledge),
    openRelationships(supabase, 'DEAL_ISSUER', 'parent_entity_id', [dealId], knowledge),
    openRelationships(supabase, 'DEAL_SPONSOR', 'parent_entity_id', [dealId], knowledge),
    fundQuery,
  ]);
  if (fundResult.error) throw new Error(fundResult.error.message);
  const trancheIds = trancheRels.map((row) => row.parent_entity_id);
  const funds = fundResult.data || [];
  const fundIds = funds.map((row) => row.id);
  const namedIds = [issuerRels[0]?.child_entity_id, sponsorRels[0]?.child_entity_id].filter((id): id is string => Boolean(id));

  const [trancheResult, securityRels, positionRels, parentRels, namedResult] = await Promise.all([
    trancheIds.length
      ? supabase.from('master_entities').select('id, entity_code, entity_name').in('id', trancheIds)
      : Promise.resolve({ data: [] as Array<{ id: string; entity_code: string; entity_name: string }>, error: null }),
    openRelationships(supabase, 'TRANCHE_SECURITY', 'parent_entity_id', trancheIds, knowledge),
    openRelationships(supabase, 'POSITION_TRANCHE', 'child_entity_id', trancheIds, knowledge),
    openRelationships(supabase, 'FUND_PARENT', 'parent_entity_id', fundIds, knowledge),
    namedIds.length
      ? supabase.from('master_entities').select('id, entity_name').in('id', namedIds)
      : Promise.resolve({ data: [] as Array<{ id: string; entity_name: string }>, error: null }),
  ]);
  if (trancheResult.error) throw new Error(trancheResult.error.message);
  const trancheRows = trancheResult.data || [];
  const securityByTranche = new Map(securityRels.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const childrenOf = new Map<string, string[]>();
  const parentOf = new Map<string, string>();
  for (const rel of parentRels) {
    if (!fundIds.includes(rel.child_entity_id)) continue;
    parentOf.set(rel.child_entity_id, rel.parent_entity_id);
    const list = childrenOf.get(rel.parent_entity_id) || [];
    list.push(rel.child_entity_id);
    childrenOf.set(rel.parent_entity_id, list);
  }
  const positionIds = positionRels.map((row) => row.parent_entity_id);
  const named = new Map((namedResult.data || []).map((row) => [row.id, row.entity_name]));

  const [fundRels, positionResult] = await Promise.all([
    openRelationships(supabase, 'POSITION_FUND', 'parent_entity_id', positionIds, knowledge),
    positionIds.length
      ? supabase.from('master_entities').select('id, entity_code').in('id', positionIds)
      : Promise.resolve({ data: [] as Array<{ id: string; entity_code: string }>, error: null }),
  ]);
  if (positionResult.error) throw new Error(positionResult.error.message);
  const positionRows = positionResult.data || [];
  const fundOfPosition = new Map(fundRels.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const trancheOfPosition = new Map(positionRels.map((row) => [row.parent_entity_id, row.child_entity_id]));

  const entityIds = [
    dealId,
    ...trancheIds,
    ...[...securityByTranche.values()],
    ...fundIds,
    ...positionIds,
  ];
  const values = await valuesFor(supabase, entityIds, defs, asOf, knowledge);
  const def = (code: string) => defs.get(code);

  const loadedTranches: LoadedTranche[] = (trancheRows || []).map((row) => ({
    id: row.id,
    code: row.entity_code,
    name: row.entity_name,
    securityId: securityByTranche.get(row.id) || null,
  }));
  const holdById = new Map((holds || []).map((hold) => [hold.trancheId, hold.holdPct]));
  const faces: Record<string, TrancheFace> = {};
  const tranches: AllocationTranche[] = loadedTranches.map((tranche) => {
    const securityId = tranche.securityId;
    const unfunded = flag(read(values, tranche.id, def('TRANCHE_IS_UNFUNDED')));
    const equityLinked = flag(read(values, tranche.id, def('TRANCHE_IS_EQUITY_LINKED')));
    const instrumentType = text(read(values, securityId || '', def('INSTRUMENT_TYPE')));
    const pricing = text(read(values, tranche.id, def('TRANCHE_PRICING')));
    const coverage = text(read(values, tranche.id, def('TRANCHE_WARRANT_COVERAGE_PCT')));
    const ticking = text(read(values, tranche.id, def('TRANCHE_TICKING_FEE_PCT')));
    faces[tranche.id] = {
      rank: numeric(read(values, tranche.id, def('TRANCHE_RANK'))) ?? 99,
      label: columnLabel(tranche.name, instrumentType),
      pricing,
      callProtection: text(read(values, tranche.id, def('TRANCHE_CALL_PROTECTION'))),
      equityLinked,
      coverage: coverage ? `${coverage}% fully diluted` : '',
      tickingFee: ticking ? `${ticking}%` : '',
      status: unfunded ? 'Unfunded, drawn on demand' : equityLinked ? 'Issued at close' : 'Funded at close',
      securityId: securityId || '',
    };
    return {
      id: tranche.id,
      name: tranche.name.includes(':') ? tranche.name.split(':').pop()!.trim() : tranche.name,
      size: numeric(read(values, tranche.id, def('TRANCHE_SIZE'))) || 0,
      holdPct: holdById.has(tranche.id)
        ? holdById.get(tranche.id) as number
        : (numeric(read(values, tranche.id, def('TRANCHE_HOLD_PCT'))) || 0),
      unfunded,
      instrumentType,
    };
  }).sort((left, right) => (
    (faces[left.id]?.rank ?? 99) - (faces[right.id]?.rank ?? 99)
    || instrumentSeniority(left.instrumentType) - instrumentSeniority(right.instrumentType)
    || left.name.localeCompare(right.name)
  ));

  const everyInstrument = [...new Set(tranches.map((tranche) => tranche.instrumentType))];
  const sleeve = (id: string, parentAllowed: string[]): AllocationSleeve | null => {
    const row = funds.find((fund) => fund.id === id);
    if (!row) return null;
    return {
      id,
      name: row.entity_name,
      nav: numeric(read(values, id, def('NAV'))) || 0,
      cash: numeric(read(values, id, def('FUND_CASH_BALANCE'))) || 0,
      undrawn: numeric(read(values, id, def('FUND_UNDRAWN_COMMITMENTS'))) || 0,
      line: numeric(read(values, id, def('FUND_CREDIT_LINE_HEADROOM'))) || 0,
      reserve: numeric(read(values, id, def('FUND_PIPELINE_RESERVE'))) || 0,
      allowed: parentAllowed,
      denyNote: '',
    };
  };

  const allocationEligible = (id: string) => flag(read(values, id, def('FUND_IS_ALLOCATION_ELIGIBLE')));
  const portfolios: AllocationPortfolio[] = [];
  const portfolioIds = new Set<string>();
  for (const fund of funds) {
    if (!allocationEligible(fund.id)) continue;
    const parentId = parentOf.get(fund.id);
    if (parentId && allocationEligible(parentId)) continue;
    // Which instruments a fund may hold is a compliance rule (Permitted instrument
    // types, a 0 limit on the instrument), applied through its capacity. No list
    // on the fund decides it.
    const allowed = everyInstrument;
    const issuerLimit = numeric(read(values, fund.id, def('FUND_SINGLE_ISSUER_LIMIT_PCT')));
    const childIds = (childrenOf.get(fund.id) || []).filter((id) => allocationEligible(id));
    const sleeves = childIds.map((id) => sleeve(id, allowed)).filter((item): item is AllocationSleeve => Boolean(item));
    if (!sleeves.length) {
      const self = sleeve(fund.id, allowed);
      if (self) sleeves.push(self);
    }
    if (!sleeves.length) continue;
    portfolioIds.add(fund.id);
    portfolios.push({
      id: fund.id,
      name: fund.entity_name,
      nav: numeric(read(values, fund.id, def('NAV'))) || sleeves.reduce((total, item) => total + item.nav, 0),
      issuerLimit: issuerLimit == null ? Number.POSITIVE_INFINITY : issuerLimit / 100,
      sponsorLimit: limitFraction(read(values, fund.id, def('FUND_SPONSOR_LIMIT_PCT'))),
      unfundedLimit: limitFraction(read(values, fund.id, def('FUND_UNFUNDED_LIMIT_PCT'))),
      sponsorExposure: 0,
      unfundedExposure: 0,
      allowed,
      denyNote: '',
      sleeves,
    });
  }
  portfolios.sort((left, right) => right.nav - left.nav || left.name.localeCompare(right.name));

  // What this deal's proposals have booked into real positions. The capacity read below
  // counts those positions, and the allocation counts the same amounts, so they are backed out.
  const bookings: AllocationBooking[] = [];
  for (const row of positionRows || []) {
    const fundId = fundOfPosition.get(row.id);
    const trancheId = trancheOfPosition.get(row.id);
    const amount = numeric(read(values, row.id, def('POSITION_BOOKED_AMOUNT')));
    if (!fundId || !trancheId || !amount) continue;
    if (!isBookedScenario(text(read(values, row.id, def('POSITION_SCENARIO_CODE'))), deal.entity_code)) continue;
    const since = read(values, row.id, def('POSITION_BOOKED_AMOUNT'))?.valid_from;
    bookings.push({ proposalId: row.id, fundId, trancheId, amount, since: since ? String(since).slice(0, 10) : null });
  }
  const bookedPar = bookedParByFund(
    bookings.map((item) => ({ fundId: item.fundId, securityId: securityByTranche.get(item.trancheId) || null, amount: item.amount })),
    parentOf,
  );

  const capacities = await attachComplianceCapacity(
    supabase,
    portfolios,
    loadedTranches,
    new Set(tranches.filter((tranche) => tranche.unfunded).map((tranche) => tranche.id)),
    deal.entity_code,
    asOf,
    knowledge,
    capacityCacheScope ? { scope: capacityCacheScope, dealId: deal.id, knowledgeInput } : null,
    bookedPar,
  );

  const positions: LoadedPosition[] = [];
  const storedAdjustments: AllocationAdjustment[] = [];
  for (const row of positionRows || []) {
    const fundId = fundOfPosition.get(row.id);
    const trancheId = trancheOfPosition.get(row.id);
    if (!fundId || !trancheId) continue;
    const scenario = text(read(values, row.id, def('POSITION_SCENARIO_CODE')));
    if (!isDealProposalScenario(scenario, deal.entity_code)) continue;
    // An untagged real position in the tranche is a holding, such as one a confirmed allocation
    // booked into: its amount is the proposals', so reading it as one would count it twice.
    if (!scenario && !['true', 't', '1'].includes(text(read(values, row.id, def('POSITION_IS_HYPOTHETICAL'))).toLowerCase())) continue;
    const role = text(read(values, row.id, def('POSITION_ALLOCATION_ROLE'))) || 'PROPOSAL';
    positions.push({ id: row.id, code: row.entity_code, fundId, trancheId, role, bookedTag: isBookedScenario(scenario, deal.entity_code) });
    const kind = text(read(values, row.id, def('POSITION_ALLOCATION_ADJUSTMENT'))).toLowerCase();
    if (kind === 'override' || kind === 'exclude') {
      storedAdjustments.push({
        fundId,
        trancheId,
        type: kind,
        amount: kind === 'override' ? (numeric(read(values, row.id, def('MARKET_VALUE'))) || 0) : undefined,
        reason: text(read(values, row.id, def('POSITION_ALLOCATION_REASON'))) || undefined,
        note: text(read(values, row.id, def('POSITION_ALLOCATION_NOTE'))) || undefined,
      });
    }
  }

  // Saved proposals are shown as they were saved. The engine recomputes only when the
  // caller sends its own adjustments, which is what clearing the allocation does.
  const savedAdjustments: AllocationAdjustment[] = [];
  if (!adjustments) {
    const taken = new Set(storedAdjustments.map((item) => `${item.fundId}|${item.trancheId}`));
    const trancheIdSet = new Set(tranches.map((tranche) => tranche.id));
    const saved = new Map<string, number>();
    for (const position of positions) {
      if (position.role === 'LOCK' || !trancheIdSet.has(position.trancheId)) continue;
      const amount = numeric(read(values, position.id, def('MARKET_VALUE')));
      if (amount == null) continue;
      const key = `${position.fundId}|${position.trancheId}`;
      saved.set(key, (saved.get(key) || 0) + amount);
    }
    for (const portfolio of portfolios) {
      for (const tranche of tranches) {
        const sleeveAmounts = portfolio.sleeves.map((item) => saved.get(`${item.id}|${tranche.id}`));
        if (sleeveAmounts.every((amount) => amount === undefined)) continue;
        let total = 0;
        portfolio.sleeves.forEach((item, index) => {
          const amount = sleeveAmounts[index];
          if (amount === undefined) return;
          total += amount;
          if (!taken.has(`${item.id}|${tranche.id}`)) {
            savedAdjustments.push({ fundId: item.id, trancheId: tranche.id, type: 'override', amount, saved: true });
          }
        });
        const parentOnly = portfolio.sleeves.length === 1 && portfolio.sleeves[0].id === portfolio.id;
        if (!parentOnly && !taken.has(`${portfolio.id}|${tranche.id}`)) {
          savedAdjustments.push({ fundId: portfolio.id, trancheId: tranche.id, type: 'override', amount: total, saved: true });
        }
      }
    }
  }

  return {
    dealId: deal.id,
    dealCode: deal.entity_code,
    dealName: deal.entity_name,
    asOf,
    knowledge,
    request: {
      tranches,
      portfolios,
      adjustments: adjustments ?? [...storedAdjustments, ...savedAdjustments],
    },
    tranches: loadedTranches,
    positions,
    portfolioIds,
    clientId: deal.client_id ?? null,
    facts: {
      description: text(read(values, dealId, def('DEAL_DESCRIPTION'))),
      stage: text(read(values, dealId, def('DEAL_STAGE'))),
      strategy: text(read(values, dealId, def('DEAL_STRATEGY'))),
      borrower: named.get(issuerRels[0]?.child_entity_id || '') || '',
      borrowerId: issuerRels[0]?.child_entity_id || '',
      sponsor: named.get(sponsorRels[0]?.child_entity_id || '') || '',
      sponsorId: sponsorRels[0]?.child_entity_id || '',
      pricing: text(read(values, dealId, def('DEAL_PRICING_SUMMARY'))),
      oid: text(read(values, dealId, def('DEAL_OID_PRICE'))),
      leverage: [text(read(values, dealId, def('DEAL_LEVERAGE_SENIOR'))), text(read(values, dealId, def('DEAL_LEVERAGE_TOTAL')))].filter(Boolean).map((value) => `${value}x`).join(' / '),
      maturity: text(read(values, dealId, def('DEAL_MATURITY_DATE'))),
      closeDate: text(read(values, dealId, def('DEAL_TARGET_CLOSE_DATE'))),
    },
    faces,
    capacities,
    bookings,
  };
}

/** Rank walks run at once. Each probe writes and evaluates a hypothetical book, so keep it small. */
const RANK_WALK_CONCURRENCY = 3;

/** One dollar of each security: small enough that ranks are read as the buy starts. */
const PROBE_PAR = 1;

/**
 * How deal_capacity_observations calls are split. Each call scores each rule
 * once over all its funds; the funds are split evenly across a few calls that
 * run at once, which on the hosted database finishes sooner than one call
 * doing all of them in turn. No call takes more than CAPACITY_FUNDS_PER_CALL,
 * so a signed-in call stays inside the statement limit.
 */
const CAPACITY_FUNDS_PER_CALL = 20;
const CAPACITY_CALLS_IN_FLIGHT = 3;

/** One security bought in one fund, as compliance.deal_capacity_observations reads it. */
export interface CapacityLeg {
  security_id: string;
  tranche_id: string | null;
  par: number;
  unfunded: boolean;
}

/**
 * The room each security has on each fund, rule and group, before the hard
 * limit. compliance.deal_capacity_observations runs the evaluator on each
 * fund's book and with a $1 probe of each security; compliance-capacity.ts
 * solves the room from the two, walks a rank band where the limit moves with
 * the buy, and solves an exception basket against what is left of it. The deal
 * page and securityCapacity both read capacity here.
 */
export async function solveCapacityLines(supabase: SupabaseClient, args: {
  fundIds: string[];
  securityIds: string[];
  legFor: (securityId: string, par: number) => CapacityLeg;
  asOf: string;
  knowledge: string;
  /** Names the scenario the probe positions are written under. Null reads as CAPACITY. */
  dealCode: string | null;
}): Promise<DealCapacityLine[]> {
  const { fundIds, securityIds, legFor, asOf, knowledge, dealCode } = args;
  if (!fundIds.length || !securityIds.length) return [];
  // The funds split evenly across CAPACITY_CALLS_IN_FLIGHT calls. Funds are
  // independent, so the batches' rows are joined in fund order.
  const observe = async (funds: string[], legs: CapacityLeg[], ruleCodes: string[] | null, allGroups: boolean) => {
    const batches: string[][] = [];
    const size = Math.max(1, Math.min(CAPACITY_FUNDS_PER_CALL, Math.ceil(funds.length / CAPACITY_CALLS_IN_FLIGHT)));
    for (let index = 0; index < funds.length; index += size) batches.push(funds.slice(index, index + size));
    const rowsByBatch: DealObservationRow[][] = [];
    await inParallel(batches.map((batch, index) => ({ batch, index })), CAPACITY_CALLS_IN_FLIGHT, async ({ batch, index }) => {
      const ask = {
        p_fund_ids: batch,
        p_legs: legs,
        p_as_of_date: asOf,
        p_knowledge_date: knowledge,
        p_deal_code: dealCode,
        p_rule_codes: ruleCodes,
        p_all_groups: allGroups,
      };
      // Kept until anything it reads changes, and kept ready by the warm job
      // (20270630100000); the live function until the database has it.
      let { data, error } = await supabase.schema('compliance').rpc('deal_capacity_observations_kept', ask);
      if (error && isMissingFunction(error)) ({ data, error } = await supabase.schema('compliance').rpc('deal_capacity_observations', ask));
      if (error) throw new Error(error.message);
      rowsByBatch[index] = (data || []) as DealObservationRow[];
    });
    return rowsByBatch.flat();
  };

  const rows = await observe(fundIds, securityIds.map((id) => legFor(id, PROBE_PAR)), null, false);
  const { lines: solved, errors } = solveDealObservations(rows);
  if (errors.length) throw new Error(`Compliance capacity could not be read. ${errors.join(' ')}`);
  // A rank band can move the limit, or another group's limit, as the buy grows.
  // The same probe (fund, security, rule, amount) gives the same rows within one read,
  // so a repeated probe is answered from the first. Lines are walked a few at a time:
  // each walk is a chain of dependent probes, but separate lines do not depend on each other.
  const probes = new Map<string, Promise<DealObservationRow[]>>();
  const probe = (fundId: string, securityId: string, ruleCode: string, par: number) => {
    const key = `${fundId}|${securityId}|${ruleCode}|${par}`;
    let found = probes.get(key);
    if (!found) {
      found = observe([fundId], [legFor(securityId, par)], [ruleCode], true);
      probes.set(key, found);
    }
    return found;
  };
  const ranked = solved.filter((line) => line.rankSensitive && line.capacity != null && line.capacity > 0);
  await inParallel(ranked, RANK_WALK_CONCURRENCY, async (line) => {
    line.capacity = await walkRankedCapacity(line, (par) => probe(line.fundId, line.securityId, line.ruleCode, par));
  });
  const baskets = await exceptionBaskets(supabase, [...new Set(solved.map((line) => line.ruleCode))], asOf, knowledge);
  const basketed = solved.filter((line) => !line.rankSensitive && line.capacity != null && baskets.has(line.ruleCode));
  await inParallel(basketed, RANK_WALK_CONCURRENCY, async (line) => {
    line.capacity = await basketCapacity(line, baskets.get(line.ruleCode)!, (par) => probe(line.fundId, line.securityId, line.ruleCode, par));
    line.basketed = true;
    if (line.impact === 'blocks' && line.capacity != null && line.capacity > 0) line.impact = 'worsens';
  });
  return solved;
}

/**
 * The exception baskets of the versions in force, by rule code, for those of
 * `ruleCodes` that carry one. Rules are found by their versions' metadata.
 */
async function exceptionBaskets(supabase: SupabaseClient, ruleCodes: string[], asOf: string, knowledge: string): Promise<Map<string, ExceptionBasket[]>> {
  const out = new Map<string, ExceptionBasket[]>();
  if (!ruleCodes.length) return out;
  const compliance = supabase.schema('compliance');
  const carrying = await compliance.from('rule_versions').select('rule_id').not('metadata->exception_basket', 'is', null);
  if (carrying.error) throw new Error(carrying.error.message);
  const ids = [...new Set(((carrying.data || []) as Array<{ rule_id: string }>).map((version) => version.rule_id))];
  if (!ids.length) return out;
  const rules = await compliance.from('rules').select('id, rule_code').in('id', ids);
  if (rules.error) throw new Error(rules.error.message);
  const scored = new Set(ruleCodes);
  const codeOf = new Map(((rules.data || []) as Array<{ id: string; rule_code: string }>)
    .filter((rule) => scored.has(rule.rule_code))
    .map((rule) => [rule.id, rule.rule_code]));
  if (!codeOf.size) return out;
  const versions = await compliance.rpc('resolve_rule_versions', { p_rule_ids: [...codeOf.keys()], p_as_of_date: asOf, p_knowledge_date: knowledge });
  if (versions.error) throw new Error(versions.error.message);
  for (const version of (versions.data || []) as Array<{ rule_id: string; metadata: unknown }>) {
    const basket = exceptionBasketOf(version.metadata);
    const code = codeOf.get(version.rule_id);
    if (basket && code) out.set(code, [...(out.get(code) || []), basket]);
  }
  return out;
}

/**
 * Caps are the compliance rule capacities for each fund and security.
 * compliance.deal_capacity_observations runs the rule evaluator on each fund's
 * book without this deal and with a probe of each security; the room is solved
 * here from those results by compliance-capacity.ts, the same algebra
 * investmentCapacity uses. Nothing here decides which rules apply, which
 * positions count, or which group a security lands in.
 */
async function attachComplianceCapacity(
  supabase: SupabaseClient,
  portfolios: AllocationPortfolio[],
  tranches: LoadedTranche[],
  unfundedTranches: ReadonlySet<string>,
  dealCode: string,
  asOf: string,
  knowledge: string,
  cache: { scope: string; dealId: string; knowledgeInput: string | null | undefined } | null,
  /** Par of each fund (and portfolio) and security already booked from this deal: `${fundId}|${securityId}`. */
  bookedPar: ReadonlyMap<string, number> = new Map(),
): Promise<CapacityReading[]> {
  const fundIds = [
    ...portfolios.map((portfolio) => portfolio.id),
    ...portfolios.flatMap((portfolio) => portfolio.sleeves.map((sleeve) => sleeve.id)),
  ];
  const tranchesForSecurity = new Map<string, string[]>();
  for (const tranche of tranches) {
    if (!tranche.securityId) continue;
    const list = tranchesForSecurity.get(tranche.securityId) || [];
    list.push(tranche.id);
    tranchesForSecurity.set(tranche.securityId, list);
  }
  const legFor = (securityId: string, par: number) => {
    const trancheIds = tranchesForSecurity.get(securityId) || [];
    return {
      security_id: securityId,
      tranche_id: trancheIds[0] || null,
      par,
      unfunded: trancheIds.length > 0 && trancheIds.every((id) => unfundedTranches.has(id)),
    };
  };
  const empty = () => {
    for (const portfolio of portfolios) {
      portfolio.capacityPools = [];
      for (const sleeve of portfolio.sleeves) sleeve.capacityPools = [];
    }
  };
  const securityIds = [...tranchesForSecurity.keys()];
  if (!fundIds.length || !securityIds.length) {
    empty();
    return [];
  }
  const solve = () => solveCapacityLines(supabase, { fundIds, securityIds, legFor, asOf, knowledge, dealCode });
  // The probes do not depend on the amounts being edited, so an edit reuses
  // the lines read when the deal was opened. The lines are not changed below.
  const observed = cache
    ? await cachedCapacity(capacityCacheKey({
      scope: cache.scope,
      dealId: cache.dealId,
      dealCode,
      asOf,
      knowledgeInput: cache.knowledgeInput,
      fundIds,
      legs: securityIds.map((id) => ({ securityId: id, unfunded: legFor(id, PROBE_PAR).unfunded })),
    }), cache.dealId, solve)
    : await solve();
  // The book the engine read holds what this deal already booked; the allocation counts it again.
  // A rule and group can count several of the deal's securities (an issuer limit counts every
  // tranche), so each line loses what every booked security adds to its group, not its own alone.
  const groupKey = (line: DealCapacityLine) => `${line.fundId}|${line.ruleCode}|${line.groupValue ?? ''}`;
  const siblings = new Map<string, DealCapacityLine[]>();
  for (const line of observed) siblings.set(groupKey(line), [...(siblings.get(groupKey(line)) || []), line]);
  const lines = bookedPar.size
    ? observed.map((line) => withoutBookedPar(line, (siblings.get(groupKey(line)) || [line]).map((member) => ({
      par: bookedPar.get(`${member.fundId}|${member.securityId}`) || 0,
      numeratorSlope: member.numeratorSlope,
      denominatorSlope: member.denominatorSlope,
    }))))
    : observed;

  const groupOf = (value: string | null) => (value && value !== '__ALL__' && value !== '__UNASSIGNED__' ? value : null);
  // One reading per fund, rule and group. Securities in one group share its room.
  const readings = new Map<string, CapacityReading>();
  for (const line of lines) {
    if (line.capacity == null || !Number.isFinite(line.capacity)) continue;
    const trancheIds = tranchesForSecurity.get(line.securityId) || [];
    if (!trancheIds.length) continue;
    const key = `${line.fundId}|${line.ruleCode}|${line.groupValue ?? ''}`;
    const existing = readings.get(key);
    if (existing) {
      existing.room = Math.min(existing.room, line.capacity);
      existing.denominatorGrows = existing.denominatorGrows || line.denominatorSlope > 0;
      for (const trancheId of trancheIds) if (!existing.trancheIds.includes(trancheId)) existing.trancheIds.push(trancheId);
      continue;
    }
    readings.set(key, {
      fundId: line.fundId,
      ruleCode: line.ruleCode,
      ruleName: line.ruleName,
      groupValue: groupOf(line.groupValue),
      groupLabel: line.groupLabel,
      limitDirection: line.direction,
      trancheIds: [...trancheIds],
      room: Math.max(0, line.capacity),
      numerator: line.baseNumerator,
      denominator: line.baseDenominator,
      hardLimit: line.hardLimit,
      softLimit: line.softLimit,
      resultUnit: line.resultUnit,
      denominatorGrows: line.denominatorSlope > 0,
    });
  }

  const poolsFor = (fundId: string): AllocationCapacityPool[] => [...readings.values()]
    .filter((reading) => reading.fundId === fundId)
    .map((reading) => ({
      trancheIds: [...reading.trancheIds],
      capacity: reading.room,
      ruleName: reading.ruleName,
      hardLimit: reading.hardLimit,
      groupValue: reading.groupValue,
    }));
  for (const portfolio of portfolios) {
    portfolio.capacityPools = poolsFor(portfolio.id);
    for (const sleeve of portfolio.sleeves) sleeve.capacityPools = poolsFor(sleeve.id);
  }
  return [...readings.values()];
}

export function previewFromDraft(draft: AllocationDraft): AllocationPreview {
  const result = allocate(draft.request);
  const liquidity = new Map<string, { cash: number; undrawn: number; line: number; reserve: number; issuerLimit: number | null; sponsorLimit: number | null; unfundedLimit: number | null }>();
  const finite = (value: number) => (Number.isFinite(value) ? value : null);
  for (const portfolio of draft.request.portfolios) {
    const limits = {
      issuerLimit: finite(portfolio.issuerLimit),
      sponsorLimit: finite(portfolio.sponsorLimit),
      unfundedLimit: finite(portfolio.unfundedLimit),
    };
    liquidity.set(portfolio.id, {
      ...portfolio.sleeves.reduce((total, sleeve) => ({
        cash: total.cash + sleeve.cash,
        undrawn: total.undrawn + sleeve.undrawn,
        line: total.line + sleeve.line,
        reserve: total.reserve + sleeve.reserve,
      }), { cash: 0, undrawn: 0, line: 0, reserve: 0 }),
      ...limits,
    });
    for (const sleeve of portfolio.sleeves) {
      liquidity.set(sleeve.id, { cash: sleeve.cash, undrawn: sleeve.undrawn, line: sleeve.line, reserve: sleeve.reserve, ...limits });
    }
  }
  return {
    ...result,
    tranches: result.tranches.map((tranche) => ({ ...tranche, ...(draft.faces[tranche.id] || {}) })),
    rows: result.rows.map((row) => ({
      ...row,
      ...(liquidity.get(row.fundId) || { cash: 0, undrawn: 0, line: 0, reserve: 0, issuerLimit: null, sponsorLimit: null, unfundedLimit: null }),
    })),
    dealId: draft.dealId,
    dealCode: draft.dealCode,
    dealName: draft.dealName,
    facts: draft.facts,
    ...draft.facts,
    adjustments: draft.request.adjustments || [],
    capacities: draft.capacities || [],
    confirmed: isBookedStage(draft.facts.stage),
    bookings: draft.bookings || [],
  };
}

const COLUMN_LABEL: Record<string, string> = {
  LOAN: 'Term Loan',
  DELAYED_DRAW_TERM_LOAN: 'DDTL',
  REVOLVING_CREDIT: 'Revolver',
  SECOND_LIEN_LOAN: '2L Term Loan',
  MEZZANINE: 'Mezz Notes',
  WARRANT: 'Warrant',
  PREFERRED_EQUITY: 'Preferred',
};

function columnLabel(name: string, instrument: string): string {
  return COLUMN_LABEL[instrument] || (name.includes(':') ? name.split(':').pop()!.trim() : name);
}

const INSTRUMENT_SENIORITY: Record<string, number> = {
  LOAN: 1,
  DELAYED_DRAW_TERM_LOAN: 2,
  REVOLVING_CREDIT: 3,
  SECOND_LIEN_LOAN: 4,
  MEZZANINE: 5,
  PREFERRED_EQUITY: 6,
  WARRANT: 7,
};

function instrumentSeniority(instrument: string): number {
  return INSTRUMENT_SENIORITY[instrument] ?? 50;
}

async function sourceId(supabase: SupabaseClient, code: string): Promise<string> {
  const { data, error } = await supabase.schema('entity_instances').from('source_registry').select('id').eq('source_code', code).maybeSingle();
  if (error || !data?.id) throw new Error(error?.message || `${code} source is not registered`);
  return data.id;
}

interface WriteInput {
  entityId: string;
  attributeId: string;
  sourceId: string;
  text: string;
  numeric: number | null;
  boolean: boolean | null;
  asOf: string;
  /** Kept for the caller. write_value takes the writer from the session. */
  userId?: string | null;
  precedence: number;
  manual: boolean;
  reason: string | null;
}

interface OpenValue {
  entity_id: string;
  attribute_id: string;
  source_id: string;
  golden_value: string | null;
  golden_value_numeric: number | string | null;
  golden_value_boolean: boolean | null;
  valid_from: string | null;
  valid_to: string | null;
  is_manual_override: boolean | null;
  override_reason: string | null;
}

function ledgerKey(entityId: string, attributeId: string, sourceId: string): string {
  return `${entityId}|${attributeId}|${sourceId}`;
}

function sameNumber(left: number | string | null | undefined, right: number | null): boolean {
  if (left == null || left === '') return right == null;
  if (right == null) return false;
  return Math.abs(Number(left) - right) < 1e-6;
}

/**
 * Values per bulk call. A record's writes are never split across calls, so they stay in order.
 * A signed-in call may run 8 seconds; at the slowest measured write (about 650 ms
 * with others saving at once) 12 values still fit.
 */
const WRITE_CHUNK = 12;
/** Bulk calls in flight at once. */
const WRITE_CALLS_IN_FLIGHT = 4;

/**
 * The allocation positions' values on the as-of date, read once, and the
 * writes the save decides on, sent together.
 *
 * A write that would store the value already there is skipped, and a close
 * with nothing to close is not sent, so scoring an unchanged allocation writes
 * nothing. Only rows that hold on the as-of date are compared: a row's earlier
 * part, kept by a past save, is history and does not make the value look
 * changed.
 *
 * Writes and closes are queued, then flush sends them through
 * golden_master.write_values, a few calls for the whole save instead of one
 * request per value.
 */
class PositionLedger {
  private open = new Map<string, OpenValue[]>();
  private known = new Set<string>();
  private pending: GoldenListItem[] = [];

  constructor(private supabase: SupabaseClient, private asOf: string) {}

  async preload(entityIds: string[], sourceIds: string[]) {
    const ids = [...new Set(entityIds)];
    for (let index = 0; index < ids.length; index += 100) {
      const slice = ids.slice(index, index + 100);
      const { data, error } = await this.supabase
        .from('entity_attribute_values')
        .select('entity_id, attribute_id, source_id, golden_value, golden_value_numeric, golden_value_boolean, valid_from, valid_to, is_manual_override, override_reason')
        .in('entity_id', slice)
        .in('source_id', sourceIds)
        .eq('system_to', OPEN_SYSTEM_TO);
      if (error) throw new Error(error.message);
      for (const id of slice) this.known.add(id);
      for (const row of (data || []) as OpenValue[]) {
        if (!this.holdsOnAsOf(row)) continue;
        const key = ledgerKey(row.entity_id, row.attribute_id, row.source_id);
        const list = this.open.get(key) || [];
        list.push(row);
        this.open.set(key, list);
      }
    }
  }

  private holdsOnAsOf(row: OpenValue): boolean {
    const from = (row.valid_from || '').slice(0, 10);
    const to = (row.valid_to || '').slice(0, 10);
    return Boolean(from) && from <= this.asOf && (!to || to >= this.asOf);
  }

  private unchanged(input: WriteInput): boolean {
    if (!this.known.has(input.entityId)) return false;
    const rows = this.open.get(ledgerKey(input.entityId, input.attributeId, input.sourceId)) || [];
    if (rows.length !== 1) return false;
    const row = rows[0];
    const to = (row.valid_to || '').slice(0, 10);
    return (row.golden_value ?? '') === input.text
      && sameNumber(row.golden_value_numeric, input.numeric)
      && (row.golden_value_boolean ?? null) === input.boolean
      && Boolean(row.is_manual_override) === input.manual
      && (row.override_reason || null) === (input.reason || null)
      && (!to || to > input.asOf);
  }

  write(input: WriteInput) {
    if (this.unchanged(input)) return;
    this.pending.push({
      entityId: input.entityId,
      attributeId: input.attributeId,
      sourceId: input.sourceId,
      validFrom: input.asOf,
      value: {
        golden_value: input.text,
        golden_value_numeric: input.numeric,
        golden_value_boolean: input.boolean,
        precedence_rank: input.precedence,
        is_manual_override: input.manual,
        override_reason: input.reason,
      },
    });
    if (this.known.has(input.entityId)) {
      this.open.set(ledgerKey(input.entityId, input.attributeId, input.sourceId), [{
        entity_id: input.entityId,
        attribute_id: input.attributeId,
        source_id: input.sourceId,
        golden_value: input.text,
        golden_value_numeric: input.numeric,
        golden_value_boolean: input.boolean,
        valid_from: input.asOf,
        valid_to: null,
        is_manual_override: input.manual,
        override_reason: input.reason,
      }]);
    }
  }

  /** This source has no value from the as-of date on. Its value before that date stays. */
  close(entityId: string, attributeId: string, sourceId: string) {
    const key = ledgerKey(entityId, attributeId, sourceId);
    if (this.known.has(entityId) && !(this.open.get(key) || []).length) return;
    this.pending.push({ entityId, attributeId, sourceId, validFrom: this.asOf, value: null });
    if (this.known.has(entityId)) this.open.delete(key);
  }

  knows(entityId: string): boolean {
    return this.known.has(entityId);
  }

  /** How many values are waiting to be sent. */
  get size(): number {
    return this.pending.length;
  }

  /** Sends the queued writes: each record's in order, in one call with the rest of its chunk. */
  async flush() {
    const byEntity = new Map<string, GoldenListItem[]>();
    for (const item of this.pending) {
      const list = byEntity.get(item.entityId) || [];
      list.push(item);
      byEntity.set(item.entityId, list);
    }
    this.pending = [];
    const chunks: GoldenListItem[][] = [];
    let chunk: GoldenListItem[] = [];
    for (const items of byEntity.values()) {
      if (chunk.length && chunk.length + items.length > WRITE_CHUNK) {
        chunks.push(chunk);
        chunk = [];
      }
      chunk.push(...items);
    }
    if (chunk.length) chunks.push(chunk);
    await inParallel(chunks, WRITE_CALLS_IN_FLIGHT, async (items) => {
      await writeGoldenValues(this.supabase, items);
    });
  }
}

/** Runs the tasks with at most `limit` in flight, and rejects on the first failure. */
async function inParallel<T>(items: T[], limit: number, task: (item: T) => Promise<void>) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await task(item);
    }
  });
  await Promise.all(workers);
}

interface PositionScaffold {
  templateId: string | null;
  relationshipName: Map<string, string>;
}

async function positionScaffold(supabase: SupabaseClient): Promise<PositionScaffold> {
  const [templateRead, relationshipRead] = await Promise.all([
    supabase.from('domain_templates').select('id').eq('template_code', 'POSITION_STANDARD').maybeSingle(),
    supabase
      .from('relationship_types')
      .select('relationship_code, relationship_name')
      .in('relationship_code', ['POSITION_FUND', 'POSITION_SECURITY', 'POSITION_TRANCHE']),
  ]);
  if (templateRead.error) throw new Error(templateRead.error.message);
  if (relationshipRead.error) throw new Error(relationshipRead.error.message);
  return {
    templateId: templateRead.data?.id ?? null,
    relationshipName: new Map((relationshipRead.data || []).map((row) => [row.relationship_code, row.relationship_name])),
  };
}

/** The code of the position for one fund and tranche: a proposal, a lock, or a Hypo run's position. */
function allocationPositionCode(draft: AllocationDraft, fundId: string, trancheId: string, kind: 'PROPOSAL' | 'LOCK' | 'HYPO'): string {
  const tranche = draft.tranches.find((item) => item.id === trancheId);
  const suffix = kind === 'HYPO' ? 'H' : kind === 'LOCK' ? 'L' : 'P';
  return `ALLOC-${slug(tranche?.code || trancheId).slice(0, 28)}-${fundId.replace(/-/g, '').slice(0, 12)}-${suffix}`;
}

/** Creates the position for one fund and tranche, linked to both and to the tranche's security. */
async function createPosition(
  supabase: SupabaseClient,
  draft: AllocationDraft,
  scaffold: PositionScaffold,
  userId: string | null,
  fundId: string,
  fundName: string,
  trancheId: string,
  role: 'PROPOSAL' | 'LOCK',
  hypo = false,
): Promise<string> {
  const tranche = draft.tranches.find((item) => item.id === trancheId);
  const code = allocationPositionCode(draft, fundId, trancheId, hypo ? 'HYPO' : role);
  // Codes are unique within a client, so the upsert can only ever match this client's own record.
  if (!draft.clientId) throw new Error('This deal has no client, so its allocation positions cannot be written.');
  const { data: created, error } = await supabase.from('master_entities').upsert({
    entity_code: code,
    entity_name: `${draft.dealName}: ${fundName}`,
    domain_code: 'POSITION',
    template_id: scaffold.templateId,
    description: hypo ? 'Hypo allocation for a compliance test' : role === 'LOCK' ? 'Portfolio allocation lock' : 'Proposed allocation',
    client_id: draft.clientId,
    created_by: userId,
  }, { onConflict: 'client_id,entity_code' }).select('id').single();
  if (error || !created) throw new Error(error?.message || 'Could not create the allocation position');
  const links: Array<[string, string]> = [
    ['POSITION_FUND', fundId],
    ['POSITION_TRANCHE', trancheId],
  ];
  if (tranche?.securityId) links.push(['POSITION_SECURITY', tranche.securityId]);
  for (const [relationshipCode, childId] of links) {
    const { error: linkError } = await supabase.from('entity_relationships').insert({
      parent_entity_id: created.id,
      child_entity_id: childId,
      relationship_type: scaffold.relationshipName.get(relationshipCode) || relationshipCode,
      relationship_code: relationshipCode,
      is_primary: true,
      valid_from: draft.asOf,
    });
    if (linkError && linkError.code !== '23505' && !/duplicate key/.test(linkError.message || '')) throw new Error(linkError.message);
  }
  return created.id as string;
}

/**
 * Saves the allocation: the holds, a proposal per sleeve and tranche, a lock where a
 * portfolio total is adjusted, and the manual adjustments.
 *
 * With a scenarioCode it writes a Hypo run instead: the sleeve amounts as positions
 * of their own under that code. The saved allocation is not touched: its positions
 * carry the deal code, and these carry the Hypo code, so neither reads the other.
 */
export async function commitAllocation(
  supabase: SupabaseClient,
  draft: AllocationDraft,
  userId: string | null,
  options?: { scenarioCode?: string },
): Promise<AllocationPreview> {
  const preview = previewFromDraft(draft);
  const hypo = options?.scenarioCode || null;
  const [defs, engine, manual, scaffold] = await Promise.all([
    attributeDefs(supabase),
    sourceId(supabase, 'ALLOCATION_ENGINE'),
    sourceId(supabase, 'MANUAL'),
    positionScaffold(supabase),
  ]);
  const parents = new Set(preview.rows.map((row) => row.parentFundId).filter((id): id is string => !!id));

  // A Hypo run keeps one position per sleeve and tranche, found by its code.
  const existing = new Map<string, string>();
  if (hypo) {
    const codes = new Map<string, string>();
    for (const row of preview.rows) {
      if (parents.has(row.fundId)) continue;
      for (const cell of row.cells) codes.set(allocationPositionCode(draft, row.fundId, cell.trancheId, 'HYPO'), `${row.fundId}|${cell.trancheId}|PROPOSAL`);
    }
    const list = [...codes.keys()];
    for (let index = 0; index < list.length; index += 100) {
      let query = supabase
        .from('master_entities')
        .select('id, entity_code')
        .in('entity_code', list.slice(index, index + 100));
      // A Hypo run writes with the service role: only this deal's client's positions count.
      query = draft.clientId ? query.eq('client_id', draft.clientId) : query.is('client_id', null);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      for (const row of data || []) existing.set(codes.get(row.entity_code)!, row.id);
    }
  } else {
    for (const position of draft.positions) existing.set(`${position.fundId}|${position.trancheId}|${position.role}`, position.id);
  }
  // A booked proposal keeps its tag; the booking sync below sets it when what is booked changes.
  const bookedTagged = new Set(hypo ? [] : draft.positions.filter((position) => position.bookedTag).map((position) => position.id));

  const ledger = new PositionLedger(supabase, draft.asOf);
  // The tranches too, so an unchanged hold is not written again.
  await ledger.preload([...existing.values(), ...(hypo ? [] : preview.tranches.map((tranche) => tranche.id))], [engine, manual]);

  const requireDef = (code: string) => {
    const found = defs.get(code);
    if (!found) throw new Error(`${code} is not registered`);
    return found;
  };

  const maybePut = (
    entityId: string,
    code: string,
    value: string,
    numericValue: number | null,
    booleanValue: boolean | null,
    source: string,
    isManual: boolean,
    reason: string | null,
  ) => {
    if (!defs.has(code)) return;
    put(entityId, code, value, numericValue, booleanValue, source, isManual, reason);
  };

  const put = (
    entityId: string,
    code: string,
    value: string,
    numericValue: number | null,
    booleanValue: boolean | null,
    source: string,
    isManual: boolean,
    reason: string | null,
  ) => {
    const def = requireDef(code);
    ledger.write({
      entityId,
      attributeId: def.id,
      sourceId: source,
      text: value,
      numeric: numericValue,
      boolean: booleanValue,
      asOf: draft.asOf,
      userId,
      precedence: def.precedence,
      manual: isManual,
      reason,
    });
  };

  if (!hypo) {
    for (const tranche of preview.tranches) {
      put(tranche.id, 'TRANCHE_HOLD_PCT', String(tranche.holdPct), tranche.holdPct, null, manual, true, 'Allocation hold');
    }
  }

  const written = new Set<string>();

  const ensurePosition = async (fundId: string, fundName: string, trancheId: string, role: 'PROPOSAL' | 'LOCK') => {
    const key = `${fundId}|${trancheId}|${role}`;
    const found = existing.get(key);
    if (found) {
      written.add(found);
      return found;
    }
    const createdId = await createPosition(supabase, draft, scaffold, userId, fundId, fundName, trancheId, role, Boolean(hypo));
    written.add(createdId);
    existing.set(key, createdId);
    // An upsert on an existing code returns a position that may hold values, so only a
    // position this draft did not know is read as empty.
    if (!ledger.knows(createdId)) await ledger.preload([createdId], [engine, manual]);
    return createdId;
  };

  // Saved amounts are re-written as the proposal, not stamped as manual overrides.
  // A Hypo position holds the final amount on the engine source alone.
  const adjustments = hypo ? [] : (draft.request.adjustments || []).filter((item) => !item.saved);
  const adjustmentFor = (fundId: string, trancheId: string) => (
    adjustments.find((item) => item.fundId === fundId && (item.trancheId === trancheId || item.trancheId === '*')) || null
  );

  const cells = preview.rows.flatMap((row) => row.cells.map((cell) => ({ row, cell })));
  // Cells run side by side only to create missing positions. Their writes are queued
  // per position, in order, because the manual value must follow the engine value.
  await inParallel(cells, 8, async ({ row, cell }) => {
    const adjustment = adjustmentFor(row.fundId, cell.trancheId);
    let role: 'PROPOSAL' | 'LOCK';
    if (hypo) {
      // A Hypo run tests the sleeves. A parent total would count them twice.
      // Its positions are written even at zero, so an earlier run's amount does not linger.
      if (parents.has(row.fundId)) return;
      role = 'PROPOSAL';
    } else {
      // A parent total is the sum of its sleeves. It is stored as a lock, which compliance
      // leaves out, so the parent is not counted twice. A portfolio with no sleeves holds
      // its own proposal.
      role = parents.has(row.fundId) ? 'LOCK' : 'PROPOSAL';
      if (role === 'LOCK' && !adjustment) {
        // A parent override that was cleared must not come back as an override on the next read.
        const lockId = existing.get(`${row.fundId}|${cell.trancheId}|LOCK`);
        if (lockId) {
          ledger.close(lockId, requireDef('POSITION_ALLOCATION_ADJUSTMENT').id, manual);
          ledger.close(lockId, requireDef('MARKET_VALUE').id, manual);
        }
        return;
      }
      if (role === 'PROPOSAL' && !cell.eligible && cell.amount === 0 && !adjustment) return;
    }
    const positionId = await ensurePosition(row.fundId, row.fundName, cell.trancheId, role);
    const amount = cell.amount;
    maybePut(positionId, 'POSITION_IS_HYPOTHETICAL', 'true', null, true, engine, false, null);
    maybePut(positionId, 'POSITION_SCENARIO_CODE', hypo || (bookedTagged.has(positionId) ? bookedScenario(draft.dealCode) : draft.dealCode), null, null, engine, false, null);
    maybePut(positionId, 'POSITION_ALLOCATION_ROLE', role, null, null, engine, false, null);
    maybePut(positionId, 'POSITION_ALLOCATION_SYSTEM_AMOUNT', String(cell.systemAmount), cell.systemAmount, null, engine, false, null);
    put(positionId, 'MARKET_VALUE', String(amount), amount, null, engine, false, null);
    const tranche = preview.tranches.find((item) => item.id === cell.trancheId);
    if (tranche?.unfunded) maybePut(positionId, 'UNFUNDED_COMMITMENT_AMOUNT', String(amount), amount, null, engine, false, null);
    else maybePut(positionId, 'FUNDED_PAR_AMOUNT', String(amount), amount, null, engine, false, null);
    if (cell.capReason) maybePut(positionId, 'POSITION_ALLOCATION_CAP', cell.capReason, null, null, engine, false, null);

    if (adjustment) {
      const reason = adjustment.reason || '';
      put(positionId, 'MARKET_VALUE', String(amount), amount, null, manual, true, reason || 'Allocation adjustment');
      put(positionId, 'POSITION_ALLOCATION_ADJUSTMENT', adjustment.type === 'exclude' ? 'EXCLUDE' : 'OVERRIDE', null, null, manual, true, reason || null);
      if (reason) put(positionId, 'POSITION_ALLOCATION_REASON', reason, null, null, manual, true, reason);
      if (adjustment.note) put(positionId, 'POSITION_ALLOCATION_NOTE', adjustment.note, null, null, manual, true, reason || null);
    } else {
      ledger.close(positionId, requireDef('POSITION_ALLOCATION_ADJUSTMENT').id, manual);
      ledger.close(positionId, requireDef('MARKET_VALUE').id, manual);
    }
  });

  // A saved position this allocation no longer fills drops to zero. A Hypo run leaves them be.
  const stale = hypo ? [] : draft.positions.filter((position) => !written.has(position.id));
  for (const position of stale) put(position.id, 'MARKET_VALUE', '0', 0, null, engine, false, null);

  // Everything the save decided on, sent together.
  await ledger.flush();

  // Other deals' books now hold these proposals, so their capacity is read again.
  // This deal's capacity leaves out its own proposals, so its next preview reuses it.
  if (!hypo) forgetOtherDealsCapacity(draft.dealId);
  if (hypo) return preview;
  // A confirmed deal's positions follow its allocation: a change books only the difference.
  // The allocation is saved either way; a booking that fails is said, not thrown.
  try {
    const booked = await syncDealPositions(supabase, { dealId: draft.dealId, asOf: draft.asOf, userId });
    // A deal not yet confirmed, with nothing booked, has nothing to say about positions.
    const quiet = !booked.confirmed && !booked.changes.length && !booked.notes.length;
    return { ...preview, bookingMessage: quiet ? null : bookingSummary(booked) || null };
  } catch (caught) {
    return { ...preview, bookingMessage: `The allocation was saved, but its positions were not brought in line with it: ${caught instanceof Error ? caught.message : String(caught)}` };
  }
}

/**
 * Refuses holds and adjustments that name a tranche or fund this deal does not have.
 * The draft is loaded with the caller's own access, so an id from another deal or
 * another client is never in it.
 */
export function assertAllocationInputsOnDeal(
  draft: AllocationDraft,
  holds: AllocationHold[] | null | undefined,
  adjustments: AllocationAdjustment[] | null | undefined,
): void {
  const trancheIds = new Set(draft.tranches.map((tranche) => tranche.id));
  const fundIds = new Set<string>(draft.positions.map((position) => position.fundId));
  for (const portfolio of draft.request.portfolios) {
    fundIds.add(portfolio.id);
    for (const sleeve of portfolio.sleeves) fundIds.add(sleeve.id);
  }
  for (const hold of holds || []) {
    if (!trancheIds.has(hold.trancheId)) throw new Error('A hold names a tranche that is not on this deal.');
  }
  for (const item of adjustments || []) {
    if (!fundIds.has(item.fundId)) throw new Error('An adjustment names a fund that is not on this deal.');
    if (item.trancheId !== '*' && !trancheIds.has(item.trancheId)) {
      throw new Error('An adjustment names a tranche that is not on this deal.');
    }
  }
}

export interface StagedWhatIf {
  preview: AllocationPreview;
  /** Score at this knowledge date. The what-if amounts are readable at this instant and no other. */
  knowledgeDate: string;
}

interface VisibleAmount {
  value: number | null;
  precedence: number;
  validFrom: string;
  systemFrom: string;
}

function sameAmount(left: number | null, right: number): boolean {
  return left != null && Math.abs(left - right) < 0.005;
}

/** A knowledge instant after `floor`, with microseconds so two requests do not share one. */
function whatIfInstant(floor: number): string {
  const micros = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
  return `${new Date(floor + 1).toISOString().slice(0, -1)}${micros}Z`;
}

/** The latest system time on rows written for these positions. The database clock set it. */
async function latestSystemFrom(supabase: SupabaseClient, entityIds: string[]): Promise<number> {
  let latest = 0;
  for (let index = 0; index < entityIds.length; index += 150) {
    const slice = entityIds.slice(index, index + 150);
    const [links, values] = await Promise.all([
      supabase.from('entity_relationships').select('system_from').in('parent_entity_id', slice).order('system_from', { ascending: false }).limit(1),
      supabase.from('entity_attribute_values').select('system_from').in('entity_id', slice).order('system_from', { ascending: false }).limit(1),
    ]);
    if (links.error) throw new Error(links.error.message);
    if (values.error) throw new Error(values.error.message);
    for (const row of [...(links.data || []), ...(values.data || [])]) {
      const at = Date.parse(row.system_from);
      if (Number.isFinite(at) && at > latest) latest = at;
    }
  }
  return latest;
}

/** What a rule reads for each position, attribute and source at this as-of and knowledge date. */
async function visibleAmounts(
  supabase: SupabaseClient,
  entityIds: string[],
  attributeIds: string[],
  asOf: string,
  knowledge: string,
): Promise<Map<string, Map<string, VisibleAmount>>> {
  const out = new Map<string, Map<string, VisibleAmount>>();
  if (!attributeIds.length) return out;
  const pageSize = 1000;
  for (let index = 0; index < entityIds.length; index += 100) {
    const slice = entityIds.slice(index, index + 100);
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await supabase
        .from('entity_attribute_values')
        .select('id, entity_id, attribute_id, source_id, golden_value, golden_value_numeric, precedence_rank, valid_from, system_from')
        .in('entity_id', slice)
        .in('attribute_id', attributeIds)
        .lte('valid_from', asOf)
        .gte('valid_to', asOf)
        .lte('system_from', knowledge)
        .gte('system_to', knowledge)
        .order('id', { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) throw new Error(error.message);
      for (const row of data || []) {
        const key = `${row.entity_id}|${row.attribute_id}`;
        const bySource = out.get(key) || new Map<string, VisibleAmount>();
        const current = bySource.get(row.source_id);
        const validFrom = String(row.valid_from);
        const systemFrom = String(row.system_from);
        // The same order the golden record read uses within one source.
        if (!current || validFrom > current.validFrom || (validFrom === current.validFrom && Date.parse(systemFrom) > Date.parse(current.systemFrom))) {
          bySource.set(row.source_id, {
            value: numeric(row as unknown as ValueRow),
            precedence: row.precedence_rank,
            validFrom,
            systemFrom,
          });
        }
        out.set(key, bySource);
      }
      if (!data || data.length < pageSize) break;
    }
  }
  return out;
}

/**
 * Puts a what-if allocation where the compliance rules can read it, without
 * changing the saved allocation.
 *
 * The rules run in Postgres and read position amounts from the attribute ledger
 * at an as-of date and a knowledge date. Each amount the what-if changes is
 * added as a ledger row whose system time starts and ends at one instant, and
 * whose valid time starts and ends on the as-of date. The rules are then run at
 * that instant. A read at any other knowledge date, including now, never sees
 * the row, and neither does a read of current rows (valid_to or system_to still
 * open): to those readers it looks like superseded history. No saved row is
 * updated or closed, so the committed amounts and manual overrides are exactly
 * as the last save left them, even when two scores overlap or a request dies
 * part way. The rows are kept, so a result's contributors can be read again at
 * the run's knowledge date.
 *
 * A cell with no position yet gets one, flagged as a hypothetical proposal for
 * this deal and holding no amount. Amounts are stored only by commitAllocation.
 */
export async function stageAllocationWhatIf(
  supabase: SupabaseClient,
  draft: AllocationDraft,
  userId: string | null,
): Promise<StagedWhatIf> {
  // A what-if row ends on the as-of date. On the open end date it would read as current.
  if (draft.asOf >= '9999-12-31') throw new Error('Choose an as-of date before 9999-12-31 to score a what-if.');
  const preview = previewFromDraft(draft);
  const defs = await attributeDefs(supabase);
  const engine = await sourceId(supabase, 'ALLOCATION_ENGINE');
  const marketValue = defs.get('MARKET_VALUE');
  if (!marketValue) throw new Error('MARKET_VALUE is not registered');

  const adjustments = (draft.request.adjustments || []).filter((item) => !item.saved);
  const adjusted = (fundId: string, trancheId: string) => (
    adjustments.some((item) => item.fundId === fundId && (item.trancheId === trancheId || item.trancheId === '*'))
  );
  const proposals = new Map<string, LoadedPosition>();
  for (const position of draft.positions) {
    const key = `${position.fundId}|${position.trancheId}`;
    if (position.role === 'PROPOSAL' && !proposals.has(key)) proposals.set(key, position);
  }

  // Position id to the amount the what-if gives it, and the tranche it sits on.
  const wanted = new Map<string, { amount: number; trancheId: string }>();
  const created: string[] = [];
  let scaffold: PositionScaffold | null = null;
  const parents = new Set(preview.rows.map((row) => row.parentFundId).filter((id): id is string => !!id));
  for (const row of preview.rows) {
    // A parent total is the sum of its sleeves. Counting it as well would double
    // count once a rule rolls child funds into the parent.
    if (parents.has(row.fundId)) continue;
    for (const cell of row.cells) {
      if (!cell.eligible && cell.amount === 0 && !adjusted(row.fundId, cell.trancheId)) continue;
      let positionId = proposals.get(`${row.fundId}|${cell.trancheId}`)?.id;
      if (!positionId) {
        scaffold = scaffold || await positionScaffold(supabase);
        positionId = await createPosition(supabase, draft, scaffold, userId, row.fundId, row.fundName, cell.trancheId, 'PROPOSAL');
        const identity: Array<[string, string, boolean | null]> = [
          ['POSITION_IS_HYPOTHETICAL', 'true', true],
          ['POSITION_SCENARIO_CODE', draft.dealCode, null],
          ['POSITION_ALLOCATION_ROLE', 'PROPOSAL', null],
        ];
        const newId = positionId;
        await writeGoldenValues(supabase, identity.flatMap(([code, value, flagValue]) => {
          const def = defs.get(code);
          return def ? [{
            entityId: newId,
            attributeId: def.id,
            sourceId: engine,
            validFrom: draft.asOf,
            value: { golden_value: value, golden_value_numeric: null, golden_value_boolean: flagValue, precedence_rank: def.precedence, is_manual_override: false, override_reason: null },
          }] : [];
        }));
        created.push(positionId);
      }
      wanted.set(positionId, { amount: cell.amount, trancheId: cell.trancheId });
    }
  }
  // A saved position the what-if leaves out counts as nothing in this score.
  for (const position of draft.positions) {
    if (position.role === 'LOCK' || wanted.has(position.id)) continue;
    wanted.set(position.id, { amount: 0, trancheId: position.trancheId });
  }

  // Rows for these positions, new ones above all, carry the database clock. The
  // instant must not be before any of them, even when this server's clock is behind.
  const floor = Math.max(Date.now(), await latestSystemFrom(supabase, [...wanted.keys()]));
  const knowledgeDate = whatIfInstant(floor);

  const unfunded = new Map(preview.tranches.map((tranche) => [tranche.id, tranche.unfunded]));
  const amountCodes = ['MARKET_VALUE', 'FUNDED_PAR_AMOUNT', 'UNFUNDED_COMMITMENT_AMOUNT'];
  const amountDefs = amountCodes.map((code) => defs.get(code)).filter((def): def is AttributeDef => Boolean(def));
  const visible = await visibleAmounts(supabase, [...wanted.keys()], amountDefs.map((def) => def.id), draft.asOf, knowledgeDate);

  const rows: Array<Record<string, unknown>> = [];
  for (const [positionId, target] of wanted) {
    const codes = ['MARKET_VALUE', unfunded.get(target.trancheId) ? 'UNFUNDED_COMMITMENT_AMOUNT' : 'FUNDED_PAR_AMOUNT'];
    for (const code of codes) {
      const def = defs.get(code);
      if (!def) continue;
      const stored = visible.get(`${positionId}|${def.id}`);
      // Every source that holds the amount is covered, so the winning source reads the what-if.
      const sources: Array<[string, VisibleAmount | null]> = stored?.size ? [...stored.entries()] : [[engine, null]];
      for (const [source, current] of sources) {
        if (current ? sameAmount(current.value, target.amount) : target.amount === 0) continue;
        rows.push({
          entity_id: positionId,
          // Values are stored in their client's partition, chosen before any trigger runs.
          client_id: draft.clientId,
          attribute_id: def.id,
          source_id: source,
          golden_value: String(target.amount),
          golden_value_numeric: target.amount,
          valid_from: draft.asOf,
          valid_to: draft.asOf,
          system_from: knowledgeDate,
          system_to: knowledgeDate,
          precedence_rank: current?.precedence ?? def.precedence,
          is_manual_override: false,
          created_by: userId,
          metadata: { allocationWhatIf: draft.dealCode },
        });
      }
    }
  }
  // A confirmed deal's proposals are booked into real positions and counted there. The
  // what-if counts the proposals instead: at this instant they carry the deal's code again,
  // and the positions they were booked into hold their amount less what was booked.
  const booked = (draft.bookings || []).filter((item) => item.amount);
  const scenarioDef = defs.get('POSITION_SCENARIO_CODE');
  if (booked.length && scenarioDef) {
    const into = await openRelationships(supabase, 'POSITION_BOOKED_INTO', 'parent_entity_id', booked.map((item) => item.proposalId), draft.knowledge);
    const intoOf = new Map(into.map((row) => [row.parent_entity_id, row.child_entity_id]));
    const removal = new Map<string, Record<string, number>>();
    for (const item of booked) {
      rows.push({
        entity_id: item.proposalId,
        client_id: draft.clientId,
        attribute_id: scenarioDef.id,
        source_id: engine,
        golden_value: draft.dealCode,
        golden_value_numeric: null,
        valid_from: draft.asOf,
        valid_to: draft.asOf,
        system_from: knowledgeDate,
        system_to: knowledgeDate,
        precedence_rank: scenarioDef.precedence,
        is_manual_override: false,
        created_by: userId,
        metadata: { allocationWhatIf: draft.dealCode },
      });
      const positionId = intoOf.get(item.proposalId);
      if (!positionId) continue;
      const out = removal.get(positionId) || {};
      const par = unfunded.get(item.trancheId) ? 'UNFUNDED_COMMITMENT_AMOUNT' : 'FUNDED_PAR_AMOUNT';
      out.MARKET_VALUE = (out.MARKET_VALUE || 0) + item.amount;
      out[par] = (out[par] || 0) + item.amount;
      removal.set(positionId, out);
    }
    const held = await visibleAmounts(supabase, [...removal.keys()], amountDefs.map((def) => def.id), draft.asOf, knowledgeDate);
    for (const [positionId, out] of removal) {
      for (const def of amountDefs) {
        const less = out[def.code];
        const stored = held.get(`${positionId}|${def.id}`);
        if (!less || !stored?.size) continue;
        // The winning source's amount, less what was booked, on every source that holds one.
        const winner = [...stored.values()].sort((left, right) => left.precedence - right.precedence || right.validFrom.localeCompare(left.validFrom))[0];
        const target = Math.max(0, (winner.value ?? 0) - less);
        for (const [source, current] of stored) {
          if (sameAmount(current.value, target)) continue;
          rows.push({
            entity_id: positionId,
            client_id: draft.clientId,
            attribute_id: def.id,
            source_id: source,
            golden_value: String(target),
            golden_value_numeric: target,
            valid_from: draft.asOf,
            valid_to: draft.asOf,
            system_from: knowledgeDate,
            system_to: knowledgeDate,
            precedence_rank: current.precedence,
            is_manual_override: false,
            created_by: userId,
            metadata: { allocationWhatIf: draft.dealCode },
          });
        }
      }
    }
  }

  for (let index = 0; index < rows.length; index += 500) {
    const { error } = await supabase.from('entity_attribute_values').insert(rows.slice(index, index + 500));
    if (error) throw new Error(error.message);
  }

  return { preview, knowledgeDate };
}
