/**
 * Loads the operations book for `operationsBook`: every fact the Operations hub shows, across
 * every fund the caller can read, at the caller's As Of and Knowledge dates.
 *
 * Nothing is worked out here beyond reading and linking. The hub's figures (free cash, the
 * weekly cash ladder, availability, readiness) are worked out by the surface's own view module
 * (surfaces/operations/src/lib/view.ts), which the page and read_surface both run on this book.
 * Facility tests come from the compliance engine: the stored results of the facility's rules
 * (rule family FACILITY) for the As Of date. Cash reconciliation comes from loadCashRec, the
 * same reader the fund reconciliation's Cash reconciliation tab uses.
 *
 * Reads go through the shared helpers (links, valuesFor, loadEntities), never the attribute
 * tables directly.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, flag, knowledgeInstant, links, loadEntities, loadEntitiesOfDomain, loadEntityStates, numeric, read, text, valuesFor, type Def, type EntityRow, type ValueRow } from './fund-surface';
import { defsFor } from './performance-store';
import { loadCashRec } from './cash-rec-store';
import { loadSecurityTermRecords } from './cashflow-engine-store';
import { hasNoSchedule, projectOperations, type ExpectedFlow, type OperationsProjection } from './operations-projection';
import { industryLabels } from './industry';
import { isBookedStage, isDealProposalScenario } from './deal-bookings';
import { loadFundGroups, orderedFundGroups } from './fund-summaries';
import type { CatalogHandoff } from './surface-composition/resolve';

const REL = {
  fundParent: 'FUND_PARENT',
  fundAccount: 'FUND_BANK_ACCOUNT',
  facilityFund: 'FACILITY_FUND',
  facilityAccount: 'FACILITY_BANK_ACCOUNT',
  positionFund: 'POSITION_FUND',
  positionSecurity: 'POSITION_SECURITY',
  securityIssuer: 'SECURITY_ISSUER',
  positionPledged: 'POSITION_PLEDGED_FACILITY',
  positionTranche: 'POSITION_TRANCHE',
  activityFund: 'ACTIVITY_FUND',
  forecastFund: 'FORECAST_FUND',
  fundingFund: 'FUNDING_FUND',
  fundingDeal: 'FUNDING_DEAL',
  drawDeal: 'DRAW_DEAL',
  drawTranche: 'DRAW_TRANCHE',
  facilityMove: 'FACDRAW_FACILITY',
  certificate: 'BBCERT_FACILITY',
  affilUpper: 'AFFIL_UPPER_FUND',
  affilLower: 'AFFIL_LOWER_FUND',
  xferFrom: 'XFER_FROM_FUND',
  xferTo: 'XFER_TO_FUND',
  xferAffil: 'XFER_AFFILIATION',
  paymentAccount: 'PAYMENT_ACCOUNT',
  trancheDeal: 'TRANCHE_DEAL',
  commitmentFund: 'COMMITMENT_FUND',
  commitmentInvestor: 'COMMITMENT_INVESTOR',
} as const;

/** What each payment can be for, and the record type on the other end. */
const PAYMENT_SOURCES = [
  { code: 'PAYMENT_FUNDING_PLAN', kind: 'FUNDING' },
  { code: 'PAYMENT_EXPECTED_DRAW', kind: 'DRAW' },
  { code: 'PAYMENT_FACILITY_DRAW', kind: 'FACILITY_MOVE' },
  { code: 'PAYMENT_ACTIVITY', kind: 'ACTIVITY' },
  { code: 'PAYMENT_TRANSFER', kind: 'TRANSFER' },
] as const;

/** A cash flow on a position that has not happened yet (accounting/store.ts leaves the same statuses out of the books). */
const EXPECTED_STATUSES = new Set(['EXPECTED', 'PROJECTED', 'SCHEDULED', 'FORECAST', 'PENDING']);
const FLOW_CODES = ['PAYMENT_STATUS', 'CASHFLOW_DATE', 'CASHFLOW_TYPE', 'AMOUNT'] as const;

const CODES = [
  'DIVIDEND_YIELD',
  // funds
  'NAV', 'FUND_CASH_BALANCE', 'FUND_MIN_CASH_BUFFER', 'FUND_STRUCTURE', 'FUND_STRATEGY', 'FUND_TOTAL_COMMITMENTS', 'FUND_LIQUIDITY_COVERAGE_MIN',
  'FUND_UNFUNDED_BORROWER_COMMITMENTS', 'NAV_CURRENCY', 'FUND_CALL_NOTICE_DAYS', 'FUND_LINE_NOTICE_DAYS',
  'FUND_MGMT_FEE_RATE_PCT', 'FUND_MGMT_FEE_PCT', 'FUND_MGMT_FEE_BASIS', 'FUND_MGMT_FEE_STEPDOWN_DATE', 'FUND_MGMT_FEE_STEPDOWN_RATE_PCT',
  'FUND_MGMT_FEE_STEPDOWN_BASIS', 'FUND_EXPENSE_PCT', 'FUND_UNFUNDED_RESERVE_PCT',
  // accounts
  'BANK_NAME', 'BANK_ACCOUNT_NUMBER', 'BANK_ACCOUNT_LABEL', 'BANK_CURRENCY', 'BANK_ACCOUNT_PURPOSE', 'BANK_IS_RESTRICTED',
  'BANK_LEDGER_BALANCE', 'BANK_AVAILABLE_BALANCE', 'BANK_BALANCE_DATE',
  // facilities
  'FACILITY_TYPE', 'FACILITY_LENDER', 'FACILITY_COMMITMENT', 'FACILITY_DRAWN', 'FACILITY_BORROWING_BASE', 'FACILITY_MATURITY',
  'FACILITY_BENCHMARK', 'FACILITY_SPREAD_BPS', 'FACILITY_UNUSED_FEE_BPS', 'FACILITY_UNUSED_FEE_STEP_BPS', 'FACILITY_UNUSED_FEE_STEP_PCT',
  'FACILITY_MIN_UTILIZATION_PCT', 'FACILITY_RAMP_END', 'FACILITY_REINVESTMENT_END', 'FACILITY_CURE_DAYS', 'FACILITY_REPORT_DAYS',
  'FACILITY_ADV_RATE_FL_LARGE', 'FACILITY_ADV_RATE_FL_MID', 'FACILITY_ADV_RATE_FL_SMALL', 'FACILITY_ADV_RATE_LAST_OUT',
  'FACILITY_ADV_RATE_RECURRING', 'FACILITY_ADV_RATE_SECOND_LIEN', 'FACILITY_MIN_OBLIGOR_EBITDA', 'FACILITY_MAX_SENIOR_LEVERAGE',
  'FACILITY_MAX_TOTAL_LEVERAGE',
  // positions, securities, issuers
  'FUNDED_PAR_AMOUNT', 'FAIR_MARKET_PRICE', 'MARKET_VALUE', 'POSITION_COST', 'UNFUNDED_COMMITMENT_AMOUNT', 'IS_NON_ACCRUAL',
  'POSITION_IS_HYPOTHETICAL', 'POSITION_ASSIGNED_VALUE', 'POSITION_ADVANCE_RATE', 'COLLATERAL_EBITDA', 'COLLATERAL_SENIOR_LEVERAGE',
  'COLLATERAL_TOTAL_LEVERAGE', 'POSITION_REVALUATION_EVENT', 'POSITION_CURRENCY', 'POSITION_STRATEGY',
  'CLO_LOAN_TYPE', 'LIEN_PRIORITY', 'DENOMINATION_CURRENCY', 'IS_RECURRING_REVENUE', 'IS_COV_LITE', 'IS_FIXED_RATE', 'IS_REVOLVER',
  'IS_DELAYED_DRAW', 'SPREAD_BPS', 'MATURITY_DATE', 'POSITION_COUPON',
  'ISSUER_LEGAL_NAME', 'MOODYS_INDUSTRY_CODE', 'COUNTRY_OF_DOMICILE',
  // capital activity and forecast
  'ACTIVITY_KIND', 'ACTIVITY_STATUS', 'ACTIVITY_DATE', 'ACTIVITY_AMOUNT', 'ACTIVITY_OUTSTANDING',
  'FORECAST_QUARTER_END', 'FORECAST_INTEREST', 'FORECAST_REPAYMENTS', 'FORECAST_CAPITAL_CALLS', 'FORECAST_NEW_FUNDINGS',
  'FORECAST_DISTRIBUTIONS', 'FORECAST_FEES', 'FORECAST_FACILITY_PAYDOWN',
  // deal fundings and delayed draws
  'FUNDING_STATUS', 'FUNDING_CASH_AMOUNT', 'FUNDING_LINE_AMOUNT', 'FUNDING_CALL_AMOUNT', 'FUNDING_CALL_NOTICE_DATE', 'FUNDING_LINE_NOTICE_DATE',
  'DEAL_TARGET_CLOSE_DATE', 'DEAL_STAGE', 'DRAW_DATE', 'DRAW_AMOUNT', 'DRAW_STATUS', 'DRAW_PURPOSE',
  // facility movements, certificates, affiliations, transfers, payments
  'FACDRAW_DATE', 'FACDRAW_KIND', 'FACDRAW_AMOUNT', 'FACDRAW_STATUS', 'FACDRAW_PURPOSE',
  'BBCERT_PERIOD_END', 'BBCERT_DUE_DATE', 'BBCERT_SUBMITTED_DATE', 'BBCERT_STATUS', 'BBCERT_BORROWING_BASE', 'BBCERT_DRAWN', 'BBCERT_COLLATERAL_VALUE',
  'AFFIL_TYPE', 'AFFIL_ALLOWS_CONTRIBUTION', 'AFFIL_ALLOWS_DISTRIBUTION', 'AFFIL_ALLOWS_RETURN_OF_CAPITAL',
  'XFER_KIND', 'XFER_AMOUNT', 'XFER_VALUE_DATE', 'XFER_STATUS', 'XFER_REASON',
  'PAYMENT_REFERENCE', 'PAYMENT_KIND', 'PAYMENT_AMOUNT', 'PAYMENT_CURRENCY', 'PAYMENT_VALUE_DATE', 'PAYMENT_CUTOFF', 'PAYMENT_BANK_STATUS',
  'PAYMENT_STATUS_AT', 'PAYMENT_BENEFICIARY', 'PAYMENT_FAILURE_REASON',
  // deal allocations (the deal page's proposal positions) and investor commitments
  'POSITION_SCENARIO_CODE', 'POSITION_ALLOCATION_ROLE', 'TRANCHE_IS_UNFUNDED',
  'COMMITMENT_AMOUNT', 'COMMITMENT_STATUS', 'COMMITMENT_PAST_DUE', 'COMMITMENT_DATE',
] as const;

export interface OpsFund { id: string; code: string; name: string; parentId: string | null;
  /** The fund category it is listed under (the Funds list's groups); a child fund carries its top parent's. */
  groupKey: string;
  structure: string | null; strategy: string | null; nav: number | null; recordedCash: number | null; cashBuffer: number | null; commitments: number | null; liquidityMin: number | null; unfundedBorrower: number | null; currency: string | null; callNoticeDays: number | null; lineNoticeDays: number | null;
  /** Management fee and expense terms (the fee rate, its basis and step-down), and the share of unfunded borrower commitments held in reserve. */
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
  spreadBps: number | null; maturity: string; coupon: string | null; dividendYieldPct: number | null;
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
  /** The oldest item still open (cash flow or bank transaction), the open items dated before agedCutoff and their size, and the newest bank transaction (recAgeing). */
  oldestOpen: string | null; agedCutoff: string; aged: number; agedAmount: number; lastBankDate: string | null }
export interface OpsTest {
  facilityId: string; resultId: string; ruleId: string; ruleCode: string; ruleName: string; description: string; test: string; groupLabel: string; valueFormat: string | null;
  unit: string | null; direction: string | null; group: string | null; rank: number | null;
  numerator: number | null; denominator: number | null; computed: number | null; soft: number | null; hard: number | null; status: string;
  terms: Array<{ side: string; label: string; value: number | null; sign: number }>; evaluatedAt: string;
  /** The records behind each measure line, as the engine counted them (the borrowing base and the rate schedule tests). */
  lines: Array<{ side: string; order: number; label: string; entityId: string; amount: number | null }> | null;
}
export interface OpsFacilityRule { id: string; code: string; name: string; test: string }
/**
 * One fund's share of a deal as the deal page saved it (a proposal position per fund and tranche,
 * added up per fund). confirmed is the deal at a stage whose allocation is booked (deal-bookings.ts).
 * atClose is the part funded at close; unfunded is the commitment left undrawn (revolvers, delayed draws).
 */
export interface OpsAllocation { dealId: string; dealName: string; dealStage: string | null; closeDate: string; confirmed: boolean; fundId: string; atClose: number; unfunded: number; proposals: string[] }
/** An investor's commitment to a fund (INVESTOR_COMMITMENT). */
export interface OpsCommitment { id: string; name: string; fundId: string; investorId: string | null; investor: string; amount: number; status: string; pastDue: number; date: string }

export interface OperationsBook {
  asOfDate: string;
  knowledgeDate: string;
  funds: OpsFund[];
  /** The fund categories in use, in list order (the same groups and order as the Funds list). */
  fundGroups: Array<{ key: string; label: string }>;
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
  allocations: OpsAllocation[];
  commitments: OpsCommitment[];
  cashRec: OpsCashRec[];
  facilityRules: OpsFacilityRule[];
  tests: OpsTest[];
  /** Facilities the rules score (asset-based) that have no stored result for the As Of date. */
  unscoredFacilityIds: string[];
  /** Twelve months of interest, fees, principal and costs the records imply (operations-projection.ts). */
  projection: OperationsProjection;
  /** The Moody's industry list, code to registered name: an industry is shown by its name, never its code. */
  industryLabels: Record<string, string>;
}

type Pair = { from: string; to: string };
const parents = (rows: Array<{ parent_entity_id: string; child_entity_id: string }>): Pair[] => rows.map((row) => ({ from: row.child_entity_id, to: row.parent_entity_id }));
const children = (rows: Array<{ parent_entity_id: string; child_entity_id: string }>): Pair[] => rows.map((row) => ({ from: row.parent_entity_id, to: row.child_entity_id }));
const firstOf = (pairs: Pair[]) => { const map = new Map<string, string>(); for (const p of pairs) if (!map.has(p.from)) map.set(p.from, p.to); return map; };
const uniq = (ids: Array<string | null | undefined>) => [...new Set(ids.filter((id): id is string => Boolean(id)))];

class Facts {
  constructor(private defs: Map<string, Def>, private values: Map<string, ValueRow>) {}
  n(id: string | null | undefined, code: string): number | null { return id ? numeric(read(this.values, id, this.defs.get(code))) : null; }
  t(id: string | null | undefined, code: string): string { return id ? text(read(this.values, id, this.defs.get(code))).trim() : ''; }
  b(id: string | null | undefined, code: string): boolean { return id ? flag(read(this.values, id, this.defs.get(code))) : false; }
  s(id: string | null | undefined, code: string): string | null { return this.t(id, code) || null; }
}

/**
 * The expected cash flows entered on positions with no schedule: cash flow records on the position
 * (POSITION_CASHFLOW) still marked Expected. Only these positions are read, so a loan's long history of
 * receipts is never loaded here.
 */
async function loadExpectedFlows(supabase: SupabaseClient, positionIds: string[], asOf: string, knowledge: string): Promise<ExpectedFlow[]> {
  if (!positionIds.length) return [];
  const rels = await links(supabase, 'POSITION_CASHFLOW', 'parent_entity_id', positionIds, asOf, knowledge);
  const flowIds = uniq(rels.map((row) => row.child_entity_id));
  if (!flowIds.length) return [];
  const [states, defs] = await Promise.all([loadEntityStates(supabase, flowIds), defsFor(supabase, [...FLOW_CODES])]);
  const live = states.filter((row) => row.is_active !== false).map((row) => row.id);
  const f = new Facts(defs, await valuesFor(supabase, live, defs, asOf, knowledge, { concurrency: 4 }));
  const positionOf = new Map(rels.map((row) => [row.child_entity_id, row.parent_entity_id]));
  return live
    .filter((id) => EXPECTED_STATUSES.has(f.t(id, 'PAYMENT_STATUS').toUpperCase()))
    .map((id) => ({ id, positionId: positionOf.get(id)!, date: f.t(id, 'CASHFLOW_DATE').slice(0, 10), type: f.t(id, 'CASHFLOW_TYPE'), amount: f.n(id, 'AMOUNT') ?? 0 }));
}

/** The last day of the twelfth calendar month from the As Of date's month, as the Cash ladder's monthly view ends. */
export function twelveMonthsFrom(asOf: string): string {
  return new Date(Date.UTC(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)) - 1 + 12, 0)).toISOString().slice(0, 10);
}

export async function loadOperationsBook(
  supabase: SupabaseClient,
  /** `handoffs` are the fund surface's, which group a fund with no Structure (a CLO fund); may be a promise so they are read alongside the funds. */
  args: { asOfDate?: string | null; knowledgeDate?: string | null; fundIds?: string[] | null; handoffs?: readonly CatalogHandoff[] | Promise<readonly CatalogHandoff[]> },
): Promise<OperationsBook> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const tie = [asOf, knowledge] as const;

  // Every fund the caller can read, or the ones asked for.
  const fundRows: EntityRow[] = args.fundIds?.length ? await loadEntities(supabase, args.fundIds) : await loadEntitiesOfDomain(supabase, 'FUND');
  const fundIds = fundRows.map((row) => row.id);

  // One hop out from the funds: their parents, accounts, facilities, positions and fund-level records.
  const [parentRels, accountRels, facilityRels, positionRels, activityRels, forecastRels, fundingRels, upperRels, lowerRels, fromRels, toRels, commitmentRels] = await Promise.all([
    links(supabase, REL.fundParent, 'child_entity_id', fundIds, ...tie),
    links(supabase, REL.fundAccount, 'parent_entity_id', fundIds, ...tie),
    links(supabase, REL.facilityFund, 'child_entity_id', fundIds, ...tie),
    links(supabase, REL.positionFund, 'child_entity_id', fundIds, ...tie),
    links(supabase, REL.activityFund, 'child_entity_id', fundIds, ...tie),
    links(supabase, REL.forecastFund, 'child_entity_id', fundIds, ...tie),
    links(supabase, REL.fundingFund, 'child_entity_id', fundIds, ...tie),
    links(supabase, REL.affilUpper, 'child_entity_id', fundIds, ...tie),
    links(supabase, REL.affilLower, 'child_entity_id', fundIds, ...tie),
    links(supabase, REL.xferFrom, 'child_entity_id', fundIds, ...tie),
    links(supabase, REL.xferTo, 'child_entity_id', fundIds, ...tie),
    links(supabase, REL.commitmentFund, 'child_entity_id', fundIds, ...tie),
  ]);
  const parentOf = firstOf(parents(parentRels));
  const accountFund = firstOf(parents(accountRels));
  const facilityFund = firstOf(children(facilityRels));
  const positionFund = firstOf(children(positionRels));
  const activityFund = firstOf(children(activityRels));
  const forecastFund = firstOf(children(forecastRels));
  const fundingFund = firstOf(children(fundingRels));
  const accountIds = uniq(accountRels.map((row) => row.child_entity_id));
  const facilityIds = uniq(facilityRels.map((row) => row.parent_entity_id));
  const positionIds = uniq(positionRels.map((row) => row.parent_entity_id));
  const activityIds = uniq(activityRels.map((row) => row.parent_entity_id));
  const forecastIds = uniq(forecastRels.map((row) => row.parent_entity_id));
  const fundingIds = uniq(fundingRels.map((row) => row.parent_entity_id));
  const affiliationIds = uniq([...upperRels, ...lowerRels].map((row) => row.parent_entity_id));
  const transferIds = uniq([...fromRels, ...toRels].map((row) => row.parent_entity_id));
  const commitmentFund = firstOf(children(commitmentRels));
  const commitmentIds = uniq(commitmentRels.map((row) => row.parent_entity_id));

  // The next hop: what hangs off positions, facilities, accounts, fundings, affiliations and transfers.
  const [securityRels, pledgeRels, trancheRels, facilityAccountRels, moveRels, certRels, fundingDealRels, upperAll, lowerAll, fromAll, toAll, affilOfXfer, paymentRels, investorRels] = await Promise.all([
    links(supabase, REL.positionSecurity, 'parent_entity_id', positionIds, ...tie),
    links(supabase, REL.positionPledged, 'parent_entity_id', positionIds, ...tie),
    links(supabase, REL.positionTranche, 'parent_entity_id', positionIds, ...tie),
    links(supabase, REL.facilityAccount, 'child_entity_id', facilityIds, ...tie),
    links(supabase, REL.facilityMove, 'child_entity_id', facilityIds, ...tie),
    links(supabase, REL.certificate, 'child_entity_id', facilityIds, ...tie),
    links(supabase, REL.fundingDeal, 'parent_entity_id', fundingIds, ...tie),
    links(supabase, REL.affilUpper, 'parent_entity_id', affiliationIds, ...tie),
    links(supabase, REL.affilLower, 'parent_entity_id', affiliationIds, ...tie),
    links(supabase, REL.xferFrom, 'parent_entity_id', transferIds, ...tie),
    links(supabase, REL.xferTo, 'parent_entity_id', transferIds, ...tie),
    links(supabase, REL.xferAffil, 'parent_entity_id', transferIds, ...tie),
    links(supabase, REL.paymentAccount, 'child_entity_id', accountIds, ...tie),
    links(supabase, REL.commitmentInvestor, 'parent_entity_id', commitmentIds, ...tie),
  ]);
  const investorOf = firstOf(children(investorRels));
  const securityOf = firstOf(children(securityRels));
  const pledgedTo = firstOf(children(pledgeRels));
  const trancheOf = firstOf(children(trancheRels));
  const facilityOfAccount = firstOf(children(facilityAccountRels));
  const securityIds = uniq(securityRels.map((row) => row.child_entity_id));
  const trancheIds = uniq(trancheRels.map((row) => row.child_entity_id));
  const moveIds = uniq(moveRels.map((row) => row.parent_entity_id));
  const certIds = uniq(certRels.map((row) => row.parent_entity_id));
  const dealOfFunding = firstOf(children(fundingDealRels));
  const paymentIds = uniq(paymentRels.map((row) => row.parent_entity_id));
  const accountOfPayment = firstOf(children(paymentRels));

  const [issuerRels, drawRels, paymentSourceRels, trancheDealRels] = await Promise.all([
    links(supabase, REL.securityIssuer, 'parent_entity_id', securityIds, ...tie),
    links(supabase, REL.drawTranche, 'child_entity_id', trancheIds, ...tie),
    Promise.all(PAYMENT_SOURCES.map(async (source) => ({ source, rows: await links(supabase, source.code, 'parent_entity_id', paymentIds, ...tie) }))),
    links(supabase, REL.trancheDeal, 'parent_entity_id', trancheIds, ...tie),
  ]);
  const dealOfTranche = firstOf(children(trancheDealRels));
  const issuerOf = firstOf(children(issuerRels));
  const issuerIds = uniq(issuerRels.map((row) => row.child_entity_id));
  const drawIds = uniq(drawRels.map((row) => row.parent_entity_id));
  const trancheOfDraw = firstOf(children(drawRels));
  const drawDealRels = await links(supabase, REL.drawDeal, 'parent_entity_id', drawIds, ...tie);
  const dealOfDraw = firstOf(children(drawDealRels));
  const dealIds = uniq([...dealOfFunding.values(), ...dealOfDraw.values(), ...dealOfTranche.values()]);
  const sourceOfPayment = new Map<string, { kind: string; id: string }>();
  for (const { source, rows } of paymentSourceRels) for (const row of rows) if (!sourceOfPayment.has(row.parent_entity_id)) sourceOfPayment.set(row.parent_entity_id, { kind: source.kind, id: row.child_entity_id });

  const recordIds = uniq([
    ...fundIds, ...accountIds, ...facilityIds, ...positionIds, ...securityIds, ...issuerIds, ...activityIds, ...forecastIds,
    ...fundingIds, ...dealIds, ...drawIds, ...moveIds, ...certIds, ...affiliationIds, ...transferIds, ...paymentIds, ...trancheIds,
    ...commitmentIds, ...investorOf.values(),
    ...[...sourceOfPayment.values()].map((s) => s.id),
  ]);
  const [rows, defs] = await Promise.all([loadEntities(supabase, recordIds), defsFor(supabase, [...CODES])]);
  const named = new Map(rows.map((row) => [row.id, row]));
  const name = (id: string | null | undefined, fallback = '') => (id ? named.get(id)?.entity_name ?? fallback : fallback);
  const code = (id: string) => named.get(id)?.entity_code ?? '';
  const values = await valuesFor(supabase, recordIds, defs, asOf, knowledge, { concurrency: 4 });
  const f = new Facts(defs, values);

  const groupOf = await loadFundGroups(supabase, { fundIds, structureOf: (id) => f.t(id, 'FUND_STRUCTURE'), parentOf, handoffs: args.handoffs, asOf, knowledge });
  const fundGroups = orderedFundGroups(groupOf).map((g) => ({ key: g.groupKey, label: g.groupLabel }));

  const funds: OpsFund[] = fundRows.map((row) => ({
    id: row.id, code: row.entity_code, name: row.entity_name, parentId: parentOf.get(row.id) ?? null,
    groupKey: groupOf.get(row.id)?.groupKey ?? 'NONE',
    structure: f.s(row.id, 'FUND_STRUCTURE'), strategy: f.s(row.id, 'FUND_STRATEGY'), nav: f.n(row.id, 'NAV'),
    recordedCash: f.n(row.id, 'FUND_CASH_BALANCE'), cashBuffer: f.n(row.id, 'FUND_MIN_CASH_BUFFER'),
    commitments: f.n(row.id, 'FUND_TOTAL_COMMITMENTS'), liquidityMin: f.n(row.id, 'FUND_LIQUIDITY_COVERAGE_MIN'),
    unfundedBorrower: f.n(row.id, 'FUND_UNFUNDED_BORROWER_COMMITMENTS'), currency: f.s(row.id, 'NAV_CURRENCY'),
    callNoticeDays: f.n(row.id, 'FUND_CALL_NOTICE_DAYS'), lineNoticeDays: f.n(row.id, 'FUND_LINE_NOTICE_DAYS'),
    feeRatePct: f.n(row.id, 'FUND_MGMT_FEE_RATE_PCT') ?? f.n(row.id, 'FUND_MGMT_FEE_PCT'), feeBasis: f.s(row.id, 'FUND_MGMT_FEE_BASIS'),
    feeStepDownDate: f.s(row.id, 'FUND_MGMT_FEE_STEPDOWN_DATE'), feeStepDownRatePct: f.n(row.id, 'FUND_MGMT_FEE_STEPDOWN_RATE_PCT'),
    feeStepDownBasis: f.s(row.id, 'FUND_MGMT_FEE_STEPDOWN_BASIS'), expensePct: f.n(row.id, 'FUND_EXPENSE_PCT'), unfundedReservePct: f.n(row.id, 'FUND_UNFUNDED_RESERVE_PCT'),
  })).sort((a, b) => a.name.localeCompare(b.name));

  const accounts: OpsAccount[] = accountIds.map((id) => ({
    id, code: code(id), name: name(id, 'Bank account'), fundId: accountFund.get(id) ?? '', facilityId: facilityOfAccount.get(id) ?? null,
    bank: f.t(id, 'BANK_NAME'), number: f.t(id, 'BANK_ACCOUNT_NUMBER'), label: f.t(id, 'BANK_ACCOUNT_LABEL'),
    currency: f.t(id, 'BANK_CURRENCY') || 'USD', purpose: f.s(id, 'BANK_ACCOUNT_PURPOSE'), restricted: f.b(id, 'BANK_IS_RESTRICTED'),
    ledger: f.n(id, 'BANK_LEDGER_BALANCE'), available: f.n(id, 'BANK_AVAILABLE_BALANCE'), balanceDate: f.s(id, 'BANK_BALANCE_DATE'),
  }));

  const facilities: OpsFacility[] = facilityIds.map((id) => ({
    id, code: code(id), name: name(id, 'Credit facility'), fundId: facilityFund.get(id) ?? null, type: f.s(id, 'FACILITY_TYPE'),
    lender: f.t(id, 'FACILITY_LENDER'), commitment: f.n(id, 'FACILITY_COMMITMENT') ?? 0, drawn: f.n(id, 'FACILITY_DRAWN') ?? 0,
    reportedBorrowingBase: f.n(id, 'FACILITY_BORROWING_BASE'), maturity: f.t(id, 'FACILITY_MATURITY'), benchmark: f.t(id, 'FACILITY_BENCHMARK'),
    spreadBps: f.n(id, 'FACILITY_SPREAD_BPS'), unusedFeeBps: f.n(id, 'FACILITY_UNUSED_FEE_BPS'), unusedFeeStepBps: f.n(id, 'FACILITY_UNUSED_FEE_STEP_BPS'),
    unusedFeeStepPct: f.n(id, 'FACILITY_UNUSED_FEE_STEP_PCT'), minUtilizationPct: f.n(id, 'FACILITY_MIN_UTILIZATION_PCT'),
    rampEnd: f.t(id, 'FACILITY_RAMP_END'), reinvestmentEnd: f.t(id, 'FACILITY_REINVESTMENT_END'),
    cureDays: f.n(id, 'FACILITY_CURE_DAYS'), reportDays: f.n(id, 'FACILITY_REPORT_DAYS'),
    schedule: {
      flLarge: f.n(id, 'FACILITY_ADV_RATE_FL_LARGE'), flMid: f.n(id, 'FACILITY_ADV_RATE_FL_MID'), flSmall: f.n(id, 'FACILITY_ADV_RATE_FL_SMALL'),
      lastOut: f.n(id, 'FACILITY_ADV_RATE_LAST_OUT'), recurring: f.n(id, 'FACILITY_ADV_RATE_RECURRING'), secondLien: f.n(id, 'FACILITY_ADV_RATE_SECOND_LIEN'),
    },
    minEbitda: f.n(id, 'FACILITY_MIN_OBLIGOR_EBITDA'), maxSeniorLeverage: f.n(id, 'FACILITY_MAX_SENIOR_LEVERAGE'), maxTotalLeverage: f.n(id, 'FACILITY_MAX_TOTAL_LEVERAGE'),
  })).sort((a, b) => a.name.localeCompare(b.name));

  const positions: OpsPosition[] = positionIds
    .filter((id) => !f.b(id, 'POSITION_IS_HYPOTHETICAL'))
    .map((id) => {
      const securityId = securityOf.get(id) ?? null;
      const issuerId = securityId ? issuerOf.get(securityId) ?? null : null;
      return {
        id, code: code(id), name: name(id, 'Position'), fundId: positionFund.get(id) ?? '', facilityId: pledgedTo.get(id) ?? null,
        trancheId: trancheOf.get(id) ?? null, securityId, issuerId,
        issuer: f.t(issuerId, 'ISSUER_LEGAL_NAME') || name(issuerId, name(id, '')),
        industry: f.s(issuerId, 'MOODYS_INDUSTRY_CODE'), country: f.s(issuerId, 'COUNTRY_OF_DOMICILE'),
        loanType: f.s(securityId, 'CLO_LOAN_TYPE'), lien: f.s(securityId, 'LIEN_PRIORITY'), strategy: f.s(id, 'POSITION_STRATEGY'),
        currency: f.s(securityId, 'DENOMINATION_CURRENCY') || f.s(id, 'POSITION_CURRENCY'),
        par: f.n(id, 'FUNDED_PAR_AMOUNT'), price: f.n(id, 'FAIR_MARKET_PRICE'), marketValue: f.n(id, 'MARKET_VALUE'), cost: f.n(id, 'POSITION_COST'),
        unfunded: f.n(id, 'UNFUNDED_COMMITMENT_AMOUNT'), assignedValue: f.n(id, 'POSITION_ASSIGNED_VALUE'), advanceRate: f.n(id, 'POSITION_ADVANCE_RATE'),
        ebitda: f.n(id, 'COLLATERAL_EBITDA'), seniorLeverage: f.n(id, 'COLLATERAL_SENIOR_LEVERAGE'), totalLeverage: f.n(id, 'COLLATERAL_TOTAL_LEVERAGE'),
        nonAccrual: f.b(id, 'IS_NON_ACCRUAL'), revaluation: f.t(id, 'POSITION_REVALUATION_EVENT'),
        recurring: f.b(securityId, 'IS_RECURRING_REVENUE'), covLite: f.b(securityId, 'IS_COV_LITE'), fixedRate: f.b(securityId, 'IS_FIXED_RATE'),
        revolver: f.b(securityId, 'IS_REVOLVER'), delayedDraw: f.b(securityId, 'IS_DELAYED_DRAW'),
        spreadBps: f.n(securityId, 'SPREAD_BPS'), maturity: f.t(securityId, 'MATURITY_DATE'), coupon: f.s(id, 'POSITION_COUPON'), dividendYieldPct: f.n(securityId, 'DIVIDEND_YIELD'),
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  const activities: OpsActivity[] = activityIds.map((id) => ({
    id, name: name(id, 'Capital activity'), fundId: activityFund.get(id) ?? '', kind: f.t(id, 'ACTIVITY_KIND'), status: f.t(id, 'ACTIVITY_STATUS'),
    date: f.t(id, 'ACTIVITY_DATE'), amount: f.n(id, 'ACTIVITY_AMOUNT') ?? 0, outstanding: f.n(id, 'ACTIVITY_OUTSTANDING'),
  })).sort((a, b) => a.date.localeCompare(b.date));

  const forecast: OpsForecastQuarter[] = forecastIds.map((id) => ({
    id, fundId: forecastFund.get(id) ?? '', quarterEnd: f.t(id, 'FORECAST_QUARTER_END'),
    interest: f.n(id, 'FORECAST_INTEREST') ?? 0, repayments: f.n(id, 'FORECAST_REPAYMENTS') ?? 0, calls: f.n(id, 'FORECAST_CAPITAL_CALLS') ?? 0,
    fundings: f.n(id, 'FORECAST_NEW_FUNDINGS') ?? 0, distributions: f.n(id, 'FORECAST_DISTRIBUTIONS') ?? 0, fees: f.n(id, 'FORECAST_FEES') ?? 0,
    paydown: f.n(id, 'FORECAST_FACILITY_PAYDOWN') ?? 0,
  })).sort((a, b) => a.quarterEnd.localeCompare(b.quarterEnd));

  const fundings: OpsFunding[] = fundingIds.map((id) => {
    const dealId = dealOfFunding.get(id) ?? null;
    return {
      id, name: name(id, 'Funding'), fundId: fundingFund.get(id) ?? '', dealId, dealName: name(dealId, 'Deal'), dealStage: f.s(dealId, 'DEAL_STAGE'),
      closeDate: f.t(dealId, 'DEAL_TARGET_CLOSE_DATE'), status: f.t(id, 'FUNDING_STATUS') || 'DRAFT',
      cash: f.n(id, 'FUNDING_CASH_AMOUNT') ?? 0, line: f.n(id, 'FUNDING_LINE_AMOUNT') ?? 0, call: f.n(id, 'FUNDING_CALL_AMOUNT') ?? 0,
      callNotice: f.t(id, 'FUNDING_CALL_NOTICE_DATE'), lineNotice: f.t(id, 'FUNDING_LINE_NOTICE_DATE'),
    };
  });

  // A delayed draw is split across funds by each fund's share of what it holds in the tranche.
  const trancheHolders = new Map<string, Map<string, number>>();
  for (const p of positions) {
    if (!p.trancheId || !p.fundId) continue;
    const held = trancheHolders.get(p.trancheId) ?? new Map<string, number>();
    held.set(p.fundId, (held.get(p.fundId) ?? 0) + Math.max(0, (p.par ?? 0) + (p.unfunded ?? 0)));
    trancheHolders.set(p.trancheId, held);
  }
  const draws: OpsDraw[] = drawIds.map((id) => {
    const dealId = dealOfDraw.get(id) ?? null;
    const held = trancheHolders.get(trancheOfDraw.get(id) ?? '') ?? new Map<string, number>();
    const total = [...held.values()].reduce((sum, v) => sum + v, 0);
    return {
      id, name: name(id, 'Expected draw'), dealId, dealName: name(dealId, 'Deal'), date: f.t(id, 'DRAW_DATE'), amount: f.n(id, 'DRAW_AMOUNT') ?? 0,
      status: f.t(id, 'DRAW_STATUS') || 'PROJECTED', purpose: f.t(id, 'DRAW_PURPOSE'),
      shares: total > 0 ? [...held.entries()].map(([fundId, v]) => ({ fundId, share: v / total })) : [],
    };
  });

  const facilityOfMove = firstOf(children(moveRels));
  const facilityMoves: OpsFacilityMove[] = moveIds.map((id) => ({
    id, name: name(id, 'Facility movement'), facilityId: facilityOfMove.get(id) ?? '', date: f.t(id, 'FACDRAW_DATE'), kind: f.t(id, 'FACDRAW_KIND'),
    amount: f.n(id, 'FACDRAW_AMOUNT') ?? 0, status: f.t(id, 'FACDRAW_STATUS'), purpose: f.t(id, 'FACDRAW_PURPOSE'),
  })).sort((a, b) => a.date.localeCompare(b.date));

  const facilityOfCert = firstOf(children(certRels));
  const certificates: OpsCertificate[] = certIds.map((id) => ({
    id, name: name(id, 'Borrowing base report'), facilityId: facilityOfCert.get(id) ?? '', periodEnd: f.t(id, 'BBCERT_PERIOD_END'),
    due: f.t(id, 'BBCERT_DUE_DATE'), submitted: f.t(id, 'BBCERT_SUBMITTED_DATE'), status: f.t(id, 'BBCERT_STATUS') || 'DUE',
    borrowingBase: f.n(id, 'BBCERT_BORROWING_BASE'), drawn: f.n(id, 'BBCERT_DRAWN'), collateralValue: f.n(id, 'BBCERT_COLLATERAL_VALUE'),
  })).sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));

  const upperOf = firstOf(children(upperAll));
  const lowerOf = firstOf(children(lowerAll));
  const affiliations: OpsAffiliation[] = affiliationIds.filter((id) => upperOf.has(id) && lowerOf.has(id)).map((id) => ({
    id, name: name(id, 'Affiliation'), upperId: upperOf.get(id)!, lowerId: lowerOf.get(id)!, type: f.s(id, 'AFFIL_TYPE'),
    allowsContribution: f.b(id, 'AFFIL_ALLOWS_CONTRIBUTION'), allowsDistribution: f.b(id, 'AFFIL_ALLOWS_DISTRIBUTION'),
    allowsReturnOfCapital: f.b(id, 'AFFIL_ALLOWS_RETURN_OF_CAPITAL'),
  }));

  const fromOf = firstOf(children(fromAll));
  const toOf = firstOf(children(toAll));
  const affilOf = firstOf(children(affilOfXfer));
  const transfers: OpsTransfer[] = transferIds.filter((id) => fromOf.has(id) && toOf.has(id)).map((id) => ({
    id, name: name(id, 'Transfer'), fromId: fromOf.get(id)!, toId: toOf.get(id)!, affiliationId: affilOf.get(id) ?? null,
    kind: f.t(id, 'XFER_KIND'), amount: f.n(id, 'XFER_AMOUNT') ?? 0, date: f.t(id, 'XFER_VALUE_DATE'), status: f.t(id, 'XFER_STATUS') || 'PROPOSED',
    reason: f.t(id, 'XFER_REASON'),
  })).sort((a, b) => a.date.localeCompare(b.date));

  const payments: OpsPayment[] = paymentIds.map((id) => {
    const source = sourceOfPayment.get(id);
    return {
      id, name: name(id, 'Payment'), accountId: accountOfPayment.get(id) ?? '', reference: f.t(id, 'PAYMENT_REFERENCE'), kind: f.t(id, 'PAYMENT_KIND') || 'OTHER',
      amount: f.n(id, 'PAYMENT_AMOUNT') ?? 0, currency: f.t(id, 'PAYMENT_CURRENCY') || 'USD', date: f.t(id, 'PAYMENT_VALUE_DATE'),
      cutoff: f.t(id, 'PAYMENT_CUTOFF'), status: f.t(id, 'PAYMENT_BANK_STATUS') || 'INSTRUCTED', statusAt: f.t(id, 'PAYMENT_STATUS_AT'),
      beneficiary: f.t(id, 'PAYMENT_BENEFICIARY'), failure: f.t(id, 'PAYMENT_FAILURE_REASON'),
      source: source ? { kind: source.kind, id: source.id, name: name(source.id, '') } : null,
    };
  }).sort((a, b) => b.date.localeCompare(a.date));

  // Each fund's share of each deal, as the deal page saved it: proposal positions tagged with the deal's
  // code (or its booked tag), not a lock, added up per fund. A real position or another run's is not one.
  const allocationAt = new Map<string, OpsAllocation>();
  for (const id of positionIds) {
    const trancheId = trancheOf.get(id);
    const dealId = trancheId ? dealOfTranche.get(trancheId) : undefined;
    const fundId = positionFund.get(id);
    if (!trancheId || !dealId || !fundId || !f.b(id, 'POSITION_IS_HYPOTHETICAL')) continue;
    const scenario = f.t(id, 'POSITION_SCENARIO_CODE');
    if (!scenario || !isDealProposalScenario(scenario, code(dealId))) continue;
    if (f.t(id, 'POSITION_ALLOCATION_ROLE').toUpperCase() === 'LOCK') continue;
    const amount = f.n(id, 'MARKET_VALUE') ?? 0;
    if (!amount) continue;
    const key = `${dealId}|${fundId}`;
    const stage = f.s(dealId, 'DEAL_STAGE');
    const row = allocationAt.get(key) ?? {
      dealId, dealName: name(dealId, 'Deal'), dealStage: stage, closeDate: f.t(dealId, 'DEAL_TARGET_CLOSE_DATE'), confirmed: isBookedStage(stage),
      fundId, atClose: 0, unfunded: 0, proposals: [],
    };
    if (f.b(trancheId, 'TRANCHE_IS_UNFUNDED')) row.unfunded += amount; else row.atClose += amount;
    row.proposals.push(id);
    allocationAt.set(key, row);
  }
  const allocations = [...allocationAt.values()].sort((a, b) => (a.closeDate || '9999').localeCompare(b.closeDate || '9999') || a.dealName.localeCompare(b.dealName));

  const commitments: OpsCommitment[] = commitmentIds.filter((id) => commitmentFund.has(id)).map((id) => {
    const investorId = investorOf.get(id) ?? null;
    return {
      id, name: name(id, 'Commitment'), fundId: commitmentFund.get(id)!, investorId, investor: name(investorId, name(id, 'Investor')),
      amount: f.n(id, 'COMMITMENT_AMOUNT') ?? 0, status: f.t(id, 'COMMITMENT_STATUS') || 'CURRENT', pastDue: f.n(id, 'COMMITMENT_PAST_DUE') ?? 0,
      date: f.t(id, 'COMMITMENT_DATE'),
    };
  }).sort((a, b) => a.investor.localeCompare(b.investor));

  // Cash reconciliation of each fund with a bank account, read the way the fund reconciliation reads it.
  const recFunds = uniq(accounts.map((a) => a.fundId));
  const cashRec: OpsCashRec[] = await Promise.all(recFunds.map(async (fundId) => {
    try {
      const rec = await loadCashRec(supabase, fundId, null, asOf, args.knowledgeDate ?? null);
      const s = rec.summary;
      return {
        fundId, periodEnd: rec.periodEnd, matched: s.matchCount, proposed: s.proposedCount, approved: s.approvedCount,
        openFlows: s.openFlowCount, openFlowAmount: s.openFlowAmount, openTxns: s.openTxnCount, openTxnAmount: s.openTxnAmount,
        residual: s.residual, tied: s.tied, error: null,
        ...recAgeing(rec, asOf),
      };
    } catch (error) {
      return { fundId, periodEnd: '', matched: 0, proposed: 0, approved: 0, openFlows: 0, openFlowAmount: 0, openTxns: 0, openTxnAmount: 0, residual: 0, tied: false, error: error instanceof Error ? error.message : String(error), oldestOpen: null, agedCutoff: '', aged: 0, agedAmount: 0, lastBankDate: null };
    }
  }));

  const [{ facilityRules, tests, unscoredFacilityIds }, terms, industries, expected] = await Promise.all([
    loadFacilityTests(supabase, facilities, asOf, knowledge),
    loadSecurityTermRecords(supabase, { securityIds: positions.filter((p) => !p.nonAccrual && ((p.par ?? 0) > 0 || (p.unfunded ?? 0) > 0)).map((p) => p.securityId ?? ''), asOf, knowledge }),
    industryLabels(supabase),
    loadExpectedFlows(supabase, positions.filter((p) => p.fundId && hasNoSchedule(p)).map((p) => p.id), asOf, knowledge),
  ]);
  const projection = projectOperations({
    expected,
    asOf, horizonEnd: twelveMonthsFrom(asOf), funds, positions, facilities,
    securities: terms.securities, contracts: terms.contracts, curves: terms.curves,
  });

  return {
    asOfDate: asOf, knowledgeDate: knowledge, funds, fundGroups, accounts, facilities, positions, activities, forecast, fundings, draws,
    facilityMoves, certificates, affiliations, transfers, payments, allocations, commitments, cashRec, facilityRules, tests, unscoredFacilityIds, projection,
    industryLabels: Object.fromEntries([...industries].map(([code, entry]) => [code, entry.label])),
  };
}

/** Business days an open reconciliation item may wait before it counts as aged. */
export const REC_AGED_BUSINESS_DAYS = 5;

/** The weekday `n` business days before a day (weekends skipped, holidays not). */
export function businessDaysBefore(day: string, n: number): string {
  const at = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  let left = n;
  while (left > 0) { at.setUTCDate(at.getUTCDate() - 1); if (at.getUTCDay() !== 0 && at.getUTCDay() !== 6) left -= 1; }
  return at.toISOString().slice(0, 10);
}

/**
 * How old the open items of a fund's reconciliation are at the As Of date: the oldest open cash flow
 * or bank transaction, how many are dated before the aged cut-off (REC_AGED_BUSINESS_DAYS business
 * days back) and the newest bank transaction, which shows how fresh the bank feed is.
 */
export function recAgeing(rec: { flows: Array<{ status: string; date: string; amount: number }>; transactions: Array<{ status: string; date: string; amount: number }> }, asOf: string): { oldestOpen: string | null; agedCutoff: string; aged: number; agedAmount: number; lastBankDate: string | null } {
  const cutoff = businessDaysBefore(asOf, REC_AGED_BUSINESS_DAYS);
  const open = [...rec.flows, ...rec.transactions].filter((item) => item.status === 'OPEN' && item.date);
  const dates = open.map((item) => item.date.slice(0, 10)).sort();
  const aged = open.filter((item) => item.date.slice(0, 10) < cutoff);
  const bank = rec.transactions.map((t) => t.date.slice(0, 10)).filter(Boolean).sort();
  return {
    oldestOpen: dates[0] ?? null, agedCutoff: cutoff, aged: aged.length,
    agedAmount: Math.round(aged.reduce((total, item) => total + Math.abs(item.amount), 0) * 100) / 100,
    lastBankDate: bank[bank.length - 1] ?? null,
  };
}

/**
 * The stored results of the facility rules for each facility, for the As Of date: the newest
 * run of each rule on that date known by the Knowledge date, as the deal's Borrowing base tab
 * reads them. A facility the rules score with nothing stored is listed as unscored; the page
 * scores it (evaluateComplianceRule), and the reader reports it as not scored.
 */
async function loadFacilityTests(supabase: SupabaseClient, facilities: OpsFacility[], asOf: string, knowledge: string) {
  const compliance = supabase.schema('compliance');
  const { data: ruleRows, error } = await compliance
    .from('rules')
    .select('id, rule_code, rule_name, description, metadata')
    .eq('anchor_domain_code', 'CREDIT_FACILITY')
    .eq('is_active', true)
    .eq('metadata->>family', 'FACILITY');
  if (error) throw new Error(error.message);
  const rules = (ruleRows || []) as Array<{ id: string; rule_code: string; rule_name: string; description: string | null; metadata: Record<string, unknown> | null }>;
  const facilityRules: OpsFacilityRule[] = rules.map((r) => ({ id: r.id, code: r.rule_code, name: r.rule_name, test: String(r.metadata?.facility_test ?? '') }));
  const scored = facilities.filter((fac) => fac.type === 'ASSET_BASED');
  if (!rules.length || !scored.length) return { facilityRules, tests: [] as OpsTest[], unscoredFacilityIds: [] as string[] };

  const { data: resultRows, error: resultError } = await compliance
    .from('rule_evaluation_results')
    .select('id, run_id, rule_id, rule_version_id, anchor_entity_id, group_by_value, rank_position, numerator_value, denominator_value, computed_value, soft_limit_value, hard_limit_value, limit_direction, status, detail, evaluated_at, knowledge_date')
    .in('rule_id', rules.map((r) => r.id))
    .in('anchor_entity_id', scored.map((fac) => fac.id))
    .eq('as_of_date', asOf)
    .lte('knowledge_date', knowledge)
    .order('evaluated_at', { ascending: false })
    .limit(5000);
  if (resultError) throw new Error(resultError.message);
  type Row = { id: string; run_id: string; rule_id: string; rule_version_id: string; anchor_entity_id: string; group_by_value: string | null; rank_position: number | null; numerator_value: number | null; denominator_value: number | null; computed_value: number | null; soft_limit_value: number | null; hard_limit_value: number | null; limit_direction: string | null; status: string; detail: Record<string, unknown> | null; evaluated_at: string };
  const all = (resultRows || []) as Row[];
  const runIds = uniq(all.map((row) => row.run_id));
  const versionIds = uniq(all.map((row) => row.rule_version_id));
  const [{ data: runs, error: runError }, { data: versions, error: versionError }] = await Promise.all([
    runIds.length ? compliance.from('rule_evaluation_runs').select('id, metadata').in('id', runIds) : Promise.resolve({ data: [], error: null }),
    versionIds.length ? compliance.from('rule_versions').select('id, result_unit, metadata').in('id', versionIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (runError) throw new Error(runError.message);
  if (versionError) throw new Error(versionError.message);
  const scenario = new Set(((runs || []) as Array<{ id: string; metadata: Record<string, unknown> | null }>).filter((r) => r.metadata?.scenario_code).map((r) => r.id));
  const unitOf = new Map(((versions || []) as Array<{ id: string; result_unit: string | null }>).map((v) => [v.id, v.result_unit]));

  // The newest run of each rule for each facility; every result row of that run.
  const latestRun = new Map<string, string>();
  for (const row of all) {
    if (scenario.has(row.run_id)) continue;
    const key = `${row.rule_id}|${row.anchor_entity_id}`;
    if (!latestRun.has(key)) latestRun.set(key, row.run_id);
  }
  const byId = new Map(rules.map((r) => [r.id, r]));
  const num = (v: unknown) => (v == null ? null : Number(v));
  const tests: OpsTest[] = all
    .filter((row) => latestRun.get(`${row.rule_id}|${row.anchor_entity_id}`) === row.run_id)
    .map((row) => {
      const rule = byId.get(row.rule_id)!;
      const meta = rule.metadata ?? {};
      const terms = Array.isArray(row.detail?.terms) ? (row.detail!.terms as Array<Record<string, unknown>>) : [];
      return {
        facilityId: row.anchor_entity_id, resultId: row.id, ruleId: rule.id, ruleCode: rule.rule_code, ruleName: rule.rule_name,
        description: rule.description ?? '', test: String(meta.facility_test ?? ''), groupLabel: String(meta.group_label ?? ''),
        valueFormat: meta.value_format ? String(meta.value_format) : null, unit: unitOf.get(row.rule_version_id) ?? null,
        direction: row.limit_direction, group: row.group_by_value, rank: row.rank_position,
        numerator: num(row.numerator_value), denominator: num(row.denominator_value), computed: num(row.computed_value),
        soft: num(row.soft_limit_value), hard: num(row.hard_limit_value), status: row.status,
        terms: terms.map((t) => ({ side: String(t.side ?? ''), label: String(t.label ?? ''), value: num(t.value), sign: Number(t.sign ?? 1) })),
        evaluatedAt: row.evaluated_at,
        lines: null,
      } as OpsTest;
    })
    .sort((a, b) => a.ruleCode.localeCompare(b.ruleCode) || (a.rank ?? 0) - (b.rank ?? 0));
  // Which loans the engine counted on each line: eligible collateral, each excess, the reserve; and each loan above its schedule.
  await Promise.all(tests.filter((t) => t.test === 'BORROWING_BASE' || t.test === 'RATE_SCHEDULE').map(async (t) => {
    const { data, error: lineError } = await compliance.rpc('measure_line_contributors', { p_result_id: t.resultId });
    if (lineError) throw new Error(lineError.message);
    t.lines = ((data || []) as Array<{ amount_side: string; amount_order: number; amount_label: string; entity_id: string; amount_value: number | null }>)
      .map((row) => ({ side: row.amount_side, order: row.amount_order, label: row.amount_label, entityId: row.entity_id, amount: num(row.amount_value) }));
  }));
  const scoredIds = new Set(tests.map((t) => t.facilityId));
  return { facilityRules, tests, unscoredFacilityIds: scored.filter((fac) => !scoredIds.has(fac.id)).map((fac) => fac.id) };
}
