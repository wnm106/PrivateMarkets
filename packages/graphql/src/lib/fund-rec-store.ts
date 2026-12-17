/**
 * Read the entities a fund close needs and hand them to the reconciliation engine.
 * One fund and one period at a time, or every fund on the close board.
 */

import { currentStage, recStages, type RecStage, type StageKey } from './rec-stages';
import { summarizeBreaks } from './nav-breaks';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  asOfDate, flag, knowledgeInstant, links, loadEntities, numeric, read, text, valuesFor,
  type Def, type ValueRow,
} from './fund-surface';
import {
  buildReview, cashflowBucket, FINDING_PREFIX, parseCitations, periodEndOnOrBefore, priorPeriodEnd,
  type CapitalModel, type FlowBucket, type Frequency, type MgmtFeeBasis, type PerfFeeBasis, type RecBind, type RecDisposition, type RecFill, type RecInput, type RecSuggestion,
  type RecLine, type RecPosition, type RecReview, type RecRoll, type RecTxn, type RecSourceCheck, type StepState,
} from './fund-rec';
import {
  FUND_ADMIN_SOURCE, INTERNAL_SOURCE, MANUAL_SOURCE, loadNavLineAttributes, readSourceAmounts, sourceAmount, sourceKey, sourceText,
  type SourceValue,
} from './nav-statement-lines';
import { certificationAt } from './certification-store';
import { parsePricing, TERM_ATTRIBUTES } from './cashflow-engine';
import { loadSecurityTermRecords } from './cashflow-engine-store';
import type { IncomePosition } from './income-check';

/** The certification process a NAV close is certified under (golden_master.certification_processes). */
export const CLOSE_PROCESS = 'FUND_CLOSE';

/** The prior period's certification a close compares against: the one in force at the close's knowledge instant. */
export interface PriorCertification {
  id: string;
  version: number;
  periodEnd: string | null;
  knowledgeAt: string;
  certifiedAt: string;
}
import { loadNavPack } from './nav-pack-store';
import type { PackActivity, PackHolding } from './nav-pack';

const CODES = [
  'FUND_STRATEGY', 'FUND_TOTAL_COMMITMENTS', 'FUND_NET_IRR', 'FUND_CLOSE_FREQUENCY', 'FUND_CLOSE_LAG_DAYS',
  'FUND_MGMT_FEE_RATE_PCT', 'FUND_PREF_RETURN_PCT', 'FUND_CARRY_PCT', 'FUND_CATCH_UP_PCT',
  'FUND_CAPITAL_MODEL', 'FUND_MGMT_FEE_BASIS', 'FUND_PERF_FEE_BASIS',
  'FUND_MGMT_FEE_STEPDOWN_DATE', 'FUND_MGMT_FEE_STEPDOWN_RATE_PCT', 'FUND_MGMT_FEE_STEPDOWN_BASIS',
  'STATEMENT_PERIOD_END', 'STATEMENT_PERIOD_LABEL', 'STATEMENT_TOLERANCE_PCT', 'STATEMENT_CERTIFIED', 'STATEMENT_RECEIVED_DATE',
  'STATEMENT_COMPARATIVE_DATE', 'STATEMENT_SOURCE_CHECKS',
  'POSITION_STRATEGY', 'MARKET_VALUE', 'METRIC_DATE', 'ACCRUED_CASH_INTEREST_AMOUNT', 'UNREALIZED_GAIN_LOSS', 'POSITION_MARK', 'POSITION_AGENT_MARK',
  'ACTIVITY_DATE', 'ACTIVITY_KIND', 'ACTIVITY_AMOUNT', 'ACTIVITY_STATUS', 'ACTIVITY_OUTSTANDING',
  'POSITION_CURRENCY', 'COST_BASIS', 'FUNDED_PAR_AMOUNT', 'POSITION_COUPON', 'IS_NON_ACCRUAL', 'FUND_INCOME_TOLERANCE_PCT', 'FUND_REC_MATERIALITY_BPS',
  'EVIDENCE_KIND', 'EVIDENCE_DATE', 'EVIDENCE_AMOUNT',
  'FACILITY_COMMITMENT', 'FACILITY_SPREAD_BPS', 'FACILITY_UNUSED_FEE_BPS', 'FACILITY_BENCHMARK',
  'CLOSE_PERIOD_END', 'CLOSE_SIGNOFF', 'CLOSE_CERTIFIED_AT', 'CLOSE_CERTIFIED_BY', 'CLOSE_CERTIFIED_NAV',
  'CLOSE_REC_NOTES', 'CLOSE_REC_OUTCOME', 'CLOSE_SUBMITTED_BY', 'CLOSE_SUBMITTED_AT',
  'FUND_CONTROLLER', 'FUND_NAV_APPROVER', 'FUND_CLOSE_TWO_PERSON',
  'DISPOSITION_TITLE', 'DISPOSITION_AMOUNT', 'DISPOSITION_COVERS', 'DISPOSITION_EVIDENCE',
  'DISPOSITION_ITEM', 'DISPOSITION_DECISION', 'DISPOSITION_NOTE', 'DISPOSITION_EFFECT',
  'DISPOSITION_SUGGESTED', 'DISPOSITION_SUGGESTED_NOTE', 'DISPOSITION_SUGGESTED_WHY', 'DISPOSITION_SUGGESTED_CONFIDENCE', 'DISPOSITION_SUGGESTED_BY',
  'CASHFLOW_DATE', 'CASHFLOW_TYPE', 'AMOUNT',
  'ROLL_PURCHASES', 'ROLL_REPAYMENTS', 'ROLL_SALES', 'ROLL_PIK', 'ROLL_AMORTIZATION',
  'ROLL_UNREALIZED_CHANGE', 'ROLL_REALIZED_GAIN', 'ROLL_END_FV',
  'ROLL_INTEREST_EARNED', 'ROLL_FEE_INCOME', 'ROLL_END_ACCRUED', 'ROLL_OUR_ACCRUED',
] as const;

const POSITION_STRATEGY: Record<string, string> = {
  SENIOR_SECURED: 'Senior secured', UNITRANCHE: 'Unitranche', MEZZANINE: 'Mezzanine', ASSET_BASED: 'Asset-based',
};
const FUND_STRATEGY: Record<string, string> = {
  DIRECT_LENDING: 'Direct lending', OPPORTUNISTIC_CREDIT: 'Opportunistic credit',
  ASSET_BASED_FINANCE: 'Asset-based finance', SPECIAL_SITUATIONS: 'Special situations',
};
const SIGNOFF: Record<string, StepState> = {
  NOT_STARTED: 'Not started', IN_PROGRESS: 'In progress', BLOCKED: 'Blocked', DONE: 'Done',
};

class Facts {
  private values = new Map<string, ValueRow>();
  constructor(
    private supabase: SupabaseClient,
    private defs: Map<string, Def>,
    private asOf: string,
    private knowledge: string,
  ) {}

  static async open(supabase: SupabaseClient, asOf: string, knowledge: string): Promise<Facts> {
    const { data, error } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', [...CODES]);
    if (error) throw new Error(error.message);
    const defs = new Map<string, Def>();
    for (const row of data || []) defs.set(row.attribute_code, { id: row.id, code: row.attribute_code });
    return new Facts(supabase, defs, asOf, knowledge);
  }

  async load(ids: string[]): Promise<void> {
    const fresh = [...new Set(ids)];
    if (!fresh.length) return;
    const loaded = await valuesFor(this.supabase, fresh, this.defs, this.asOf, this.knowledge);
    for (const [key, row] of loaded) this.values.set(key, row);
  }

  /** Values in force at another valid date and knowledge time. Does not replace the current read. */
  snapshot(ids: string[], asOf: string, knowledge: string): Promise<Map<string, ValueRow>> {
    return valuesFor(this.supabase, [...new Set(ids)], this.defs, asOf, knowledge);
  }

  current(): Map<string, ValueRow> {
    return this.values;
  }

  private row(id: string, code: string) { return read(this.values, id, this.defs.get(code)); }
  attributeId(code: string): string | null { return this.defs.get(code)?.id ?? null; }
  num(id: string, code: string) { return numeric(this.row(id, code)); }
  window(map: Map<string, ValueRow>, id: string, code: string): { value: number | null; validFrom?: string | null; validTo?: string | null } | null {
    const row = read(map, id, this.defs.get(code));
    if (!row) return null;
    return { value: numeric(row), validFrom: row.valid_from, validTo: row.valid_to };
  }
  str(id: string, code: string) { return text(this.row(id, code)); }
  /** Text of a value in another read, such as one taken at the period end. */
  strIn(map: Map<string, ValueRow>, id: string, code: string) { return text(read(map, id, this.defs.get(code))); }
  bool(id: string, code: string) { return flag(this.row(id, code)); }
}

type Named = { id: string; entity_code: string; entity_name: string };

/** The reconciliation notes kept on a close, and the position the reconciliation was in when they were saved. */
export interface CloseNotes {
  notes: string;
  outcome: string;
}

export interface FundRecLoad {
  input: RecInput;
  priorOpen: boolean;
  periods: string[];
  closeNotes: CloseNotes | null;
  priorCertification: PriorCertification | null;
}

/** The report checks kept on a statement: { total, ties, checks: [...] }. Null when there are none or the text is not that. */
export function parseSourceChecks(value: string): { total: number; ties: number; checks: RecSourceCheck[] } | null {
  if (!value.trim()) return null;
  try {
    const parsed = JSON.parse(value) as { total?: unknown; ties?: unknown; checks?: unknown };
    const checks = Array.isArray(parsed.checks) ? parsed.checks : [];
    const amount = (input: unknown) => (input == null || input === '' || !Number.isFinite(Number(input)) ? null : Number(input));
    return {
      total: Number(parsed.total) || checks.length,
      ties: Number(parsed.ties) || 0,
      checks: checks.map((raw) => {
        const item = (raw || {}) as Record<string, unknown>;
        const result = item.result === 'Ties' || item.result === 'Break' ? item.result : 'Missing';
        return { label: String(item.label || ''), where: String(item.where || ''), reported: amount(item.reported), computed: amount(item.computed), difference: amount(item.difference), result };
      }),
    };
  } catch {
    return null;
  }
}

function dateOnly(value: string): string {
  const match = value.match(/\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : '';
}

const fillNumber = (value: number | string | null | undefined): number | null => {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/** Display names of the people who wrote values, by user id. */
async function personNames(supabase: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const { data } = await supabase.schema('tenancy').from('profiles').select('id, display_name').in('id', unique);
  return new Map((data || []).map((row: { id: string; display_name: string | null }) => [row.id, row.display_name || 'A person']));
}

async function funds(supabase: SupabaseClient): Promise<Named[]> {
  const { data, error } = await supabase
    .from('master_entities')
    .select('id, entity_code, entity_name')
    .eq('domain_code', 'FUND')
    .eq('is_active', true);
  if (error) throw new Error(error.message);
  return ((data || []) as Named[]).sort((left, right) => left.entity_name.localeCompare(right.entity_name));
}

/** The periods a fund can close, newest first, ending at the one now closing. */
function recentPeriods(frequency: Frequency, current: string, count = 8): string[] {
  const out = [current];
  while (out.length < count) out.push(priorPeriodEnd(frequency, out[out.length - 1]));
  return out;
}

export async function loadFundRecInput(
  supabase: SupabaseClient,
  fund: Named,
  periodEndInput: string | null | undefined,
  todayInput: unknown,
  knowledgeInput: unknown,
  driftThresholdPct: number,
  shared?: Facts,
): Promise<FundRecLoad | null> {
  const today = asOfDate(todayInput);
  const knowledge = knowledgeInstant(knowledgeInput);
  const facts = shared ?? await Facts.open(supabase, today, knowledge);
  await facts.load([fund.id]);
  const frequencyCode = facts.str(fund.id, 'FUND_CLOSE_FREQUENCY');
  if (frequencyCode !== 'MONTHLY' && frequencyCode !== 'QUARTERLY') return null;
  const frequency: Frequency = frequencyCode;
  const lagDays = facts.num(fund.id, 'FUND_CLOSE_LAG_DAYS') ?? 37;
  const periodEnd = periodEndInput ? periodEndInput.slice(0, 10) : periodEndOnOrBefore(frequency, today);
  const tie = [today, knowledge] as const;

  const [statementRels, closeRels, evidenceRels, activityRels, positionRels, facilityRels] = await Promise.all([
    links(supabase, 'STATEMENT_FUND', 'child_entity_id', [fund.id], ...tie),
    links(supabase, 'CLOSE_FUND', 'child_entity_id', [fund.id], ...tie),
    links(supabase, 'EVIDENCE_FUND', 'child_entity_id', [fund.id], ...tie),
    links(supabase, 'ACTIVITY_FUND', 'child_entity_id', [fund.id], ...tie),
    links(supabase, 'POSITION_FUND', 'child_entity_id', [fund.id], ...tie),
    links(supabase, 'FACILITY_FUND', 'child_entity_id', [fund.id], ...tie),
  ]);
  const statementIds = statementRels.map((row) => row.parent_entity_id);
  const closeIds = closeRels.map((row) => row.parent_entity_id);
  const evidenceIds = evidenceRels.map((row) => row.parent_entity_id);
  const activityIds = activityRels.map((row) => row.parent_entity_id);
  const positionIds = positionRels.map((row) => row.parent_entity_id);
  const facilityIds = facilityRels.map((row) => row.parent_entity_id);
  await facts.load([...statementIds, ...closeIds, ...evidenceIds, ...activityIds, ...positionIds, ...facilityIds]);
  const facilityEntity = facilityIds.length === 1 ? (await loadEntities(supabase, facilityIds))[0] ?? null : null;

  const statementFor = (end: string) => statementIds.find((id) => dateOnly(facts.str(id, 'STATEMENT_PERIOD_END')) === end) ?? null;
  /* One statement holds every period as validity windows. A selected period that has no statement of its own is that statement read at the period's as-of. */
  const datedStatements = statementIds
    .map((id) => ({ id, end: dateOnly(facts.str(id, 'STATEMENT_PERIOD_END')) }))
    .filter((row) => row.end)
    .sort((left, right) => left.end.localeCompare(right.end));
  const statementId = statementFor(periodEnd)
    ?? [...datedStatements].reverse().find((row) => row.end >= periodEnd)?.id
    ?? datedStatements[datedStatements.length - 1]?.id
    ?? null;
  const statementPeriod = statementId ? dateOnly(facts.str(statementId, 'STATEMENT_PERIOD_END')) : '';
  /* What the statement says as of its own period end: the date its prior column is at, and the checks the report made of itself. */
  const atPeriodEnd = statementId ? await facts.snapshot([statementId], periodEnd, knowledge) : new Map<string, ValueRow>();
  const comparative = statementId ? dateOnly(facts.strIn(atPeriodEnd, statementId, 'STATEMENT_COMPARATIVE_DATE')) : '';
  const previous = comparative && comparative < periodEnd ? comparative : priorPeriodEnd(frequency, periodEnd);
  const sourceChecks = statementId ? parseSourceChecks(facts.strIn(atPeriodEnd, statementId, 'STATEMENT_SOURCE_CHECKS')) : null;
  const priorStatementId = statementFor(previous);
  const closeFor = (end: string) => closeIds.find((id) => dateOnly(facts.str(id, 'CLOSE_PERIOD_END')) === end) ?? null;
  const closeId = closeFor(periodEnd);

  /* Lines are attributes of the statement. Each amount is the source in force at the period as-of. The prior amount is the same source at the previous period end. */
  const lineAttributes = await loadNavLineAttributes(supabase);
  const [evidenceEntities, activityEntities, closeEntities, statementEntities] = await Promise.all([
    loadEntities(supabase, evidenceIds),
    loadEntities(supabase, activityIds),
    loadEntities(supabase, closeIds),
    loadEntities(supabase, statementIds),
  ]);
  const evidenceName = new Map(evidenceEntities.map((entity) => [entity.id, entity.entity_name]));
  const activityName = new Map(activityEntities.map((entity) => [entity.id, entity.entity_name]));
  const closeName = new Map(closeEntities.map((entity) => [entity.id, entity.entity_name]));
  const statementName = new Map(statementEntities.map((entity) => [entity.id, entity.entity_name]));
  const certifiedAt = closeId ? dateOnly(facts.str(closeId, 'CLOSE_CERTIFIED_AT')) : '';
  const priorCloseId = closeFor(previous);
  const priorCertifiedAt = priorCloseId ? dateOnly(facts.str(priorCloseId, 'CLOSE_CERTIFIED_AT')) : '';
  // Compare with the prior period as certified: the exact instant of the
  // certification in force at this read's knowledge, so a re-certification of
  // the prior period is picked up by an open close but never changes one
  // already certified. A close certified before certifications were recorded
  // falls back to the end of its certified day.
  const priorCertification = priorCloseId
    ? await certificationAt(supabase, CLOSE_PROCESS, priorCloseId, previous, knowledge).catch(() => null)
    : null;
  const priorKnowledge = priorCertification
    ? priorCertification.knowledgeAt
    : priorCertifiedAt ? knowledgeInstant(priorCertifiedAt) : knowledge;
  const lineIds = lineAttributes.map((line) => line.attributeId);
  const [currentLines, priorLines] = statementId
    ? await Promise.all([
      readSourceAmounts(supabase, [statementId], lineIds, [FUND_ADMIN_SOURCE, INTERNAL_SOURCE], periodEnd, knowledge),
      readSourceAmounts(supabase, [statementId], lineIds, [FUND_ADMIN_SOURCE, INTERNAL_SOURCE], previous, knowledge),
    ])
    : [new Map(), new Map()];
  const lines: RecLine[] = statementId ? lineAttributes.map((line) => ({
    id: line.code,
    entityId: statementId,
    code: line.code,
    statement: line.section,
    role: line.role,
    label: line.name,
    indent: line.indent,
    order: line.order,
    admin: sourceAmount(currentLines, statementId, line.attributeId, FUND_ADMIN_SOURCE),
    shadow: sourceAmount(currentLines, statementId, line.attributeId, INTERNAL_SOURCE),
    prior: sourceAmount(priorLines, statementId, line.attributeId, FUND_ADMIN_SOURCE),
    unit: line.unit,
  })) : [];
  const BOOK_SOURCE = INTERNAL_SOURCE;
  const positionCodes = ['MARKET_VALUE', 'ACCRUED_CASH_INTEREST_AMOUNT', 'UNREALIZED_GAIN_LOSS', 'POSITION_MARK', 'POSITION_AGENT_MARK', 'POSITION_STRATEGY', 'METRIC_DATE', 'POSITION_CURRENCY', 'COST_BASIS', 'FUNDED_PAR_AMOUNT', 'POSITION_COUPON'] as const;
  const positionAttrIds = positionCodes.map((code) => facts.attributeId(code)).filter((id): id is string => Boolean(id));
  const [positionNow, positionThen] = positionIds.length && positionAttrIds.length
    ? await Promise.all([
      // Hand-entered values (Manual Entry) are read as a source of their own, at the same As Of and Known.
      readSourceAmounts(supabase, positionIds, positionAttrIds, [FUND_ADMIN_SOURCE, INTERNAL_SOURCE, MANUAL_SOURCE], periodEnd, knowledge),
      readSourceAmounts(supabase, positionIds, positionAttrIds, [FUND_ADMIN_SOURCE, INTERNAL_SOURCE], previous, knowledge),
    ])
    : [new Map(), new Map()];
  // Fee and waterfall terms entered by hand on the fund.
  const termCodes = ['FUND_MGMT_FEE_RATE_PCT', 'FUND_TOTAL_COMMITMENTS', 'FUND_PREF_RETURN_PCT', 'FUND_CARRY_PCT'] as const;
  const termAttrIds = termCodes.map((code) => facts.attributeId(code)).filter((id): id is string => Boolean(id));
  const fundManual = termAttrIds.length
    ? await readSourceAmounts(supabase, [fund.id], termAttrIds, [MANUAL_SOURCE], periodEnd, knowledge)
    : new Map<string, SourceValue>();
  const enteredBy = await personNames(supabase, [...positionNow.values(), ...fundManual.values()]
    .filter((row) => row.created_by).map((row) => String(row.created_by)));
  const fillOf = (
    rows: Map<string, SourceValue>, entityId: string, entityName: string, code: string, label: string, fileSource: string | null,
  ): RecFill | null => {
    const attributeId = facts.attributeId(code);
    if (!attributeId) return null;
    const row = rows.get(sourceKey(entityId, attributeId, MANUAL_SOURCE));
    if (!row) return null;
    const value = row.golden_value_numeric != null ? Number(row.golden_value_numeric) : (row.golden_value ?? '');
    return {
      valueId: row.id ?? null,
      entityId,
      entityName,
      code,
      label,
      value,
      validFrom: row.valid_from ? String(row.valid_from).slice(0, 10) : null,
      enteredBy: row.created_by ? enteredBy.get(String(row.created_by)) ?? null : null,
      enteredAt: row.system_from ?? null,
      reason: row.override_reason ?? null,
      replacedBy: fileSource ? sourceAmount(rows, entityId, attributeId, fileSource) : null,
    };
  };
  const termLabels: Record<(typeof termCodes)[number], string> = {
    FUND_MGMT_FEE_RATE_PCT: 'Management fee rate', FUND_TOTAL_COMMITMENTS: 'Total commitments',
    FUND_PREF_RETURN_PCT: 'Preferred return', FUND_CARRY_PCT: 'Carried interest',
  };
  const termFills = termCodes
    .map((code) => fillOf(fundManual, fund.id, fund.entity_name, code, termLabels[code], null))
    .filter((fill): fill is RecFill => Boolean(fill));
  const booked = (rows: Map<string, SourceValue>, entityId: string, code: (typeof positionCodes)[number]) => {
    const attributeId = facts.attributeId(code);
    if (!attributeId) return { amount: null as number | null, source: null as string | null };
    for (const source of [BOOK_SOURCE]) {
      const amount = sourceAmount(rows, entityId, attributeId, source);
      if (amount != null) return { amount, source };
    }
    return { amount: null as number | null, source: null as string | null };
  };

  /* The roll belongs to the statement's own period. Another period is the same positions read at that as-of. */
  const rollRels = statementId && statementPeriod === periodEnd ? await links(supabase, 'ROLL_STATEMENT', 'child_entity_id', [statementId], ...tie) : [];
  const rollIds = rollRels.map((row) => row.parent_entity_id);
  const rollPositionRels = rollIds.length ? await links(supabase, 'ROLL_POSITION', 'parent_entity_id', rollIds, ...tie) : [];
  await facts.load(rollIds);
  const rollByPosition = new Map<string, string>();
  for (const rel of rollPositionRels) rollByPosition.set(rel.child_entity_id, rel.parent_entity_id);
  const [positionEntities, rollEntities] = await Promise.all([
    loadEntities(supabase, positionIds),
    loadEntities(supabase, rollIds),
  ]);
  const rollName = new Map(rollEntities.map((entity) => [entity.id, entity.entity_name]));
  const cashRels = positionIds.length ? await links(supabase, 'POSITION_CASHFLOW', 'parent_entity_id', positionIds, ...tie) : [];
  const cashIds = cashRels.map((row) => row.child_entity_id);
  await facts.load(cashIds);
  const cashEntities = await loadEntities(supabase, cashIds);
  const cashName = new Map(cashEntities.map((entity) => [entity.id, entity.entity_name]));
  const flowsByPosition = new Map<string, Array<{ id: string; name: string; bucket: FlowBucket; amount: number; date: string }>>();
  const txnsByPosition = new Map<string, RecTxn[]>();
  for (const rel of cashRels) {
    const date = dateOnly(facts.str(rel.child_entity_id, 'CASHFLOW_DATE'));
    const bucket = cashflowBucket(facts.str(rel.child_entity_id, 'CASHFLOW_TYPE'));
    const amount = facts.num(rel.child_entity_id, 'AMOUNT');
    if (!date || date <= previous || date > periodEnd || amount == null) continue;
    // Every transaction in the period is kept for our side of the roll-forward, whichever ledger loaded it and
    // whatever it calls its type. One of a type the roll-forward does not know is shown and lands in no column.
    const kept = txnsByPosition.get(rel.parent_entity_id) ?? [];
    const type = facts.str(rel.child_entity_id, 'CASHFLOW_TYPE');
    kept.push({ id: rel.child_entity_id, name: cashName.get(rel.child_entity_id) || type, date, type, bucket, amount });
    txnsByPosition.set(rel.parent_entity_id, kept);
    if (bucket == null) continue;
    const list = flowsByPosition.get(rel.parent_entity_id) ?? [];
    list.push({ id: rel.child_entity_id, name: cashName.get(rel.child_entity_id) || facts.str(rel.child_entity_id, 'CASHFLOW_TYPE'), bucket, amount, date });
    flowsByPosition.set(rel.parent_entity_id, list);
  }
  const flowFields: FlowBucket[] = ['purchases', 'repayments', 'sales', 'pik', 'amort', 'unrealizedChg', 'realized', 'interest', 'fees'];
  const rollCodes = [
    'ROLL_PURCHASES', 'ROLL_REPAYMENTS', 'ROLL_SALES', 'ROLL_PIK', 'ROLL_AMORTIZATION',
    'ROLL_UNREALIZED_CHANGE', 'ROLL_REALIZED_GAIN', 'ROLL_END_FV',
    'ROLL_INTEREST_EARNED', 'ROLL_FEE_INCOME', 'ROLL_END_ACCRUED', 'ROLL_OUR_ACCRUED',
  ] as const;
  const rollAttrIds = rollCodes.map((code) => facts.attributeId(code)).filter((id): id is string => Boolean(id));
  const rollAmounts = rollIds.length && rollAttrIds.length
    ? await readSourceAmounts(supabase, rollIds, rollAttrIds, [FUND_ADMIN_SOURCE, INTERNAL_SOURCE], periodEnd, knowledge)
    : new Map();
  const rollNum = (id: string, code: (typeof rollCodes)[number], source: string) => {
    const attributeId = facts.attributeId(code);
    return attributeId ? sourceAmount(rollAmounts, id, attributeId, source) : null;
  };
  const toRoll = (id: string): RecRoll => ({
    begin: 0,
    purchases: rollNum(id, 'ROLL_PURCHASES', FUND_ADMIN_SOURCE) ?? 0,
    repayments: rollNum(id, 'ROLL_REPAYMENTS', FUND_ADMIN_SOURCE) ?? 0,
    sales: rollNum(id, 'ROLL_SALES', FUND_ADMIN_SOURCE) ?? 0,
    pik: rollNum(id, 'ROLL_PIK', FUND_ADMIN_SOURCE) ?? 0,
    amort: rollNum(id, 'ROLL_AMORTIZATION', FUND_ADMIN_SOURCE) ?? 0,
    unrealizedChg: rollNum(id, 'ROLL_UNREALIZED_CHANGE', FUND_ADMIN_SOURCE) ?? 0,
    realized: rollNum(id, 'ROLL_REALIZED_GAIN', FUND_ADMIN_SOURCE) ?? 0,
    interest: rollNum(id, 'ROLL_INTEREST_EARNED', FUND_ADMIN_SOURCE) ?? 0,
    fees: rollNum(id, 'ROLL_FEE_INCOME', FUND_ADMIN_SOURCE) ?? 0,
    beginUnrealized: 0,
    beginAccrued: 0,
    endAccrued: rollNum(id, 'ROLL_END_ACCRUED', FUND_ADMIN_SOURCE) ?? 0,
    endFv: rollNum(id, 'ROLL_END_FV', FUND_ADMIN_SOURCE) ?? 0,
    ourAccrued: rollNum(id, 'ROLL_OUR_ACCRUED', INTERNAL_SOURCE),
  });
  const positions: RecPosition[] = positionEntities
    .map((entity) => {
      const rollId = rollByPosition.get(entity.id);
      const nowBook = booked(positionNow, entity.id, 'MARKET_VALUE');
      const priorBook = booked(positionThen, entity.id, 'MARKET_VALUE');
      const priorAccrued = booked(positionThen, entity.id, 'ACCRUED_CASH_INTEREST_AMOUNT');
      const priorUnrealized = booked(positionThen, entity.id, 'UNREALIZED_GAIN_LOSS');
      const strategyCode = facts.attributeId('POSITION_STRATEGY');
      const markId = facts.attributeId('POSITION_MARK');
      const agentId = facts.attributeId('POSITION_AGENT_MARK');
      const strategy = (strategyCode ? sourceText(positionNow, entity.id, strategyCode, INTERNAL_SOURCE) : '')
        || facts.str(entity.id, 'POSITION_STRATEGY');
      const markFill = fillOf(positionNow, entity.id, entity.entity_name, 'POSITION_MARK', 'Administrator mark', FUND_ADMIN_SOURCE);
      const agentMarkFill = fillOf(positionNow, entity.id, entity.entity_name, 'POSITION_AGENT_MARK', 'Agent mark', INTERNAL_SOURCE);
      // The file's own mark is used when there is one; a hand entry fills the gap only until it arrives.
      const mark = (markId ? sourceAmount(positionNow, entity.id, markId, FUND_ADMIN_SOURCE) : null) ?? fillNumber(markFill?.value);
      const agentMark = (agentId ? sourceAmount(positionNow, entity.id, agentId, INTERNAL_SOURCE) : null) ?? fillNumber(agentMarkFill?.value);
      const hits = flowsByPosition.get(entity.id) ?? [];
      const accruedNow = booked(positionNow, entity.id, 'ACCRUED_CASH_INTEREST_AMOUNT');
      let roll = rollId ? toRoll(rollId) : null;
      const adminRoll = rollId ? toRoll(rollId) : null;
      const unrealizedNow = booked(positionNow, entity.id, 'UNREALIZED_GAIN_LOSS');
      const flowSources: Partial<Record<FlowBucket, RecBind[]>> = {};
      if (hits.length) {
        roll = roll ?? {
          begin: 0, purchases: 0, repayments: 0, sales: 0, pik: 0, amort: 0, unrealizedChg: 0, realized: 0,
          interest: 0, fees: 0, beginUnrealized: 0, beginAccrued: 0, endAccrued: accruedNow.amount ?? 0,
          endFv: nowBook.amount ?? 0, ourAccrued: null,
        };
        for (const field of flowFields) roll[field] = 0;
        for (const hit of hits) {
          roll[hit.bucket] += hit.amount;
          const bind: RecBind = {
            entityId: hit.id, entityName: hit.name, domainCode: 'CASH_FLOW', code: 'AMOUNT', name: hit.name, dataType: 'CURRENCY', asOfDate: hit.date,
          };
          (flowSources[hit.bucket] ??= []).push(bind);
        }
      }
      if (roll) {
        roll.begin = priorBook.amount ?? 0;
        roll.beginAccrued = priorAccrued.amount ?? 0;
        roll.beginUnrealized = priorUnrealized.amount ?? 0;
      }
      if (adminRoll) {
        adminRoll.begin = priorBook.amount ?? 0;
        adminRoll.beginAccrued = priorAccrued.amount ?? 0;
        adminRoll.beginUnrealized = priorUnrealized.amount ?? 0;
      }
      return {
        id: entity.id,
        code: entity.entity_code,
        name: entity.entity_name,
        group: POSITION_STRATEGY[strategy] || strategy || 'Other',
        mark: mark ?? facts.num(entity.id, 'POSITION_MARK'),
        agentMark: agentMark ?? facts.num(entity.id, 'POSITION_AGENT_MARK'),
        markFill,
        agentMarkFill,
        marketValue: nowBook.amount,
        bookSource: nowBook.source,
        priorBookSource: priorBook.source,
        roll,
        adminRoll,
        txns: txnsByPosition.get(entity.id) ?? [],
        ourEndAccrued: accruedNow.amount,
        ourUnrealized: { now: unrealizedNow.amount, prior: priorUnrealized.amount },
        flowSources: Object.keys(flowSources).length ? flowSources : undefined,
        rollId: rollId ?? null,
        rollName: rollId ? (rollName.get(rollId) || entity.entity_name) : null,
        openingFromHistory: {
          fairValue: priorBook.amount != null,
          accrued: priorAccrued.amount != null,
          unrealized: priorUnrealized.amount != null,
        },
      };
    })
    // A position that has no roll-forward and no value this period is an exit from an earlier period.
    .filter((position) => position.roll || (position.marketValue ?? 0) > 0)
    .sort((left, right) => left.group.localeCompare(right.group) || left.name.localeCompare(right.name));

  /*
   * Income from positions: each position's par at both dates and its terms, for what the book should have
   * earned over the period (income-check.ts). Our book's par and coupon come first; the administrator's
   * schedule fills in where our book has none, and says so. A coupon that names no rate ("Repaid") is no coupon.
   */
  const [securityDown, securityUp] = positionIds.length
    ? await Promise.all([
      links(supabase, 'POSITION_SECURITY', 'parent_entity_id', positionIds, ...tie),
      links(supabase, 'POSITION_SECURITY', 'child_entity_id', positionIds, ...tie),
    ])
    : [[], []];
  // A position's security link can be stored either way round.
  const securityOf = new Map<string, string>();
  for (const row of securityDown) securityOf.set(row.parent_entity_id, row.child_entity_id);
  for (const row of securityUp) if (!securityOf.has(row.child_entity_id)) securityOf.set(row.child_entity_id, row.parent_entity_id);
  const termRecords = positionIds.length
    ? await loadSecurityTermRecords(supabase, { securityIds: [...securityOf.values()], asOf: periodEnd, knowledge })
    : { securities: new Map(), contracts: new Map(), curves: [] };
  const parId = facts.attributeId('FUNDED_PAR_AMOUNT');
  const couponId = facts.attributeId('POSITION_COUPON');
  const priced = (label: string | null | undefined) => {
    const pricing = parsePricing(label);
    return Boolean(label) && (pricing.index != null || pricing.fixed != null || pricing.pik != null);
  };
  const positionBind = (entity: { id: string; entity_name: string }, code: string, name: string, dataType: string, asOf: string, sourceCode?: string): RecBind => ({
    entityId: entity.id, entityName: entity.entity_name, domainCode: 'POSITION', code, name, dataType, asOfDate: asOf, ...(sourceCode ? { sourceCode } : {}),
  });
  const incomePositions: IncomePosition[] = positionEntities.flatMap((entity) => {
    const parOf = (rows: Map<string, SourceValue>, source: string) => (parId ? sourceAmount(rows, entity.id, parId, source) : null);
    const book = { opening: parOf(positionThen, INTERNAL_SOURCE), closing: parOf(positionNow, INTERNAL_SOURCE) };
    const admin = { opening: parOf(positionThen, FUND_ADMIN_SOURCE), closing: parOf(positionNow, FUND_ADMIN_SOURCE) };
    const fromBook = book.opening != null || book.closing != null;
    const par = fromBook ? book : admin;
    if (par.opening == null && par.closing == null) return [];
    const parSource = fromBook ? INTERNAL_SOURCE : FUND_ADMIN_SOURCE;
    const adminCoupon = couponId
      ? (sourceText(positionNow, entity.id, couponId, FUND_ADMIN_SOURCE) || sourceText(positionThen, entity.id, couponId, FUND_ADMIN_SOURCE))
      : '';
    const winning = facts.str(entity.id, 'POSITION_COUPON');
    const ownCoupon = (couponId ? sourceText(positionNow, entity.id, couponId, INTERNAL_SOURCE) : '') || (winning !== adminCoupon ? winning : '');
    const coupon = priced(ownCoupon) ? ownCoupon : null;
    const securityId = securityOf.get(entity.id) ?? null;
    const security = securityId ? termRecords.securities.get(securityId) ?? null : null;
    const contracts = securityId ? termRecords.contracts.get(securityId) ?? [] : [];
    const securityName = security?.name || entity.entity_name;
    return [{
      id: entity.id,
      name: entity.entity_name,
      openingPar: par.opening,
      closingPar: par.closing,
      parFrom: fromBook ? 'BOOK' : 'ADMINISTRATOR',
      coupon,
      adminCoupon: priced(adminCoupon) ? adminCoupon : null,
      nonAccrual: facts.str(entity.id, 'IS_NON_ACCRUAL').toLowerCase() === 'true',
      security,
      contracts,
      sources: {
        par: [
          ...(par.opening != null ? [positionBind(entity, 'FUNDED_PAR_AMOUNT', 'Funded Par Amount', 'CURRENCY', previous, parSource)] : []),
          ...(par.closing != null ? [positionBind(entity, 'FUNDED_PAR_AMOUNT', 'Funded Par Amount', 'CURRENCY', periodEnd, parSource)] : []),
        ],
        coupon: coupon ? [positionBind(entity, 'POSITION_COUPON', 'Coupon', 'STRING', periodEnd)] : [],
        adminCoupon: priced(adminCoupon) ? [positionBind(entity, 'POSITION_COUPON', 'Coupon', 'STRING', periodEnd, FUND_ADMIN_SOURCE)] : [],
        security: security && securityId
          ? TERM_ATTRIBUTES.SECURITY.filter((code) => security.attributes[code] != null && security.attributes[code] !== '').map((code): RecBind => ({
            entityId: securityId, entityName: securityName, domainCode: 'SECURITY', code, name: code, dataType: 'STRING', asOfDate: periodEnd,
          }))
          : [],
        nonAccrual: facts.str(entity.id, 'IS_NON_ACCRUAL') ? [positionBind(entity, 'IS_NON_ACCRUAL', 'Non-Accrual Status Flag', 'BOOLEAN', periodEnd)] : [],
      },
    }];
  });

  /*
   * The administrator's schedule of investments at the period end: positions whose administrator value is
   * dated the period end. A position that has left the schedule keeps its last value, but not this date.
   */
  const metricId = facts.attributeId('METRIC_DATE');
  const marketId = facts.attributeId('MARKET_VALUE');
  const scheduled = metricId && marketId
    ? positionEntities.filter((entity) => sourceText(positionNow, entity.id, metricId, FUND_ADMIN_SOURCE).slice(0, 10) === periodEnd
      && sourceAmount(positionNow, entity.id, marketId, FUND_ADMIN_SOURCE) != null)
    : [];
  const costId = facts.attributeId('COST_BASIS');
  const currencyId = facts.attributeId('POSITION_CURRENCY');
  const costOf = (id: string) => (costId ? sourceAmount(positionNow, id, costId, FUND_ADMIN_SOURCE) : null);
  const adminSchedule = scheduled.length
    ? {
      total: scheduled.reduce((total, entity) => total + (sourceAmount(positionNow, entity.id, marketId!, FUND_ADMIN_SOURCE) ?? 0), 0),
      cost: scheduled.some((entity) => costOf(entity.id) != null) ? scheduled.reduce((total, entity) => total + (costOf(entity.id) ?? 0), 0) : null,
      count: scheduled.length,
      sources: scheduled.slice(0, 100).map((entity): RecBind => ({
        entityId: entity.id, entityName: entity.entity_name, domainCode: 'POSITION', code: 'MARKET_VALUE', name: 'Market Value',
        dataType: 'NUMBER', asOfDate: periodEnd, sourceCode: FUND_ADMIN_SOURCE,
      })),
      positions: scheduled.map((entity) => ({
        id: entity.id, name: entity.entity_name,
        value: sourceAmount(positionNow, entity.id, marketId!, FUND_ADMIN_SOURCE) ?? 0, cost: costOf(entity.id),
      })),
    }
    : null;
  /* What the pack's valuation support and FX translation are checked against: the administrator's schedule, or our own book. */
  const holdings: PackHolding[] = scheduled.length
    ? scheduled.map((entity) => ({
      id: entity.id, name: entity.entity_name, fairValue: sourceAmount(positionNow, entity.id, marketId!, FUND_ADMIN_SOURCE) ?? 0,
      cost: costOf(entity.id), currency: (currencyId ? sourceText(positionNow, entity.id, currencyId, FUND_ADMIN_SOURCE) : '').toUpperCase() || null,
    }))
    : positions.filter((position) => (position.marketValue ?? 0) > 0).map((position) => ({
      id: position.id, name: position.name, fairValue: position.marketValue ?? 0, cost: null, currency: null,
    }));

  /* outside evidence */
  const evidenceOn = (kind: string): { amount: number | null; id: string | null; name: string | null } => {
    const hit = evidenceIds.find((id) => facts.str(id, 'EVIDENCE_KIND') === kind && dateOnly(facts.str(id, 'EVIDENCE_DATE')) === periodEnd) ?? null;
    return { amount: hit ? facts.num(hit, 'EVIDENCE_AMOUNT') : null, id: hit, name: hit ? (evidenceName.get(hit) || null) : null };
  };

  /* capital activity */
  const calls: Array<{ date: string; amount: number; id: string; name: string }> = [];
  const distributions: Array<{ id: string; name: string }> = [];
  let callsInPeriod = 0;
  let distributionsInPeriod = 0;
  const activities: PackActivity[] = [];
  for (const id of activityIds) {
    const date = dateOnly(facts.str(id, 'ACTIVITY_DATE'));
    const kind = facts.str(id, 'ACTIVITY_KIND');
    const status = facts.str(id, 'ACTIVITY_STATUS');
    const amount = facts.num(id, 'ACTIVITY_AMOUNT') ?? 0;
    if (date && kind) activities.push({ id, name: activityName.get(id) || '', kind, date, amount, status: status || null, outstanding: facts.num(id, 'ACTIVITY_OUTSTANDING') });
    if (!date || date > periodEnd) continue;
    const inPeriod = date > previous;
    const name = activityName.get(id) || '';
    if (kind === 'CAPITAL_CALL' && (status === 'FUNDED' || status === 'PAID')) {
      calls.push({ date, amount, id, name });
      if (inPeriod) callsInPeriod += amount;
    }
    if (kind === 'DISTRIBUTION' && status === 'PAID' && inPeriod) {
      distributions.push({ id, name });
      distributionsInPeriod += amount;
    }
  }

  /* reviewer decisions on this close */
  const dispositions: Record<string, RecDisposition> = {};
  if (closeId) {
    const rels = await links(supabase, 'DISPOSITION_CLOSE', 'child_entity_id', [closeId], ...tie);
    const ids = rels.map((row) => row.parent_entity_id);
    await facts.load(ids);
    const DECISIONS = new Set(['ACCEPT', 'ADJUST', 'QUERY', 'EXPLAIN']);
    const CONFIDENCE = new Set(['HIGH', 'MEDIUM', 'LOW']);
    for (const id of ids) {
      const item = facts.str(id, 'DISPOSITION_ITEM');
      if (!item) continue;
      const decision = facts.str(id, 'DISPOSITION_DECISION');
      const suggested = facts.str(id, 'DISPOSITION_SUGGESTED');
      const confidence = facts.str(id, 'DISPOSITION_SUGGESTED_CONFIDENCE').toUpperCase();
      // A suggestion is kept beside the decision, never as it: the item stays open until a person records one.
      const isFinding = item.startsWith(FINDING_PREFIX);
      // VERIFIED stands on a check that ties; FIX on a finding whose cause is our own load.
      const suggestable = DECISIONS.has(suggested) || (suggested === 'VERIFIED' && !isFinding) || (suggested === 'FIX' && isFinding);
      const suggestion = suggestable
        ? {
          decision: suggested as RecSuggestion['decision'],
          note: facts.str(id, 'DISPOSITION_SUGGESTED_NOTE'),
          why: facts.str(id, 'DISPOSITION_SUGGESTED_WHY'),
          confidence: CONFIDENCE.has(confidence) ? (confidence as RecSuggestion['confidence']) : null,
          by: facts.str(id, 'DISPOSITION_SUGGESTED_BY') || null,
          sources: ['DISPOSITION_SUGGESTED', 'DISPOSITION_SUGGESTED_WHY', 'DISPOSITION_SUGGESTED_NOTE'].map((code) => ({ entityId: id, entityName: item, domainCode: 'REC_DISPOSITION', code, name: code, dataType: 'STRING' })),
        }
        : null;
      const title = facts.str(id, 'DISPOSITION_TITLE');
      if (isFinding && !title) continue;
      if (!DECISIONS.has(decision) && !suggestion && !isFinding) continue;
      dispositions[item] = {
        id,
        decision: DECISIONS.has(decision) ? (decision as RecDisposition['decision']) : null,
        note: facts.str(id, 'DISPOSITION_NOTE'),
        effect: facts.num(id, 'DISPOSITION_EFFECT'),
        suggestion,
        finding: isFinding
          ? { title, amount: facts.num(id, 'DISPOSITION_AMOUNT'), covers: facts.str(id, 'DISPOSITION_COVERS').split(',').map((entry) => entry.trim()).filter(Boolean) }
          : null,
        cites: parseCitations(facts.str(id, 'DISPOSITION_EVIDENCE')),
      };
    }
  }

  const statementCertified = statementId ? facts.bool(statementId, 'STATEMENT_CERTIFIED') : false;
  const priorCertified = Boolean(priorCertifiedAt) || Boolean(priorStatementId && facts.bool(priorStatementId, 'STATEMENT_CERTIFIED'));

  const strategy = facts.str(fund.id, 'FUND_STRATEGY');
  const pack = await loadNavPack(supabase, {
    fund: { id: fund.id, name: fund.entity_name }, statementId, periodEnd, today, knowledge, holdings, activities,
  });
  const input: RecInput = {
    fund: {
      id: fund.id,
      code: fund.entity_code,
      name: fund.entity_name,
      strategy: FUND_STRATEGY[strategy] || strategy,
      frequency,
      lagDays,
      commitments: facts.num(fund.id, 'FUND_TOTAL_COMMITMENTS'),
      feeRatePct: facts.num(fund.id, 'FUND_MGMT_FEE_RATE_PCT'),
      prefPct: facts.num(fund.id, 'FUND_PREF_RETURN_PCT'),
      carryPct: facts.num(fund.id, 'FUND_CARRY_PCT'),
      catchUpPct: facts.num(fund.id, 'FUND_CATCH_UP_PCT'),
      netIrr: facts.num(fund.id, 'FUND_NET_IRR'),
      termFills,
      hasFacility: facilityRels.length > 0,
      // One facility's terms; a fund with several is not costed line by line.
      facility: facilityEntity
        ? {
          id: facilityEntity.id, name: facilityEntity.entity_name,
          commitment: facts.num(facilityEntity.id, 'FACILITY_COMMITMENT'), spreadBps: facts.num(facilityEntity.id, 'FACILITY_SPREAD_BPS'),
          unusedFeeBps: facts.num(facilityEntity.id, 'FACILITY_UNUSED_FEE_BPS'), benchmark: facts.str(facilityEntity.id, 'FACILITY_BENCHMARK') || null,
        }
        : null,
      capitalModel: (facts.str(fund.id, 'FUND_CAPITAL_MODEL') || 'DRAWDOWN') as CapitalModel,
      mgmtFeeBasis: (facts.str(fund.id, 'FUND_MGMT_FEE_BASIS') || 'COMMITMENTS') as MgmtFeeBasis,
      perfFeeBasis: (facts.str(fund.id, 'FUND_PERF_FEE_BASIS') || 'WATERFALL') as PerfFeeBasis,
      mgmtFeeStepDownDate: dateOnly(facts.str(fund.id, 'FUND_MGMT_FEE_STEPDOWN_DATE')) || null,
      mgmtFeeStepDownRatePct: facts.num(fund.id, 'FUND_MGMT_FEE_STEPDOWN_RATE_PCT'),
      mgmtFeeStepDownBasis: (facts.str(fund.id, 'FUND_MGMT_FEE_STEPDOWN_BASIS') || null) as MgmtFeeBasis | null,
      incomeTolerancePct: facts.num(fund.id, 'FUND_INCOME_TOLERANCE_PCT'),
      materialityBps: facts.num(fund.id, 'FUND_REC_MATERIALITY_BPS'),
      controller: facts.str(fund.id, 'FUND_CONTROLLER') || null,
      approver: facts.str(fund.id, 'FUND_NAV_APPROVER') || null,
      twoPerson: facts.bool(fund.id, 'FUND_CLOSE_TWO_PERSON'),
    },
    periodEnd,
    priorAsOf: previous,
    priorKnowledge,
    today,
    statement: statementId
      ? {
        id: statementId,
        label: statementName.get(statementId) || facts.str(statementId, 'STATEMENT_PERIOD_LABEL'),
        receivedDate: statementPeriod === periodEnd ? (dateOnly(facts.str(statementId, 'STATEMENT_RECEIVED_DATE')) || null) : null,
        certified: statementPeriod === periodEnd && statementCertified,
        tolerancePct: facts.num(statementId, 'STATEMENT_TOLERANCE_PCT') ?? 0.5,
      }
      : null,
    lines,
    positions,
    adminSchedule,
    sourceChecks,
    pack,
    income: incomePositions.length ? { positions: incomePositions, curves: termRecords.curves } : null,
    evidence: (() => {
      const bank = evidenceOn('BANK');
      const lender = evidenceOn('LENDER');
      return {
        bank: bank.amount,
        lender: lender.amount,
        bankEntityId: bank.id,
        bankEntityName: bank.name,
        lenderEntityId: lender.id,
        lenderEntityName: lender.name,
      };
    })(),
    capital: { calls, callsInPeriod, distributionsInPeriod, distributions },
    close: closeId
      ? {
        id: closeId,
        name: closeName.get(closeId) || undefined,
        signoff: SIGNOFF[facts.str(closeId, 'CLOSE_SIGNOFF')] || 'Not started',
        certifiedAt: certifiedAt || null,
        certifiedBy: facts.str(closeId, 'CLOSE_CERTIFIED_BY') || null,
        certifiedNav: facts.num(closeId, 'CLOSE_CERTIFIED_NAV'),
        submittedBy: facts.str(closeId, 'CLOSE_SUBMITTED_BY') || null,
        submittedAt: dateOnly(facts.str(closeId, 'CLOSE_SUBMITTED_AT')) || null,
        agentReviewed: Boolean(facts.str(closeId, 'CLOSE_REC_NOTES')),
      }
      : null,
    dispositions,
    driftThresholdPct,
  };
  return {
    input,
    priorOpen: Boolean(priorStatementId) && !priorCertified,
    periods: recentPeriods(frequency, periodEndOnOrBefore(frequency, today)),
    closeNotes: closeId && facts.str(closeId, 'CLOSE_REC_NOTES')
      ? { notes: facts.str(closeId, 'CLOSE_REC_NOTES'), outcome: facts.str(closeId, 'CLOSE_REC_OUTCOME') }
      : null,
    priorCertification: priorCertification
      ? {
        id: priorCertification.id,
        version: priorCertification.version,
        periodEnd: priorCertification.periodEnd,
        knowledgeAt: priorCertification.knowledgeAt,
        certifiedAt: priorCertification.certifiedAt,
      }
      : null,
  };
}

export async function loadFundRec(
  supabase: SupabaseClient,
  fundId: string,
  periodEnd: string | null | undefined,
  todayInput: unknown,
  knowledgeInput: unknown,
  driftThresholdPct = 10,
): Promise<RecReview & { periods: string[]; priorOpen: boolean; fundCode: string; closeNotes: CloseNotes | null; priorCertification: PriorCertification | null }> {
  const lookup = /^[0-9a-f-]{36}$/i.test(fundId) ? 'id' : 'entity_code';
  const { data: fund, error } = await supabase
    .from('master_entities')
    .select('id, entity_code, entity_name, domain_code')
    .eq(lookup, fundId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!fund || fund.domain_code !== 'FUND') throw new Error('Fund not found');
  const loaded = await loadFundRecInput(supabase, fund, periodEnd, todayInput, knowledgeInput, driftThresholdPct);
  if (!loaded) throw new Error('This fund has no close calendar. Set a close frequency on the fund record.');
  return {
    ...buildReview(loaded.input),
    periods: loaded.periods,
    priorOpen: loaded.priorOpen,
    fundCode: fund.entity_code,
    closeNotes: loaded.closeNotes,
    priorCertification: loaded.priorCertification,
  };
}

export interface FundRecSummary {
  fundId: string;
  fundCode: string;
  fundName: string;
  strategy: string;
  frequency: Frequency;
  periodEnd: string;
  periodLabel: string;
  targetDate: string;
  daysToTarget: number;
  health: RecReview['health'];
  healthNote: string;
  atRisk: boolean;
  priorOpen: boolean;
  navReported: number | null;
  navProposed: number | null;
  navChangePct: number | null;
  breaks: number;
  missing: number;
  stepsDone: number;
  stepsTotal: number;
  overdueSteps: number;
  nextStep: string | null;
  /** Where the close stands at each of the four sign-off points, in order: pack in, agent review, controller review, certify. */
  stages: Array<Pick<RecStage, 'key' | 'number' | 'label' | 'state' | 'open' | 'detail' | 'owner' | 'due' | 'overdue'>>;
  /** The point the close is at now. */
  point: StageKey;
  /** Who is accountable for the close and who certifies it, as the fund names them. Null when it names none. */
  controller: string | null;
  approver: string | null;
  twoPerson: boolean;
  /** Who submitted the review, while the submission stands. */
  submittedBy: string | null;
  /** How many entries are in each lane, and what the agent looked behind. */
  lanes: { needs: number; confirm: number; waiting: number; verified: number; findings: number };
  agentReviewed: boolean;
  /** Who has the close now: the controller, the approver, the administrator, the agent, or nobody once certified. */
  holder: 'controller' | 'approver' | 'admin' | 'agent' | 'none';
  /** The one thing to do next, in words, and the tab it is done on. */
  action: { label: string; tab: string };
  /** The largest thing a person has to decide: its title and the dollars of NAV at stake. Null when nothing needs a person. */
  top: { title: string; exposure: number; kind: string } | null;
  /** Dollars of NAV at stake across what needs a person. */
  atStake: number;
  nextDue: string | null;
  itemsOpen: number;
  itemsTotal: number;
  queries: number;
  readyForRec: boolean;
  gaps: string[];
  readiness: Array<{ key: string; label: string; ok: boolean; required: boolean }>;
  certified: boolean;
}

export interface FundRecBoard {
  asOfDate: string;
  funds: FundRecSummary[];
  totals: {
    funds: number; certified: number; inReview: number; blocked: number; awaitingPack: number;
    atRisk: number; breaks: number; openItems: number; withAdmin: number; notReady: number;
    /** Across the funds: entries in each lane, ties the agent looked behind, and funds whose next act is a person's. */
    needs: number; confirm: number; waiting: number; verified: number; findings: number;
    toSubmit: number; toCertify: number;
  };
  /** The signed-in person's email, lower case, so the page can show their funds first. Null when unknown. */
  viewer: string | null;
  /** Funds that name the viewer as controller or approver. */
  mine: number;
}

export function summarize(review: RecReview, extra: { fundCode: string; priorOpen: boolean }): FundRecSummary {
  const next = review.steps.find((step) => step.state !== 'Done') ?? null;
  const breaks = summarizeBreaks(review);
  const stages = recStages(review, breaks);
  const point = currentStage(stages);
  const needing = breaks.entries.filter((entry) => entry.lane === 'needs' && !entry.group);
  const top = [...needing].sort((left, right) => right.exposure - left.exposure)[0] ?? null;
  const { counts } = breaks;
  const hasPack = Boolean(review.statementId);
  const holder: FundRecSummary['holder'] = review.certified ? 'none'
    : !hasPack ? 'admin'
      : !review.agentReviewed && !counts.needs && !counts.confirm ? 'agent'
        : counts.needs || counts.confirm || review.gate.canSubmit ? 'controller'
          : counts.waiting ? 'admin'
            : review.canCertify ? 'approver' : 'controller';
  const packLate = Boolean(review.steps.find((step) => step.key === 'pack')?.overdue);
  const action: FundRecSummary['action'] = review.certified ? { label: 'Open', tab: 'close' }
    : !hasPack ? { label: packLate ? 'Chase the pack' : 'Awaiting the pack', tab: 'inputs' }
      : counts.needs ? { label: `Decide ${counts.needs}`, tab: 'breaks' }
        : counts.confirm ? { label: `Confirm ${counts.confirm}`, tab: 'breaks' }
          : review.gate.canSubmit ? { label: 'Submit the review', tab: 'close' }
            : review.canCertify ? { label: 'Certify', tab: 'close' }
              : counts.waiting ? { label: 'With the administrator', tab: 'breaks' }
                : !review.agentReviewed ? { label: 'Awaiting the agent', tab: 'agent' }
                  : { label: 'Open', tab: point.tabs[0] };
  return {
    fundId: review.fundId,
    fundCode: extra.fundCode,
    fundName: review.fundName,
    strategy: review.strategy,
    frequency: review.frequency,
    periodEnd: review.periodEnd,
    periodLabel: review.periodLabel,
    targetDate: review.targetDate,
    daysToTarget: review.daysToTarget,
    health: review.health,
    healthNote: review.healthNote,
    atRisk: review.atRisk,
    priorOpen: extra.priorOpen,
    navReported: review.navReported,
    navProposed: review.navProposed,
    navChangePct: review.navChangePct,
    breaks: review.breaks,
    missing: review.missing,
    stepsDone: review.stepsDone,
    stepsTotal: review.steps.length,
    overdueSteps: review.steps.filter((step) => step.overdue).length,
    nextStep: next?.name ?? null,
    stages: stages.map(({ key, number, label, state, open, detail, owner, due, overdue }) => ({ key, number, label, state, open, detail, owner, due, overdue })),
    point: point.key,
    controller: review.gate.controller,
    approver: review.gate.approver,
    twoPerson: review.gate.twoPerson,
    submittedBy: review.gate.submitted?.by ?? null,
    lanes: { needs: counts.needs, confirm: counts.confirm, waiting: counts.waiting, verified: counts.verified, findings: counts.findings },
    agentReviewed: review.agentReviewed,
    holder,
    action,
    top: top ? { title: top.title, exposure: top.exposure, kind: top.kind } : null,
    atStake: needing.reduce((total, entry) => total + entry.exposure, 0),
    nextDue: next?.due ?? null,
    itemsOpen: review.items.filter((item) => item.decision == null).length,
    itemsTotal: review.items.length,
    queries: review.queries,
    readyForRec: review.readyForRec,
    gaps: review.readiness.filter((item) => item.required && !item.ok).map((item) => item.label),
    readiness: review.readiness.map((item) => ({ key: item.key, label: item.label, ok: item.ok, required: item.required })),
    certified: review.certified,
  };
}

/** Whether the fund names this person (a sign-in email) as its controller or its approver. */
export function accountableFor(row: Pick<FundRecSummary, 'controller' | 'approver'>, email: string): boolean {
  const who = email.trim().toLowerCase();
  return Boolean(who) && [row.controller, row.approver].some((name) => name?.trim().toLowerCase() === who);
}

/**
 * The work queue's order: funds a person has to act on first (most NAV at stake first), then funds waiting on the
 * administrator, then the agent, then certified. A fund past its date leads its group.
 */
export function sortQueue(rows: FundRecSummary[]): FundRecSummary[] {
  const rank: Record<FundRecSummary['holder'], number> = { controller: 0, approver: 0, admin: 1, agent: 2, none: 3 };
  return rows.sort((left, right) => (rank[left.holder] - rank[right.holder])
    || (Number(right.atRisk) - Number(left.atRisk))
    || (right.atStake - left.atStake)
    || left.targetDate.localeCompare(right.targetDate)
    || left.fundName.localeCompare(right.fundName));
}

export async function loadFundRecBoard(
  supabase: SupabaseClient,
  todayInput: unknown,
  knowledgeInput?: unknown,
  viewerEmail?: string | null,
): Promise<FundRecBoard> {
  const today = asOfDate(todayInput);
  const knowledge = knowledgeInstant(knowledgeInput);
  const facts = await Facts.open(supabase, today, knowledge);
  const list = await funds(supabase);
  const loads = await Promise.all(list.map((fund) => loadFundRecInput(supabase, fund, null, today, knowledge, 10, facts)
    .then((loaded) => ({ fund, loaded }))));
  const rows = loads
    .filter((entry): entry is { fund: Named; loaded: FundRecLoad } => entry.loaded != null)
    .map(({ fund, loaded }) => summarize(buildReview(loaded.input), { fundCode: fund.entity_code, priorOpen: loaded.priorOpen }));
  sortQueue(rows);
  const viewer = viewerEmail?.trim().toLowerCase() || null;
  const sum = (pick: (row: FundRecSummary) => number) => rows.reduce((total, row) => total + pick(row), 0);
  const count = (health: string) => rows.filter((row) => row.health === health).length;
  return {
    asOfDate: today,
    funds: rows,
    totals: {
      funds: rows.length,
      certified: count('CERTIFIED'),
      inReview: count('IN_REVIEW'),
      blocked: count('BLOCKED'),
      awaitingPack: count('AWAITING_PACK'),
      atRisk: rows.filter((row) => row.atRisk).length,
      breaks: rows.reduce((total, row) => total + row.breaks, 0),
      openItems: rows.reduce((total, row) => total + row.itemsOpen, 0),
      withAdmin: rows.reduce((total, row) => total + row.queries, 0),
      notReady: rows.filter((row) => !row.readyForRec).length,
      needs: sum((row) => row.lanes.needs),
      confirm: sum((row) => row.lanes.confirm),
      waiting: sum((row) => row.lanes.waiting),
      verified: sum((row) => row.lanes.verified),
      findings: sum((row) => row.lanes.findings),
      toSubmit: rows.filter((row) => row.action.label === 'Submit the review').length,
      toCertify: rows.filter((row) => row.action.label === 'Certify').length,
    },
    viewer,
    mine: viewer ? rows.filter((row) => accountableFor(row, viewer)).length : 0,
  };
}

