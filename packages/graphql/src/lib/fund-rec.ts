/**
 * Fund reconciliation: the NAV review a fund goes through each close.
 *
 * Everything here is arithmetic on facts the loader read from registered
 * entities (administrator statements, position roll-forward, bank and lender
 * evidence, capital activity, fund terms). Amounts are whole dollars. The
 * statement rows are matched by statement and label, so a different
 * administrator layout still reconciles as long as the wording is standard.
 *
 * A line is one attribute. The fund administrator and the internal book are
 * sources of that attribute, on the NAV statement and on each position.
 * A prior period is the same attribute read at that period's as-of date.
 */

import { bind as packBind, buildPack, emptyPack, feeSegments, type PackComponentKey, type PackInput, type PackReview } from './nav-pack';
import { FUND_ADMIN_SOURCE, INTERNAL_SOURCE } from './nav-statement-lines';
import type { Curve } from './cashflow-engine';
import { DEFAULT_INCOME_TOLERANCE_PCT, expectedIncome, incomeOff, type IncomeCheck, type IncomePosition } from './income-check';

export const TIE = 5000;
/** Materiality when the fund sets none, in basis points of reported NAV (docs/RECONCILIATION_STANDARD.md). */
export const DEFAULT_MATERIALITY_BPS = 5;

/** The reconciliation's materiality: the larger of the tie and the fund's basis points of reported NAV. Null when NAV is not on file. */
export function materialityThreshold(nav: number | null | undefined, fundBps: number | null | undefined): { bps: number; fromFund: boolean; threshold: number | null } {
  const fromFund = fundBps != null && Number.isFinite(fundBps) && fundBps > 0;
  const bps = fromFund ? fundBps! : DEFAULT_MATERIALITY_BPS;
  const threshold = nav == null || !Number.isFinite(nav) ? null : Math.max(TIE, Math.abs(nav) * bps / 10000);
  return { bps, fromFund, threshold };
}
export const MARK_TOLERANCE_PTS = 1;
const DRIFT_FLOOR = 100000;
const PERF_FEE_FLOOR = 50000;

export type Frequency = 'MONTHLY' | 'QUARTERLY';
export type Decision = 'ACCEPT' | 'ADJUST' | 'QUERY';
export type StepState = 'Done' | 'In progress' | 'Blocked' | 'Not started';
export type CloseHealth = 'CERTIFIED' | 'BLOCKED' | 'AWAITING_PACK' | 'IN_REVIEW';

export interface RecLine {
  id: string;
  /** NAV statement that owns the line attribute. */
  entityId: string;
  /** Attribute code on the NAV statement. The fund administrator and the internal amount are sources of this attribute. */
  code: string;
  statement: string;
  role: string;
  label: string;
  indent: number;
  order: number;
  /** Fund administrator source. */
  admin: number | null;
  /** Internal source. */
  shadow: number | null;
  /** Fund administrator amount as of the prior certification. Null when that date has no earlier value. */
  prior: number | null;
  /** Amounts are dollars; a share count or a per-share amount says so. */
  unit?: 'AMOUNT' | 'SHARES' | 'PER_SHARE';
}

export type CapitalModel = 'DRAWDOWN' | 'EVERGREEN';
export type MgmtFeeBasis = 'COMMITMENTS' | 'NET_ASSETS' | 'TOTAL_ASSETS' | 'INVESTED_CAPITAL';
export type PerfFeeBasis = 'WATERFALL' | 'INCOME';

/** A check the report made of itself when it was read: a schedule subtotal, a share-class NAV. */
export interface RecSourceCheck {
  label: string;
  where: string;
  reported: number | null;
  computed: number | null;
  difference: number | null;
  result: 'Ties' | 'Break' | 'Missing';
}

export interface RecRoll {
  begin: number;
  purchases: number;
  repayments: number;
  sales: number;
  pik: number;
  amort: number;
  unrealizedChg: number;
  realized: number;
  interest: number;
  fees: number;
  beginUnrealized: number;
  beginAccrued: number;
  endAccrued: number;
  endFv: number;
  ourAccrued: number | null;
}

/** Activity buckets a cash flow can land in. Balances stay on the position as of the period. */
export type FlowBucket = 'purchases' | 'repayments' | 'sales' | 'pik' | 'amort' | 'unrealizedChg' | 'realized' | 'interest' | 'fees';

/**
 * Cash flow type to roll-forward bucket. Names are matched with spaces and
 * hyphens folded to underscores, so "Principal repayment" and PRINCIPAL_REPAYMENT agree.
 */
export const CASHFLOW_BUCKET: Record<string, FlowBucket> = {
  PURCHASE: 'purchases',
  FUNDING: 'purchases',
  DRAW: 'purchases',
  REPAYMENT: 'repayments',
  PRINCIPAL: 'repayments',
  PRINCIPAL_REPAYMENT: 'repayments',
  SALE: 'sales',
  SALE_COST: 'sales',
  PIK: 'pik',
  PIK_INTEREST: 'pik',
  AMORTIZATION: 'amort',
  ACCRETION: 'amort',
  UNREALIZED: 'unrealizedChg',
  UNREALIZED_CHANGE: 'unrealizedChg',
  REALIZED: 'realized',
  REALIZED_GAIN: 'realized',
  INTEREST: 'interest',
  CASH_INTEREST: 'interest',
  FEE: 'fees',
  FEE_INCOME: 'fees',
};

export function cashflowBucket(type: string): FlowBucket | null {
  const key = type.trim().toUpperCase().replace(/[\s-]+/g, '_');
  return CASHFLOW_BUCKET[key] ?? null;
}

/** Sum of cash flow amounts by roll-forward bucket. Unmapped types are left out. */
export function sumCashflows(flows: Array<{ type: string; amount: number }>): Partial<Record<FlowBucket, number>> {
  const totals: Partial<Record<FlowBucket, number>> = {};
  for (const flow of flows) {
    const bucket = cashflowBucket(flow.type);
    if (!bucket || !Number.isFinite(flow.amount)) continue;
    totals[bucket] = (totals[bucket] ?? 0) + flow.amount;
  }
  return totals;
}

export interface RecPosition {
  id: string;
  code: string;
  name: string;
  group: string;
  mark: number | null;
  agentMark: number | null;
  /** A mark entered by hand, when the administrator's file (or the agent's) has none or had none when it was entered. */
  markFill?: RecFill | null;
  agentMarkFill?: RecFill | null;
  marketValue: number | null;
  /** Source that supplied the position book (market value and opening balances). */
  bookSource?: string | null;
  priorBookSource?: string | null;
  roll: RecRoll | null;
  /** Position roll-forward entity. Ending balances the administrator reported live here. */
  rollId?: string | null;
  rollName?: string | null;
  /** Cash flows that were summed into each activity bucket, so a figure opens on those flows. */
  flowSources?: Partial<Record<FlowBucket, RecBind[]>>;
  /**
   * Opening balances that were read from this position at the prior certification.
   * Absent means that attribute had no value of its own on that date.
   */
  openingFromHistory?: { fairValue?: boolean; accrued?: boolean; unrealized?: boolean };
  /**
   * The administrator's roll-forward for the position exactly as presented (the roll-forward record), with no figure of
   * ours in its activity. Null when the administrator sent none.
   */
  adminRoll?: RecRoll | null;
  /**
   * Every transaction on file for the position in the period: the records loaded on the position, whichever ledger
   * they came from (ours, or an outside ledger the client feeds). Our side of the roll-forward is built from these alone.
   */
  txns?: RecTxn[];
  /** Our book's balances at the period end, for the build-up to land on. */
  ourEndAccrued?: number | null;
  ourUnrealized?: { now: number | null; prior: number | null };
}

/** A transaction on a position: a loaded record, dated in the period. */
export interface RecTxn {
  id: string;
  name: string;
  date: string;
  /** The type as the ledger that supplied it calls it. */
  type: string;
  /** The roll-forward column it lands in. Null when the type is not one the roll-forward knows: it is shown, and counted in no column. */
  bucket: FlowBucket | null;
  amount: number;
}

/** What a person can record on a break: it was explained, with a note, and stops blocking certification. */
export type CheckDecision = 'EXPLAIN';

/**
 * A decision an agent suggests for a person to make: kept on the decision record, never counted as a decision.
 * The person records it, or decides otherwise, on the reconciliation page.
 */
export interface RecSuggestion {
  /**
   * VERIFIED is on a check that ties: the agent looked behind the tie and found it sound, and nothing is asked of a
   * person. FIX is on a finding whose cause is in our own load: the load is fixed and the entries it covers clear.
   */
  decision: Decision | CheckDecision | 'VERIFIED' | 'FIX';
  /** The note the decision would be recorded with. For a query, the question to the administrator. */
  note: string;
  /** The write-up: the cause of the difference, the evidence on file and what settles it. */
  why: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | null;
  /** Who suggested it: the agent and the run. */
  by: string | null;
  sources: RecBind[];
}

export interface RecDisposition {
  id: string | null;
  /** Null when the record holds only a suggestion. */
  decision: Decision | CheckDecision | null;
  note: string;
  /** The NAV effect when decided; for an explained break, the difference it was explained at. */
  effect?: number | null;
  suggestion?: RecSuggestion | null;
  /** Set on a finding (id finding:<key>): what the agent raised that no check or review item carries. */
  finding?: { title: string; amount: number | null; covers: string[] } | null;
  /** The rows the write-up rests on, as the agent cited them. */
  cites?: RecCitation[];
}

/**
 * A row an agent's write-up rests on, and what it shows. ref is position:<id, code or name>, transaction:<id>,
 * line:<statement line label>, check:<id> or item:<id>; anything else (a document page) is kept as words.
 */
export interface RecCitation {
  ref: string;
  says: string;
}

/** A citation resolved against the period's data: the row, its figures with their sources, and the tab that holds it. */
export interface RecEvidence {
  ref: string;
  kind: 'position' | 'transaction' | 'line' | 'check' | 'item' | 'other';
  label: string;
  says: string;
  figures: Array<{ label: string; value: number; unit: 'USD' | 'POINTS'; sources: RecBind[] }>;
  /** The tab that shows the row, and the key its row is flagged under there. */
  tab: 'positions' | 'roll' | 'stmt' | 'integrity' | 'fees' | 'val' | 'drift' | null;
  row: string | null;
  /** False when the row is no longer in the period's data: the citation stands as words. */
  found: boolean;
}

/** Something said about a row of data: an open item on it, a finding that cites it, a break, or a tie the agent verified. */
export interface RecRowFlag {
  kind: 'finding' | 'item' | 'break' | 'verified';
  /** The decision desk entry it belongs to. */
  id: string;
  title: string;
  state: 'open' | 'waiting' | 'settled' | 'verified';
  says: string;
}

export const CITATION_LIMIT = 12;

export function parseCitations(text: string | null | undefined): RecCitation[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => ({ ref: String((entry as RecCitation)?.ref ?? '').trim(), says: String((entry as RecCitation)?.says ?? '').trim() }))
      .filter((entry) => entry.ref).slice(0, CITATION_LIMIT);
  } catch {
    return [];
  }
}

/** The decision record id an agent's finding is kept on: finding:<key>. */
export const FINDING_PREFIX = 'finding:';
export const findingItemId = (key: string) => `${FINDING_PREFIX}${key}`;

/**
 * Something the reconciling agent raised that code does not flag (a stale mark, terms both sides got wrong), or the one
 * cause behind several breaks and items. It stands between the period and certification until a person decides it:
 * a finding in the notes alone would leave the close reading "ready".
 */
export interface RecFinding {
  id: string;
  title: string;
  /** The write-up: the cause, the evidence and what settles it. */
  why: string;
  /** What the agent suggests: query, adjust, accept (noted, nothing changes) or fix (our load is wrong). */
  suggested: RecSuggestion['decision'] | null;
  /** The note or query it would be recorded with. */
  suggestedNote: string;
  confidence: RecSuggestion['confidence'];
  by: string | null;
  /** Dollars of NAV at stake, as the agent states it. Null when it is not an amount. */
  amount: number | null;
  /** At or above the reconciliation's materiality. A finding with no amount is treated as material. */
  material: boolean;
  /** The checks (check:<id>) and review items this one cause explains. */
  covers: string[];
  /** Of those, the ones still open. */
  coversOpen: string[];
  decision: Decision | null;
  note: string;
  /**
   * open: a person has not decided it. waiting: queried, and the answer is awaited. resolved: accepted or adjusted
   * with a note, or a fix whose covered entries have all cleared.
   */
  state: 'open' | 'waiting' | 'resolved';
  dispositionId: string | null;
  sources: RecBind[];
}

/** Who is accountable for the close, and what stands between it and certification, one line each. */
export interface RecGate {
  /** The person accountable for the fund's close (FUND_CONTROLLER), as the fund names them. Null when it names none. */
  controller: string | null;
  /** The person who certifies (FUND_NAV_APPROVER). Null when the fund names none. */
  approver: string | null;
  /** The fund asks for a second person: whoever submitted the review cannot certify it (FUND_CLOSE_TWO_PERSON). */
  twoPerson: boolean;
  /** The review as submitted for certification: who and when. Null until it is, and again once anything reopens. */
  submitted: { by: string; at: string | null } | null;
  /** The review can be submitted now: everything else is settled. */
  canSubmit: boolean;
  /** Why it cannot, or null. */
  submitBlock: string | null;
  /** Each thing the standard asks for. A criterion that does not block is shown so the certifier sees it, and certifies knowing. */
  criteria: Array<{ key: string; label: string; met: boolean; detail: string; blocks: boolean }>;
}

export interface RecInput {
  fund: {
    id: string;
    code: string;
    name: string;
    strategy: string;
    frequency: Frequency;
    lagDays: number;
    commitments: number | null;
    feeRatePct: number | null;
    prefPct: number | null;
    carryPct: number | null;
    catchUpPct: number | null;
    netIrr: number | null;
    /** Fee and waterfall terms that were entered by hand on the fund. */
    termFills?: RecFill[];
    hasFacility: boolean;
    /** The fund's credit facility terms, for the interest and fees the drawn balance should cost. */
    facility?: { id: string; name: string; commitment: number | null; spreadBps: number | null; unusedFeeBps: number | null; benchmark: string | null } | null;
    /** Blank is DRAWDOWN: capital calls and distribution notices. */
    capitalModel?: CapitalModel;
    /** Blank is COMMITMENTS. */
    mgmtFeeBasis?: MgmtFeeBasis;
    /** Blank is WATERFALL. */
    perfFeeBasis?: PerfFeeBasis;
    /** From this date the step-down rate and basis apply. */
    mgmtFeeStepDownDate?: string | null;
    mgmtFeeStepDownRatePct?: number | null;
    mgmtFeeStepDownBasis?: MgmtFeeBasis | null;
    /** How far interest and PIK income may sit from what the positions should earn before it is a review item. Blank is 5. */
    incomeTolerancePct?: number | null;
    /** Materiality for the reconciliation standard, in basis points of reported NAV. Blank is 5 (rec-standard.ts). */
    materialityBps?: number | null;
    /** Who is accountable for the close and who certifies it, as the fund names them (a sign-in email). */
    controller?: string | null;
    approver?: string | null;
    /** Whoever submits the review cannot certify it. */
    twoPerson?: boolean;
  };
  periodEnd: string;
  /** Valid date of the prior period. Comparative attributes are read as of this day. */
  priorAsOf?: string | null;
  /** Knowledge cutoff of the prior certification. Current knowledge when that close is not certified. */
  priorKnowledge?: string | null;
  today: string;
  statement: { id: string; label: string; receivedDate: string | null; certified: boolean; tolerancePct: number } | null;
  lines: RecLine[];
  positions: RecPosition[];
  /**
   * The administrator's schedule of investments at the period end: positions
   * whose administrator value is dated the period end. Null when none is loaded.
   */
  adminSchedule?: {
    total: number; count: number; sources: RecBind[]; cost?: number | null;
    /** Each position on the schedule, with the administrator's value and cost at the period end. */
    positions?: Array<{ id: string; name: string; value: number; cost: number | null }>;
  } | null;
  /** The rest of the administrator's NAV pack on file for the period: trial balance, capital accounts, valuation support, FX, notices. */
  pack?: PackInput | null;
  /** The fund's positions with their par and terms, and the forward curves, for the income the positions should have earned. */
  income?: { positions: IncomePosition[]; curves: Curve[] } | null;
  /** The checks the report made of itself, kept on the statement when it was loaded. */
  sourceChecks?: { total: number; ties: number; checks: RecSourceCheck[] } | null;
  evidence: {
    bank: number | null;
    lender: number | null;
    bankEntityId?: string | null;
    bankEntityName?: string | null;
    lenderEntityId?: string | null;
    lenderEntityName?: string | null;
  };
  capital: {
    calls: Array<{ date: string; amount: number; id?: string; name?: string }>;
    callsInPeriod: number;
    distributionsInPeriod: number;
    distributions?: Array<{ id: string; name: string }>;
  };
  close: {
    id: string; name?: string; signoff: StepState; certifiedAt: string | null; certifiedBy: string | null; certifiedNav: number | null;
    /** Who submitted the review for certification, and when. */
    submittedBy?: string | null; submittedAt?: string | null;
    /** The reconciling agent has been over this period: its notes are on the close. */
    agentReviewed?: boolean;
  } | null;
  dispositions: Record<string, RecDisposition>;
  driftThresholdPct: number;
}

/* ---------------------------------------------------------------- calendar */

const DAY = 86400000;
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  return iso(new Date(utc(date).getTime() + days * DAY));
}

export function daysBetween(from: string, to: string): number {
  return Math.round((utc(to).getTime() - utc(from).getTime()) / DAY);
}

function monthEnd(year: number, month: number): string {
  return iso(new Date(Date.UTC(year, month + 1, 0)));
}

/** Latest period end that is on or before the date, for the fund's close frequency. */
export function periodEndOnOrBefore(frequency: Frequency, date: string): string {
  const d = utc(date);
  let year = d.getUTCFullYear();
  let month = d.getUTCMonth();
  for (let guard = 0; guard < 15; guard += 1) {
    const end = monthEnd(year, month);
    const fits = frequency === 'MONTHLY' || month % 3 === 2;
    if (end <= date && fits) return end;
    month -= 1;
    if (month < 0) { month = 11; year -= 1; }
  }
  return date;
}

export function priorPeriodEnd(frequency: Frequency, periodEnd: string): string {
  return periodEndOnOrBefore(frequency, addDays(periodEnd.slice(0, 8) + '01', -1));
}

export interface ValidityWindow {
  validFrom?: string | null;
  validTo?: string | null;
}

function validityDay(value: string | null | undefined): string {
  return String(value || '').slice(0, 10);
}

/**
 * The amount on file at the prior certification. The same open-ended row that
 * also covers the current date is this period's value, not a prior one.
 */
export function comparativeAmount(
  prior: (ValidityWindow & { value: number | null }) | null | undefined,
  current: ValidityWindow | null | undefined,
): number | null {
  if (!prior || prior.value == null || !Number.isFinite(prior.value)) return null;
  const sameWindow = current
    && validityDay(prior.validFrom) === validityDay(current.validFrom)
    && validityDay(prior.validTo) === validityDay(current.validTo);
  return sameWindow ? null : prior.value;
}

export function periodLabel(frequency: Frequency, periodEnd: string): string {
  const d = utc(periodEnd);
  const month = d.getUTCMonth();
  const year = d.getUTCFullYear();
  if (frequency === 'QUARTERLY') return `Q${Math.floor(month / 3) + 1} ${year}`;
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Whole months from one period end to the next: March 31 to June 30 is 3. */
export function monthSpan(from: string, to: string): number {
  const start = utc(from);
  const end = utc(to);
  return (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + (end.getUTCMonth() - start.getUTCMonth());
}

export function periodsPerYear(frequency: Frequency): number {
  return frequency === 'MONTHLY' ? 12 : 4;
}

/** Share of the lag at which each close step is due. 37 days is the quarterly baseline. */
const STEPS = [
  { key: 'pack', name: 'Admin pack received and logged', owner: 'Fund accountant', frac: 27 / 37 },
  { key: 'statements', name: 'Statements tie to each other', owner: 'Fund accountant', frac: 29 / 37 },
  { key: 'positions', name: 'Positions agree with the administrator', owner: 'Portfolio accountant', frac: 29 / 37 },
  { key: 'evidence', name: 'Cash and capital tied to outside evidence', owner: 'Fund accountant', frac: 29 / 37 },
  { key: 'roll', name: 'Position roll-forward and P&L attribution', owner: 'Portfolio accountant', frac: 30 / 37 },
  { key: 'val', name: 'Marks and accruals reviewed', owner: 'Valuation analyst', frac: 33 / 37 },
  { key: 'fees', name: 'Management and performance fees reviewed', owner: 'Fund accountant', frac: 34 / 37 },
  { key: 'drift', name: 'Prior period drift explained', owner: 'Senior reviewer', frac: 34 / 37 },
  { key: 'queries', name: 'Admin queries resolved', owner: 'Fund accountant', frac: 35 / 37 },
  { key: 'signoff', name: 'Reviewer sign-off', owner: 'Senior reviewer', frac: 36 / 37 },
  { key: 'certify', name: 'NAV certified', owner: 'Fund CFO', frac: 1 },
] as const;

export type StepKey = (typeof STEPS)[number]['key'];

export function targetDate(periodEnd: string, lagDays: number): string {
  return addDays(periodEnd, lagDays);
}

export function stepDue(periodEnd: string, lagDays: number, key: StepKey): string {
  const step = STEPS.find((item) => item.key === key)!;
  return addDays(periodEnd, Math.round(lagDays * step.frac));
}

/* ------------------------------------------------------------------ lines */

type Matcher = { statement: string; label: RegExp; role?: RegExp };

const MATCH = {
  inv: { statement: 'BS_ASSET', label: /^total investments/i },
  cash: { statement: 'BS_ASSET', label: /^cash/i },
  rec: { statement: 'BS_ASSET', label: /interest receivable/i },
  assets: { statement: 'BS_ASSET', label: /^total assets/i },
  fac: { statement: 'BS_LIABILITY', label: /credit facility|subscription (line|facility)/i },
  accFee: { statement: 'BS_LIABILITY', label: /accrued management fee/i },
  accPerf: { statement: 'BS_LIABILITY', label: /accrued (performance|incentive|carried)/i },
  liabilities: { statement: 'BS_LIABILITY', label: /^total liabilities/i },
  contrib: { statement: 'BS_NET', label: /contributions/i },
  cumDist: { statement: 'BS_NET', label: /distributions/i },
  accum: { statement: 'BS_NET', label: /accumulated/i },
  netAssets: { statement: 'BS_NET', label: /^net assets/i, role: /^TOTAL$/i },
  cashInt: { statement: 'OPS', label: /cash interest/i },
  pik: { statement: 'OPS', label: /pik/i },
  feeInc: { statement: 'OPS', label: /fee and other income/i },
  totalInc: { statement: 'OPS', label: /^total investment income/i },
  mgmt: { statement: 'OPS', label: /management fee/i },
  perf: { statement: 'OPS', label: /performance fee|incentive/i },
  totalExp: { statement: 'OPS', label: /^total expenses/i },
  facCost: { statement: 'OPS', label: /^interest and facility fees|^interest expense|credit facility (interest|fees)/i },
  nii: { statement: 'OPS', label: /^net investment income/i },
  realized: { statement: 'OPS', label: /^net realized gain/i },
  unrealized: { statement: 'OPS', label: /^net change in unrealized/i },
  netInc: { statement: 'OPS', label: /^net increase in net assets from operations/i },
  chBegin: { statement: 'CHANGES', label: /beginning of period/i },
  chEnd: { statement: 'CHANGES', label: /end of period/i },
  chOps: { statement: 'CHANGES', label: /^net increase from operations/i },
  chCapital: { statement: 'CHANGES', label: /^net increase from capital transactions/i },
  chContrib: { statement: 'CHANGES', label: /contributions/i },
  chDist: { statement: 'CHANGES', label: /^distributions/i },
  cfNetOps: { statement: 'CASH', label: /^net increase in net assets from operations/i },
  cfPurchases: { statement: 'CASH', label: /purchases of investments/i },
  cfProceeds: { statement: 'CASH', label: /proceeds from sales/i },
  cfRec: { statement: 'CASH', label: /interest receivable/i },
  cfFacility: { statement: 'CASH', label: /credit facility|subscription (line|facility)/i },
  cfNetCash: { statement: 'CASH', label: /^net increase in cash/i },
  cfBegin: { statement: 'CASH', label: /^beginning of period/i },
  cfEnd: { statement: 'CASH', label: /^end of period/i },
  cfPik: { statement: 'CASH', label: /pik/i },
  cfRealized: { statement: 'CASH', label: /realized gain/i },
  cfUnrealized: { statement: 'CASH', label: /unrealized/i },
  cfContrib: { statement: 'CASH', label: /contributions/i },
  cfDist: { statement: 'CASH', label: /distributions/i },
  cfFx: { statement: 'CASH', label: /^effect of exchange rate/i },
  cfAccretion: { statement: 'CASH', label: /accretion/i },
  chTotal: { statement: 'CHANGES', label: /^total increase in net assets/i },
  chShares: { statement: 'CHANGES', label: /^net increase from share transactions/i },
  servicing: { statement: 'OPS', label: /servicing fees/i },
  subsRec: { statement: 'BS_ASSET', label: /(subscriptions|contributions|capital call)s? receivable/i },
  distPayable: { statement: 'BS_LIABILITY', label: /distributions? payable/i },
  derivAssets: { statement: 'BS_ASSET', label: /derivative assets|forward (currency )?contracts?.*asset|unrealized appreciation on (forward|derivative)/i },
  derivLiabilities: { statement: 'BS_LIABILITY', label: /derivative liabilities|forward (currency )?contracts?.*liabilit|unrealized depreciation on (forward|derivative)/i },
  realizedTotal: { statement: 'OPS', label: /^net realized gain/i, role: /^(SUBTOTAL|TOTAL)$/i },
  fxRealized: { statement: 'OPS', label: /realized (gain|loss|gain \(loss\)) on (foreign )?currenc|realized.*foreign exchange/i },
  fxUnrealized: { statement: 'OPS', label: /unrealized.*(on (foreign )?currenc|foreign exchange)/i },
} satisfies Record<string, Matcher>;

type MatchKey = keyof typeof MATCH;

/**
 * The chart line a figure is read from. When several lines fit (a statement
 * that breaks realized gains into investments and currency, and totals them),
 * the first that has a figure is used, so the investments line comes before the
 * total and a report without the breakdown falls back to its total.
 */
function lineFor(lines: RecLine[], key: MatchKey): RecLine | undefined {
  const rule: Matcher = MATCH[key];
  const fits = lines.filter((line) => (
    line.statement === rule.statement
    && rule.label.test(line.label)
    && (!rule.role || rule.role.test(line.role))
    && line.role !== 'HEADER'
    && line.role !== 'NOTE'
  ));
  return fits.find((line) => line.admin != null) ?? fits[0];
}

/** The same row on another statement version: same statement, same normalized label. */
export function lineKey(statement: string, label: string): string {
  return `${statement}|${label.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

const sum = (values: Array<number | null | undefined>) => values.reduce<number>((total, value) => total + (value ?? 0), 0);
const money = (value: number) => (value / 1e6).toFixed(1);
const money3 = (value: number) => (value / 1e6).toFixed(3);
const signed = (value: number) => `${value < 0 ? '−' : '+'}${Math.abs(value / 1e6).toFixed(1)}`;
const present = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);

/* ----------------------------------------------------------------- output */

/** One stored attribute a displayed figure was read from. Right-click opens this. */
export interface RecBind {
  entityId: string;
  entityName: string;
  domainCode: string;
  code: string;
  name: string;
  dataType: string;
  /** Valid date this figure was read at. The assistant sources panel opens on that date. */
  asOfDate?: string;
  /** Knowledge cutoff this figure was read at. */
  knowledgeDate?: string;
  /** Source registry code this figure was read from, when a figure has more than one source. */
  sourceCode?: string;
}

export interface RecCheck {
  id: string;
  group: 'statements' | 'evidence' | 'pack';
  /** The part of the NAV pack a pack check is about. */
  component?: PackComponentKey;
  /** Where a check came from when it is not the reconciliation's own: the report's check of itself. */
  origin?: 'report';
  label: string;
  compared: string;
  a: number | null;
  b: number | null;
  difference: number | null;
  result: 'Ties' | 'Break' | 'Missing';
  /** What the result means and what to do, when the figures alone do not say. */
  note?: string;
  /** The difference within which the check ties, when it is not the $5,000 tie: materiality, a share, a count. */
  tolerance?: number;
  aSources: RecBind[];
  bSources: RecBind[];
  /**
   * A break a person explained, with their note: it no longer blocks certification. Lapsed when the difference has
   * moved since, so the break is open again and the note says what it was explained at.
   */
  explained?: { note: string; at: number | null; lapsed: boolean; dispositionId: string | null; sources: RecBind[] } | null;
  /** What an agent suggests for the break, and its write-up. */
  suggestion?: RecSuggestion | null;
  /** A tie the agent looked behind and found sound: what it checked, and who. Nothing is asked of a person. */
  verified?: { why: string; by: string | null; sources: RecBind[] } | null;
  /** The decision record the explanation and suggestion are kept on, once there is one. */
  dispositionId?: string | null;
}

/** The decision record id a break's explanation and suggestion are kept on: check:<check id>. */
export const checkItemId = (checkId: string) => `check:${checkId}`;

/** A break that still stands between the period and certification: it breaks and is not explained, or its explanation lapsed. */
export const openBreak = (check: RecCheck) => check.result === 'Break' && (!check.explained || check.explained.lapsed);

export interface RecItem {
  id: string;
  /** fees, val (marks), drift, pos (a position whose value differs from the administrator's schedule), or roll (its period activity differs). */
  tab: 'fees' | 'val' | 'drift' | 'pos' | 'roll';
  title: string;
  admin: number;
  ours: number;
  effect: number;
  why: string;
  unit: 'USD' | 'POINTS';
  drift: boolean;
  /** The one thing to do about this item, and who does it, when it is more than accept, adjust or query. */
  next?: string;
  /** The open finding whose fix clears this item (our load is wrong): it is not decided on its own while that stands. */
  heldBy?: string | null;
  decision: Decision | null;
  /** What an agent suggests, with its write-up. Kept apart from the decision until a person records one. */
  suggestion: RecSuggestion | null;
  note: string;
  dispositionId: string | null;
  adminSources: RecBind[];
  oursSources: RecBind[];
  effectSources: RecBind[];
  decisionSources: RecBind[];
  noteSources: RecBind[];
}

export interface RecStep {
  key: StepKey;
  name: string;
  owner: string;
  due: string;
  state: StepState;
  detail: string;
  overdue: boolean;
  tab: string | null;
  manual: boolean;
  sources: RecBind[];
  dueSources: RecBind[];
}

export interface RecDriftRow {
  id: string;
  label: string;
  prior: number;
  current: number;
  change: number;
  changePct: number | null;
  explained: string | null;
  flagged: boolean;
  ratio: boolean;
  currentSources: RecBind[];
  priorSources: RecBind[];
}

export interface RecStatementLine {
  id: string;
  /** The NAV chart line (attribute code). */
  code?: string;
  label: string;
  role: string;
  indent: number;
  unit?: 'AMOUNT' | 'SHARES' | 'PER_SHARE';
  /** Fund administrator source at this period's as-of. */
  current: number | null;
  /** Internal source at this period's as-of. */
  internal: number | null;
  /** Fund administrator minus internal, when both sources are on file. */
  variance: number | null;
  varianceFlagged: boolean;
  /** Fund administrator source at the prior period's as-of. */
  prior: number | null;
  change: number | null;
  changePct: number | null;
  flagged: boolean;
  currentSources: RecBind[];
  internalSources: RecBind[];
  priorSources: RecBind[];
}

/** One position compared with the administrator's schedule of investments at the period end. */
export interface RecHoldingRow {
  id: string;
  name: string;
  group: string;
  /** The administrator's market value. Null when the position is not on the schedule. */
  admin: number | null;
  /** Our own book's market value. Null when the position is not in our book. */
  ours: number | null;
  /** Administrator minus ours, where both are on file. */
  difference: number | null;
  adminCost: number | null;
  result: 'Ties' | 'Break' | 'Admin only' | 'Ours only';
  adminSources: RecBind[];
  oursSources: RecBind[];
}

/** Our position book against the administrator's schedule of investments, position by position. */
export interface RecHoldings {
  /** An administrator schedule of investments is on file at the period end. */
  present: boolean;
  /** Our own book holds positions with a value at the period end. */
  bookOnFile: boolean;
  /** Dollars either way within which a position ties. */
  tolerance: number;
  rows: RecHoldingRow[];
  totals: { admin: number; ours: number; difference: number; count: number; ties: number; breaks: number; adminOnly: number; oursOnly: number };
  totalSources: { admin: RecBind[]; ours: RecBind[] };
  /** What the comparison could and could not do this period. */
  note: string;
}

export interface RecReadiness {
  key: string;
  label: string;
  ok: boolean;
  required: boolean;
  detail: string;
  sources: RecBind[];
  /** Each value the input still lacks that a person may enter by hand, on the record it belongs to. */
  gaps?: RecGap[];
  /** Values entered by hand for this input, in use or since replaced by a file's own. */
  fills?: RecFill[];
}

/** One missing value of a reconciliation input: the record, the attribute, and what it is called on screen. */
export interface RecGap {
  entityId: string;
  entityName: string;
  code: string;
  label: string;
  dataType: string;
  /** What the value means and the unit to type it in. */
  hint: string;
}

/**
 * A value a person entered by hand (Manual Entry source) to fill a gap in what was loaded. It is dated at the period
 * end (As Of) and known from when it was saved (Known), with who saved it and why. When the file's own source later
 * supplies the value, the file's value is used and `replacedBy` is that value.
 */
export interface RecFill {
  valueId: string | null;
  entityId: string;
  entityName: string;
  code: string;
  label: string;
  value: number | string;
  validFrom: string | null;
  enteredBy: string | null;
  enteredAt: string | null;
  reason: string | null;
  /** The file's own value, once it arrived: the close uses it instead. Null while the entry fills the gap. */
  replacedBy: number | null;
}

export interface RecSources {
  navReported: RecBind[];
  navProposed: RecBind[];
  navPrior: RecBind[];
  navChange: RecBind[];
  netIrr: RecBind[];
  target: RecBind[];
  certified: RecBind[];
  health: RecBind[];
  signoff: RecBind[];
  period: RecBind[];
  progress: RecBind[];
}

export interface RecReview {
  fundId: string;
  fundName: string;
  strategy: string;
  frequency: Frequency;
  periodEnd: string;
  /** As-of date of the previous period. Prior figures are the same attributes read on this day. */
  priorPeriodEnd: string;
  periodLabel: string;
  /** Months from the prior period end, or the statement's comparative date, to the period end. */
  spanMonths: number;
  targetDate: string;
  daysToTarget: number;
  health: CloseHealth;
  healthNote: string;
  atRisk: boolean;
  navReported: number | null;
  navProposed: number | null;
  navPrior: number | null;
  navChangePct: number | null;
  netIrr: number | null;
  certified: boolean;
  certifiedAt: string | null;
  canCertify: boolean;
  certifyBlock: string | null;
  /** What the reconciling agent raised beyond the checks and review items, each a person's to decide. */
  findings: RecFinding[];
  /** Findings not yet decided, and findings queried and awaiting an answer. */
  findingsOpen: number;
  findingsWaiting: number;
  /** Ties the agent looked behind and found sound. */
  verified: number;
  /** The agent has been over this period (notes, a suggestion, a finding or a verified tie is on file). */
  agentReviewed: boolean;
  gate: RecGate;
  /** The fund's materiality setting as given, null when blank. The reconciliation standard applies the default (rec-standard.ts). */
  materialityBps: number | null;
  checks: RecCheck[];
  breaks: number;
  missing: number;
  steps: RecStep[];
  stepsDone: number;
  items: RecItem[];
  itemsDecided: number;
  queries: number;
  adjustments: number;
  readiness: RecReadiness[];
  readyForRec: boolean;
  statements: Array<{ kind: string; title: string; lines: RecStatementLine[] }>;
  drift: RecDriftRow[];
  roll: RecRollResult;
  /** Our roll-forward from the transactions on file beside the administrator's as presented, column by column. */
  rollCompare: RecRollCompare;
  /** The rows each write-up rests on, by decision desk entry (a finding's id, an item's id, check:<id>). */
  evidence: Record<string, RecEvidence[]>;
  /** What has been said about each row of data, by row key: position:<id>, line:<id>, check:<id>, item:<id>. */
  rowFlags: Record<string, RecRowFlag[]>;
  marks: Array<{
    id: string; name: string; admin: number; agent: number; difference: number; effect: number; flagged: boolean;
    /** The mark was entered by hand (Manual Entry) because the file had none. */
    adminByHand?: boolean; agentByHand?: boolean;
    adminSources: RecBind[]; agentSources: RecBind[]; effectSources: RecBind[];
  }>;
  accruals: Array<{
    id: string; name: string; admin: number; ours: number; difference: number;
    adminSources: RecBind[]; oursSources: RecBind[];
  }>;
  /** The NAV pack, part by part. */
  pack: PackReview;
  /** Interest and PIK income the positions should have earned at their own terms, against the statement. Null when no positions are on file. */
  income: IncomeCheck | null;
  /** Our positions against the administrator's schedule, position by position. */
  holdings: RecHoldings;
  mgmtFee: {
    basis: MgmtFeeBasis;
    /** The fee terms for each part of the period: two parts when the fee steps down in it. */
    segments: Array<{ from: string; to: string; share: number; ratePct: number | null; basis: string; base: number | null }>;
    rate: number | null; base: number | null; share: number; recalculated: number | null; admin: number | null;
    difference: number | null; differencePct: number | null; impliedBase: number | null;
    sources: { rate: RecBind[]; base: RecBind[]; recalculated: RecBind[]; admin: RecBind[]; difference: RecBind[]; impliedBase: RecBind[] };
  };
  perfFee: {
    /** WATERFALL: profit is NAV plus distributions less contributions. INCOME: profit is pre-incentive net investment income, and nav is the opening NAV the hurdle is on. */
    basis: PerfFeeBasis;
    contributions: number; distributions: number; nav: number; profit: number; hurdle: number; excess: number; carry: number; admin: number;
    prefPct: number; carryPct: number; catchUpPct: number; netIrr: number | null; ready: boolean;
    sources: {
      contributions: RecBind[]; distributions: RecBind[]; nav: RecBind[]; profit: RecBind[]; hurdle: RecBind[];
      excess: RecBind[]; carry: RecBind[]; admin: RecBind[]; pref: RecBind[]; carryRate: RecBind[]; catchUp: RecBind[]; netIrr: RecBind[];
    };
  };
  closeEntityId: string | null;
  statementId: string | null;
  signoff: StepState;
  sources: RecSources;
}

/**
 * One figure a roll-forward column is worked out from (a balance or a flow), as recorded: positive is the amount itself,
 * whichever way it moves the position's value. A flow summed from several transactions lists them.
 */
export interface RecRollPart {
  label: string;
  value: number | null;
  sources: RecBind[];
  items?: Array<{ label: string; date: string; value: number; sources: RecBind[] }>;
}

/** The parts of a roll-forward row, by RecRoll field (begin, beginAccrued, purchases, ..., endAccrued, endFv). */
export type RecRollParts = Partial<Record<keyof RecRoll | 'unrealizedNow' | 'unrealizedPrior', RecRollPart>>;

export interface RecRollResult {
  columns: Array<{ key: string; label: string; group: string }>;
  /** A position's row carries the parts its columns are worked out from; a group's row does not. */
  rows: Array<{ id: string; name: string; group: string; values: number[]; header: boolean; sources: RecBind[][]; parts?: RecRollParts }>;
  total: number[];
  totalSources: RecBind[][];
  statement: Array<number | null>;
  statementSources: RecBind[][];
  ties: Array<{ line: string; rollforward: number; statement: number | null; result: 'Ties' | 'Break' | 'Missing'; rollSources: RecBind[]; statementSources: RecBind[] }>;
  tied: boolean;
  present: boolean;
}

/** Ending not built: our transactions are on file but a closing balance our ending value needs (accrued interest) is not. */
export type RollCompareState = 'Ties' | 'Differs' | 'Ending not built' | 'No transactions' | 'No administrator roll-forward';

export interface RecRollCompareRow {
  id: string;
  name: string;
  group: string;
  state: RollCompareState;
  /** One figure per column: built from our transactions, as the administrator presents it, and ours less theirs. */
  ours: Array<number | null>;
  admin: Array<number | null>;
  diff: Array<number | null>;
  oursSources: RecBind[][];
  adminSources: RecBind[][];
  /** The figures each side's columns are worked out from, with their sources. */
  oursParts: RecRollParts;
  adminParts: RecRollParts;
  /** What our ending value is missing, when it could not be built. */
  missing: string | null;
  /** The column furthest apart, when the two differ. */
  worst: { key: string; label: string; ours: number; admin: number; difference: number } | null;
  /** Our book's own ending value (fair value and accrued interest), and what our transactions leave of it unexplained. */
  bookEnding: number | null;
  bookEndingSources: RecBind[];
  unexplained: number | null;
  /** Unrealized came from the change in our book's unrealized balance, not from a transaction. */
  unrealizedFromBalances: boolean;
  transactions: Array<RecTxn & { column: string | null; sources: RecBind[] }>;
  /** Transactions whose type the roll-forward does not know: in no column. */
  unmapped: number;
}

/**
 * The position roll-forward twice: built period to period from the transactions on file for each position, and as
 * the administrator presents it. The two are compared column by column. A position with no transactions is a gap,
 * never a tie: there is nothing of ours to compare the administrator's figures with.
 */
export interface RecRollCompare {
  present: boolean;
  columns: Array<{ key: string; label: string; group: string }>;
  rows: RecRollCompareRow[];
  total: { ours: Array<number | null>; admin: Array<number | null>; diff: Array<number | null> };
  counts: { positions: number; ties: number; differs: number; notBuilt: number; noTransactions: number; noAdmin: number; unmapped: number; unexplained: number };
  tolerance: number;
  note: string;
}

/* ------------------------------------------------------- attribute binds */

const ATTR: Record<string, [name: string, dataType: string, domainCode: string]> = {
  FUND_CLOSE_FREQUENCY: ['Close Frequency', 'REFERENCE_LIST', 'FUND'],
  FUND_CLOSE_LAG_DAYS: ['Certification Lag (days)', 'INTEGER', 'FUND'],
  FUND_MGMT_FEE_RATE_PCT: ['Management Fee Rate', 'PERCENTAGE', 'FUND'],
  FUND_PREF_RETURN_PCT: ['Preferred Return', 'PERCENTAGE', 'FUND'],
  FUND_CARRY_PCT: ['Carried Interest', 'PERCENTAGE', 'FUND'],
  FUND_CATCH_UP_PCT: ['Catch-up', 'PERCENTAGE', 'FUND'],
  FUND_MGMT_FEE_STEPDOWN_DATE: ['Management Fee Step-down Date', 'DATE', 'FUND'],
  FUND_MGMT_FEE_STEPDOWN_RATE_PCT: ['Management Fee Rate After Step-down', 'PERCENTAGE', 'FUND'],
  FUND_MGMT_FEE_STEPDOWN_BASIS: ['Management Fee Basis After Step-down', 'REFERENCE_LIST', 'FUND'],
  FUND_NAV_PACK_REQUIRED: ['NAV Pack Components Required', 'REFERENCE_LIST', 'FUND'],
  FUND_TOTAL_COMMITMENTS: ['Total Commitments', 'CURRENCY', 'FUND'],
  FUND_NET_IRR: ['Net IRR', 'PERCENTAGE', 'FUND'],
  STATEMENT_RECEIVED_DATE: ['Received', 'DATE', 'NAV_STATEMENT'],
  STATEMENT_PERIOD_END: ['Period End', 'DATE', 'NAV_STATEMENT'],
  STATEMENT_CERTIFIED: ['Certified', 'BOOLEAN', 'NAV_STATEMENT'],
  CLOSE_PERIOD_END: ['Period End', 'DATE', 'FUND_CLOSE'],
  CLOSE_SIGNOFF: ['Reviewer Sign-off', 'REFERENCE_LIST', 'FUND_CLOSE'],
  CLOSE_CERTIFIED_AT: ['Certified On', 'DATE', 'FUND_CLOSE'],
  CLOSE_CERTIFIED_NAV: ['Certified NAV', 'CURRENCY', 'FUND_CLOSE'],
  DISPOSITION_DECISION: ['Decision', 'REFERENCE_LIST', 'REC_DISPOSITION'],
  DISPOSITION_NOTE: ['Note', 'STRING', 'REC_DISPOSITION'],
  DISPOSITION_EFFECT: ['NAV Effect', 'CURRENCY', 'REC_DISPOSITION'],
  EVIDENCE_AMOUNT: ['Balance', 'CURRENCY', 'REC_EVIDENCE'],
  ACTIVITY_AMOUNT: ['Amount', 'CURRENCY', 'CAPITAL_ACTIVITY'],
  POSITION_MARK: ['Administrator Mark', 'NUMBER', 'POSITION'],
  POSITION_AGENT_MARK: ['Agent Mark', 'NUMBER', 'POSITION'],
  MARKET_VALUE: ['Market Value', 'NUMBER', 'POSITION'],
  ACCRUED_CASH_INTEREST_AMOUNT: ['Accrued Cash Interest Amount', 'CURRENCY', 'POSITION'],
  UNREALIZED_GAIN_LOSS: ['Unrealized Gain / Loss', 'CURRENCY', 'POSITION'],
  ROLL_PURCHASES: ['Purchases', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_REPAYMENTS: ['Principal Repayments', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_SALES: ['Sales at Cost', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_PIK: ['PIK Capitalized', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_AMORTIZATION: ['Net Amortization', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_UNREALIZED_CHANGE: ['Change in Unrealized', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_REALIZED_GAIN: ['Realized Gain', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_END_FV: ['Ending Fair Value', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_INTEREST_EARNED: ['Interest Earned', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_FEE_INCOME: ['Fee and Other Income', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_END_ACCRUED: ['Ending Accrued Interest', 'CURRENCY', 'POSITION_ROLL'],
  ROLL_OUR_ACCRUED: ['Our Accrued Interest', 'CURRENCY', 'POSITION_ROLL'],
};

const ROLL_CODE: Partial<Record<keyof RecRoll, string>> = {
  purchases: 'ROLL_PURCHASES',
  repayments: 'ROLL_REPAYMENTS',
  sales: 'ROLL_SALES',
  pik: 'ROLL_PIK',
  amort: 'ROLL_AMORTIZATION',
  unrealizedChg: 'ROLL_UNREALIZED_CHANGE',
  realized: 'ROLL_REALIZED_GAIN',
  interest: 'ROLL_INTEREST_EARNED',
  fees: 'ROLL_FEE_INCOME',
  endAccrued: 'ROLL_END_ACCRUED',
  endFv: 'ROLL_END_FV',
  ourAccrued: 'ROLL_OUR_ACCRUED',
};

const OPENING_CODE = {
  begin: 'MARKET_VALUE',
  beginAccrued: 'ACCRUED_CASH_INTEREST_AMOUNT',
  beginUnrealized: 'UNREALIZED_GAIN_LOSS',
} as const;

/** Columns of the position walk, in the same order as `rollValues`. */
const ROLL_FIELDS: Array<Array<keyof RecRoll>> = [
  ['begin', 'beginAccrued'],
  ['purchases'],
  ['repayments', 'sales', 'realized'],
  ['beginAccrued', 'interest', 'endAccrued', 'fees'],
  ['interest'],
  ['fees'],
  ['pik'],
  ['amort'],
  ['realized'],
  ['unrealizedChg'],
  ['interest', 'pik', 'amort', 'fees', 'realized', 'unrealizedChg'],
  ['begin', 'beginAccrued', 'purchases', 'repayments', 'sales', 'realized', 'interest', 'fees', 'pik', 'amort', 'unrealizedChg', 'endAccrued'],
  ['endFv', 'endAccrued'],
  ['begin', 'beginAccrued', 'purchases', 'repayments', 'sales', 'realized', 'interest', 'fees', 'pik', 'amort', 'unrealizedChg', 'endAccrued', 'endFv'],
];

function attrBind(entityId: string | null | undefined, entityName: string, code: string): RecBind | null {
  if (!entityId) return null;
  const spec = ATTR[code];
  // A field of a pack record is in the pack's own table, so it is named once.
  if (!spec) return packBind(entityId, entityName, code);
  return { entityId, entityName: entityName || spec[0], domainCode: spec[2], code, name: spec[0], dataType: spec[1] };
}

/** A position's market value as one source reported it at the period end. */
function valueBind(id: string, name: string, sourceCode: string, asOfDate: string): RecBind {
  return { entityId: id, entityName: name, domainCode: 'POSITION', code: 'MARKET_VALUE', name: 'Market Value', dataType: 'NUMBER', asOfDate, sourceCode };
}

/**
 * Our position book against the administrator's schedule of investments, position by position.
 * A position ties when the two values are within TIE dollars. A position on one side only is a break
 * once both sides are on file; with either side missing, the comparison is a gap and nothing breaks.
 */
export function compareHoldings(input: Pick<RecInput, 'positions' | 'adminSchedule' | 'periodEnd'>): RecHoldings {
  const scheduled = input.adminSchedule?.positions ?? [];
  const onSchedule = scheduled.length > 0;
  const book = input.positions.filter((item) => item.marketValue != null && Number.isFinite(item.marketValue) && item.marketValue !== 0);
  const bookOnFile = book.length > 0;
  const byId = new Map(book.map((item) => [item.id, item]));
  const groupOf = new Map(input.positions.map((item) => [item.id, item.group]));
  const rows: RecHoldingRow[] = [];
  const seen = new Set<string>();
  for (const entry of scheduled) {
    seen.add(entry.id);
    const mine = byId.get(entry.id);
    const ours = mine?.marketValue ?? null;
    const difference = ours == null ? null : entry.value - ours;
    rows.push({
      id: entry.id, name: entry.name, group: groupOf.get(entry.id) || 'Other',
      admin: entry.value, ours, difference, adminCost: entry.cost,
      result: difference == null ? 'Admin only' : Math.abs(difference) < TIE ? 'Ties' : 'Break',
      adminSources: [valueBind(entry.id, entry.name, FUND_ADMIN_SOURCE, input.periodEnd)],
      oursSources: mine ? [valueBind(entry.id, entry.name, INTERNAL_SOURCE, input.periodEnd)] : [],
    });
  }
  // With no schedule there is nothing to compare our book with: the statements tie investments in total.
  for (const mine of onSchedule ? book.filter((item) => !seen.has(item.id)) : []) {
    rows.push({
      id: mine.id, name: mine.name, group: mine.group, admin: null, ours: mine.marketValue, difference: null, adminCost: null,
      result: 'Ours only', adminSources: [], oursSources: [valueBind(mine.id, mine.name, INTERNAL_SOURCE, input.periodEnd)],
    });
  }
  const rank = { Break: 0, 'Admin only': 1, 'Ours only': 2, Ties: 3 } as const;
  const size = (row: RecHoldingRow) => Math.abs(row.difference ?? row.admin ?? row.ours ?? 0);
  rows.sort((left, right) => rank[left.result] - rank[right.result] || size(right) - size(left) || left.name.localeCompare(right.name));
  const admin = rows.reduce((total, row) => total + (row.admin ?? 0), 0);
  const ours = rows.reduce((total, row) => total + (row.ours ?? 0), 0);
  const count = (result: RecHoldingRow['result']) => rows.filter((row) => row.result === result).length;
  const note = !onSchedule
    ? 'No administrator schedule of investments is on file for the period, so positions are compared with the administrator in total only, on the statements.'
    : !bookOnFile
      ? 'Our own position book has no values at the period end, so the administrator\'s schedule cannot be compared position by position.'
      : `${count('Ties')} of ${rows.length} positions agree within $${(TIE / 1000).toFixed(0)}k.`;
  return {
    present: onSchedule, bookOnFile, tolerance: TIE, rows,
    totals: { admin, ours, difference: admin - ours, count: rows.length, ties: count('Ties'), breaks: count('Break'), adminOnly: count('Admin only'), oursOnly: count('Ours only') },
    totalSources: {
      admin: rows.flatMap((row) => row.adminSources).slice(0, 100),
      ours: rows.flatMap((row) => row.oursSources).slice(0, 100),
    },
    note,
  };
}

function binds(...items: Array<RecBind | null | undefined | RecBind[]>): RecBind[] {
  const out: RecBind[] = [];
  const seen = new Set<string>();
  const add = (bind: RecBind | null | undefined) => {
    if (!bind) return;
    const key = `${bind.entityId}:${bind.code}:${bind.sourceCode || ''}:${bind.asOfDate || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(bind);
  };
  for (const item of items) {
    if (Array.isArray(item)) item.forEach(add);
    else add(item);
  }
  return out;
}

function stackSources(rows: RecBind[][][]): RecBind[][] {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  return Array.from({ length: width }, (_, index) => binds(...rows.map((row) => row[index] || [])));
}

function statementBind(line: RecLine | undefined, sourceCode: string): RecBind | null {
  if (!line?.entityId || !line.code) return null;
  return {
    entityId: line.entityId,
    entityName: line.label,
    domainCode: 'NAV_STATEMENT',
    code: line.code,
    name: line.label,
    dataType: 'CURRENCY',
    sourceCode,
  };
}

function adminBind(line: RecLine | undefined): RecBind | null {
  return statementBind(line, 'FUND_ADMIN');
}

function internalBind(line: RecLine | undefined): RecBind | null {
  return statementBind(line, 'INTERNAL');
}

function dated(bind: RecBind | null, asOf: string | null | undefined, knowledge: string | null | undefined): RecBind | null {
  if (!bind) return null;
  if (!asOf && !knowledge) return bind;
  return { ...bind, asOfDate: asOf || undefined, knowledgeDate: knowledge || undefined };
}

function priorBind(line: RecLine | undefined, asOf: string | null | undefined, knowledge: string | null | undefined): RecBind | null {
  if (!line?.code || line.prior == null) return null;
  return dated(adminBind(line), asOf, knowledge);
}

function rollBind(position: RecPosition, code: string): RecBind | null {
  if (!position.rollId) return null;
  return attrBind(position.rollId, position.rollName || position.name, code);
}

function openingBind(
  position: RecPosition,
  field: keyof typeof OPENING_CODE,
  asOf: string | null | undefined,
  knowledge: string | null | undefined,
): RecBind | null {
  const history = position.openingFromHistory;
  const recorded = field === 'begin' ? history?.fairValue : field === 'beginAccrued' ? history?.accrued : history?.unrealized;
  if (!recorded) return null;
  const bind = dated(attrBind(position.id, position.name, OPENING_CODE[field]), asOf, knowledge);
  return bind && position.priorBookSource ? { ...bind, sourceCode: position.priorBookSource } : bind;
}

function rollAmountBind(
  position: RecPosition,
  field: keyof RecRoll,
  asOf: string | null | undefined,
  knowledge: string | null | undefined,
): RecBind | RecBind[] | null {
  if (field === 'begin' || field === 'beginAccrued' || field === 'beginUnrealized') return openingBind(position, field, asOf, knowledge);
  const flows = position.flowSources?.[field as FlowBucket];
  if (flows?.length) return flows;
  const code = ROLL_CODE[field];
  return code ? rollBind(position, code) : null;
}

function rollColumnSources(position: RecPosition, asOf: string | null | undefined, knowledge: string | null | undefined): RecBind[][] {
  return ROLL_FIELDS.map((fields) => binds(...fields.map((field) => rollAmountBind(position, field, asOf, knowledge))));
}

/* ----------------------------------------------------------------- roll-forward parts */

const PART_LABEL: Record<keyof RecRollParts, string> = {
  begin: 'Fair value at the prior certification',
  beginAccrued: 'Accrued interest at the prior certification',
  beginUnrealized: 'Unrealized at the prior certification',
  purchases: 'Purchases',
  repayments: 'Repayments',
  sales: 'Sales at cost',
  realized: 'Realized gain',
  interest: 'Interest earned',
  fees: 'Fees and other income',
  pik: 'PIK capitalized',
  amort: 'Net amortization',
  unrealizedChg: 'Change in unrealized',
  endAccrued: 'Accrued interest at period end',
  endFv: 'Fair value at period end',
  ourAccrued: 'Our accrued interest at period end',
  unrealizedNow: 'Unrealized at period end',
  unrealizedPrior: 'Unrealized at the prior certification',
};

const txnBind = (txn: RecTxn): RecBind => ({
  entityId: txn.id, entityName: txn.name, domainCode: 'CASH_FLOW', code: 'AMOUNT', name: txn.name, dataType: 'CURRENCY', asOfDate: txn.date,
});

/** The transactions in a flow bucket, each with its amount, oldest first. */
function txnItems(txns: RecTxn[], bucket: FlowBucket): RecRollPart['items'] {
  const mine = txns.filter((txn) => txn.bucket === bucket).sort((left, right) => left.date.localeCompare(right.date) || left.name.localeCompare(right.name));
  return mine.length ? mine.map((txn) => ({ label: txn.name, date: txn.date, value: txn.amount, sources: [txnBind(txn)] })) : undefined;
}

function part(key: keyof RecRollParts, value: number | null | undefined, sources: RecBind[], items?: RecRollPart['items']): RecRollPart {
  return { label: PART_LABEL[key], value: value ?? null, sources, ...(items?.length ? { items } : {}) };
}

const PART_FIELDS: Array<keyof RecRoll> = ['begin', 'beginAccrued', 'purchases', 'repayments', 'sales', 'realized', 'interest', 'fees', 'pik', 'amort', 'unrealizedChg', 'endAccrued', 'endFv'];

/** A statement roll-forward row's parts: the roll as worked, each field with its sources and, for a flow from transactions, the transactions. */
function rollParts(position: RecPosition, roll: RecRoll, asOf: string | null | undefined, knowledge: string | null | undefined): RecRollParts {
  const out: RecRollParts = {};
  for (const field of PART_FIELDS) {
    const fromFlows = Boolean(position.flowSources?.[field as FlowBucket]?.length);
    out[field] = part(field, roll[field] as number, binds(rollAmountBind(position, field, asOf, knowledge)), fromFlows ? txnItems(position.txns ?? [], field as FlowBucket) : undefined);
  }
  return out;
}

/* ----------------------------------------------------------------- engine */

function rollColumns(): RecRollResult['columns'] {
  return [
    { key: 'open', label: 'Beginning value', group: 'Opening' },
    { key: 'purchases', label: 'Purchases', group: 'Cash flows' },
    { key: 'proceeds', label: 'Repayments and sales', group: 'Cash flows' },
    { key: 'received', label: 'Interest and fees received', group: 'Cash flows' },
    { key: 'interest', label: 'Interest', group: 'P&L' },
    { key: 'fees', label: 'Fees and other', group: 'P&L' },
    { key: 'pik', label: 'PIK', group: 'P&L' },
    { key: 'amort', label: 'Amortization', group: 'P&L' },
    { key: 'realized', label: 'Realized', group: 'P&L' },
    { key: 'unrealized', label: 'Unrealized', group: 'P&L' },
    { key: 'pl', label: 'Total P&L', group: 'P&L' },
    { key: 'work', label: 'Ending value', group: 'Ending' },
    { key: 'reported', label: 'Reported ending', group: 'Ending' },
    { key: 'diff', label: 'Difference', group: 'Ending' },
  ];
}

function rollValues(roll: RecRoll): number[] {
  const open = roll.begin + roll.beginAccrued;
  const proceeds = -(roll.repayments + roll.sales + roll.realized);
  const received = -(roll.beginAccrued + roll.interest - roll.endAccrued + roll.fees);
  const pl = roll.interest + roll.pik + roll.amort + roll.fees + roll.realized + roll.unrealizedChg;
  const work = open + roll.purchases + proceeds + received + pl;
  const reported = roll.endFv + roll.endAccrued;
  return [open, roll.purchases, proceeds, received, roll.interest, roll.fees, roll.pik, roll.amort, roll.realized, roll.unrealizedChg, pl, work, reported, reported - work];
}

const COMPARE_COLUMNS: RecRollCompare['columns'] = [
  { key: 'open', label: 'Beginning value', group: 'Opening' },
  { key: 'purchases', label: 'Purchases', group: 'Cash flows' },
  { key: 'proceeds', label: 'Repayments and sales', group: 'Cash flows' },
  { key: 'received', label: 'Interest and fees received', group: 'Cash flows' },
  { key: 'interest', label: 'Interest', group: 'P&L' },
  { key: 'fees', label: 'Fees and other', group: 'P&L' },
  { key: 'pik', label: 'PIK', group: 'P&L' },
  { key: 'amort', label: 'Amortization', group: 'P&L' },
  { key: 'realized', label: 'Realized', group: 'P&L' },
  { key: 'unrealized', label: 'Unrealized', group: 'P&L' },
  { key: 'pl', label: 'Total P&L', group: 'P&L' },
  { key: 'ending', label: 'Ending value', group: 'Ending' },
];
/** The bucket each transaction column sums, by column index. */
const COMPARE_BUCKETS: Array<FlowBucket[] | null> = [null, ['purchases'], ['repayments', 'sales', 'realized'], ['interest', 'fees'], ['interest'], ['fees'], ['pik'], ['amort'], ['realized'], ['unrealizedChg'], ['interest', 'fees', 'pik', 'amort', 'realized', 'unrealizedChg'], null];
const BUCKET_COLUMN: Record<FlowBucket, string> = {
  purchases: 'Purchases', repayments: 'Repayments and sales', sales: 'Repayments and sales', pik: 'PIK', amort: 'Amortization',
  unrealizedChg: 'Unrealized', realized: 'Realized', interest: 'Interest', fees: 'Fees and other',
};

/**
 * Our roll-forward for each position, built from its transactions alone, beside the administrator's as presented.
 *
 * Ours: the opening value is our book at the prior certification. Each activity column is the sum of the period's
 * transactions of that kind. Unrealized is the unrealized transactions when the ledger carries them, otherwise the
 * change in our book's unrealized balance. The ending value is the build-up, and what it leaves of our book's own
 * ending value is shown as unexplained: a transaction that was never loaded.
 *
 * The administrator's: the roll-forward record, untouched. The opening value is the same on both sides.
 */
export function compareRollForward(
  positions: RecPosition[],
  priorAsOf: string | null | undefined,
  priorKnowledge: string | null | undefined,
  tolerance = TIE,
): RecRollCompare {
  const columns = COMPARE_COLUMNS;
  const none = () => columns.map(() => null as number | null);
  const noSources = () => columns.map(() => [] as RecBind[]);
  const rows: RecRollCompareRow[] = [];
  for (const position of positions) {
    const txns = position.txns ?? [];
    const admin = position.adminRoll ?? null;
    if (!txns.length && !admin) continue;
    const opening = (field: keyof typeof OPENING_CODE) => openingBind(position, field, priorAsOf, priorKnowledge);
    const openSources = binds(opening('begin'), opening('beginAccrued'));
    const mapped = txns.filter((txn) => txn.bucket);
    const of = (bucket: FlowBucket) => sum(mapped.filter((txn) => txn.bucket === bucket).map((txn) => txn.amount));
    const flowsOf = (buckets: FlowBucket[]) => mapped.filter((txn) => buckets.includes(txn.bucket!)).map(txnBind);
    const begin = position.roll?.begin ?? admin?.begin ?? 0;
    const beginAccrued = position.roll?.beginAccrued ?? admin?.beginAccrued ?? 0;

    let ours = none();
    let oursSources = noSources();
    let unrealizedFromBalances = false;
    let bookEnding: number | null = null;
    let unexplained: number | null = null;
    let endAccrued: number | null = null;
    let endAccruedSources: RecBind[] = [];
    let oursParts: RecRollParts = {};
    let missing: string | null = null;
    if (mapped.length) {
      const open = begin + beginAccrued;
      const hasUnrealized = mapped.some((txn) => txn.bucket === 'unrealizedChg');
      const balances = position.ourUnrealized;
      const unrealized = hasUnrealized ? of('unrealizedChg')
        : balances && present(balances.now) && present(balances.prior) ? balances.now - balances.prior : null;
      unrealizedFromBalances = !hasUnrealized && unrealized != null;
      // Our closing accrued interest: our book's balance at period end, else the accrued we recorded on the period's roll-forward.
      const rollAccrued = present(position.ourEndAccrued) ? null : position.roll?.ourAccrued ?? admin?.ourAccrued ?? null;
      endAccrued = present(position.ourEndAccrued) ? position.ourEndAccrued : present(rollAccrued) ? rollAccrued : null;
      endAccruedSources = present(position.ourEndAccrued) ? binds(attrBind(position.id, position.name, 'ACCRUED_CASH_INTEREST_AMOUNT'))
        : present(rollAccrued) ? binds(rollBind(position, 'ROLL_OUR_ACCRUED')) : [];
      const interest = of('interest');
      const fees = of('fees');
      // Cash received is what was earned less what is still owed: opening accrued, plus earned, less closing accrued.
      const received = present(endAccrued) ? -(beginAccrued + interest - endAccrued + fees) : null;
      const proceeds = -(of('repayments') + of('sales') + of('realized'));
      const pl = interest + fees + of('pik') + of('amort') + of('realized') + (unrealized ?? 0);
      const ending = present(received) ? open + of('purchases') + proceeds + received + pl : null;
      ours = [open, of('purchases'), proceeds, received, interest, fees, of('pik'), of('amort'), of('realized'), unrealized, pl, ending];
      const unrealizedSources = hasUnrealized ? flowsOf(['unrealizedChg'])
        : binds(attrBind(position.id, position.name, 'UNREALIZED_GAIN_LOSS'), opening('beginUnrealized'));
      oursSources = COMPARE_BUCKETS.map((buckets, index) => (
        index === 0 ? openSources
          : index === 3 ? binds(opening('beginAccrued'), flowsOf(['interest', 'fees']), endAccruedSources)
            : index === 9 ? unrealizedSources
              : index === 10 ? binds(flowsOf(buckets!.filter((bucket) => bucket !== 'unrealizedChg')), unrealizedSources)
                : index === 11 ? binds(openSources, mapped.map(txnBind), unrealizedFromBalances ? unrealizedSources : [], endAccruedSources)
                  : flowsOf(buckets!)
      ));
      oursParts = {
        begin: part('begin', begin, binds(opening('begin'))),
        beginAccrued: part('beginAccrued', beginAccrued, binds(opening('beginAccrued'))),
        ...Object.fromEntries((['purchases', 'repayments', 'sales', 'realized', 'interest', 'fees', 'pik', 'amort'] as FlowBucket[])
          .map((bucket) => [bucket, part(bucket, of(bucket), flowsOf([bucket]), txnItems(mapped, bucket))])),
        unrealizedChg: part('unrealizedChg', unrealized, unrealizedSources, hasUnrealized ? txnItems(mapped, 'unrealizedChg') : undefined),
        ...(unrealizedFromBalances ? {
          unrealizedNow: part('unrealizedNow', balances?.now, binds(attrBind(position.id, position.name, 'UNREALIZED_GAIN_LOSS'))),
          unrealizedPrior: part('unrealizedPrior', balances?.prior, binds(opening('beginUnrealized'))),
        } : {}),
        endAccrued: part('endAccrued', endAccrued, endAccruedSources),
      };
      if (!present(endAccrued)) missing = 'Our accrued interest at period end is not on file';
      bookEnding = present(position.marketValue) && present(endAccrued) ? position.marketValue + endAccrued : null;
      unexplained = present(bookEnding) && present(ending) ? bookEnding - ending : null;
    }
    const bookEndingSources = binds(attrBind(position.id, position.name, 'MARKET_VALUE'), endAccruedSources.length ? endAccruedSources : attrBind(position.id, position.name, 'ACCRUED_CASH_INTEREST_AMOUNT'));

    let theirs = none();
    let adminSources = noSources();
    let adminParts: RecRollParts = {};
    if (admin) {
      const values = rollValues({ ...admin, begin, beginAccrued });
      // rollValues ends on worked-out ending, reported ending and their difference: the comparison takes the reported one.
      theirs = [...values.slice(0, 11), values[12]];
      const code = (field: keyof RecRoll) => (ROLL_CODE[field] ? rollBind(position, ROLL_CODE[field]!) : null);
      adminParts = Object.fromEntries(PART_FIELDS.map((field) => [field, part(field, field === 'begin' ? begin : field === 'beginAccrued' ? beginAccrued : admin[field] as number,
        field === 'begin' || field === 'beginAccrued' ? binds(opening(field)) : binds(code(field)))]));
      adminSources = [
        openSources, binds(code('purchases')), binds(code('repayments'), code('sales'), code('realized')),
        binds(opening('beginAccrued'), code('interest'), code('endAccrued'), code('fees')),
        binds(code('interest')), binds(code('fees')), binds(code('pik')), binds(code('amort')), binds(code('realized')), binds(code('unrealizedChg')),
        binds(code('interest'), code('fees'), code('pik'), code('amort'), code('realized'), code('unrealizedChg')),
        binds(code('endFv'), code('endAccrued')),
      ];
    }
    const diff = columns.map((_, index) => (present(ours[index]) && present(theirs[index]) ? (ours[index] as number) - (theirs[index] as number) : null));
    let worst: RecRollCompareRow['worst'] = null;
    diff.forEach((value, index) => {
      // The opening value is one figure read twice, and total P&L repeats its parts: neither can be the cause.
      if (index === 0 || index === 10 || !present(value) || Math.abs(value) < tolerance) return;
      if (!worst || Math.abs(value) > Math.abs(worst.difference)) {
        worst = { key: columns[index].key, label: columns[index].label, ours: ours[index] as number, admin: theirs[index] as number, difference: value };
      }
    });
    // A tie is judged on every column. An ending we could not build leaves the comparison open, never a tie.
    const state: RollCompareState = !mapped.length ? 'No transactions' : !admin ? 'No administrator roll-forward'
      : worst ? 'Differs' : !present(ours[11]) ? 'Ending not built' : 'Ties';
    rows.push({
      id: position.id, name: position.name, group: position.group, state, ours, admin: theirs, diff, oursSources, adminSources, oursParts, adminParts,
      missing: mapped.length ? missing : null, worst,
      bookEnding, bookEndingSources, unexplained: present(unexplained) && Math.abs(unexplained) >= tolerance ? unexplained : present(unexplained) ? 0 : null,
      unrealizedFromBalances,
      transactions: [...txns].sort((left, right) => left.date.localeCompare(right.date) || left.name.localeCompare(right.name))
        .map((txn) => ({ ...txn, column: txn.bucket ? BUCKET_COLUMN[txn.bucket] : null, sources: [txnBind(txn)] })),
      unmapped: txns.length - mapped.length,
    });
  }
  const rank: Record<RollCompareState, number> = { Differs: 0, 'Ending not built': 1, 'No transactions': 2, 'No administrator roll-forward': 3, Ties: 4 };
  rows.sort((left, right) => rank[left.state] - rank[right.state]
    || Math.abs(right.worst?.difference ?? 0) - Math.abs(left.worst?.difference ?? 0)
    || left.group.localeCompare(right.group) || left.name.localeCompare(right.name));
  const add = (side: 'ours' | 'admin') => columns.map((_, index) => {
    const values = rows.map((row) => row[side][index]).filter(present);
    return values.length ? sum(values) : null;
  });
  const both = rows.filter((row) => row.state === 'Ties' || row.state === 'Differs');
  const totalDiff = columns.map((_, index) => {
    const values = both.map((row) => row.diff[index]).filter(present);
    return values.length ? sum(values) : null;
  });
  const count = (state: RollCompareState) => rows.filter((row) => row.state === state).length;
  const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
  const counts = {
    positions: rows.length, ties: count('Ties'), differs: count('Differs'), notBuilt: count('Ending not built'), noTransactions: count('No transactions'),
    noAdmin: count('No administrator roll-forward'), unmapped: sum(rows.map((row) => row.unmapped)),
    unexplained: rows.filter((row) => (row.unexplained ?? 0) !== 0).length,
  };
  const parts = [
    counts.differs ? `${plural(counts.differs, 'position')} where our build-up and the administrator's differ` : '',
    counts.notBuilt ? `${plural(counts.notBuilt, 'position')} where our ending value cannot be built: a closing balance is not on file` : '',
    counts.noTransactions ? `${plural(counts.noTransactions, 'position')} with no transactions on file, so nothing of ours to compare` : '',
    counts.noAdmin ? `${plural(counts.noAdmin, 'position')} the administrator sent no roll-forward for` : '',
    counts.unexplained ? `${plural(counts.unexplained, 'position')} where our transactions do not reach our own ending value` : '',
    counts.unmapped ? `${plural(counts.unmapped, 'transaction')} of a type the roll-forward does not know` : '',
  ].filter(Boolean);
  return {
    present: rows.length > 0,
    columns, rows, total: { ours: add('ours'), admin: add('admin'), diff: totalDiff }, counts, tolerance,
    note: !rows.length ? 'No transactions and no administrator roll-forward for this period.'
      : parts.length ? `${counts.ties} of ${rows.length} positions agree within $${(tolerance / 1000).toFixed(0)}k in every column. ${parts.join('; ')}.`
        : `All ${rows.length} positions agree within $${(tolerance / 1000).toFixed(0)}k in every column.`,
  };
}

function buildRoll(
  positions: RecPosition[],
  lines: RecLine[],
  periodAsOf: string,
  priorAsOf: string | null | undefined,
  priorKnowledge: string | null | undefined,
): RecRollResult {
  const columns = rollColumns();
  const withRoll = positions.filter((item) => item.roll);
  const emptySources = columns.map(() => [] as RecBind[]);
  if (!withRoll.length) {
    return {
      columns, rows: [], total: [], totalSources: emptySources, statement: [], statementSources: emptySources,
      ties: [], tied: false, present: false,
    };
  }
  const groups = [...new Set(withRoll.map((item) => item.group))];
  const rows: RecRollResult['rows'] = [];
  const total = new Array<number>(columns.length).fill(0);
  const bodySources: RecBind[][][] = [];
  for (const group of groups) {
    const members = withRoll.filter((item) => item.group === group);
    const sub = new Array<number>(columns.length).fill(0);
    const body = members.map((item) => {
      const values = rollValues(item.roll!);
      const sources = rollColumnSources(item, priorAsOf, priorKnowledge);
      values.forEach((value, index) => { sub[index] += value; });
      bodySources.push(sources);
      return { id: item.id, name: item.name, group, values, header: false, sources, parts: rollParts(item, item.roll!, priorAsOf, priorKnowledge) };
    });
    sub.forEach((value, index) => { total[index] += value; });
    rows.push({ id: `group:${group}`, name: group, group, values: sub, header: true, sources: stackSources(body.map((row) => row.sources)) }, ...body);
  }
  const r = (key: MatchKey) => lineFor(lines, key)?.admin ?? null;
  const prior = (key: MatchKey) => lineFor(lines, key)?.prior ?? null;
  const lineBind = (key: MatchKey) => dated(adminBind(lineFor(lines, key)), periodAsOf, null);
  const priorLine = (key: MatchKey) => priorBind(lineFor(lines, key), priorAsOf, priorKnowledge);
  const inv = r('inv');
  const priorInv = prior('inv');
  const recNow = r('rec');
  const recPrior = prior('rec');
  const interest = r('cashInt');
  const fees = r('feeInc');
  const purchases = r('cfPurchases');
  const proceeds = r('cfProceeds');
  const recChange = r('cfRec');
  const pik = r('pik');
  const realized = r('realized');
  const unrealized = r('unrealized');
  const open = present(priorInv) && present(recPrior) ? priorInv + recPrior : null;
  const received = present(interest) && present(fees) && present(recChange) ? -(interest + fees + recChange) : null;
  const pl = present(interest) && present(fees) && present(pik) && present(realized) && present(unrealized)
    ? interest + fees + pik + realized + unrealized : null;
  const ending = present(inv) && present(recNow) ? inv + recNow : null;
  const statement: Array<number | null> = [
    open,
    present(purchases) ? -purchases : null,
    present(proceeds) ? -proceeds : null,
    received,
    interest,
    fees,
    pik,
    0,
    realized,
    unrealized,
    pl,
    ending,
    ending,
    null,
  ];
  const statementSources: RecBind[][] = [
    binds(priorLine('inv'), priorLine('rec')),
    binds(lineBind('cfPurchases')),
    binds(lineBind('cfProceeds')),
    binds(lineBind('cashInt'), lineBind('feeInc'), lineBind('cfRec')),
    binds(lineBind('cashInt')),
    binds(lineBind('feeInc')),
    binds(lineBind('pik')),
    // The statements carry no amortization line: it sits inside interest income, so the statement figure is zero.
    binds(lineBind('cashInt')),
    binds(lineBind('realized')),
    binds(lineBind('unrealized')),
    binds(lineBind('cashInt'), lineBind('feeInc'), lineBind('pik'), lineBind('realized'), lineBind('unrealized')),
    binds(lineBind('inv'), lineBind('rec')),
    binds(lineBind('inv'), lineBind('rec')),
    [],
  ];
  const sumKey = (key: keyof RecRoll) => sum(withRoll.map((item) => item.roll![key] as number));
  const rollField = (code: string) => binds(...withRoll.map((item) => rollBind(item, code)));
  const activity = (field: FlowBucket, code: string) => {
    const flows = withRoll.flatMap((item) => item.flowSources?.[field] ?? []);
    return flows.length ? binds(flows) : rollField(code);
  };
  const openingField = (field: keyof typeof OPENING_CODE) => binds(...withRoll.map((item) => openingBind(item, field, priorAsOf, priorKnowledge)));
  const tieRows: Array<[string, number, number | null, RecBind[], RecBind[]]> = [
    ['Beginning fair value', sumKey('begin'), priorInv, openingField('begin'), binds(priorLine('inv'))],
    ['Purchases', sumKey('purchases'), present(purchases) ? -purchases : null, activity('purchases', 'ROLL_PURCHASES'), binds(lineBind('cfPurchases'))],
    ['Proceeds from sales and repayments', sumKey('repayments') + sumKey('sales') + sumKey('realized'), proceeds, binds(activity('repayments', 'ROLL_REPAYMENTS'), activity('sales', 'ROLL_SALES'), activity('realized', 'ROLL_REALIZED_GAIN')), binds(lineBind('cfProceeds'))],
    ['Realized gain', sumKey('realized'), realized, activity('realized', 'ROLL_REALIZED_GAIN'), binds(lineBind('realized'))],
    ['PIK capitalized', sumKey('pik'), pik, activity('pik', 'ROLL_PIK'), binds(lineBind('pik'))],
    ['Net change in unrealized', sumKey('unrealizedChg'), unrealized, activity('unrealizedChg', 'ROLL_UNREALIZED_CHANGE'), binds(lineBind('unrealized'))],
    ['Ending fair value', sumKey('endFv'), inv, rollField('ROLL_END_FV'), binds(lineBind('inv'))],
    ['Interest receivable, beginning', sumKey('beginAccrued'), recPrior, openingField('beginAccrued'), binds(priorLine('rec'))],
    ['Interest receivable, ending', sumKey('endAccrued'), recNow, rollField('ROLL_END_ACCRUED'), binds(lineBind('rec'))],
    ['Interest earned (cash pay)', sumKey('interest'), interest, activity('interest', 'ROLL_INTEREST_EARNED'), binds(lineBind('cashInt'))],
    ['Fees and other income', sumKey('fees'), fees, activity('fees', 'ROLL_FEE_INCOME'), binds(lineBind('feeInc'))],
    ['Total investment P&L', total[10], pl, binds(activity('interest', 'ROLL_INTEREST_EARNED'), activity('fees', 'ROLL_FEE_INCOME'), activity('pik', 'ROLL_PIK'), activity('amort', 'ROLL_AMORTIZATION'), activity('realized', 'ROLL_REALIZED_GAIN'), activity('unrealizedChg', 'ROLL_UNREALIZED_CHANGE')), binds(lineBind('cashInt'), lineBind('feeInc'), lineBind('pik'), lineBind('realized'), lineBind('unrealized'))],
  ];
  const ties = tieRows.map(([line, rollforward, stmt, rollSources, statementLineSources]) => ({
    line,
    rollforward,
    statement: stmt,
    result: !present(stmt) ? 'Missing' as const : Math.abs(rollforward - stmt) < TIE ? 'Ties' as const : 'Break' as const,
    rollSources,
    statementSources: statementLineSources,
  }));
  const walk = Math.abs(total[13]) < TIE;
  const tied = walk && ties.every((tie) => tie.result !== 'Break');
  return { columns, rows, total, totalSources: stackSources(bodySources), statement, statementSources, ties, tied, present: true };
}

/** A balance sheet line's move from the prior date, or null when either figure is missing. */
const moved = (line: RecLine | undefined) => (line && line.admin != null && line.prior != null ? line.admin - line.prior : null);

/** Working capital the cash flow statement accounts for, line by line: trade settlements and accrued liabilities. */
const UNSETTLED = /^receivable for investments sold$|^payable for investments purchased$/i;
const ACCRUED = /^(accrued management fee|accrued incentive fee|interest and debt fees payable|distribution and servicing fees payable|accrued expenses and interest|other liabilities)$/i;

function explainDrift(lines: RecLine[], roll: RecRollResult, checksByKey: Record<string, RecCheck>): Array<[RegExp, RegExp | null, (line: RecLine) => string | null]> {
  const a = (key: MatchKey) => lineFor(lines, key)?.admin ?? 0;
  const tie = (id: string) => checksByKey[id]?.result === 'Ties';
  const rollPresent = roll.present;
  const rollTotal = (index: number) => roll.total[index] ?? 0;
  const cash = (label: RegExp) => lines.find((line) => line.statement === 'CASH' && label.test(line.label) && line.admin != null)?.admin ?? null;
  // The cash flow statement's change in a group of working capital lines is the sum of their moves, with assets the other way round.
  const workingCapital = (group: RegExp, flow: RegExp): string | null => {
    const members = lines.filter((line) => line.statement.startsWith('BS_') && group.test(line.label) && line.admin != null && line.prior != null);
    const reported = cash(flow);
    if (!members.length || reported == null) return null;
    const computed = sum(members.map((line) => (line.statement === 'BS_ASSET' ? -1 : 1) * (moved(line) ?? 0)));
    return Math.abs(computed - reported) < TIE ? `Ties to the cash flow statement's change, ${signed(reported)}` : null;
  };
  return [
    [/^BS_/, UNSETTLED, () => workingCapital(UNSETTLED, /^change in unsettled trades$/i)],
    [/^BS_LIABILITY$/, /^accrued incentive fee$|^interest and debt fees payable$|^distribution and servicing fees payable$|^accrued expenses and interest$|^other liabilities$/i, () => workingCapital(ACCRUED, /^increase in accrued liabilities$/i)],
    [/^BS_ASSET$/, /^deferred financing costs$/i, () => (cash(/^other non-cash items$/i) != null ? 'Amortized through the non-cash items of the cash flow statement' : null)],
    [/^BS_(ASSET|LIABILITY)$/, /^derivative (assets|liabilities)$/i, () => (cash(/^unrealized on currency and derivatives$/i) != null || cash(/^settlement of derivatives$/i) != null ? 'Revalued and settled through the cash flow statement' : null)],
    [/^BS_ASSET$/, /^subscriptions receivable$/i, () => (cash(/^capital contributions$/i) != null ? 'Collected in the share issuance proceeds of the cash flow statement' : null)],
    [/^BS_ASSET$/, /^total investments/i, () => `Purchases ${money(-a('cfPurchases'))}, sales at cost (${money(a('cfProceeds') - a('realized'))}), PIK ${money(a('pik'))}, unrealized (${money(-a('unrealized'))})`],
    [/^BS_ASSET$/, /^cash/i, () => `Ties to cash flows, ${signed(a('cfNetCash'))}`],
    [/^BS_ASSET$/, /interest receivable/i, () => `Cash flows, ${a('cfRec') <= 0 ? 'increase' : 'decrease'} of ${money(Math.abs(a('cfRec')))}`],
    [/^BS_LIABILITY$/, /credit facility|subscription/i, () => (a('cfFacility') ? `${a('cfFacility') < 0 ? 'Repayment' : 'Draw'} of ${money(Math.abs(a('cfFacility')))}` : null)],
    [/^BS_LIABILITY$/, /accrued management fee/i, () => 'One period of fee, see Fees'],
    [/^BS_NET$/, /^net assets/i, () => `Contributions ${money(a('chContrib'))}, distributions (${money(Math.abs(a('chDist')))}), operations ${money(a('chOps'))}`],
    [/^BS_NET$/, /contributions/i, () => (tie('contribNotice') ? `Period capital call of ${money(a('chContrib'))}` : null)],
    [/^BS_NET$/, /distributions/i, () => (tie('distNotice') ? `Period distributions of ${money(Math.abs(a('chDist')))}` : null)],
    [/^BS_NET$/, /accumulated/i, () => `Period net increase from operations, ${money(a('netInc'))}`],
    [/^OPS$/, /^net realized gain/i, () => (rollPresent && Math.abs(rollTotal(8) - a('realized')) < TIE ? 'Gains on repayments, ties to roll-forward' : null)],
    [/^OPS$/, /unrealized/i, () => (rollPresent && Math.abs(rollTotal(9) - a('unrealized')) < TIE ? 'Ties to roll-forward' : null)],
    [/^CASH$/, /net increase in net assets from operations/i, () => (tie('opsCash') ? 'Ties to operations' : null)],
    [/^CASH$/, /realized gain/i, () => 'Ties to operations'],
    [/^CASH$/, /unrealized/i, () => 'Ties to operations'],
    [/^CASH$/, /purchases/i, () => (rollPresent ? 'Deployment, ties to roll-forward' : null)],
    [/^CASH$/, /proceeds/i, () => (rollPresent ? 'Repayments, ties to roll-forward' : null)],
    [/^CASH$/, /interest receivable/i, () => 'Ties to balance sheet'],
    [/^CASH$/, /capital contributions/i, () => (tie('contribNotice') ? 'Capital call notices' : null)],
    [/^CASH$/, /distributions/i, () => (tie('distNotice') ? 'Distribution notices' : null)],
    [/^CASH$/, /credit facility/i, () => (tie('facility') ? 'Lender statement' : null)],
    [/^CASH$/, /^(end|beginning) of period$/i, () => 'Prior period closing cash'],
    [/^CASH$/, /^net increase in cash/i, () => 'Operating plus financing'],
    [/^OPS$/, /management fee/i, () => 'See Fees'],
    [/^OPS$/, /cash interest/i, (line) => {
      const priorInvested = lineFor(lines, 'inv')?.prior;
      const invested = a('inv');
      if (!present(priorInvested) || !priorInvested || !line.prior) return null;
      const move = (invested / priorInvested - 1) * 100;
      const own = (line.admin! / line.prior - 1) * 100;
      return Math.abs(own - move) <= 5 ? `Tracks investments, ${own < 0 ? '−' : '+'}${Math.abs(own).toFixed(1)}%` : null;
    }],
  ];
}

/**
 * The chart lines a statement shows: those with a figure from either source or
 * at the prior date, and the headings over them. The chart holds the lines of
 * every kind of fund, so a partnership's pack and a BDC's 10-Q each show only
 * their own.
 */
export function visibleLines(group: RecLine[]): RecLine[] {
  const valued = (line: RecLine) => line.admin != null || line.shadow != null || line.prior != null;
  return group.filter((line, index) => {
    if (line.role !== 'HEADER' && line.role !== 'NOTE') return valued(line);
    for (const next of group.slice(index + 1)) {
      if (next.role === 'HEADER') return false;
      if (next.role !== 'NOTE' && valued(next)) return true;
    }
    return false;
  });
}

export function buildReview(input: RecInput): RecReview {
  const { fund, periodEnd, today, lines } = input;
  const A = (key: MatchKey) => lineFor(lines, key)?.admin ?? null;
  const P = (key: MatchKey) => lineFor(lines, key)?.prior ?? null;
  const hasStatement = input.statement != null && lines.length > 0;
  const closeName = input.close?.name || `${periodLabel(fund.frequency, periodEnd)} close`;
  const fundOf = (code: string) => attrBind(fund.id, fund.name, code);
  const statementOf = (code: string) => (input.statement ? attrBind(input.statement.id, input.statement.label, code) : null);
  const closeOf = (code: string) => (input.close ? attrBind(input.close.id, closeName, code) : null);
  const lineOf = (key: MatchKey) => dated(adminBind(lineFor(lines, key)), periodEnd, null);
  const priorOf = (key: MatchKey) => priorBind(lineFor(lines, key), input.priorAsOf, input.priorKnowledge);
  // The prior date is the statement's comparative date when it has one: a 10-Q compares with the last fiscal year end.
  const previous = input.priorAsOf || priorPeriodEnd(fund.frequency, periodEnd);
  const spanMonths = Math.max(1, monthSpan(previous, periodEnd));
  const capitalModel: CapitalModel = fund.capitalModel === 'EVERGREEN' ? 'EVERGREEN' : 'DRAWDOWN';
  const drawdown = capitalModel === 'DRAWDOWN';
  const callOf = (call: { id?: string; name?: string }) => (call.id ? attrBind(call.id, call.name || 'Capital call', 'ACTIVITY_AMOUNT') : null);
  const periodCallSources = input.capital.calls.filter((call) => call.date > previous && call.date <= periodEnd).map(callOf);
  const callSources = input.capital.calls.filter((call) => call.date <= periodEnd).map(callOf);
  const distributionSources = (input.capital.distributions || []).map((row) => attrBind(row.id, row.name, 'ACTIVITY_AMOUNT'));
  const bankSource = attrBind(input.evidence.bankEntityId, input.evidence.bankEntityName || 'Bank statement', 'EVIDENCE_AMOUNT');
  const lenderSource = attrBind(input.evidence.lenderEntityId, input.evidence.lenderEntityName || 'Lender statement', 'EVIDENCE_AMOUNT');

  /* statement integrity ------------------------------------------------- */
  const checks: RecCheck[] = [];
  const addCheck = (
    id: string, group: RecCheck['group'], label: string, compared: string,
    a: number | null, b: number | null, aSources: RecBind[], bSources: RecBind[], tie = TIE,
  ) => {
    const result: RecCheck['result'] = !present(a) || !present(b) ? 'Missing' : Math.abs(a - b) < tie ? 'Ties' : 'Break';
    checks.push({ id, group, label, compared, a, b, difference: present(a) && present(b) ? a - b : null, result, aSources, bSources });
  };
  const assets = A('assets');
  const liabilities = A('liabilities');
  const navReported = A('netAssets');
  const materiality = materialityThreshold(navReported, fund.materialityBps).threshold ?? TIE;
  const priorNav = P('netAssets') ?? (lineFor(lines, 'chBegin')?.admin ?? null);
  const priorCertified = P('netAssets');
  const sleeves = lines.filter((line) => line.statement === 'BS_ASSET' && line.role === 'DETAIL' && line.admin != null);
  const priorInv = P('inv');
  const sales = present(A('cfProceeds')) && present(A('realized')) ? A('cfProceeds')! - A('realized')! : null;

  addCheck('balance', 'statements', 'Assets less liabilities equals net assets', 'Balance sheet',
    present(assets) && present(liabilities) ? assets - liabilities : null, navReported,
    binds(lineOf('assets'), lineOf('liabilities')), binds(lineOf('netAssets')));
  // Each part of the balance sheet adds up to its own total. Only lines with a figure count.
  const footing: Array<[string, string, string, MatchKey]> = [
    ['assetsFoot', 'Asset lines add up to total assets', 'BS_ASSET', 'assets'],
    ['liabilitiesFoot', 'Liability lines add up to total liabilities', 'BS_LIABILITY', 'liabilities'],
    ['equityFoot', 'Capital lines add up to net assets', 'BS_NET', 'netAssets'],
  ];
  for (const [id, label, statement, totalKey] of footing) {
    const total = lineFor(lines, totalKey);
    const parts = lines.filter((line) => line.statement === statement && line !== total && line.admin != null && (line.role === 'LINE' || line.role === 'SUBTOTAL'));
    if (!total || total.admin == null || !parts.length) continue;
    addCheck(id, 'statements', label, 'Balance sheet', sum(parts.map((line) => line.admin)), total.admin,
      binds(...parts.map((line) => dated(adminBind(line), periodEnd, null))), binds(lineOf(totalKey)));
  }
  addCheck('opening', 'statements', `Opening net assets equal NAV at ${previous}`, 'Prior certification',
    A('chBegin'), priorCertified, binds(lineOf('chBegin')), binds(priorOf('netAssets')));
  // A statement that prints its total change rolls on it; one that prints only operations and capital rolls on those.
  if (present(A('chTotal'))) {
    addCheck('rollNav', 'statements', 'Roll-forward: opening + total change = closing', 'Changes in net assets',
      present(A('chBegin')) ? A('chBegin')! + A('chTotal')! : null, A('chEnd'),
      binds(lineOf('chBegin'), lineOf('chTotal')), binds(lineOf('chEnd')));
    // Distributions sit beside share transactions in a BDC's statement, and inside capital transactions in a partnership's.
    const capitalParts = present(A('chShares'))
      ? { value: present(A('chDist')) ? A('chDist')! + A('chShares')! : null, sources: binds(lineOf('chDist'), lineOf('chShares')) }
      : { value: A('chCapital'), sources: binds(lineOf('chCapital')) };
    addCheck('changesFoot', 'statements', 'Total change: operations + distributions and capital', 'Changes in net assets',
      present(A('chOps')) && present(capitalParts.value) ? A('chOps')! + capitalParts.value! : null, A('chTotal'),
      binds(lineOf('chOps'), capitalParts.sources), binds(lineOf('chTotal')));
  } else {
    addCheck('rollNav', 'statements', 'Roll-forward: opening + operations + capital = closing', 'Changes in net assets',
      present(A('chBegin')) && present(A('chOps')) && present(A('chCapital')) ? A('chBegin')! + A('chOps')! + A('chCapital')! : null, A('chEnd'),
      binds(lineOf('chBegin'), lineOf('chOps'), lineOf('chCapital')), binds(lineOf('chEnd')));
  }
  addCheck('opsCash', 'statements', 'Net increase from operations, operations vs cash flows', 'Operations, cash flows',
    A('netInc'), A('cfNetOps'), binds(lineOf('netInc')), binds(lineOf('cfNetOps')));
  if (sleeves.length) {
    addCheck('sleeves', 'statements', 'Strategy sleeves sum to total investments', 'Schedule of investments',
      sum(sleeves.map((line) => line.admin)), A('inv'),
      binds(...sleeves.map((line) => dated(adminBind(line), periodEnd, null))), binds(lineOf('inv')));
  }
  if (input.adminSchedule && input.adminSchedule.count > 0) {
    addCheck('schedule', 'statements', `Schedule of investments (${input.adminSchedule.count} positions) vs investments on the balance sheet`, 'Schedule of investments',
      input.adminSchedule.total, A('inv'), input.adminSchedule.sources, binds(lineOf('inv')),
      Math.max(TIE, input.adminSchedule.count * 500));
  }
  const positionBook = input.positions.filter((item) => item.marketValue != null);
  const positionTotal = positionBook.length ? sum(positionBook.map((item) => item.marketValue)) : null;
  // The book ties to the administrator within materiality, once position differences a reviewer has decided are set aside.
  const heldRows = compareHoldings(input);
  const decidedRows = heldRows.rows.filter((row) => row.result !== 'Ties' && present(row.difference)
    && ['ACCEPT', 'ADJUST'].includes(input.dispositions[`hold:${row.id}`]?.decision ?? ''));
  const decidedDifference = sum(decidedRows.map((row) => row.difference));
  addCheck('positions', 'statements', 'Investments vs our position book', 'Positions',
    A('inv'), present(positionTotal) ? positionTotal + decidedDifference : null,
    binds(lineOf('inv')),
    binds(...positionBook.map((item) => {
      const bind = dated(attrBind(item.id, item.name, 'MARKET_VALUE'), periodEnd, null);
      return bind && item.bookSource ? { ...bind, sourceCode: item.bookSource } : bind;
    })),
    materiality);
  {
    const check = checks[checks.length - 1];
    check.tolerance = materiality;
    const open = heldRows.rows.filter((row) => row.result !== 'Ties' && !decidedRows.includes(row));
    const raw = present(A('inv')) && present(positionTotal) ? A('inv')! - positionTotal : null;
    if (present(raw) && Math.abs(raw) >= 1) {
      check.note = `The administrator's investments are $${money3(Math.abs(raw))}M ${raw > 0 ? 'above' : 'below'} our book`
        + (open.length ? ` across ${open.length} position${open.length === 1 ? '' : 's'} (${open.slice(0, 3).map((row) => row.name).join(', ')}${open.length > 3 ? ', …' : ''}), each on the Positions tab` : '')
        + (decidedRows.length ? `; $${money3(Math.abs(decidedDifference))}M of it is decided` : '')
        + (check.result === 'Break'
          ? `. Undecided, that is above materiality of $${money3(materiality)}M: decide each position on the Positions tab and the check ties.`
          : `. That is within materiality of $${money3(materiality)}M.`);
    }
  }
  // Capitalized PIK is the cash flow statement's add-back when it prints one; accretion of discount moves cost too.
  const pikIn = present(A('cfPik')) ? -A('cfPik')! : A('pik');
  const accretion = present(A('cfAccretion')) ? -A('cfAccretion')! : 0;
  addCheck('invRoll', 'statements', present(A('cfAccretion'))
    ? 'Investments: prior + purchases − cost of sales + PIK + accretion + unrealized'
    : 'Investments: prior + purchases − cost of sales + PIK + unrealized', 'Cash flows, operations',
  present(priorInv) && present(A('cfPurchases')) && present(sales) && present(pikIn) && present(A('unrealized'))
    ? priorInv + -A('cfPurchases')! - sales + pikIn + accretion + A('unrealized')! : null,
  A('inv'),
  binds(priorOf('inv'), lineOf('cfPurchases'), lineOf('cfProceeds'), lineOf('realized'), present(A('cfPik')) ? lineOf('cfPik') : lineOf('pik'), lineOf('cfAccretion'), lineOf('unrealized')),
  binds(lineOf('inv')));
  addCheck('cashCf', 'evidence', 'Closing cash, cash flows vs balance sheet', 'Cash flows, balance sheet',
    present(A('cfBegin')) && present(A('cfNetCash')) ? A('cfBegin')! + A('cfNetCash')! + (A('cfFx') ?? 0) : null, A('cash'),
    binds(lineOf('cfBegin'), lineOf('cfNetCash'), lineOf('cfFx')), binds(lineOf('cash')));
  addCheck('bank', 'evidence', 'Closing cash vs bank statement', 'Bank statement', A('cash'), input.evidence.bank,
    binds(lineOf('cash')), binds(bankSource));
  if (drawdown) {
    addCheck('contribNotice', 'evidence', 'Contributions in period vs capital call notices', 'Call notices',
      A('chContrib'), input.capital.callsInPeriod, binds(lineOf('chContrib')), binds(...periodCallSources));
    addCheck('distNotice', 'evidence', 'Distributions in period vs distribution notices', 'Distribution notices',
      present(A('chDist')) ? Math.abs(A('chDist')!) : null, input.capital.distributionsInPeriod,
      binds(lineOf('chDist')), binds(...distributionSources));
  }
  const priorFacility = P('fac');
  addCheck('facility', 'evidence', 'Credit facility: prior less repayment vs lender statement', 'Lender statement',
    present(priorFacility) && present(A('cfFacility')) ? priorFacility + A('cfFacility')! : null, input.evidence.lender,
    binds(priorOf('fac'), lineOf('cfFacility')), binds(lenderSource));
  // The report's own checks: the ones that fail, and the headline totals, each with both figures.
  const sourceBinds = binds(statementOf('STATEMENT_SOURCE_CHECKS'));
  (input.sourceChecks?.checks || []).forEach((item, index) => {
    checks.push({
      id: `report:${index}`, group: 'statements', origin: 'report', label: item.label, compared: item.where,
      a: item.reported, b: item.computed, difference: item.difference, result: item.result,
      aSources: sourceBinds, bSources: sourceBinds,
    });
  });
  const checksByKey = Object.fromEntries(checks.map((check) => [check.id, check]));
  const evidenceChecks = checks.filter((check) => !(check.id === 'facility' && !fund.hasFacility));
  const scoped = checks.filter((check) => evidenceChecks.includes(check));
  let breaks = scoped.filter((check) => check.result === 'Break').length;
  let missing = scoped.filter((check) => check.result === 'Missing').length;

  /* roll-forward ------------------------------------------------------- */
  const roll = buildRoll(input.positions, lines, periodEnd, input.priorAsOf, input.priorKnowledge);

  /* items --------------------------------------------------------------- */
  const decide = (id: string) => input.dispositions[id] ?? null;
  const items: RecItem[] = [];
  const addItem = (item: Omit<RecItem, 'decision' | 'note' | 'dispositionId' | 'decisionSources' | 'noteSources' | 'suggestion'>) => {
    const disposition = decide(item.id);
    const suggestion = disposition?.suggestion && ['ACCEPT', 'ADJUST', 'QUERY'].includes(disposition.suggestion.decision) ? disposition.suggestion : null;
    const decisionSources = disposition?.id ? binds(attrBind(disposition.id, item.title, 'DISPOSITION_DECISION')) : [];
    const noteSources = disposition?.id ? binds(attrBind(disposition.id, item.title, 'DISPOSITION_NOTE')) : [];
    const effectSources = disposition?.id ? binds(item.effectSources, attrBind(disposition.id, item.title, 'DISPOSITION_EFFECT')) : item.effectSources;
    items.push({
      ...item,
      effectSources,
      decisionSources,
      noteSources,
      decision: disposition?.decision && disposition.decision !== 'EXPLAIN' ? disposition.decision : null,
      note: disposition?.note ?? '',
      dispositionId: disposition?.id ?? null,
      suggestion,
    });
  };

  // management fee: the rate on its base for the months the statement covers.
  const share = spanMonths / 12;
  const basisOf = (value: string | null | undefined): MgmtFeeBasis =>
    value === 'NET_ASSETS' || value === 'TOTAL_ASSETS' || value === 'INVESTED_CAPITAL' ? value : 'COMMITMENTS';
  const mgmtFeeBasis: MgmtFeeBasis = basisOf(fund.mgmtFeeBasis);
  const average = (now: number | null, then: number | null) => (present(now) && present(then) ? (now + then) / 2 : now);
  const investedCapital = input.adminSchedule?.cost ?? (input.pack?.holdings.length && input.pack.holdings.some((holding) => present(holding.cost))
    ? sum(input.pack.holdings.map((holding) => holding.cost)) : null);
  const baseFor = (basis: MgmtFeeBasis) => basis === 'NET_ASSETS'
    ? average(navReported, priorNav)
    : basis === 'TOTAL_ASSETS' ? average(assets, P('assets')) : basis === 'INVESTED_CAPITAL' ? investedCapital : fund.commitments;
  const basisLabelOf = (basis: MgmtFeeBasis) => basis === 'NET_ASSETS' ? 'average net assets' : basis === 'TOTAL_ASSETS' ? 'average total assets' : basis === 'INVESTED_CAPITAL' ? 'invested capital' : 'commitments';
  // The fee steps down, usually at the end of the investment period, to a new rate and often a new basis.
  const feeTerms = feeSegments({
    ratePct: fund.feeRatePct, basis: mgmtFeeBasis, stepDownDate: fund.mgmtFeeStepDownDate ?? null,
    stepDownRatePct: fund.mgmtFeeStepDownRatePct ?? null, stepDownBasis: fund.mgmtFeeStepDownBasis ?? null,
  }, previous, periodEnd, spanMonths).map((segment) => ({ ...segment, base: baseFor(basisOf(segment.basis)) }));
  const lastTerms = feeTerms[feeTerms.length - 1];
  const feeBase = feeTerms.length === 1 ? feeTerms[0].base : lastTerms.base;
  const basisLabel = feeTerms.length === 1 ? basisLabelOf(mgmtFeeBasis) : feeTerms.map((segment) => basisLabelOf(basisOf(segment.basis))).join(', then ');
  const feeRate = feeTerms.length === 1 ? feeTerms[0].ratePct : lastTerms.ratePct;
  const mgmtAdmin = A('mgmt') ?? A('accFee');
  const recalculated = feeTerms.every((segment) => present(segment.base) && present(segment.ratePct))
    ? sum(feeTerms.map((segment) => segment.base! * (segment.ratePct! / 100) * segment.share))
    : null;
  const mgmtDiff = present(mgmtAdmin) && present(recalculated) ? mgmtAdmin - recalculated : null;
  const mgmtPct = present(mgmtDiff) && recalculated ? mgmtDiff / recalculated : null;
  const impliedBase = present(mgmtAdmin) && present(feeRate) && feeRate ? mgmtAdmin / share / (feeRate / 100) : null;
  const stepDownNote = feeTerms.length > 1 ? ` The fee steps down on ${addDays(lastTerms.from, 1)} to ${lastTerms.ratePct}% on ${basisLabelOf(basisOf(lastTerms.basis))}; the period is charged at each rate for its days.` : '';
  const rateSource = fundOf('FUND_MGMT_FEE_RATE_PCT');
  const baseSourceOf = (basis: MgmtFeeBasis) => basis === 'NET_ASSETS'
    ? binds(lineOf('netAssets'), priorOf('netAssets'), fundOf('FUND_MGMT_FEE_BASIS'))
    : basis === 'TOTAL_ASSETS' ? binds(lineOf('assets'), priorOf('assets'), fundOf('FUND_MGMT_FEE_BASIS'))
      : basis === 'INVESTED_CAPITAL' ? binds(input.adminSchedule?.sources ?? [], fundOf('FUND_MGMT_FEE_BASIS')) : binds(fundOf('FUND_TOTAL_COMMITMENTS'));
  const baseSource = binds(...feeTerms.map((segment) => baseSourceOf(basisOf(segment.basis))),
    feeTerms.length > 1 ? binds(fundOf('FUND_MGMT_FEE_STEPDOWN_DATE'), fundOf('FUND_MGMT_FEE_STEPDOWN_RATE_PCT'), fundOf('FUND_MGMT_FEE_STEPDOWN_BASIS')) : []);
  const frequencySource = fundOf('FUND_CLOSE_FREQUENCY');
  const mgmtLine = lineFor(lines, 'mgmt') ?? lineFor(lines, 'accFee');
  const mgmtAdminSource = adminBind(mgmtLine);
  const feeOurs = binds(rateSource, baseSource, frequencySource);
  const feeEffect = binds(mgmtAdminSource, rateSource, baseSource);
  // The administrator's own calculation, when the pack's fee page was read: its day count and any adjustment explain the difference.
  const reportedPack = input.pack?.reported ?? null;
  const reportedOf = (code: string) => (reportedPack ? attrBind(reportedPack.statementId, reportedPack.statementName, code) : null);
  const feeWorking = (() => {
    if (!reportedPack || !present(reportedPack.feeCalculated) || !present(mgmtAdmin) || !present(recalculated)) return null;
    const dayCount = reportedPack.feeDayCount;
    const days = reportedPack.feeDays;
    const adjustment = reportedPack.feeAdjustment ?? 0;
    const label = reportedPack.feeAdjustmentLabel;
    const fromDays = reportedPack.feeCalculated! - recalculated!;
    const rest = mgmtAdmin! - reportedPack.feeCalculated! - adjustment;
    const parts = [
      Math.abs(fromDays) >= 1 ? `$${money3(Math.abs(fromDays))}M from the day count${dayCount ? ` (${dayCount}${present(days) ? ` for ${days} days` : ''} against ${spanMonths} months of the year)` : ''}` : '',
      Math.abs(adjustment) >= 1 ? `$${money3(Math.abs(adjustment))}M ${label ? `"${label}"` : 'adjustment'} added on top` : '',
      Math.abs(rest) >= 1 ? `$${money3(Math.abs(rest))}M the administrator's calculation does not show` : '',
    ].filter(Boolean);
    const why = `The administrator charges $${money3(mgmtAdmin!)}M: its calculation works out $${money3(reportedPack.feeCalculated!)}M${dayCount ? ` on ${dayCount}` : ''}${Math.abs(adjustment) >= 1 ? ` and adds $${money3(adjustment)}M${label ? ` "${label}"` : ''}` : ''}. We work out $${money3(recalculated!)}M on ${basisLabel} at the fund's rate. The difference is ${parts.join(', and ')}.`;
    const next = Math.abs(adjustment) >= 1
      ? `Query the administrator: what does the $${Math.round(Math.abs(adjustment)).toLocaleString('en-US')} ${label ? `"${label}"` : 'adjustment'} correct, and is ${dayCount || 'its day count'} the LPA's? (Fund accountant)`
      : `Confirm the LPA charges the fee on ${dayCount || 'the administrator\'s day count'}; if it does, accept. (Fund accountant)`;
    return { why, next, sources: binds(reportedOf('STATEMENT_FEE_CALCULATED'), reportedOf('STATEMENT_FEE_ADJUSTMENT'), reportedOf('STATEMENT_FEE_DAY_COUNT')) };
  })();
  if (present(mgmtPct) && Math.abs(mgmtPct) > 0.005) {
    addItem({
      id: 'fee', tab: 'fees', title: 'Management fee accrual', admin: mgmtAdmin!, ours: recalculated!, effect: mgmtAdmin! - recalculated!, unit: 'USD', drift: false,
      why: (feeWorking
        ? feeWorking.why
        : feeTerms.length === 1 && mgmtFeeBasis === 'COMMITMENTS'
          ? `The fee charged implies a base of $${money(impliedBase!)}M against $${money(feeBase!)}M commitments over ${spanMonths} months. Ask the administrator for its fee calculation: a day count other than months, a true-up or a change in commitments explains most of it.`
          : `The fee implies a base of $${money(impliedBase!)}M against $${money(feeBase!)}M ${basisLabel} over ${spanMonths} months. The fee is charged on each month's opening balance, so a large flow in the period moves it; ask for the monthly fee calculation.`) + stepDownNote,
      next: feeWorking?.next ?? 'Query the administrator for its fee calculation. (Fund accountant)',
      adminSources: binds(mgmtAdminSource), oursSources: feeOurs, effectSources: binds(feeEffect, feeWorking?.sources ?? []),
    });
  }

  // performance fee: carried interest on a liquidation waterfall, or an incentive fee on income over a hurdle.
  const perfFeeBasis: PerfFeeBasis = fund.perfFeeBasis === 'INCOME' ? 'INCOME' : 'WATERFALL';
  const income = perfFeeBasis === 'INCOME';
  const calls = input.capital.calls.filter((call) => call.date <= periodEnd);
  const contributions = present(A('contrib')) ? A('contrib')! : sum(calls.map((call) => call.amount));
  const distributions = present(A('cumDist')) ? Math.abs(A('cumDist')!) : 0;
  const prefPct = fund.prefPct ?? 0;
  const carryPct = fund.carryPct ?? 0;
  const catchUpPct = fund.catchUpPct ?? 100;
  const perfLineAdmin = A('perf');
  // Pre-incentive net investment income is before the incentive fee and before the class distribution and servicing fees, which those classes bear alone.
  const preIncentive = income && present(A('nii')) ? A('nii')! + (perfLineAdmin ?? 0) + (A('servicing') ?? 0) : null;
  const openingNav = priorNav;
  const hurdle = income
    ? (present(openingNav) ? openingNav * (prefPct / 100) * (spanMonths / 12) : 0)
    : sum(calls.map((call) => call.amount * (prefPct / 100) * (daysBetween(call.date, periodEnd) / 365)));
  const profit = income ? (preIncentive ?? 0) : (navReported ?? 0) + distributions - contributions;
  const excess = Math.max(0, profit - hurdle);
  const carry = Math.max(0, Math.min(excess * (catchUpPct / 100), (carryPct / 100) * profit));
  // A partnership holds carry in the GP's capital account: a reallocation of partners' capital, not an expense or a liability.
  // The administrator's figure is then its waterfall, or the GP's carry balance, and booking it does not move NAV.
  const gpCarryAccounts = (input.pack?.capitalAccounts ?? []).filter((account) => account.isGp && present(account.carryBalance));
  const gpCarryHeld = gpCarryAccounts.length ? sum(gpCarryAccounts.map((account) => account.carryBalance)) : null;
  const carryInCapital = !income && !present(A('accPerf')) && !present(perfLineAdmin) && (present(reportedPack?.gpCarry) || present(gpCarryHeld));
  const perfAdmin = carryInCapital
    ? (reportedPack?.gpCarry ?? gpCarryHeld)!
    : income ? (perfLineAdmin ?? A('accPerf') ?? 0) : (A('accPerf') ?? perfLineAdmin ?? 0);
  const perfReady = present(fund.carryPct) && present(fund.prefPct) && hasStatement && (!income || present(preIncentive));
  const contribSources = present(A('contrib')) ? binds(lineOf('contrib')) : binds(...callSources);
  const distributionLineSources = binds(lineOf('cumDist'));
  const navSources = income ? binds(priorOf('netAssets'), lineOf('chBegin')) : binds(lineOf('netAssets'));
  const prefSource = fundOf('FUND_PREF_RETURN_PCT');
  const carryRateSource = fundOf('FUND_CARRY_PCT');
  const catchUpSource = fundOf('FUND_CATCH_UP_PCT');
  const irrSource = fundOf('FUND_NET_IRR');
  const profitSources = income ? binds(lineOf('nii'), lineOf('perf'), lineOf('servicing')) : binds(navSources, distributionLineSources, contribSources);
  const hurdleSources = income ? binds(navSources, prefSource) : binds(...callSources, prefSource);
  const excessSources = binds(profitSources, hurdleSources);
  const carrySources = binds(excessSources, carryRateSource, catchUpSource, fundOf('FUND_PERF_FEE_BASIS'));
  const perfAdminSource = carryInCapital
    ? (present(reportedPack?.gpCarry) ? reportedOf('STATEMENT_GP_CARRY') : binds(...gpCarryAccounts.map((account) => packBind(account.id, account.name, 'CAPACCT_CARRY_BALANCE', periodEnd))))
    : adminBind(income ? (lineFor(lines, 'perf') ?? lineFor(lines, 'accPerf')) : (lineFor(lines, 'accPerf') ?? lineFor(lines, 'perf')));
  if (perfReady && Math.abs(carry - perfAdmin) > Math.max(PERF_FEE_FLOOR, carryInCapital ? materiality : 0)) {
    addItem({
      id: 'perf', tab: 'fees', title: income ? 'Incentive fee on income' : carryInCapital ? 'Carried interest on the waterfall' : 'Performance fee accrual',
      admin: perfAdmin, ours: carry, effect: carryInCapital ? 0 : perfAdmin - carry, unit: 'USD', drift: false,
      next: carryInCapital
        ? 'Ask the administrator for its waterfall inputs: contributions, distributions and the preferred return it used. (Fund controller)'
        : income ? 'Ask the administrator for the quarterly incentive fee calculation. (Fund accountant)' : 'Ask the administrator for the hypothetical liquidation waterfall. (Fund controller)',
      why: carryInCapital
        ? `The administrator's waterfall gives the general partner $${money3(perfAdmin)}M of carry, held in its capital account; on the fund's terms it is $${money3(carry)}M. Carry moves capital from the limited partners to the general partner, so NAV does not change, but each investor's capital account does.`
        : income
        ? `${carryPct}% of pre-incentive net investment income of $${money(profit)}M, over a hurdle of $${money(hurdle)}M (${prefPct}% a year on opening net assets for ${spanMonths} months) with a ${catchUpPct}% catch-up, gives $${money3(carry)}M against $${money3(perfAdmin)}M in the statements. The fee is worked quarter by quarter on each quarter's opening net assets; ask for the quarterly incentive fee calculation.`
        : perfAdmin === 0
          ? `No incentive accrual in the pack while the hypothetical waterfall implies ${money(carry)}M${fund.netIrr != null ? ` and net IRR is ${fund.netIrr}%` : ''}. Request the hypothetical liquidation waterfall.`
          : 'Administrator accrual differs from the hypothetical liquidation waterfall. Request the waterfall.',
      adminSources: binds(perfAdminSource), oursSources: carrySources, effectSources: binds(perfAdminSource, carrySources),
    });
  }

  // interest receivable
  const accruals = input.positions.filter((item) => item.roll && present(item.roll.ourAccrued))
    .map((item) => ({
      id: item.id,
      name: item.name,
      admin: item.roll!.endAccrued,
      ours: item.roll!.ourAccrued as number,
      difference: item.roll!.endAccrued - (item.roll!.ourAccrued as number),
      adminSources: binds(rollBind(item, 'ROLL_END_ACCRUED')),
      oursSources: binds(rollBind(item, 'ROLL_OUR_ACCRUED')),
    }));
  if (accruals.length) {
    const adminRec = A('rec') ?? sum(accruals.map((row) => row.admin));
    const oursRec = sum(input.positions.filter((item) => item.roll).map((item) => (present(item.roll!.ourAccrued) ? item.roll!.ourAccrued : item.roll!.endAccrued)));
    const adminRecSources = A('rec') != null
      ? binds(lineOf('rec'))
      : binds(...accruals.map((row) => row.adminSources));
    const oursRecSources = binds(...input.positions.filter((item) => item.roll).map((item) => (
      present(item.roll!.ourAccrued) ? rollBind(item, 'ROLL_OUR_ACCRUED') : rollBind(item, 'ROLL_END_ACCRUED')
    )));
    if (Math.abs(adminRec - oursRec) >= TIE) {
      addItem({
        id: 'int', tab: 'val', title: 'Interest receivable', admin: adminRec, ours: oursRec, effect: oursRec - adminRec, unit: 'USD', drift: false,
        why: (() => {
          const largest = [...accruals].filter((row) => Math.abs(row.difference) >= 1).sort((left, right) => Math.abs(right.difference) - Math.abs(left.difference)).slice(0, 3);
          const share = largest.length && adminRec !== oursRec ? Math.abs(largest[0].difference / (adminRec - oursRec)) : 0;
          return `The administrator's receivable is $${money3(Math.abs(adminRec - oursRec))}M ${adminRec < oursRec ? 'below' : 'above'} our loan-level accrual.`
            + (largest.length ? ` ${largest[0].name} accounts for $${money3(Math.abs(largest[0].difference))}M${share >= 0.95 ? ', all of it' : ` (${Math.round(share * 100)}%)`}${largest.length > 1 ? `; then ${largest.slice(1).map((row) => `${row.name} $${money3(Math.abs(row.difference))}M`).join(', ')}` : ''}.` : '');
        })(),
        next: (() => {
          const top = [...accruals].sort((left, right) => Math.abs(right.difference) - Math.abs(left.difference))[0];
          return top && Math.abs(top.difference) >= 1
            ? `Ask the administrator for ${top.name}'s accrual: its rate, last payment date and any non-accrual. (Valuation analyst)`
            : 'Ask the administrator for the accrual schedule by position. (Valuation analyst)';
        })(),
        adminSources: adminRecSources, oursSources: oursRecSources, effectSources: binds(adminRecSources, oursRecSources),
      });
    }
  }

  // income from positions: what the book should have earned at its own terms, against the statement of operations
  const incomeCheck = input.income && input.income.positions.length
    ? expectedIncome({
      previous, periodEnd, positions: input.income.positions, curves: input.income.curves,
      reported: { cash: A('cashInt'), pik: A('pik'), cashSources: binds(lineOf('cashInt')), pikSources: binds(lineOf('pik')) },
      tolerancePct: fund.incomeTolerancePct ?? DEFAULT_INCOME_TOLERANCE_PCT,
    })
    : null;
  if (incomeCheck) {
    const left = incomeCheck.incomplete ? ` ${incomeCheck.incomplete} position${incomeCheck.incomplete === 1 ? '' : 's'} could not be worked out and ${incomeCheck.incomplete === 1 ? 'is' : 'are'} not in the expected figure.` : '';
    const index = incomeCheck.impliedIndex.length ? ` With no forward curve on file, floating positions use the index level the administrator's schedule implies (${incomeCheck.impliedIndex.map((level) => `${level.index} ${(level.rate * 100).toFixed(2)}%`).join(', ')}).` : '';
    for (const [id, title, reportedValue, expected, difference, pct, reportedSources, expectedSources] of [
      ['income', 'Interest income from positions', incomeCheck.reportedCash, incomeCheck.expectedCash, incomeCheck.cashDifference, incomeCheck.cashDifferencePct, incomeCheck.sources.reportedCash, incomeCheck.sources.expectedCash],
      ['pikIncome', 'PIK income from positions', incomeCheck.reportedPik, incomeCheck.expectedPik, incomeCheck.pikDifference, incomeCheck.pikDifferencePct, incomeCheck.sources.reportedPik, incomeCheck.sources.expectedPik],
    ] as const) {
      if (!incomeOff(difference, pct, incomeCheck.tolerancePct) || reportedValue == null) continue;
      addItem({
        id, tab: 'val', title, admin: reportedValue, ours: expected, effect: expected - reportedValue, unit: 'USD', drift: false,
        next: `Ask the administrator for ${id === 'pikIncome' ? 'PIK' : 'interest'} income by position and match it with our accruals. (Valuation analyst)`,
        why: `The statement reports $${money3(reportedValue)}M; the positions should have earned $${money3(expected)}M at their own par and coupons over the period, ${Math.abs(pct!).toFixed(1)}% ${difference! > 0 ? 'more' : 'less'} than expected, beyond the ${incomeCheck.tolerancePct}% tolerance.${index}${left} Ask the administrator for the income by position: a missing or extra position, a non-accrual, a repayment date or a rate reset explains most differences.`,
        adminSources: reportedSources, oursSources: expectedSources, effectSources: binds(reportedSources, expectedSources),
      });
    }
  }

  // facility cost: the interest and fees the drawn balance should cost on the facility's own terms
  const facilityTerms = fund.facility ?? null;
  const facilityCost = A('facCost');
  const facilityIndex = (() => {
    const levels = incomeCheck?.impliedIndex ?? [];
    const wanted = (facilityTerms?.benchmark || '').toUpperCase();
    return levels.find((level) => wanted && wanted.includes(level.index.toUpperCase())) ?? levels[0] ?? null;
  })();
  const drawnAverage = average(A('fac'), P('fac'));
  if (facilityTerms && present(facilityCost) && present(drawnAverage) && present(facilityTerms.spreadBps) && facilityIndex) {
    const days = daysBetween(previous, periodEnd);
    const rate = facilityIndex.rate + facilityTerms.spreadBps / 10000;
    const interest = drawnAverage * rate * days / 360;
    const unused = present(facilityTerms.commitment) && present(facilityTerms.unusedFeeBps) ? Math.max(0, facilityTerms.commitment - drawnAverage) * (facilityTerms.unusedFeeBps / 10000) * days / 360 : 0;
    const expectedCost = interest + unused;
    const off = facilityCost - expectedCost;
    if (Math.abs(off) >= Math.max(materiality, Math.abs(expectedCost) * 0.05)) {
      const termSources = binds(attrBind(facilityTerms.id, facilityTerms.name, 'FACILITY_SPREAD_BPS'), attrBind(facilityTerms.id, facilityTerms.name, 'FACILITY_UNUSED_FEE_BPS'), attrBind(facilityTerms.id, facilityTerms.name, 'FACILITY_COMMITMENT'), lineOf('fac'), priorOf('fac'));
      const costSources = binds(lineOf('facCost'));
      addItem({
        id: 'facilityCost', tab: 'fees', title: 'Facility interest and fees', admin: facilityCost, ours: expectedCost, effect: facilityCost - expectedCost, unit: 'USD', drift: false,
        why: `The statements charge $${money3(facilityCost)}M; an average drawn balance of $${money(drawnAverage)}M at ${facilityIndex.index} ${(facilityIndex.rate * 100).toFixed(2)}% plus ${facilityTerms.spreadBps} bps for ${days} days (ACT/360) costs $${money3(interest)}M${unused ? `, and the unused fee on the rest of the $${money(facilityTerms.commitment!)}M commitment $${money3(unused)}M` : ''}: $${money3(expectedCost)}M in all, and the charge is ${Math.abs(off / expectedCost * 100).toFixed(0)}% ${off > 0 ? 'above' : 'below'} that. The index is the level the administrator's schedule implies; draws inside the quarter, upfront fees amortized, or a rate floor explain some of it.`,
        next: 'Ask the administrator for the lender\'s interest notices for the quarter and what the expense line holds beyond interest and the unused fee. (Fund accountant)',
        adminSources: costSources, oursSources: termSources, effectSources: binds(costSources, termSources),
      });
    }
  }

  // marks
  const marks = input.positions.filter((item) => present(item.mark) && present(item.agentMark)).map((item) => {
    const fv = item.roll?.endFv ?? item.marketValue ?? 0;
    const difference = item.mark! - item.agentMark!;
    const effect = item.mark ? fv * (item.agentMark! - item.mark!) / item.mark! : 0;
    // A mark entered by hand opens on the Manual Entry source: who entered it, when and why.
    const adminByHand = Boolean(item.markFill && item.markFill.replacedBy == null);
    const agentByHand = Boolean(item.agentMarkFill && item.agentMarkFill.replacedBy == null);
    const handBind = (code: string) => {
      const bind = attrBind(item.id, item.name, code);
      return bind ? { ...bind, sourceCode: 'MANUAL' } : null;
    };
    const adminSources = binds(adminByHand ? handBind('POSITION_MARK') : attrBind(item.id, item.name, 'POSITION_MARK'));
    const agentSources = binds(agentByHand ? handBind('POSITION_AGENT_MARK') : attrBind(item.id, item.name, 'POSITION_AGENT_MARK'));
    const valueSource = item.roll ? rollBind(item, 'ROLL_END_FV') : attrBind(item.id, item.name, 'MARKET_VALUE');
    return {
      id: item.id, name: item.name, admin: item.mark!, agent: item.agentMark!, difference, effect,
      flagged: Math.abs(difference) > MARK_TOLERANCE_PTS,
      adminByHand, agentByHand,
      adminSources, agentSources, effectSources: binds(adminSources, agentSources, valueSource),
    };
  });
  // A file's mark that arrived after one was entered by hand: the close now uses the file's, and a difference is looked at.
  for (const item of input.positions) {
    for (const fill of [item.markFill, item.agentMarkFill]) {
      const entered = typeof fill?.value === 'number' ? fill.value : Number(fill?.value);
      if (!fill || fill.replacedBy == null || !Number.isFinite(entered) || Math.abs(fill.replacedBy - entered) < 0.005) continue;
      const whose = fill.code === 'POSITION_MARK' ? 'administrator' : 'valuation agent';
      const fileBind = binds(attrBind(item.id, item.name, fill.code));
      const handBind = binds({ ...attrBind(item.id, item.name, fill.code)!, sourceCode: 'MANUAL' });
      addItem({
        id: `fill:${item.id}:${fill.code}`, tab: 'val', title: `${item.name} ${fill.label.toLowerCase()} entered by hand`, admin: fill.replacedBy, ours: entered, effect: 0, unit: 'POINTS', drift: false,
        why: `${fill.enteredBy ?? 'A person'} entered ${entered.toFixed(2)} by hand while the ${whose}'s mark was missing. The ${whose} has since sent ${fill.replacedBy.toFixed(2)}, which the close now uses.`,
        next: `Confirm the ${whose}'s ${fill.replacedBy.toFixed(2)} and withdraw the hand entry on Rec inputs, or query the difference. (Valuation analyst)`,
        adminSources: fileBind, oursSources: handBind, effectSources: binds(fileBind, handBind),
      });
    }
  }
  for (const mark of marks.filter((row) => row.flagged)) {
    addItem({
      id: `pos:${mark.id}`, tab: 'val', title: `${mark.name} mark`, admin: mark.admin, ours: mark.agent, effect: mark.effect, unit: 'POINTS', drift: false,
      why: `The administrator marks it at ${mark.admin.toFixed(2)}, the valuation agent at ${mark.agent.toFixed(2)}: ${Math.abs(mark.difference).toFixed(2)} points apart. The NAV effect is what using the agent's price would do.`,
      next: `Ask the administrator which price it used for ${mark.name} and why it differs from the valuation agent's. (Valuation analyst)`,
      adminSources: mark.adminSources, oursSources: mark.agentSources, effectSources: mark.effectSources,
    });
  }

  // positions against the administrator's schedule of investments
  const holdings = compareHoldings(input);
  if (holdings.present && holdings.bookOnFile) {
    for (const row of holdings.rows.filter((item) => item.result !== 'Ties')) {
      const admin = row.admin ?? 0;
      const ours = row.ours ?? 0;
      addItem({
        id: `hold:${row.id}`, tab: 'pos', title: `${row.name} value`, admin, ours, effect: ours - admin, unit: 'USD', drift: false,
        why: row.result === 'Admin only'
          ? 'On the administrator\'s schedule of investments but not in our book: a trade we have not booked, or one the administrator booked in error.'
          : row.result === 'Ours only'
            ? 'In our book but not on the administrator\'s schedule: a trade the administrator has not booked, or a position that has left the fund.'
            : `The administrator values this position $${money3(Math.abs(row.difference ?? 0))}M ${(row.difference ?? 0) > 0 ? 'above' : 'below'} our book. The NAV effect is what using our value would do.`,
        next: row.result === 'Admin only' || row.result === 'Ours only'
          ? `Match ${row.name}'s trades with the administrator's. (Portfolio accountant)`
          : `Match ${row.name}'s value with the administrator: a paydown, a trade or a different mark explains it. (Portfolio accountant)`,
        adminSources: row.adminSources, oursSources: row.oursSources, effectSources: binds(row.adminSources, row.oursSources),
      });
    }
  }

  // drift
  // our roll-forward, built from the transactions on file, against the administrator's as presented
  const rollCompare = compareRollForward(input.positions, input.priorAsOf, input.priorKnowledge);
  for (const row of rollCompare.rows.filter((item) => item.state === 'Differs' && item.worst)) {
    const worst = row.worst!;
    const index = rollCompare.columns.findIndex((column) => column.key === worst.key);
    const others = row.diff.filter((value, at) => at !== 0 && at !== 10 && at !== index && present(value) && Math.abs(value) >= rollCompare.tolerance).length;
    addItem({
      // The ending value is the position's value against the administrator's, which the positions comparison already raises.
      id: `roll:${row.id}`, tab: 'roll', title: `${row.name} period activity`, admin: worst.admin, ours: worst.ours, effect: 0, unit: 'USD', drift: false,
      why: `Built from the ${row.transactions.length - row.unmapped} transactions on file, ${worst.label.toLowerCase()} for the period is $${money3(Math.abs(worst.ours))}M; the administrator's roll-forward shows $${money3(Math.abs(worst.admin))}M, $${money3(Math.abs(worst.difference))}M apart.`
        + (others ? ` ${others} other column${others === 1 ? '' : 's'} also differ${others === 1 ? 's' : ''}.` : '')
        + (row.unmapped ? ` ${row.unmapped} transaction${row.unmapped === 1 ? ' is' : 's are'} of a type the roll-forward does not know and sit${row.unmapped === 1 ? 's' : ''} in no column.` : '')
        + ' A transaction one side has and the other does not, one booked to a different period, or one classed differently explains it.',
      next: `Match ${row.name}'s transactions for the period with the administrator's. (Portfolio accountant)`,
      adminSources: row.adminSources[index] ?? [], oursSources: row.oursSources[index] ?? [],
      effectSources: binds(row.adminSources[index] ?? [], row.oursSources[index] ?? []),
    });
  }

  const explainRules = explainDrift(lines, roll, checksByKey);
  const statementKinds: Array<[string, string, (line: RecLine) => boolean]> = [
    ['BS', 'Statement of assets and liabilities', (line) => line.statement.startsWith('BS_')],
    ['OPS', 'Statement of operations', (line) => line.statement === 'OPS'],
    ['CHANGES', 'Statement of changes in net assets', (line) => line.statement === 'CHANGES'],
    ['CASH', 'Statement of cash flows', (line) => line.statement === 'CASH'],
  ];
  const drift: RecDriftRow[] = [];
  const driftFlag = (change: number, prior: number, explained: string | null, ratio: boolean) => {
    if (explained) return false;
    if (!prior) return false;
    return Math.abs(change / Math.abs(prior)) * 100 > input.driftThresholdPct && (ratio || Math.abs(change) >= DRIFT_FLOOR);
  };
  const statements = statementKinds.map(([kind, title, belongs]) => ({
    kind,
    title,
    lines: visibleLines(lines.filter(belongs).sort((left, right) => left.order - right.order)).map((line) => {
      const current = line.admin;
      const prior = line.prior;
      const comparable = current != null && prior != null && line.role !== 'HEADER' && line.role !== 'NOTE' && kind !== 'CHANGES';
      let explained: string | null = null;
      if (comparable) {
        const rule = explainRules.find(([statement, label]) => statement.test(line.statement) && (!label || label.test(line.label)));
        explained = rule ? rule[2](line) : null;
        if (!explained && line.statement === 'BS_ASSET' && line.role === 'DETAIL' && roll.present) explained = 'Position roll-forward';
        if (!explained && (line.role === 'SUBTOTAL' || line.role === 'TOTAL')) explained = 'Sum of components';
      }
      const change = comparable ? current! - prior! : null;
      const flagged = comparable ? driftFlag(change!, prior!, explained, false) : false;
      const internal = line.shadow;
      const variance = current != null && internal != null ? current - internal : null;
      const base = internal != null && Math.abs(internal) > 1 ? Math.abs(internal) : (current != null ? Math.abs(current) : 0);
      const varianceFlagged = variance != null && base > 1 && Math.abs(variance / base) * 100 > (input.statement?.tolerancePct ?? 0.5);
      const currentSources = binds(dated(adminBind(line), periodEnd, null));
      const internalSources = internal != null ? binds(dated(internalBind(line), periodEnd, null)) : [];
      const priorSources = binds(priorBind(line, input.priorAsOf, input.priorKnowledge));
      if (comparable) {
        drift.push({
          id: `drift:${lineKey(line.statement, line.label)}`,
          label: `${title.replace('Statement of ', '').replace(/^./, (c) => c.toUpperCase())}: ${line.label}`,
          prior: prior!, current: current!, change: change!,
          changePct: prior ? (change! / Math.abs(prior)) * 100 : null,
          explained, flagged, ratio: false, currentSources, priorSources,
        });
      }
      return {
        id: line.id, code: line.code, label: line.label, role: line.role, indent: line.indent, unit: line.unit ?? 'AMOUNT',
        current, internal, variance, varianceFlagged, prior: line.prior, change,
        changePct: change != null && prior ? (change / Math.abs(prior)) * 100 : null,
        flagged, currentSources, internalSources, priorSources,
      };
    }),
  })).filter((statement) => statement.lines.length > 0);

  // ratio rows
  const ratio = (
    id: string, label: string, prior: number | null, current: number | null,
    currentSources: RecBind[], priorSources: RecBind[], explained: string | null = null,
  ) => {
    if (!present(prior) || !present(current)) return;
    const change = current - prior;
    drift.push({
      id: `drift:ratio:${id}`, label, prior, current, change,
      changePct: prior ? (change / Math.abs(prior)) * 100 : null,
      explained, flagged: driftFlag(change, prior, explained, true), ratio: true, currentSources, priorSources,
    });
  };
  const safe = (n: number | null, d: number | null, scale = 1) => (present(n) && present(d) && d ? (n / d) * scale : null);
  ratio('leverage', 'Debt to net assets (x)', safe(P('fac'), P('netAssets')), safe(A('fac'), A('netAssets')),
    binds(lineOf('fac'), lineOf('netAssets')), binds(priorOf('fac'), priorOf('netAssets')),
    checksByKey.facility?.result === 'Ties' ? 'Facility paydown and new capital' : null);
  const perYear = 12 / spanMonths;
  ratio('yield', 'Cash yield on investments, annualized (%)', safe(P('cashInt'), P('inv'), 100 * perYear), safe(A('cashInt'), A('inv'), 100 * perYear),
    binds(lineOf('cashInt'), lineOf('inv')), binds(priorOf('cashInt'), priorOf('inv')));
  ratio('expense', 'Expense ratio, annualized (%)', safe(P('totalExp'), P('netAssets'), 100 * perYear), safe(A('totalExp'), A('netAssets'), 100 * perYear),
    binds(lineOf('totalExp'), lineOf('netAssets')), binds(priorOf('totalExp'), priorOf('netAssets')));
  if (mgmtFeeBasis === 'COMMITMENTS') {
    ratio('feeRate', 'Management fee on commitments, annualized (%)', safe(P('mgmt') ?? P('accFee'), fund.commitments, 100 * perYear), safe(mgmtAdmin, fund.commitments, 100 * perYear),
      binds(mgmtAdminSource, baseSource), binds(priorBind(mgmtLine, input.priorAsOf, input.priorKnowledge), baseSource));
  }
  for (const row of drift.filter((item) => item.flagged)) {
    addItem({
      id: row.id, tab: 'drift', title: `${row.label.replace(/^[^:]+: /, '')} drift`, admin: row.current, ours: row.prior, effect: 0, unit: 'USD', drift: true,
      why: `${row.changePct == null ? '' : `${row.changePct < 0 ? '−' : '+'}${Math.abs(row.changePct).toFixed(2)}% `}vs prior period with no driver in the pack.`,
      next: 'Ask the administrator what moved the line. (Senior reviewer)',
      adminSources: row.currentSources, oursSources: row.priorSources, effectSources: binds(row.currentSources, row.priorSources),
    });
  }

  const decided = items.filter((item) => item.decision === 'ACCEPT' || item.decision === 'ADJUST');
  const queries = items.filter((item) => item.decision === 'QUERY').length;
  const adjustment = sum(items.filter((item) => item.decision === 'ADJUST').map((item) => item.effect));
  const navProposed = present(navReported) ? navReported + adjustment : null;

  /* close steps --------------------------------------------------------- */
  const tabState = (tab: RecItem['tab']): [StepState, string] => {
    const group = items.filter((item) => item.tab === tab);
    const done = group.filter((item) => item.decision === 'ACCEPT' || item.decision === 'ADJUST').length;
    const asked = group.filter((item) => item.decision === 'QUERY').length;
    if (!hasStatement) return ['Not started', 'Waiting on admin pack'];
    if (done === group.length) return ['Done', 'No open items'];
    if (asked) return ['Blocked', `${asked} awaiting admin`];
    return [done ? 'In progress' : 'Not started', `${done} of ${group.length} decided`];
  };
  // A break a person explained stops blocking; the agent's write-up on a check is kept with it. The NAV pack's checks,
  // added further down, go through the same function.
  const attachDisposition = (check: RecCheck) => {
    const disposition = decide(checkItemId(check.id));
    if (!disposition) return;
    check.dispositionId = disposition.id;
    if (disposition.suggestion?.decision === 'VERIFIED') {
      // Sound only while it ties: a tie that has since broken is a break like any other.
      if (check.result === 'Ties') check.verified = { why: disposition.suggestion.why, by: disposition.suggestion.by, sources: disposition.suggestion.sources };
    } else if (disposition.suggestion) check.suggestion = disposition.suggestion;
    if (disposition.decision === 'EXPLAIN' && check.result === 'Break') {
      const at = disposition.effect ?? null;
      // Explained at one difference, it is open again when the difference moves by more than a dollar.
      const lapsed = at != null && check.difference != null && Math.abs(check.difference - at) > 1;
      check.explained = {
        note: disposition.note, at, lapsed, dispositionId: disposition.id,
        sources: disposition.id ? binds(attrBind(disposition.id, check.label, 'DISPOSITION_NOTE'), attrBind(disposition.id, check.label, 'DISPOSITION_EFFECT')) : [],
      };
    }
  };
  checks.forEach(attachDisposition);
  const checkState = (group: RecCheck['group']): [StepState, string] => {
    const set = scoped.filter((check) => check.group === group);
    if (!hasStatement) return ['Not started', 'Waiting on admin pack'];
    const bad = set.filter(openBreak).length;
    const explained = set.filter((check) => check.result === 'Break' && !openBreak(check)).length;
    const gone = set.filter((check) => check.result === 'Missing').length;
    if (bad) return ['Blocked', `${bad} of ${set.length} checks break`];
    if (gone) return ['In progress', `${gone} of ${set.length} need evidence`];
    return ['Done', explained ? `${set.length - explained} of ${set.length} tie, ${explained} explained` : `${set.length} of ${set.length} tie`];
  };
  const packDone = hasStatement;
  const certified = Boolean(input.statement?.certified) || Boolean(input.close?.certifiedAt);
  const signoff = input.close?.signoff ?? 'Not started';
  const rollBreaks = roll.ties.filter((tie) => tie.result === 'Break').length + (roll.present && Math.abs(roll.total[13] ?? 0) >= TIE ? 1 : 0);
  const rollState: [StepState, string] = !hasStatement ? ['Not started', 'Waiting on admin pack']
    : !roll.present ? ['Not started', 'No position roll-forward loaded']
      : rollBreaks ? ['Blocked', `${rollBreaks} of ${roll.ties.length + 1} lines break`]
        : ['Done', `${roll.ties.length + 1} of ${roll.ties.length + 1} tie`];
  const statementsState = checkState('statements');
  const holdingItems = items.filter((item) => item.tab === 'pos');
  // Nothing to compare is a gap on file, not a late step.
  const holdingsWaiting = hasStatement && holdings.present && !holdings.bookOnFile;
  const positionsState: [StepState, string] = !hasStatement ? ['Not started', 'Waiting on admin pack']
    // Without a schedule the statements compare investments with our book in total, and that check is a statement check.
    : !holdings.present ? ['Done', 'No administrator schedule of investments: compared in total on the statements']
      : !holdings.bookOnFile ? ['Not started', 'Our position book is not on file for the period']
        : holdingItems.length ? tabState('pos')
          : ['Done', `${holdings.totals.ties} of ${holdings.totals.count} positions agree`];
  const evidenceState = checkState('evidence');
  const marksState = tabState('val');
  const feesState = tabState('fees');
  const driftState = tabState('drift');
  const stepState: Record<StepKey, [StepState, string]> = {
    pack: packDone ? ['Done', input.statement?.receivedDate ? `Received ${input.statement.receivedDate}` : 'Received'] : ['Not started', 'Waiting on admin pack'],
    statements: statementsState,
    positions: positionsState,
    evidence: evidenceState,
    roll: rollState,
    val: marksState,
    fees: feesState,
    drift: driftState,
    queries: queries ? ['Blocked', `${queries} open with admin`] : ['Done', 'None open'],
    signoff: [signoff, ''],
    certify: certified ? ['Done', input.close?.certifiedAt ?? 'Certified'] : ['Not started', 'Waiting on prior steps'],
  };
  const tabFor: Partial<Record<StepKey, string>> = { statements: 'integrity', positions: 'positions', evidence: 'integrity', roll: 'roll', val: 'val', fees: 'fees', drift: 'drift' };
  const checkSources = (group: RecCheck['group']) => binds(...scoped.filter((check) => check.group === group).flatMap((check) => [check.aSources, check.bSources]));
  const itemSources = (tab: RecItem['tab']) => binds(...items.filter((item) => item.tab === tab).flatMap((item) => [item.adminSources, item.oursSources, item.effectSources]));
  const dueSources = binds(fundOf('FUND_CLOSE_LAG_DAYS'), statementOf('STATEMENT_PERIOD_END'), closeOf('CLOSE_PERIOD_END'));
  const stepSources: Record<StepKey, RecBind[]> = {
    pack: binds(statementOf('STATEMENT_RECEIVED_DATE')),
    statements: checkSources('statements'),
    positions: binds(holdings.totalSources.admin, holdings.totalSources.ours),
    evidence: checkSources('evidence'),
    roll: binds(...roll.ties.flatMap((tie) => [tie.rollSources, tie.statementSources]), ...roll.totalSources),
    val: itemSources('val'),
    fees: itemSources('fees'),
    drift: itemSources('drift'),
    queries: binds(...items.filter((item) => item.decision === 'QUERY').flatMap((item) => [item.decisionSources, item.adminSources])),
    signoff: binds(closeOf('CLOSE_SIGNOFF')),
    certify: binds(closeOf('CLOSE_CERTIFIED_AT'), closeOf('CLOSE_CERTIFIED_NAV'), statementOf('STATEMENT_CERTIFIED')),
  };
  const steps: RecStep[] = STEPS.map((step) => {
    const due = stepDue(periodEnd, fund.lagDays, step.key);
    const [state, detail] = stepState[step.key];
    return {
      key: step.key, name: step.name, owner: step.owner, due, state, detail,
      overdue: state !== 'Done' && due < today && !(step.key === 'positions' && holdingsWaiting), tab: tabFor[step.key] ?? null, manual: step.key === 'signoff',
      sources: stepSources[step.key], dueSources,
    };
  });
  let stepsDone = steps.filter((step) => step.state === 'Done').length;

  /* the NAV pack, part by part ------------------------------------------ */
  const statementTitles: Record<string, string> = { BS_ASSET: 'Balance sheet', OPS: 'Statement of operations', CHANGES: 'Changes in net assets', CASH: 'Cash flows' };
  const pack = buildPack({
    fund: { id: fund.id, name: fund.name, capitalModel, feeRatePct: fund.feeRatePct, carryPct: fund.carryPct },
    periodEnd, previous, spanMonths, lagDays: fund.lagDays,
    amount: (key) => key.startsWith('code:') ? (lines.find((line) => line.code === key.slice(5))?.admin ?? null) : (key in MATCH ? A(key as MatchKey) : null),
    prior: (key) => (key in MATCH ? P(key as MatchKey) : null),
    lineSources: (key) => key.startsWith('code:')
      ? binds(dated(adminBind(lines.find((line) => line.code === key.slice(5))), periodEnd, null))
      : key in MATCH ? binds(lineOf(key as MatchKey)) : [],
    statementsWithFigures: Object.entries(statementTitles)
      .filter(([statement]) => lines.some((line) => (line.statement === statement || (statement === 'BS_ASSET' && line.statement.startsWith('BS_'))) && line.admin != null))
      .map(([, title]) => title),
    fee: { segments: feeTerms, admin: mgmtAdmin, sources: binds(mgmtAdminSource, feeOurs) },
    perf: {
      basis: perfFeeBasis, ready: perfReady, contributions, distributions, profit, hurdle, excess, carry, admin: perfAdmin,
      carryPct, catchUpPct, sources: binds(carrySources),
    },
    checks: scoped,
    items,
    materiality,
  }, input.pack ?? emptyPack());
  pack.checks.forEach(attachDisposition);
  scoped.push(...pack.checks);
  // Calls the notices say are unpaid, while the bank agrees with a balance sheet that counts them received: one source is stale.
  const callsReceived = scoped.find((check) => check.id === 'callsReceived');
  const receivable = scoped.find((check) => check.id === 'callReceivable');
  const bankCheck = scoped.find((check) => check.id === 'bank');
  if (callsReceived?.result === 'Break' && bankCheck?.result === 'Ties' && present(callsReceived.difference) && callsReceived.difference < 0) {
    const short = Math.abs(callsReceived.difference);
    const note = `The bank statement agrees with cash on the balance sheet, which counts the $${money3(short)}M as received, while our notices show it outstanding. Either the investor has paid and our notice is stale, or the bank statement on file is stale. Confirm the payment with the bank before booking a receivable.`;
    callsReceived.note = note;
    if (receivable?.result === 'Break') receivable.note = note;
  }
  breaks = scoped.filter(openBreak).length;
  missing = scoped.filter((check) => check.result === 'Missing').length;
  const packExpected = pack.components.filter((part) => part.expected);
  const packMissing = packExpected.filter((part) => !part.onFile);
  const packRequired = pack.components.filter((part) => part.required);
  // The pack step is done only when every part the fund expects is on file: a statement alone is not the pack.
  const packStep = steps.find((step) => step.key === 'pack');
  if (packStep && hasStatement && packMissing.length) {
    packStep.state = 'In progress';
    packStep.detail = `${packStep.detail}. Not on file: ${packMissing.map((part) => part.label).join(', ')}`;
    packStep.overdue = packStep.due < today;
    stepsDone = steps.filter((step) => step.state === 'Done').length;
  }

  /* readiness: every input the rec needs is on file -------------------- */
  const positionsWithMarks = input.positions.filter((item) => present(item.mark) && present(item.agentMark)).length;
  // What a person may enter by hand where a file left a gap, and what has been entered.
  const markGaps: RecGap[] = input.positions.flatMap((item) => [
    ...(present(item.mark) ? [] : [{ entityId: item.id, entityName: item.name, code: 'POSITION_MARK', label: 'Administrator mark', dataType: 'DECIMAL', hint: 'Price as a percent of par, e.g. 98.75' }]),
    ...(present(item.agentMark) ? [] : [{ entityId: item.id, entityName: item.name, code: 'POSITION_AGENT_MARK', label: 'Agent mark', dataType: 'DECIMAL', hint: 'Price as a percent of par, e.g. 98.75' }]),
  ]);
  const markFills = input.positions.flatMap((item) => [item.markFill, item.agentMarkFill].filter((fill): fill is RecFill => Boolean(fill)));
  const byHand = (fills: RecFill[]) => {
    const inUse = fills.filter((fill) => fill.replacedBy == null).length;
    return inUse ? `, ${inUse} entered by hand` : '';
  };
  const readiness: RecReadiness[] = [
    { key: 'statement', label: 'Administrator NAV statement', ok: hasStatement, required: true, detail: hasStatement ? `${lines.length} statement lines` : 'No NAV statement for this period', sources: binds(statementOf('STATEMENT_PERIOD_END'), statementOf('STATEMENT_RECEIVED_DATE')) },
    { key: 'prior', label: 'Prior certification', ok: lines.some((line) => line.prior != null), required: true, detail: lines.some((line) => line.prior != null) ? `${lines.filter((line) => line.prior != null).length} values on file at the prior period end` : 'No earlier value for these statements', sources: binds(...lines.filter((line) => line.prior != null).map((line) => priorBind(line, input.priorAsOf, input.priorKnowledge))) },
    { key: 'marks', label: 'Administrator and agent marks', ok: input.positions.length > 0 && positionsWithMarks === input.positions.length, required: true, detail: input.positions.length ? `${positionsWithMarks} of ${input.positions.length} positions${byHand(markFills)}` : 'No positions in our own book for the period', sources: binds(...input.positions.flatMap((item) => [attrBind(item.id, item.name, 'POSITION_MARK'), attrBind(item.id, item.name, 'POSITION_AGENT_MARK')])), gaps: markGaps, fills: markFills },
    { key: 'roll', label: 'Position roll-forward', ok: roll.present, required: true, detail: roll.present ? `${input.positions.filter((item) => item.roll).length} positions` : 'No roll-forward loaded', sources: binds(...input.positions.filter((item) => item.roll).map((item) => rollBind(item, 'ROLL_END_FV'))) },
    { key: 'schedule', label: 'Administrator schedule of investments', ok: holdings.present, required: false, detail: holdings.present ? `${holdings.rows.filter((row) => row.admin != null).length} positions at the period end` : 'Not on file: positions are compared with the administrator in total only', sources: binds(holdings.totalSources.admin) },
    { key: 'bank', label: 'Bank cash statement', ok: present(input.evidence.bank), required: true, detail: present(input.evidence.bank) ? 'On file' : 'Not on file', sources: binds(bankSource) },
    { key: 'lender', label: 'Lender statement', ok: present(input.evidence.lender), required: fund.hasFacility, detail: !fund.hasFacility ? 'No credit facility' : present(input.evidence.lender) ? 'On file' : 'Not on file', sources: binds(lenderSource) },
    drawdown
      ? { key: 'notices', label: 'Capital call and distribution notices', ok: input.capital.callsInPeriod > 0 || input.capital.distributionsInPeriod > 0 || (present(A('chContrib')) && A('chContrib') === 0 && A('chDist') === 0), required: true, detail: `${money(input.capital.callsInPeriod)}M called, ${money(input.capital.distributionsInPeriod)}M distributed in period`, sources: binds(...periodCallSources, ...distributionSources) }
      : { key: 'notices', label: 'Capital call and distribution notices', ok: true, required: false, detail: 'Evergreen fund: shares are subscribed and repurchased, so there are no notices to tie', sources: binds(fundOf('FUND_CAPITAL_MODEL')) },
    (() => {
      const needsBase = mgmtFeeBasis === 'COMMITMENTS';
      const ok = present(fund.feeRatePct) && (!needsBase || present(fund.commitments)) && present(fund.carryPct) && present(fund.prefPct);
      const detail = !ok
        ? 'Fee or waterfall terms missing on the fund'
        : income ? `Fee rate on ${basisLabel}, incentive fee rate, hurdle and catch-up` : `Fee rate, ${basisLabel}, preferred return, carry`;
      const pct = 'A percent, e.g. 1.5 for 1.5%';
      const gaps: RecGap[] = [
        ...(present(fund.feeRatePct) ? [] : [{ code: 'FUND_MGMT_FEE_RATE_PCT', label: 'Management fee rate', dataType: 'DECIMAL', hint: pct }]),
        ...(!needsBase || present(fund.commitments) ? [] : [{ code: 'FUND_TOTAL_COMMITMENTS', label: 'Total commitments', dataType: 'CURRENCY', hint: 'Dollars, e.g. 250000000' }]),
        ...(present(fund.prefPct) ? [] : [{ code: 'FUND_PREF_RETURN_PCT', label: 'Preferred return', dataType: 'DECIMAL', hint: pct }]),
        ...(present(fund.carryPct) ? [] : [{ code: 'FUND_CARRY_PCT', label: 'Carried interest', dataType: 'DECIMAL', hint: pct }]),
      ].map((gap) => ({ ...gap, entityId: fund.id, entityName: fund.name }));
      const fills = fund.termFills ?? [];
      return { key: 'terms', label: income ? 'Fee and incentive fee terms' : 'Fee and waterfall terms', ok, required: true, detail: `${detail}${byHand(fills)}`, sources: binds(rateSource, baseSource, prefSource, carryRateSource, catchUpSource), gaps, fills };
    })(),
    {
      key: 'pack', label: 'NAV pack',
      ok: packRequired.length ? packRequired.every((part) => part.onFile) : packMissing.length === 0,
      required: packRequired.length > 0,
      detail: packMissing.length
        ? `${packExpected.length - packMissing.length} of ${packExpected.length} expected parts on file. Missing: ${packMissing.map((part) => part.label).join(', ')}`
        : `All ${packExpected.length} expected parts on file`,
      sources: binds(fundOf('FUND_NAV_PACK_REQUIRED')),
    },
    ...(input.sourceChecks
      ? [{
        key: 'report', label: 'The report adds up', ok: input.sourceChecks.ties === input.sourceChecks.total, required: false,
        detail: `${input.sourceChecks.ties} of ${input.sourceChecks.total} of the report's own subtotals, totals and share-class checks tie`,
        sources: binds(statementOf('STATEMENT_SOURCE_CHECKS')),
      }]
      : []),
  ];
  const readyForRec = readiness.every((item) => !item.required || item.ok);

  /* the agent's findings -------------------------------------------------- */
  // An entry a finding covers is open while its check breaks unexplained or its item is undecided.
  const openEntryIds = new Set<string>([
    ...scoped.filter((check) => openBreak(check) || check.result === 'Missing').map((check) => checkItemId(check.id)),
    ...items.filter((item) => item.decision == null || item.decision === 'QUERY').map((item) => item.id),
  ]);
  const findings: RecFinding[] = Object.entries(input.dispositions)
    .filter(([id, disposition]) => id.startsWith(FINDING_PREFIX) && disposition.finding)
    .map(([id, disposition]) => {
      const raised = disposition.finding!;
      const suggestion = disposition.suggestion ?? null;
      const decision = disposition.decision && disposition.decision !== 'EXPLAIN' ? disposition.decision : null;
      const coversOpen = raised.covers.filter((entry) => openEntryIds.has(entry));
      // A fix is done when everything it covers has cleared: the reload moved the figures, and nobody has to say so.
      const fixed = suggestion?.decision === 'FIX' && raised.covers.length > 0 && coversOpen.length === 0;
      const state: RecFinding['state'] = decision === 'ACCEPT' || decision === 'ADJUST' || fixed ? 'resolved' : decision === 'QUERY' ? 'waiting' : 'open';
      return {
        id, title: raised.title, why: suggestion?.why ?? '', suggested: suggestion?.decision ?? null, suggestedNote: suggestion?.note ?? '',
        confidence: suggestion?.confidence ?? null, by: suggestion?.by ?? null,
        amount: raised.amount, material: raised.amount == null || Math.abs(raised.amount) >= materiality,
        covers: raised.covers, coversOpen, decision, note: disposition.note ?? '', state, dispositionId: disposition.id,
        sources: disposition.id ? binds(attrBind(disposition.id, raised.title, 'DISPOSITION_TITLE'), attrBind(disposition.id, raised.title, 'DISPOSITION_SUGGESTED_WHY'), attrBind(disposition.id, raised.title, 'DISPOSITION_AMOUNT')) : [],
      };
    })
    .sort((left, right) => Math.abs(right.amount ?? Infinity) - Math.abs(left.amount ?? Infinity) || left.title.localeCompare(right.title));
  // While a fix stands, the items it covers are not decided one by one: adjusting each would book the load error into NAV.
  for (const finding of findings) {
    if (finding.state !== 'open' || finding.suggested !== 'FIX') continue;
    for (const item of items) if (finding.covers.includes(item.id) && item.decision == null) item.heldBy = finding.id;
  }
  /* evidence and row flags ------------------------------------------------ */
  const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();
  const ITEM_TABS: Record<RecItem['tab'], RecEvidence['tab']> = { fees: 'fees', val: 'val', drift: 'drift', pos: 'positions', roll: 'roll' };
  /** The position an item is about, from its id: hold:<position>, pos:<position>, roll:<position>. */
  const itemPosition = (id: string) => {
    const match = id.match(/^(?:hold|pos|roll):(.+)$/);
    return match && input.positions.some((position) => position.id === match[1]) ? match[1] : null;
  };
  const resolve = (cite: RecCitation): RecEvidence => {
    const at = cite.ref.indexOf(':');
    const kind = at > 0 ? cite.ref.slice(0, at).trim().toLowerCase() : '';
    const key = at > 0 ? cite.ref.slice(at + 1).trim() : cite.ref;
    const words: RecEvidence = { ref: cite.ref, kind: 'other', label: cite.ref, says: cite.says, figures: [], tab: null, row: null, found: false };
    if (kind === 'position') {
      const position = input.positions.find((item) => item.id === key || same(item.code, key) || same(item.name, key));
      if (!position) return { ...words, kind: 'position', label: key };
      const admin = position.adminRoll ?? position.roll ?? null;
      const figures: RecEvidence['figures'] = [];
      if (present(position.marketValue)) figures.push({ label: 'Our value', value: position.marketValue, unit: 'USD', sources: binds(attrBind(position.id, position.name, 'MARKET_VALUE')) });
      if (admin && position.rollId) figures.push({ label: 'Administrator\'s value', value: admin.endFv, unit: 'USD', sources: binds(rollBind(position, 'ROLL_END_FV')) });
      if (present(position.mark)) figures.push({ label: 'Administrator\'s mark', value: position.mark, unit: 'POINTS', sources: binds(attrBind(position.id, position.name, 'POSITION_MARK')) });
      if (present(position.agentMark)) figures.push({ label: 'Agent mark', value: position.agentMark, unit: 'POINTS', sources: binds(attrBind(position.id, position.name, 'POSITION_AGENT_MARK')) });
      return { ref: cite.ref, kind: 'position', label: position.name, says: cite.says, figures, tab: 'positions', row: `position:${position.id}`, found: true };
    }
    if (kind === 'transaction') {
      for (const row of rollCompare.rows) {
        const txn = row.transactions.find((item) => item.id === key);
        if (!txn) continue;
        return {
          ref: cite.ref, kind: 'transaction', label: `${row.name}: ${txn.name}, ${txn.date}`, says: cite.says,
          figures: [{ label: txn.column ?? txn.type, value: txn.amount, unit: 'USD', sources: txn.sources }], tab: 'roll', row: `position:${row.id}`, found: true,
        };
      }
      return { ...words, kind: 'transaction', label: key };
    }
    if (kind === 'line') {
      const line = lines.find((item) => item.id === key || same(item.code, key) || same(item.label, key));
      if (!line) return { ...words, kind: 'line', label: key };
      const figures: RecEvidence['figures'] = [];
      if (present(line.admin)) figures.push({ label: 'As reported', value: line.admin, unit: 'USD', sources: binds(dated(adminBind(line), periodEnd, null)) });
      if (present(line.prior)) figures.push({ label: 'Prior period', value: line.prior, unit: 'USD', sources: binds(priorBind(line, input.priorAsOf, input.priorKnowledge)) });
      if (present(line.shadow)) figures.push({ label: 'Our figure', value: line.shadow, unit: 'USD', sources: binds(internalBind(line)) });
      return { ref: cite.ref, kind: 'line', label: line.label, says: cite.says, figures, tab: 'stmt', row: `line:${line.id}`, found: true };
    }
    if (kind === 'check') {
      const check = scoped.find((item) => item.id === key);
      if (!check) return { ...words, kind: 'check', label: key };
      const figures: RecEvidence['figures'] = [];
      if (present(check.a)) figures.push({ label: 'First figure', value: check.a, unit: 'USD', sources: check.aSources });
      if (present(check.b)) figures.push({ label: 'Compared with', value: check.b, unit: 'USD', sources: check.bSources });
      return { ref: cite.ref, kind: 'check', label: check.label, says: cite.says || check.compared, figures, tab: 'integrity', row: `check:${check.id}`, found: true };
    }
    if (kind === 'item') {
      const item = items.find((candidate) => candidate.id === key);
      if (!item) return { ...words, kind: 'item', label: key };
      const position = itemPosition(item.id);
      return {
        ref: cite.ref, kind: 'item', label: item.title, says: cite.says,
        figures: [
          { label: 'Administrator', value: item.admin, unit: item.unit, sources: item.adminSources },
          { label: 'Ours', value: item.ours, unit: item.unit, sources: item.oursSources },
        ],
        tab: ITEM_TABS[item.tab], row: position ? `position:${position}` : `item:${item.id}`, found: true,
      };
    }
    return words;
  };
  const evidence: Record<string, RecEvidence[]> = {};
  const rowFlags: Record<string, RecRowFlag[]> = {};
  const flag = (row: string | null, entry: RecRowFlag) => {
    if (!row) return;
    const list = (rowFlags[row] ??= []);
    if (!list.some((other) => other.id === entry.id && other.kind === entry.kind)) list.push(entry);
  };
  const itemRow = (id: string) => { const position = itemPosition(id); return position ? `position:${position}` : `item:${id}`; };
  const entryRow = (id: string) => (id.startsWith('check:') ? id : itemRow(id));
  for (const item of items) {
    const state: RecRowFlag['state'] = item.decision === 'QUERY' ? 'waiting' : item.decision ? 'settled' : 'open';
    flag(itemRow(item.id), { kind: 'item', id: item.id, title: item.title, state, says: item.decision ? item.note : item.why });
  }
  for (const check of scoped) {
    const id = checkItemId(check.id);
    if (check.verified) flag(id, { kind: 'verified', id, title: check.label, state: 'verified', says: check.verified.why });
    else if (check.result === 'Break') flag(id, { kind: 'break', id, title: check.label, state: openBreak(check) ? 'open' : 'settled', says: check.explained && !check.explained.lapsed ? check.explained.note : check.note ?? check.compared });
  }
  for (const [id, disposition] of Object.entries(input.dispositions)) {
    if (!disposition.cites?.length) continue;
    const finding = findings.find((candidate) => candidate.id === id);
    const item = items.find((candidate) => candidate.id === id);
    const check = id.startsWith('check:') ? scoped.find((candidate) => checkItemId(candidate.id) === id) : null;
    if (!finding && !item && !check) continue;
    const rows = disposition.cites.map(resolve);
    evidence[id] = rows;
    const title = finding?.title ?? item?.title ?? check?.label ?? id;
    const state: RecRowFlag['state'] = finding ? (finding.state === 'open' ? 'open' : finding.state === 'waiting' ? 'waiting' : 'settled')
      : check?.verified ? 'verified' : item?.decision && item.decision !== 'QUERY' ? 'settled' : 'open';
    for (const row of rows) flag(row.row, { kind: finding ? 'finding' : check?.verified ? 'verified' : check ? 'break' : 'item', id, title, state, says: row.says });
  }
  // A finding also marks every entry it explains, so a row under one cause says so.
  for (const finding of findings) {
    const state: RecRowFlag['state'] = finding.state === 'open' ? 'open' : finding.state === 'waiting' ? 'waiting' : 'settled';
    for (const covered of finding.covers) flag(entryRow(covered), { kind: 'finding', id: finding.id, title: finding.title, state, says: finding.why });
  }

  const findingsOpen = findings.filter((finding) => finding.state === 'open').length;
  const findingsWaiting = findings.filter((finding) => finding.state === 'waiting').length;
  const verified = scoped.filter((check) => check.verified).length;
  const agentReviewed = Boolean(input.close?.agentReviewed) || findings.length > 0 || verified > 0
    || items.some((item) => item.suggestion) || scoped.some((check) => check.suggestion);

  /* certification gate -------------------------------------------------- */
  const openItems = items.length - decided.length - queries;
  const inputsMissing = readiness.filter((item) => item.required && !item.ok);
  const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  // What stands between the period and a review that can be submitted, first thing first.
  const submitBlock = certified ? null
    : !hasStatement ? 'No administrator pack for this period'
      : breaks ? `${breaks} statement check${breaks === 1 ? '' : 's'} break`
        : rollBreaks ? 'Position roll-forward does not tie'
          : queries ? `${queries} query${queries === 1 ? '' : 's'} open with the admin`
            : openItems ? `${openItems} item${openItems === 1 ? '' : 's'} still open`
              : findingsOpen ? `${plural(findingsOpen, 'agent finding')} to decide`
                : findingsWaiting ? `${plural(findingsWaiting, 'agent finding')} waiting on an answer`
                  : null;
  // A submission stands only while nothing has reopened since.
  const submitted = !submitBlock && input.close?.submittedBy ? { by: input.close.submittedBy, at: input.close.submittedAt ?? null } : null;
  const certifyBlock = certified ? null : submitBlock ?? (submitted ? null : 'The review has not been submitted for certification');
  const canCertify = !certified && certifyBlock == null;
  const explainedCount = scoped.filter((check) => check.result === 'Break' && !openBreak(check)).length;
  const gate: RecGate = {
    controller: fund.controller?.trim() || null,
    approver: fund.approver?.trim() || null,
    twoPerson: Boolean(fund.twoPerson),
    submitted,
    canSubmit: !certified && !submitBlock && !submitted,
    submitBlock,
    criteria: [
      { key: 'inputs', blocks: false, label: 'Every required input is on file', met: hasStatement && !inputsMissing.length, detail: !hasStatement ? 'No administrator pack for this period' : inputsMissing.length ? `Missing: ${inputsMissing.map((item) => item.label).join(', ')}` : `${readiness.filter((item) => item.required).length} required inputs on file` },
      { key: 'checks', blocks: true, label: 'Every check ties or is explained', met: hasStatement && !breaks && !rollBreaks, detail: !hasStatement ? 'Nothing to check yet' : breaks || rollBreaks ? [breaks ? plural(breaks, 'break') : '', rollBreaks ? 'roll-forward does not tie' : ''].filter(Boolean).join(', ') : `${scoped.length - explainedCount} tie${explainedCount ? `, ${explainedCount} explained` : ''}` },
      { key: 'items', blocks: true, label: 'Every review item is decided', met: hasStatement && !openItems && !queries, detail: openItems || queries ? [openItems ? `${openItems} undecided` : '', queries ? `${queries} with the administrator` : ''].filter(Boolean).join(', ') : items.length ? `${plural(items.length, 'item')}, all decided` : 'No review items on this period' },
      { key: 'findings', blocks: true, label: 'Every agent finding is decided', met: !findingsOpen && !findingsWaiting, detail: findingsOpen || findingsWaiting ? [findingsOpen ? `${findingsOpen} to decide` : '', findingsWaiting ? `${findingsWaiting} waiting on an answer` : ''].filter(Boolean).join(', ') : findings.length ? `${plural(findings.length, 'finding')}, all decided` : agentReviewed ? 'The agent raised nothing beyond the checks' : 'The agent has not been over this period' },
      { key: 'submitted', blocks: true, label: 'The review is submitted for certification', met: certified || Boolean(submitted), detail: submitted ? `Submitted by ${submitted.by}${submitted.at ? ` on ${submitted.at}` : ''}` : certified ? 'Certified' : 'Not submitted' },
    ],
  };

  // The reviewer's step is the submission itself: who sent the review for certification, and when.
  const signoffStep = steps.find((step) => step.key === 'signoff');
  if (signoffStep) {
    signoffStep.state = certified || submitted ? 'Done' : 'Not started';
    signoffStep.detail = submitted ? `Submitted by ${submitted.by}${submitted.at ? ` on ${submitted.at}` : ''}` : certified ? 'Certified' : submitBlock ?? 'Ready to submit';
    signoffStep.manual = false;
    signoffStep.overdue = signoffStep.state !== 'Done' && signoffStep.due < today;
    stepsDone = steps.filter((step) => step.state === 'Done').length;
  }

  /* health -------------------------------------------------------------- */
  const target = targetDate(periodEnd, fund.lagDays);
  const daysToTarget = daysBetween(today, target);
  const overdue = steps.filter((step) => step.overdue).length;
  let health: CloseHealth;
  let healthNote: string;
  if (certified) { health = 'CERTIFIED'; healthNote = `Certified ${input.close?.certifiedAt ?? ''}`.trim(); }
  else if (!hasStatement) { health = 'AWAITING_PACK'; healthNote = today > stepDue(periodEnd, fund.lagDays, 'pack') ? 'Admin pack is late' : 'Waiting on the admin pack'; }
  else if (breaks || rollBreaks || queries || findingsWaiting) {
    health = 'BLOCKED';
    healthNote = [breaks ? `${breaks} break${breaks === 1 ? '' : 's'}` : '', rollBreaks ? 'roll-forward off' : '', queries ? `${queries} with admin` : '', findingsWaiting ? `${plural(findingsWaiting, 'finding')} waiting on an answer` : ''].filter(Boolean).join(', ');
  } else {
    health = 'IN_REVIEW';
    healthNote = openItems ? `${openItems} item${openItems === 1 ? '' : 's'} to decide`
      : findingsOpen ? `${plural(findingsOpen, 'agent finding')} to decide`
        : submitted ? 'Ready to certify' : 'Ready to submit for certification';
  }
  const atRisk = health !== 'CERTIFIED' && (overdue > 0 || daysToTarget < 0);
  const navReportedSources = binds(lineOf('netAssets'));
  const navPriorSources = P('netAssets') != null ? binds(priorOf('netAssets')) : binds(lineOf('chBegin'));
  const adjustmentSources = binds(...items.filter((item) => item.decision === 'ADJUST').map((item) => item.effectSources));
  const certifiedSources = binds(closeOf('CLOSE_CERTIFIED_AT'), closeOf('CLOSE_CERTIFIED_NAV'), statementOf('STATEMENT_CERTIFIED'));
  const sources: RecSources = {
    navReported: navReportedSources,
    navProposed: binds(navReportedSources, adjustmentSources, certified ? closeOf('CLOSE_CERTIFIED_NAV') : null),
    navPrior: navPriorSources,
    navChange: binds(navReportedSources, navPriorSources),
    netIrr: binds(irrSource),
    target: dueSources,
    certified: certifiedSources,
    health: certifiedSources.length ? certifiedSources : binds(statementOf('STATEMENT_RECEIVED_DATE'), frequencySource),
    signoff: binds(closeOf('CLOSE_SIGNOFF')),
    period: binds(statementOf('STATEMENT_PERIOD_END'), closeOf('CLOSE_PERIOD_END')),
    progress: binds(closeOf('CLOSE_SIGNOFF'), certifiedSources),
  };

  return {
    fundId: fund.id,
    fundName: fund.name,
    strategy: fund.strategy,
    frequency: fund.frequency,
    periodEnd,
    priorPeriodEnd: previous,
    periodLabel: periodLabel(fund.frequency, periodEnd),
    spanMonths,
    targetDate: target,
    daysToTarget,
    health,
    healthNote,
    atRisk,
    navReported,
    navProposed,
    navPrior: priorNav,
    navChangePct: present(navReported) && priorNav ? (navReported / priorNav - 1) * 100 : null,
    netIrr: fund.netIrr,
    certified,
    certifiedAt: input.close?.certifiedAt ?? null,
    canCertify,
    certifyBlock,
    findings,
    findingsOpen,
    findingsWaiting,
    verified,
    agentReviewed,
    gate,
    materialityBps: fund.materialityBps ?? null,
    checks: scoped,
    breaks,
    missing,
    steps,
    stepsDone,
    items,
    itemsDecided: decided.length,
    queries,
    adjustments: items.filter((item) => item.decision === 'ADJUST').length,
    readiness,
    readyForRec,
    statements,
    drift,
    roll,
    rollCompare,
    evidence,
    rowFlags,
    marks,
    accruals,
    pack,
    income: incomeCheck,
    holdings,
    mgmtFee: {
      basis: mgmtFeeBasis,
      segments: feeTerms,
      rate: feeRate, base: feeBase, share, recalculated, admin: mgmtAdmin, difference: mgmtDiff,
      differencePct: present(mgmtPct) ? mgmtPct * 100 : null, impliedBase,
      sources: { rate: binds(rateSource), base: baseSource, recalculated: feeOurs, admin: binds(mgmtAdminSource), difference: feeEffect, impliedBase: binds(mgmtAdminSource, rateSource) },
    },
    perfFee: {
      basis: perfFeeBasis,
      contributions, distributions, nav: (income ? openingNav : navReported) ?? 0, profit, hurdle, excess, carry, admin: perfAdmin,
      prefPct, carryPct, catchUpPct, netIrr: fund.netIrr, ready: perfReady,
      sources: {
        contributions: contribSources, distributions: distributionLineSources, nav: navSources, profit: profitSources,
        hurdle: hurdleSources, excess: excessSources, carry: carrySources, admin: binds(perfAdminSource),
        pref: binds(prefSource), carryRate: binds(carryRateSource), catchUp: binds(catchUpSource), netIrr: binds(irrSource),
      },
    },
    closeEntityId: input.close?.id ?? null,
    statementId: input.statement?.id ?? null,
    signoff,
    sources,
  };
}

