/**
 * Cash match rules beyond the fund's standard six: reading past periods for the backtest and the break
 * plan, proposing a rule or a change to one, and deciding it under maker-checker (docs/CASH_RULES.md).
 *
 * Who may decide: a person who holds accounting.approve in the rule's client and did not propose the
 * rule or the change. A change that loosens a rule in use (a wider window, a larger tolerance or band,
 * more items, a narrower scope removed) needs two such people. Turning a rule off needs only the right
 * to edit records, so a bad rule can be stopped at once.
 *
 * Every write is a dated value from the As Of date, so a period read at an earlier As Of or Known sees
 * the rules as they stood then. Certified periods are never re-matched: their approved pairs are kept,
 * and a rule only proposes on what is still open.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  MAX_RULE_ITEMS, buildCashRec,
  type CashRule, type CashRulePending, type CashRuleSpec, type CashRuleState,
} from './cash-rec';
import { loadCashRecInput } from './cash-rec-store';
import { backtestCashRule, describeRule, evidenceSummary, planCashBreaks, type BacktestResult, type BreakPlan, type CandidateRule, type FinderPeriod } from './cash-rule-finder';
import { certificationAt } from './certification-store';
import { asOfDate, knowledgeInstant, links, read, valuesFor, type Def } from './fund-surface';
import { createRecord, setAttributes, today } from './rec-actions';

const CLOSE_PROCESS = 'FUND_CLOSE';
/** At most this many funds and periods in one backtest or plan: each period is a full read. */
export const MAX_FINDER_FUNDS = 8;
export const MAX_FINDER_PERIODS = 6;
export const DEFAULT_FINDER_PERIODS = 4;

const day = (value: string) => value.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '';

async function defsFor(supabase: SupabaseClient, codes: string[]): Promise<Map<string, Def>> {
  const { data, error } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', codes);
  if (error) throw new Error(error.message);
  return new Map((data || []).map((row: { id: string; attribute_code: string }) => [row.attribute_code, { id: row.id, code: row.attribute_code }]));
}

/**
 * The Known a period was certified at, and the date it was certified: the certification in force at the
 * reader's Known. Null when the period is not certified then.
 */
async function certifiedAt(supabase: SupabaseClient, fundId: string, periodEnd: string, asOf: string, knowledge: string): Promise<{ knownAt: string; date: string } | null> {
  const closes = await links(supabase, 'CLOSE_FUND', 'child_entity_id', [fundId], asOf, knowledge);
  const closeIds = closes.map((row) => row.parent_entity_id);
  if (!closeIds.length) return null;
  const defs = await defsFor(supabase, ['CLOSE_PERIOD_END', 'CLOSE_CERTIFIED_AT']);
  const values = await valuesFor(supabase, closeIds, defs, asOf, knowledge);
  const closeId = closeIds.find((id) => day(read(values, id, defs.get('CLOSE_PERIOD_END'))?.golden_value ?? '') === periodEnd);
  if (!closeId) return null;
  const date = day(read(values, closeId, defs.get('CLOSE_CERTIFIED_AT'))?.golden_value ?? '');
  if (!date) return null;
  const certification = await certificationAt(supabase, CLOSE_PROCESS, closeId, periodEnd, knowledge).catch(() => null);
  return { knownAt: certification?.knowledgeAt || knowledgeInstant(date), date };
}

/** The funds to read: those named, or the client's funds with a bank account. */
async function finderFunds(supabase: SupabaseClient, fundIds: string[] | null | undefined, asOf: string, knowledge: string): Promise<string[]> {
  const named = [...new Set((fundIds || []).map(String).filter(Boolean))];
  if (named.length) return named.slice(0, MAX_FINDER_FUNDS);
  const { data, error } = await supabase.from('master_entities').select('id, is_active').eq('domain_code', 'FUND').limit(400);
  if (error) throw new Error(error.message);
  const funds = ((data || []) as Array<{ id: string; is_active?: boolean }>).filter((row) => row.is_active !== false).map((row) => row.id);
  const accounts = await links(supabase, 'FUND_BANK_ACCOUNT', 'parent_entity_id', funds, asOf, knowledge);
  return [...new Set(accounts.map((row) => row.parent_entity_id))].slice(0, MAX_FINDER_FUNDS);
}

export interface FinderScope {
  fundIds?: string[] | null;
  periods?: number | null;
  asOf?: unknown;
  knowledge?: unknown;
}

/**
 * Each fund's last N periods, newest first: the period now closing at the reader's dates, then each
 * earlier one, each read as it stood when certified (As Of the certification date, Known its instant).
 */
export async function loadFinderPeriods(supabase: SupabaseClient, scope: FinderScope): Promise<{ periods: FinderPeriod[]; skipped: Array<{ fundId: string; reason: string }> }> {
  const asOf = asOfDate(scope.asOf);
  const knowledge = knowledgeInstant(scope.knowledge);
  const count = Math.max(1, Math.min(MAX_FINDER_PERIODS, Math.floor(Number(scope.periods) || DEFAULT_FINDER_PERIODS)));
  const funds = await finderFunds(supabase, scope.fundIds, asOf, knowledge);
  const periods: FinderPeriod[] = [];
  const skipped: Array<{ fundId: string; reason: string }> = [];
  for (const fundId of funds) {
    try {
      let current = await loadCashRecInput(supabase, fundId, null, asOf, knowledge);
      let periodEnd = current.periodEnd;
      for (let index = 0; index < count && periodEnd; index += 1) {
        const certified = await certifiedAt(supabase, current.fundId, periodEnd, asOf, knowledge);
        const input = certified
          ? await loadCashRecInput(supabase, current.fundId, periodEnd, certified.date < asOf ? certified.date : asOf, certified.knownAt)
          : index === 0 ? current : await loadCashRecInput(supabase, current.fundId, periodEnd, asOf, knowledge);
        if (input.flows.length || input.transactions.length) {
          periods.push({ fundId: input.fundId, fundName: input.fundName, periodEnd, readAt: certified ? 'CERTIFIED' : 'CURRENT', knownAt: certified?.knownAt ?? knowledge, input });
        }
        current = input;
        periodEnd = input.priorPeriodEnd;
      }
    } catch (error) {
      skipped.push({ fundId, reason: error instanceof Error ? error.message : 'Could not be read.' });
    }
  }
  return { periods, skipped };
}

/** A candidate as the backtest takes it, from loose input (a tool's arguments, a form). */
export function candidateFrom(raw: Record<string, unknown>): CandidateRule {
  const spec = (raw.spec && typeof raw.spec === 'object' ? raw.spec : {}) as CashRuleSpec;
  const list = (value: unknown) => (Array.isArray(value) ? value.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 40) : undefined);
  const cleaned: CashRuleSpec = {
    ...(list(spec.fundIds)?.length ? { fundIds: list(spec.fundIds) } : {}),
    ...(list(spec.accountIds)?.length ? { accountIds: list(spec.accountIds) } : {}),
    ...(list(spec.flowTypes)?.length ? { flowTypes: list(spec.flowTypes) } : {}),
    ...(list(spec.positionIds)?.length ? { positionIds: list(spec.positionIds) } : {}),
    ...(list(spec.counterparties)?.length ? { counterparties: list(spec.counterparties) } : {}),
    ...(list(spec.descriptionHas)?.length ? { descriptionHas: list(spec.descriptionHas) } : {}),
    ...(spec.key && spec.key !== 'NONE' ? { key: spec.key } : {}),
    shape: spec.shape || 'ONE',
    ...(spec.bankAfterOnly ? { bankAfterOnly: true } : {}),
    ...(Number(spec.amountPct) > 0 ? { amountPct: Math.min(50, Number(spec.amountPct)) } : {}),
    ...(spec.difference && String(spec.difference.reason || '').trim() ? {
      difference: {
        reason: String(spec.difference.reason).trim().slice(0, 80),
        side: spec.difference.side || 'SHORT',
        ...(Number(spec.difference.maxPct) > 0 ? { maxPct: Math.min(50, Number(spec.difference.maxPct)) } : {}),
        ...(Number(spec.difference.maxAmount) > 0 ? { maxAmount: Number(spec.difference.maxAmount) } : {}),
      },
    } : {}),
  };
  return {
    id: raw.ruleId ? String(raw.ruleId) : null,
    name: String(raw.name || '').trim().slice(0, 80) || 'New rule',
    dateDays: Math.max(0, Math.min(30, Math.floor(Number(raw.dateDays) || 0))),
    amountTolerance: Math.max(0.01, Number(raw.amountTolerance) || 0.01),
    maxItems: Math.max(1, Math.min(MAX_RULE_ITEMS, Math.floor(Number(raw.maxItems) || 1))),
    spec: cleaned,
    firstPeriod: raw.firstPeriod ? day(String(raw.firstPeriod)) || null : null,
    ...(raw.first === true || raw.first === 'true' ? { first: true } : {}),
  };
}

export async function backtestRule(supabase: SupabaseClient, candidate: CandidateRule, scope: FinderScope): Promise<BacktestResult & { skipped: Array<{ fundId: string; reason: string }> }> {
  const { periods, skipped } = await loadFinderPeriods(supabase, scope);
  return { ...backtestCashRule(candidate, periods), skipped };
}

export async function loadBreakPlan(supabase: SupabaseClient, scope: FinderScope & { limit?: number | null }): Promise<BreakPlan & { skipped: Array<{ fundId: string; reason: string }> }> {
  const { periods, skipped } = await loadFinderPeriods(supabase, scope);
  return { ...planCashBreaks(periods, { limit: scope.limit ?? undefined }), skipped };
}

// ---------------------------------------------------------------------------
// Rules: list, propose, decide
// ---------------------------------------------------------------------------

export interface RuleListing {
  id: string;
  name: string;
  kind: string;
  level: 'FUND' | 'CLIENT';
  state: CashRuleState;
  priority: number;
  describe: string;
  firstPeriod: string | null;
  proposedBy: string | null;
  evidence: unknown;
  pending: CashRulePending | null;
  stats: { proposed: number; approved: number; shadow: number; ambiguous: number; unmatched: number } | null;
}

/** A rule's state, reading an old rule with none as On or Off by its switch. */
export function stateOfRule(rule: CashRule): CashRuleState {
  return rule.state ?? (rule.enabled ? 'ON' : 'OFF');
}

/**
 * The fund's rules and the client's, every state, for the agent and the Match rules tab. Rejected and
 * retired proposals of the client are listed too, with why, so the agent does not propose them again.
 */
export async function listCashRules(supabase: SupabaseClient, fundId: string, asOfInput: unknown, knowledgeInput: unknown): Promise<{ fund: string; periodEnd: string; rules: RuleListing[]; retired: Array<{ id: string; name: string; describe: string; why: string | null }> }> {
  const input = await loadCashRecInput(supabase, fundId, null, asOfInput, knowledgeInput);
  const rec = buildCashRec(input);
  const retired = await retiredClientRules(supabase, input.clientId, asOfDate(asOfInput), knowledgeInstant(knowledgeInput));
  return {
    fund: rec.fundName,
    periodEnd: rec.periodEnd,
    rules: rec.rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      kind: rule.kind,
      level: rule.level ?? 'FUND',
      state: stateOfRule(rule),
      priority: rule.priority,
      describe: describeRule(rule),
      firstPeriod: rule.firstPeriod ?? null,
      proposedBy: rule.proposedBy ?? null,
      evidence: rule.evidence ?? null,
      pending: rule.pending ?? null,
      stats: rec.ruleStats[rule.id] ?? null,
    })),
    retired,
  };
}

async function retiredClientRules(supabase: SupabaseClient, clientId: string, asOf: string, knowledge: string) {
  if (!clientId) return [];
  const { data, error } = await supabase.from('master_entities').select('id, entity_name').eq('domain_code', 'CASH_MATCH_RULE').eq('client_id', clientId).limit(500);
  if (error) throw new Error(error.message);
  const rows = (data || []) as Array<{ id: string; entity_name: string }>;
  const defs = await defsFor(supabase, ['RULE_STATE', 'RULE_SPEC', 'RULE_DECISION_NOTE']);
  const values = await valuesFor(supabase, rows.map((row) => row.id), defs, asOf, knowledge);
  return rows.filter((row) => (read(values, row.id, defs.get('RULE_STATE'))?.golden_value ?? '').toUpperCase() === 'RETIRED').slice(0, 30).map((row) => {
    let spec: CashRuleSpec | null = null;
    try { spec = JSON.parse(read(values, row.id, defs.get('RULE_SPEC'))?.golden_value || 'null'); } catch { spec = null; }
    return { id: row.id, name: row.entity_name, describe: describeRule({ kind: 'CUSTOM', name: row.entity_name, dateDays: 0, amountTolerance: 0.01, maxItems: 1, spec }), why: read(values, row.id, defs.get('RULE_DECISION_NOTE'))?.golden_value || null };
  });
}

/** Whether the caller holds a right in a client. */
async function holds(supabase: SupabaseClient, clientId: string, permission: string): Promise<boolean> {
  const { data, error } = await supabase.schema('tenancy').rpc('has_permission', { p_client_id: clientId, p_permission_code: permission });
  if (error) throw new Error(error.message);
  return data === true;
}

/** The person behind the call: the signed-in user's id. */
export async function callerId(supabase: SupabaseClient): Promise<string> {
  const { data } = await supabase.auth.getUser();
  return data?.user?.id ?? '';
}

const stamp = (value: string) => value.replace(/-/g, '');
const unique = () => Math.random().toString(36).slice(2, 8).toUpperCase();

/** Whether a change makes a rule match more than it did: anything that widens what it accepts. */
export function loosens(before: Pick<CashRule, 'dateDays' | 'amountTolerance' | 'maxItems' | 'spec'>, after: Pick<CandidateRule, 'dateDays' | 'amountTolerance' | 'maxItems' | 'spec'>): boolean {
  const was = before.spec ?? {};
  const now = after.spec ?? {};
  if (after.dateDays > before.dateDays || after.amountTolerance > before.amountTolerance + 1e-9 || after.maxItems > before.maxItems) return true;
  if ((now.amountPct ?? 0) > (was.amountPct ?? 0)) return true;
  if (was.bankAfterOnly && !now.bankAfterOnly) return true;
  const narrowedBy = (key: keyof CashRuleSpec) => {
    const old = (was[key] as string[] | undefined) ?? [];
    const next = (now[key] as string[] | undefined) ?? [];
    if (!old.length) return false;
    return !next.length || next.some((item) => !old.includes(item));
  };
  if (['accountIds', 'flowTypes', 'positionIds', 'counterparties', 'descriptionHas', 'fundIds'].some((key) => narrowedBy(key as keyof CashRuleSpec))) return true;
  if ((was.key ?? 'NONE') !== 'NONE' && (now.key ?? 'NONE') !== was.key) return true;
  const oldBand = was.difference;
  const newBand = now.difference;
  if (newBand && !oldBand) return true;
  if (newBand && oldBand) {
    if ((newBand.maxPct ?? 0) > (oldBand.maxPct ?? 0) || (newBand.maxAmount ?? 0) > (oldBand.maxAmount ?? 0)) return true;
    if (oldBand.side !== 'EITHER' && newBand.side !== oldBand.side) return true;
  }
  return false;
}

export interface ProposeInput {
  fundId: string;
  /** The rule to change; absent for a new rule. */
  ruleId?: string | null;
  rule: Record<string, unknown>;
  /** The funds the backtest reads. Absent: this fund. */
  backtestFundIds?: string[] | null;
  periods?: number | null;
  /** Why the rule is wanted, kept on the record. */
  reason?: string | null;
  /** Who proposed it, as the record says it ("the cash rule finder, run …"). The caller's id is kept as well. */
  madeBy?: string | null;
}

/**
 * Proposes a new client rule, or a change to a rule in use. The backtest is run here, not taken from the
 * caller, and kept on the rule. A proposal changes no pairing: a new rule waits as Proposed and a change
 * waits as the rule's pending change, until a controller who did not propose it approves.
 */
export async function proposeCashRule(supabase: SupabaseClient, input: ProposeInput, asOf: string = today(), knowledge: unknown = null) {
  const by = await callerId(supabase);
  const recInput = await loadCashRecInput(supabase, input.fundId, null, asOf, knowledge);
  const candidate = candidateFrom({ ...input.rule, ruleId: input.ruleId ?? null });
  const existing = input.ruleId ? recInput.rules.find((rule) => rule.id === input.ruleId) ?? null : null;
  if (input.ruleId && !existing) throw new Error('That rule is not one of this fund\'s rules at these dates.');
  if (existing && existing.kind !== 'CUSTOM' && candidate.spec && Object.keys(candidate.spec).some((key) => key !== 'shape')) {
    throw new Error(`${existing.name} is a standard rule: only its window, tolerance and item count can change. Propose a new rule for the rest.`);
  }
  if (existing && !existing.persisted) throw new Error('The fund still runs the standard rules. Reorder or switch one on the Match rules tab first, so the fund has its own copy to change.');
  const result = await backtestRule(supabase, existing ? { ...candidate, kind: existing.kind, priority: existing.priority, spec: existing.kind === 'CUSTOM' ? candidate.spec : null } : candidate, {
    fundIds: input.backtestFundIds?.length ? input.backtestFundIds : [recInput.fundId], periods: input.periods, asOf, knowledge,
  });
  const evidence = evidenceSummary(result, asOf);
  const describe = existing && existing.kind !== 'CUSTOM' ? `${existing.name}: ${candidate.dateDays} business days, ${candidate.amountTolerance} tolerance, up to ${candidate.maxItems} items.` : result.rule.describe;
  const madeBy = String(input.madeBy || '').trim().slice(0, 200);

  if (existing) {
    if (existing.pending) throw new Error(`${existing.name} already has a change waiting for approval. Approve or reject it first.`);
    const pending: CashRulePending = {
      dateDays: candidate.dateDays,
      amountTolerance: candidate.amountTolerance,
      maxItems: candidate.maxItems,
      spec: existing.kind === 'CUSTOM' ? candidate.spec : null,
      proposedBy: by || madeBy || null,
      approvals: [],
      loosens: loosens(existing, candidate),
      evidence,
    };
    await setAttributes(supabase, existing.id, { RULE_PENDING: JSON.stringify(pending), RULE_PROPOSED_BY: by || madeBy || 'unknown' }, asOf);
    return {
      fund: recInput.fundName, ruleId: existing.id, rule: existing.name, describe, change: true, loosens: pending.loosens,
      approvalsNeeded: pending.loosens ? 2 : 1, backtest: { totals: result.totals, verdict: result.verdict, wrongPairs: result.wrongPairs.slice(0, 3) },
    };
  }

  if (!recInput.clientId) throw new Error('This fund has no client, so a rule cannot be saved for it.');
  // A rule asked to go first sits ahead of every rule in place; otherwise it picks up leftovers.
  const priority = candidate.first
    ? Math.max(1, recInput.rules.reduce((min, rule) => Math.min(min, rule.priority), 1000) - 5)
    : Math.max(100, recInput.rules.reduce((max, rule) => Math.max(max, rule.priority), 0) + 10);
  const description = [madeBy ? `Proposed by ${madeBy}.` : '', String(input.reason || '').trim()].filter(Boolean).join(' ').slice(0, 2000) || describe;
  const ruleId = await createRecord(supabase, {
    code: `${recInput.fundCode}-RULE-${stamp(asOf)}-${unique()}`,
    name: candidate.name,
    domainCode: 'CASH_MATCH_RULE',
    templateCode: 'CASH_MATCH_RULE_STANDARD',
    description,
    clientId: recInput.clientId,
    attributes: {
      RULE_KIND: 'CUSTOM',
      RULE_STATE: 'PROPOSED',
      RULE_LEVEL: 'CLIENT',
      RULE_PRIORITY: String(priority),
      RULE_ENABLED: 'false',
      RULE_DATE_DAYS: String(candidate.dateDays),
      RULE_AMOUNT_TOLERANCE: String(candidate.amountTolerance),
      RULE_MAX_ITEMS: String(candidate.maxItems),
      RULE_SPEC: JSON.stringify(candidate.spec ?? {}),
      ...(candidate.firstPeriod ? { RULE_FIRST_PERIOD: candidate.firstPeriod } : {}),
      RULE_EVIDENCE: JSON.stringify(evidence),
      RULE_PROPOSED_BY: by || madeBy || 'unknown',
    },
    links: [],
    validFrom: asOf,
  });
  return {
    fund: recInput.fundName, ruleId, rule: candidate.name, describe, change: false, state: 'PROPOSED',
    backtest: { totals: result.totals, verdict: result.verdict, wrongPairs: result.wrongPairs.slice(0, 3) },
  };
}

export type RuleAction = 'APPROVE' | 'REJECT' | 'TURN_ON' | 'TURN_OFF' | 'RETIRE';

export interface DecideInput {
  fundId: string;
  ruleId: string;
  action: RuleAction;
  /** Why: required to reject, to retire, and to turn a rule on when its shadow close shows wrong pairs. */
  note?: string | null;
  /** The first period end a rule being approved applies to. Absent: the one it was proposed with, else the period now closing. */
  firstPeriod?: string | null;
}

/** The one place a rule's state or pending change is decided. */
export async function decideCashRule(supabase: SupabaseClient, input: DecideInput, asOf: string = today(), knowledge: unknown = null) {
  const by = await callerId(supabase);
  const recInput = await loadCashRecInput(supabase, input.fundId, null, asOf, knowledge);
  const rule = recInput.rules.find((row) => row.id === input.ruleId);
  if (!rule || !rule.persisted) throw new Error('That rule is not one of this fund\'s saved rules at these dates.');
  const state = stateOfRule(rule);
  const note = String(input.note || '').trim();
  const clientId = recInput.clientId;
  const needApprover = async () => {
    if (!clientId || !(await holds(supabase, clientId, 'accounting.approve'))) {
      throw new Error('Approving or turning on a match rule needs the accounting.approve right in this client (the Controller profile holds it).');
    }
  };

  switch (input.action) {
    case 'APPROVE': {
      await needApprover();
      if (rule.pending) {
        const pending = rule.pending;
        if (by && (pending.proposedBy === by || pending.approvals.includes(by))) {
          throw new Error(pending.proposedBy === by ? 'You proposed this change, so someone else must approve it.' : 'You have already approved this change. It needs a second approver.');
        }
        const approvals = [...pending.approvals, by || 'unknown'];
        if (pending.loosens && approvals.length < 2) {
          await setAttributes(supabase, rule.id, { RULE_PENDING: JSON.stringify({ ...pending, approvals }) }, asOf);
          return { fund: recInput.fundName, ruleId: rule.id, rule: rule.name, outcome: 'NEEDS_SECOND_APPROVER', approvals: approvals.length };
        }
        await setAttributes(supabase, rule.id, {
          RULE_DATE_DAYS: String(pending.dateDays),
          RULE_AMOUNT_TOLERANCE: String(pending.amountTolerance),
          RULE_MAX_ITEMS: String(pending.maxItems),
          ...(rule.kind === 'CUSTOM' ? { RULE_SPEC: JSON.stringify(pending.spec ?? {}) } : {}),
          ...(pending.evidence ? { RULE_EVIDENCE: JSON.stringify(pending.evidence) } : {}),
          RULE_PENDING: 'null',
        }, asOf);
        return { fund: recInput.fundName, ruleId: rule.id, rule: rule.name, outcome: 'CHANGE_APPLIED', approvals: approvals.length };
      }
      if (state !== 'PROPOSED') throw new Error(`${rule.name} is ${state.toLowerCase()}, not waiting for approval.`);
      if (by && rule.proposedBy === by) throw new Error('You proposed this rule, so someone else must approve it.');
      const firstPeriod = day(String(input.firstPeriod || '')) || rule.firstPeriod || recInput.periodEnd;
      await setAttributes(supabase, rule.id, { RULE_STATE: 'SHADOW', RULE_ENABLED: 'true', RULE_FIRST_PERIOD: firstPeriod }, asOf);
      return { fund: recInput.fundName, ruleId: rule.id, rule: rule.name, outcome: 'SHADOW', firstPeriod };
    }
    case 'REJECT': {
      await needApprover();
      if (!note) throw new Error('Say why the rule or change is rejected: the finder reads it before it proposes again.');
      if (rule.pending) {
        await setAttributes(supabase, rule.id, { RULE_PENDING: 'null', RULE_DECISION_NOTE: `Change rejected: ${note}`.slice(0, 1000) }, asOf);
        return { fund: recInput.fundName, ruleId: rule.id, rule: rule.name, outcome: 'CHANGE_REJECTED' };
      }
      if (state !== 'PROPOSED') throw new Error(`${rule.name} is ${state.toLowerCase()}, not waiting for approval.`);
      await setAttributes(supabase, rule.id, { RULE_STATE: 'RETIRED', RULE_ENABLED: 'false', RULE_DECISION_NOTE: `Rejected: ${note}`.slice(0, 1000) }, asOf);
      return { fund: recInput.fundName, ruleId: rule.id, rule: rule.name, outcome: 'RETIRED' };
    }
    case 'TURN_ON': {
      await needApprover();
      if (state !== 'SHADOW' && state !== 'OFF') throw new Error(`${rule.name} is ${state.toLowerCase()}. Only a rule in Shadow or Off can be turned on.`);
      // The close it ran in shadow: what it would have paired against what people did.
      const check = await backtestRule(supabase, { id: rule.id, name: rule.name, dateDays: rule.dateDays, amountTolerance: rule.amountTolerance, maxItems: rule.maxItems, spec: rule.spec ?? null }, { fundIds: [recInput.fundId], periods: 1, asOf, knowledge });
      if (check.totals.wrong > 0 && !note) {
        throw new Error(`In ${check.periods[0]?.periodEnd ?? 'its shadow close'} it would have made ${check.totals.wrong} pair${check.totals.wrong === 1 ? '' : 's'} that differ from what people approved. Look at them, and give a reason to turn it on anyway.`);
      }
      await setAttributes(supabase, rule.id, { RULE_STATE: 'ON', RULE_ENABLED: 'true', ...(note ? { RULE_DECISION_NOTE: `Turned on: ${note}`.slice(0, 1000) } : {}) }, asOf);
      return { fund: recInput.fundName, ruleId: rule.id, rule: rule.name, outcome: 'ON', shadowClose: check.totals };
    }
    case 'TURN_OFF': {
      if (state !== 'ON' && state !== 'SHADOW') throw new Error(`${rule.name} is already ${state.toLowerCase()}.`);
      await setAttributes(supabase, rule.id, { RULE_STATE: 'OFF', RULE_ENABLED: 'false' }, asOf);
      return { fund: recInput.fundName, ruleId: rule.id, rule: rule.name, outcome: 'OFF' };
    }
    case 'RETIRE': {
      if (state !== 'OFF' && state !== 'PROPOSED') throw new Error(`Turn ${rule.name} off before retiring it.`);
      if (!note) throw new Error('Say why the rule is retired.');
      await setAttributes(supabase, rule.id, { RULE_STATE: 'RETIRED', RULE_ENABLED: 'false', RULE_DECISION_NOTE: `Retired: ${note}`.slice(0, 1000) }, asOf);
      return { fund: recInput.fundName, ruleId: rule.id, rule: rule.name, outcome: 'RETIRED' };
    }
    default:
      throw new Error('action is APPROVE, REJECT, TURN_ON, TURN_OFF or RETIRE.');
  }
}

