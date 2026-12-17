/**
 * The operations book as the surface reads it, through the public GraphQL schema with the
 * user's As Of and Knowledge dates (operationsBook, packages/graphql/src/lib/operations-store.ts).
 * The types mirror what that query returns; the surface may not import the platform's code.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';

export interface OpsFund { id: string; code: string; name: string; parentId: string | null;
  /** The fund category it is listed under; a child fund carries its top parent's. Absent in a book read before categories were added. */
  groupKey?: string;
  structure: string | null; strategy: string | null; nav: number | null; recordedCash: number | null; cashBuffer: number | null; commitments: number | null; liquidityMin: number | null; unfundedBorrower: number | null; currency: string | null; callNoticeDays: number | null; lineNoticeDays: number | null;
  feeRatePct: number | null; feeBasis: string | null; feeStepDownDate: string | null; feeStepDownRatePct: number | null; feeStepDownBasis: string | null;
  expensePct: number | null; unfundedReservePct: number | null }
export interface OpsAccount { id: string; code: string; name: string; fundId: string; facilityId: string | null; bank: string; number: string; label: string; currency: string; purpose: string | null; restricted: boolean; ledger: number | null; available: number | null; balanceDate: string | null }
export interface OpsFacility {
  id: string; code: string; name: string; fundId: string | null; type: string | null; lender: string; commitment: number; drawn: number;
  reportedBorrowingBase: number | null; maturity: string; benchmark: string; spreadBps: number | null; unusedFeeBps: number | null;
  unusedFeeStepBps: number | null; unusedFeeStepPct: number | null; minUtilizationPct: number | null; rampEnd: string;
  reinvestmentEnd: string; cureDays: number | null; reportDays: number | null;
  schedule: { flLarge: number | null; flMid: number | null; flSmall: number | null; lastOut: number | null; recurring: number | null; secondLien: number | null };
  minEbitda: number | null; maxSeniorLeverage: number | null; maxTotalLeverage: number | null;
}
export interface OpsPosition {
  id: string; code: string; name: string; fundId: string; facilityId: string | null; trancheId: string | null; securityId: string | null; issuerId: string | null;
  issuer: string; industry: string | null; country: string | null; loanType: string | null; lien: string | null; strategy: string | null; currency: string | null;
  par: number | null; price: number | null; marketValue: number | null; cost: number | null; unfunded: number | null;
  assignedValue: number | null; advanceRate: number | null; ebitda: number | null; seniorLeverage: number | null; totalLeverage: number | null;
  nonAccrual: boolean; revaluation: string; recurring: boolean; covLite: boolean; fixedRate: boolean; revolver: boolean; delayedDraw: boolean;
  spreadBps: number | null; maturity: string; coupon: string | null;
}
export interface OpsActivity { id: string; name: string; fundId: string; kind: string; status: string; date: string; amount: number; outstanding: number | null }
export interface OpsForecastQuarter { id: string; fundId: string; quarterEnd: string; interest: number; repayments: number; calls: number; fundings: number; distributions: number; fees: number; paydown: number }
export interface OpsFunding { id: string; name: string; fundId: string; dealId: string | null; dealName: string; dealStage: string | null; closeDate: string; status: string; cash: number; line: number; call: number; callNotice: string; lineNotice: string }
export interface OpsDraw { id: string; name: string; dealId: string | null; dealName: string; date: string; amount: number; status: string; purpose: string; shares: Array<{ fundId: string; share: number }> }
export interface OpsFacilityMove { id: string; name: string; facilityId: string; date: string; kind: string; amount: number; status: string; purpose: string }
export interface OpsCertificate { id: string; name: string; facilityId: string; periodEnd: string; due: string; submitted: string; status: string; borrowingBase: number | null; drawn: number | null; collateralValue: number | null }
export interface OpsAffiliation { id: string; name: string; upperId: string; lowerId: string; type: string | null; allowsContribution: boolean; allowsDistribution: boolean; allowsReturnOfCapital: boolean }
export interface OpsTransfer { id: string; name: string; fromId: string; toId: string; affiliationId: string | null; kind: string; amount: number; date: string; status: string; reason: string }
export interface OpsPayment { id: string; name: string; accountId: string; reference: string; kind: string; amount: number; currency: string; date: string; cutoff: string; status: string; statusAt: string; beneficiary: string; failure: string; source: { kind: string; id: string; name: string } | null }
export interface OpsCashRec { fundId: string; periodEnd: string; matched: number; proposed: number; approved: number; openFlows: number; openFlowAmount: number; openTxns: number; openTxnAmount: number; residual: number; tied: boolean; error: string | null;
  /** The oldest open item, how many open items are dated before agedCutoff and their size, and the newest bank transaction. Absent in a book read before they were added. */
  oldestOpen?: string | null; agedCutoff?: string; aged?: number; agedAmount?: number; lastBankDate?: string | null }
/**
 * One fund's share of a deal as the deal page saved it (its proposal positions, added up). confirmed is
 * the deal at a stage whose allocation is booked; atClose is funded at close, unfunded is left undrawn.
 */
export interface OpsAllocation { dealId: string; dealName: string; dealStage: string | null; closeDate: string; confirmed: boolean; fundId: string; atClose: number; unfunded: number; proposals: string[] }
/** An investor's commitment to a fund. */
export interface OpsCommitment { id: string; name: string; fundId: string; investorId: string | null; investor: string; amount: number; status: string; pastDue: number; date: string }
export interface OpsTest {
  facilityId: string; resultId: string; ruleId: string; ruleCode: string; ruleName: string; description: string; test: string; groupLabel: string; valueFormat: string | null;
  unit: string | null; direction: string | null; group: string | null; rank: number | null;
  numerator: number | null; denominator: number | null; computed: number | null; soft: number | null; hard: number | null; status: string;
  terms: Array<{ side: string; label: string; value: number | null; sign: number }>; evaluatedAt: string;
  /** The records behind each measure line, as the engine counted them (borrowing base only). */
  lines: Array<{ side: string; order: number; label: string; entityId: string; amount: number | null }> | null;
}
export interface OpsFacilityRule { id: string; code: string; name: string; test: string }

/** What the records imply will move cash over twelve months (packages/graphql/src/lib/operations-projection.ts). */
export type ProjectedKind =
  | 'INTEREST' | 'FEE_INCOME' | 'AMORTIZATION' | 'MATURITY' | 'PREPAYMENT'
  | 'FACILITY_INTEREST' | 'FACILITY_FEE' | 'FACILITY_MATURITY'
  | 'MANAGEMENT_FEE' | 'FUND_EXPENSES'
  | 'DIVIDEND' | 'EQUITY_DISTRIBUTION' | 'EQUITY_EXIT' | 'EQUITY_CALL' | 'EXPECTED_IN' | 'EXPECTED_OUT';
export interface ProjectedFlow { fundId: string; sourceId: string; date: string; kind: ProjectedKind; amount: number; balance: number; rate: number | null; years: number | null; enteredId?: string }
export interface OpsProjection {
  horizonEnd: string;
  flows: ProjectedFlow[];
  projectedFunds: string[];
  feeFunds: string[];
  positions: { projected: number; projectedPar: number; skipped: Array<{ id: string; fundId: string; par: number; reason: string }> };
  /** Positions with no schedule: expected flows entered, dividends filled from yield, those with nothing to expect from, and entered flows now overdue. Absent in a book read before it was added. */
  equity?: { entered: number; fromTerms: number; nothingExpected: Array<{ id: string; fundId: string; value: number }>; overdue: Array<{ id: string; positionId: string; fundId: string; date: string; kind: ProjectedKind; amount: number }> };
  indexes: Array<{ index: string; rate: number; from: number }>;
  assumptions: string[];
  gaps: { noFeeRate: string[]; noExpenseRatio: string[]; noFacilitySpread: string[] };
}

export interface OperationsBook {
  asOfDate: string;
  knowledgeDate: string;
  funds: OpsFund[];
  /** The fund categories in use, in list order (the Funds list's groups). Absent in a book read before they were added. */
  fundGroups?: Array<{ key: string; label: string }>;
  accounts: OpsAccount[];
  facilities: OpsFacility[];
  positions: OpsPosition[];
  activities: OpsActivity[];
  forecast: OpsForecastQuarter[];
  fundings: OpsFunding[];
  draws: OpsDraw[];
  facilityMoves: OpsFacilityMove[];
  certificates: OpsCertificate[];
  affiliations: OpsAffiliation[];
  transfers: OpsTransfer[];
  payments: OpsPayment[];
  /** Absent in a book read before allocations were added. */
  allocations?: OpsAllocation[];
  /** Absent in a book read before commitments were added. */
  commitments?: OpsCommitment[];
  cashRec: OpsCashRec[];
  facilityRules: OpsFacilityRule[];
  tests: OpsTest[];
  /** Facilities the rules score (asset-based) that have no stored result for the As Of date. */
  unscoredFacilityIds: string[];
  /** Absent in a book read before projections were added. */
  projection?: OpsProjection;
  /** The Moody's industry list, code to registered name. Absent in a book read before it was added. */
  industryLabels?: Record<string, string>;
}


const BOOK = `query OperationsBook($asOfDate: Date, $knowledgeDate: DateTime) {
  operationsBook(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;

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

export async function loadBook(host: SurfaceHost): Promise<{ book: OperationsBook | null; error: string | null }> {
  const r = await host.query<{ operationsBook: OperationsBook }>(BOOK, { asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) return { book: null, error: r.error.message };
  return { book: r.data?.operationsBook ?? null, error: r.data?.operationsBook ? null : 'Nothing came back.' };
}

const EVALUATE = `mutation ScoreFacilityRule($input: EvaluateComplianceRuleInput!) {
  evaluateComplianceRule(input: $input) { run { id runStatus errorMessage } errors { message } }
}`;

/**
 * Score the facility rules for the facilities with nothing stored at the As Of date, one rule at a
 * time, as the deal's Borrowing base tab does. The compliance engine stores the results; the book
 * is then read again.
 */
export async function scoreFacilities(host: SurfaceHost, book: OperationsBook, facilityIds: string[]): Promise<string | null> {
  for (const facilityId of facilityIds) {
    for (const rule of book.facilityRules) {
      const r = await host.mutate<{ evaluateComplianceRule: { run: { errorMessage: string | null } | null; errors: Array<{ message: string }> } }>(
        EVALUATE, { input: { ruleCode: rule.code, asOfDate: book.asOfDate, entityId: facilityId } });
      const failed = r.error?.message || r.data?.evaluateComplianceRule.errors[0]?.message || r.data?.evaluateComplianceRule.run?.errorMessage;
      if (failed) return `${rule.name}: ${failed}`;
    }
  }
  return null;
}
