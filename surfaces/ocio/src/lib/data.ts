/**
 * Reads the OCIO records through the public GraphQL schema, with the user's As Of and
 * Knowledge dates. Which records belong to the surface is decided from data: a fund is an
 * OCIO client or sleeve when it carries a target percent basis, a commitment when it is a
 * position of one of those funds, and a pipeline deal when its tranche's investment is
 * classified.
 *
 * Targets are records, not a document. Each fund has one allocation target record per
 * hierarchy and level, linked to it, and each minimum, target and maximum is its own
 * attribute on that record, with its own sources and history. A save writes only the
 * values that changed.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import type { Band, Commitment, Deal, DealTranche, Fund, FundingPlan, Lens, OcioData, SecurityFacts, StageDef, TargetScope, Taxonomy, TaxValue } from './types';
import { LENSES, emptyMatrix, targetKey } from './types';

export const ATTR = {
  programUsd: 'FUND_TOTAL_COMMITMENTS',
  programN: 'OCIO_TARGET_INVESTMENT_COUNT',
  annual: 'OCIO_ANNUAL_DEPLOYMENT_TARGET',
  basis: 'OCIO_TARGET_PERCENT_BASIS',
  start: 'INCEPTION_DATE',
  end: 'FUND_INVESTMENT_PERIOD_END',
  currency: 'FUND_BASE_CURRENCY',
  eligible: 'FUND_IS_ALLOCATION_ELIGIBLE',
  amount: 'OCIO_COMMITMENT_AMOUNT',
  tradeDate: 'TRADE_DATE',
  allocationYear: 'OCIO_ALLOCATION_YEAR',
  fundSize: 'OCIO_UNDERLYING_FUND_SIZE',
  manager: 'SECURITY_ISSUER_NAME',
  asset: 'SECURITY_LABEL',
  dealStage: 'DEAL_STAGE',
  dealClose: 'DEAL_TARGET_CLOSE_DATE',
  dealSize: 'DEAL_VALUE',
  trancheHold: 'TRANCHE_HOLD_AMOUNT',
  planAmount: 'OCIO_ALLOCATION_AMOUNT',
  planRatio: 'OCIO_SHARING_RATIO',
  planStatus: 'FUNDING_STATUS',
  planTradeDate: 'OCIO_PLAN_TRADE_DATE',
  planDirection: 'OCIO_TRADE_DIRECTION',
  hypothetical: 'POSITION_IS_HYPOTHETICAL',
} as const;

/**
 * Where a funding plan stands. Pending plans are proposals; traded and booked plans are trades
 * on a position; withdrawn and cancelled plans are kept for the record and count for nothing.
 */
export const PLAN = {
  draft: 'DRAFT',
  approved: 'APPROVED',
  traded: 'ISSUED',
  booked: 'FUNDED',
  withdrawn: 'WITHDRAWN',
  cancelled: 'CANCELLED',
} as const;
export const PLAN_LABEL: Record<string, string> = {
  DRAFT: 'Draft', APPROVED: 'Approved', ISSUED: 'Traded', FUNDED: 'Booked', WITHDRAWN: 'Withdrawn', CANCELLED: 'Cancelled',
};
export const isPendingPlan = (status: string | null) => !status || status === PLAN.draft || status === PLAN.approved;
export const isTradePlan = (status: string | null) => status === PLAN.traded || status === PLAN.booked;
export const isClosedPlan = (status: string | null) => status === PLAN.withdrawn || status === PLAN.cancelled;
/** A deal that will not close. */
export const DEAL_CANCELLED = 'CANCELLED';

/**
 * The deal-specific attestations. A booked commitment (POSITION) and a pending one
 * (DEAL_FUNDING_PLAN) each carry all three, under their own codes.
 */
export const ATTEST = [
  { key: 'contractual', label: 'Contractual restriction review', short: 'Contractual', position: 'OCIO_CONTRACTUAL_REVIEW', plan: 'OCIO_PLAN_CONTRACTUAL_REVIEW', values: ['Cleared', 'Pending', 'Restricted'], ok: ['Cleared'], fail: ['Restricted'] },
  { key: 'esg', label: 'ESG questionnaire', short: 'ESG', position: 'OCIO_ESG_REVIEW', plan: 'OCIO_PLAN_ESG_REVIEW', values: ['Compliant', 'Pending', 'Non-compliant'], ok: ['Compliant'], fail: ['Non-compliant'] },
  { key: 'strategyReview', label: 'Investment strategy questionnaire', short: 'Strategy', position: 'OCIO_STRATEGY_REVIEW', plan: 'OCIO_PLAN_STRATEGY_REVIEW', values: ['Pass', 'N/A', 'Pending', 'Fail'], ok: ['Pass', 'N/A'], fail: ['Fail'] },
] as const;
export type AttestKey = (typeof ATTEST)[number]['key'];

/** The allocation target record: one per fund, hierarchy and level. */
export const TARGET = {
  domain: 'OCIO_TARGET',
  template: 'OCIO_TARGET_STANDARD',
  hierarchy: 'OCIO_TARGET_HIERARCHY',
  level: 'OCIO_TARGET_LEVEL',
} as const;

/** Each value of a target is its own attribute. */
export const TARGET_ATTR: Record<keyof Band, { code: string; name: string }> = {
  usdMin: { code: 'OCIO_TARGET_USD_MIN', name: 'Target dollars, minimum' },
  usd: { code: 'OCIO_TARGET_USD', name: 'Target dollars' },
  usdMax: { code: 'OCIO_TARGET_USD_MAX', name: 'Target dollars, maximum' },
  nMin: { code: 'OCIO_TARGET_COUNT_MIN', name: 'Target investments, minimum' },
  n: { code: 'OCIO_TARGET_COUNT', name: 'Target investments' },
  nMax: { code: 'OCIO_TARGET_COUNT_MAX', name: 'Target investments, maximum' },
  pctMin: { code: 'OCIO_TARGET_PCT_MIN', name: 'Target percent, minimum' },
  pct: { code: 'OCIO_TARGET_PCT', name: 'Target percent' },
  pctMax: { code: 'OCIO_TARGET_PCT_MAX', name: 'Target percent, maximum' },
};
export const BAND_FIELDS = Object.keys(TARGET_ATTR) as Array<keyof Band>;

/** The hierarchy value stored on a target record, and the scope it is in the surface. */
const SCOPE_CODE: Record<TargetScope, string> = { program: 'PROGRAM', strategy: 'STRATEGY', region: 'REGION', structure: 'STRUCTURE', year: 'YEAR' };
const CODE_SCOPE = Object.fromEntries(Object.entries(SCOPE_CODE).map(([scope, code]) => [code, scope])) as Record<string, TargetScope>;
const PROGRAM_LEVEL = 'TOTAL';

export const REL = {
  parent: 'FUND_PARENT',
  targetFund: 'OCIO_TARGET_FUND',
  positionFund: 'POSITION_FUND',
  positionSecurity: 'POSITION_SECURITY',
  trancheDeal: 'TRANCHE_DEAL',
  trancheSecurity: 'TRANCHE_SECURITY',
  planDeal: 'FUNDING_DEAL',
  planFund: 'FUNDING_FUND',
  planPosition: 'FUNDING_POSITION',
} as const;

/** The Harbor Lite tree lists the classification attributes draw from. */
const LIST = { strategy: 'OCIO_STRATEGY_TREE', structure: 'OCIO_STRUCTURE_TREE', region: 'OCIO_REGION', stage: 'DEAL_STAGE' } as const;

interface RelRow { parentEntityId?: string | null; childEntityId?: string | null; relationshipCode: string }
interface Row {
  id: string;
  entityCode: string;
  entityName: string;
  templateCode?: string | null;
  attributes: Record<string, unknown>;
  parentRelationships?: RelRow[];
  childRelationships?: RelRow[];
}
interface ListRow { values: Array<{ valueCode: string; valueLabel: string; parentValueCode: string | null; level: number | null; displayOrder: number; isActive: boolean }> }
type Edges = { edges: Array<{ node: Row }> };

const ENTITY_FIELDS = 'id entityCode entityName attributes';
const page = (alias: string, domain: string, rel: 'parent' | 'child' | null, first: number) => `
  ${alias}: entities(filter: { domainCode: "${domain}", isActive: true }, pagination: { first: ${first} }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
    edges { node { ${ENTITY_FIELDS} ${domain === 'FUND' ? 'templateCode' : ''} ${rel === 'parent' ? 'parentRelationships { parentEntityId relationshipCode }' : rel === 'child' ? 'childRelationships { childEntityId relationshipCode }' : ''} } }
  }`;
const list = (alias: string, code: string) => `
  ${alias}: referenceList(listCode: "${code}") { values { valueCode valueLabel parentValueCode level displayOrder isActive } }`;

/**
 * The records are read in three requests, one after another: the programs with their targets
 * and lists, then the book, then the pipeline. Each record type is its own statement on the
 * database, and asking for all of them at once makes them compete until one runs out of time.
 */
const HEAD = 'query OcioRecords($asOfDate: Date, $knowledgeDate: DateTime)';
export const OCIO_QUERIES = [
  `${HEAD} {
  ${page('funds', 'FUND', 'parent', 1000)}
  ${page('targets', TARGET.domain, 'child', 5000)}
  ${list('strategyList', LIST.strategy)}
  ${list('structureList', LIST.structure)}
  ${list('regionList', LIST.region)}
  ${list('stageList', LIST.stage)}
}`,
  `${HEAD} {
  ${page('positions', 'POSITION', 'child', 5000)}
  ${page('securities', 'SECURITY', null, 5000)}
}`,
  `${HEAD} {
  ${page('deals', 'DEAL', null, 1000)}
  ${page('tranches', 'DEAL_TRANCHE', 'child', 2000)}
  ${page('plans', 'DEAL_FUNDING_PLAN', 'child', 2000)}
}`,
];

interface QueryShape {
  funds: Edges;
  positions: Edges;
  securities: Edges;
  deals: Edges;
  tranches: Edges;
  plans: Edges;
  targets: Edges;
  strategyList: ListRow | null;
  structureList: ListRow | null;
  regionList: ListRow | null;
  stageList: ListRow | null;
}

/**
 * The Knowledge date as the API reads it. A bare day means what was known by the end of
 * that day; today (or later) means now. A datetime passes through.
 */
export function knowledgeArg(knowledgeDate: string | null | undefined): string | null {
  const text = (knowledgeDate || '').trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const today = new Date().toISOString().slice(0, 10);
    return text >= today ? null : `${text}T23:59:59.999Z`;
  }
  return text;
}

// ---------- attribute readers ----------

function raw(attrs: Record<string, unknown>, code: string): unknown {
  const v = attrs?.[code];
  if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in (v as Record<string, unknown>)) return (v as { value: unknown }).value;
  return v;
}
export function text(attrs: Record<string, unknown>, code: string): string | null {
  const v = raw(attrs, code);
  if (v == null || v === '') return null;
  return typeof v === 'string' ? v : String(v);
}
export function num(attrs: Record<string, unknown>, code: string): number | null {
  const v = attrs?.[code];
  if (v && typeof v === 'object' && 'value_numeric' in (v as Record<string, unknown>)) {
    const n = (v as { value_numeric: unknown }).value_numeric;
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  const t = text(attrs, code);
  if (t == null) return null;
  const n = Number(t.replace(/[$,]/g, ''));
  return Number.isFinite(n) ? n : null;
}
function bool(attrs: Record<string, unknown>, code: string): boolean | null {
  const t = text(attrs, code);
  if (t == null) return null;
  return /^(true|t|yes|y|1)$/i.test(t);
}

/** The values a target record holds, one attribute each. */
function bandOf(attrs: Record<string, unknown>): Band {
  const out: Band = {};
  for (const field of BAND_FIELDS) {
    const v = num(attrs, TARGET_ATTR[field].code);
    if (v != null) out[field] = v;
  }
  return out;
}

const relTo = (row: Row, code: string, side: 'parent' | 'child') => {
  const rels = side === 'parent' ? row.parentRelationships : row.childRelationships;
  const hit = (rels || []).find((r) => r.relationshipCode === code);
  return (side === 'parent' ? hit?.parentEntityId : hit?.childEntityId) ?? null;
};

function securityFacts(row: Row): SecurityFacts {
  const a = row.attributes || {};
  return {
    securityId: row.id,
    securityCode: row.entityCode,
    asset: text(a, ATTR.asset) || row.entityName,
    manager: text(a, ATTR.manager) || '',
    tags: {
      cat: text(a, 'OCIO_CATEGORY'),
      ac: text(a, 'OCIO_ASSET_CLASS'),
      st: text(a, 'OCIO_STRATEGY'),
      sub: text(a, 'OCIO_SUB_STRATEGY'),
      rg: text(a, 'OCIO_REGION'),
      ty: text(a, 'OCIO_STRUCTURE_TYPE'),
      det: text(a, 'OCIO_STRUCTURE_DETAIL'),
    },
    investmentType: text(a, 'OCIO_INVESTMENT_TYPE'),
    market: text(a, 'OCIO_MARKET'),
    country: text(a, 'OCIO_COUNTRY_FOCUS'),
    geo: text(a, 'OCIO_GEO_FOCUS'),
    sector: text(a, 'OCIO_SECTOR'),
    fundSize: num(a, ATTR.fundSize),
    firstTime: bool(a, 'OCIO_FIRST_TIME_FUND'),
    relationship: text(a, 'OCIO_RELATIONSHIP'),
    listed: bool(a, 'OCIO_IS_LISTED'),
    fof: bool(a, 'OCIO_IS_FUND_OF_FUNDS'),
    vintage: text(a, 'OCIO_VINTAGE'),
  };
}

function taxValues(rowList: ListRow | null): TaxValue[] {
  return (rowList?.values || [])
    .filter((v) => v.isActive !== false)
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map((v) => ({ code: v.valueCode, label: v.valueLabel, parent: v.parentValueCode ?? null, level: v.level ?? 1 }));
}

/**
 * Split each holding into the lines the book counts: its committed trades on their trade dates,
 * and whatever its amount holds beyond them on the position's own date. A trade dated after the
 * As Of date is left out, as the position's amount on that date does not include it yet.
 */
export function bookLines(holdings: Commitment[], plans: FundingPlan[], asOf: string | null): Commitment[] {
  const byPosition = new Map<string, FundingPlan[]>();
  for (const p of plans) {
    if (!p.positionId || !isTradePlan(p.status) || p.amount == null) continue;
    if (asOf && p.tradeDate && p.tradeDate > asOf) continue;
    byPosition.set(p.positionId, [...(byPosition.get(p.positionId) || []), p]);
  }
  const out: Commitment[] = [];
  for (const h of holdings) {
    const trades = (byPosition.get(h.id) || []).sort((x, y) => (x.tradeDate || '').localeCompare(y.tradeDate || ''));
    const rest = h.amount - trades.reduce((s, t) => s + (t.amount || 0), 0);
    const opened = trades.some((t) => t.direction === 'Buy');
    if (Math.abs(rest) > 0.5) out.push({ ...h, amount: rest, holdingId: h.id, trade: null, isNew: !opened });
    for (const t of trades) {
      out.push({
        ...h,
        id: t.id,
        amount: t.amount || 0,
        date: t.tradeDate || h.date,
        holdingId: h.id,
        trade: t,
        isNew: t.direction === 'Buy',
        contractual: t.contractual, esg: t.esg, strategyReview: t.strategyReview,
      });
    }
  }
  return out.sort((x, y) => y.date.localeCompare(x.date));
}

export function shapeData(d: QueryShape, asOf: string | null = null): OcioData {
  const edges = (e: Edges | undefined) => (e?.edges || []).map((x) => x.node);

  const fundRows = edges(d.funds).filter((r) => text(r.attributes, ATTR.basis) != null);
  const fundIds = new Set(fundRows.map((r) => r.id));
  const funds: Fund[] = fundRows.map((r) => {
    const a = r.attributes || {};
    const parentId = relTo(r, REL.parent, 'parent');
    const inProgram = parentId != null && fundIds.has(parentId);
    return {
      id: r.id,
      code: r.entityCode,
      name: r.entityName,
      templateCode: r.templateCode ?? null,
      kind: inProgram ? 'sleeve' : 'client',
      parentId: inProgram ? parentId : null,
      programUsd: num(a, ATTR.programUsd),
      programN: num(a, ATTR.programN),
      basis: text(a, ATTR.basis) === 'PARENT_LEVEL' ? 'PARENT_LEVEL' : 'PROGRAM',
      annual: num(a, ATTR.annual),
      start: text(a, ATTR.start),
      end: text(a, ATTR.end),
      overrides: {},
      matrix: emptyMatrix(),
      targets: {},
      currency: text(a, ATTR.currency),
      eligible: bool(a, ATTR.eligible) ?? false,
    };
  });
  // Each target record files its values under its fund, hierarchy and level.
  const byId = new Map(funds.map((f) => [f.id, f]));
  for (const r of edges(d.targets)) {
    const fund = byId.get(relTo(r, REL.targetFund, 'child') || '');
    const scope = CODE_SCOPE[text(r.attributes, TARGET.hierarchy) || ''];
    const level = text(r.attributes, TARGET.level);
    if (!fund || !scope || level == null) continue;
    const key = scope === 'program' ? '' : level;
    fund.targets[targetKey(scope, key)] = { id: r.id, name: r.entityName };
    const band = bandOf(r.attributes || {});
    if (scope === 'program') fund.matrix.program = band;
    else if (scope === 'year') { if (band.usd != null) fund.overrides[level] = band.usd; }
    else if (Object.keys(band).length) fund.matrix[scope][level] = band;
  }

  // Clients first, each followed by its sleeves, in name order.
  const ordered: Fund[] = [];
  funds.filter((f) => f.kind === 'client').sort((x, y) => x.name.localeCompare(y.name)).forEach((c) => {
    ordered.push(c);
    funds.filter((s) => s.parentId === c.id).sort((x, y) => x.name.localeCompare(y.name)).forEach((s) => ordered.push(s));
  });

  const securities = new Map(edges(d.securities).map((r) => [r.id, r]));
  const sleeveIds = new Set(funds.filter((f) => f.kind === 'sleeve').map((f) => f.id));
  const holdings: Commitment[] = [];
  for (const r of edges(d.positions)) {
    // A simulated position counts only in its own scenario, never in the book.
    if (bool(r.attributes || {}, ATTR.hypothetical)) continue;
    const sleeveId = relTo(r, REL.positionFund, 'child');
    const amount = num(r.attributes, ATTR.amount);
    if (!sleeveId || !sleeveIds.has(sleeveId) || amount == null) continue;
    const secId = relTo(r, REL.positionSecurity, 'child');
    const sec = secId ? securities.get(secId) : undefined;
    if (!sec) continue;
    const a = r.attributes || {};
    holdings.push({
      ...securityFacts(sec),
      id: r.id,
      code: r.entityCode,
      name: r.entityName,
      sleeveId,
      amount,
      date: text(a, ATTR.tradeDate) || '',
      currency: text(a, 'POSITION_CURRENCY'),
      allocationYear: text(a, ATTR.allocationYear),
      followOn: bool(a, 'OCIO_IS_FOLLOW_ON'),
      contractual: text(a, ATTEST[0].position),
      esg: text(a, ATTEST[1].position),
      strategyReview: text(a, ATTEST[2].position),
      holdingId: r.id,
      trade: null,
      isNew: true,
    });
  }

  const tranchesByDeal = new Map<string, Array<DealTranche & { securityId: string | null }>>();
  for (const r of edges(d.tranches)) {
    const dealId = relTo(r, REL.trancheDeal, 'child');
    if (!dealId) continue;
    const t = { id: r.id, name: r.entityName, hold: num(r.attributes, ATTR.trancheHold) || 0, size: num(r.attributes, 'TRANCHE_SIZE'), rank: num(r.attributes, 'TRANCHE_RANK') || 0, securityId: relTo(r, REL.trancheSecurity, 'child') };
    tranchesByDeal.set(dealId, [...(tranchesByDeal.get(dealId) || []), t]);
  }
  const plansByDeal = new Map<string, FundingPlan[]>();
  for (const r of edges(d.plans)) {
    const dealId = relTo(r, REL.planDeal, 'child');
    const fundId = relTo(r, REL.planFund, 'child');
    if (!dealId || !fundId || !sleeveIds.has(fundId)) continue;
    const a = r.attributes || {};
    const p: FundingPlan = {
      id: r.id, name: r.entityName, fundId, dealId, amount: num(a, ATTR.planAmount), ratio: num(a, ATTR.planRatio), status: text(a, ATTR.planStatus),
      contractual: text(a, ATTEST[0].plan), esg: text(a, ATTEST[1].plan), strategyReview: text(a, ATTEST[2].plan),
      tradeDate: text(a, ATTR.planTradeDate), direction: text(a, ATTR.planDirection), positionId: relTo(r, REL.planPosition, 'child'),
    };
    plansByDeal.set(dealId, [...(plansByDeal.get(dealId) || []), p]);
  }
  const deals: Deal[] = [];
  for (const r of edges(d.deals)) {
    const tranches = (tranchesByDeal.get(r.id) || []).sort((x, y) => x.rank - y.rank);
    const secId = tranches.find((t) => t.securityId)?.securityId;
    const sec = secId ? securities.get(secId) : undefined;
    if (!sec || text(sec.attributes, 'OCIO_CATEGORY') == null) continue;
    const a = r.attributes || {};
    deals.push({
      ...securityFacts(sec),
      id: r.id,
      code: r.entityCode,
      name: r.entityName,
      stage: text(a, ATTR.dealStage),
      close: text(a, ATTR.dealClose),
      description: text(a, 'DEAL_DESCRIPTION'),
      size: num(a, ATTR.dealSize),
      tranches: tranches.map(({ securityId: _s, ...t }) => t),
      plans: plansByDeal.get(r.id) || [],
    });
  }

  const strategy = taxValues(d.strategyList);
  const structure = taxValues(d.structureList);
  const region = taxValues(d.regionList);
  const labels: Record<string, string> = {};
  [...strategy, ...structure, ...region].forEach((v) => { labels[v.code] = v.label; });
  const taxonomy: Taxonomy = { strategy, structure, region, labels };
  const stages: StageDef[] = taxValues(d.stageList).map((v) => ({ code: v.code, label: v.label }));
  deals.sort((x, y) => (x.close || '').localeCompare(y.close || ''));
  const commitments = bookLines(holdings, [...plansByDeal.values()].flat(), asOf);
  return { funds: ordered, holdings, commitments, deals, taxonomy, stages };
}

export async function loadOcio(host: SurfaceHost): Promise<{ data: OcioData | null; error: string | null }> {
  const variables = { asOfDate: host.asOfDate, knowledgeDate: knowledgeArg(host.knowledgeDate) };
  const merged: Partial<QueryShape> = {};
  for (const document of OCIO_QUERIES) {
    let result = await host.query<Partial<QueryShape>>(document, variables, 'network-only');
    // A busy database can run one statement out of time. Once more, on its own, usually goes through.
    if (result.error && /timeout/i.test(result.error.message)) result = await host.query<Partial<QueryShape>>(document, variables, 'network-only');
    if (result.error) return { data: null, error: result.error.message };
    if (!result.data) return { data: null, error: 'No data came back.' };
    Object.assign(merged, result.data);
  }
  return { data: shapeData(merged as QueryShape, host.asOfDate), error: null };
}

// ---------- writes ----------

const OVERRIDE = `mutation OcioOverride($input: ManualOverrideInput!) {
  submitManualOverride(input: $input) { success errors { message } }
}`;

/** Store one attribute as a manual entry, effective from the user's As Of date. */
export async function writeAttribute(host: SurfaceHost, entityId: string, attributeCode: string, value: string, reason: string, validFrom?: string): Promise<string | null> {
  const r = await host.mutate<{ submitManualOverride: { success: boolean; errors: Array<{ message: string }> } }>(OVERRIDE, {
    input: { entityId, attributeCode, value, validFrom: validFrom || host.asOfDate, overrideReason: reason },
  });
  if (r.error) return r.error.message;
  const out = r.data?.submitManualOverride;
  if (!out?.success) return out?.errors?.[0]?.message || 'The change was not saved.';
  return null;
}

// ---------- targets: one value at a time ----------

const LINEAGE = `query OcioValueSources($entityId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
  fieldLineage(entityId: $entityId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { attributeCode competingValues { source value } }
}`;
const SOURCE = `query OcioSource($code: String) { dataSource(code: $code) { id } }`;
const DELETE_VALUE = `mutation OcioClearValue($input: DeleteCompetingSourceInput!) {
  deleteCompetingSource(input: $input) { success errors { message } }
}`;
const CREATE_TARGET = `mutation OcioAddTarget($input: CreateEntityInput!) {
  createEntity(input: $input) { entity { id } errors { message } }
}`;

const sourceIds = new Map<string, string>();

/**
 * Take a value away: end it, from the As Of date, for every source that holds one. The
 * platform has no empty manual entry, so removing a target removes its source values, and
 * the history before that date stays.
 */
/** Every source holding a value for each attribute of a record, at the user's dates. */
export async function valueSources(host: SurfaceHost, entityId: string): Promise<{ byAttribute: Map<string, Array<{ source: string; value: string }>>; error: string | null }> {
  const lineage = await host.query<{ fieldLineage: Array<{ attributeCode: string; competingValues: Array<{ source: string; value: string | null }> }> }>(
    LINEAGE, { entityId, asOfDate: host.asOfDate, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  const byAttribute = new Map<string, Array<{ source: string; value: string }>>();
  for (const f of lineage.data?.fieldLineage || []) {
    byAttribute.set(f.attributeCode, f.competingValues.filter((v): v is { source: string; value: string } => v.value != null && v.value !== ''));
  }
  return { byAttribute, error: lineage.error?.message || null };
}

export async function clearAttribute(host: SurfaceHost, entityId: string, attributeCode: string): Promise<string | null> {
  const lineage = await valueSources(host, entityId);
  if (lineage.error) return lineage.error;
  const held = lineage.byAttribute.get(attributeCode) || [];
  for (const code of new Set(held.map((v) => v.source))) {
    let sourceId = sourceIds.get(code);
    if (!sourceId) {
      const found = await host.query<{ dataSource: { id: string } | null }>(SOURCE, { code });
      sourceId = found.data?.dataSource?.id;
      if (!sourceId) return found.error?.message || `The source ${code} is not registered.`;
      sourceIds.set(code, sourceId);
    }
    const r = await host.mutate<{ deleteCompetingSource: { success: boolean; errors: Array<{ message: string }> } }>(DELETE_VALUE, {
      input: { entityId, attributeCode, sourceId, asOfDate: host.asOfDate },
    });
    const failed = r.error?.message || (!r.data?.deleteCompetingSource.success ? r.data?.deleteCompetingSource.errors?.[0]?.message || 'The value was not cleared.' : null);
    if (failed) return failed;
  }
  return null;
}

/** One value that differs between what a fund has and what it should have. Null takes the value away. */
export interface TargetChange {
  scope: TargetScope;
  /** The level within the hierarchy; '' for the total program; the year for a deployment year. */
  level: string;
  field: keyof Band;
  value: number | null;
}

/** The values to write to move a fund's targets from one state to another. Nothing else is touched. */
export function targetChanges(from: Pick<Fund, 'matrix' | 'overrides'>, to: Pick<Fund, 'matrix' | 'overrides'>): TargetChange[] {
  const out: TargetChange[] = [];
  const bands = (scope: TargetScope, a: Record<string, Band>, b: Record<string, Band>) => {
    for (const level of new Set([...Object.keys(a), ...Object.keys(b)])) {
      for (const field of BAND_FIELDS) {
        const before = a[level]?.[field] ?? null;
        const after = b[level]?.[field] ?? null;
        if (before !== after) out.push({ scope, level, field, value: after });
      }
    }
  };
  bands('program', { '': from.matrix.program }, { '': to.matrix.program });
  for (const lens of LENSES as Lens[]) bands(lens, from.matrix[lens], to.matrix[lens]);
  const years = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([year, usd]) => [year, { usd } as Band]));
  bands('year', years(from.overrides), years(to.overrides));
  return out;
}

export interface TargetSave {
  /** Records made for levels that had none, by targetKey. */
  created: Fund['targets'];
  error: string | null;
}

/**
 * Store a set of target changes: each value is written to its own attribute on the level's
 * allocation target record, as a manual entry effective from the user's As Of date. A level
 * with no record gets one first, linked to its fund. Levels are saved a few at a time.
 */
export async function saveTargets(
  host: SurfaceHost,
  fund: Fund,
  changes: TargetChange[],
  reason: string,
  nameOf: (scope: TargetScope, level: string) => string,
): Promise<TargetSave> {
  const created: Fund['targets'] = {};
  const groups = new Map<string, TargetChange[]>();
  for (const c of changes) groups.set(targetKey(c.scope, c.level), [...(groups.get(targetKey(c.scope, c.level)) || []), c]);
  const queue = [...groups.entries()];
  const problems: string[] = [];
  const note = reason.slice(0, 900);

  const saveLevel = async (key: string, list: TargetChange[]) => {
    const { scope, level } = list[0];
    let id: string | undefined = fund.targets[key]?.id;
    if (!id) {
      if (list.every((c) => c.value == null)) return;
      const name = `${fund.name} · ${nameOf(scope, level)}`.slice(0, 240);
      const made = await host.mutate<{ createEntity: { entity: { id: string } | null; errors: Array<{ message: string }> } }>(CREATE_TARGET, {
        input: {
          entityCode: `${fund.code}-T-${SCOPE_CODE[scope]}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase().slice(0, 100),
          entityName: name,
          domainCode: TARGET.domain,
          templateCode: TARGET.template,
          description: `Allocation target of ${fund.name}.`,
          attributes: {},
          childRelationships: [{ parentEntityId: fund.id, childEntityId: fund.id, relationshipType: 'Target of fund', relationshipCode: REL.targetFund, isPrimary: true, validFrom: host.asOfDate }],
        },
      });
      id = made.data?.createEntity.entity?.id ?? undefined;
      const failed = made.error?.message || made.data?.createEntity.errors?.[0]?.message;
      if (!id || failed) { problems.push(`${name}: ${failed || 'the target record was not created'}`); return; }
      created[key] = { id, name };
      const recordId: string = id;
      for (const [code, value] of [[TARGET.hierarchy, SCOPE_CODE[scope]], [TARGET.level, scope === 'program' ? PROGRAM_LEVEL : level]] as const) {
        const error = await writeAttribute(host, recordId, code, value, note);
        if (error) { problems.push(`${name}: ${error}`); return; }
      }
    }
    const target: string = id;
    for (const c of list) {
      const attr = TARGET_ATTR[c.field];
      const error = c.value == null ? await clearAttribute(host, target, attr.code) : await writeAttribute(host, target, attr.code, String(c.value), note);
      if (error) problems.push(`${attr.name}: ${error}`);
    }
  };

  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await saveLevel(next[0], next[1]);
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { created, error: problems.length ? problems.slice(0, 4).join('; ') : null };
}

const CREATE = `mutation OcioAddSleeve($input: CreateEntityInput!) {
  createEntity(input: $input) { entity { id } errors { message } }
}`;

export interface NewSleeve {
  name: string;
  programUsd: number;
  programN: number | null;
  start: string;
  annual: number | null;
  basis: Fund['basis'];
}

/**
 * Add a mandate sleeve under a client: a FUND record of the client's own template, linked to
 * it, then its program and pacing written as manual entries so each has a source and a
 * history. It starts with no targets. Returns the new record's id, or what went wrong.
 */
export async function createSleeve(host: SurfaceHost, client: Fund, sleeve: NewSleeve): Promise<{ id: string | null; error: string | null }> {
  const slug = sleeve.name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'SLEEVE';
  const created = await host.mutate<{ createEntity: { entity: { id: string } | null; errors: Array<{ message: string }> } }>(CREATE, {
    input: {
      entityCode: `${client.code}-${slug}-${Date.now().toString(36).toUpperCase()}`,
      entityName: sleeve.name,
      domainCode: 'FUND',
      templateCode: client.templateCode || undefined,
      description: `Mandate sleeve of ${client.name}.`,
      attributes: {},
      parentRelationships: [{ parentEntityId: client.id, childEntityId: client.id, relationshipType: 'Parent fund', relationshipCode: REL.parent, isPrimary: true, validFrom: sleeve.start }],
    },
  });
  const id = created.data?.createEntity.entity?.id ?? null;
  const failed = created.error?.message || created.data?.createEntity.errors?.[0]?.message;
  if (!id || failed) return { id: null, error: failed || 'The sleeve was not created.' };
  const values: Array<[string, string | null]> = [
    [ATTR.programUsd, String(sleeve.programUsd)],
    [ATTR.programN, sleeve.programN != null ? String(sleeve.programN) : null],
    [ATTR.start, sleeve.start],
    [ATTR.annual, sleeve.annual != null ? String(sleeve.annual) : null],
    [ATTR.basis, sleeve.basis],
  ];
  const problems: string[] = [];
  for (const [code, value] of values) {
    if (value == null) continue;
    const error = await writeAttribute(host, id, code, value, `OCIO: new mandate sleeve under ${client.name}`.slice(0, 900), sleeve.start);
    if (error) problems.push(`${code}: ${error}`);
  }
  return { id, error: problems.length ? `The sleeve was created, but some values were not saved. ${problems.join('; ')}` : null };
}

// ---------- funding plans: a sleeve's pending commitment to a deal ----------

const CREATE_PLAN = `mutation OcioStagePlan($input: CreateEntityInput!) {
  createEntity(input: $input) { entity { id } errors { message } }
}`;

/**
 * Make a draft funding plan for one sleeve and one deal: the pending commitment the
 * attestations and the agreement hang on. Nothing is booked until it is approved.
 */
export async function createPlan(
  host: SurfaceHost,
  deal: Pick<Deal, 'id' | 'code' | 'name'>,
  fund: Pick<Fund, 'id' | 'code' | 'name'>,
  values: Record<string, string>,
): Promise<{ id: string | null; error: string | null }> {
  const r = await host.mutate<{ createEntity: { entity: { id: string } | null; errors: Array<{ message: string }> } }>(CREATE_PLAN, {
    input: {
      entityCode: `OCIO-PLAN-${deal.code}-${fund.code}-${Date.now().toString(36)}`.toUpperCase(),
      entityName: `${deal.name} · ${fund.name}`,
      domainCode: 'DEAL_FUNDING_PLAN',
      templateCode: 'DEAL_FUNDING_PLAN_STANDARD',
      description: 'Proposed OCIO allocation, pending review.',
      attributes: { [ATTR.planStatus]: 'DRAFT', ...values },
      childRelationships: [
        { parentEntityId: deal.id, childEntityId: deal.id, relationshipType: 'Funding plan for deal', relationshipCode: REL.planDeal, isPrimary: true, validFrom: host.asOfDate },
        { parentEntityId: fund.id, childEntityId: fund.id, relationshipType: 'Funding plan for fund', relationshipCode: REL.planFund, isPrimary: true, validFrom: host.asOfDate },
      ],
    },
  });
  const id = r.data?.createEntity.entity?.id ?? null;
  const failed = r.error?.message || r.data?.createEntity.errors?.[0]?.message;
  return { id, error: id && !failed ? null : failed || 'The funding plan was not created.' };
}

// ---------- agreements: the LPA or co-invest agreement behind a deal ----------

export interface AgreementLink { entityId: string; entityName: string; role: string }
export interface Agreement {
  id: string;
  title: string;
  typeName: string;
  fileName: string;
  documentDate: string | null;
  status: string;
  entities: AgreementLink[];
}

/** What a document is to the record it is linked to. Free text on the link; AGREEMENT for these. */
export const AGREEMENT_ROLE = 'AGREEMENT';

const DOC_FIELDS = 'id title typeName fileName documentDate status entities { entityId entityName role }';
const DOCS_FOR = `query OcioAgreements($entityId: ID, $first: Int) { documents(entityId: $entityId, first: $first) { ${DOC_FIELDS} } }`;
const UPDATE_DOC = `mutation OcioLinkAgreement($input: UpdateDocumentInput!) { updateDocument(input: $input) { document { ${DOC_FIELDS} } errors { message } } }`;

/** The documents linked to each record asked for, by record. One request per record. */
export async function loadAgreements(host: SurfaceHost, entityIds: string[]): Promise<{ byEntity: Record<string, Agreement[]>; error: string | null }> {
  const byEntity: Record<string, Agreement[]> = {};
  let error: string | null = null;
  await Promise.all(entityIds.map(async (entityId) => {
    const r = await host.query<{ documents: Agreement[] }>(DOCS_FOR, { entityId, first: 50 }, 'network-only');
    if (r.error) error = r.error.message;
    byEntity[entityId] = r.data?.documents || [];
  }));
  return { byEntity, error };
}

/** Documents a person can pick to link: the most recent first. */
export async function loadDocuments(host: SurfaceHost): Promise<{ list: Agreement[]; error: string | null }> {
  const r = await host.query<{ documents: Agreement[] }>(DOCS_FOR, { entityId: null, first: 200 }, 'network-only');
  return { list: r.data?.documents || [], error: r.error?.message || null };
}

/**
 * Link a document to a record, or unlink it. The API replaces a document's links as a set, so
 * the links it already has are sent back with the change.
 */
export async function setAgreementLink(host: SurfaceHost, doc: Agreement, entityId: string, linked: boolean): Promise<{ doc: Agreement | null; error: string | null }> {
  const others = doc.entities.filter((e) => e.entityId !== entityId).map((e) => ({ entityId: e.entityId, role: e.role }));
  const entities = linked ? [...others, { entityId, role: AGREEMENT_ROLE }] : others;
  const r = await host.mutate<{ updateDocument: { document: Agreement | null; errors: Array<{ message: string }> } }>(UPDATE_DOC, { input: { id: doc.id, entities } });
  const failed = r.error?.message || r.data?.updateDocument.errors?.[0]?.message;
  return { doc: r.data?.updateDocument.document ?? null, error: failed || null };
}

/** Set one attestation on a position or a plan, or clear it when the value is empty. */
export async function saveAttestation(host: SurfaceHost, entityId: string, attributeCode: string, value: string, reason: string): Promise<string | null> {
  return value ? writeAttribute(host, entityId, attributeCode, value, reason.slice(0, 900)) : clearAttribute(host, entityId, attributeCode);
}
