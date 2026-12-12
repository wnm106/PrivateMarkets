/**
 * Reads one BDC through the public GraphQL schema (`bdcBook`), with the user's As Of and Knowledge
 * dates. Every figure is worked out by the platform (packages/graphql/src/lib/bdc-book.ts); the
 * surface only arranges what comes back. The types mirror that module's JSON.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';

export type Status = 'PASS' | 'NEAR' | 'FAIL' | 'NO_DATA';

export interface FeeCheck { expected: number | null; reported: number | null; difference: number | null; status: 'MATCH' | 'DIFFERS' | 'NO_DATA'; basis: number | null }
export interface IncentiveCheck extends FeeCheck { returnPct: number | null; hurdlePct: number | null; catchUpPct: number | null; zone: 'BELOW_HURDLE' | 'CATCH_UP' | 'ABOVE_CATCH_UP' | null }

/** One filed quarter: the BDC's own figures (each an attribute of the quarter record) and what is worked out from them. */
export interface Quarter {
  id: string; name: string; label: string; periodEnd: string; filed: string | null; form: string | null;
  interestIncome: number | null; pikIncome: number | null; dividendIncome: number | null; feeIncome: number | null;
  interestExpense: number | null; baseFee: number | null; incentiveFee: number | null; feeWaiver: number | null;
  adminExpense: number | null; otherExpense: number | null; taxExpense: number | null;
  realizedGain: number | null; unrealizedChange: number | null; cgIncentiveFee: number | null;
  totalAssets: number | null; investmentsFv: number | null; investmentsCost: number | null; cash: number | null;
  netAssets: number | null; debt: number | null; sbaDebt: number | null; preferred: number | null;
  sharesOutstanding: number | null; weightedShares: number | null; sharePrice: number | null;
  sharesIssued: number | null; issueProceeds: number | null; sharesRepurchased: number | null; repurchaseCost: number | null;
  divBasePs: number | null; divSupplementalPs: number | null; divSpecialPs: number | null;
  portfolioCompanies: number | null; debtYieldCostPct: number | null; firstLienPct: number | null; floatingRatePct: number | null;
  nonAccrualCost: number | null; nonAccrualFv: number | null; newCommitments: number | null; fundings: number | null; repayments: number | null;
  taxableIncome: number | null; capGainNetIncome: number | null; spillover: number | null;
  charOrdinaryPct: number | null; charQualifiedPct: number | null; charCapGainPct: number | null; charRocPct: number | null;
  qualifyingAssetsPct: number | null; ricGoodIncomePct: number | null; ricDiversifiedPct: number | null; ricLargestIssuerPct: number | null;
  tii: number; grossExpenses: number; netExpenses: number; preFeeNii: number; preIncentiveNii: number; nii: number; netIncrease: number;
  adviserFees: number; feeLoadPct: number | null;
  perShare: {
    tii: number | null; preFeeNii: number | null; nii: number | null; netIncrease: number | null; nav: number | null; priorNav: number | null;
    dividendBase: number; dividendSupplemental: number; dividendSpecial: number; dividendTotal: number;
  };
  coverage: { base: number | null; total: number | null };
  yields: {
    debtYieldCost: number | null; incomeOnInvestments: number | null; preFeeNiiOnNav: number | null; preIncentiveNiiOnNav: number | null;
    niiOnNav: number | null; netIncreaseOnNav: number | null; baseFeeDrag: number | null; incentiveFeeDrag: number | null;
    dividendOnNav: number | null; dividendOnPrice: number | null; costOfDebt: number | null;
  };
  priceToNav: number | null;
  totalReturn: { nav: number | null; market: number | null };
  leverage: { debtToEquity: number | null; netDebtToEquity: number | null; assetCoverage: number | null; assetCoverageWithPreferred: number | null };
  nonAccrual: { costPct: number | null; fvPct: number | null };
  netDeployment: number | null; distributions: number | null; avgNetAssets: number | null; avgInvestments: number | null;
  navBridge: Array<{ key: string; label: string; perShare: number | null }>;
  feeChecks: { base: FeeCheck; incentive: IncentiveCheck };
}

export type Layer = 'SECURED' | 'UNSECURED' | 'SBA' | 'PREFERRED';

export interface Instrument {
  id: string; name: string; domain: 'CREDIT_FACILITY' | 'BDC_FINANCING'; type: string | null; typeLabel: string;
  secured: boolean | null; inAssetCoverage: boolean | null; holder: string | null;
  commitment: number | null; outstanding: number | null; borrowingBase: number | null; undrawn: number | null;
  rateType: string | null; couponPct: number | null; benchmark: string | null; spreadBps: number | null;
  issued: string | null; maturity: string | null; rating: string | null;
  preferred: boolean; floating: boolean; sharePct: number | null; yearsToMaturity: number | null; dueWithinYear: boolean; layer: Layer;
}

export interface CapitalStructure {
  instruments: Instrument[];
  debt: number; preferred: number; coveredDebt: number; sbaDebt: number; secured: number; unsecured: number; fixed: number; floating: number;
  unsecuredPct: number | null; fixedPct: number | null; undrawn: number; liquidity: number | null;
  weightedFixedCouponPct: number | null; weightedFloatingSpreadBps: number | null; weightedYearsToMaturity: number | null;
  dueWithinYear: number; ladder: Array<{ year: string; amount: number }>;
  stack: Array<{ layer: Layer | 'EQUITY'; label: string; amount: number; sharePct: number | null }>;
  netAssets: number | null; cash: number | null; debtToEquity: number | null; netDebtToEquity: number | null;
  assetCoverage: number | null; assetCoverageWithPreferred: number | null; minAssetCoverage: number | null;
  debtCapacity: number | null; navCushionPct: number | null; targetDeLow: number | null; targetDeHigh: number | null;
  reportedDebt: number | null; reportedDifference: number | null; asOfQuarter: string | null;
}

/** One RIC or BDC test as the compliance engine scored it (bdc-book.ts RegulatoryTest). */
export interface RegulatoryTest {
  key: string; ruleId: string; ruleCode: string; label: string; rule: string; statute: string | null;
  resultId: string | null; scoredAsOf: string | null; scoredAt: string | null; quarterLabel: string | null; quarterId: string | null; behind: boolean;
  value: number | null; limit: number | null; warning: number | null; direction: 'MIN' | 'MAX'; cushion: number | null; status: Status;
  engineStatus: string | null;
  terms: Array<{ side: 'numerator' | 'denominator'; label: string; value: number | null; sign: number; attributeCode: string | null }>;
  note: string | null;
}

export interface TaxYear {
  year: string; quarters: number; complete: boolean; taxableIncome: number; capitalGain: number; distributions: number; distributedPct: number | null;
  requirement90: number; spillback: number; meets90: Status; exciseRequired: number; exciseShortfall: number; exciseTaxEstimate: number;
  spilloverEnd: number | null; spilloverPerShare: number | null; spilloverQuarters: number | null;
  character: { ordinary: number | null; qualified: number | null; capitalGain: number | null; returnOfCapital: number | null };
}

export interface Flag { key: string; severity: 'HIGH' | 'MEDIUM' | 'INFO'; tab: 'quarter' | 'earnings' | 'dividends' | 'tax' | 'capital'; text: string }

export interface Terms {
  baseFeePct: number | null; baseFeeBasis: string | null; hurdleQtrPct: number | null; incentiveIncomePct: number | null; incentiveCgPct: number | null;
  minAssetCoveragePct: number | null; targetDeLow: number | null; targetDeHigh: number | null; taxYearEndMonth: number | null; catchUpQtrPct: number | null;
}

export interface Fund {
  id: string; code: string; name: string; structure: string | null; isBdc: boolean;
  ticker: string | null; exchange: string | null; adviser: string | null; bdcElection: string | null; ricElection: string | null;
  dividendFrequency: string | null; terms: Terms;
}

export interface ReturnPeriod {
  key: 'quarter' | 'year' | 'window'; label: string; quarters: number;
  nav: number | null; market: number | null; navAnnualized: number | null; marketAnnualized: number | null;
}

export interface Liquidity {
  cash: number | null; undrawn: number; sources: number | null; unfundedCommitments: number | null; dueWithinYear: number; nextDividend: number | null;
  uses: number; coverage: number | null;
  facilities: Array<{ id: string; name: string; commitment: number | null; drawn: number | null; borrowingBase: number | null; undrawn: number | null; utilizationPct: number | null; maturity: string | null }>;
}

export interface Book {
  asOfDate: string; knowledgeDate: string; fund: Fund | null;
  quarters: Quarter[]; latest: Quarter | null; capital: CapitalStructure | null;
  taxYears: TaxYear[]; returns: ReturnPeriod[]; liquidity: Liquidity | null; tests: RegulatoryTest[]; flags: Flag[]; errors: string[];
}

/** Attribute codes the surface binds values to. Right-click on each opens its sources. */
export const ATTR = {
  fund: {
    ticker: 'BDC_TICKER', exchange: 'BDC_EXCHANGE', adviser: 'BDC_ADVISER', bdcElection: 'BDC_ELECTION_DATE', ricElection: 'BDC_RIC_ELECTION_DATE',
    taxYearEndMonth: 'BDC_TAX_YEAR_END_MONTH', baseFeePct: 'BDC_BASE_FEE_PCT', baseFeeBasis: 'BDC_BASE_FEE_BASIS', hurdleQtrPct: 'BDC_HURDLE_QTR_PCT',
    incentiveIncomePct: 'BDC_INCENTIVE_INCOME_PCT', incentiveCgPct: 'BDC_INCENTIVE_CG_PCT', minAssetCoveragePct: 'BDC_MIN_ASSET_COVERAGE_PCT',
    targetDeLow: 'BDC_TARGET_DE_LOW', targetDeHigh: 'BDC_TARGET_DE_HIGH', dividendFrequency: 'BDC_DIVIDEND_FREQUENCY',
    unfundedCommitments: 'FUND_UNFUNDED_BORROWER_COMMITMENTS',
  },
  quarter: {
    periodEnd: 'BDCQ_PERIOD_END', filed: 'BDCQ_FILED_DATE', form: 'BDCQ_FORM',
    interestIncome: 'BDCQ_INTEREST_INCOME', pikIncome: 'BDCQ_PIK_INCOME', dividendIncome: 'BDCQ_DIVIDEND_INCOME', feeIncome: 'BDCQ_FEE_INCOME',
    interestExpense: 'BDCQ_INTEREST_EXPENSE', baseFee: 'BDCQ_BASE_MGMT_FEE', incentiveFee: 'BDCQ_INCENTIVE_FEE', feeWaiver: 'BDCQ_FEE_WAIVER',
    adminExpense: 'BDCQ_ADMIN_EXPENSE', otherExpense: 'BDCQ_OTHER_EXPENSE', taxExpense: 'BDCQ_TAX_EXPENSE',
    realizedGain: 'BDCQ_REALIZED_GAIN', unrealizedChange: 'BDCQ_UNREALIZED_CHANGE', cgIncentiveFee: 'BDCQ_CG_INCENTIVE_FEE',
    totalAssets: 'BDCQ_TOTAL_ASSETS', investmentsFv: 'BDCQ_INVESTMENTS_FV', investmentsCost: 'BDCQ_INVESTMENTS_COST', cash: 'BDCQ_CASH',
    netAssets: 'BDCQ_NET_ASSETS', debt: 'BDCQ_DEBT_OUTSTANDING', sbaDebt: 'BDCQ_SBA_DEBT', preferred: 'BDCQ_PREFERRED',
    sharesOutstanding: 'BDCQ_SHARES_OUTSTANDING', weightedShares: 'BDCQ_WEIGHTED_SHARES', sharePrice: 'BDCQ_SHARE_PRICE',
    sharesIssued: 'BDCQ_SHARES_ISSUED', issueProceeds: 'BDCQ_ISSUE_PROCEEDS', sharesRepurchased: 'BDCQ_SHARES_REPURCHASED', repurchaseCost: 'BDCQ_REPURCHASE_COST',
    divBasePs: 'BDCQ_DIV_BASE_PS', divSupplementalPs: 'BDCQ_DIV_SUPPLEMENTAL_PS', divSpecialPs: 'BDCQ_DIV_SPECIAL_PS',
    portfolioCompanies: 'BDCQ_PORTFOLIO_COMPANIES', debtYieldCostPct: 'BDCQ_DEBT_YIELD_COST_PCT', firstLienPct: 'BDCQ_FIRST_LIEN_PCT',
    floatingRatePct: 'BDCQ_FLOATING_RATE_PCT', nonAccrualCost: 'BDCQ_NON_ACCRUAL_COST', nonAccrualFv: 'BDCQ_NON_ACCRUAL_FV',
    newCommitments: 'BDCQ_NEW_COMMITMENTS', fundings: 'BDCQ_FUNDINGS', repayments: 'BDCQ_REPAYMENTS',
    taxableIncome: 'BDCQ_TAXABLE_INCOME', capGainNetIncome: 'BDCQ_CAP_GAIN_NET_INCOME', spillover: 'BDCQ_SPILLOVER',
    charOrdinaryPct: 'BDCQ_CHAR_ORDINARY_PCT', charQualifiedPct: 'BDCQ_CHAR_QUALIFIED_PCT', charCapGainPct: 'BDCQ_CHAR_CAPGAIN_PCT', charRocPct: 'BDCQ_CHAR_ROC_PCT',
    qualifyingAssetsPct: 'BDCQ_QUALIFYING_ASSETS_PCT', ricGoodIncomePct: 'BDCQ_RIC_GOOD_INCOME_PCT', ricDiversifiedPct: 'BDCQ_RIC_DIVERSIFIED_PCT',
    ricLargestIssuerPct: 'BDCQ_RIC_LARGEST_ISSUER_PCT',
  },
  financing: {
    type: 'BDCFIN_TYPE', secured: 'BDCFIN_SECURED', inAssetCoverage: 'BDCFIN_IN_ASSET_COVERAGE', holder: 'BDCFIN_HOLDER', commitment: 'BDCFIN_COMMITMENT',
    outstanding: 'BDCFIN_OUTSTANDING', rateType: 'BDCFIN_RATE_TYPE', couponPct: 'BDCFIN_COUPON_PCT', benchmark: 'BDCFIN_BENCHMARK',
    spreadBps: 'BDCFIN_SPREAD_BPS', issued: 'BDCFIN_ISSUE_DATE', maturity: 'BDCFIN_MATURITY', rating: 'BDCFIN_RATING',
  },
  facility: {
    type: 'FACILITY_TYPE', holder: 'FACILITY_LENDER', commitment: 'FACILITY_COMMITMENT', outstanding: 'FACILITY_DRAWN',
    borrowingBase: 'FACILITY_BORROWING_BASE', benchmark: 'FACILITY_BENCHMARK', spreadBps: 'FACILITY_SPREAD_BPS', maturity: 'FACILITY_MATURITY',
  },
} as const;

export type QuarterField = keyof typeof ATTR.quarter;

const BOOK = `query BdcBook($fundId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) { bdcBook(fundId: $fundId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;

/**
 * The Knowledge date as the API reads it. A bare day means what was known by the end of that day;
 * today (or later) means now. A datetime passes through.
 */
export function knowledgeArg(knowledgeDate: string | null | undefined): string | null {
  const t = (knowledgeDate || '').trim();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
    const today = new Date().toISOString().slice(0, 10);
    return t >= today ? null : `${t}T23:59:59.999Z`;
  }
  return t;
}

/** One BDC's book at the user's dates. */
export async function loadBook(host: Pick<SurfaceHost, 'query' | 'asOfDate' | 'knowledgeDate'>, fundId: string): Promise<{ book: Book | null; error: string | null }> {
  const r = await host.query<{ bdcBook: Book }>(BOOK, { fundId, asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) return { book: null, error: r.error.message };
  return r.data?.bdcBook ? { book: r.data.bdcBook, error: null } : { book: null, error: 'Nothing came back.' };
}

// ---------- the fund's portfolio, as the fund page reads it ----------

export interface Position {
  id: string; name: string; strategy: string; sector: string; issuer: string; issuerId: string | null;
  cost: number; fairValue: number; income: number; realized: number; gain: number; moic: number | null; grossIrr: number | null;
  mark: number | null; coupon: string; leverage: number | null; floating: boolean; active: boolean;
}
export interface Bar { key: string; label: string; amount: number; sharePct: number | null; limitPct: number | null; status: string; ruleCode: string | null }
export interface Portfolio {
  fundId: string; investmentsFairValue: number; activePositions: number; sectorCount: number;
  floatingRatePct: number | null; weightedLeverage: number | null; weightedMark: number | null; marksBelow: number;
  forecastLabels: string[];
  forecastRows: Array<{ label: string; emphasize: boolean; cells: Array<{ amount: number | null; entityId: string | null; attributeCode: string | null }> }>;
  positions: Position[];
  exposure: { strategy: Bar[]; sector: Bar[]; issuer: Bar[] };
}

/** Attribute codes on the fund's positions and issuers, as the fund page binds them. */
export const POSITION_ATTR = {
  strategy: 'POSITION_STRATEGY', cost: 'POSITION_COST', fairValue: 'MARKET_VALUE', income: 'POSITION_INCOME', realized: 'POSITION_REALIZED_GAIN',
  grossIrr: 'POSITION_GROSS_IRR', mark: 'POSITION_MARK', coupon: 'POSITION_COUPON', leverage: 'POSITION_LEVERAGE', sector: 'SECTOR',
} as const;

const BAR = 'key label amount sharePct limitPct status ruleCode';
const PORTFOLIO = `query BdcPortfolio($fundId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
  fundSurface(fundId: $fundId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
    fundId investmentsFairValue activePositions sectorCount floatingRatePct weightedLeverage weightedMark marksBelow
    forecastLabels forecastRows { label emphasize cells { amount entityId attributeCode } }
    positions { id name strategy sector issuer issuerId cost fairValue income realized gain moic grossIrr mark coupon leverage floating active }
    exposure { strategy { ${BAR} } sector { ${BAR} } issuer { ${BAR} } }
  }
}`;

/**
 * The fund's positions, concentration against its limits and cash forecast, read through the same
 * query the fund page uses, so the figures are the fund page's.
 */
export async function loadPortfolio(host: Pick<SurfaceHost, 'query' | 'asOfDate' | 'knowledgeDate'>, fundId: string): Promise<{ portfolio: Portfolio | null; error: string | null }> {
  const r = await host.query<{ fundSurface: Portfolio }>(PORTFOLIO, { fundId, asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) return { portfolio: null, error: r.error.message };
  return r.data?.fundSurface ? { portfolio: r.data.fundSurface, error: null } : { portfolio: null, error: 'Nothing came back.' };
}
