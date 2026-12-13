/**
 * One fund's cash reconciliation for its period now closing: bank transactions against the
 * positional cash flows they settle, the pairs the match rules propose, the approved pairs, the
 * adjustments and the tie-out. Read through the public GraphQL schema (cashRec,
 * packages/graphql/src/lib/cash-rec-store.ts) with the user's As Of and Knowledge dates, and
 * written through the same actions the assistant uses (packages/graphql/src/lib/rec-actions.ts).
 * The types mirror what that query returns; the surface may not import the platform's code.
 * Server-safe (no React): read_surface reads a fund's reconciliation through `loadCashRec` too.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import { knowledgeArg } from './data';

export type CashRuleKind = 'EXACT' | 'DATE_DELAY' | 'DOLLAR_VARIANCE' | 'DATE_VARIANCE' | 'MULTI_POSITION' | 'MULTI' | 'CUSTOM' | 'MANUAL';
export type CashRuleState = 'PROPOSED' | 'SHADOW' | 'ON' | 'OFF' | 'RETIRED';
export type CashStatus = 'OPEN' | 'PROPOSED' | 'APPROVED';
export type AdjustmentSide = 'POSITION' | 'BANK';

export interface CashRuleSpec {
  fundIds?: string[]; accountIds?: string[]; flowTypes?: string[]; positionIds?: string[]; counterparties?: string[]; descriptionHas?: string[];
  key?: 'NONE' | 'REFERENCE' | 'IDENTIFIER_IN_DESCRIPTION'; shape?: 'ONE' | 'MANY_FLOWS' | 'SAME_POSITION' | 'SPLIT'; bankAfterOnly?: boolean; amountPct?: number;
  difference?: { reason: string; side?: 'SHORT' | 'OVER' | 'EITHER'; maxPct?: number; maxAmount?: number };
}
export interface CashRule {
  id: string; kind: CashRuleKind; name: string; priority: number; enabled: boolean; dateDays: number; amountTolerance: number; maxItems: number; persisted: boolean;
  /** Absent in a read from before rule states: On when enabled. */
  state?: CashRuleState; level?: 'FUND' | 'CLIENT'; firstPeriod?: string | null; spec?: CashRuleSpec | null;
}
export interface ExplainedDifference { reason: string; amount: number }
export interface CashAccount { id: string; code: string; name: string; bankName: string; accountNumber: string }
export interface CashFlowRow { id: string; code: string; name: string; positionId: string; positionName: string; type: string; date: string; amount: number; status: CashStatus; matchId: string | null; bankTxnId: string | null; shadowRule?: string | null }
export interface BankTxnRow {
  id: string; code: string; accountId: string; accountName: string; date: string; amount: number; description: string; counterparty: string; reference: string;
  status: CashStatus; matchId: string | null; ruleKind: CashRuleKind | null; ruleName: string | null; matchedAmount: number | null; variance: number | null; flowIds: string[];
  /** The Shadow rule that would pair it, when one would. */
  shadowRule?: string | null;
}
export interface CashMatchRow {
  id: string; kind: CashRuleKind; ruleId: string | null; ruleName: string; bankTxnId: string; flowIds: string[]; bankAmount: number; flowAmount: number; variance: number; confidence: number; status: 'PROPOSED' | 'APPROVED';
  /** Every bank transaction of the pair (a split has several), bankTxnId first. */
  bankTxnIds?: string[];
  /** A difference the rule explains, booked as a bank adjustment with this reason when the pair is approved. */
  explained?: ExplainedDifference | null;
}
export interface CashShadowRow { ruleId: string; ruleName: string; bankTxnIds: string[]; flowIds: string[]; bankAmount: number; flowAmount: number; variance: number; explained: ExplainedDifference | null }
export interface CashRuleStats { proposed: number; approved: number; shadow: number; ambiguous: number; unmatched: number }
export interface CashAdjustment { id: string; amount: number; side: AdjustmentSide; reason: string; status: string }
export interface CashRecSummary {
  openFlowCount: number; openFlowAmount: number; openTxnCount: number; openTxnAmount: number;
  matchCount: number; proposedCount: number; approvedCount: number; matchedFlowAmount: number; matchedBankAmount: number;
  positionTotal: number; bankTotal: number; positionAdjustments: number; bankAdjustments: number; positionTied: number; bankTied: number; residual: number; tied: boolean;
}
export interface CashRec {
  fundId: string; fundCode: string; fundName: string; periodEnd: string; priorPeriodEnd: string;
  accounts: CashAccount[]; flows: CashFlowRow[]; transactions: BankTxnRow[]; rules: CashRule[]; adjustments: CashAdjustment[]; matches: CashMatchRow[];
  summary: CashRecSummary;
  /** The adjustment that would tie the period. Absent in a read from before it was added. */
  clearing?: { amount: number; side: AdjustmentSide } | null;
  /** What rules in Shadow would pair, and each rule's work in the period. Absent in an older read. */
  shadow?: CashShadowRow[];
  ruleStats?: Record<string, CashRuleStats>;
}

const READ = `query OperationsCashRec($fundId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
  cashRec(fundId: $fundId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;

/** The fund's cash reconciliation for the period now closing at the user's dates. */
export async function loadCashRec(host: SurfaceHost, fundId: string): Promise<{ rec: CashRec | null; error: string | null }> {
  const r = await host.query<{ cashRec: CashRec }>(READ, { fundId, asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) return { rec: null, error: r.error.message };
  return { rec: r.data?.cashRec ?? null, error: r.data?.cashRec ? null : 'Nothing came back.' };
}

const APPROVE = `mutation OperationsApproveCashMatch($fundId: ID!, $periodEnd: Date!, $bankTxnId: ID!, $flowIds: [ID!]!, $bankTxnIds: [ID!], $asOfDate: Date) {
  approveCashMatch(fundId: $fundId, periodEnd: $periodEnd, bankTxnId: $bankTxnId, flowIds: $flowIds, bankTxnIds: $bankTxnIds, asOfDate: $asOfDate)
}`;
const UNMATCH = `mutation OperationsUnmatchCash($fundId: ID!, $periodEnd: Date!, $matchId: ID!, $asOfDate: Date) {
  unmatchCash(fundId: $fundId, periodEnd: $periodEnd, matchId: $matchId, asOfDate: $asOfDate)
}`;
const ADJUST = `mutation OperationsPostCashAdjustment($fundId: ID!, $periodEnd: Date!, $amount: Float!, $side: String!, $reason: String!, $asOfDate: Date) {
  postCashAdjustment(fundId: $fundId, periodEnd: $periodEnd, amount: $amount, side: $side, reason: $reason, asOfDate: $asOfDate)
}`;
const RULES = `mutation OperationsSaveCashRules($fundId: ID!, $periodEnd: Date!, $rules: JSON!, $asOfDate: Date) {
  saveCashRules(fundId: $fundId, periodEnd: $periodEnd, rules: $rules, asOfDate: $asOfDate)
}`;

export async function write(host: SurfaceHost, document: string, variables: Record<string, unknown>): Promise<void> {
  const r = await host.mutate(document, { ...variables, asOfDate: host.asOfDate || null });
  if (r.error) throw new Error(r.error.message);
}

/** Approve a proposed pair, or pair the chosen cash flows to one bank transaction by hand. */
export const approveCashMatch = (host: SurfaceHost, rec: CashRec, bankTxnId: string, flowIds: string[], bankTxnIds: string[] = []) =>
  write(host, APPROVE, { fundId: rec.fundId, periodEnd: rec.periodEnd, bankTxnId, flowIds, bankTxnIds: bankTxnIds.filter((id) => id !== bankTxnId) });

export const unmatchCash = (host: SurfaceHost, rec: CashRec, matchId: string) =>
  write(host, UNMATCH, { fundId: rec.fundId, periodEnd: rec.periodEnd, matchId });

export function postCashAdjustment(host: SurfaceHost, rec: CashRec, amount: number, side: AdjustmentSide, reason: string): Promise<void> {
  if (!Number.isFinite(amount) || amount === 0) return Promise.reject(new Error('Enter an adjustment amount.'));
  if (!reason.trim()) return Promise.reject(new Error('Enter a reason for the adjustment.'));
  return write(host, ADJUST, { fundId: rec.fundId, periodEnd: rec.periodEnd, amount, side, reason: reason.trim() });
}

/** The fund's own rules in the order they run, with whether each is on. Client rules are decided on the Match rules tab. */
export const saveCashRules = (host: SurfaceHost, rec: CashRec, rules: CashRule[]) =>
  write(host, RULES, { fundId: rec.fundId, periodEnd: rec.periodEnd, rules: rules.filter((rule) => rule.level !== 'CLIENT').map((rule) => ({ id: rule.id, enabled: rule.enabled })) });

/** The rules in the order they run, with one moved up or down. */
export function moveRule(rules: CashRule[], ruleId: string, direction: -1 | 1): CashRule[] {
  const ordered = [...rules].sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  const at = ordered.findIndex((rule) => rule.id === ruleId);
  const to = at + direction;
  if (at < 0 || to < 0 || to >= ordered.length) return ordered;
  const [row] = ordered.splice(at, 1);
  ordered.splice(to, 0, row);
  return ordered;
}

/** What each kind of rule compares, as the Match rules list says it. */
export function ruleDetail(rule: CashRule): string {
  if (rule.kind === 'EXACT') return 'Same date and the same amount to the cent.';
  if (rule.kind === 'DATE_DELAY') return 'Same amount, and the dates are business days apart.';
  if (rule.kind === 'DOLLAR_VARIANCE') return 'Same date, amounts inside the tolerance.';
  if (rule.kind === 'DATE_VARIANCE') return 'Same amount, inside the business-day window.';
  if (rule.kind === 'MULTI_POSITION') return 'Cash flows on one position that sum to the bank transaction.';
  if (rule.kind === 'MULTI') return 'Cash flows from any positions that sum to the bank transaction.';
  if (rule.kind === 'CUSTOM') return 'A rule of the client: what it pairs is on the Match rules tab.';
  return 'Paired by hand.';
}

export function cashTypeLabel(type: string): string {
  return type.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** Dollars and cents, as a bank statement prints them. */
export function cents(amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return '—';
  return amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

const round2 = (value: number) => Math.round(value * 100) / 100;
export const total = (rows: Array<{ amount: number }>) => round2(rows.reduce((sum, row) => sum + row.amount, 0));

const cap = <T,>(list: readonly T[], n: number) => ({ shown: list.slice(0, n), more: Math.max(0, list.length - n) });

/**
 * One fund's reconciliation as the Cash reconciliation tab draws it for the assistant: the
 * tie-out first, then what is left to do (proposed pairs, open items), then the approved pairs,
 * adjustments and rules. No ids.
 */
export function cashRecDeskData(rec: CashRec, accountId: string | null = null): Record<string, unknown> {
  const s = rec.summary;
  const txnById = new Map(rec.transactions.map((t) => [t.id, t]));
  const flowById = new Map(rec.flows.map((f) => [f.id, f]));
  const pair = (m: CashMatchRow) => {
    const txn = txnById.get(m.bankTxnId);
    const others = (m.bankTxnIds ?? []).filter((id) => id !== m.bankTxnId).flatMap((id) => txnById.get(id) ?? []);
    return {
      bankTransaction: txn ? txn.description || txn.code : null, bankDate: txn?.date ?? null, account: txn?.accountName || null, bankAmount: round2(m.bankAmount),
      ...(others.length ? { alsoSettledBy: others.map((t) => ({ description: t.description || t.code, date: t.date, amount: round2(t.amount) })) } : {}),
      rule: m.ruleName, confidencePct: m.confidence, variance: round2(m.variance),
      ...(m.explained ? { explainedDifference: { reason: m.explained.reason, amount: round2(m.explained.amount), bookedOnApproval: m.status === 'PROPOSED' } } : {}),
      cashFlows: m.flowIds.flatMap((id) => { const f = flowById.get(id); return f ? [{ position: f.positionName || f.name, type: cashTypeLabel(f.type), date: f.date, amount: round2(f.amount) }] : []; }),
    };
  };
  const txns = rec.transactions.filter((t) => !accountId || t.accountId === accountId);
  const openTxns = cap(txns.filter((t) => t.status === 'OPEN'), 40);
  const openFlows = cap(rec.flows.filter((f) => f.status === 'OPEN'), 40);
  const proposed = cap(rec.matches.filter((m) => m.status === 'PROPOSED'), 30);
  const approved = cap(rec.matches.filter((m) => m.status === 'APPROVED'), 30);
  return {
    fund: rec.fundName, periodEnd: rec.periodEnd, priorPeriodEnd: rec.priorPeriodEnd,
    account: accountId ? rec.accounts.find((a) => a.id === accountId)?.name ?? null : null,
    accounts: rec.accounts.map((a) => a.name),
    tieOut: {
      tied: s.tied, residual: round2(s.residual), positionTotal: round2(s.positionTotal), bankTotal: round2(s.bankTotal),
      matchedFlowAmount: round2(s.matchedFlowAmount), matchedBankAmount: round2(s.matchedBankAmount),
      positionAdjustments: round2(s.positionAdjustments), bankAdjustments: round2(s.bankAdjustments), positionTied: round2(s.positionTied), bankTied: round2(s.bankTied),
      clearingAdjustment: rec.clearing ?? null,
    },
    counts: {
      bankTransactions: rec.transactions.length, approvedBankTransactions: s.approvedCount, completionPct: rec.transactions.length ? Math.round((s.approvedCount / rec.transactions.length) * 100) : 0,
      openBankTransactions: s.openTxnCount, openBankAmount: round2(s.openTxnAmount), openCashFlows: s.openFlowCount, openCashFlowAmount: round2(s.openFlowAmount), proposedPairs: s.proposedCount,
    },
    proposedPairs: proposed.shown.map(pair), moreProposedPairs: proposed.more,
    openBankTransactions: openTxns.shown.map((t) => ({ date: t.date, description: t.description || t.code, account: t.accountName || null, counterparty: t.counterparty || null, amount: round2(t.amount), ...(t.shadowRule ? { wouldPairInShadow: t.shadowRule } : {}) })), moreOpenBankTransactions: openTxns.more,
    shadowPairs: (rec.shadow ?? []).length,
    openCashFlows: openFlows.shown.map((f) => ({ date: f.date, position: f.positionName || f.name, type: cashTypeLabel(f.type), amount: round2(f.amount) })), moreOpenCashFlows: openFlows.more,
    approvedPairs: approved.shown.map(pair), moreApprovedPairs: approved.more,
    adjustments: rec.adjustments.map((a) => ({ side: a.side === 'BANK' ? 'Bank' : 'Position book', amount: round2(a.amount), reason: a.reason, status: a.status })),
  };
}
