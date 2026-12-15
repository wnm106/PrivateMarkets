/**
 * Cash reconciliation: positional cash flows against the fund's bank transactions.
 *
 * Rules run in priority order. The first rule that fits a bank transaction wins,
 * and each cash flow is used once. Several cash flows may pair to one bank
 * transaction, and a split rule pairs one cash flow with several bank
 * transactions. The tie-out is positional cash plus position adjustments against
 * bank activity plus bank adjustments.
 *
 * This module is the one interpreter of a match rule (docs/CASH_RULES.md). The
 * six standard kinds are presets of the same rule shape a CUSTOM rule spells out
 * in its spec: where it looks (accounts, flow types, positions), what the bank
 * line must say (counterparty, words in the description), what else must agree
 * (the reference, an identifier of the position in the description), how many
 * items on each side, how close, and a named difference the rule may leave.
 */

export type CashRuleKind =
  | 'EXACT'
  | 'DATE_DELAY'
  | 'DOLLAR_VARIANCE'
  | 'DATE_VARIANCE'
  | 'MULTI_POSITION'
  | 'MULTI'
  | 'CUSTOM'
  | 'MANUAL';

export type CashStatus = 'OPEN' | 'PROPOSED' | 'APPROVED';
export type AdjustmentSide = 'POSITION' | 'BANK';

/**
 * Where a rule is in its life. Proposed waits for approval; Shadow shows what it would pair without
 * proposing; On proposes pairs; Off and Retired do nothing. A rule with no state is On when enabled.
 */
export type CashRuleState = 'PROPOSED' | 'SHADOW' | 'ON' | 'OFF' | 'RETIRED';
export const CASH_RULE_STATES: readonly CashRuleState[] = ['PROPOSED', 'SHADOW', 'ON', 'OFF', 'RETIRED'];

/** How many items on each side. SPLIT is one cash flow settled by several bank transactions. */
export type CashRuleShape = 'ONE' | 'MANY_FLOWS' | 'SAME_POSITION' | 'SPLIT';
/** What must agree beyond amount and date. */
export type CashRuleKey = 'NONE' | 'REFERENCE' | 'IDENTIFIER_IN_DESCRIPTION';
/** Which way a named difference may run: the bank paid or received less than the cash flows (SHORT), more (OVER), or either. */
export type DifferenceSide = 'SHORT' | 'OVER' | 'EITHER';

export interface CashRuleDifference {
  /** What the difference is, as the adjustment that books it will say: "Withholding tax", "Agent fee". */
  reason: string;
  side: DifferenceSide;
  /** Largest difference as a percent of the cash flow side. */
  maxPct?: number | null;
  /** Largest difference in dollars. */
  maxAmount?: number | null;
}

/** What a rule looks at and requires, beyond its date window, tolerance and item count. Every part is optional. */
export interface CashRuleSpec {
  /** Funds the rule applies to. Empty: every fund of the client. Read by the store, which loads a fund's rules. */
  fundIds?: string[];
  /** Bank accounts whose transactions the rule looks at. Empty: every account. */
  accountIds?: string[];
  /** Cash flow types the rule may pair, as CASHFLOW_TYPE codes. Empty: every type. */
  flowTypes?: string[];
  /** Positions whose cash flows the rule may pair. Empty: every position. */
  positionIds?: string[];
  /** The bank counterparty must contain one of these, ignoring case. Empty: any counterparty. */
  counterparties?: string[];
  /** The bank description must contain one of these words or phrases, ignoring case. Empty: any description. */
  descriptionHas?: string[];
  key?: CashRuleKey;
  shape?: CashRuleShape;
  /** The bank date is on or after the cash flow date, never before. */
  bankAfterOnly?: boolean;
  /** Amount tolerance as a percent of the cash flow side, on top of the dollar tolerance. */
  amountPct?: number | null;
  /** A named difference the rule may leave, booked as a reconciling adjustment when the pair is approved. */
  difference?: CashRuleDifference | null;
}

export interface CashRule {
  id: string;
  kind: CashRuleKind;
  name: string;
  priority: number;
  enabled: boolean;
  /** Business days the bank date may differ from the cash flow date. */
  dateDays: number;
  /** Absolute dollar tolerance. Exact-amount rules still match to the cent when this is smaller. */
  amountTolerance: number;
  maxItems: number;
  persisted: boolean;
  /** Where the rule is in its life. Absent: On when enabled (the standard and fund rules before states). */
  state?: CashRuleState;
  /** FUND: the fund's own rule. CLIENT: a rule of the client, narrowed by spec.fundIds. */
  level?: 'FUND' | 'CLIENT';
  /** The first period end the rule applies to. Earlier periods are matched as they were. */
  firstPeriod?: string | null;
  /** The rest of the rule. Absent for the standard kinds, which are presets. */
  spec?: CashRuleSpec | null;
  /** The backtest the rule was approved on, as kept on the rule. */
  evidence?: unknown;
  /** Who proposed the rule or its pending change: a user id, or "agent:<run id>". */
  proposedBy?: string | null;
  /** A change waiting for approval, and who has approved it so far. */
  pending?: CashRulePending | null;
}

/** A proposed change to a rule that is already in use. A change that loosens the rule needs two approvers. */
export interface CashRulePending {
  dateDays: number;
  amountTolerance: number;
  maxItems: number;
  spec: CashRuleSpec | null;
  proposedBy: string | null;
  approvals: string[];
  loosens: boolean;
  evidence?: unknown;
}

export interface CashAccount {
  id: string;
  code: string;
  name: string;
  bankName: string;
  accountNumber: string;
}

export interface CashFlowFact {
  id: string;
  code: string;
  name: string;
  positionId: string;
  positionName: string;
  type: string;
  date: string;
  /** Signed dollars. Money leaving the fund is negative. */
  amount: number;
  /** Identifiers of the position (its code, its security's code, CUSIP, ISIN), for a rule keyed on the description. */
  keys?: string[];
  /** The cash flow's own reference, when its source gives one. */
  reference?: string;
}

export interface BankTxnFact {
  id: string;
  code: string;
  accountId: string;
  date: string;
  amount: number;
  description: string;
  counterparty: string;
  reference: string;
}

export interface LockedMatch {
  id: string;
  kind: CashRuleKind;
  bankTxnId: string;
  flowIds: string[];
  /** Every bank transaction of the pair; more than one for a split. Absent: only bankTxnId. */
  bankTxnIds?: string[];
  /** The rule that proposed the pair, when one did. */
  ruleId?: string | null;
}

/** A pair someone approved and later unmatched: a known wrong pair, for the backtest and the rule's record. */
export interface RejectedMatch {
  id: string;
  ruleId: string | null;
  kind: CashRuleKind;
  bankTxnIds: string[];
  flowIds: string[];
}

export interface CashAdjustment {
  id: string;
  amount: number;
  side: AdjustmentSide;
  reason: string;
  status: string;
}

export interface CashRecInput {
  fundId: string;
  fundCode: string;
  fundName: string;
  /** The fund's client. New matches, rules, and adjustments are saved to it. */
  clientId: string;
  periodEnd: string;
  priorPeriodEnd: string;
  accounts: CashAccount[];
  flows: CashFlowFact[];
  transactions: BankTxnFact[];
  rules: CashRule[];
  adjustments: CashAdjustment[];
  locked: LockedMatch[];
  /** Pairs unmatched in the period. */
  rejected?: RejectedMatch[];
}

/** The difference a rule's named band explains, booked as a bank adjustment when the pair is approved. */
export interface ExplainedDifference {
  reason: string;
  /** Bank amount less the cash flows. */
  amount: number;
}

export interface CashMatchRow {
  id: string;
  kind: CashRuleKind;
  ruleId: string | null;
  ruleName: string;
  bankTxnId: string;
  /** Every bank transaction of the pair, bankTxnId first. */
  bankTxnIds: string[];
  flowIds: string[];
  bankAmount: number;
  flowAmount: number;
  variance: number;
  confidence: number;
  status: 'PROPOSED' | 'APPROVED';
  explained: ExplainedDifference | null;
}

/** What a rule in Shadow would have paired, beside what people did. Never proposed. */
export interface CashShadowRow {
  ruleId: string;
  ruleName: string;
  bankTxnIds: string[];
  flowIds: string[];
  bankAmount: number;
  flowAmount: number;
  variance: number;
  explained: ExplainedDifference | null;
}

/** One rule's work in the period. */
export interface CashRuleStats {
  proposed: number;
  approved: number;
  shadow: number;
  /** Times it found two equally good candidates and proposed neither. */
  ambiguous: number;
  /** Pairs it made that someone unmatched. */
  unmatched: number;
}

export interface CashFlowRow extends CashFlowFact {
  status: CashStatus;
  matchId: string | null;
  bankTxnId: string | null;
  /** The Shadow rule that would pair it, when one would. */
  shadowRule: string | null;
}

export interface BankTxnRow extends BankTxnFact {
  accountName: string;
  status: CashStatus;
  matchId: string | null;
  ruleKind: CashRuleKind | null;
  ruleName: string | null;
  matchedAmount: number | null;
  variance: number | null;
  flowIds: string[];
  /** The Shadow rule that would pair it, when one would. */
  shadowRule: string | null;
}

export interface CashRecSummary {
  openFlowCount: number;
  openFlowAmount: number;
  openTxnCount: number;
  openTxnAmount: number;
  matchCount: number;
  proposedCount: number;
  approvedCount: number;
  matchedFlowAmount: number;
  matchedBankAmount: number;
  positionTotal: number;
  bankTotal: number;
  positionAdjustments: number;
  bankAdjustments: number;
  positionTied: number;
  bankTied: number;
  residual: number;
  tied: boolean;
  /** Open items a Shadow rule would pair. */
  shadowCount: number;
}

export interface CashRec extends CashRecInput {
  flows: CashFlowRow[];
  transactions: BankTxnRow[];
  matches: CashMatchRow[];
  shadow: CashShadowRow[];
  ruleStats: Record<string, CashRuleStats>;
  summary: CashRecSummary;
  /** The adjustment that would tie the period (clearingAdjustment of the residual), for the page to offer. */
  clearing: { amount: number; side: AdjustmentSide } | null;
}

const CENT = 0.01;

const CASH_OUT = new Set([
  'PURCHASE', 'FUNDING', 'DRAW', 'CAPITAL_CALL', 'EXPENSE', 'LEVERAGE', 'LEVERAGE_PAYMENT',
  // Equity: costs of a holding, of a deal that did not close, and of a sale.
  'TRANSACTION_COST', 'DEAL_COST', 'CAPITALIZED_COST', 'PRICE_ADJUSTMENT_PAID', 'DEAL_EXPENSE', 'BROKEN_DEAL_COST', 'SALE_COST', 'SELLING_COST',
  // The strike paid when a warrant is exercised.
  'EXERCISE_IN', 'WARRANT_EXERCISE',
]);

/** Valuation and non-cash accruals. They stay on the roll-forward and off the bank rec. */
const NON_CASH = new Set([
  'PIK', 'PIK_INTEREST', 'AMORTIZATION', 'ACCRETION', 'UNREALIZED', 'UNREALIZED_CHANGE', 'REALIZED', 'REALIZED_GAIN',
  // Interest paid by a draw, and a commitment raised or cut: no cash moves.
  'LOAN_FUNDED_INTEREST', 'LFI', 'COMMITMENT_INCREASE', 'COMMITMENT_DECREASE', 'COMMITMENT_TERMINATION',
  // Interest written off or reserved, and a reserve released: settled in the books, not at the bank.
  'INTEREST_WRITE_OFF', 'INTEREST_RESERVE', 'INTEREST_RESERVE_RELEASE',
  // Equity: shares that change with no cash, dividends declared, written off, paid in shares or withheld
  // as tax, escrow and holdings written off, and one share class converted into another.
  'STOCK_SPLIT', 'STOCK_DIVIDEND', 'BONUS_ISSUE', 'REVERSE_SPLIT', 'SHARE_CONSOLIDATION', 'DIVIDEND_DECLARED', 'DIVIDEND_WRITE_OFF',
  'PIK_DIVIDEND', 'DIVIDEND_IN_KIND', 'WITHHOLDING_TAX', 'DIVIDEND_TAX', 'ESCROW_WRITE_OFF', 'ESCROW_CLAIM', 'WRITE_OFF', 'WORTHLESS',
  'CONVERSION_OUT', 'CONVERSION_IN', 'EXERCISE_OUT', 'WARRANT_EXERCISED',
]);

export const CASH_RULE_LABEL: Record<CashRuleKind, string> = {
  EXACT: 'Exact date and amount',
  DATE_DELAY: 'Exact amount, date delay',
  DOLLAR_VARIANCE: 'Dollar variance',
  DATE_VARIANCE: 'Date variance',
  MULTI_POSITION: 'Several cash flows, one position',
  MULTI: 'Several cash flows, one bank transaction',
  CUSTOM: 'Rule',
  MANUAL: 'Manual',
};

const CONFIDENCE: Record<CashRuleKind, number> = {
  EXACT: 100,
  DATE_DELAY: 90,
  MULTI_POSITION: 85,
  DATE_VARIANCE: 80,
  MULTI: 75,
  DOLLAR_VARIANCE: 70,
  CUSTOM: 80,
  MANUAL: 100,
};

export const DEFAULT_CASH_RULES: CashRule[] = [
  { id: 'default:EXACT', kind: 'EXACT', name: CASH_RULE_LABEL.EXACT, priority: 10, enabled: true, dateDays: 0, amountTolerance: CENT, maxItems: 1, persisted: false },
  { id: 'default:DATE_DELAY', kind: 'DATE_DELAY', name: CASH_RULE_LABEL.DATE_DELAY, priority: 20, enabled: true, dateDays: 1, amountTolerance: CENT, maxItems: 1, persisted: false },
  { id: 'default:DOLLAR_VARIANCE', kind: 'DOLLAR_VARIANCE', name: CASH_RULE_LABEL.DOLLAR_VARIANCE, priority: 30, enabled: true, dateDays: 0, amountTolerance: 10000, maxItems: 1, persisted: false },
  { id: 'default:DATE_VARIANCE', kind: 'DATE_VARIANCE', name: CASH_RULE_LABEL.DATE_VARIANCE, priority: 40, enabled: true, dateDays: 3, amountTolerance: CENT, maxItems: 1, persisted: false },
  { id: 'default:MULTI_POSITION', kind: 'MULTI_POSITION', name: CASH_RULE_LABEL.MULTI_POSITION, priority: 50, enabled: true, dateDays: 1, amountTolerance: CENT, maxItems: 5, persisted: false },
  { id: 'default:MULTI', kind: 'MULTI', name: CASH_RULE_LABEL.MULTI, priority: 60, enabled: true, dateDays: 1, amountTolerance: CENT, maxItems: 5, persisted: false },
];

/** The most items a rule may take on its many side. Kept small: every combination is tried. */
export const MAX_RULE_ITEMS = 8;

export function cashTypeKey(type: string): string {
  return type.trim().toUpperCase().replace(/[\s-]+/g, '_');
}

/**
 * Signed settlement amount, or null when the cash flow is not money that hits the bank.
 * A positive book amount on a funding or purchase is cash out.
 */
export function settlementAmount(type: string, amount: number): number | null {
  const key = cashTypeKey(type);
  if (!key || NON_CASH.has(key) || !Number.isFinite(amount)) return null;
  if (amount < 0) return amount;
  return CASH_OUT.has(key) ? -amount : amount;
}

function utc(iso: string): Date {
  return new Date(`${iso.slice(0, 10)}T00:00:00Z`);
}

export function addCalendarDays(date: string, days: number): string {
  const next = utc(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

/** The calendar date that is `days` business days from `date`. Weekends are skipped. */
export function shiftBusinessDays(date: string, days: number): string {
  const dir = days >= 0 ? 1 : -1;
  let cursor = date.slice(0, 10);
  let moved = 0;
  const target = Math.abs(days);
  while (moved < target) {
    cursor = addCalendarDays(cursor, dir);
    const dow = utc(cursor).getUTCDay();
    if (dow !== 0 && dow !== 6) moved += 1;
  }
  return cursor;
}

/** True when `flowDate` lands on a business-day offset from `bankDate` between minDays and days. */
export function inBusinessWindow(bankDate: string, flowDate: string, days: number, minDays = 0): boolean {
  return businessGap(bankDate, flowDate, days, minDays, false) != null;
}

/**
 * The business days from the cash flow date to the bank date, when they are within the window,
 * else null. With bankAfterOnly the bank date may not come before the cash flow.
 */
function businessGap(bankDate: string, flowDate: string, days: number, minDays: number, bankAfterOnly: boolean): number | null {
  const flow = flowDate.slice(0, 10);
  const bank = bankDate.slice(0, 10);
  const span = Math.max(0, days);
  for (let step = Math.max(0, minDays); step <= span; step += 1) {
    if (step === 0) {
      if (flow === bank) return 0;
      continue;
    }
    // The bank date step business days after the cash flow: flow is step days before the bank.
    if (shiftBusinessDays(bank, -step) === flow) return step;
    if (!bankAfterOnly && shiftBusinessDays(bank, step) === flow) return step;
  }
  return null;
}

export function bankLagDays(rules: readonly CashRule[]): number {
  const days = rules.filter((rule) => rule.enabled && rule.state !== 'OFF' && rule.state !== 'RETIRED' && rule.state !== 'PROPOSED')
    .reduce((max, rule) => Math.max(max, rule.dateDays), 0);
  return Math.max(5, days);
}

/** A bank date in the period, or within the rule lag after period end. */
export function bankDateInPeriod(date: string, prior: string, periodEnd: string, lagBusinessDays: number): boolean {
  const day = date.slice(0, 10);
  if (!day || day <= prior) return false;
  if (day <= periodEnd) return true;
  return inBusinessWindow(periodEnd, day, lagBusinessDays, 1);
}

function cents(value: number): number {
  return Math.round(value * 100) / 100;
}

function byCode<T extends { code: string; id: string }>(left: T, right: T): number {
  return left.code.localeCompare(right.code) || left.id.localeCompare(right.id);
}

// ---------------------------------------------------------------------------
// The rule shape
// ---------------------------------------------------------------------------

/** The full shape of a rule: a standard kind's preset, or a custom rule's spec. */
export interface RuleShape {
  shape: CashRuleShape;
  minDays: number;
  dateDays: number;
  bankAfterOnly: boolean;
  /** Dollar tolerance before the percent. */
  tolerance: number;
  amountPct: number;
  maxItems: number;
  key: CashRuleKey;
  /** Prefer the candidate closest in amount, then in date. The standard dollar-variance rule and custom rules do. */
  closest: boolean;
  /** Stand down when two candidates are equally good. Custom rules do; the standard kinds keep their old tie-break by code. */
  strict: boolean;
  accountIds: Set<string>;
  flowTypes: Set<string>;
  positionIds: Set<string>;
  counterparties: string[];
  descriptionHas: string[];
  difference: CashRuleDifference | null;
}

const lowerList = (values: readonly string[] | null | undefined) => (values || []).map((value) => String(value).trim().toLowerCase()).filter(Boolean);

/** A rule's shape. Unknown or missing parts of a spec read as "any". */
export function ruleShape(rule: CashRule): RuleShape {
  const spec = rule.kind === 'CUSTOM' ? rule.spec ?? {} : {};
  const base: RuleShape = {
    shape: 'ONE',
    minDays: 0,
    dateDays: Math.max(0, Math.floor(rule.dateDays || 0)),
    bankAfterOnly: false,
    tolerance: Math.max(rule.amountTolerance || 0, CENT),
    amountPct: 0,
    maxItems: Math.min(MAX_RULE_ITEMS, Math.max(1, Math.floor(rule.maxItems || 1))),
    key: 'NONE',
    closest: false,
    strict: false,
    accountIds: new Set(),
    flowTypes: new Set(),
    positionIds: new Set(),
    counterparties: [],
    descriptionHas: [],
    difference: null,
  };
  switch (rule.kind) {
    case 'EXACT': return { ...base, dateDays: 0, tolerance: CENT };
    case 'DATE_DELAY': return { ...base, minDays: 1, tolerance: CENT };
    case 'DOLLAR_VARIANCE': return { ...base, closest: true };
    case 'DATE_VARIANCE': return { ...base, tolerance: CENT };
    case 'MULTI_POSITION': return { ...base, shape: 'SAME_POSITION', tolerance: CENT };
    case 'MULTI': return { ...base, shape: 'MANY_FLOWS', tolerance: CENT };
    default: break;
  }
  const difference = spec.difference && String(spec.difference.reason || '').trim() && (Number(spec.difference.maxPct) > 0 || Number(spec.difference.maxAmount) > 0)
    ? {
      reason: String(spec.difference.reason).trim(),
      side: (['SHORT', 'OVER', 'EITHER'] as const).includes(spec.difference.side) ? spec.difference.side : 'SHORT',
      maxPct: Number(spec.difference.maxPct) > 0 ? Number(spec.difference.maxPct) : null,
      maxAmount: Number(spec.difference.maxAmount) > 0 ? Number(spec.difference.maxAmount) : null,
    }
    : null;
  return {
    ...base,
    shape: (['ONE', 'MANY_FLOWS', 'SAME_POSITION', 'SPLIT'] as const).includes(spec.shape as CashRuleShape) ? spec.shape as CashRuleShape : 'ONE',
    bankAfterOnly: spec.bankAfterOnly === true,
    amountPct: Number(spec.amountPct) > 0 ? Number(spec.amountPct) : 0,
    key: (['NONE', 'REFERENCE', 'IDENTIFIER_IN_DESCRIPTION'] as const).includes(spec.key as CashRuleKey) ? spec.key as CashRuleKey : 'NONE',
    closest: true,
    strict: true,
    accountIds: new Set(spec.accountIds || []),
    flowTypes: new Set((spec.flowTypes || []).map(cashTypeKey)),
    positionIds: new Set(spec.positionIds || []),
    counterparties: lowerList(spec.counterparties),
    descriptionHas: lowerList(spec.descriptionHas),
    difference,
  };
}

/** Whether a rule proposes pairs for the period. */
export function ruleIsLive(rule: CashRule, periodEnd: string): boolean {
  if (rule.kind === 'MANUAL' || !rule.enabled) return false;
  if (rule.state && rule.state !== 'ON') return false;
  return !rule.firstPeriod || rule.firstPeriod.slice(0, 10) <= periodEnd.slice(0, 10);
}

/** Whether a rule runs in Shadow for the period. */
export function ruleIsShadow(rule: CashRule, periodEnd: string): boolean {
  if (rule.kind === 'MANUAL' || rule.state !== 'SHADOW') return false;
  return !rule.firstPeriod || rule.firstPeriod.slice(0, 10) <= periodEnd.slice(0, 10);
}

function bankFits(shape: RuleShape, txn: BankTxnFact): boolean {
  if (shape.accountIds.size && !shape.accountIds.has(txn.accountId)) return false;
  if (shape.counterparties.length) {
    const party = (txn.counterparty || '').toLowerCase();
    if (!party || !shape.counterparties.some((want) => party.includes(want))) return false;
  }
  if (shape.descriptionHas.length) {
    const text = (txn.description || '').toLowerCase();
    if (!shape.descriptionHas.some((want) => text.includes(want))) return false;
  }
  return true;
}

function flowFits(shape: RuleShape, flow: CashFlowFact): boolean {
  if (shape.flowTypes.size && !shape.flowTypes.has(cashTypeKey(flow.type))) return false;
  if (shape.positionIds.size && !shape.positionIds.has(flow.positionId)) return false;
  return true;
}

const squash = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Whether the bank line and the cash flow agree on the rule's key. */
function keyFits(shape: RuleShape, txn: BankTxnFact, flow: CashFlowFact): boolean {
  if (shape.key === 'REFERENCE') {
    const left = squash(txn.reference || '');
    const right = squash(flow.reference || '');
    return Boolean(left && right && left === right);
  }
  if (shape.key === 'IDENTIFIER_IN_DESCRIPTION') {
    const text = squash(`${txn.description || ''} ${txn.reference || ''}`);
    return (flow.keys || []).some((key) => {
      const want = squash(key);
      return want.length >= 4 && text.includes(want);
    });
  }
  return true;
}

/**
 * Whether a bank amount settles a cash flow amount under the rule: within tolerance, or within its named
 * difference. Returns the explained difference for the second, null for the first, and undefined when it
 * does not settle.
 */
function amountFits(shape: RuleShape, bank: number, flow: number): ExplainedDifference | null | undefined {
  const gap = Math.abs(bank - flow);
  const tolerance = Math.max(shape.tolerance, (shape.amountPct / 100) * Math.abs(flow));
  if (gap <= tolerance + 1e-9) return null;
  const band = shape.difference;
  if (!band || Math.sign(bank) !== Math.sign(flow) || flow === 0) return undefined;
  const short = Math.abs(bank) < Math.abs(flow);
  if (band.side === 'SHORT' && !short) return undefined;
  if (band.side === 'OVER' && short) return undefined;
  if (band.maxAmount != null && gap > band.maxAmount + 1e-9) return undefined;
  if (band.maxPct != null && gap > (band.maxPct / 100) * Math.abs(flow) + 1e-9) return undefined;
  return { reason: band.reason, amount: cents(bank - flow) };
}

interface Picked<T> {
  items: T[];
  explained: ExplainedDifference | null;
}

/** The first set of 2..maxItems items, in code order, whose amounts settle the target. */
function subsetSum<T extends { code: string; id: string; amount: number }>(
  items: T[], fits: (sum: number) => ExplainedDifference | null | undefined, maxItems: number,
): Picked<T> | null {
  const sorted = [...items].sort(byCode);
  const limit = Math.min(Math.max(maxItems, 0), sorted.length);
  for (let size = 2; size <= limit; size += 1) {
    const found = combine(sorted, size, fits);
    if (found) return found;
  }
  return null;
}

/** Combinations are capped so a long list cannot stall a read. */
const MAX_COMBINATIONS = 50_000;

function combine<T extends { amount: number }>(items: T[], size: number, fits: (sum: number) => ExplainedDifference | null | undefined): Picked<T> | null {
  const n = items.length;
  if (n < size) return null;
  const idx = Array.from({ length: size }, (_, i) => i);
  let tried = 0;
  const check = (): Picked<T> | null => {
    tried += 1;
    const picked = idx.map((i) => items[i]);
    const sum = picked.reduce((total, item) => total + item.amount, 0);
    const result = fits(sum);
    return result === undefined ? null : { items: picked, explained: result };
  };
  let hit = check();
  if (hit) return hit;
  const advance = (pos: number): boolean => {
    if (pos < 0) return false;
    idx[pos] += 1;
    if (idx[pos] > n - size + pos) return advance(pos - 1);
    for (let i = pos + 1; i < size; i += 1) idx[i] = idx[i - 1] + 1;
    return true;
  };
  while (tried < MAX_COMBINATIONS && advance(size - 1)) {
    hit = check();
    if (hit) return hit;
  }
  return null;
}

type PairResult = { flows: CashFlowFact[]; explained: ExplainedDifference | null } | 'AMBIGUOUS' | null;

/**
 * The cash flows a rule pairs with one bank transaction, from those still open. A strict rule that stood
 * down on a tie remembers the tied cash flows in `contested` and will not take one later: once another rule
 * has claimed its twin, the one left over is no surer than before.
 */
function pair(rule: CashRule, shape: RuleShape, txn: BankTxnFact, open: CashFlowFact[], contested?: Set<string>): PairResult {
  if (!bankFits(shape, txn)) return null;
  const dated = open.flatMap((flow) => {
    if (!flowFits(shape, flow) || !keyFits(shape, txn, flow)) return [];
    const lag = businessGap(txn.date, flow.date, shape.dateDays, shape.minDays, shape.bankAfterOnly);
    return lag == null ? [] : [{ flow, lag }];
  });
  if (!dated.length) return null;

  if (shape.shape === 'SAME_POSITION' || shape.shape === 'MANY_FLOWS') {
    const fits = (sum: number) => amountFits(shape, txn.amount, sum);
    if (shape.shape === 'MANY_FLOWS') {
      const found = subsetSum(dated.map((row) => row.flow), fits, shape.maxItems);
      return found ? { flows: found.items, explained: found.explained } : null;
    }
    const groups = new Map<string, CashFlowFact[]>();
    for (const { flow } of dated) {
      const list = groups.get(flow.positionId) ?? [];
      list.push(flow);
      groups.set(flow.positionId, list);
    }
    for (const positionId of [...groups.keys()].sort()) {
      const found = subsetSum(groups.get(positionId) ?? [], fits, shape.maxItems);
      if (found) return { flows: found.items, explained: found.explained };
    }
    return null;
  }

  const candidates = dated.flatMap(({ flow, lag }) => {
    const explained = amountFits(shape, txn.amount, flow.amount);
    return explained === undefined ? [] : [{ flow, lag, explained, gap: Math.abs(txn.amount - flow.amount) }];
  });
  if (!candidates.length) return null;
  candidates.sort((left, right) => {
    if (shape.closest) {
      const gap = left.gap - right.gap;
      if (Math.abs(gap) > 1e-9) return gap;
      if (shape.strict && left.lag !== right.lag) return left.lag - right.lag;
    }
    return byCode(left.flow, right.flow);
  });
  const [best, next] = candidates;
  if (shape.strict && next && Math.abs(best.gap - next.gap) <= 1e-9 && best.lag === next.lag) {
    for (const row of candidates) if (Math.abs(row.gap - best.gap) <= 1e-9 && row.lag === best.lag) contested?.add(row.flow.id);
    return 'AMBIGUOUS';
  }
  if (shape.strict && contested?.has(best.flow.id)) return 'AMBIGUOUS';
  void rule;
  return { flows: [best.flow], explained: best.explained };
}

/** The bank transactions a split rule pairs with one cash flow, from those still open. */
function split(shape: RuleShape, flow: CashFlowFact, open: BankTxnFact[]): Picked<BankTxnFact> | null {
  if (!flowFits(shape, flow)) return null;
  const dated = open.filter((txn) => bankFits(shape, txn) && keyFits(shape, txn, flow)
    && businessGap(txn.date, flow.date, shape.dateDays, shape.minDays, shape.bankAfterOnly) != null);
  if (dated.length < 2) return null;
  return subsetSum(dated, (sum) => amountFits(shape, sum, flow.amount), shape.maxItems);
}

function sortRules(rules: readonly CashRule[]): CashRule[] {
  return [...rules].sort((left, right) => left.priority - right.priority || left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name));
}

export interface RuleProposal {
  rule: CashRule;
  /** The first bank transaction; for a split, the earliest. */
  txn: BankTxnFact;
  txns: BankTxnFact[];
  flows: CashFlowFact[];
  explained: ExplainedDifference | null;
}

export interface RuleRun {
  proposals: RuleProposal[];
  /** Times each rule stood down on two equally good candidates, by rule id. */
  ambiguous: Map<string, number>;
}

/**
 * Run rules over what is still open. Bank transactions are taken in date order and each takes the
 * first rule that fits; then split rules, in priority order, take cash flows still open. Which rules
 * run is the caller's choice: live rules for proposals, Shadow rules for what they would pair.
 */
export function runCashRules(
  flows: readonly CashFlowFact[],
  transactions: readonly BankTxnFact[],
  rules: readonly CashRule[],
  usedFlowIds: ReadonlySet<string>,
  usedTxnIds: ReadonlySet<string>,
): RuleRun {
  const openFlows = new Set(flows.filter((flow) => !usedFlowIds.has(flow.id)).map((flow) => flow.id));
  const openTxns = new Set(transactions.filter((txn) => !usedTxnIds.has(txn.id)).map((txn) => txn.id));
  const ordered = [...transactions].filter((txn) => openTxns.has(txn.id)).sort((left, right) => left.date.localeCompare(right.date) || byCode(left, right));
  const plan = sortRules(rules).map((rule) => ({ rule, shape: ruleShape(rule) }));
  const proposals: RuleProposal[] = [];
  const ambiguous = new Map<string, number>();
  const standDown = (rule: CashRule) => ambiguous.set(rule.id, (ambiguous.get(rule.id) ?? 0) + 1);
  const contested = new Map<string, Set<string>>();

  for (const txn of ordered) {
    const available = flows.filter((flow) => openFlows.has(flow.id));
    for (const { rule, shape } of plan) {
      if (shape.shape === 'SPLIT') continue;
      if (shape.strict && !contested.has(rule.id)) contested.set(rule.id, new Set());
      const picked = pair(rule, shape, txn, available, contested.get(rule.id));
      if (picked === 'AMBIGUOUS') { standDown(rule); continue; }
      if (!picked?.flows.length) continue;
      for (const flow of picked.flows) openFlows.delete(flow.id);
      openTxns.delete(txn.id);
      proposals.push({ rule, txn, txns: [txn], flows: picked.flows, explained: picked.explained });
      break;
    }
  }

  const splitters = plan.filter((row) => row.shape.shape === 'SPLIT');
  if (splitters.length) {
    const flowOrder = [...flows].sort((left, right) => left.date.localeCompare(right.date) || byCode(left, right));
    for (const { rule, shape } of splitters) {
      for (const flow of flowOrder) {
        if (!openFlows.has(flow.id)) continue;
        const found = split(shape, flow, transactions.filter((txn) => openTxns.has(txn.id)));
        if (!found) continue;
        const txns = [...found.items].sort((left, right) => left.date.localeCompare(right.date) || byCode(left, right));
        for (const txn of txns) openTxns.delete(txn.id);
        openFlows.delete(flow.id);
        // The explained difference was read bank against flow; amountFits(sum, flow) keeps that sign.
        proposals.push({ rule, txn: txns[0], txns, flows: [flow], explained: found.explained });
      }
    }
  }
  return { proposals, ambiguous };
}

/** Live rules' proposals over what is still open. */
export function proposeCashMatches(
  flows: readonly CashFlowFact[],
  transactions: readonly BankTxnFact[],
  rules: readonly CashRule[],
  usedFlowIds: ReadonlySet<string>,
  usedTxnIds: ReadonlySet<string>,
): RuleProposal[] {
  return runCashRules(flows, transactions, rules.filter((rule) => rule.enabled && rule.kind !== 'MANUAL' && (!rule.state || rule.state === 'ON')), usedFlowIds, usedTxnIds).proposals;
}

export function cashTieOut(
  flows: readonly { amount: number }[],
  transactions: readonly { amount: number }[],
  adjustments: readonly Pick<CashAdjustment, 'amount' | 'side'>[],
): Pick<CashRecSummary, 'positionTotal' | 'bankTotal' | 'positionAdjustments' | 'bankAdjustments' | 'positionTied' | 'bankTied' | 'residual' | 'tied'> {
  const positionTotal = cents(flows.reduce((total, flow) => total + flow.amount, 0));
  const bankTotal = cents(transactions.reduce((total, txn) => total + txn.amount, 0));
  const positionAdjustments = cents(adjustments.filter((item) => item.side === 'POSITION').reduce((total, item) => total + item.amount, 0));
  const bankAdjustments = cents(adjustments.filter((item) => item.side === 'BANK').reduce((total, item) => total + item.amount, 0));
  const positionTied = cents(positionTotal + positionAdjustments);
  const bankTied = cents(bankTotal + bankAdjustments);
  const residual = cents(positionTied - bankTied);
  return {
    positionTotal, bankTotal, positionAdjustments, bankAdjustments, positionTied, bankTied, residual,
    tied: Math.abs(residual) < CENT,
  };
}

/** The adjustment that brings the two books together. Null when they already tie. */
export function clearingAdjustment(residual: number): { amount: number; side: AdjustmentSide } | null {
  const gap = cents(residual);
  if (Math.abs(gap) < CENT) return null;
  if (gap > 0) return { amount: gap, side: 'BANK' };
  return { amount: cents(-gap), side: 'POSITION' };
}

/**
 * The bank adjustment that books an explained difference so the pair still ties: the cash flows less
 * the bank amount, on the bank side.
 */
export function explainedAdjustment(explained: ExplainedDifference): { amount: number; side: AdjustmentSide } {
  return { amount: cents(-explained.amount), side: 'BANK' };
}

function ruleName(rules: readonly CashRule[], kind: CashRuleKind, ruleId: string | null): string {
  return rules.find((rule) => rule.id === ruleId)?.name || CASH_RULE_LABEL[kind];
}

const emptyStats = (): CashRuleStats => ({ proposed: 0, approved: 0, shadow: 0, ambiguous: 0, unmatched: 0 });

export function buildCashRec(input: CashRecInput): CashRec {
  const rules = input.rules.length ? sortRules(input.rules) : DEFAULT_CASH_RULES.map((rule) => ({ ...rule }));
  const accounts = [...input.accounts].sort(byCode);
  const accountName = new Map(accounts.map((account) => [account.id, account.name]));
  const flowById = new Map(input.flows.map((flow) => [flow.id, flow]));
  const txnById = new Map(input.transactions.map((txn) => [txn.id, txn]));
  const stats: Record<string, CashRuleStats> = Object.fromEntries(rules.map((rule) => [rule.id, emptyStats()]));
  const stat = (ruleId: string | null | undefined) => (ruleId && stats[ruleId] ? stats[ruleId] : null);

  const matches: CashMatchRow[] = [];
  const usedFlows = new Set<string>();
  const usedTxns = new Set<string>();
  for (const locked of input.locked) {
    const txnIds = [...new Set([locked.bankTxnId, ...(locked.bankTxnIds || [])])];
    const txns = txnIds.flatMap((id) => {
      const txn = txnById.get(id);
      return txn && !usedTxns.has(txn.id) ? [txn] : [];
    });
    if (!txns.length || !txnById.has(locked.bankTxnId)) continue;
    const flows = locked.flowIds.flatMap((id) => {
      const flow = flowById.get(id);
      return flow && !usedFlows.has(flow.id) ? [flow] : [];
    });
    if (!flows.length) continue;
    for (const flow of flows) usedFlows.add(flow.id);
    for (const txn of txns) usedTxns.add(txn.id);
    const flowAmount = cents(flows.reduce((total, flow) => total + flow.amount, 0));
    const bankAmount = cents(txns.reduce((total, txn) => total + txn.amount, 0));
    const ruleId = locked.ruleId ?? null;
    const counted = stat(ruleId);
    if (counted) counted.approved += 1;
    matches.push({
      id: locked.id,
      kind: locked.kind,
      ruleId,
      ruleName: ruleName(rules, locked.kind, ruleId),
      bankTxnId: txns[0].id,
      bankTxnIds: txns.map((txn) => txn.id),
      flowIds: flows.map((flow) => flow.id),
      bankAmount,
      flowAmount,
      variance: cents(bankAmount - flowAmount),
      confidence: CONFIDENCE[locked.kind],
      status: 'APPROVED',
      explained: null,
    });
  }
  for (const rejected of input.rejected || []) {
    const counted = stat(rejected.ruleId);
    if (counted) counted.unmatched += 1;
  }

  const live = runCashRules(input.flows, input.transactions, rules.filter((rule) => ruleIsLive(rule, input.periodEnd)), usedFlows, usedTxns);
  for (const proposal of live.proposals) {
    const flowAmount = cents(proposal.flows.reduce((total, flow) => total + flow.amount, 0));
    const bankAmount = cents(proposal.txns.reduce((total, txn) => total + txn.amount, 0));
    const counted = stat(proposal.rule.id);
    if (counted) counted.proposed += 1;
    for (const flow of proposal.flows) usedFlows.add(flow.id);
    for (const txn of proposal.txns) usedTxns.add(txn.id);
    matches.push({
      id: `proposal:${proposal.txn.id}`,
      kind: proposal.rule.kind,
      ruleId: proposal.rule.id,
      ruleName: proposal.rule.name,
      bankTxnId: proposal.txn.id,
      bankTxnIds: proposal.txns.map((txn) => txn.id),
      flowIds: proposal.flows.map((flow) => flow.id),
      bankAmount,
      flowAmount,
      variance: cents(bankAmount - flowAmount),
      confidence: proposal.explained ? Math.min(CONFIDENCE[proposal.rule.kind], 70) : CONFIDENCE[proposal.rule.kind],
      status: 'PROPOSED',
      explained: proposal.explained,
    });
  }
  for (const [ruleId, count] of live.ambiguous) { const counted = stat(ruleId); if (counted) counted.ambiguous += count; }

  // Shadow rules see only what is still open after the live rules and the approved pairs, so they take nothing from them.
  const shadowRun = runCashRules(input.flows, input.transactions, rules.filter((rule) => ruleIsShadow(rule, input.periodEnd)), usedFlows, usedTxns);
  const shadow: CashShadowRow[] = shadowRun.proposals.map((proposal) => {
    const flowAmount = cents(proposal.flows.reduce((total, flow) => total + flow.amount, 0));
    const bankAmount = cents(proposal.txns.reduce((total, txn) => total + txn.amount, 0));
    const counted = stat(proposal.rule.id);
    if (counted) counted.shadow += 1;
    return {
      ruleId: proposal.rule.id,
      ruleName: proposal.rule.name,
      bankTxnIds: proposal.txns.map((txn) => txn.id),
      flowIds: proposal.flows.map((flow) => flow.id),
      bankAmount,
      flowAmount,
      variance: cents(bankAmount - flowAmount),
      explained: proposal.explained,
    };
  });
  for (const [ruleId, count] of shadowRun.ambiguous) { const counted = stat(ruleId); if (counted) counted.ambiguous += count; }
  const shadowByTxn = new Map<string, string>();
  const shadowByFlow = new Map<string, string>();
  for (const row of shadow) {
    for (const id of row.bankTxnIds) shadowByTxn.set(id, row.ruleName);
    for (const id of row.flowIds) shadowByFlow.set(id, row.ruleName);
  }

  const matchByTxn = new Map<string, CashMatchRow>();
  for (const match of matches) for (const txnId of match.bankTxnIds) matchByTxn.set(txnId, match);
  const matchByFlow = new Map<string, CashMatchRow>();
  for (const match of matches) for (const flowId of match.flowIds) matchByFlow.set(flowId, match);

  const flows: CashFlowRow[] = [...input.flows].sort((left, right) => left.date.localeCompare(right.date) || left.positionName.localeCompare(right.positionName) || byCode(left, right)).map((flow) => {
    const match = matchByFlow.get(flow.id);
    return { ...flow, status: match?.status ?? 'OPEN', matchId: match?.id ?? null, bankTxnId: match?.bankTxnId ?? null, shadowRule: match ? null : shadowByFlow.get(flow.id) ?? null };
  });
  const transactions: BankTxnRow[] = [...input.transactions].sort((left, right) => left.date.localeCompare(right.date) || byCode(left, right)).map((txn) => {
    const match = matchByTxn.get(txn.id);
    return {
      ...txn,
      accountName: accountName.get(txn.accountId) || '',
      status: match?.status ?? 'OPEN',
      matchId: match?.id ?? null,
      ruleKind: match?.kind ?? null,
      ruleName: match?.ruleName ?? null,
      matchedAmount: match ? match.flowAmount : null,
      variance: match ? match.variance : null,
      flowIds: match?.flowIds ?? [],
      shadowRule: match ? null : shadowByTxn.get(txn.id) ?? null,
    };
  });

  const openFlows = flows.filter((flow) => flow.status === 'OPEN');
  const openTxns = transactions.filter((txn) => txn.status === 'OPEN');
  const tie = cashTieOut(flows, transactions, input.adjustments);
  const summary: CashRecSummary = {
    openFlowCount: openFlows.length,
    openFlowAmount: cents(openFlows.reduce((total, flow) => total + flow.amount, 0)),
    openTxnCount: openTxns.length,
    openTxnAmount: cents(openTxns.reduce((total, txn) => total + txn.amount, 0)),
    matchCount: matches.length,
    proposedCount: matches.filter((match) => match.status === 'PROPOSED').length,
    approvedCount: matches.filter((match) => match.status === 'APPROVED').length,
    matchedFlowAmount: cents(matches.reduce((total, match) => total + match.flowAmount, 0)),
    matchedBankAmount: cents(matches.reduce((total, match) => total + match.bankAmount, 0)),
    ...tie,
    shadowCount: shadow.length,
  };

  return { ...input, accounts, rules, flows, transactions, matches, shadow, ruleStats: stats, summary, clearing: clearingAdjustment(summary.residual) };
}
