/**
 * Reads one security through the public GraphQL schema (`securityBook`), with the user's As Of and
 * Knowledge dates. Every figure is worked out by the platform (packages/graphql/src/lib/security-book.ts);
 * the surface only arranges what comes back. The types mirror that module's JSON.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';

/** Pooled returns of a set of cash flows and a closing value (the platform's performance pool). */
export interface Metrics {
  irr: number | null;
  moic: number | null;
  dpi: number | null;
  rvpi: number | null;
  paidIn: number;
  distributed: number;
  opening: number;
  closing: number;
  gain: number;
  legs: number;
  excluded: number;
}

export type AssetClass = 'LOAN' | 'BOND' | 'EQUITY' | 'FUND';

export type Severity = 'HIGH' | 'WARN' | 'INFO';

/** Which part of the page a flag belongs to. Each surface shows it on the tab that holds that part. */
export type FlagArea = 'overview' | 'terms' | 'positions' | 'risk' | 'performance' | 'statements' | 'lookthrough' | 'capital';

export interface Flag { severity: Severity; area: FlagArea; text: string }

/** One value on the security's own record, as its template lays it out. */
export interface AttrValue {
  code: string;
  name: string;
  section: string;
  value: string;
  numeric: number | null;
  dataType: string | null;
  validFrom: string | null;
}

export interface Party { id: string; code: string; name: string }

export interface IssuerInfo extends Party { sector: string | null; country: string | null; industry: string | null }

/** One fund's position in the security, at the As Of date. */
export interface PositionRow {
  id: string;
  name: string;
  fundId: string | null;
  fundName: string;
  /** Funded par (debt) or the amount drawn (an interest in a fund). */
  par: number | null;
  unfunded: number | null;
  /** Commitment to a fund, when the position is an interest in one. */
  commitment: number | null;
  cost: number | null;
  /** The attribute the cost is read from (cost is kept under more than one code). */
  costCode: string | null;
  fairValue: number | null;
  fairValueCode: string | null;
  price: number | null;
  priceCode: string | null;
  shares: number | null;
  sharesCode: string | null;
  income: number | null;
  realized: number | null;
  accrued: number | null;
  irrOnFile: number | null;
  moicOnFile: number | null;
  nonAccrual: boolean | null;
  tradeDate: string | null;
  hypothetical: boolean;
  /** The position is kept on an accounting book (it has an accounting mode). */
  booked: boolean;
  valuationLevel: string | null;
  leverage: number | null;
  /** Worked out: fair value less cost. */
  unrealized: number | null;
  /** The fund's live book: every position in the fund with a value above zero that is not a scenario. */
  fundBook: number | null;
  /** Worked out: fair value over the fund's live book, percent. */
  shareOfFund: number | null;
}


/** Holdings and price at one date. */
export interface HistoryPoint { date: string; fairValue: number | null; par: number | null; price: number | null; priceSource: 'SECURITY' | 'POSITION' | 'DERIVED' | null }

export interface CashFlowInput {
  id: string;
  name: string;
  positionId: string;
  date: string;
  type: string;
  /** AMOUNT as recorded, unsigned. */
  amount: number | null;
  /** CASHFLOW_INVESTOR_AMOUNT: signed from the holder's side, money in negative. */
  holderAmount: number | null;
  status: string | null;
  face: number | null;
}

export type FlowBucket = 'INVESTED' | 'INCOME' | 'FEES' | 'PRINCIPAL' | 'DISTRIBUTION' | 'NON_CASH';

export interface CashFlowRow extends CashFlowInput {
  fundName: string;
  bucket: FlowBucket;
  /** Signed from the holder's side: money put in negative, money back positive, zero for non-cash entries. */
  signed: number;
}

export interface QuarterFlows {
  quarter: string;
  end: string;
  invested: number;
  income: number;
  fees: number;
  principal: number;
  distributions: number;
  nonCash: number;
  net: number;
}

/** A figure read from the record, or worked out here when the record has none. */
export interface Measure { value: number | null; basis: 'ON_FILE' | 'WORKED_OUT' | 'NONE'; code: string | null; note?: string }

export interface DebtRisk {
  couponType: 'FIXED' | 'FLOATING' | null;
  couponPct: number | null;
  spreadBps: number | null;
  maturity: string | null;
  yearsToMaturity: number | null;
  paymentsPerYear: number;
  price: number | null;
  priceDate: string | null;
  yieldToMaturity: Measure;
  currentYield: Measure;
  spreadToMaturityBps: Measure;
  macaulayDuration: Measure;
  modifiedDuration: Measure;
  convexity: Measure;
  /** Dollar change for one basis point, per 100 of par. */
  dv01Per100: Measure;
  /** Dollar change for one basis point across every fund's par. */
  dv01Holdings: number | null;
  /** Years until the coupon resets, for a floating rate. */
  rateResetYears: number | null;
  lien: string | null;
  ratings: Array<{ agency: string; code: string; value: string }>;
  pik: boolean;
  covLite: boolean | null;
  revolver: boolean;
  delayedDraw: boolean;
  defaulted: boolean;
  deferring: boolean;
  nonAccrualPositions: number;
  ccc: boolean;
  recoveryPct: number | null;
  /** Worked out: the issuer's leverage as the positions carry it, weighted by fair value. */
  leverage: number | null;
  unfunded: number;
}

export interface EquityRisk {
  price: number | null;
  /** Annualized standard deviation of the period returns in the price history, percent. */
  volatility: Measure;
  /** Largest fall from a peak in the price history, percent (negative). */
  maxDrawdown: Measure;
  /** Price now over the weighted cost per share, less one, percent. */
  returnOnCost: number | null;
  /** Shares held over the issuer's voting shares outstanding, percent. */
  ownershipPct: number | null;
  sharesHeld: number | null;
  sharesOutstanding: number | null;
  onFile: Array<{ code: string; name: string; value: number }>;
}

export interface Concentration { fundId: string; fundName: string; fairValue: number; fundBook: number; sharePct: number | null }

export interface IssuerExposure { securityId: string; name: string; fairValue: number; positions: number; isThis: boolean }

export interface StatementInput {
  id: string;
  name: string;
  periodEnd: string;
  received: string | null;
  kind: string | null;
  beginning: number | null;
  contributions: number | null;
  distributions: number | null;
  managementFees: number | null;
  expenses: number | null;
  income: number | null;
  realized: number | null;
  unrealized: number | null;
  carry: number | null;
  ending: number | null;
  commitment: number | null;
  unfunded: number | null;
  contributedItd: number | null;
  distributedItd: number | null;
  fundNav: number | null;
  gpIrr: number | null;
  gpTvpi: number | null;
}

export interface Statement extends StatementInput {
  /** Beginning + contributions - distributions - fees - expenses + income + realized + unrealized - carry. */
  rolled: number | null;
  /** Ending less the roll-forward: what the statement does not explain. */
  unexplained: number | null;
  /** Our ending NAV over the whole fund's NAV, percent. */
  ownershipPct: number | null;
  /** Gains, income less fees, expenses and carry: what the quarter earned. */
  netChange: number | null;
}

export interface HoldingInput {
  id: string;
  name: string;
  statementId: string;
  sector: string | null;
  geography: string | null;
  assetType: string | null;
  fundFairValue: number | null;
  fundCost: number | null;
  invested: string | null;
  status: string | null;
  netLeverage: number | null;
}

export interface Holding extends HoldingInput {
  /** The fund's fair value of the holding times our share of the fund. */
  ourValue: number | null;
  /** The holding's share of the fund's look-through holdings, percent. */
  sharePct: number | null;
  /** Fund fair value over fund cost. */
  moic: number | null;
}

export interface Slice { key: string; ourValue: number; sharePct: number | null; holdings: number }

export interface FundInterest {
  statements: Statement[];
  latest: Statement | null;
  commitment: number | null;
  called: number;
  distributed: number;
  unfunded: number | null;
  /** Latest statement's ending NAV, plus calls and less distributions dated after it, to the As Of date. */
  adjustedNav: number | null;
  navDate: string | null;
  callsSinceNav: number;
  distributionsSinceNav: number;
  dpi: number | null;
  rvpi: number | null;
  tvpi: number | null;
  irr: number | null;
  navAgeDays: number | null;
  holdings: Holding[];
  holdingsDate: string | null;
  lookThrough: { bySector: Slice[]; byGeography: Slice[]; byAssetType: Slice[]; covered: number | null; weightedLeverage: number | null };
}

export interface SecurityBook {
  asOfDate: string;
  knowledgeDate: string;
  assetClass: AssetClass | null;
  security: { id: string; code: string; name: string; description: string | null; templateCode: string | null; templateName: string | null; currency: string | null } | null;
  issuer: IssuerInfo | null;
  deal: Party | null;
  tranche: Party | null;
  attributes: AttrValue[];
  positions: PositionRow[];
  totals: { fairValue: number; cost: number; par: number; unfunded: number; commitment: number; shares: number; income: number; unrealized: number; funds: number; positions: number };
  history: HistoryPoint[];
  cashFlows: CashFlowRow[];
  quarters: QuarterFlows[];
  returns: { total: Metrics; positions: Array<{ positionId: string; fundName: string; metrics: Metrics }> };
  debt: DebtRisk | null;
  equity: EquityRisk | null;
  concentration: Concentration[];
  issuerExposure: IssuerExposure[];
  fund: FundInterest | null;
  flags: Flag[];
  errors: string[];
}

/** Attribute codes the surface binds values to (the codes the book reads each field from). */
export const ATTR = {
  security: {
    currency: 'CURRENCY', coupon: 'COUPON_RATE', spread: 'SPREAD_BPS', fixed: 'IS_FIXED_RATE', maturity: 'MATURITY_DATE',
    frequency: 'INTEREST_PAYMENT_FREQUENCY', price: 'PRICE', priceDate: 'PRICE_DATE', lien: 'LIEN_PRIORITY', pik: 'PIK_TOGGLE_FLAG',
    covLite: 'IS_COV_LITE', revolver: 'IS_REVOLVER', delayedDraw: 'IS_DELAYED_DRAW', defaulted: 'IS_DEFAULTED', deferring: 'IS_DEFERRING_INTEREST',
    ccc: 'CLO_IS_CCC', sharesOutstanding: 'VOTING_SHARES_OUTSTANDING', recovery: 'CLO_MOODYS_RECOVERY_RATE',
  },
  position: {
    par: 'FUNDED_PAR_AMOUNT', unfunded: 'UNFUNDED_COMMITMENT_AMOUNT', commitment: 'OCIO_COMMITMENT_AMOUNT', income: 'POSITION_INCOME',
    realized: 'POSITION_REALIZED_GAIN', accrued: 'ACCRUED_CASH_INTEREST_AMOUNT', irr: 'POSITION_IRR_ITD', moic: 'POSITION_MOIC_ITD',
    nonAccrual: 'IS_NON_ACCRUAL', tradeDate: 'TRADE_DATE', valuationLevel: 'VALUATION_HIERARCHY_LEVEL', leverage: 'COLLATERAL_TOTAL_LEVERAGE',
    fairValue: 'MARKET_VALUE',
  },
  cashFlow: { amount: 'AMOUNT', date: 'CASHFLOW_DATE', type: 'CASHFLOW_TYPE', status: 'PAYMENT_STATUS', holder: 'CASHFLOW_INVESTOR_AMOUNT' },
  issuer: { sector: 'SECTOR', country: 'COUNTRY' },
  statement: {
    periodEnd: 'FIS_PERIOD_END', received: 'FIS_RECEIVED_DATE', kind: 'FIS_STATEMENT_TYPE', beginning: 'FIS_BEGINNING_NAV', contributions: 'FIS_CONTRIBUTIONS',
    distributions: 'FIS_DISTRIBUTIONS', managementFees: 'FIS_MANAGEMENT_FEES', expenses: 'FIS_FUND_EXPENSES', income: 'FIS_NET_INVESTMENT_INCOME',
    realized: 'FIS_REALIZED_GAIN', unrealized: 'FIS_UNREALIZED_GAIN', carry: 'FIS_CARRIED_INTEREST', ending: 'FIS_ENDING_NAV', commitment: 'FIS_COMMITMENT',
    unfunded: 'FIS_UNFUNDED', contributedItd: 'FIS_CONTRIBUTED_ITD', distributedItd: 'FIS_DISTRIBUTED_ITD', fundNav: 'FIS_FUND_NAV', gpIrr: 'FIS_GP_NET_IRR', gpTvpi: 'FIS_GP_NET_TVPI',
  },
  holding: {
    sector: 'LTH_SECTOR', geography: 'LTH_GEOGRAPHY', assetType: 'LTH_ASSET_TYPE', fundFairValue: 'LTH_FAIR_VALUE', fundCost: 'LTH_COST',
    invested: 'LTH_INVESTMENT_DATE', status: 'LTH_STATUS', netLeverage: 'LTH_NET_LEVERAGE',
  },
} as const;

export type StatementField = keyof typeof ATTR.statement;
export type HoldingField = keyof typeof ATTR.holding;

const BOOK = `query SecurityBook($securityId: ID!, $assetClass: String, $asOfDate: Date, $knowledgeDate: DateTime) {
  securityBook(securityId: $securityId, assetClass: $assetClass, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;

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

/** One security's book at the user's dates, worked out for the surface's asset class. */
export async function loadSecurity(
  host: Pick<SurfaceHost, 'query' | 'asOfDate' | 'knowledgeDate'>,
  securityId: string,
  assetClass: AssetClass,
): Promise<{ book: SecurityBook | null; error: string | null }> {
  const r = await host.query<{ securityBook: SecurityBook }>(BOOK, { securityId, assetClass, asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) return { book: null, error: r.error.message };
  return r.data?.securityBook ? { book: r.data.securityBook, error: null } : { book: null, error: 'Nothing came back.' };
}
