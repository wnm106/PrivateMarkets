/**
 * The cash rule finder's two fixed parts, both pure: the backtest that judges a rule against what people
 * decided, and the plan that groups what the rules leave open into patterns worth a rule
 * (docs/CASH_RULES.md). Neither asks a model anything; the agent reads their output and can only change
 * the rule it tries.
 *
 * Each period is the cash reconciliation as it stood when its close was certified (or at the reader's
 * dates when it is not certified): the approved pairs then are the answer key, hand pairs (Manual) are
 * the patterns the rules missed, and pairs unmatched since are known wrong pairs.
 */

import {
  MAX_RULE_ITEMS, cashTypeKey, ruleIsLive, runCashRules, shiftBusinessDays,
  type BankTxnFact, type CashFlowFact, type CashRecInput, type CashRule, type CashRuleSpec, type ExplainedDifference, type LockedMatch,
} from './cash-rec';

/** One fund's period, read for the backtest or the plan. */
export interface FinderPeriod {
  fundId: string;
  fundName: string;
  periodEnd: string;
  /** CERTIFIED: read at the Known its close was certified. CURRENT: not certified, read at the reader's dates. */
  readAt: 'CERTIFIED' | 'CURRENT';
  /** The Known the period was read at. */
  knownAt: string;
  input: CashRecInput;
}

/** A rule to try: a custom rule's parts, or an existing rule (by id) with changes. */
export interface CandidateRule {
  id?: string | null;
  name: string;
  dateDays: number;
  amountTolerance: number;
  maxItems: number;
  spec: CashRuleSpec | null;
  /** The first period end it applies to. Periods before it are still replayed: the backtest asks what it would have done. */
  firstPeriod?: string | null;
  /**
   * Checked before the rules already in place, not after them. For a rule that must win over a looser one, such as a
   * pairing key where the exact rule breaks ties the wrong way. Off by default: a new rule only picks up leftovers.
   */
  first?: boolean;
  /** For a change to a rule in place: its kind and place, so the backtest runs it as it would run. */
  kind?: CashRule['kind'];
  priority?: number;
}

export interface BacktestPair {
  fund: string;
  periodEnd: string;
  bank: Array<{ id: string; date: string; description: string; counterparty: string; amount: number }>;
  flows: Array<{ id: string; date: string; position: string; type: string; amount: number }>;
  variance: number;
  explained: ExplainedDifference | null;
  /** Why it is wrong, for a wrong pair. */
  why?: string;
}

export interface BacktestPeriodResult {
  fund: string;
  fundId: string;
  periodEnd: string;
  readAt: 'CERTIFIED' | 'CURRENT';
  knownAt: string;
  /** Pairs the rule made. */
  pairs: number;
  /** Pairs of items the rules left open: hand pairs it reproduced plus pairs nobody decided. */
  cleared: number;
  clearedAmount: number;
  handReproduced: number;
  /** Pairs equal to one another rule had approved: no gain, no harm. */
  agreesWithApproved: number;
  /** Pairs that differ from an approved pair, or repeat an unmatched one. */
  wrong: number;
  /** Pairs of items still open then, so nobody decided. Part of cleared. */
  unverified: number;
  /** Items another rule would have paired that this rule now takes. */
  takenFromOthers: number;
  ambiguous: number;
  explainedCount: number;
  explainedTotal: number;
  explainedLargest: number;
  /** Hand pairs in the period, for the share reproduced. */
  handPairs: number;
}

export interface BacktestResult {
  rule: { name: string; describe: string };
  periods: BacktestPeriodResult[];
  totals: Omit<BacktestPeriodResult, 'fund' | 'fundId' | 'periodEnd' | 'readAt' | 'knownAt'> & { periodsWithPairs: number; periodsRead: number };
  wrongPairs: BacktestPair[];
  samples: BacktestPair[];
  /** Plain words on whether the rule meets the bar the agent's charter sets. */
  verdict: { clean: boolean; recurs: boolean; meetsBar: boolean; notes: string[] };
}

const CENT = 0.01;
const round2 = (value: number) => Math.round(value * 100) / 100;
const sig = (txnIds: readonly string[], flowIds: readonly string[]) => `${[...txnIds].sort().join(',')}|${[...flowIds].sort().join(',')}`;

/** The candidate as a rule the matcher runs: On, after every other rule. */
export function candidateRule(candidate: CandidateRule, after: readonly CashRule[]): CashRule {
  const priority = candidate.priority != null ? candidate.priority : candidate.first
    ? Math.max(1, after.reduce((min, rule) => Math.min(min, rule.priority), 1000) - 5)
    : after.reduce((max, rule) => Math.max(max, rule.priority), 0) + 10;
  return {
    id: candidate.id || 'candidate',
    kind: candidate.kind ?? 'CUSTOM',
    name: candidate.name || 'Candidate rule',
    priority,
    enabled: true,
    state: 'ON',
    dateDays: Math.max(0, Math.min(30, Math.floor(Number(candidate.dateDays) || 0))),
    amountTolerance: Math.max(CENT, Number(candidate.amountTolerance) || CENT),
    maxItems: Math.max(1, Math.min(MAX_RULE_ITEMS, Math.floor(Number(candidate.maxItems) || 1))),
    persisted: false,
    spec: candidate.spec ?? {},
    level: 'CLIENT',
  };
}

/** A rule in plain words, as a card and the agent's evidence say it. */
export function describeRule(rule: Pick<CashRule, 'kind' | 'name' | 'dateDays' | 'amountTolerance' | 'maxItems' | 'spec'>): string {
  if (rule.kind !== 'CUSTOM') return rule.name;
  const spec = rule.spec ?? {};
  const parts: string[] = [];
  const bank: string[] = [];
  if (spec.counterparties?.length) bank.push(`from ${spec.counterparties.join(' or ')}`);
  if (spec.descriptionHas?.length) bank.push(`whose description says ${spec.descriptionHas.map((word) => `"${word}"`).join(' or ')}`);
  if (spec.accountIds?.length) bank.push(`on ${spec.accountIds.length} chosen account${spec.accountIds.length === 1 ? '' : 's'}`);
  const shape = spec.shape ?? 'ONE';
  const flows = spec.flowTypes?.length ? spec.flowTypes.map((type) => type.toLowerCase().replace(/_/g, ' ')).join(' or ') : 'cash flows';
  const lead = shape === 'SPLIT' ? `One ${flows} cash flow settled by up to ${rule.maxItems} bank transactions` : `Bank transactions${bank.length ? ` ${bank.join(', ')}` : ''}`;
  parts.push(lead);
  if (shape === 'SPLIT' && bank.length) parts.push(`(${bank.join(', ')})`);
  if (shape === 'MANY_FLOWS') parts.push(`pair with up to ${rule.maxItems} ${flows}`);
  else if (shape === 'SAME_POSITION') parts.push(`pair with up to ${rule.maxItems} ${flows} of one position`);
  else if (shape === 'ONE') parts.push(`pair with one ${flows === 'cash flows' ? 'cash flow' : `${flows} cash flow`}`);
  if (spec.positionIds?.length) parts.push(`on ${spec.positionIds.length} chosen position${spec.positionIds.length === 1 ? '' : 's'}`);
  if (spec.key === 'IDENTIFIER_IN_DESCRIPTION') parts.push('whose position\'s identifier is in the description');
  if (spec.key === 'REFERENCE') parts.push('with the same reference');
  const window = rule.dateDays ? `up to ${rule.dateDays} business day${rule.dateDays === 1 ? '' : 's'} ${spec.bankAfterOnly ? 'after' : 'apart'}` : 'on the same date';
  parts.push(window);
  const tolerance: string[] = [];
  if (rule.amountTolerance > CENT) tolerance.push(`$${round2(rule.amountTolerance).toLocaleString('en-US')}`);
  if (spec.amountPct) tolerance.push(`${spec.amountPct}%`);
  parts.push(tolerance.length ? `within ${tolerance.join(' or ')}` : 'to the cent');
  const band = spec.difference;
  if (band?.reason) {
    const limits = [band.maxPct ? `${band.maxPct}%` : '', band.maxAmount ? `$${round2(band.maxAmount).toLocaleString('en-US')}` : ''].filter(Boolean).join(' and ');
    parts.push(`or ${band.side === 'OVER' ? 'over' : band.side === 'EITHER' ? 'off' : 'short'} by up to ${limits} as ${band.reason.toLowerCase()}`);
  }
  return `${parts.join(' ')}.`;
}

function pairOf(period: FinderPeriod, txns: readonly BankTxnFact[], flows: readonly CashFlowFact[], explained: ExplainedDifference | null, why?: string): BacktestPair {
  const bankAmount = txns.reduce((total, txn) => total + txn.amount, 0);
  const flowAmount = flows.reduce((total, flow) => total + flow.amount, 0);
  return {
    fund: period.fundName,
    periodEnd: period.periodEnd,
    bank: txns.map((txn) => ({ id: txn.id, date: txn.date, description: txn.description, counterparty: txn.counterparty, amount: round2(txn.amount) })),
    flows: flows.map((flow) => ({ id: flow.id, date: flow.date, position: flow.positionName || flow.name, type: flow.type, amount: round2(flow.amount) })),
    variance: round2(bankAmount - flowAmount),
    explained,
    ...(why ? { why } : {}),
  };
}

const MAX_LISTED = 8;

/**
 * Replays each period twice, with the rules that ran then and with the candidate after them, and compares
 * the candidate's pairs with what people approved and unmatched. The numbers come from the matcher itself.
 */
export function backtestCashRule(candidate: CandidateRule, periods: readonly FinderPeriod[]): BacktestResult {
  const results: BacktestPeriodResult[] = [];
  const wrongPairs: BacktestPair[] = [];
  const samples: BacktestPair[] = [];
  let describe = '';
  let name = candidate.name;

  for (const period of periods) {
    const { input } = period;
    const live = input.rules.filter((rule) => rule.id !== candidate.id && ruleIsLive(rule, input.periodEnd));
    const rule = candidateRule(candidate, live);
    describe = describeRule(rule);
    name = rule.name;
    const flowById = new Map(input.flows.map((flow) => [flow.id, flow]));
    const txnById = new Map(input.transactions.map((txn) => [txn.id, txn]));
    const approved = input.locked.filter((match) => txnById.has(match.bankTxnId));
    const truthByTxn = new Map<string, LockedMatch>();
    const truthByFlow = new Map<string, LockedMatch>();
    for (const match of approved) {
      for (const id of [match.bankTxnId, ...(match.bankTxnIds || [])]) truthByTxn.set(id, match);
      for (const id of match.flowIds) truthByFlow.set(id, match);
    }
    const rejected = new Set((input.rejected || []).map((match) => sig(match.bankTxnIds, match.flowIds)));
    const handPairs = approved.filter((match) => match.kind === 'MANUAL').length;

    const empty = new Set<string>();
    const baseline = runCashRules(input.flows, input.transactions, live, empty, empty);
    const trial = runCashRules(input.flows, input.transactions, [...live, rule], empty, empty);
    const baseTxnRule = new Map<string, string>();
    const baseFlowRule = new Map<string, string>();
    for (const proposal of baseline.proposals) {
      for (const txn of proposal.txns) baseTxnRule.set(txn.id, proposal.rule.id);
      for (const flow of proposal.flows) baseFlowRule.set(flow.id, proposal.rule.id);
    }

    const row: BacktestPeriodResult = {
      fund: period.fundName, fundId: period.fundId, periodEnd: period.periodEnd, readAt: period.readAt, knownAt: period.knownAt,
      pairs: 0, cleared: 0, clearedAmount: 0, handReproduced: 0, agreesWithApproved: 0, wrong: 0, unverified: 0, takenFromOthers: 0,
      ambiguous: trial.ambiguous.get(rule.id) ?? 0, explainedCount: 0, explainedTotal: 0, explainedLargest: 0, handPairs,
    };
    for (const proposal of trial.proposals) {
      if (proposal.rule.id !== rule.id) continue;
      row.pairs += 1;
      const txnIds = proposal.txns.map((txn) => txn.id);
      const flowIds = proposal.flows.map((flow) => flow.id);
      if (txnIds.some((id) => baseTxnRule.has(id)) || flowIds.some((id) => baseFlowRule.has(id))) row.takenFromOthers += 1;
      if (proposal.explained) {
        row.explainedCount += 1;
        row.explainedTotal = round2(row.explainedTotal + proposal.explained.amount);
        row.explainedLargest = Math.max(row.explainedLargest, Math.abs(proposal.explained.amount));
      }
      const touched = new Set<LockedMatch>();
      for (const id of txnIds) { const match = truthByTxn.get(id); if (match) touched.add(match); }
      for (const id of flowIds) { const match = truthByFlow.get(id); if (match) touched.add(match); }
      const pairSig = sig(txnIds, flowIds);
      const listed = () => pairOf(period, proposal.txns, proposal.flows, proposal.explained);
      if (rejected.has(pairSig)) {
        row.wrong += 1;
        if (wrongPairs.length < MAX_LISTED) wrongPairs.push({ ...listed(), why: 'Someone approved this pair and later unmatched it.' });
        continue;
      }
      if (!touched.size) {
        row.unverified += 1;
        row.cleared += 1;
        row.clearedAmount = round2(row.clearedAmount + Math.abs(proposal.txns.reduce((total, txn) => total + txn.amount, 0)));
        if (samples.length < MAX_LISTED) samples.push(listed());
        continue;
      }
      const [truth] = [...touched];
      const same = touched.size === 1 && sig([truth.bankTxnId, ...(truth.bankTxnIds || [])].filter((id, index, all) => all.indexOf(id) === index), truth.flowIds) === pairSig;
      if (same && truth.kind === 'MANUAL') {
        row.handReproduced += 1;
        row.cleared += 1;
        row.clearedAmount = round2(row.clearedAmount + Math.abs(proposal.txns.reduce((total, txn) => total + txn.amount, 0)));
      } else if (same) {
        row.agreesWithApproved += 1;
      } else {
        row.wrong += 1;
        if (wrongPairs.length < MAX_LISTED) {
          const truthTxns = [truth.bankTxnId, ...(truth.bankTxnIds || [])].flatMap((id) => txnById.get(id) ?? []);
          const truthFlows = truth.flowIds.flatMap((id) => flowById.get(id) ?? []);
          const said = `${truthTxns.map((txn) => txn.description || txn.code).join(' + ')} was approved with ${truthFlows.map((flow) => flow.positionName || flow.name).join(' + ') || 'other cash flows'}`;
          wrongPairs.push({ ...listed(), why: `Differs from an approved pair: ${said}.` });
        }
      }
    }
    results.push(row);
  }

  const sum = (key: keyof BacktestPeriodResult) => round2(results.reduce((total, row) => total + (Number(row[key]) || 0), 0));
  const totals = {
    pairs: sum('pairs'), cleared: sum('cleared'), clearedAmount: sum('clearedAmount'), handReproduced: sum('handReproduced'),
    agreesWithApproved: sum('agreesWithApproved'), wrong: sum('wrong'), unverified: sum('unverified'), takenFromOthers: sum('takenFromOthers'),
    ambiguous: sum('ambiguous'), explainedCount: sum('explainedCount'), explainedTotal: sum('explainedTotal'),
    explainedLargest: results.reduce((max, row) => Math.max(max, row.explainedLargest), 0), handPairs: sum('handPairs'),
    periodsWithPairs: new Set(results.filter((row) => row.cleared > 0).map((row) => row.periodEnd)).size,
    periodsRead: new Set(results.map((row) => row.periodEnd)).size,
  };
  const clean = totals.wrong === 0;
  const recurs = totals.periodsWithPairs >= 2;
  const enough = totals.handReproduced + totals.cleared >= 3;
  const notes: string[] = [];
  if (!clean) notes.push(`${totals.wrong} wrong pair${totals.wrong === 1 ? '' : 's'}: a rule with any wrong pair is not proposed.`);
  if (!recurs) notes.push(totals.periodsRead < 2 ? `Only ${totals.periodsRead} period${totals.periodsRead === 1 ? '' : 's'} could be read, so recurrence cannot be shown.` : 'It clears breaks in fewer than two periods.');
  if (!enough) notes.push('It clears fewer than three breaks or hand pairs.');
  if (totals.ambiguous > 0) notes.push(`It stood down ${totals.ambiguous} time${totals.ambiguous === 1 ? '' : 's'} on two equally good candidates: a pairing key would make it surer.`);
  if (totals.takenFromOthers > 0) notes.push(`It takes ${totals.takenFromOthers} pair${totals.takenFromOthers === 1 ? '' : 's'} another rule would have made.`);
  if (totals.explainedCount > 0) notes.push(`It would book ${totals.explainedCount} explained difference${totals.explainedCount === 1 ? '' : 's'}, ${round2(totals.explainedTotal).toLocaleString('en-US')} in all, the largest ${round2(totals.explainedLargest).toLocaleString('en-US')}.`);
  return {
    rule: { name, describe },
    periods: results,
    totals,
    wrongPairs,
    samples: samples.slice(0, 5),
    verdict: { clean, recurs, meetsBar: clean && recurs && enough, notes },
  };
}

/** The backtest cut to what a rule keeps (RULE_EVIDENCE holds at most 4,000 bytes). */
export function evidenceSummary(result: BacktestResult, at: string): Record<string, unknown> {
  const keep = (periods: number) => ({
    at,
    describe: result.rule.describe,
    totals: result.totals,
    verdict: result.verdict,
    periods: result.periods.slice(0, periods).map((row) => ({ fund: row.fund, periodEnd: row.periodEnd, readAt: row.readAt, pairs: row.pairs, cleared: row.cleared, clearedAmount: row.clearedAmount, handReproduced: row.handReproduced, wrong: row.wrong, ambiguous: row.ambiguous })),
  });
  for (const count of [12, 8, 4, 2, 0]) {
    const value = keep(count);
    if (new TextEncoder().encode(JSON.stringify(value)).length <= 3800) return value;
  }
  return { at, totals: result.totals, verdict: { ...result.verdict, notes: result.verdict.notes.slice(0, 2) } };
}

// ---------------------------------------------------------------------------
// The plan: what the rules leave open, grouped into patterns
// ---------------------------------------------------------------------------

export type BreakGroupKind = 'HAND_PAIRS' | 'OPEN_PAIRS' | 'NO_CASH_FLOW' | 'NO_BANK_CASH';

export interface BreakSample {
  fund: string;
  periodEnd: string;
  bank: Array<{ date: string; description: string; counterparty: string; reference: string; amount: number }>;
  flows: Array<{ date: string; position: string; type: string; amount: number }>;
  /** Business days from the cash flow to the bank date; positive when the bank is later. */
  lagDays: number | null;
  /** Bank amount less the cash flows. */
  gap: number;
}

export interface BreakGroup {
  key: string;
  kind: BreakGroupKind;
  label: string;
  /** Items (pairs, or lone lines) in the group. */
  count: number;
  /** Dollars of bank side, or of the cash flows when there is no bank side. */
  amount: number;
  periods: number;
  funds: string[];
  score: number;
  signature: {
    counterparties: string[];
    words: string[];
    shape: 'ONE' | 'MANY_FLOWS' | 'SPLIT' | null;
    flowTypes: string[];
    lagDays: { min: number; max: number } | null;
    gapPct: { min: number; max: number } | null;
    gapAmount: { min: number; max: number } | null;
    /** Share of pairs whose bank line names the position by an identifier. */
    identifierShare: number;
    /** Share of pairs where the bank and cash flow references agree. */
    referenceShare: number;
  };
  /** A first rule to try, from the signature. Null for groups that are not a rule (no cash flow, no bank cash). */
  draft: CandidateRule | null;
  samples: BreakSample[];
}

export interface BreakPlan {
  periodsRead: Array<{ fund: string; periodEnd: string; readAt: 'CERTIFIED' | 'CURRENT'; knownAt: string; open: number; handPairs: number }>;
  groups: BreakGroup[];
  otherGroups: number;
  totals: { openBank: number; openBankAmount: number; openFlows: number; openFlowAmount: number; handPairs: number };
}

const STOP = new Set(['the', 'and', 'for', 'from', 'with', 'net', 'of', 'to', 'in', 'on', 'at', 'by', 'ref', 'wire', 'payment', 'incoming', 'outgoing', 'inc', 'llc', 'ltd', 'lp']);

/** Words of a description that are not the position's name, a number or a stop word: what the line says it is. */
export function descriptionWords(description: string, names: ReadonlySet<string>): string[] {
  return [...new Set(description.toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3 && !STOP.has(word) && !names.has(word)))].slice(0, 3);
}

/** Signed business days from a cash flow date to a bank date, within 30; null beyond. */
export function lagDays(flowDate: string, bankDate: string): number | null {
  const flow = flowDate.slice(0, 10);
  const bank = bankDate.slice(0, 10);
  if (flow === bank) return 0;
  for (let step = 1; step <= 30; step += 1) {
    if (shiftBusinessDays(flow, step) === bank) return step;
    if (shiftBusinessDays(flow, -step) === bank) return -step;
  }
  return null;
}

const squash = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');

function identified(txns: readonly BankTxnFact[], flows: readonly CashFlowFact[]): boolean {
  const text = squash(txns.map((txn) => `${txn.description} ${txn.reference}`).join(' '));
  return flows.every((flow) => (flow.keys || []).some((key) => squash(key).length >= 4 && text.includes(squash(key))));
}

function referenced(txns: readonly BankTxnFact[], flows: readonly CashFlowFact[]): boolean {
  return flows.every((flow) => flow.reference && txns.some((txn) => squash(txn.reference || '') === squash(flow.reference || '')));
}

const lagBand = (lag: number | null) => (lag == null ? 'far' : Math.abs(lag) === 0 ? '0' : Math.abs(lag) <= 3 ? '1-3' : Math.abs(lag) <= 10 ? '4-10' : '11+');

function gapBand(bank: number, flow: number): string {
  const gap = Math.abs(bank - flow);
  if (gap <= CENT) return 'exact';
  const pct = flow ? (gap / Math.abs(flow)) * 100 : 0;
  if (pct > 0 && pct <= 40 && Math.abs(Math.round(pct) - pct) < 0.05) return `pct:${Math.round(pct)}`;
  if (gap <= 100) return 'fixed:100';
  if (gap <= 2500) return 'fixed:2500';
  if (pct <= 40) return `pct~${Math.ceil(pct / 5) * 5}`;
  return 'far';
}

interface Member {
  period: FinderPeriod;
  txns: BankTxnFact[];
  flows: CashFlowFact[];
}

const range = (values: number[]) => (values.length ? { min: round2(Math.min(...values)), max: round2(Math.max(...values)) } : null);

/** A first rule to try for a group of pairs, from what the pairs share. */
function draftFor(kind: BreakGroupKind, members: readonly Member[], signature: BreakGroup['signature']): CandidateRule | null {
  if (kind !== 'HAND_PAIRS' && kind !== 'OPEN_PAIRS') return null;
  const lag = signature.lagDays;
  const maxLag = lag ? Math.max(Math.abs(lag.min), Math.abs(lag.max)) : 0;
  const gaps = members.map((member) => {
    const bank = member.txns.reduce((total, txn) => total + txn.amount, 0);
    const flow = member.flows.reduce((total, f) => total + f.amount, 0);
    return { bank, flow, gap: Math.abs(bank - flow), short: Math.abs(bank) < Math.abs(flow) };
  });
  const allExact = gaps.every((row) => row.gap <= CENT);
  const pctGaps = gaps.filter((row) => row.gap > CENT && row.flow).map((row) => (row.gap / Math.abs(row.flow)) * 100);
  const shape = signature.shape ?? 'ONE';
  const maxItems = Math.min(MAX_RULE_ITEMS, Math.max(1, ...members.map((member) => (shape === 'SPLIT' ? member.txns.length : member.flows.length))));
  const spec: CashRuleSpec = {
    ...(signature.counterparties.length === 1 ? { counterparties: signature.counterparties } : {}),
    ...(signature.words.length ? { descriptionHas: signature.words.slice(0, 1) } : {}),
    ...(signature.flowTypes.length && signature.flowTypes.length <= 2 ? { flowTypes: signature.flowTypes } : {}),
    ...(signature.identifierShare >= 0.8 ? { key: 'IDENTIFIER_IN_DESCRIPTION' as const } : signature.referenceShare >= 0.8 ? { key: 'REFERENCE' as const } : {}),
    shape,
    ...(lag && lag.min >= 0 && maxLag > 0 ? { bankAfterOnly: true } : {}),
  };
  if (!allExact && pctGaps.length) {
    const short = gaps.filter((row) => row.gap > CENT).every((row) => row.short);
    const steady = Math.max(...pctGaps) - Math.min(...pctGaps) < 0.6;
    const fixed = gaps.filter((row) => row.gap > CENT).every((row) => row.gap <= 2500);
    spec.difference = {
      reason: short ? 'Deducted at source' : 'Paid over',
      side: short ? 'SHORT' : 'EITHER',
      ...(steady ? { maxPct: Math.ceil(Math.max(...pctGaps) * 10) / 10 } : {}),
      ...(fixed ? { maxAmount: Math.ceil(Math.max(...gaps.map((row) => row.gap))) } : {}),
    };
    if (!steady && !fixed) spec.difference.maxPct = Math.ceil(Math.max(...pctGaps));
  }
  const label = [signature.counterparties[0], signature.words[0]].filter(Boolean).join(' ') || 'Pattern';
  return { name: `${label.charAt(0).toUpperCase()}${label.slice(1)}`.slice(0, 80), dateDays: Math.min(30, maxLag), amountTolerance: CENT, maxItems, spec };
}

/** The open items and hand pairs of the periods, grouped into patterns and ranked by what a rule would be worth. */
export function planCashBreaks(periods: readonly FinderPeriod[], options: { limit?: number } = {}): BreakPlan {
  const groups = new Map<string, { kind: BreakGroupKind; members: Member[] }>();
  const add = (key: string, kind: BreakGroupKind, member: Member) => {
    const group = groups.get(key) ?? { kind, members: [] };
    group.members.push(member);
    groups.set(key, group);
  };
  const periodsRead: BreakPlan['periodsRead'] = [];
  const totals = { openBank: 0, openBankAmount: 0, openFlows: 0, openFlowAmount: 0, handPairs: 0 };

  for (const period of periods) {
    const { input } = period;
    const names = new Set(input.flows.flatMap((flow) => (flow.positionName || flow.name).toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3)));
    const txnById = new Map(input.transactions.map((txn) => [txn.id, txn]));
    const flowById = new Map(input.flows.map((flow) => [flow.id, flow]));
    const usedTxn = new Set<string>();
    const usedFlow = new Set<string>();
    let hand = 0;
    for (const match of input.locked) {
      const txns = [match.bankTxnId, ...(match.bankTxnIds || [])].filter((id, index, all) => all.indexOf(id) === index).flatMap((id) => txnById.get(id) ?? []);
      const flows = match.flowIds.flatMap((id) => flowById.get(id) ?? []);
      for (const txn of txns) usedTxn.add(txn.id);
      for (const flow of flows) usedFlow.add(flow.id);
      if (match.kind !== 'MANUAL' || !txns.length || !flows.length) continue;
      hand += 1;
      const words = descriptionWords(txns.map((txn) => txn.description).join(' '), names);
      const party = (txns[0].counterparty || '').trim();
      const shape = txns.length > 1 ? 'SPLIT' : flows.length > 1 ? 'MANY_FLOWS' : 'ONE';
      const bank = txns.reduce((total, txn) => total + txn.amount, 0);
      const flowAmount = flows.reduce((total, flow) => total + flow.amount, 0);
      const lag = lagDays(flows[0].date, txns[0].date);
      const types = [...new Set(flows.map((flow) => cashTypeKey(flow.type)))].sort().join('+');
      add(`HAND|${party.toLowerCase()}|${words[0] ?? ''}|${shape}|${gapBand(bank, flowAmount)}|${lagBand(lag)}|${types}`, 'HAND_PAIRS', { period, txns, flows });
    }
    totals.handPairs += hand;

    // What is left open: pair each open bank line with the nearest open cash flow that could be it, to read the relation.
    const openTxns = input.transactions.filter((txn) => !usedTxn.has(txn.id));
    const openFlows = input.flows.filter((flow) => !usedFlow.has(flow.id));
    totals.openBank += openTxns.length;
    totals.openBankAmount = round2(totals.openBankAmount + openTxns.reduce((total, txn) => total + Math.abs(txn.amount), 0));
    totals.openFlows += openFlows.length;
    totals.openFlowAmount = round2(totals.openFlowAmount + openFlows.reduce((total, flow) => total + Math.abs(flow.amount), 0));
    periodsRead.push({ fund: period.fundName, periodEnd: period.periodEnd, readAt: period.readAt, knownAt: period.knownAt, open: openTxns.length + openFlows.length, handPairs: hand });
    const claimed = new Set<string>();
    for (const txn of [...openTxns].sort((left, right) => Math.abs(right.amount) - Math.abs(left.amount))) {
      const words = descriptionWords(txn.description, names);
      const party = (txn.counterparty || '').trim();
      const near = openFlows.filter((flow) => !claimed.has(flow.id) && Math.sign(flow.amount) === Math.sign(txn.amount))
        .map((flow) => ({ flow, lag: lagDays(flow.date, txn.date), gap: Math.abs(txn.amount - flow.amount) / Math.max(Math.abs(flow.amount), CENT) }))
        .filter((row) => row.lag != null && Math.abs(row.lag) <= 15 && row.gap <= 0.4)
        .sort((left, right) => left.gap - right.gap || Math.abs(left.lag ?? 99) - Math.abs(right.lag ?? 99));
      const best = near[0];
      if (!best) {
        add(`NOFLOW|${party.toLowerCase()}|${words[0] ?? ''}|${Math.sign(txn.amount)}`, 'NO_CASH_FLOW', { period, txns: [txn], flows: [] });
        continue;
      }
      claimed.add(best.flow.id);
      add(`OPEN|${party.toLowerCase()}|${words[0] ?? ''}|${gapBand(txn.amount, best.flow.amount)}|${lagBand(best.lag)}|${cashTypeKey(best.flow.type)}`, 'OPEN_PAIRS', { period, txns: [txn], flows: [best.flow] });
    }
    for (const flow of openFlows) {
      if (claimed.has(flow.id)) continue;
      add(`NOCASH|${cashTypeKey(flow.type)}|${Math.sign(flow.amount)}`, 'NO_BANK_CASH', { period, txns: [], flows: [flow] });
    }
  }

  const built: BreakGroup[] = [...groups.entries()].map(([key, group]) => {
    const members = group.members;
    const pairs = members.filter((member) => member.txns.length && member.flows.length);
    const lags = pairs.map((member) => lagDays(member.flows[0].date, member.txns[0].date)).filter((lag): lag is number => lag != null);
    const gapAmounts = pairs.map((member) => Math.abs(member.txns.reduce((t, x) => t + x.amount, 0) - member.flows.reduce((t, f) => t + f.amount, 0)));
    const gapPcts = pairs.map((member) => {
      const flow = member.flows.reduce((t, f) => t + f.amount, 0);
      return flow ? (Math.abs(member.txns.reduce((t, x) => t + x.amount, 0) - flow) / Math.abs(flow)) * 100 : 0;
    });
    const firstNames = new Set(members.flatMap((member) => member.period.input.flows.flatMap((flow) => (flow.positionName || flow.name).toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3))));
    const words = [...new Set(members.flatMap((member) => descriptionWords(member.txns.map((txn) => txn.description).join(' '), firstNames)))];
    const counterparties = [...new Set(members.flatMap((member) => member.txns.map((txn) => (txn.counterparty || '').trim()).filter(Boolean)))];
    const flowTypes = [...new Set(members.flatMap((member) => member.flows.map((flow) => cashTypeKey(flow.type))))].sort();
    const shape = group.kind === 'HAND_PAIRS' || group.kind === 'OPEN_PAIRS'
      ? (pairs.some((member) => member.txns.length > 1) ? 'SPLIT' : pairs.some((member) => member.flows.length > 1) ? 'MANY_FLOWS' : 'ONE')
      : null;
    const signature: BreakGroup['signature'] = {
      counterparties,
      words: words.slice(0, 4),
      shape,
      flowTypes,
      lagDays: range(lags),
      gapPct: range(gapPcts),
      gapAmount: range(gapAmounts),
      identifierShare: pairs.length ? round2(pairs.filter((member) => identified(member.txns, member.flows)).length / pairs.length) : 0,
      referenceShare: pairs.length ? round2(pairs.filter((member) => referenced(member.txns, member.flows)).length / pairs.length) : 0,
    };
    const amount = round2(members.reduce((total, member) => total + Math.abs(member.txns.length ? member.txns.reduce((t, x) => t + x.amount, 0) : member.flows.reduce((t, f) => t + f.amount, 0)), 0));
    const periodKeys = new Set(members.map((member) => `${member.period.fundId}|${member.period.periodEnd}`));
    const periodsCount = new Set(members.map((member) => member.period.periodEnd)).size;
    const funds = [...new Set(members.map((member) => member.period.fundName))];
    // Worth: dollars, times how many items, times how many periods it comes back in. Not-a-rule groups rank lower.
    const weight = group.kind === 'HAND_PAIRS' ? 1.5 : group.kind === 'OPEN_PAIRS' ? 1 : 0.5;
    const score = round2(Math.log10(1 + amount) * members.length * periodKeys.size * weight);
    const head = [counterparties[0], words[0]].filter(Boolean).join(', ');
    const what = group.kind === 'HAND_PAIRS' ? 'paired by hand' : group.kind === 'OPEN_PAIRS' ? 'open, with a likely cash flow' : group.kind === 'NO_CASH_FLOW' ? 'bank cash with no cash flow behind it' : 'cash flows with no bank cash';
    const shapeWords = shape === 'SPLIT' ? ', split across wires' : shape === 'MANY_FLOWS' ? ', several flows to one wire' : '';
    const label = `${head || (flowTypes[0] ? flowTypes[0].toLowerCase().replace(/_/g, ' ') : 'Unlabelled')}: ${members.length} ${what}${shapeWords}`;
    const samples: BreakSample[] = members.slice(0, 6).map((member) => ({
      fund: member.period.fundName,
      periodEnd: member.period.periodEnd,
      bank: member.txns.map((txn) => ({ date: txn.date, description: txn.description, counterparty: txn.counterparty, reference: txn.reference, amount: round2(txn.amount) })),
      flows: member.flows.map((flow) => ({ date: flow.date, position: flow.positionName || flow.name, type: flow.type, amount: round2(flow.amount) })),
      lagDays: member.txns.length && member.flows.length ? lagDays(member.flows[0].date, member.txns[0].date) : null,
      gap: round2(member.txns.reduce((t, x) => t + x.amount, 0) - member.flows.reduce((t, f) => t + f.amount, 0)),
    }));
    return { key, kind: group.kind, label, count: members.length, amount, periods: periodsCount, funds, score, signature, draft: draftFor(group.kind, members, signature), samples };
  }).sort((left, right) => right.score - left.score || left.key.localeCompare(right.key));

  const limit = Math.max(1, Math.min(40, options.limit ?? 12));
  return { periodsRead, groups: built.slice(0, limit), otherGroups: Math.max(0, built.length - limit), totals };
}
