/**
 * The Match rules tab: the cash match rules one fund runs, the rules proposed for it waiting for a
 * controller, a rule tried against past periods, and the client's cash rule finder. Read through the
 * public GraphQL schema (cashRules, backtestCashRule, cashRuleFinder; packages/graphql/src/lib/cash-rule-store.ts)
 * and written through proposeCashRule and decideCashRule, which hold maker-checker: a person who did
 * not propose a rule approves it, an approved rule runs in Shadow for a close, then it is turned on.
 * The types mirror what those queries return; the surface may not import the platform's code.
 * Server-safe (no React): read_surface builds the tab through `cashRulesData` too (docs/CASH_RULES.md).
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import { knowledgeArg } from './data';
import { cents, ruleDetail, write, type CashRec, type CashRule, type CashRuleSpec, type CashRuleState, type CashRuleStats } from './cash-rec';

export interface RuleEvidence {
  at?: string;
  describe?: string;
  totals?: BacktestTotals;
  verdict?: { clean: boolean; recurs: boolean; meetsBar: boolean; notes: string[] };
  periods?: Array<{ fund: string; periodEnd: string; readAt: string; pairs: number; cleared: number; clearedAmount: number; handReproduced: number; wrong: number; ambiguous: number }>;
}
export interface RulePending { dateDays: number; amountTolerance: number; maxItems: number; spec: CashRuleSpec | null; proposedBy: string | null; approvals: string[]; loosens: boolean; evidence?: RuleEvidence | null }
export interface RuleListing {
  id: string; name: string; kind: CashRule['kind']; level: 'FUND' | 'CLIENT'; state: CashRuleState; priority: number; describe: string;
  firstPeriod: string | null; proposedBy: string | null; evidence: RuleEvidence | null; pending: RulePending | null; stats: CashRuleStats | null;
}
export interface RuleBook {
  fund: string; periodEnd: string; rules: RuleListing[];
  retired: Array<{ id: string; name: string; describe: string; why: string | null }>;
  viewer?: { id: string; canApprove: boolean };
}
export interface BacktestTotals {
  pairs: number; cleared: number; clearedAmount: number; handReproduced: number; agreesWithApproved: number; wrong: number; unverified: number;
  takenFromOthers: number; ambiguous: number; explainedCount: number; explainedTotal: number; explainedLargest: number; handPairs: number; periodsWithPairs: number; periodsRead: number;
}
export interface BacktestPair {
  fund: string; periodEnd: string; variance: number; why?: string;
  bank: Array<{ id: string; date: string; description: string; counterparty: string; amount: number }>;
  flows: Array<{ id: string; date: string; position: string; type: string; amount: number }>;
  explained: { reason: string; amount: number } | null;
}
export interface Backtest {
  rule: { name: string; describe: string };
  periods: Array<{ fund: string; periodEnd: string; readAt: string; pairs: number; cleared: number; clearedAmount: number; handReproduced: number; wrong: number; unverified: number; ambiguous: number; takenFromOthers: number }>;
  totals: BacktestTotals;
  wrongPairs: BacktestPair[];
  samples: BacktestPair[];
  verdict: { clean: boolean; recurs: boolean; meetsBar: boolean; notes: string[] };
  skipped?: Array<{ fundId: string; reason: string }>;
}
export interface FinderStatus {
  clientId: string | null; ready: boolean; workflowId: string | null; canManage: boolean | null; hasAgent: boolean;
  runs: Array<{ id: string; status: string; startedAt: string | null; finishedAt: string | null; summary: string | null }>;
}
/** What the Try a rule form holds. */
export interface RuleDraft {
  name: string; counterparty: string; words: string; flowType: string; dateDays: string; amountTolerance: string; amountPct: string; maxItems: string;
  shape: NonNullable<CashRuleSpec['shape']>; key: NonNullable<CashRuleSpec['key']>; bankAfterOnly: boolean; reason: string; maxPct: string; first: boolean;
}

export const EMPTY_DRAFT: RuleDraft = {
  name: '', counterparty: '', words: '', flowType: '', dateDays: '0', amountTolerance: '0.01', amountPct: '', maxItems: '1',
  shape: 'ONE', key: 'NONE', bankAfterOnly: false, reason: '', maxPct: '', first: false,
};

export const STATE_LABEL: Record<CashRuleState, string> = { PROPOSED: 'Proposed', SHADOW: 'Shadow', ON: 'On', OFF: 'Off', RETIRED: 'Retired' };
export const STATE_TONE: Record<CashRuleState, string> = { PROPOSED: 'near', SHADOW: 'na', ON: 'ok', OFF: 'na', RETIRED: 'na' };
export const SHAPE_LABEL: Record<RuleDraft['shape'], string> = { ONE: 'One bank line, one cash flow', MANY_FLOWS: 'One bank line, several cash flows', SAME_POSITION: 'Several cash flows of one position', SPLIT: 'One cash flow, several bank lines' };
export const KEY_LABEL: Record<RuleDraft['key'], string> = { NONE: 'No key', REFERENCE: 'Bank reference names the position', IDENTIFIER_IN_DESCRIPTION: 'Description names the loan or security' };

const list = (text: string) => text.split(/[,;\n]/).map((part) => part.trim()).filter(Boolean);
const num = (text: string) => (text.trim() === '' ? undefined : Number(text));

/** The draft as the rule the backtest and the proposal take. */
export function draftRule(draft: RuleDraft): Record<string, unknown> {
  const spec: CashRuleSpec = {
    ...(list(draft.counterparty).length ? { counterparties: list(draft.counterparty) } : {}),
    ...(list(draft.words).length ? { descriptionHas: list(draft.words) } : {}),
    ...(list(draft.flowType).length ? { flowTypes: list(draft.flowType).map((type) => type.toUpperCase().replace(/\s+/g, '_')) } : {}),
    shape: draft.shape,
    ...(draft.key !== 'NONE' ? { key: draft.key } : {}),
    ...(draft.bankAfterOnly ? { bankAfterOnly: true } : {}),
    ...(num(draft.amountPct) ? { amountPct: num(draft.amountPct) } : {}),
    ...(draft.reason.trim() ? { difference: { reason: draft.reason.trim(), side: 'SHORT' as const, ...(num(draft.maxPct) ? { maxPct: num(draft.maxPct) } : {}) } } : {}),
  };
  return {
    name: draft.name.trim() || 'New rule', dateDays: num(draft.dateDays) ?? 0, amountTolerance: num(draft.amountTolerance) ?? 0.01, maxItems: num(draft.maxItems) ?? 1,
    ...(draft.first ? { first: true } : {}), spec,
  };
}

const READ = `query OperationsCashRules($fundId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
  cashRules(fundId: $fundId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
  cashRuleFinder
}`;
const BACKTEST = `query OperationsBacktestCashRule($rule: JSON!, $fundIds: [ID!], $periods: Int, $asOfDate: Date, $knowledgeDate: DateTime) {
  backtestCashRule(rule: $rule, fundIds: $fundIds, periods: $periods, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;
const PROPOSE = `mutation OperationsProposeCashRule($fundId: ID!, $ruleId: ID, $rule: JSON!, $periods: Int, $reason: String, $asOfDate: Date) {
  proposeCashRule(fundId: $fundId, ruleId: $ruleId, rule: $rule, periods: $periods, reason: $reason, asOfDate: $asOfDate)
}`;
const DECIDE = `mutation OperationsDecideCashRule($fundId: ID!, $ruleId: ID!, $action: String!, $note: String, $firstPeriod: Date, $asOfDate: Date) {
  decideCashRule(fundId: $fundId, ruleId: $ruleId, action: $action, note: $note, firstPeriod: $firstPeriod, asOfDate: $asOfDate)
}`;
const SET_UP = `mutation OperationsSetUpCashRuleFinder { setUpCashRuleFinder }`;
const ASK = `mutation OperationsAskCashRuleFinder($fundIds: [ID!], $periods: Int, $focus: String) { askCashRuleFinder(fundIds: $fundIds, periods: $periods, focus: $focus) }`;

/** The fund's rules and the client's rule finder, at the user's dates. */
export async function loadCashRules(host: SurfaceHost, fundId: string): Promise<{ book: RuleBook | null; finder: FinderStatus | null; error: string | null }> {
  const r = await host.query<{ cashRules: RuleBook; cashRuleFinder: FinderStatus }>(READ, { fundId, asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) return { book: null, finder: null, error: r.error.message };
  return { book: r.data?.cashRules ?? null, finder: r.data?.cashRuleFinder ?? null, error: r.data?.cashRules ? null : 'Nothing came back.' };
}

export async function backtestDraft(host: SurfaceHost, fundId: string, draft: RuleDraft, periods: number): Promise<Backtest> {
  const r = await host.query<{ backtestCashRule: Backtest }>(BACKTEST, { rule: draftRule(draft), fundIds: [fundId], periods, asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) throw new Error(r.error.message);
  if (!r.data?.backtestCashRule) throw new Error('Nothing came back.');
  return r.data.backtestCashRule;
}

export function proposeDraft(host: SurfaceHost, fundId: string, draft: RuleDraft, periods: number, reason: string): Promise<void> {
  if (!reason.trim()) return Promise.reject(new Error('Say what the rule is for, so the controller can check it.'));
  return write(host, PROPOSE, { fundId, ruleId: null, rule: draftRule(draft), periods, reason: reason.trim() });
}

export type RuleAction = 'APPROVE' | 'REJECT' | 'TURN_ON' | 'TURN_OFF' | 'RETIRE';
export const decideRule = (host: SurfaceHost, fundId: string, ruleId: string, action: RuleAction, note: string | null, firstPeriod: string | null = null) =>
  write(host, DECIDE, { fundId, ruleId, action, note: note?.trim() || null, firstPeriod });

export async function setUpFinder(host: SurfaceHost): Promise<void> {
  const r = await host.mutate(SET_UP, {});
  if (r.error) throw new Error(r.error.message);
}
export async function askFinder(host: SurfaceHost, fundId: string | null, periods: number, focus: string): Promise<void> {
  const r = await host.mutate(ASK, { fundIds: fundId ? [fundId] : null, periods, focus: focus.trim() || null });
  if (r.error) throw new Error(r.error.message);
}

/** What a rule does, in words: the platform's for a client rule, the kind's for a standard one. */
export function ruleWords(rule: Pick<RuleListing, 'kind' | 'describe' | 'name'>): string {
  return rule.kind === 'CUSTOM' ? rule.describe : ruleDetail({ kind: rule.kind } as CashRule);
}

const cap = <T,>(rows: readonly T[], n: number) => ({ shown: rows.slice(0, n), more: Math.max(0, rows.length - n) });

/**
 * The Match rules tab as it tells it: what waits for a decision first (with the evidence each was
 * proposed on), then the rules in the order they run with this period's work, the rules turned down,
 * and the rule finder. No ids.
 */
export function cashRulesData(book: RuleBook, rec: CashRec | null, finder: FinderStatus | null): Record<string, unknown> {
  const evidence = (e: RuleEvidence | null | undefined) => (e?.totals ? {
    backtestAt: e.at ?? null, periodsRead: e.totals.periodsRead, periodsWithPairs: e.totals.periodsWithPairs, pairs: e.totals.pairs, cleared: e.totals.cleared,
    clearedAmount: e.totals.clearedAmount, handPairsReproduced: e.totals.handReproduced, wrongPairs: e.totals.wrong, stoodDown: e.totals.ambiguous,
    takenFromOtherRules: e.totals.takenFromOthers, explainedDifferences: e.totals.explainedCount, explainedTotal: e.totals.explainedTotal,
    meetsBar: e.verdict?.meetsBar ?? null, notes: e.verdict?.notes ?? [],
  } : null);
  const waiting = book.rules.filter((r) => r.state === 'PROPOSED' || r.pending);
  const running = book.rules.filter((r) => r.state !== 'PROPOSED');
  const shadowRows = rec?.shadow ?? [];
  const shadow = cap(shadowRows, 20);
  const txnById = new Map((rec?.transactions ?? []).map((t) => [t.id, t]));
  const flowById = new Map((rec?.flows ?? []).map((f) => [f.id, f]));
  return {
    fund: book.fund, periodEnd: book.periodEnd,
    counts: {
      waitingForDecision: waiting.length, on: running.filter((r) => r.state === 'ON').length, inShadow: running.filter((r) => r.state === 'SHADOW').length,
      off: running.filter((r) => r.state === 'OFF').length, turnedDown: book.retired.length, shadowPairsThisPeriod: shadowRows.length,
    },
    viewerCanApprove: book.viewer?.canApprove ?? null,
    waitingForDecision: waiting.map((r) => ({
      rule: r.name, what: r.pending ? 'A change to a rule in use' : 'A new rule', describe: ruleWords(r), level: r.level === 'CLIENT' ? 'Client' : 'Fund',
      proposedByViewer: Boolean(book.viewer?.id && (r.pending?.proposedBy ?? r.proposedBy) === book.viewer.id),
      ...(r.pending ? { change: { windowBusinessDays: r.pending.dateDays, amountTolerance: r.pending.amountTolerance, maxItems: r.pending.maxItems, loosens: r.pending.loosens, approvalsSoFar: r.pending.approvals.length, approvalsNeeded: r.pending.loosens ? 2 : 1 } } : {}),
      evidence: evidence(r.pending ? r.pending.evidence : r.evidence),
    })),
    rulesInOrder: running.map((r, index) => ({
      order: index + 1, rule: r.name, state: STATE_LABEL[r.state], level: r.level === 'CLIENT' ? 'Client' : 'Fund', describe: ruleWords(r), firstPeriod: r.firstPeriod,
      thisPeriod: r.stats ? { proposed: r.stats.proposed, approved: r.stats.approved, wouldPairInShadow: r.stats.shadow, stoodDown: r.stats.ambiguous, unmatchedByPeople: r.stats.unmatched } : null,
    })),
    shadowPairs: shadow.shown.map((row) => ({
      rule: row.ruleName, bankAmount: row.bankAmount, variance: row.variance,
      bank: row.bankTxnIds.flatMap((id) => { const t = txnById.get(id); return t ? [`${t.description || t.code} ${t.date} ${cents(t.amount)}`] : []; }),
      cashFlows: row.flowIds.flatMap((id) => { const f = flowById.get(id); return f ? [`${f.positionName || f.name} ${f.date} ${cents(f.amount)}`] : []; }),
      ...(row.explained ? { explained: row.explained } : {}),
    })),
    moreShadowPairs: shadow.more,
    turnedDown: book.retired.map((r) => ({ rule: r.name, describe: r.describe, why: r.why })),
    ruleFinder: finder ? {
      setUp: finder.ready, latestRuns: finder.runs.map((run) => ({ status: run.status, started: run.startedAt, finished: run.finishedAt, summary: run.summary })),
    } : null,
  };
}
