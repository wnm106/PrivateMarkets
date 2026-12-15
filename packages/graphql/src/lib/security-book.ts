/**
 * What one security's records say: its terms, who holds it, what it is worth, how it has done and
 * how much risk it carries, for each asset class the security surfaces show (loans, bonds,
 * equities, and interests in other funds). Pure functions of the values the loader reads
 * (security-book-store.ts); nothing here reads the database, so the surfaces, the assistant's
 * reader and the tests all get the same answer.
 *
 * Conventions: amounts are dollars; prices are per 100 of par for debt and per share for equity;
 * percentages are percent (8.5 means 8.5 percent) unless a name ends in Ratio or Multiple;
 * spreads are basis points; durations are years.
 */
import { pool, type Leg, type Metrics } from './performance';

export type AssetClass = 'LOAN' | 'BOND' | 'EQUITY' | 'FUND';
export const ASSET_CLASSES: readonly AssetClass[] = ['LOAN', 'BOND', 'EQUITY', 'FUND'];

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

export interface PositionInput extends Omit<PositionRow, 'unrealized' | 'shareOfFund'> {}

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

// ---------- interests in other funds ----------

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

// ---------- small helpers ----------

const DAY = 86400000;
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / DAY);
export const yearsBetween = (from: string, to: string) => daysBetween(from, to) / 365.25;
const sum = (values: Array<number | null | undefined>) => values.reduce<number>((total, v) => total + (v ?? 0), 0);
const round = (n: number, d = 6) => Math.round(n * 10 ** d) / 10 ** d;

export function quarterOf(date: string): { label: string; end: string } {
  const year = Number(date.slice(0, 4));
  const q = Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1;
  const endMonth = q * 3;
  const end = new Date(Date.UTC(year, endMonth, 0)).toISOString().slice(0, 10);
  return { label: `${year} Q${q}`, end };
}

/** Quarter ends before the As Of date, oldest first, then the As Of date itself. */
export function historyDates(asOf: string, quarters = 12): string[] {
  const out: string[] = [];
  let { end } = quarterOf(asOf);
  if (end >= asOf) {
    const d = new Date(`${end}T00:00:00Z`);
    end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 2, 0)).toISOString().slice(0, 10);
  }
  for (let i = 0; i < quarters; i += 1) {
    out.unshift(end);
    const d = new Date(`${end}T00:00:00Z`);
    end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 2, 0)).toISOString().slice(0, 10);
  }
  out.push(asOf);
  return out;
}

// ---------- cash flows ----------

/**
 * How each cash flow type counts for the holder. The types are the CASHFLOW_TYPE list's values; a
 * type not named here counts by the sign of its holder amount, or as non-cash when it has none.
 */
const FLOW_BUCKET: Record<string, FlowBucket> = {
  PURCHASE: 'INVESTED', EXCHANGE_PURCHASE: 'INVESTED', PURCHASED_INTEREST: 'INVESTED', FUNDING: 'INVESTED', DRAW: 'INVESTED', CAPITAL_CALL: 'INVESTED', CONTRIBUTION: 'INVESTED',
  INTEREST: 'INCOME', DIVIDEND: 'INCOME', SOLD_INTEREST: 'INCOME',
  FEE: 'FEES', ORIGINATION_FEE: 'FEES', UPFRONT_FEE: 'FEES', COMMITMENT_FEE: 'FEES', EXIT_FEE: 'FEES', AMENDMENT_FEE: 'FEES', PREPAYMENT_FEE: 'FEES',
  REPAYMENT: 'PRINCIPAL', PAYDOWN: 'PRINCIPAL', AMORTIZATION: 'PRINCIPAL', PREPAYMENT: 'PRINCIPAL', SALE: 'PRINCIPAL', EXCHANGE_SALE: 'PRINCIPAL',
  DISTRIBUTION: 'DISTRIBUTION', RETURN_OF_CAPITAL: 'DISTRIBUTION',
  PIK: 'NON_CASH', REALIZED_GAIN: 'NON_CASH', LOAN_FUNDED_INTEREST: 'NON_CASH', UNREALIZED: 'NON_CASH', RESTRUCTURE_IN: 'NON_CASH', RESTRUCTURE_OUT: 'NON_CASH',
  TRANSFER_IN: 'NON_CASH', TRANSFER_OUT: 'NON_CASH', COMMITMENT_INCREASE: 'NON_CASH', COMMITMENT_DECREASE: 'NON_CASH',
  // Equity.
  TRANSACTION_COST: 'INVESTED', DEAL_COST: 'INVESTED', CAPITALIZED_COST: 'INVESTED', PRICE_ADJUSTMENT_PAID: 'INVESTED',
  CAPITAL_DISTRIBUTION: 'DISTRIBUTION', PRICE_ADJUSTMENT_RECEIVED: 'DISTRIBUTION',
  SHARE_REDEMPTION: 'PRINCIPAL', SHARE_BUYBACK: 'PRINCIPAL', TENDER_OFFER: 'PRINCIPAL',
  ESCROW_RELEASE: 'PRINCIPAL', HOLDBACK_RELEASE: 'PRINCIPAL', DEFERRED_CONSIDERATION: 'PRINCIPAL', EARNOUT: 'PRINCIPAL', EARN_OUT: 'PRINCIPAL', CONTINGENT_CONSIDERATION: 'PRINCIPAL',
  STOCK_SPLIT: 'NON_CASH', STOCK_DIVIDEND: 'NON_CASH', BONUS_ISSUE: 'NON_CASH', REVERSE_SPLIT: 'NON_CASH', SHARE_CONSOLIDATION: 'NON_CASH',
  DIVIDEND_DECLARED: 'NON_CASH', DIVIDEND_WRITE_OFF: 'NON_CASH', PIK_DIVIDEND: 'NON_CASH', DIVIDEND_IN_KIND: 'NON_CASH', WITHHOLDING_TAX: 'NON_CASH', DIVIDEND_TAX: 'NON_CASH',
  ESCROW_WRITE_OFF: 'NON_CASH', ESCROW_CLAIM: 'NON_CASH', WRITE_OFF: 'NON_CASH', WORTHLESS: 'NON_CASH', CONVERSION_IN: 'NON_CASH', CONVERSION_OUT: 'NON_CASH',
  EXERCISE_IN: 'INVESTED', WARRANT_EXERCISE: 'INVESTED', EXERCISE_OUT: 'NON_CASH', WARRANT_EXERCISED: 'NON_CASH',
};

/** Statuses that say the money has not moved yet. */
const NOT_SETTLED = new Set(['PROJECTED', 'SCHEDULED', 'PENDING', 'CANCELLED', 'FORECAST']);

export function classifyFlow(flow: CashFlowInput): { bucket: FlowBucket; signed: number } {
  const type = (flow.type || '').toUpperCase();
  const known = FLOW_BUCKET[type];
  if (NOT_SETTLED.has((flow.status || '').toUpperCase())) return { bucket: known ?? 'NON_CASH', signed: 0 };
  if (known === 'NON_CASH') return { bucket: known, signed: 0 };
  const size = Math.abs(flow.amount ?? flow.holderAmount ?? 0);
  if (known === 'INVESTED') return { bucket: known, signed: flow.holderAmount != null ? -Math.abs(flow.holderAmount) : -size };
  if (known) return { bucket: known, signed: flow.holderAmount != null ? Math.abs(flow.holderAmount) : size };
  if (flow.holderAmount != null) return { bucket: flow.holderAmount < 0 ? 'INVESTED' : 'INCOME', signed: flow.holderAmount };
  return { bucket: 'NON_CASH', signed: 0 };
}

export function cashFlowRows(flows: CashFlowInput[], fundOf: (positionId: string) => string, asOf: string): CashFlowRow[] {
  return flows
    .filter((f) => f.date && f.date <= asOf)
    .map((f) => ({ ...f, fundName: fundOf(f.positionId), ...classifyFlow(f) }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.name.localeCompare(b.name)));
}

export function quarterFlows(rows: CashFlowRow[]): QuarterFlows[] {
  const map = new Map<string, QuarterFlows>();
  for (const row of rows) {
    const { label, end } = quarterOf(row.date);
    const q = map.get(label) ?? { quarter: label, end, invested: 0, income: 0, fees: 0, principal: 0, distributions: 0, nonCash: 0, net: 0 };
    const size = Math.abs(row.signed);
    if (row.bucket === 'INVESTED') q.invested += size;
    else if (row.bucket === 'INCOME') q.income += size;
    else if (row.bucket === 'FEES') q.fees += size;
    else if (row.bucket === 'PRINCIPAL') q.principal += size;
    else if (row.bucket === 'DISTRIBUTION') q.distributions += size;
    else q.nonCash += Math.abs(row.amount ?? 0);
    q.net += row.signed;
    map.set(label, q);
  }
  return [...map.values()].sort((a, b) => (a.end < b.end ? -1 : 1));
}

// ---------- positions ----------

export function positionRows(inputs: PositionInput[]): PositionRow[] {
  return inputs.map((p) => ({
    ...p,
    unrealized: p.fairValue != null && p.cost != null ? p.fairValue - p.cost : null,
    shareOfFund: p.fairValue != null && p.fundBook ? (p.fairValue / p.fundBook) * 100 : null,
  })).sort((a, b) => (b.fairValue ?? 0) - (a.fairValue ?? 0) || a.fundName.localeCompare(b.fundName));
}

export function totalsOf(positions: PositionRow[]): SecurityBook['totals'] {
  const live = positions.filter((p) => !p.hypothetical);
  return {
    fairValue: sum(live.map((p) => p.fairValue)),
    cost: sum(live.map((p) => p.cost)),
    par: sum(live.map((p) => p.par)),
    unfunded: sum(live.map((p) => p.unfunded)),
    commitment: sum(live.map((p) => p.commitment)),
    shares: sum(live.map((p) => p.shares)),
    income: sum(live.map((p) => p.income)),
    unrealized: sum(live.map((p) => p.unrealized)),
    funds: new Set(live.map((p) => p.fundId).filter(Boolean)).size,
    positions: live.length,
  };
}

export function concentrationOf(positions: PositionRow[]): Concentration[] {
  const byFund = new Map<string, Concentration>();
  for (const p of positions) {
    if (p.hypothetical || !p.fundId || p.fairValue == null) continue;
    const c = byFund.get(p.fundId) ?? { fundId: p.fundId, fundName: p.fundName, fairValue: 0, fundBook: p.fundBook ?? 0, sharePct: null };
    c.fairValue += p.fairValue;
    byFund.set(p.fundId, c);
  }
  return [...byFund.values()]
    .map((c) => ({ ...c, sharePct: c.fundBook > 0 ? (c.fairValue / c.fundBook) * 100 : null }))
    .sort((a, b) => (b.sharePct ?? 0) - (a.sharePct ?? 0));
}

// ---------- returns ----------

/** Each position as a return leg: its cash flows to the As Of date and its fair value then. */
export function returnsOf(positions: PositionRow[], flows: CashFlowRow[], asOf: string): SecurityBook['returns'] {
  const legs = positions.filter((p) => !p.hypothetical).map((p) => {
    const own = flows.filter((f) => f.positionId === p.id && f.signed !== 0).map((f) => ({ date: f.date, amount: f.signed, recordId: f.id }));
    const leg: Leg = { open: null, close: p.fairValue ? { date: asOf, value: p.fairValue } : null, flows: own };
    return { p, leg };
  });
  return {
    total: pool(legs.map((l) => l.leg)),
    positions: legs.map(({ p, leg }) => ({ positionId: p.id, fundName: p.fundName, metrics: pool([leg]) })),
  };
}

// ---------- debt analytics ----------

/** Coupon dates from maturity back, after the settlement date, oldest first. */
export function couponSchedule(settle: string, maturity: string, perYear: number): string[] {
  const step = 12 / perYear;
  const out: string[] = [];
  const m = new Date(`${maturity}T00:00:00Z`);
  for (let k = 0; k < 400; k += 1) {
    const d = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() - Math.round(step * k), Math.min(m.getUTCDate(), 28)));
    const day = k === 0 ? maturity : d.toISOString().slice(0, 10);
    if (day <= settle) break;
    out.unshift(day);
  }
  return out;
}

export interface BondInputs { couponPct: number; price: number; settle: string; maturity: string; perYear: number }
export interface BondMath { ytm: number; macaulay: number; modified: number; convexity: number; dv01Per100: number; accrued: number; dirty: number; currentYield: number }

/**
 * Yield to maturity and its risk measures for a fixed coupon, from the clean price, on a 30/360
 * style period count (each coupon period is 1/perYear of a year; the first is the fraction left).
 * Returns null when the schedule is empty or the yield cannot be solved.
 */
export function bondMath({ couponPct, price, settle, maturity, perYear }: BondInputs): BondMath | null {
  if (!(price > 0) || !(perYear > 0) || maturity <= settle) return null;
  const dates = couponSchedule(settle, maturity, perYear);
  if (!dates.length) return null;
  const c = couponPct / perYear;
  const first = dates[0];
  const prev = new Date(`${first}T00:00:00Z`);
  const prevDay = new Date(Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth() - Math.round(12 / perYear), prev.getUTCDate())).toISOString().slice(0, 10);
  const periodDays = Math.max(1, daysBetween(prevDay, first));
  const frac = Math.min(1, Math.max(0, daysBetween(settle, first) / periodDays));
  const accrued = c * (1 - frac);
  const dirty = price + accrued;
  const times = dates.map((_, i) => frac + i);
  const flows = dates.map((_, i) => c + (i === dates.length - 1 ? 100 : 0));
  const pv = (y: number) => flows.reduce((s, f, i) => s + f / (1 + y / perYear) ** times[i], 0);
  let lo = -0.5;
  let hi = 2;
  if ((pv(lo) - dirty) * (pv(hi) - dirty) > 0) return null;
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2;
    if (pv(mid) > dirty) lo = mid; else hi = mid;
  }
  const y = (lo + hi) / 2;
  const g = 1 + y / perYear;
  let weighted = 0;
  let conv = 0;
  for (let i = 0; i < flows.length; i += 1) {
    const disc = flows[i] / g ** times[i];
    weighted += times[i] * disc;
    conv += times[i] * (times[i] + 1) * disc;
  }
  const macaulay = weighted / dirty / perYear;
  const modified = macaulay / g;
  const convexity = conv / dirty / (g * g) / (perYear * perYear);
  return {
    ytm: round(y * 100, 4),
    macaulay: round(macaulay, 4),
    modified: round(modified, 4),
    convexity: round(convexity, 4),
    dv01Per100: round((modified * dirty) / 10000, 6),
    accrued: round(accrued, 6),
    dirty: round(dirty, 6),
    currentYield: round((couponPct / price) * 100, 4),
  };
}

/** Payments a year from the record's frequency, or the asset class's usual one. */
export function paymentsPerYear(frequency: string | null, fallback: number): number {
  const f = (frequency || '').toUpperCase();
  if (/MONTH/.test(f)) return 12;
  if (/QUARTER/.test(f)) return 4;
  if (/SEMI/.test(f)) return 2;
  if (/ANNUAL|YEAR/.test(f)) return 1;
  const n = Number(f);
  return Number.isFinite(n) && n > 0 && n <= 12 ? n : fallback;
}

export interface DebtTerms {
  couponPct: number | null;
  spreadBps: number | null;
  fixed: boolean | null;
  maturity: string | null;
  frequency: string | null;
  price: number | null;
  priceDate: string | null;
  lien: string | null;
  pik: boolean;
  covLite: boolean | null;
  revolver: boolean;
  delayedDraw: boolean;
  defaulted: boolean;
  deferring: boolean;
  ccc: boolean;
  recoveryPct: number | null;
  ratings: Array<{ agency: string; code: string; value: string }>;
  /** Analytics on the record, by attribute code (YIELD_TO_MATURITY, MODIFIED_DURATION, ...). */
  onFile: Record<string, number>;
}

const onFileOr = (onFile: Record<string, number>, code: string, worked: number | null, note?: string): Measure =>
  onFile[code] != null ? { value: onFile[code], basis: 'ON_FILE', code } : worked != null ? { value: worked, basis: 'WORKED_OUT', code: null, note } : { value: null, basis: 'NONE', code: null };

export function debtRisk(terms: DebtTerms, positions: PositionRow[], asOf: string, assetClass: AssetClass): DebtRisk {
  const perYear = paymentsPerYear(terms.frequency, assetClass === 'BOND' ? 2 : 4);
  const floating = terms.fixed === false || (terms.fixed == null && terms.spreadBps != null && terms.couponPct == null);
  const couponType: DebtRisk['couponType'] = terms.fixed === true || (!floating && terms.couponPct != null) ? 'FIXED' : floating ? 'FLOATING' : null;
  const years = terms.maturity && terms.maturity > asOf ? yearsBetween(asOf, terms.maturity) : terms.maturity ? 0 : null;
  const live = positions.filter((p) => !p.hypothetical);
  // A price on the security wins; otherwise the positions' prices weighted by par.
  const weighted = (pick: (p: PositionRow) => number | null, weight: (p: PositionRow) => number | null) => {
    let top = 0; let bottom = 0;
    for (const p of live) { const v = pick(p); const w = weight(p); if (v != null && w) { top += v * w; bottom += w; } }
    return bottom ? top / bottom : null;
  };
  const price = terms.price ?? weighted((p) => p.price, (p) => p.par ?? p.fairValue);
  const math = couponType === 'FIXED' && terms.couponPct != null && price != null && terms.maturity
    ? bondMath({ couponPct: terms.couponPct, price, settle: asOf, maturity: terms.maturity, perYear })
    : null;
  // A floating coupon: the spread plus the discount to par spread over the years left (the simple street convention).
  const stm = couponType === 'FLOATING' && terms.spreadBps != null && price != null && years && years > 0
    ? round(terms.spreadBps + ((100 - price) / years) * 100, 1)
    : null;
  const fixedCurrent = couponType === 'FIXED' && terms.couponPct != null && price ? round((terms.couponPct / price) * 100, 4) : null;
  const dv01 = onFileOr(terms.onFile, 'DV01', math?.dv01Per100 ?? null);
  const par = sum(live.map((p) => p.par));
  return {
    couponType,
    couponPct: terms.couponPct,
    spreadBps: terms.spreadBps,
    maturity: terms.maturity,
    yearsToMaturity: years != null ? round(years, 2) : null,
    paymentsPerYear: perYear,
    price,
    priceDate: terms.priceDate,
    yieldToMaturity: onFileOr(terms.onFile, 'YIELD_TO_MATURITY', math?.ytm ?? null),
    currentYield: onFileOr(terms.onFile, 'CURRENT_YIELD', math?.currentYield ?? fixedCurrent),
    spreadToMaturityBps: onFileOr(terms.onFile, 'SPREAD_TO_MATURITY_BPS', stm, stm != null ? 'Spread plus the discount to par spread evenly over the years left.' : undefined),
    macaulayDuration: onFileOr(terms.onFile, 'MACAULAY_DURATION', math?.macaulay ?? null),
    modifiedDuration: onFileOr(terms.onFile, 'MODIFIED_DURATION', math?.modified ?? null),
    convexity: onFileOr(terms.onFile, 'CONVEXITY', math?.convexity ?? null),
    dv01Per100: dv01,
    dv01Holdings: dv01.value != null && par ? round((dv01.value * par) / 100, 2) : null,
    rateResetYears: couponType === 'FLOATING' ? round(1 / perYear, 2) : null,
    lien: terms.lien,
    ratings: terms.ratings,
    pik: terms.pik,
    covLite: terms.covLite,
    revolver: terms.revolver,
    delayedDraw: terms.delayedDraw,
    defaulted: terms.defaulted,
    deferring: terms.deferring,
    nonAccrualPositions: live.filter((p) => p.nonAccrual).length,
    ccc: terms.ccc,
    recoveryPct: terms.recoveryPct,
    leverage: weighted((p) => p.leverage, (p) => p.fairValue),
    unfunded: sum(live.map((p) => p.unfunded)),
  };
}

// ---------- equity analytics ----------

/** Period returns of a price series (oldest first), skipping gaps. */
export function periodReturns(prices: Array<{ date: string; price: number | null }>): Array<{ date: string; r: number }> {
  const out: Array<{ date: string; r: number }> = [];
  let prev: number | null = null;
  for (const p of prices) {
    if (p.price != null && p.price > 0) {
      if (prev != null) out.push({ date: p.date, r: p.price / prev - 1 });
      prev = p.price;
    }
  }
  return out;
}

/** Annualized volatility, percent, from period returns spaced `days` apart on average. Needs four returns. */
export function volatility(prices: Array<{ date: string; price: number | null }>): number | null {
  const rs = periodReturns(prices);
  if (rs.length < 4) return null;
  const known = prices.filter((p) => p.price != null && p.price > 0);
  const span = daysBetween(known[0].date, known[known.length - 1].date);
  const perYear = span > 0 ? 365.25 / (span / rs.length) : 4;
  const mean = rs.reduce((s, x) => s + x.r, 0) / rs.length;
  const variance = rs.reduce((s, x) => s + (x.r - mean) ** 2, 0) / (rs.length - 1);
  return round(Math.sqrt(variance * perYear) * 100, 2);
}

export function maxDrawdown(prices: Array<{ date: string; price: number | null }>): number | null {
  let peak: number | null = null;
  let worst = 0;
  let seen = 0;
  for (const p of prices) {
    if (p.price == null || p.price <= 0) continue;
    seen += 1;
    if (peak == null || p.price > peak) peak = p.price;
    worst = Math.min(worst, p.price / peak - 1);
  }
  return seen >= 2 ? round(worst * 100, 2) : null;
}

export function equityRisk(input: { history: HistoryPoint[]; positions: PositionRow[]; price: number | null; sharesOutstanding: number | null; onFile: Record<string, number>; names: Record<string, string> }): EquityRisk {
  const live = input.positions.filter((p) => !p.hypothetical);
  const prices = input.history.map((h) => ({ date: h.date, price: h.price }));
  const shares = sum(live.map((p) => p.shares)) || null;
  const cost = sum(live.map((p) => p.cost));
  const lastPrice = input.price ?? [...prices].reverse().find((p) => p.price != null)?.price ?? null;
  const costPerShare = shares && cost ? cost / shares : null;
  const vol = volatility(prices);
  const dd = maxDrawdown(prices);
  return {
    price: lastPrice,
    volatility: onFileOr(input.onFile, 'ANNUALIZED_VOLATILITY', vol),
    maxDrawdown: onFileOr(input.onFile, 'MAX_DRAWDOWN', dd),
    returnOnCost: lastPrice != null && costPerShare ? round((lastPrice / costPerShare - 1) * 100, 2) : null,
    ownershipPct: shares && input.sharesOutstanding ? round((shares / input.sharesOutstanding) * 100, 4) : null,
    sharesHeld: shares,
    sharesOutstanding: input.sharesOutstanding,
    onFile: Object.entries(input.onFile)
      .filter(([code]) => !['ANNUALIZED_VOLATILITY', 'MAX_DRAWDOWN'].includes(code))
      .map(([code, value]) => ({ code, name: input.names[code] ?? code, value })),
  };
}

// ---------- interests in other funds ----------

export function statementOf(s: StatementInput): Statement {
  const parts = [s.beginning, s.contributions, s.distributions, s.managementFees, s.expenses, s.income, s.realized, s.unrealized, s.carry];
  const rolled = s.beginning == null ? null
    : (s.beginning ?? 0) + (s.contributions ?? 0) - (s.distributions ?? 0) - (s.managementFees ?? 0) - (s.expenses ?? 0)
      + (s.income ?? 0) + (s.realized ?? 0) + (s.unrealized ?? 0) - (s.carry ?? 0);
  const netChange = parts.slice(3).some((v) => v != null)
    ? (s.income ?? 0) + (s.realized ?? 0) + (s.unrealized ?? 0) - (s.managementFees ?? 0) - (s.expenses ?? 0) - (s.carry ?? 0)
    : null;
  return {
    ...s,
    rolled: rolled != null ? round(rolled, 2) : null,
    unexplained: rolled != null && s.ending != null ? round(s.ending - rolled, 2) : null,
    ownershipPct: s.ending != null && s.fundNav ? round((s.ending / s.fundNav) * 100, 4) : null,
    netChange: netChange != null ? round(netChange, 2) : null,
  };
}

function slices(holdings: Holding[], key: (h: Holding) => string | null): Slice[] {
  const total = sum(holdings.map((h) => h.ourValue));
  const map = new Map<string, Slice>();
  for (const h of holdings) {
    const k = key(h) || 'Not stated';
    const s = map.get(k) ?? { key: k, ourValue: 0, sharePct: null, holdings: 0 };
    s.ourValue += h.ourValue ?? 0;
    s.holdings += 1;
    map.set(k, s);
  }
  return [...map.values()].map((s) => ({ ...s, ourValue: round(s.ourValue, 2), sharePct: total ? round((s.ourValue / total) * 100, 2) : null })).sort((a, b) => b.ourValue - a.ourValue);
}

export function fundInterest(input: {
  statements: StatementInput[];
  holdings: HoldingInput[];
  flows: CashFlowRow[];
  positions: PositionRow[];
  asOf: string;
}): FundInterest {
  const statements = input.statements.filter((s) => s.periodEnd <= input.asOf).map(statementOf).sort((a, b) => (a.periodEnd < b.periodEnd ? 1 : -1));
  const latest = statements[0] ?? null;
  const live = input.positions.filter((p) => !p.hypothetical);
  const commitment = latest?.commitment ?? (sum(live.map((p) => p.commitment)) || null);
  const calls = input.flows.filter((f) => f.bucket === 'INVESTED');
  const dists = input.flows.filter((f) => f.bucket === 'DISTRIBUTION' || f.bucket === 'PRINCIPAL' || f.bucket === 'INCOME');
  const called = sum(calls.map((f) => -f.signed)) || (latest?.contributedItd ?? 0);
  const distributed = sum(dists.map((f) => f.signed)) || (latest?.distributedItd ?? 0);
  const after = (f: CashFlowRow) => latest != null && f.date > latest.periodEnd;
  const callsSinceNav = sum(calls.filter(after).map((f) => -f.signed));
  const distributionsSinceNav = sum(dists.filter(after).map((f) => f.signed));
  const adjustedNav = latest?.ending != null ? round(latest.ending + callsSinceNav - distributionsSinceNav, 2) : (sum(live.map((p) => p.fairValue)) || null);
  const unfunded = commitment != null ? round(commitment - called, 2) : latest?.unfunded ?? null;
  const share = latest?.ownershipPct != null ? latest.ownershipPct / 100 : null;
  const latestHoldings = latest ? input.holdings.filter((h) => h.statementId === latest.id) : [];
  const fundTotal = sum(latestHoldings.map((h) => h.fundFairValue));
  const holdings: Holding[] = latestHoldings.map((h) => ({
    ...h,
    ourValue: h.fundFairValue != null && share != null ? round(h.fundFairValue * share, 2) : null,
    sharePct: h.fundFairValue != null && fundTotal ? round((h.fundFairValue / fundTotal) * 100, 2) : null,
    moic: h.fundFairValue != null && h.fundCost ? round(h.fundFairValue / h.fundCost, 2) : null,
  })).sort((a, b) => (b.fundFairValue ?? 0) - (a.fundFairValue ?? 0));
  const levered = holdings.filter((h) => h.netLeverage != null && h.fundFairValue);
  const levWeight = sum(levered.map((h) => h.fundFairValue));
  const legs: Leg[] = [{ open: null, close: adjustedNav ? { date: input.asOf, value: adjustedNav } : null, flows: [...calls, ...dists].map((f) => ({ date: f.date, amount: f.signed, recordId: f.id })) }];
  const metrics = pool(legs);
  return {
    statements,
    latest,
    commitment,
    called: round(called, 2),
    distributed: round(distributed, 2),
    unfunded,
    adjustedNav,
    navDate: latest?.periodEnd ?? null,
    callsSinceNav: round(callsSinceNav, 2),
    distributionsSinceNav: round(distributionsSinceNav, 2),
    dpi: called ? round(distributed / called, 4) : null,
    rvpi: called && adjustedNav != null ? round(adjustedNav / called, 4) : null,
    tvpi: called && adjustedNav != null ? round((distributed + adjustedNav) / called, 4) : null,
    irr: metrics.irr,
    navAgeDays: latest ? daysBetween(latest.periodEnd, input.asOf) : null,
    holdings,
    holdingsDate: latest && holdings.length ? latest.periodEnd : null,
    lookThrough: {
      bySector: slices(holdings, (h) => h.sector),
      byGeography: slices(holdings, (h) => h.geography),
      byAssetType: slices(holdings, (h) => h.assetType),
      covered: latest?.fundNav && fundTotal ? round((fundTotal / latest.fundNav) * 100, 2) : null,
      weightedLeverage: levWeight ? round(levered.reduce((s, h) => s + (h.netLeverage ?? 0) * (h.fundFairValue ?? 0), 0) / levWeight, 2) : null,
    },
  };
}

// ---------- flags ----------

export function securityFlags(book: Omit<SecurityBook, 'flags' | 'errors'>): Flag[] {
  const out: Flag[] = [];
  const add = (severity: Severity, area: FlagArea, text: string) => out.push({ severity, area, text });
  const live = book.positions.filter((p) => !p.hypothetical);
  if (!live.length) add('INFO', 'positions', 'No fund holds this security at the As Of date.');
  const d = book.debt;
  if (d) {
    if (d.defaulted) add('HIGH', 'risk', 'The security is marked as defaulted.');
    if (d.nonAccrualPositions) add('HIGH', 'risk', `${d.nonAccrualPositions} ${d.nonAccrualPositions === 1 ? 'position is' : 'positions are'} on non-accrual.`);
    if (d.deferring) add('WARN', 'risk', 'The issuer is deferring interest.');
    if (d.ccc) add('WARN', 'risk', 'Rated CCC or below.');
    if (d.price != null && d.price < 90) add('WARN', 'risk', `Priced at ${d.price.toFixed(2)}, more than ten points below par.`);
    if (d.yearsToMaturity != null && d.yearsToMaturity <= 1 && d.yearsToMaturity >= 0) add('WARN', 'terms', `Matures within a year (${d.maturity}).`);
    if (d.maturity && d.maturity < book.asOfDate) add('WARN', 'terms', `The maturity date (${d.maturity}) has passed and positions are still held.`);
    if (d.unfunded > 0) add('INFO', 'positions', 'Part of the commitment is still unfunded and can be drawn.');
    if (d.leverage != null && d.leverage >= 6) add('WARN', 'risk', `The issuer is levered ${d.leverage.toFixed(1)}x.`);
  }
  const e = book.equity;
  if (e && e.maxDrawdown.value != null && e.maxDrawdown.value <= -25) add('WARN', 'risk', `The price has fallen ${Math.abs(e.maxDrawdown.value).toFixed(0)}% from a peak in the period shown.`);
  for (const c of book.concentration) {
    if (c.sharePct != null && c.sharePct >= 10) add('WARN', 'risk', `${c.fundName}: ${c.sharePct.toFixed(1)}% of its book is in this security.`);
  }
  const f = book.fund;
  if (f) {
    if (!f.latest) add('WARN', 'statements', 'No statement from the fund on or before the As Of date.');
    if (f.navAgeDays != null && f.navAgeDays > 135) add('WARN', 'statements', `The latest NAV is ${f.navAgeDays} days old (${f.navDate}).`);
    for (const s of f.statements) {
      if (s.unexplained != null && Math.abs(s.unexplained) > Math.max(1000, Math.abs(s.ending ?? 0) * 0.001)) {
        add('WARN', 'statements', `The ${s.periodEnd} statement does not roll forward: its ending NAV differs from the movements by ${Math.round(s.unexplained).toLocaleString('en-US')}.`);
      }
    }
    if (f.latest && !f.holdings.length) add('INFO', 'lookthrough', 'The latest statement lists no underlying holdings.');
    if (f.unfunded != null && f.commitment && f.unfunded / f.commitment > 0.5) add('INFO', 'capital', 'More than half of the commitment is still to be called.');
    const top = f.holdings[0];
    if (top?.sharePct != null && top.sharePct >= 15) add('WARN', 'lookthrough', `${top.name} is ${top.sharePct.toFixed(1)}% of the fund's holdings.`);
  }
  const rank: Record<Severity, number> = { HIGH: 0, WARN: 1, INFO: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
