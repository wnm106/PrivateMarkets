/**
 * The shapes the surface reads: the JSON `fundRecClose` and `fundRecBoard` return. Every figure,
 * stage and break in them is worked out by the platform (packages/graphql/src/lib/fund-rec.ts,
 * nav-pack.ts, cash-rec.ts, nav-breaks.ts, rec-stages.ts, fund-rec-close.ts); the surface only
 * arranges what comes back. These declarations follow the server's, and the server reader
 * (packages/mcp-server/src/tools/surface-tools.ts) passes the server's own results to this
 * surface's tab builder, so tsc fails there when the two drift apart.
 */

export type Frequency = 'MONTHLY' | 'QUARTERLY';

export type Decision = 'ACCEPT' | 'ADJUST' | 'QUERY';

/** The decision a break takes: a person explains it. */
export type CheckDecision = 'EXPLAIN';

/**
 * A decision an agent suggests for a person to make: kept on the decision record, never counted as a decision.
 * The person records it, or decides otherwise, on the reconciliation page.
 */
export interface RecSuggestion {
  /** VERIFIED: a tie the agent looked behind. FIX: on a finding whose cause is in our own load. */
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

/** Something the reconciling agent raised that no check or item carries, or the one cause behind several. Blocks certification until decided. */
export interface RecFinding {
  id: string;
  title: string;
  why: string;
  suggested: RecSuggestion['decision'] | null;
  suggestedNote: string;
  confidence: RecSuggestion['confidence'];
  by: string | null;
  /** Dollars of NAV at stake. Null when it is not an amount. */
  amount: number | null;
  material: boolean;
  /** The checks (check:<id>) and review items its one cause explains, and those still open. */
  covers: string[];
  coversOpen: string[];
  decision: Decision | null;
  note: string;
  state: 'open' | 'waiting' | 'resolved';
  dispositionId: string | null;
  sources: RecBind[];
}

/** Who is accountable for the close, and what stands between it and certification. */
export interface RecGate {
  controller: string | null;
  approver: string | null;
  twoPerson: boolean;
  submitted: { by: string; at: string | null } | null;
  canSubmit: boolean;
  submitBlock: string | null;
  criteria: Array<{ key: string; label: string; met: boolean; detail: string; blocks: boolean }>;
}

export type StepState = 'Done' | 'In progress' | 'Blocked' | 'Not started';

export type CloseHealth = 'CERTIFIED' | 'BLOCKED' | 'AWAITING_PACK' | 'IN_REVIEW';

export type MgmtFeeBasis = 'COMMITMENTS' | 'NET_ASSETS' | 'TOTAL_ASSETS' | 'INVESTED_CAPITAL';

export type PerfFeeBasis = 'WATERFALL' | 'INCOME';

export type StepKey = 'pack' | 'statements' | 'positions' | 'evidence' | 'roll' | 'val' | 'fees' | 'drift' | 'queries' | 'signoff' | 'certify';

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
  /** A tie the agent looked behind and found sound: what it checked, and who. */
  verified?: { why: string; by: string | null; sources: RecBind[] } | null;
  /** The decision record the explanation and suggestion are kept on, once there is one. */
  dispositionId?: string | null;
}

export interface RecItem {
  id: string;
  /** fees, val (marks), drift, or pos: a position whose value differs from the administrator's schedule. */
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
  decision: Decision | null;
  /** What an agent suggests, with its write-up. Kept apart from the decision until a person records one. */
  suggestion: RecSuggestion | null;
  note: string;
  dispositionId: string | null;
  /** The open finding whose fix clears this item: it is not decided on its own while that stands. */
  heldBy?: string | null;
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
  /** Each value the input still lacks that a person may enter by hand. */
  gaps?: RecGap[];
  /** Values entered by hand for this input, in use or since replaced by the file's own. */
  fills?: RecFill[];
}

/** One missing value of a reconciliation input, on the record it belongs to. */
export interface RecGap {
  entityId: string;
  entityName: string;
  code: string;
  label: string;
  dataType: string;
  hint: string;
}

/** A value entered by hand (Manual Entry source): dated at the period end, with who entered it, when and why. */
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
  /** The file's own value, once it arrived: the close uses it instead. */
  replacedBy: number | null;
}

/** A stored file as the page shows it: what it is, how it loaded, its tables and a window of rows. */
export interface StoredFileView {
  file: {
    id: string; fileName: string; kind: 'pdf' | 'image' | 'other'; status: string; receivedAt: string; completedAt: string | null;
    rowCount: number; asOfDate: string | null; resultSummary: Record<string, number> | null;
    tables: Array<{ id: string; name: string; rowCount: number; columnCount: number }>; tableId: string | null;
  };
  table: string | null;
  rows: { headers: string[]; from: number; rowCount: number; rows: Array<Record<string, string>> };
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
  findingsOpen: number;
  findingsWaiting: number;
  /** Ties the agent looked behind and found sound. */
  verified: number;
  /** The agent has been over this period. */
  agentReviewed: boolean;
  gate: RecGate;
  /** The fund's materiality setting as given, null when blank. */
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

/** One figure a roll-forward column is worked out from, as recorded, with the transactions behind a flow. */
export interface RecRollPart {
  label: string;
  value: number | null;
  sources: RecBind[];
  items?: Array<{ label: string; date: string; value: number; sources: RecBind[] }>;
}

export type RecRollPartKey =
  | 'begin' | 'beginAccrued' | 'beginUnrealized' | 'purchases' | 'repayments' | 'sales' | 'realized' | 'interest' | 'fees'
  | 'pik' | 'amort' | 'unrealizedChg' | 'endAccrued' | 'endFv' | 'ourAccrued' | 'unrealizedNow' | 'unrealizedPrior';

export type RecRollParts = Partial<Record<RecRollPartKey, RecRollPart>>;

export interface RecRollResult {
  columns: Array<{ key: string; label: string; group: string }>;
  rows: Array<{ id: string; name: string; group: string; values: number[]; header: boolean; sources: RecBind[][]; parts?: RecRollParts }>;
  total: number[];
  totalSources: RecBind[][];
  statement: Array<number | null>;
  statementSources: RecBind[][];
  ties: Array<{ line: string; rollforward: number; statement: number | null; result: 'Ties' | 'Break' | 'Missing'; rollSources: RecBind[]; statementSources: RecBind[] }>;
  tied: boolean;
  present: boolean;
}

export type RollCompareState = 'Ties' | 'Differs' | 'Ending not built' | 'No transactions' | 'No administrator roll-forward';

/** A transaction on a position: a loaded record, dated in the period, whichever ledger supplied it. */
export interface RecTxn {
  id: string;
  name: string;
  date: string;
  type: string;
  bucket: string | null;
  amount: number;
  /** The roll-forward column it lands in. Null: a type the roll-forward does not know. */
  column: string | null;
  sources: RecBind[];
}

export interface RecRollCompareRow {
  id: string;
  name: string;
  group: string;
  state: RollCompareState;
  ours: Array<number | null>;
  admin: Array<number | null>;
  diff: Array<number | null>;
  oursSources: RecBind[][];
  adminSources: RecBind[][];
  /** Older closes saved before parts were kept have none. */
  oursParts?: RecRollParts;
  adminParts?: RecRollParts;
  missing?: string | null;
  worst: { key: string; label: string; ours: number; admin: number; difference: number } | null;
  bookEnding: number | null;
  bookEndingSources: RecBind[];
  unexplained: number | null;
  unrealizedFromBalances: boolean;
  transactions: RecTxn[];
  unmapped: number;
}

export interface RecRollCompare {
  present: boolean;
  columns: Array<{ key: string; label: string; group: string }>;
  rows: RecRollCompareRow[];
  total: { ours: Array<number | null>; admin: Array<number | null>; diff: Array<number | null> };
  counts: { positions: number; ties: number; differs: number; notBuilt?: number; noTransactions: number; noAdmin: number; unmapped: number; unexplained: number };
  tolerance: number;
  note: string;
}

/** A row a write-up rests on, resolved against the period's data. */
export interface RecEvidence {
  ref: string;
  kind: 'position' | 'transaction' | 'line' | 'check' | 'item' | 'other';
  label: string;
  says: string;
  figures: Array<{ label: string; value: number; unit: 'USD' | 'POINTS'; sources: RecBind[] }>;
  tab: 'positions' | 'roll' | 'stmt' | 'integrity' | 'fees' | 'val' | 'drift' | null;
  row: string | null;
  found: boolean;
}

/** Something said about a row of data: an open item, a finding that cites it, a break, or a tie the agent verified. */
export interface RecRowFlag {
  kind: 'finding' | 'item' | 'break' | 'verified';
  id: string;
  title: string;
  state: 'open' | 'waiting' | 'settled' | 'verified';
  says: string;
}

export type PackComponentKey =
  | 'NAV_BRIDGE' | 'TRIAL_BALANCE' | 'FINANCIAL_STATEMENTS' | 'CAPITAL_ACCOUNTS' | 'MANAGEMENT_FEE'
  | 'CARRIED_INTEREST' | 'VALUATION' | 'CAPITAL_ACTIVITY' | 'COMMITMENTS' | 'FX';

export type PackStatus = 'Ties' | 'Breaks' | 'Open' | 'Partial' | 'Not on file' | 'Not expected';

export interface PackComponent {
  key: PackComponentKey;
  label: string;
  owner: string;
  covers: string;
  /** The fund's terms call for it, or the fund lists it. */
  expected: boolean;
  /** The fund lists it in FUND_NAV_PACK_REQUIRED: a missing or breaking part blocks certification. */
  required: boolean;
  onFile: boolean;
  status: PackStatus;
  /** What is on file, or what is missing. */
  detail: string;
  /** The checks behind the status, by id. */
  checks: string[];
  /** Open review items on this part, by id. */
  items: string[];
}

export type AccountClass = 'ASSET' | 'LIABILITY' | 'CAPITAL' | 'INCOME' | 'EXPENSE' | 'GAIN_LOSS';


export interface NavBridgeStep { key: string; label: string; amount: number | null; sources: RecBind[] }

export interface NavBridge {
  opening: number | null;
  steps: NavBridgeStep[];
  /** Opening plus every step. */
  closing: number | null;
  reported: number | null;
  difference: number | null;
  openingSources: RecBind[];
  reportedSources: RecBind[];
}

export interface WaterfallTier { key: string; label: string; total: number; gp: number; lp: number }

export interface PackReview {
  components: PackComponent[];
  checks: RecCheck[];
  bridge: NavBridge;
  trialBalance: { accounts: number; debits: number; credits: number; byClass: Record<AccountClass, number>; unclassified: number } | null;
  capitalAccounts: {
    investors: number;
    rows: Array<{
      id: string; name: string; isGp: boolean; opening: number | null; contributions: number | null; distributions: number | null;
      pnl: number | null; carry: number | null; other: number | null; closing: number | null; rolled: number | null; difference: number | null;
      commitment: number | null; unfunded: number | null; ownershipPct: number | null; feeCharged: number | null; feeRecalculated: number | null;
      /** Where each figure comes from, by field. Worked figures (difference, fee recalculated) carry the figures they are worked from. */
      sources: Record<string, RecBind[]>;
    }>;
    totals: { opening: number; contributions: number; distributions: number; pnl: number; carry: number; closing: number; ownershipPct: number };
    /** Every investor's figure behind each total, by field. */
    totalSources: Record<string, RecBind[]>;
  } | null;
  fees: {
    segments: Array<{ from: string; to: string; share: number; ratePct: number | null; basis: string; base: number | null }>;
    stepDown: boolean;
    perInvestor: number;
    charged: number | null;
    allocation: string;
    /** The fee terms and figures behind each part of the period, and the investors' fees behind the fee charged. */
    sources: RecBind[];
    chargedSources: RecBind[];
  };
  waterfall: { basis: 'WATERFALL' | 'INCOME'; tiers: WaterfallTier[]; carry: number; gpCarryOnFile: number | null; sources: RecBind[]; gpCarrySources: RecBind[] } | null;
  valuation: {
    total: number; supported: number; coveragePct: number | null; requiredPct: number; thirdPartyPct: number | null;
    unsupported: Array<{ id: string; name: string; fairValue: number; sources: RecBind[] }>;
    outside: Array<{ id: string; name: string; fairValue: number; low: number | null; high: number | null; concluded: number | null; source: string | null; sources: RecBind[]; supportSources: RecBind[] }>;
    /** The marks and the support behind the coverage figures. */
    sources: RecBind[];
  } | null;
  capitalActivity: {
    calledInPeriod: number; receivedInPeriod: number; callsOutstanding: number;
    distributionsInPeriod: number; paidInPeriod: number; distributionsPayable: number;
    pending: Array<{ id: string; name: string; date: string; amount: number }>;
    /** The notices behind each figure, by field. */
    sources: Record<string, RecBind[]>;
  } | null;
  commitments: { investors: number; committed: number; contributed: number; unfunded: number; pendingCalls: number; sources: Record<string, RecBind[]> } | null;
  fx: {
    base: string;
    currencies: Array<{
      currency: string; applied: number | null; market: number | null; differencePct: number | null;
      exposureLocal: number | null; exposureBase: number | null; realized: number | null; unrealized: number | null;
      hedgeNotional: number | null; hedgedPct: number | null; hedgeMtm: number | null;
      /** Where each figure comes from, by field. */
      sources: Record<string, RecBind[]>;
    }>;
    heldWithoutRate: string[];
  } | null;
}

export type CashRuleKind =
  | 'EXACT'
  | 'DATE_DELAY'
  | 'DOLLAR_VARIANCE'
  | 'DATE_VARIANCE'
  | 'MULTI_POSITION'
  | 'MULTI'
  | 'MANUAL';

export type CashStatus = 'OPEN' | 'PROPOSED' | 'APPROVED';

export type AdjustmentSide = 'POSITION' | 'BANK';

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
}

export interface CashMatchRow {
  id: string;
  kind: CashRuleKind;
  ruleId: string | null;
  ruleName: string;
  bankTxnId: string;
  flowIds: string[];
  bankAmount: number;
  flowAmount: number;
  variance: number;
  confidence: number;
  status: 'PROPOSED' | 'APPROVED';
}

export interface CashFlowRow extends CashFlowFact {
  status: CashStatus;
  matchId: string | null;
  bankTxnId: string | null;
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
}

export interface CashRec extends CashRecInput {
  flows: CashFlowRow[];
  transactions: BankTxnRow[];
  matches: CashMatchRow[];
  summary: CashRecSummary;
}

/** explained: a break a person explained, which no longer blocks certification. */
export type BreakKind = 'break' | 'missing' | 'item' | 'gap' | 'explained' | 'finding';

/** Who has an entry now. gap: a figure or input not on file, which does not block. */
export type Lane = 'needs' | 'confirm' | 'waiting' | 'gap' | 'done';

export interface BreakEntry {
  kind: BreakKind;
  id: string;
  title: string;
  /** The first figure: what the statements or the administrator say. */
  reported: number | null;
  /** The second figure: what it is compared with. */
  expected: number | null;
  difference: number | null;
  /** Dollars, points for a mark, a count of records, or a percentage. */
  unit: 'USD' | 'POINTS' | 'COUNT' | 'PCT';
  /** What the figures are, and what usually explains a difference like this. */
  cause: string;
  /** What settles it. */
  action: string;
  /** Who does that. */
  owner: string;
  /** Whether it stands between the period and certification. */
  blocking: boolean;
  /** Dollars of NAV at stake: an item's NAV effect, or a break's difference. Zero for counts, shares and gaps. Entries are ordered by it. */
  exposure: number;
  /** What booking our figure would do to NAV, for an item. Null for breaks and gaps: their effect is known once settled. */
  navEffect: number | null;
  /** At or above the reconciliation's materiality. A break of a count or share is always material. */
  material: boolean;
  /** Where it stands against materiality, in words, for a list of open items. */
  standing?: string;
  /** The part of the NAV pack it is about, for a pack check or a missing part. */
  component?: PackComponentKey;
  /** Where the first figure comes from: the check's first side, or the item's administrator figure. */
  reportedSources: RecBind[];
  /** Where the second figure comes from. */
  expectedSources: RecBind[];
  /** The decision a person recorded: accept, adjust or query on an item, EXPLAIN on a break. Null while open. */
  decision?: string | null;
  /** The person's note with it: for an explained break, the explanation. */
  note?: string;
  /** What an agent suggests, with its write-up, for the person to record or decide otherwise. */
  suggestion?: RecSuggestion | null;
  /** The decision record id the decision and suggestion are kept under: the item's id, or check:<id> for a check. */
  decisionId?: string;
  lane: Lane;
  /** The open finding that names this entry's cause: it is worked under that finding. */
  group?: string | null;
  /** Held by a fix: it clears when our load is fixed and is not decided on its own. */
  held?: boolean;
  /** For a finding: the entries it covers that are still open. */
  covers?: string[];
}

export interface BreakSummary {
  fund: { id: string; code: string | null; name: string };
  periodEnd: string;
  periodLabel: string;
  comparedWith: string;
  spanMonths: number;
  /** One sentence: whether the period can be certified, and what stands in the way. */
  verdict: string;
  headline: string;
  /** The reconciliation's materiality in dollars, and the basis points of NAV it is from. */
  materiality: { threshold: number; bps: number; fromFund: boolean };
  /** The NAV change split into capital (contributions, distributions and other capital) and operations, the part that is performance. */
  nav: {
    reported: number | null; prior: number | null; proposed: number | null; changePct: number | null;
    capital: number | null; operations: number | null; operationsPct: number | null;
  };
  /** Reported NAV to what it would be with each material item booked at our figure. */
  bridge: { reported: number | null; steps: Array<{ id: string; title: string; effect: number }>; proposed: number | null; belowMateriality: number };
  counts: {
    breaks: number; missing: number; items: number; material: number; gaps: number; checks: number; ties: number; explained: number; suggested: number;
    findings: number; needs: number; confirm: number; waiting: number; verified: number;
  };
  agentReviewed: boolean;
  entries: BreakEntry[];
  /** Checks that tie, by name, so a reader sees what was covered. */
  tied: string[];
  /** The NAV pack, part by part: what is on file and where it stands. */
  pack: Array<{ key: PackComponentKey; label: string; status: PackStatus; detail: string; owner: string; required: boolean }>;
  markdown: string;
}

export type StageKey = 'pack' | 'agent' | 'review' | 'certify';

export type StageState = 'done' | 'open' | 'blocked' | 'waiting' | 'ready';

export interface StageDef {
  key: StageKey;
  label: string;
  /** The question the stage answers. */
  question: string;
  /** What the reconciler does in the stage. */
  guide: string;
  /** Who acts at the point. */
  who: 'Agent' | 'Controller' | 'Approver';
  /** The page's tabs that belong to the point, first one opens first. */
  tabs: string[];
}

export interface RecStage extends StageDef {
  number: number;
  state: StageState;
  /** Things left to settle in the stage: breaks, open review items, inputs not on file. */
  open: number;
  detail: string;
  /** Who has the point: the person the fund names, or the role. */
  owner: string;
  due: string;
  overdue: boolean;
}

export interface IncomeRow {
  id: string;
  name: string;
  averagePar: number | null;
  /** All-in cash rate and PIK rate for the period, as decimals. */
  rate: number | null;
  pikRate: number | null;
  kind: 'FIXED' | 'FLOATING' | null;
  /** The index level used for a floating rate, and where it came from. */
  index: number | null;
  indexFrom: 'CURVE' | 'FIXING' | 'IMPLIED' | 'NONE' | null;
  spread: number | null;
  dayCount: string | null;
  yearFraction: number | null;
  expectedCash: number | null;
  expectedPik: number | null;
  termsFrom: 'CONTRACT' | 'SECURITY' | 'BOOK' | 'ADMINISTRATOR' | null;
  /** Why the row earns nothing or could not be worked out. */
  note: string | null;
  sources: Record<'par' | 'rate' | 'expected', RecBind[]>;
}

export interface IncomeCheck {
  /** Positions were on file to work from. */
  present: boolean;
  rows: IncomeRow[];
  expectedCash: number;
  expectedPik: number;
  reportedCash: number | null;
  reportedPik: number | null;
  cashDifference: number | null;
  cashDifferencePct: number | null;
  pikDifference: number | null;
  pikDifferencePct: number | null;
  tolerancePct: number;
  /** Rows that could not be worked out: no par, or a floating rate with no index level. */
  incomplete: number;
  /** Positions with no coupon or terms at all, such as equity: not interest-bearing, and not counted. */
  notInterestBearing: number;
  /** The index level used for each index family with no curve, and how many of the administrator's rates it was implied from. */
  impliedIndex: Array<{ index: string; rate: number; from: number }>;
  /** What had to be assumed, in words, each once. */
  assumptions: string[];
  sources: { expectedCash: RecBind[]; expectedPik: RecBind[]; reportedCash: RecBind[]; reportedPik: RecBind[] };
}

export interface PriorCertification {
  id: string;
  version: number;
  periodEnd: string | null;
  knowledgeAt: string;
  certifiedAt: string;
}

export interface CloseNotes {
  notes: string;
  outcome: string;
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
  /** Where the close stands at each of the four sign-off points: pack in, agent review, controller review, certify. */
  stages: Array<Pick<RecStage, 'key' | 'number' | 'label' | 'state' | 'open' | 'detail' | 'owner' | 'due' | 'overdue'>>;
  point: StageKey;
  controller: string | null;
  approver: string | null;
  twoPerson: boolean;
  submittedBy: string | null;
  lanes: { needs: number; confirm: number; waiting: number; verified: number; findings: number };
  agentReviewed: boolean;
  /** Who has the close now. */
  holder: 'controller' | 'approver' | 'admin' | 'agent' | 'none';
  action: { label: string; tab: string };
  top: { title: string; exposure: number; kind: string } | null;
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
    needs: number; confirm: number; waiting: number; verified: number; findings: number; toSubmit: number; toCertify: number;
  };
  /** The signed-in person's email, and how many funds name them as controller or approver. */
  viewer: string | null;
  mine: number;
}

/** One fund's close as fundRecClose returns it: the reconciliation and its extras. */
export type FundRec = RecReview & {
  periods: string[];
  priorOpen: boolean;
  fundCode: string;
  /** Reconciliation notes kept on the close, and where the reconciliation stood when they were saved. */
  closeNotes?: CloseNotes | null;
  /** The prior period's certification this close compares against: the one in force at this read's knowledge. */
  priorCertification?: PriorCertification | null;
};

/** What fundRecClose returns: the close, and what the platform works out from it. */
export interface FundRecClose {
  rec: FundRec;
  /** The four sign-off points, in order, as the work queue reads them too. */
  stages: RecStage[];
  /** The stage the page opens on: the first with something to do. */
  current: StageKey;
  /** The stage that settles each statement check, by check id. */
  checkStages: Record<string, StageKey>;
  breaks: BreakSummary;
  /** The signed-in person's email, for the second-person rule. Absent when the close is read without a person. */
  viewer?: string | null;
}

/** fundRecBoard, with the stages every close runs through. */
export type FundRecBoardView = FundRecBoard & { process: Array<Pick<StageDef, 'key' | 'label' | 'question' | 'who'>> };

/** One review run of a pack on a fund: the workflow run the pack started. */
export interface PackRun {
  id: string;
  status: string;
  open: boolean;
  standing: string;
  step: string | null;
  fileId: string | null;
  fileName: string | null;
  periodEnd: string | null;
  startedAt: string;
  finishedAt: string | null;
  startedBy: 'page' | 'trigger';
}

/** What a pack submitted on this fund starts, and how the fund's review runs stand. */
export interface PackIntake {
  workflow: { id: string; name: string; shared: boolean } | null;
  problem: string | null;
  triggers: Array<{ name: string; entityNames: string[] }>;
  alsoTakeReports: string[];
  runs: PackRun[];
  running: boolean;
}

export interface SubmitPackResult {
  outcome: 'started' | 'existing' | 'trigger';
  runId: string | null;
  message: string;
  intake: PackIntake;
}
