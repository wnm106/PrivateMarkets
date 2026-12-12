/**
 * What a business development company's numbers say, worked out the way a BDC reports them to
 * the street. Pure functions of the figures it filed (BDC_QUARTER), its instruments
 * (BDC_FINANCING and CREDIT_FACILITY) and the adviser's terms on the fund (BDC_*); the loads are in
 * bdc-book-store.ts. Nothing here reads the database, so the surface, the assistant and the tests
 * all get the same answer.
 *
 * Conventions: amounts are dollars, per-share amounts are dollars per share, percentages are
 * percent (1.5 means 1.5 percent), yields are annualized from the quarter (times four), and
 * leverage is a multiple of net assets (1.07 means 1.07x).
 */

/** The adviser's terms and the limits on the fund. */
export interface BdcTerms {
  baseFeePct: number | null;
  baseFeeBasis: string | null;
  hurdleQtrPct: number | null;
  incentiveIncomePct: number | null;
  incentiveCgPct: number | null;
  minAssetCoveragePct: number | null;
  targetDeLow: number | null;
  targetDeHigh: number | null;
  taxYearEndMonth: number | null;
}

/** One quarter as filed. Every figure is the BDC's own; null when the filing does not give it. */
export interface QuarterInput {
  id: string;
  name: string;
  periodEnd: string;
  filed: string | null;
  form: string | null;
  interestIncome: number | null;
  pikIncome: number | null;
  dividendIncome: number | null;
  feeIncome: number | null;
  interestExpense: number | null;
  baseFee: number | null;
  incentiveFee: number | null;
  feeWaiver: number | null;
  adminExpense: number | null;
  otherExpense: number | null;
  taxExpense: number | null;
  realizedGain: number | null;
  unrealizedChange: number | null;
  cgIncentiveFee: number | null;
  totalAssets: number | null;
  investmentsFv: number | null;
  investmentsCost: number | null;
  cash: number | null;
  netAssets: number | null;
  debt: number | null;
  sbaDebt: number | null;
  preferred: number | null;
  sharesOutstanding: number | null;
  weightedShares: number | null;
  sharePrice: number | null;
  sharesIssued: number | null;
  issueProceeds: number | null;
  sharesRepurchased: number | null;
  repurchaseCost: number | null;
  divBasePs: number | null;
  divSupplementalPs: number | null;
  divSpecialPs: number | null;
  portfolioCompanies: number | null;
  debtYieldCostPct: number | null;
  firstLienPct: number | null;
  floatingRatePct: number | null;
  nonAccrualCost: number | null;
  nonAccrualFv: number | null;
  newCommitments: number | null;
  fundings: number | null;
  repayments: number | null;
  taxableIncome: number | null;
  capGainNetIncome: number | null;
  spillover: number | null;
  charOrdinaryPct: number | null;
  charQualifiedPct: number | null;
  charCapGainPct: number | null;
  charRocPct: number | null;
  qualifyingAssetsPct: number | null;
  ricGoodIncomePct: number | null;
  ricDiversifiedPct: number | null;
  ricLargestIssuerPct: number | null;
}

export type Status = 'PASS' | 'NEAR' | 'FAIL' | 'NO_DATA';

export interface FeeCheck {
  /** What the adviser's terms give for the quarter. */
  expected: number | null;
  reported: number | null;
  difference: number | null;
  /** MATCH within 2% (or $100,000), else DIFFERS; NO_DATA when a term or figure is missing. */
  status: 'MATCH' | 'DIFFERS' | 'NO_DATA';
  /** The amounts the expected fee is worked out from. */
  basis: number | null;
}

export interface IncentiveCheck extends FeeCheck {
  /** Pre-incentive fee NII over net assets at the start of the quarter, percent for the quarter. */
  returnPct: number | null;
  hurdlePct: number | null;
  catchUpPct: number | null;
  zone: 'BELOW_HURDLE' | 'CATCH_UP' | 'ABOVE_CATCH_UP' | null;
}

export interface Quarter extends QuarterInput {
  label: string;
  /** Total investment income. */
  tii: number;
  /** Expenses before waivers. */
  grossExpenses: number;
  /** Expenses after waivers. */
  netExpenses: number;
  /** NII before both adviser fees: income less interest, administration, other expenses and taxes. */
  preFeeNii: number;
  /** NII after the base fee and before the income incentive fee (the hurdle is tested on it). */
  preIncentiveNii: number;
  /** Net investment income: after both fees and any waiver. */
  nii: number;
  /** Net increase in net assets from operations: NII plus realized and unrealized gains, less the capital gains incentive fee. */
  netIncrease: number;
  /** The adviser's fees after waivers. */
  adviserFees: number;
  /** Adviser fees as a share of total investment income. */
  feeLoadPct: number | null;
  perShare: {
    tii: number | null; preFeeNii: number | null; nii: number | null; netIncrease: number | null;
    nav: number | null; priorNav: number | null;
    dividendBase: number; dividendSupplemental: number; dividendSpecial: number; dividendTotal: number;
  };
  /** NII per share over the dividend per share, percent. */
  coverage: { base: number | null; total: number | null };
  /** Annualized yields, percent. */
  yields: {
    debtYieldCost: number | null;
    incomeOnInvestments: number | null;
    preFeeNiiOnNav: number | null;
    preIncentiveNiiOnNav: number | null;
    niiOnNav: number | null;
    netIncreaseOnNav: number | null;
    baseFeeDrag: number | null;
    incentiveFeeDrag: number | null;
    dividendOnNav: number | null;
    dividendOnPrice: number | null;
    costOfDebt: number | null;
  };
  priceToNav: number | null;
  /** Total return for the quarter, in percent: on NAV per share, and on the share price, each with the dividends declared. */
  totalReturn: { nav: number | null; market: number | null };
  leverage: {
    debtToEquity: number | null;
    netDebtToEquity: number | null;
    /** Total assets less liabilities other than senior securities, over senior securities representing debt (SBA debentures left out), percent. */
    assetCoverage: number | null;
    /** The same over debt and preferred stock together, percent. */
    assetCoverageWithPreferred: number | null;
  };
  nonAccrual: { costPct: number | null; fvPct: number | null };
  netDeployment: number | null;
  distributions: number | null;
  avgNetAssets: number | null;
  avgInvestments: number | null;
  /** NAV per share at the start, the moves in the quarter, and NAV per share at the end. */
  navBridge: Array<{ key: string; label: string; perShare: number | null }>;
  feeChecks: { base: FeeCheck; incentive: IncentiveCheck };
}

export interface InstrumentInput {
  id: string;
  name: string;
  domain: 'CREDIT_FACILITY' | 'BDC_FINANCING';
  type: string | null;
  secured: boolean | null;
  inAssetCoverage: boolean | null;
  holder: string | null;
  commitment: number | null;
  outstanding: number | null;
  borrowingBase: number | null;
  rateType: string | null;
  couponPct: number | null;
  benchmark: string | null;
  spreadBps: number | null;
  issued: string | null;
  maturity: string | null;
  rating: string | null;
}

export interface Instrument extends InstrumentInput {
  typeLabel: string;
  preferred: boolean;
  floating: boolean;
  /** Commitment not drawn, for a facility. */
  undrawn: number | null;
  /** Share of debt and preferred together. */
  sharePct: number | null;
  yearsToMaturity: number | null;
  dueWithinYear: boolean;
  /** Where it ranks in the stack, from 1 (paid first). */
  layer: Layer;
}

export type Layer = 'SECURED' | 'UNSECURED' | 'SBA' | 'PREFERRED';

export interface CapitalStructure {
  instruments: Instrument[];
  debt: number;
  preferred: number;
  coveredDebt: number;
  sbaDebt: number;
  secured: number;
  unsecured: number;
  fixed: number;
  floating: number;
  unsecuredPct: number | null;
  fixedPct: number | null;
  undrawn: number;
  liquidity: number | null;
  weightedFixedCouponPct: number | null;
  weightedFloatingSpreadBps: number | null;
  weightedYearsToMaturity: number | null;
  dueWithinYear: number;
  ladder: Array<{ year: string; amount: number }>;
  /** The capitalization from the most senior claim to common equity. */
  stack: Array<{ layer: Layer | 'EQUITY'; label: string; amount: number; sharePct: number | null }>;
  netAssets: number | null;
  cash: number | null;
  debtToEquity: number | null;
  netDebtToEquity: number | null;
  assetCoverage: number | null;
  assetCoverageWithPreferred: number | null;
  minAssetCoverage: number | null;
  /** Debt the BDC could still add before asset coverage reaches the minimum. */
  debtCapacity: number | null;
  /** How far net assets could fall before asset coverage reaches the minimum, percent of net assets. */
  navCushionPct: number | null;
  targetDeLow: number | null;
  targetDeHigh: number | null;
  /** Debt the latest quarter reported, and how far the instruments on record differ from it. */
  reportedDebt: number | null;
  reportedDifference: number | null;
  asOfQuarter: string | null;
}

/**
 * One RIC or BDC quarter-end test, as the compliance engine scored it. The tests are compliance
 * rules (supabase/seed/bdc_compliance_rules.sql) anchored on the fund; the book reads each rule's
 * latest result on or before the As Of date, known by the Knowledge date, and works out nothing
 * itself.
 */
export interface RegulatoryTest {
  /** The rule's metadata.bdc_test: which test this is. */
  key: string;
  ruleId: string;
  ruleCode: string;
  label: string;
  /** What the statute requires and how the value is read: the rule's description. */
  rule: string;
  statute: string | null;
  /** The stored result, or null when the fund has no result for the rule by the As Of date. */
  resultId: string | null;
  /** The As Of date the result was scored for, and when it was scored. */
  scoredAsOf: string | null;
  scoredAt: string | null;
  /** The quarter the result read: the latest quarter on file on or before scoredAsOf. */
  quarterLabel: string | null;
  quarterId: string | null;
  /** True when the result read an earlier quarter than the latest one on file at the As Of date. */
  behind: boolean;
  value: number | null;
  /** The fund's target: the hard limit, and the warning level inside it. */
  limit: number | null;
  warning: number | null;
  direction: 'MIN' | 'MAX';
  cushion: number | null;
  status: Status;
  /** The engine's own status: PASS, SOFT_BREACH, HARD_BREACH or NO_DATA. */
  engineStatus: string | null;
  /** The amounts the result was worked out from, as the engine stored them. */
  terms: Array<{ side: 'numerator' | 'denominator'; label: string; value: number | null; sign: number; attributeCode: string | null }>;
  /** Set when the test is not scored for this fund, saying why. */
  note: string | null;
}

/** A BDC test rule as the book reads it from compliance.rules. */
export interface TestRuleInput {
  id: string;
  code: string;
  name: string;
  description: string | null;
  clientId: string | null;
  metadata: Record<string, unknown> | null;
  direction: 'MIN' | 'MAX';
}

/** A stored result as compliance.latest_results_as_of returns it. */
export interface TestResultInput {
  id: string;
  ruleId: string;
  asOfDate: string;
  evaluatedAt: string | null;
  computed: number | null;
  soft: number | null;
  hard: number | null;
  direction: string | null;
  status: string | null;
  terms: Array<{ side?: string; label?: string; value?: number | null; sign?: number; attributeCode?: string | null }> | null;
}

export interface TaxYear {
  year: string;
  quarters: number;
  complete: boolean;
  taxableIncome: number;
  capitalGain: number;
  distributions: number;
  /** Distributions declared over taxable income, percent. */
  distributedPct: number | null;
  /** 90 percent of taxable income: what the BDC must distribute to keep RIC status. */
  requirement90: number;
  /**
   * Dividends declared in the next tax year that can count for this one (spillback, Code section
   * 855): declared by the extended due date of the return, about nine months after the year ends.
   * Only what the year still needs is counted.
   */
  spillback: number;
  meets90: Status;
  /** 98 percent of ordinary income and 98.2 percent of capital gain net income: what avoids the 4 percent excise tax. */
  exciseRequired: number;
  exciseShortfall: number;
  exciseTaxEstimate: number;
  spilloverEnd: number | null;
  spilloverPerShare: number | null;
  /** How many quarters of the base dividend the spillover would pay. */
  spilloverQuarters: number | null;
  character: { ordinary: number | null; qualified: number | null; capitalGain: number | null; returnOfCapital: number | null };
}

export interface Flag {
  key: string;
  severity: 'HIGH' | 'MEDIUM' | 'INFO';
  tab: 'quarter' | 'earnings' | 'dividends' | 'tax' | 'capital';
  text: string;
}

const ANNUAL = 4;
const sum = (xs: Array<number | null | undefined>) => xs.reduce<number>((a, b) => a + (b ?? 0), 0);
const div = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b) || b === 0 ? null : a / b);
const pct = (a: number | null | undefined, b: number | null | undefined) => { const r = div(a, b); return r == null ? null : r * 100; };
const avg = (a: number | null | undefined, b: number | null | undefined) => (a == null ? b ?? null : b == null ? a : (a + b) / 2);
const ann = (x: number | null) => (x == null ? null : x * ANNUAL);

export function quarterLabel(periodEnd: string): string {
  const [y, m] = periodEnd.split('-').map(Number);
  return `Q${Math.ceil(m / 3)} ${y}`;
}

export function yearsBetween(from: string, to: string | null): number | null {
  if (!to) return null;
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? (b - a) / (365.25 * 86400000) : null;
}

function feeCheck(expected: number | null, reported: number | null, basis: number | null): FeeCheck {
  if (expected == null || reported == null) return { expected, reported, difference: null, status: 'NO_DATA', basis };
  const difference = reported - expected;
  const tolerance = Math.max(100000, Math.abs(expected) * 0.02);
  return { expected, reported, difference, status: Math.abs(difference) <= tolerance ? 'MATCH' : 'DIFFERS', basis };
}

/**
 * The base fee the terms give: the annual rate over four, on the average of the quarter's opening
 * and closing basis (gross assets, gross assets less cash, or net assets).
 */
export function expectedBaseFee(q: QuarterInput, prev: QuarterInput | null, terms: BdcTerms): FeeCheck {
  const basisOf = (x: QuarterInput | null) => {
    if (!x) return null;
    if (terms.baseFeeBasis === 'NET_ASSETS') return x.netAssets;
    if (terms.baseFeeBasis === 'GROSS_ASSETS_EX_CASH') return x.totalAssets == null ? null : x.totalAssets - (x.cash ?? 0);
    return x.totalAssets;
  };
  const basis = avg(basisOf(prev), basisOf(q));
  const expected = basis == null || terms.baseFeePct == null ? null : basis * terms.baseFeePct / 100 / ANNUAL;
  return feeCheck(expected, q.baseFee, basis);
}

/**
 * The income incentive fee the terms give, with a full catch-up: nothing while pre-incentive fee NII
 * earns no more than the hurdle on opening net assets; all of the excess while it is in the catch-up
 * (up to the hurdle over one less the rate); the rate times all of it above that.
 */
export function expectedIncentiveFee(preIncentiveNii: number, openingNetAssets: number | null, terms: BdcTerms, reported: number | null): IncentiveCheck {
  const h = terms.hurdleQtrPct, rate = terms.incentiveIncomePct;
  const returnPct = pct(preIncentiveNii, openingNetAssets);
  if (h == null || rate == null || returnPct == null || openingNetAssets == null) {
    return { ...feeCheck(null, reported, openingNetAssets), returnPct, hurdlePct: h, catchUpPct: null, zone: null };
  }
  const catchUpPct = h / (1 - rate / 100);
  let expected: number;
  let zone: IncentiveCheck['zone'];
  if (returnPct <= h) { expected = 0; zone = 'BELOW_HURDLE'; }
  else if (returnPct <= catchUpPct) { expected = (returnPct - h) / 100 * openingNetAssets; zone = 'CATCH_UP'; }
  else { expected = rate / 100 * preIncentiveNii; zone = 'ABOVE_CATCH_UP'; }
  return { ...feeCheck(expected, reported, openingNetAssets), returnPct, hurdlePct: h, catchUpPct, zone };
}

/** One filed quarter with everything the street reads off it. `prev` is the quarter before, for opening balances. */
export function deriveQuarter(q: QuarterInput, prev: QuarterInput | null, terms: BdcTerms): Quarter {
  const tii = sum([q.interestIncome, q.pikIncome, q.dividendIncome, q.feeIncome]);
  const operating = sum([q.interestExpense, q.adminExpense, q.otherExpense, q.taxExpense]);
  const grossExpenses = operating + sum([q.baseFee, q.incentiveFee]);
  const netExpenses = grossExpenses - (q.feeWaiver ?? 0);
  const preFeeNii = tii - operating;
  const preIncentiveNii = preFeeNii - (q.baseFee ?? 0);
  const nii = preIncentiveNii - (q.incentiveFee ?? 0) + (q.feeWaiver ?? 0);
  const netIncrease = nii + (q.realizedGain ?? 0) + (q.unrealizedChange ?? 0) - (q.cgIncentiveFee ?? 0);
  const adviserFees = sum([q.baseFee, q.incentiveFee]) - (q.feeWaiver ?? 0);
  const shares = q.weightedShares ?? q.sharesOutstanding;
  const ps = (x: number | null) => div(x, shares);
  const nav = div(q.netAssets, q.sharesOutstanding);
  const priorNav = prev ? div(prev.netAssets, prev.sharesOutstanding) : null;
  const dividendBase = q.divBasePs ?? 0, dividendSupplemental = q.divSupplementalPs ?? 0, dividendSpecial = q.divSpecialPs ?? 0;
  const dividendTotal = dividendBase + dividendSupplemental + dividendSpecial;
  const niiPs = ps(nii);
  const avgNetAssets = avg(prev?.netAssets, q.netAssets);
  const avgInvestments = avg(prev?.investmentsFv, q.investmentsFv);
  const avgDebt = avg(prev?.debt, q.debt);
  const coveredDebt = q.debt == null ? null : q.debt - (q.sbaDebt ?? 0);
  const coverageBase = q.netAssets == null || coveredDebt == null ? null : q.netAssets + coveredDebt + (q.preferred ?? 0);
  const distributions = q.sharesOutstanding == null ? null : dividendTotal * q.sharesOutstanding;

  // NAV per share from the start to the end of the quarter. Shares issued or bought back move it
  // too: whatever the other lines do not explain is shown as such, not hidden in them.
  const navBridge: Quarter['navBridge'] = [];
  if (priorNav != null && nav != null) {
    const gains = ps((q.realizedGain ?? 0) + (q.unrealizedChange ?? 0) - (q.cgIncentiveFee ?? 0));
    const explained = (niiPs ?? 0) - dividendTotal + (gains ?? 0);
    navBridge.push(
      { key: 'start', label: 'NAV per share at the start', perShare: priorNav },
      { key: 'nii', label: 'Net investment income', perShare: niiPs },
      { key: 'dividends', label: 'Dividends declared', perShare: -dividendTotal },
      { key: 'gains', label: 'Net realized and unrealized gains (losses)', perShare: gains },
      { key: 'shares', label: 'Share issuance, buybacks and other', perShare: nav - priorNav - explained },
      { key: 'end', label: 'NAV per share at the end', perShare: nav },
    );
  }

  return {
    ...q,
    label: quarterLabel(q.periodEnd),
    tii, grossExpenses, netExpenses, preFeeNii, preIncentiveNii, nii, netIncrease, adviserFees,
    feeLoadPct: pct(adviserFees, tii),
    perShare: { tii: ps(tii), preFeeNii: ps(preFeeNii), nii: niiPs, netIncrease: ps(netIncrease), nav, priorNav, dividendBase, dividendSupplemental, dividendSpecial, dividendTotal },
    coverage: { base: dividendBase ? pct(niiPs, dividendBase) : null, total: dividendTotal ? pct(niiPs, dividendTotal) : null },
    yields: {
      debtYieldCost: q.debtYieldCostPct,
      incomeOnInvestments: ann(pct(tii, avgInvestments)),
      preFeeNiiOnNav: ann(pct(preFeeNii, avgNetAssets)),
      preIncentiveNiiOnNav: ann(pct(preIncentiveNii, avgNetAssets)),
      niiOnNav: ann(pct(nii, avgNetAssets)),
      netIncreaseOnNav: ann(pct(netIncrease, avgNetAssets)),
      baseFeeDrag: ann(pct(q.baseFee, avgNetAssets)),
      incentiveFeeDrag: ann(pct(q.incentiveFee, avgNetAssets)),
      dividendOnNav: ann(pct(dividendBase, nav)),
      dividendOnPrice: ann(pct(dividendBase, q.sharePrice)),
      costOfDebt: ann(pct(q.interestExpense, avgDebt)),
    },
    priceToNav: div(q.sharePrice, nav),
    totalReturn: {
      nav: priorNav ? ((nav ?? 0) - priorNav + dividendTotal) / priorNav * 100 : null,
      market: prev?.sharePrice && q.sharePrice != null ? (q.sharePrice - prev.sharePrice + dividendTotal) / prev.sharePrice * 100 : null,
    },
    leverage: {
      debtToEquity: div(q.debt, q.netAssets),
      netDebtToEquity: q.debt == null ? null : div(q.debt - (q.cash ?? 0), q.netAssets),
      assetCoverage: pct(coverageBase, coveredDebt),
      assetCoverageWithPreferred: pct(coverageBase, coveredDebt == null ? null : coveredDebt + (q.preferred ?? 0)),
    },
    nonAccrual: { costPct: pct(q.nonAccrualCost, q.investmentsCost), fvPct: pct(q.nonAccrualFv, q.investmentsFv) },
    netDeployment: q.fundings == null || q.repayments == null ? null : q.fundings - q.repayments,
    distributions,
    avgNetAssets,
    avgInvestments,
    navBridge,
    feeChecks: {
      base: expectedBaseFee(q, prev, terms),
      incentive: expectedIncentiveFee(preIncentiveNii, prev?.netAssets ?? null, terms, q.incentiveFee),
    },
  };
}

/** Every quarter in order, oldest first, each with the one before it. */
export function deriveQuarters(input: QuarterInput[], terms: BdcTerms): Quarter[] {
  const sorted = [...input].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  return sorted.map((q, i) => deriveQuarter(q, i ? sorted[i - 1] : null, terms));
}

const TYPE_LABEL: Record<string, string> = {
  UNSECURED_NOTE: 'Unsecured notes', CONVERTIBLE_NOTE: 'Convertible notes', BABY_BOND: 'Listed notes', SBA_DEBENTURE: 'SBA debentures',
  SECURITIZATION: 'CLO securitization', TERM_LOAN: 'Term loan', PREFERRED: 'Preferred stock',
  ASSET_BASED: 'Secured revolver', SUBSCRIPTION: 'Subscription line', NAV: 'NAV facility',
};
const LAYER_LABEL: Record<Layer | 'EQUITY', string> = {
  SECURED: 'Secured debt', UNSECURED: 'Unsecured debt', SBA: 'SBA debentures', PREFERRED: 'Preferred stock', EQUITY: 'Common equity (NAV)',
};
const LAYERS: Layer[] = ['SECURED', 'UNSECURED', 'SBA', 'PREFERRED'];

export function typeLabel(type: string | null): string {
  if (!type) return 'Financing';
  return TYPE_LABEL[type] ?? type.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/**
 * The capital structure at the As Of date: every instrument outstanding, how it is split, what it
 * costs, when it falls due, the 1940 Act asset coverage and how much room is left under it.
 * Net assets and cash come from the latest quarter filed.
 */
export function capitalStructure(input: InstrumentInput[], latest: Quarter | null, terms: BdcTerms, asOf: string): CapitalStructure {
  const live = input.filter((i) => (i.outstanding ?? 0) > 0 || (i.domain === 'CREDIT_FACILITY' && (i.commitment ?? 0) > 0));
  const instruments: Instrument[] = live.map((i) => {
    const preferred = i.type === 'PREFERRED';
    const sba = i.inAssetCoverage === false;
    const facility = i.domain === 'CREDIT_FACILITY';
    const floating = facility || i.rateType === 'FLOATING';
    const secured = facility ? true : Boolean(i.secured);
    const yearsToMaturity = yearsBetween(asOf, i.maturity);
    const layer: Layer = preferred ? 'PREFERRED' : sba ? 'SBA' : secured ? 'SECURED' : 'UNSECURED';
    return {
      ...i,
      inAssetCoverage: facility ? true : i.inAssetCoverage,
      secured,
      typeLabel: typeLabel(i.type),
      preferred,
      floating,
      undrawn: facility && i.commitment != null ? Math.max(0, i.commitment - (i.outstanding ?? 0)) : null,
      sharePct: null,
      yearsToMaturity,
      dueWithinYear: yearsToMaturity != null && yearsToMaturity >= 0 && yearsToMaturity <= 1 && (i.outstanding ?? 0) > 0,
      layer,
    };
  });
  const amount = (i: Instrument) => i.outstanding ?? 0;
  const debtList = instruments.filter((i) => !i.preferred);
  const debt = sum(debtList.map(amount));
  const preferred = sum(instruments.filter((i) => i.preferred).map(amount));
  const sbaDebt = sum(debtList.filter((i) => i.layer === 'SBA').map(amount));
  const coveredDebt = debt - sbaDebt;
  const total = debt + preferred;
  for (const i of instruments) i.sharePct = pct(amount(i), total);
  instruments.sort((a, b) => LAYERS.indexOf(a.layer) - LAYERS.indexOf(b.layer) || (a.maturity || '').localeCompare(b.maturity || ''));

  const secured = sum(debtList.filter((i) => i.layer === 'SECURED').map(amount));
  const unsecured = debt - secured;
  const fixedList = debtList.filter((i) => !i.floating);
  const floatList = debtList.filter((i) => i.floating);
  const fixed = sum(fixedList.map(amount));
  const floating = debt - fixed;
  const weighted = (list: Instrument[], pick: (i: Instrument) => number | null) => {
    const usable = list.filter((i) => pick(i) != null && amount(i) > 0);
    const w = sum(usable.map(amount));
    return w ? sum(usable.map((i) => (pick(i) as number) * amount(i))) / w : null;
  };
  const ladderMap = new Map<string, number>();
  for (const i of instruments) if (i.maturity && amount(i) > 0) ladderMap.set(i.maturity.slice(0, 4), (ladderMap.get(i.maturity.slice(0, 4)) ?? 0) + amount(i));
  const undrawn = sum(instruments.map((i) => i.undrawn));

  const netAssets = latest?.netAssets ?? null;
  const cash = latest?.cash ?? null;
  const capitalization = total + (netAssets ?? 0);
  const stack: CapitalStructure['stack'] = [
    ...LAYERS.map((layer) => ({ layer, label: LAYER_LABEL[layer], amount: sum(instruments.filter((i) => i.layer === layer).map(amount)), sharePct: null as number | null })),
    { layer: 'EQUITY' as const, label: LAYER_LABEL.EQUITY, amount: netAssets ?? 0, sharePct: null },
  ].filter((s) => s.amount > 0).map((s) => ({ ...s, sharePct: pct(s.amount, capitalization) }));

  const m = terms.minAssetCoveragePct == null ? null : terms.minAssetCoveragePct / 100;
  const base = netAssets == null ? null : netAssets + coveredDebt + preferred;
  const debtCapacity = m == null || netAssets == null || m <= 1 ? null : Math.max(0, (netAssets + preferred - (m - 1) * coveredDebt) / (m - 1));
  const navFloor = m == null ? null : (m - 1) * coveredDebt - preferred;
  const reportedDebt = latest?.debt ?? null;
  return {
    instruments,
    debt, preferred, coveredDebt, sbaDebt, secured, unsecured, fixed, floating,
    unsecuredPct: pct(unsecured, debt),
    fixedPct: pct(fixed, debt),
    undrawn,
    liquidity: cash == null ? null : cash + undrawn,
    weightedFixedCouponPct: weighted(fixedList, (i) => i.couponPct),
    weightedFloatingSpreadBps: weighted(floatList, (i) => i.spreadBps),
    weightedYearsToMaturity: weighted(debtList, (i) => i.yearsToMaturity),
    dueWithinYear: sum(instruments.filter((i) => i.dueWithinYear).map(amount)),
    ladder: [...ladderMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([year, amt]) => ({ year, amount: amt })),
    stack,
    netAssets, cash,
    debtToEquity: div(debt, netAssets),
    netDebtToEquity: div(debt - (cash ?? 0), netAssets),
    assetCoverage: coveredDebt ? pct(base, coveredDebt) : null,
    assetCoverageWithPreferred: coveredDebt + preferred ? pct(base, coveredDebt + preferred) : null,
    minAssetCoverage: terms.minAssetCoveragePct,
    debtCapacity,
    navCushionPct: navFloor == null || !netAssets ? null : Math.max(0, (netAssets - navFloor) / netAssets * 100),
    targetDeLow: terms.targetDeLow,
    targetDeHigh: terms.targetDeHigh,
    reportedDebt,
    reportedDifference: reportedDebt == null ? null : debt - reportedDebt,
    asOfQuarter: latest?.label ?? null,
  };
}

/** The tax year a quarter falls in, named by the calendar year it ends in. */
export function taxYearOf(periodEnd: string, endMonth: number | null): string {
  const [y, m] = periodEnd.split('-').map(Number);
  const end = endMonth && endMonth >= 1 && endMonth <= 12 ? endMonth : 12;
  return String(m > end ? y + 1 : y);
}

/**
 * Each tax year in the quarters given: taxable income against what was declared, the 90 percent
 * distribution requirement and the 4 percent excise tax test, and the spillover left at its end.
 * Distributions are the dividends declared for the year's quarters, at each quarter's shares
 * outstanding. A year with fewer than four quarters on file is the year to date. A year that
 * paid out less than 90 percent may still meet the requirement with spillback dividends.
 */
export function taxYears(quarters: Quarter[], terms: BdcTerms): TaxYear[] {
  const byYear = new Map<string, Quarter[]>();
  for (const q of quarters) {
    const year = taxYearOf(q.periodEnd, terms.taxYearEndMonth);
    byYear.set(year, [...(byYear.get(year) ?? []), q]);
  }
  const ordered = [...byYear.entries()].sort(([a], [b]) => a.localeCompare(b));
  return ordered.map(([year, list], index) => {
    const last = list[list.length - 1];
    const taxableIncome = sum(list.map((q) => q.taxableIncome));
    const capitalGain = sum(list.map((q) => q.capGainNetIncome));
    const distributions = sum(list.map((q) => q.distributions));
    const requirement90 = 0.9 * taxableIncome;
    const exciseRequired = 0.98 * taxableIncome + 0.982 * capitalGain;
    const exciseShortfall = Math.max(0, exciseRequired - distributions);
    const complete = list.length >= 4;
    const spilloverPerShare = div(last.spillover, last.sharesOutstanding);
    // The next year's first three quarters fall before the extended due date of this year's return.
    const next = ordered[index + 1]?.[1] ?? [];
    const window = next.slice(0, 3);
    const gap = Math.max(0, requirement90 - distributions);
    const spillback = complete ? Math.min(gap, sum(window.map((q) => q.distributions))) : 0;
    const meets90: Status = distributions + spillback >= requirement90 ? 'PASS'
      // An open year, or a closed one whose spillback window is still open, can still meet it.
      : !complete || window.length < 3 ? 'NEAR' : 'FAIL';
    return {
      year, quarters: list.length, complete, taxableIncome, capitalGain, distributions,
      distributedPct: pct(distributions, taxableIncome),
      requirement90, spillback, meets90,
      exciseRequired, exciseShortfall,
      exciseTaxEstimate: complete ? exciseShortfall * 0.04 : 0,
      spilloverEnd: last.spillover,
      spilloverPerShare,
      spilloverQuarters: last.perShare.dividendBase ? div(spilloverPerShare, last.perShare.dividendBase) : null,
      character: { ordinary: last.charOrdinaryPct, qualified: last.charQualifiedPct, capitalGain: last.charCapGainPct, returnOfCapital: last.charRocPct },
    };
  });
}

const ENGINE_STATUS: Record<string, Status> = { PASS: 'PASS', SOFT_BREACH: 'NEAR', HARD_BREACH: 'FAIL', NO_DATA: 'NO_DATA' };

/**
 * The quarter-end tests that keep the BDC a BDC and a RIC, from the compliance engine's results.
 * One row per BDC test rule (a client's own copy of a test replaces the shared one), in the rules'
 * metadata.bdc_order. A rule with no result for the fund says why instead of showing a value.
 */
export function regulatoryTests(rules: TestRuleInput[], results: TestResultInput[], quarters: Quarter[]): RegulatoryTest[] {
  const byKey = new Map<string, TestRuleInput>();
  for (const r of rules) {
    const key = typeof r.metadata?.bdc_test === 'string' ? r.metadata.bdc_test : null;
    if (!key) continue;
    const held = byKey.get(key);
    if (!held || (!held.clientId && r.clientId)) byKey.set(key, r);
  }
  const order = (r: TestRuleInput) => Number(r.metadata?.bdc_order ?? 99);
  const latestQuarter = quarters[quarters.length - 1] ?? null;
  return [...byKey.entries()].sort(([, a], [, b]) => order(a) - order(b)).map(([key, r]) => {
    const res = results.find((x) => x.ruleId === r.id) ?? null;
    const direction = (res?.direction === 'MAX' || res?.direction === 'MIN' ? res.direction : r.direction);
    const value = res?.computed ?? null;
    const limit = res?.hard ?? null;
    const read = res ? [...quarters].reverse().find((q) => q.periodEnd <= res.asOfDate) ?? null : null;
    const status: Status = res ? ENGINE_STATUS[res.status ?? ''] ?? 'NO_DATA' : 'NO_DATA';
    return {
      key, ruleId: r.id, ruleCode: r.code, label: r.name, rule: r.description ?? '',
      statute: typeof r.metadata?.statute === 'string' ? r.metadata.statute : null,
      resultId: res?.id ?? null, scoredAsOf: res?.asOfDate ?? null, scoredAt: res?.evaluatedAt ?? null,
      quarterLabel: read?.label ?? null, quarterId: read?.id ?? null,
      behind: !!(res && latestQuarter && (!read || read.periodEnd < latestQuarter.periodEnd)),
      value, limit, warning: res?.soft ?? null, direction,
      cushion: value == null || limit == null ? null : direction === 'MIN' ? value - limit : limit - value,
      status, engineStatus: res?.status ?? null,
      terms: (res?.terms ?? []).map((t) => ({ side: t.side === 'denominator' ? 'denominator' as const : 'numerator' as const, label: t.label ?? '', value: t.value ?? null, sign: t.sign ?? 1, attributeCode: t.attributeCode ?? null })),
      note: res ? null : 'Not scored for this fund by the As Of date: the fund has no target for this rule, or the rule has not run for it yet.',
    };
  });
}

const fmtM = (n: number) => `$${(n / 1e6).toFixed(Math.abs(n) >= 1e9 ? 0 : 1)}m`;
const fmtP = (n: number, d = 0) => `${n.toFixed(d)}%`;

/** What a reader should see first, most serious first. Every flag is worked out from the figures above. */
export function bdcFlags(quarters: Quarter[], capital: CapitalStructure, years: TaxYear[], tests: RegulatoryTest[]): Flag[] {
  const flags: Flag[] = [];
  const q = quarters[quarters.length - 1];
  if (!q) return flags;
  const recent = quarters.slice(-4);
  const base = q.coverage.base;
  if (base != null && base < 100) {
    const short = recent.filter((x) => x.coverage.base != null && x.coverage.base < 100).length;
    flags.push({ key: 'coverage', severity: 'HIGH', tab: 'dividends', text: `NII of $${q.perShare.nii?.toFixed(2)} a share covered ${fmtP(base)} of the $${q.perShare.dividendBase.toFixed(2)} base dividend in ${q.label}${short > 1 ? `, short in ${short} of the last ${recent.length} quarters` : ''}.` });
  } else if (base != null && recent.length >= 4 && recent.every((x, i) => i === 0 || (x.coverage.base ?? 0) <= (recent[i - 1].coverage.base ?? 0))) {
    flags.push({ key: 'coverage', severity: 'MEDIUM', tab: 'dividends', text: `Base dividend coverage has fallen four quarters running, to ${fmtP(base)} in ${q.label}.` });
  }
  const lastBase = quarters.map((x) => x.perShare.dividendBase);
  const cut = lastBase.findIndex((d, i) => i > 0 && d < lastBase[i - 1]);
  if (cut > 0) flags.push({ key: 'cut', severity: 'MEDIUM', tab: 'dividends', text: `The base dividend was cut from $${lastBase[cut - 1].toFixed(2)} to $${lastBase[cut].toFixed(2)} in ${quarters[cut].label}.` });
  const year = years[years.length - 1];
  if (year?.spilloverQuarters != null && year.spilloverQuarters < 1.5 && base != null && base < 100) {
    flags.push({ key: 'spillover', severity: 'HIGH', tab: 'tax', text: `Spillover income of $${year.spilloverPerShare?.toFixed(2)} a share would pay ${year.spilloverQuarters.toFixed(1)} quarters of the base dividend.` });
  }
  if (capital.assetCoverage != null && capital.minAssetCoverage != null && capital.assetCoverage - capital.minAssetCoverage < 40) {
    flags.push({ key: 'assetCoverage', severity: capital.assetCoverage < capital.minAssetCoverage ? 'HIGH' : 'MEDIUM', tab: 'capital', text: `Asset coverage of ${fmtP(capital.assetCoverage)} is ${(capital.assetCoverage - capital.minAssetCoverage).toFixed(0)} points above the ${fmtP(capital.minAssetCoverage)} minimum; NAV could fall ${fmtP(capital.navCushionPct ?? 0)} before it is reached.` });
  }
  if (capital.debtToEquity != null && capital.targetDeHigh != null && capital.debtToEquity > capital.targetDeHigh) {
    flags.push({ key: 'leverage', severity: 'MEDIUM', tab: 'capital', text: `Debt to equity of ${capital.debtToEquity.toFixed(2)}x is above the ${capital.targetDeHigh.toFixed(2)}x top of the target range.` });
  } else if (capital.debtToEquity != null && capital.targetDeHigh != null && capital.debtToEquity > capital.targetDeHigh - 0.05) {
    flags.push({ key: 'leverage', severity: 'INFO', tab: 'capital', text: `Debt to equity of ${capital.debtToEquity.toFixed(2)}x is at the top of the ${capital.targetDeLow?.toFixed(2)}x to ${capital.targetDeHigh.toFixed(2)}x target range.` });
  }
  const due = capital.instruments.filter((i) => i.dueWithinYear);
  if (due.length) {
    const covered = capital.liquidity != null && capital.liquidity >= capital.dueWithinYear;
    flags.push({ key: 'maturity', severity: covered ? 'MEDIUM' : 'HIGH', tab: 'capital', text: `${fmtM(capital.dueWithinYear)} falls due within a year (${due.map((i) => `${i.name}, ${i.maturity}`).join('; ')}); cash and undrawn facilities are ${capital.liquidity == null ? 'unknown' : fmtM(capital.liquidity)}.` });
  }
  if (q.nonAccrual.costPct != null && q.nonAccrual.costPct >= 3) {
    flags.push({ key: 'nonAccrual', severity: 'HIGH', tab: 'quarter', text: `Non-accruals are ${fmtP(q.nonAccrual.costPct, 1)} of the portfolio at cost, up from ${fmtP(quarters[Math.max(0, quarters.length - 5)].nonAccrual.costPct ?? 0, 1)} a year earlier.` });
  }
  if (q.perShare.priorNav != null && q.perShare.nav != null && q.perShare.nav < q.perShare.priorNav * 0.99) {
    flags.push({ key: 'nav', severity: 'MEDIUM', tab: 'quarter', text: `NAV per share fell ${fmtP((1 - q.perShare.nav / q.perShare.priorNav) * 100, 1)} in ${q.label}, to $${q.perShare.nav.toFixed(2)}.` });
  }
  if (q.priceToNav != null && q.priceToNav < 0.9) {
    flags.push({ key: 'discount', severity: 'INFO', tab: 'quarter', text: `The stock trades at ${q.priceToNav.toFixed(2)}x NAV${q.sharesRepurchased ? `; ${(q.sharesRepurchased / 1e6).toFixed(2)}m shares were bought back in ${q.label}` : ''}.` });
  }
  const inc = q.feeChecks.incentive;
  if (inc.zone === 'CATCH_UP' || inc.zone === 'BELOW_HURDLE') {
    flags.push({ key: 'hurdle', severity: 'INFO', tab: 'earnings', text: `Pre-incentive fee NII returned ${fmtP(inc.returnPct ?? 0, 2)} on opening net assets against a ${fmtP(inc.hurdlePct ?? 0, 2)} hurdle, ${inc.zone === 'CATCH_UP' ? 'in the catch-up' : 'below the hurdle'}, so the adviser's incentive fee was ${inc.zone === 'CATCH_UP' ? 'reduced' : 'nothing'}.` });
  }
  for (const [name, check] of [['base management fee', q.feeChecks.base], ['incentive fee', inc]] as const) {
    if (check.status === 'DIFFERS') flags.push({ key: `fee-${name}`, severity: 'MEDIUM', tab: 'earnings', text: `The reported ${name} of ${fmtM(check.reported ?? 0)} differs from the ${fmtM(check.expected ?? 0)} the adviser's terms give.` });
  }
  if (q.feeWaiver) flags.push({ key: 'waiver', severity: 'INFO', tab: 'earnings', text: `The adviser waived ${fmtM(q.feeWaiver)} of fees in ${q.label}; NII is ${fmtP((q.feeWaiver / q.nii) * 100, 0)} higher for it.` });
  for (const t of tests) {
    if (t.key === 'assetCoverage') continue;
    if ((t.status === 'FAIL' || t.status === 'NEAR') && t.limit != null) flags.push({ key: `test-${t.key}`, severity: t.status === 'FAIL' ? 'HIGH' : 'MEDIUM', tab: 'tax', text: `${t.label} is ${fmtP(t.value ?? 0, 1)} against the ${t.direction === 'MIN' ? 'minimum' : 'maximum'} of ${fmtP(t.limit)}${t.status === 'NEAR' ? `, inside the ${fmtP(t.warning ?? t.limit)} warning level` : ''}.` });
  }
  const order = { HIGH: 0, MEDIUM: 1, INFO: 2 };
  return flags.sort((a, b) => order[a.severity] - order[b.severity]);
}

// ---------- returns and liquidity ----------

export interface ReturnPeriod {
  key: 'quarter' | 'year' | 'window';
  label: string;
  quarters: number;
  /** Compounded total return over the period, in percent. */
  nav: number | null;
  market: number | null;
  /** The same, a year at a time. Null for a period of a year or less. */
  navAnnualized: number | null;
  marketAnnualized: number | null;
}

/** Chains quarterly returns. Null when any quarter in the period has none. */
function compound(list: Array<number | null>): number | null {
  if (!list.length || list.some((r) => r == null)) return null;
  return (list.reduce((acc: number, r) => acc * (1 + (r as number) / 100), 1) - 1) * 100;
}

/**
 * NAV total return and market total return over the latest quarter, the last four, and every
 * quarter on the page (the first has no quarter before it, so the window starts after it).
 * NAV total return is what the street calls economic return.
 */
export function returnPeriods(quarters: Quarter[]): ReturnPeriod[] {
  const withReturn = quarters.filter((q) => q.totalReturn.nav != null || q.totalReturn.market != null);
  const make = (key: ReturnPeriod['key'], label: string, list: Quarter[]): ReturnPeriod => {
    const nav = compound(list.map((q) => q.totalReturn.nav));
    const market = compound(list.map((q) => q.totalReturn.market));
    const years = list.length / 4;
    const annual = (r: number | null) => (r == null || years <= 1 ? null : (Math.pow(1 + r / 100, 1 / years) - 1) * 100);
    return { key, label, quarters: list.length, nav, market, navAnnualized: annual(nav), marketAnnualized: annual(market) };
  };
  const out: ReturnPeriod[] = [];
  if (withReturn.length) out.push(make('quarter', withReturn[withReturn.length - 1].label, withReturn.slice(-1)));
  if (withReturn.length >= 4) out.push(make('year', 'Last four quarters', withReturn.slice(-4)));
  if (withReturn.length > 4) out.push(make('window', `${withReturn[0].label} to ${withReturn[withReturn.length - 1].label}`, withReturn));
  return out;
}

export interface Liquidity {
  cash: number | null;
  undrawn: number;
  sources: number | null;
  unfundedCommitments: number | null;
  dueWithinYear: number;
  nextDividend: number | null;
  uses: number;
  /** Sources over uses. Null when there are no uses or no cash figure. */
  coverage: number | null;
  facilities: Array<{ id: string; name: string; commitment: number | null; drawn: number | null; borrowingBase: number | null; undrawn: number | null; utilizationPct: number | null; maturity: string | null }>;
}

/**
 * What the BDC can draw on against what it must pay within a year: cash at the latest quarter end
 * and undrawn facilities, against unfunded commitments to portfolio companies, borrowings that
 * mature within a year, and one quarter's dividend at the latest rate.
 */
export function liquidityOf(capital: CapitalStructure | null, latest: Quarter | null, unfundedCommitments: number | null): Liquidity {
  const cash = latest?.cash ?? null;
  const undrawn = capital?.undrawn ?? 0;
  const nextDividend = latest?.distributions ?? null;
  const dueWithinYear = capital?.dueWithinYear ?? 0;
  const uses = (unfundedCommitments ?? 0) + dueWithinYear + (nextDividend ?? 0);
  const sources = cash == null ? null : cash + undrawn;
  return {
    cash, undrawn, sources, unfundedCommitments, dueWithinYear, nextDividend, uses,
    coverage: sources == null || !uses ? null : sources / uses,
    facilities: (capital?.instruments ?? []).filter((i) => i.domain === 'CREDIT_FACILITY').map((i) => ({
      id: i.id, name: i.name, commitment: i.commitment, drawn: i.outstanding, borrowingBase: i.borrowingBase, undrawn: i.undrawn,
      utilizationPct: i.commitment ? ((i.outstanding ?? 0) / i.commitment) * 100 : null, maturity: i.maturity,
    })),
  };
}
