/**
 * Read one fund's cash reconciliation from the entity model and hand it to the matcher.
 * Bank accounts belong to the fund. Bank transactions belong to an account.
 * An approved match pairs one bank transaction with one or more positional cash flows.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CASH_RULE_STATES, DEFAULT_CASH_RULES, bankDateInPeriod, bankLagDays, buildCashRec, settlementAmount,
  type AdjustmentSide, type CashAccount, type CashAdjustment, type CashFlowFact, type CashRec, type CashRecInput,
  type CashRule, type CashRuleKind, type CashRulePending, type CashRuleSpec, type CashRuleState, type BankTxnFact, type LockedMatch, type RejectedMatch,
} from './cash-rec';
import { asOfDate, knowledgeInstant, links, numeric, read, text, valuesFor, type Def, type ValueRow } from './fund-surface';
import { periodEndOnOrBefore, priorPeriodEnd, type Frequency } from './fund-rec';

const CODES = [
  'FUND_CLOSE_FREQUENCY',
  'CASHFLOW_DATE', 'CASHFLOW_TYPE', 'AMOUNT',
  'BANK_NAME', 'BANK_ACCOUNT_NUMBER', 'BANK_ACCOUNT_LABEL',
  'BANK_TXN_DATE', 'BANK_TXN_AMOUNT', 'BANK_TXN_DESCRIPTION', 'BANK_TXN_REFERENCE', 'BANK_TXN_COUNTERPARTY',
  'RULE_KIND', 'RULE_PRIORITY', 'RULE_ENABLED', 'RULE_DATE_DAYS', 'RULE_AMOUNT_TOLERANCE', 'RULE_MAX_ITEMS',
  'RULE_STATE', 'RULE_LEVEL', 'RULE_SPEC', 'RULE_FIRST_PERIOD', 'RULE_EVIDENCE', 'RULE_PROPOSED_BY', 'RULE_PENDING',
  'MATCH_RULE', 'MATCH_STATUS', 'MATCH_RULE_ID',
  'CUSIP', 'ISIN',
  'ADJ_AMOUNT', 'ADJ_SIDE', 'ADJ_REASON', 'ADJ_PERIOD_END', 'ADJ_STATUS',
] as const;

const RULE_KINDS = new Set<CashRuleKind>(['EXACT', 'DATE_DELAY', 'DOLLAR_VARIANCE', 'DATE_VARIANCE', 'MULTI_POSITION', 'MULTI', 'CUSTOM', 'MANUAL']);

class Facts {
  private values = new Map<string, ValueRow>();
  private constructor(
    private defs: Map<string, Def>,
    private asOf: string,
    private knowledge: string,
  ) {}

  static async open(supabase: SupabaseClient, asOf: string, knowledge: string): Promise<Facts> {
    const { data, error } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', [...CODES]);
    if (error) throw new Error(error.message);
    const defs = new Map<string, Def>();
    for (const row of data || []) defs.set(row.attribute_code, { id: row.id, code: row.attribute_code });
    return new Facts(defs, asOf, knowledge);
  }

  async load(supabase: SupabaseClient, ids: string[]): Promise<void> {
    const fresh = [...new Set(ids)].filter(Boolean);
    if (!fresh.length) return;
    const loaded = await valuesFor(supabase, fresh, this.defs, this.asOf, this.knowledge);
    for (const [key, row] of loaded) this.values.set(key, row);
  }

  private row(id: string, code: string) { return read(this.values, id, this.defs.get(code)); }
  num(id: string, code: string) { return numeric(this.row(id, code)); }
  str(id: string, code: string) { return text(this.row(id, code)); }
  on(id: string, code: string) {
    const value = this.str(id, code).toLowerCase();
    return value === 'true' || value === 't' || value === '1';
  }
}

type Named = { id: string; entity_code: string; entity_name: string };

function day(value: string): string {
  const match = value.match(/\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : '';
}

function kindOf(value: string): CashRuleKind | null {
  const key = value.trim().toUpperCase();
  return RULE_KINDS.has(key as CashRuleKind) ? key as CashRuleKind : null;
}

/** A JSON value kept as text, or null when it is empty or not JSON. */
export function parseJson<T>(value: string): T | null {
  if (!value.trim()) return null;
  try { return JSON.parse(value) as T; } catch { return null; }
}

function stateOf(value: string): CashRuleState | undefined {
  const key = value.trim().toUpperCase();
  return (CASH_RULE_STATES as readonly string[]).includes(key) ? key as CashRuleState : undefined;
}

/** A rule record read at the facts' dates. Null when nothing about it is known then, or it is not a rule that runs. */
function ruleFrom(facts: Facts, entity: Named, level: 'FUND' | 'CLIENT'): CashRule | null {
  const kind = kindOf(facts.str(entity.id, 'RULE_KIND'));
  if (!kind || kind === 'MANUAL') return null;
  const state = stateOf(facts.str(entity.id, 'RULE_STATE'));
  // A client rule is always made with a state, so one with none is not known at this Known.
  if (level === 'CLIENT' && !state) return null;
  const pending = parseJson<CashRulePending>(facts.str(entity.id, 'RULE_PENDING'));
  return {
    id: entity.id,
    kind,
    name: entity.entity_name || kind,
    priority: facts.num(entity.id, 'RULE_PRIORITY') ?? 100,
    enabled: state ? state === 'ON' || state === 'SHADOW' : facts.on(entity.id, 'RULE_ENABLED'),
    dateDays: facts.num(entity.id, 'RULE_DATE_DAYS') ?? 0,
    amountTolerance: facts.num(entity.id, 'RULE_AMOUNT_TOLERANCE') ?? 0.01,
    maxItems: facts.num(entity.id, 'RULE_MAX_ITEMS') ?? 1,
    persisted: true,
    ...(state ? { state } : {}),
    level,
    firstPeriod: day(facts.str(entity.id, 'RULE_FIRST_PERIOD')) || null,
    spec: parseJson<CashRuleSpec>(facts.str(entity.id, 'RULE_SPEC')),
    evidence: parseJson<unknown>(facts.str(entity.id, 'RULE_EVIDENCE')),
    proposedBy: facts.str(entity.id, 'RULE_PROPOSED_BY') || null,
    pending: pending && typeof pending === 'object' ? pending : null,
  };
}

/** The client's cash match rule records (the client rules, whatever their state). */
export async function clientRuleEntities(supabase: SupabaseClient, clientId: string | null): Promise<Named[]> {
  if (!clientId) return [];
  const { data, error } = await supabase.from('master_entities').select('id, entity_code, entity_name, is_active')
    .eq('domain_code', 'CASH_MATCH_RULE').eq('client_id', clientId).limit(500);
  if (error) throw new Error(error.message);
  return ((data || []) as Array<Named & { is_active?: boolean }>).filter((row) => row.is_active !== false);
}

/** The active funds the caller can read, for the rule finder to pick those with a bank account. */
export async function readableFundIds(supabase: SupabaseClient, limit = 400): Promise<string[]> {
  const { data, error } = await supabase.from('master_entities').select('id, is_active').eq('domain_code', 'FUND').limit(limit);
  if (error) throw new Error(error.message);
  return ((data || []) as Array<{ id: string; is_active?: boolean }>).filter((row) => row.is_active !== false).map((row) => row.id);
}

async function activeEntities(supabase: SupabaseClient, ids: string[]): Promise<Named[]> {
  const fresh = [...new Set(ids)].filter(Boolean);
  if (!fresh.length) return [];
  const { data, error } = await supabase.from('master_entities').select('id, entity_code, entity_name, is_active').in('id', fresh);
  if (error) throw new Error(error.message);
  return ((data || []) as Array<Named & { is_active?: boolean }>).filter((row) => row.is_active !== false);
}

/** One fund's cash reconciliation for a period, read at an As Of and a Known, before the rules run. */
export async function loadCashRecInput(
  supabase: SupabaseClient,
  fundId: string,
  periodEndInput: string | null | undefined,
  todayInput: unknown,
  knowledgeInput: unknown,
): Promise<CashRecInput> {
  const lookup = /^[0-9a-f-]{36}$/i.test(fundId) ? 'id' : 'entity_code';
  const { data: fund, error } = await supabase
    .from('master_entities')
    .select('id, entity_code, entity_name, domain_code, client_id')
    .eq(lookup, fundId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!fund || fund.domain_code !== 'FUND') throw new Error('Fund not found');

  const asOf = asOfDate(todayInput);
  const knowledge = knowledgeInstant(knowledgeInput);
  const facts = await Facts.open(supabase, asOf, knowledge);
  await facts.load(supabase, [fund.id]);
  const frequency: Frequency = facts.str(fund.id, 'FUND_CLOSE_FREQUENCY') === 'MONTHLY' ? 'MONTHLY' : 'QUARTERLY';
  const periodEnd = day(periodEndInput || '') || periodEndOnOrBefore(frequency, asOf);
  const prior = priorPeriodEnd(frequency, periodEnd);
  const tie = [asOf, knowledge] as const;

  const positionRels = await links(supabase, 'POSITION_FUND', 'child_entity_id', [fund.id], ...tie);
  const positionIds = positionRels.map((row) => row.parent_entity_id);
  const [cashRels, securityRels] = await Promise.all([
    links(supabase, 'POSITION_CASHFLOW', 'parent_entity_id', positionIds, ...tie),
    links(supabase, 'POSITION_SECURITY', 'parent_entity_id', positionIds, ...tie),
  ]);
  const cashIds = cashRels.map((row) => row.child_entity_id);
  const positionOfCash = new Map(cashRels.map((row) => [row.child_entity_id, row.parent_entity_id]));
  const securityOf = new Map(securityRels.map((row) => [row.parent_entity_id, row.child_entity_id]));

  const accountRels = await links(supabase, 'FUND_BANK_ACCOUNT', 'parent_entity_id', [fund.id], ...tie);
  const accountIds = accountRels.map((row) => row.child_entity_id);
  const txnRels = await links(supabase, 'ACCOUNT_BANK_TXN', 'parent_entity_id', accountIds, ...tie);
  const txnIds = txnRels.map((row) => row.child_entity_id);
  const accountOfTxn = new Map(txnRels.map((row) => [row.child_entity_id, row.parent_entity_id]));

  const ruleRels = await links(supabase, 'FUND_CASH_RULE', 'parent_entity_id', [fund.id], ...tie);
  const ruleIds = ruleRels.map((row) => row.child_entity_id);
  const adjustmentRels = await links(supabase, 'ADJUSTMENT_FUND', 'child_entity_id', [fund.id], ...tie);
  const adjustmentIds = adjustmentRels.map((row) => row.parent_entity_id);

  const matchTxnRels = await links(supabase, 'MATCH_BANK_TXN', 'child_entity_id', txnIds, ...tie);
  const matchIds = [...new Set(matchTxnRels.map((row) => row.parent_entity_id))];
  const matchFlowRels = await links(supabase, 'MATCH_CASHFLOW', 'parent_entity_id', matchIds, ...tie);

  const securityIds = [...new Set(securityRels.map((row) => row.child_entity_id))];
  const [positions, cashEntities, accountEntities, txnEntities, ruleEntities, matchEntities, adjustmentEntities, securities, clientRules] = await Promise.all([
    activeEntities(supabase, positionIds),
    activeEntities(supabase, cashIds),
    activeEntities(supabase, accountIds),
    activeEntities(supabase, txnIds),
    activeEntities(supabase, ruleIds),
    activeEntities(supabase, matchIds),
    activeEntities(supabase, adjustmentIds),
    activeEntities(supabase, securityIds),
    clientRuleEntities(supabase, fund.client_id ?? null),
  ]);
  const fundRuleIds = new Set(ruleIds);
  const otherClientRules = clientRules.filter((row) => !fundRuleIds.has(row.id));
  const positionName = new Map(positions.map((row) => [row.id, row.entity_name]));
  const positionCode = new Map(positions.map((row) => [row.id, row.entity_code]));
  const securityCode = new Map(securities.map((row) => [row.id, row.entity_code]));
  const activeCash = new Set(cashEntities.map((row) => row.id));
  const activeTxn = new Set(txnEntities.map((row) => row.id));
  const activeMatch = new Set(matchEntities.map((row) => row.id));
  const cashName = new Map(cashEntities.map((row) => [row.id, row]));
  const txnName = new Map(txnEntities.map((row) => [row.id, row]));

  await facts.load(supabase, [
    ...cashIds, ...accountIds, ...txnIds, ...ruleIds, ...matchIds, ...adjustmentIds, ...securityIds, ...otherClientRules.map((row) => row.id),
  ]);

  const fundRules = ruleEntities.flatMap((entity) => {
    const rule = ruleFrom(facts, entity, 'FUND');
    return rule && rule.state !== 'RETIRED' ? [rule] : [];
  });
  // A client rule applies when its level is CLIENT at these dates and its spec names this fund or no fund.
  const ofClient = otherClientRules.flatMap((entity) => {
    if (facts.str(entity.id, 'RULE_LEVEL').toUpperCase() !== 'CLIENT') return [];
    const rule = ruleFrom(facts, entity, 'CLIENT');
    if (!rule || rule.state === 'RETIRED') return [];
    const funds = rule.spec?.fundIds ?? [];
    return funds.length && !funds.includes(fund.id) ? [] : [rule];
  });
  // A fund with no rules of its own runs the standard ones, ahead of the client's.
  const rules: CashRule[] = [...(fundRules.length ? fundRules : DEFAULT_CASH_RULES.map((rule) => ({ ...rule }))), ...ofClient];
  const lag = bankLagDays(rules);

  const accounts: CashAccount[] = accountEntities.map((entity) => ({
    id: entity.id,
    code: entity.entity_code,
    name: facts.str(entity.id, 'BANK_ACCOUNT_LABEL') || entity.entity_name,
    bankName: facts.str(entity.id, 'BANK_NAME'),
    accountNumber: facts.str(entity.id, 'BANK_ACCOUNT_NUMBER'),
  }));

  /** What a description might name a position by: its code, its security's code, CUSIP and ISIN. */
  const keysOf = (positionId: string): string[] => {
    const security = securityOf.get(positionId);
    const keys = [positionCode.get(positionId), security ? securityCode.get(security) : '', security ? facts.str(security, 'CUSIP') : '', security ? facts.str(security, 'ISIN') : ''];
    return [...new Set(keys.map((key) => (key || '').trim()).filter((key) => key.length >= 4))];
  };

  const flows: CashFlowFact[] = [];
  for (const id of activeCash) {
    const named = cashName.get(id);
    const date = day(facts.str(id, 'CASHFLOW_DATE'));
    const amount = facts.num(id, 'AMOUNT');
    const signed = amount == null ? null : settlementAmount(facts.str(id, 'CASHFLOW_TYPE'), amount);
    if (!named || !date || date <= prior || date > periodEnd || signed == null || signed === 0) continue;
    const positionId = positionOfCash.get(id) || '';
    flows.push({
      id,
      code: named.entity_code,
      name: named.entity_name,
      positionId,
      positionName: positionName.get(positionId) || '',
      type: facts.str(id, 'CASHFLOW_TYPE'),
      date,
      amount: signed,
      keys: keysOf(positionId),
    });
  }

  const transactions: BankTxnFact[] = [];
  for (const id of activeTxn) {
    const named = txnName.get(id);
    const date = day(facts.str(id, 'BANK_TXN_DATE'));
    const amount = facts.num(id, 'BANK_TXN_AMOUNT');
    const accountId = accountOfTxn.get(id) || '';
    if (!named || !date || amount == null || !bankDateInPeriod(date, prior, periodEnd, lag)) continue;
    transactions.push({
      id,
      code: named.entity_code,
      accountId,
      date,
      amount,
      description: facts.str(id, 'BANK_TXN_DESCRIPTION') || named.entity_name,
      counterparty: facts.str(id, 'BANK_TXN_COUNTERPARTY'),
      reference: facts.str(id, 'BANK_TXN_REFERENCE'),
    });
  }
  const txnInPeriod = new Set(transactions.map((txn) => txn.id));

  const flowsOfMatch = new Map<string, string[]>();
  for (const rel of matchFlowRels) {
    const list = flowsOfMatch.get(rel.parent_entity_id) ?? [];
    list.push(rel.child_entity_id);
    flowsOfMatch.set(rel.parent_entity_id, list);
  }
  const txnsOfMatch = new Map<string, string[]>();
  for (const rel of matchTxnRels) {
    if (!txnInPeriod.has(rel.child_entity_id)) continue;
    const list = txnsOfMatch.get(rel.parent_entity_id) ?? [];
    list.push(rel.child_entity_id);
    txnsOfMatch.set(rel.parent_entity_id, list);
  }
  const locked: LockedMatch[] = [];
  const rejected: RejectedMatch[] = [];
  for (const [matchId, bankTxnIds] of txnsOfMatch) {
    if (!activeMatch.has(matchId)) continue;
    const status = facts.str(matchId, 'MATCH_STATUS').toUpperCase();
    const kind = kindOf(facts.str(matchId, 'MATCH_RULE')) ?? 'MANUAL';
    const ruleId = facts.str(matchId, 'MATCH_RULE_ID') || null;
    const ordered = [...bankTxnIds].sort();
    if (status === 'APPROVED') {
      locked.push({ id: matchId, kind, bankTxnId: ordered[0], bankTxnIds: ordered, flowIds: flowsOfMatch.get(matchId) ?? [], ruleId });
    } else if (status === 'REJECTED') {
      rejected.push({ id: matchId, kind, ruleId, bankTxnIds: ordered, flowIds: flowsOfMatch.get(matchId) ?? [] });
    }
  }

  const adjustments: CashAdjustment[] = [];
  for (const entity of adjustmentEntities) {
    if (day(facts.str(entity.id, 'ADJ_PERIOD_END')) !== periodEnd) continue;
    const side = facts.str(entity.id, 'ADJ_SIDE').toUpperCase();
    const amount = facts.num(entity.id, 'ADJ_AMOUNT');
    if ((side !== 'POSITION' && side !== 'BANK') || amount == null) continue;
    adjustments.push({
      id: entity.id,
      amount,
      side: side as AdjustmentSide,
      reason: facts.str(entity.id, 'ADJ_REASON') || entity.entity_name,
      status: facts.str(entity.id, 'ADJ_STATUS') || 'POSTED',
    });
  }

  return {
    fundId: fund.id,
    fundCode: fund.entity_code,
    fundName: fund.entity_name,
    clientId: fund.client_id ?? '',
    periodEnd,
    priorPeriodEnd: prior,
    accounts,
    flows,
    transactions,
    rules,
    adjustments,
    locked,
    rejected,
  };
}

export async function loadCashRec(
  supabase: SupabaseClient,
  fundId: string,
  periodEndInput: string | null | undefined,
  todayInput: unknown,
  knowledgeInput: unknown,
): Promise<CashRec> {
  return buildCashRec(await loadCashRecInput(supabase, fundId, periodEndInput, todayInput, knowledgeInput));
}
