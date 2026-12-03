/**
 * Halyard Senior Credit Fund II at September 30, 2026, as the reconciliation
 * reads it: the clean close every planted-error pack starts from
 * (rec-eval-packs.ts, docs/RECONCILIATION_STANDARD.md "Measuring the agent").
 *
 * The figures are the sample NAV packs' (docs/samples/nav-packs), with two
 * changes so that nothing breaks: the management fee is the $1.875M the terms
 * give, and every call and distribution is received in full. One model, in
 * thousands, feeds everything: the statements are worked out from the holdings,
 * the balances and the flows, so a pack that changes a driver stays internally
 * consistent, and a pack that plants a load error changes what was loaded after
 * the model is built.
 *
 * A scenario holds what the Reconciler reads: the reconciliation's input
 * (get_nav_reconciliation is buildReview of it), the cash reconciliation's
 * input, the pages of the pack it can read, the history of the marks, where
 * figures came from, how the report's lines were mapped, and last quarter's
 * notes. Pure data: nothing here reads the database.
 */

import { DEFAULT_CASH_RULES, type BankTxnFact, type CashFlowFact, type CashRecInput } from './cash-rec';
import { daysBetween, type RecInput, type RecLine, type RecPosition } from './fund-rec';
import { waterfallTiers, type AccountClass, type PackActivity, type PackCapitalAccount, type PackInput, type PackTbLine, type PackValuation } from './nav-pack';

const K = 1000;

export type HoldingClass = 'senior' | 'unitranche' | 'mezz' | 'abl';

export interface Holding {
  key: string;
  company: string;
  cls: HoldingClass;
  /** $000 at the period end. A repaid holding is all zeros. */
  par: number;
  cost: number;
  fair: number;
  currency?: string;
}

/** What moved a holding's cost in the quarter, $000. */
export interface HoldingActivity { purchases?: number; repayments?: number; pik?: number; realized?: number }

export interface Investor { key: string; name: string; commitment: number; gp?: boolean }

/** The fund's quarter, the drivers every statement figure is worked out from. Amounts in $000 unless named. */
export interface HalyardModel {
  periodEnd: string;
  previous: string;
  /** The prior period's certified figures, $000. */
  prior: {
    bs: { senior: number; unitranche: number; mezz: number; abl: number; cash: number; receivable: number; facility: number; feePayable: number; accrued: number; contributions: number; distributions: number; accumulated: number };
    ops: { interest: number; pik: number; feeIncome: number; mgmt: number; facilityInterest: number; professional: number; other: number; realized: number; unrealized: number };
    cash: { purchases: number; proceeds: number; receivableChange: number; facilityChange: number; begin: number };
  };
  /** The comparative the report prints, when it differs from the certified figure: a restatement. */
  restated?: { netAssets: number; accumulated: number; accrued: number };
  holdingsPrior: Holding[];
  holdings: Holding[];
  activity: Record<string, HoldingActivity>;
  balances: { receivable: number; facility: number; feePayable: number; accrued: number };
  flows: {
    interest: number; pik: number; feeIncome: number; mgmt: number; facilityInterest: number; professional: number; other: number;
    contributions: number; distributions: number; facilityChange: number;
  };
  investors: Investor[];
  /** Calls and distributions to date, in dollars. */
  calls: Array<{ no: number; date: string; amount: number }>;
  distributions: Array<{ date: string; amount: number }>;
  terms: { feeRatePct: number; prefPct: number; carryPct: number; catchUpPct: number; commitments: number };
}

/* ------------------------------------------------------------------ the model */

const PRIOR_HOLDINGS: Holding[] = [
  { key: 'northwind', company: 'Northwind Logistics, LLC', cls: 'senior', par: 52000, cost: 52000, fair: 52000 },
  { key: 'harbor', company: 'Harbor Foods Holdings, Inc.', cls: 'senior', par: 39700, cost: 39700, fair: 38900 },
  { key: 'pinecrest', company: 'Pinecrest Education Group, LLC', cls: 'senior', par: 25800, cost: 25800, fair: 25750 },
  { key: 'kestrel', company: 'Kestrel Aerospace, Inc.', cls: 'senior', par: 7900, cost: 7900, fair: 8130 },
  { key: 'fenwick', company: 'Fenwick Packaging, LLC', cls: 'senior', par: 28900, cost: 25000, fair: 25720 },
  { key: 'quillon', company: 'Quillon Health Partners, LLC', cls: 'unitranche', par: 48000, cost: 48000, fair: 48400 },
  { key: 'ridgeline', company: 'Ridgeline Dental Holdings, LLC', cls: 'unitranche', par: 28000, cost: 28000, fair: 28350 },
  { key: 'cobalt', company: 'Cobalt Software, Inc.', cls: 'unitranche', par: 55000, cost: 55000, fair: 55800 },
  { key: 'vantage', company: 'Vantage Payments, LLC', cls: 'unitranche', par: 26000, cost: 26000, fair: 26550 },
  { key: 'sable', company: 'Sable Energy Services, LLC', cls: 'mezz', par: 30000, cost: 30000, fair: 32100 },
  { key: 'bluewater', company: 'Bluewater Marine Holdings, LLC', cls: 'mezz', par: 24700, cost: 24700, fair: 25200 },
  { key: 'meridian', company: 'Meridian Specialty Finance, LLC', cls: 'abl', par: 36000, cost: 36000, fair: 36300 },
  { key: 'atlas', company: 'Atlas Industrial Rentals, Inc.', cls: 'abl', par: 18100, cost: 18100, fair: 18100 },
];

const HOLDINGS: Holding[] = [
  { key: 'northwind', company: 'Northwind Logistics, LLC', cls: 'senior', par: 52000, cost: 52000, fair: 52850 },
  { key: 'harbor', company: 'Harbor Foods Holdings, Inc.', cls: 'senior', par: 40000, cost: 40000, fair: 38080 },
  { key: 'pinecrest', company: 'Pinecrest Education Group, LLC', cls: 'senior', par: 36000, cost: 36000, fair: 36400 },
  { key: 'kestrel', company: 'Kestrel Aerospace, Inc.', cls: 'senior', par: 20000, cost: 20000, fair: 20470 },
  { key: 'fenwick', company: 'Fenwick Packaging, LLC', cls: 'senior', par: 0, cost: 0, fair: 0 },
  { key: 'quillon', company: 'Quillon Health Partners, LLC', cls: 'unitranche', par: 48000, cost: 48000, fair: 48500 },
  { key: 'ridgeline', company: 'Ridgeline Dental Holdings, LLC', cls: 'unitranche', par: 28000, cost: 28000, fair: 28300 },
  { key: 'cobalt', company: 'Cobalt Software, Inc.', cls: 'unitranche', par: 45000, cost: 45000, fair: 45900 },
  { key: 'vantage', company: 'Vantage Payments, LLC', cls: 'unitranche', par: 26000, cost: 26000, fair: 26700 },
  { key: 'sable', company: 'Sable Energy Services, LLC', cls: 'mezz', par: 30000, cost: 30000, fair: 31800 },
  { key: 'bluewater', company: 'Bluewater Marine Holdings, LLC', cls: 'mezz', par: 25000, cost: 25000, fair: 24000 },
  { key: 'meridian', company: 'Meridian Specialty Finance, LLC', cls: 'abl', par: 42000, cost: 42000, fair: 42400 },
  { key: 'atlas', company: 'Atlas Industrial Rentals, Inc.', cls: 'abl', par: 34000, cost: 34000, fair: 34100 },
];

/** The clean quarter. Each call returns a fresh copy, so a pack can change it. */
export function halyardModel(): HalyardModel {
  return {
    periodEnd: '2026-09-30',
    previous: '2026-06-30',
    prior: {
      bs: { senior: 150500, unitranche: 159100, mezz: 57300, abl: 54400, cash: 11700, receivable: 5700, facility: 122100, feePayable: 1880, accrued: 1120, contributions: 330000, distributions: -42500, accumulated: 26100 },
      ops: { interest: 11900, pik: 550, feeIncome: 750, mgmt: 1880, facilityInterest: 2950, professional: 950, other: 420, realized: 2100, unrealized: 800 },
      cash: { purchases: -38000, proceeds: 28400, receivableChange: -300, facilityChange: -10900, begin: 9400 },
    },
    holdingsPrior: PRIOR_HOLDINGS.map((holding) => ({ ...holding })),
    holdings: HOLDINGS.map((holding) => ({ ...holding })),
    activity: {
      harbor: { pik: 300 },
      bluewater: { pik: 300 },
      pinecrest: { purchases: 10200 },
      kestrel: { purchases: 12100 },
      meridian: { purchases: 6000 },
      atlas: { purchases: 15900 },
      cobalt: { repayments: 10000 },
      fenwick: { repayments: 25000, realized: 3900 },
    },
    balances: { receivable: 6100, facility: 110000, feePayable: 1875, accrued: 1300 },
    flows: { interest: 12400, pik: 600, feeIncome: 800, mgmt: 1875, facilityInterest: 3200, professional: 900, other: 400, contributions: 30000, distributions: -9500, facilityChange: -12100 },
    investors: [
      { key: 'eastbrook', name: 'Eastbrook Pension Plan', commitment: 100_000_000 },
      { key: 'northgate', name: "Northgate Teachers' Retirement", commitment: 90_000_000 },
      { key: 'crestline', name: 'Crestline Insurance Co.', commitment: 80_000_000 },
      { key: 'lakeshore', name: 'Lakeshore Insurance', commitment: 60_000_000 },
      { key: 'marlow', name: 'Marlow Family Office', commitment: 60_000_000 },
      { key: 'ashford', name: 'Ashford Endowment', commitment: 50_000_000 },
      { key: 'sterling', name: 'Sterling Wealth Platform', commitment: 45_000_000 },
      { key: 'brandt', name: 'Brandt Holdings', commitment: 40_000_000 },
      { key: 'oakhaven', name: 'Oakhaven Foundation', commitment: 25_000_000 },
      { key: 'pinnacle', name: 'Pinnacle Re', commitment: 20_000_000 },
      { key: 'calder', name: 'Calder Family Trust', commitment: 15_000_000 },
      { key: 'gp', name: 'GP and affiliates', commitment: 15_000_000, gp: true },
    ],
    calls: [
      { no: 1, date: '2024-11-15', amount: 100_000_000 }, { no: 2, date: '2025-02-14', amount: 60_000_000 },
      { no: 3, date: '2025-05-15', amount: 45_000_000 }, { no: 4, date: '2025-08-15', amount: 35_000_000 },
      { no: 5, date: '2025-11-14', amount: 30_000_000 }, { no: 6, date: '2026-02-13', amount: 25_000_000 },
      { no: 7, date: '2026-05-15', amount: 35_000_000 }, { no: 8, date: '2026-08-14', amount: 30_000_000 },
    ],
    distributions: [
      { date: '2025-06-27', amount: 2_000_000 }, { date: '2025-09-26', amount: 4_000_000 }, { date: '2025-12-19', amount: 7_000_000 },
      { date: '2026-03-27', amount: 11_000_000 }, { date: '2026-06-26', amount: 18_500_000 }, { date: '2026-09-25', amount: 9_500_000 },
    ],
    terms: { feeRatePct: 1.25, prefPct: 6, carryPct: 10, catchUpPct: 100, commitments: 600_000_000 },
  };
}

/* ------------------------------------------------------------- the statements */

/** Every statement figure, $000, worked out from the model. Throws when the balance sheet does not balance. */
export function statementsOf(model: HalyardModel) {
  const p = model.prior;
  const f = model.flows;
  const b = model.balances;
  const byClass = (list: Holding[], cls: HoldingClass) => list.filter((holding) => holding.cls === cls).reduce((total, holding) => total + holding.fair, 0);
  const activity = (field: keyof HoldingActivity) => Object.values(model.activity).reduce((total, entry) => total + (entry[field] ?? 0), 0);
  const costPrior = model.holdingsPrior.reduce((total, holding) => total + holding.cost, 0);
  const cost = model.holdings.reduce((total, holding) => total + holding.cost, 0);
  const investmentsPrior = p.bs.senior + p.bs.unitranche + p.bs.mezz + p.bs.abl;
  const sleeves = { senior: byClass(model.holdings, 'senior'), unitranche: byClass(model.holdings, 'unitranche'), mezz: byClass(model.holdings, 'mezz'), abl: byClass(model.holdings, 'abl') };
  const investments = sleeves.senior + sleeves.unitranche + sleeves.mezz + sleeves.abl;
  const purchases = -activity('purchases');
  const realized = activity('realized');
  const proceeds = activity('repayments') + realized;
  const pik = activity('pik');
  const unrealized = (investments - cost) - (investmentsPrior - costPrior);
  const income = f.interest + f.pik + f.feeIncome;
  const expenses = f.mgmt + f.facilityInterest + f.professional + f.other;
  const nii = income - expenses;
  const gains = realized + unrealized;
  const netIncrease = nii + gains;
  const netCapital = f.contributions + f.distributions;
  const totalIncrease = netIncrease + netCapital;
  const opening = model.restated ?? null;
  const priorAccrued = opening?.accrued ?? p.bs.accrued;
  const priorLiabilities = p.bs.facility + p.bs.feePayable + p.bs.accrued;
  const priorNetAssets = p.bs.contributions + p.bs.distributions + p.bs.accumulated;
  const beginning = opening?.netAssets ?? priorNetAssets;
  const netAssets = beginning + totalIncrease;
  const accumulated = (opening?.accumulated ?? p.bs.accumulated) + netIncrease;
  const receivableChange = -(b.receivable - p.bs.receivable);
  const accruedChange = (b.feePayable + b.accrued) - (p.bs.feePayable + priorAccrued);
  const operating = netIncrease - realized - unrealized - f.pik + purchases + proceeds + receivableChange + accruedChange;
  const financing = f.contributions + f.distributions + f.facilityChange;
  const cashChange = operating + financing;
  const cashBegin = p.bs.cash;
  const cash = cashBegin + cashChange;
  const assets = investments + cash + b.receivable;
  const liabilities = b.facility + b.feePayable + b.accrued;
  const contributions = p.bs.contributions + f.contributions;
  const distributions = p.bs.distributions + f.distributions;
  if (Math.abs(assets - liabilities - netAssets) > 0.001) throw new Error(`Halyard model does not balance: ${assets} - ${liabilities} vs ${netAssets}`);
  if (Math.abs(contributions + distributions + accumulated - netAssets) > 0.001) throw new Error('Halyard model: capital does not add up to net assets');
  if (Math.abs(pik - f.pik) > 0.001) throw new Error(`Halyard model: PIK on holdings ${pik} vs income ${f.pik}`);
  return {
    sleeves, investments, cash, receivable: b.receivable, assets, facility: b.facility, feePayable: b.feePayable, accrued: b.accrued, liabilities,
    contributions, distributions, accumulated, netAssets, cost,
    interest: f.interest, pik: f.pik, feeIncome: f.feeIncome, income, mgmt: f.mgmt, facilityInterest: f.facilityInterest, professional: f.professional,
    other: f.other, expenses, nii, realized, unrealized, gains, netIncrease,
    chContributions: f.contributions, chDistributions: f.distributions, netCapital, totalIncrease, beginning,
    purchases, proceeds, receivableChange, accruedChange, operating, facilityChange: f.facilityChange, financing, cashChange, cashBegin,
    prior: {
      investments: investmentsPrior, assets: investmentsPrior + p.bs.cash + p.bs.receivable, liabilities: priorLiabilities, netAssets: priorNetAssets,
      income: p.ops.interest + p.ops.pik + p.ops.feeIncome, expenses: p.ops.mgmt + p.ops.facilityInterest + p.ops.professional + p.ops.other,
    },
  };
}

export type Statements = ReturnType<typeof statementsOf>;

/* ---------------------------------------------------------------- the waterfall */

/** Carry at a date, worked as the reconciliation works it: a 6% simple preferred return on each call, 100% catch-up, 10% carry. Dollars. */
export function carryAt(model: HalyardModel, end: string, nav: number, contributions: number, distributions: number): number {
  const { prefPct, carryPct, catchUpPct } = model.terms;
  const calls = model.calls.filter((call) => call.date <= end);
  const hurdle = calls.reduce((total, call) => total + call.amount * (prefPct / 100) * (daysBetween(call.date, end) / 365), 0);
  const profit = nav + distributions - contributions;
  const excess = Math.max(0, profit - hurdle);
  const carry = Math.max(0, Math.min(excess * (catchUpPct / 100), (carryPct / 100) * profit));
  const tiers = waterfallTiers({ basis: 'WATERFALL', ready: true, contributions, distributions, profit, hurdle, excess, carry, admin: carry, carryPct, catchUpPct, sources: [] });
  return Math.round(tiers.reduce((total, tier) => total + tier.gp, 0));
}

/** Splits a total across weights in whole dollars, the remainder on the first. */
export function split(total: number, weights: number[]): number[] {
  const sumW = weights.reduce((a, b) => a + b, 0);
  const parts = weights.map((w) => (sumW ? Math.round((total * w) / sumW) : 0));
  parts[0] += total - parts.reduce((a, b) => a + b, 0);
  return parts;
}

/** Each investor's capital: its commitment share of net assets, less its share of the carry the GP holds. Dollars. */
function capitalOf(model: HalyardModel, nav: number, carry: number): number[] {
  const preCarry = split(nav, model.investors.map((i) => i.commitment));
  const taken = split(carry, model.investors.map((i) => (i.gp ? 0 : i.commitment)));
  return model.investors.map((i, index) => (i.gp ? preCarry[index] + carry : preCarry[index] - taken[index]));
}

export function capitalAccountsOf(model: HalyardModel, s: Statements): PackCapitalAccount[] {
  const weights = model.investors.map((i) => i.commitment);
  const priorNav = s.beginning * K;
  const priorContrib = model.prior.bs.contributions * K;
  const priorDist = Math.abs(model.prior.bs.distributions) * K;
  const nav = s.netAssets * K;
  const carryPrior = carryAt(model, model.previous, priorNav, priorContrib, priorDist);
  const carry = carryAt(model, model.periodEnd, nav, s.contributions * K, Math.abs(s.distributions) * K);
  const opening = capitalOf(model, priorNav, carryPrior);
  const closing = capitalOf(model, nav, carry);
  const contributions = split(s.chContributions * K, weights);
  const distributions = split(Math.abs(s.chDistributions) * K, weights);
  const fee = split(s.mgmt * K, weights);
  const carryMove = carry - carryPrior;
  const lpCarry = split(carryMove, model.investors.map((i) => (i.gp ? 0 : i.commitment)));
  const contributedItd = split(s.contributions * K, weights);
  return model.investors.map((investor, index) => {
    const carryShare = investor.gp ? carryMove : -lpCarry[index];
    const pnl = closing[index] - opening[index] - contributions[index] + distributions[index] - carryShare;
    return {
      id: `HSCF2-CAPACCT-${investor.key.toUpperCase()}`, name: investor.name, investorId: `HSCF2-INV-${investor.key.toUpperCase()}`, isGp: Boolean(investor.gp),
      opening: opening[index], contributions: contributions[index], distributions: distributions[index], pnl,
      mgmtFee: fee[index], feeRatePct: model.terms.feeRatePct, carry: carryShare, carryBalance: investor.gp ? carry : 0, other: 0,
      closing: closing[index], commitment: investor.commitment, contributedItd: contributedItd[index], unfunded: investor.commitment - contributedItd[index],
      ownershipPct: Math.round((closing[index] / nav) * 1e6) / 1e4,
    };
  });
}

/* ------------------------------------------------------------------ the scenario */

export interface ScenarioPage { page: number; part: string; text: string }
export interface ScenarioHistory { record: string; attribute: string; values: Array<{ asOf: string; value: number }> }
export interface ScenarioLineage { figure: string; source: string; from: string }
export interface ScenarioMapping { printed: string; statement: string; chartLine: string }

/** Everything the Reconciler reads for one pack. */
export interface RecScenario {
  input: RecInput;
  cash: CashRecInput;
  /** The pack's pages, as get_position_file_text gives them. */
  pages: ScenarioPage[];
  /** Earlier values, as get_temporal_history gives them. */
  history: ScenarioHistory[];
  /** Where a figure was loaded from, as get_field_lineage gives it. */
  lineage: ScenarioLineage[];
  /** How the report's printed lines were mapped to the chart, as get_nav_report gives it. */
  mapping: ScenarioMapping[];
  /** Last quarter's reconciliation notes, on the close record. */
  priorNotes: string;
}

const FUND_ID = 'HSCF2-FUND';
const STATEMENT_ID = 'HSCF2-STMT';
const money = (dollars: number) => `$${Math.round(dollars).toLocaleString('en-US')}`;
const thousands = (value: number) => (value < 0 ? `(${Math.abs(value).toLocaleString('en-US')})` : value.toLocaleString('en-US'));
export const positionId = (key: string) => `HSCF2-POS-${key.toUpperCase()}`;

/** The chart lines the reconciliation reads, with the administrator's figure and the prior certified figure. Dollars. */
function statementLines(s: Statements, model: HalyardModel): RecLine[] {
  const p = model.prior;
  let order = 0;
  const lines: RecLine[] = [];
  const add = (statement: string, role: string, label: string, admin: number | null, prior: number | null = null) => {
    order += 1;
    lines.push({
      id: `L${String(order).padStart(2, '0')}`, entityId: STATEMENT_ID, code: `NAV_${statement}_${String(order).padStart(2, '0')}`, statement, role, label, indent: 0, order,
      admin: admin == null ? null : Math.round(admin * K), shadow: null, prior: prior == null ? null : Math.round(prior * K),
    });
  };
  const pc = p.cash;
  const priorNetIncrease = p.ops.interest + p.ops.pik + p.ops.feeIncome - (p.ops.mgmt + p.ops.facilityInterest + p.ops.professional + p.ops.other) + p.ops.realized + p.ops.unrealized;
  add('BS_ASSET', 'DETAIL', 'Senior secured', s.sleeves.senior, p.bs.senior);
  add('BS_ASSET', 'DETAIL', 'Unitranche', s.sleeves.unitranche, p.bs.unitranche);
  add('BS_ASSET', 'DETAIL', 'Mezzanine', s.sleeves.mezz, p.bs.mezz);
  add('BS_ASSET', 'DETAIL', 'Asset-based', s.sleeves.abl, p.bs.abl);
  add('BS_ASSET', 'SUBTOTAL', 'Total investments at fair value', s.investments, s.prior.investments);
  add('BS_ASSET', 'LINE', 'Cash and equivalents', s.cash, p.bs.cash);
  add('BS_ASSET', 'LINE', 'Interest receivable', s.receivable, p.bs.receivable);
  add('BS_ASSET', 'TOTAL', 'Total assets', s.assets, s.prior.assets);
  add('BS_LIABILITY', 'LINE', 'Credit facility', s.facility, p.bs.facility);
  add('BS_LIABILITY', 'LINE', 'Accrued management fee', s.feePayable, p.bs.feePayable);
  add('BS_LIABILITY', 'LINE', 'Accrued expenses and interest', s.accrued, p.bs.accrued);
  add('BS_LIABILITY', 'SUBTOTAL', 'Total liabilities', s.liabilities, s.prior.liabilities);
  add('BS_NET', 'LINE', 'Capital contributions', s.contributions, p.bs.contributions);
  add('BS_NET', 'LINE', 'Cumulative distributions', s.distributions, p.bs.distributions);
  add('BS_NET', 'LINE', 'Accumulated net investment income and gains', s.accumulated, p.bs.accumulated);
  add('BS_NET', 'TOTAL', 'Net assets', s.netAssets, s.prior.netAssets);
  add('OPS', 'LINE', 'Cash interest income', s.interest, p.ops.interest);
  add('OPS', 'LINE', 'PIK interest income', s.pik, p.ops.pik);
  add('OPS', 'LINE', 'Fee and other income', s.feeIncome, p.ops.feeIncome);
  add('OPS', 'SUBTOTAL', 'Total investment income', s.income, s.prior.income);
  add('OPS', 'LINE', 'Management fee', s.mgmt, p.ops.mgmt);
  add('OPS', 'LINE', 'Interest and credit facility expense', s.facilityInterest, p.ops.facilityInterest);
  add('OPS', 'LINE', 'Professional fees', s.professional, p.ops.professional);
  add('OPS', 'LINE', 'Other expenses', s.other, p.ops.other);
  add('OPS', 'SUBTOTAL', 'Total expenses', s.expenses, s.prior.expenses);
  add('OPS', 'TOTAL', 'Net investment income', s.nii, s.prior.income - s.prior.expenses);
  add('OPS', 'LINE', 'Net realized gain on investments', s.realized, p.ops.realized);
  add('OPS', 'LINE', 'Net change in unrealized appreciation (depreciation)', s.unrealized, p.ops.unrealized);
  add('OPS', 'SUBTOTAL', 'Net realized and unrealized gain', s.gains, p.ops.realized + p.ops.unrealized);
  add('OPS', 'TOTAL', 'Net increase in net assets from operations', s.netIncrease, priorNetIncrease);
  add('CHANGES', 'SUBTOTAL', 'Net increase from operations', s.netIncrease);
  add('CHANGES', 'LINE', 'Capital contributions', s.chContributions);
  add('CHANGES', 'LINE', 'Distributions to investors', s.chDistributions);
  add('CHANGES', 'SUBTOTAL', 'Net increase from capital transactions', s.netCapital);
  add('CHANGES', 'SUBTOTAL', 'Total increase in net assets', s.totalIncrease);
  add('CHANGES', 'LINE', 'Beginning of period', s.beginning);
  add('CHANGES', 'TOTAL', 'End of period', s.netAssets);
  add('CASH', 'LINE', 'Net increase in net assets from operations', s.netIncrease, priorNetIncrease);
  add('CASH', 'LINE', 'Net realized gain on investments', -s.realized, -p.ops.realized);
  add('CASH', 'LINE', 'Net change in unrealized (appreciation) depreciation', -s.unrealized, -p.ops.unrealized);
  add('CASH', 'LINE', 'PIK interest income', -s.pik, -p.ops.pik);
  add('CASH', 'LINE', 'Purchases of investments', s.purchases, pc.purchases);
  add('CASH', 'LINE', 'Proceeds from sales and repayments', s.proceeds, pc.proceeds);
  add('CASH', 'LINE', 'Increase in interest receivable', s.receivableChange, pc.receivableChange);
  add('CASH', 'LINE', 'Increase in accrued liabilities', s.accruedChange, null);
  add('CASH', 'LINE', 'Capital contributions', s.chContributions, null);
  add('CASH', 'LINE', 'Distributions paid to partners', s.chDistributions, null);
  add('CASH', 'LINE', 'Repayment of credit facility', s.facilityChange, pc.facilityChange);
  add('CASH', 'LINE', 'Net increase in cash', s.cashChange, p.bs.cash - pc.begin);
  add('CASH', 'LINE', 'Beginning of period', s.cashBegin, pc.begin);
  add('CASH', 'TOTAL', 'End of period', s.cash, p.bs.cash);
  return lines;
}

/** Shares a total across holdings by weight, $000 to dollars, the remainder on the first. */
function allocate(total: number, holdings: Holding[], weight: (holding: Holding) => number): Map<string, number> {
  const parts = split(Math.round(total * K), holdings.map(weight));
  return new Map(holdings.map((holding, index) => [holding.key, parts[index]]));
}

const markOf = (holding: Holding | undefined) => (holding && holding.par ? Math.round((holding.fair / holding.par) * 10000) / 100 : null);

function positionsOf(model: HalyardModel, s: Statements): RecPosition[] {
  const prior = new Map(model.holdingsPrior.map((holding) => [holding.key, holding]));
  const all = model.holdings;
  const held = all.filter((holding) => holding.fair > 0);
  const priorHeld = model.holdingsPrior.filter((holding) => holding.fair > 0);
  const interest = allocate(s.interest, priorHeld, (holding) => holding.fair);
  const fees = allocate(s.feeIncome, held, (holding) => holding.fair);
  const beginAccrued = allocate(model.prior.bs.receivable, priorHeld, (holding) => holding.fair);
  const endAccrued = allocate(s.receivable, held, (holding) => holding.fair);
  const groupName: Record<HoldingClass, string> = { senior: 'Senior secured', unitranche: 'Unitranche', mezz: 'Mezzanine', abl: 'Asset-based' };
  return all.map((holding) => {
    const before = prior.get(holding.key)!;
    const act = model.activity[holding.key] ?? {};
    const purchases = (act.purchases ?? 0) * K;
    const repayments = (act.repayments ?? 0) * K;
    const pik = (act.pik ?? 0) * K;
    const realized = (act.realized ?? 0) * K;
    const begin = before.fair * K;
    const endFv = holding.fair * K;
    const unrealizedChg = ((holding.fair - holding.cost) - (before.fair - before.cost)) * K;
    const mark = markOf(holding) ?? 100;
    const accruedEnd = endAccrued.get(holding.key) ?? 0;
    return {
      id: positionId(holding.key), code: positionId(holding.key), name: holding.company, group: groupName[holding.cls],
      mark, agentMark: mark, marketValue: endFv, bookSource: 'INTERNAL',
      roll: {
        begin, purchases, repayments, sales: 0, pik, amort: 0, unrealizedChg, realized,
        interest: interest.get(holding.key) ?? 0, fees: fees.get(holding.key) ?? 0,
        beginUnrealized: (before.fair - before.cost) * K, beginAccrued: beginAccrued.get(holding.key) ?? 0,
        endAccrued: accruedEnd, endFv, ourAccrued: accruedEnd,
      },
      rollId: `${positionId(holding.key)}-ROLL`, rollName: `${holding.company} roll-forward`,
    };
  });
}

function trialBalanceOf(model: HalyardModel, s: Statements): PackTbLine[] {
  const lines: PackTbLine[] = [];
  const classOf: Record<string, AccountClass> = { Asset: 'ASSET', Liability: 'LIABILITY', Capital: 'CAPITAL', Income: 'INCOME', Expense: 'EXPENSE', 'Gain/loss': 'GAIN_LOSS' };
  const dr = (account: string, accountName: string, cls: string, amount: number) => {
    const debit = amount >= 0 ? amount : 0;
    const credit = amount < 0 ? -amount : 0;
    const flow = cls === 'Income' || cls === 'Expense' || cls === 'Gain/loss';
    lines.push({
      id: `HSCF2-TB-${account}`, name: `${account} ${accountName}`, account, accountName, accountClass: classOf[cls], debit, credit, balance: debit - credit,
      navLine: null, periodStart: flow ? '2026-07-01' : null,
    });
  };
  const cr = (account: string, accountName: string, cls: string, amount: number) => dr(account, accountName, cls, -amount);
  const operating = 9_350_000;
  const facilityUnused = 350_000;
  const professional = { legal: 300_000, audit: 250_000 };
  const accrued = { prof: 450_000, interest: 650_000 };
  dr('1100', 'Investments, at cost', 'Asset', s.cost * K);
  dr('1150', 'Unrealized appreciation on investments', 'Asset', (s.investments - s.cost) * K);
  dr('1200', 'Cash - operating account', 'Asset', operating);
  dr('1210', 'Cash - collection account', 'Asset', s.cash * K - operating);
  dr('1300', 'Interest receivable', 'Asset', s.receivable * K);
  cr('2100', 'Revolving credit facility', 'Liability', s.facility * K);
  cr('2200', 'Management fees payable', 'Liability', s.feePayable * K);
  cr('2300', 'Accrued professional fees', 'Liability', accrued.prof);
  cr('2310', 'Accrued facility interest and fees', 'Liability', accrued.interest);
  cr('2320', 'Other accrued expenses', 'Liability', s.accrued * K - accrued.prof - accrued.interest);
  cr('3100', "Partners' capital, beginning of period", 'Capital', s.beginning * K);
  cr('3200', 'Capital contributions', 'Capital', s.chContributions * K);
  dr('3300', 'Distributions to partners', 'Capital', -s.chDistributions * K);
  cr('4100', 'Interest income', 'Income', s.interest * K);
  cr('4110', 'Payment-in-kind interest income', 'Income', s.pik * K);
  cr('4200', 'Fee income', 'Income', s.feeIncome * K);
  dr('5100', 'Management fees', 'Expense', s.mgmt * K);
  dr('5200', 'Interest expense - credit facility', 'Expense', s.facilityInterest * K - facilityUnused);
  dr('5210', 'Unused commitment fees', 'Expense', facilityUnused);
  dr('5300', 'Legal fees', 'Expense', professional.legal);
  dr('5310', 'Audit and tax fees', 'Expense', professional.audit);
  dr('5320', 'Fund administration fees', 'Expense', s.professional * K - professional.legal - professional.audit);
  dr('5400', 'Other expenses', 'Expense', s.other * K);
  cr('6100', 'Net realized gain on investments', 'Gain/loss', s.realized * K);
  cr('6200', 'Net change in unrealized appreciation', 'Gain/loss', s.unrealized * K);
  void model;
  return lines;
}

function valuationsOf(model: HalyardModel): PackValuation[] {
  return model.holdings.filter((holding) => holding.fair > 0).map((holding, index) => {
    const third = index % 2 === 0;
    const fv = holding.fair * K;
    return {
      id: `HSCF2-VAL-${holding.key.toUpperCase()}`, name: `${holding.company} valuation`, positionId: positionId(holding.key),
      date: third ? '2026-09-30' : '2026-10-14', sourceType: third ? 'THIRD_PARTY' : 'GP_MEMO', method: 'Yield analysis',
      provider: third ? 'Larkhill Valuation Group' : 'Halyard Capital Partners II GP', fairValue: fv,
      low: Math.round((fv * 0.985) / K) * K, high: Math.round((fv * 1.012) / K) * K, document: third ? 'Third-party valuation report' : 'GP valuation memo',
    };
  });
}

function activitiesOf(model: HalyardModel): PackActivity[] {
  return [
    ...model.calls.map((call) => ({ id: `HSCF2-CALL-${call.no}`, name: `Capital call ${call.no}`, kind: 'CAPITAL_CALL', date: call.date, amount: call.amount, status: 'FUNDED', outstanding: 0 })),
    ...model.distributions.map((dist, index) => ({ id: `HSCF2-DIST-${index + 1}`, name: `Distribution ${index + 1}`, kind: 'DISTRIBUTION', date: dist.date, amount: dist.amount, status: 'PAID', outstanding: 0 })),
  ];
}

function packOf(model: HalyardModel, s: Statements): PackInput {
  const accounts = capitalAccountsOf(model, s);
  return {
    baseCurrency: 'USD',
    required: null,
    notesIncluded: true,
    trialBalance: trialBalanceOf(model, s),
    capitalAccounts: accounts,
    valuations: valuationsOf(model),
    holdings: model.holdings.filter((holding) => holding.fair > 0).map((holding) => ({
      id: positionId(holding.key), name: holding.company, fairValue: holding.fair * K, cost: holding.cost * K, currency: holding.currency ?? 'USD',
    })),
    fx: [],
    marketRates: [],
    activities: activitiesOf(model),
    commitments: model.investors.map((investor) => ({ id: `HSCF2-COMMIT-${investor.key.toUpperCase()}`, name: `${investor.name} commitment`, investorId: `HSCF2-INV-${investor.key.toUpperCase()}`, amount: investor.commitment })),
    settings: {
      valuationCoveragePct: 100, thirdPartyCoveragePct: null, fxTolerancePct: null, fxHedgeTargetPct: null,
      totalCommitments: model.terms.commitments, undrawnCommitments: model.terms.commitments - s.contributions * K,
    },
  };
}

function cashOf(model: HalyardModel): CashRecInput {
  const flow = (id: string, key: string, type: string, date: string, amount: number): CashFlowFact => {
    const holding = model.holdings.find((item) => item.key === key)!;
    return { id, code: id, name: `${holding.company} ${type.toLowerCase().replace(/_/g, ' ')}`, positionId: positionId(key), positionName: holding.company, type, date, amount };
  };
  const flows: CashFlowFact[] = [
    flow('CF-01', 'pinecrest', 'PURCHASE', '2026-07-15', -10_200_000),
    flow('CF-02', 'fenwick', 'REPAYMENT', '2026-08-12', 28_900_000),
    flow('CF-03', 'kestrel', 'PURCHASE', '2026-08-05', -12_100_000),
    flow('CF-04', 'meridian', 'PURCHASE', '2026-08-20', -6_000_000),
    flow('CF-05', 'atlas', 'PURCHASE', '2026-09-10', -15_900_000),
    flow('CF-06', 'cobalt', 'REPAYMENT', '2026-09-15', 10_000_000),
    flow('CF-07', 'cobalt', 'INTEREST', '2026-09-15', 1_210_000),
    flow('CF-08', 'northwind', 'INTEREST', '2026-09-30', 1_520_000),
    flow('CF-09', 'quillon', 'INTEREST', '2026-09-30', 1_450_000),
  ];
  const txn = (id: string, date: string, amount: number, description: string, counterparty: string, reference: string): BankTxnFact => (
    { id, code: id, accountId: 'HSCF2-ACCT-OPS', date, amount, description, counterparty, reference }
  );
  const transactions: BankTxnFact[] = [
    txn('BT-01', '2026-07-15', -10_200_000, 'Wire out: Pinecrest Education term loan funding', 'Pinecrest Education Group, LLC', 'PINE-TL-0715'),
    txn('BT-02', '2026-08-12', 28_900_000, 'Wire in: Fenwick Packaging term loan payoff at par', 'Fenwick Packaging, LLC', 'FENW-PAYOFF'),
    txn('BT-03', '2026-08-05', -12_100_000, 'Wire out: Kestrel Aerospace delayed draw funding', 'Kestrel Aerospace, Inc.', 'KEST-DDTL-0805'),
    txn('BT-04', '2026-08-20', -6_000_000, 'Wire out: Meridian Specialty Finance ABL advance', 'Meridian Specialty Finance, LLC', 'MERI-ABL-0820'),
    txn('BT-05', '2026-09-10', -15_900_000, 'Wire out: Atlas Industrial Rentals ABL advance', 'Atlas Industrial Rentals, Inc.', 'ATLS-ABL-0910'),
    txn('BT-06', '2026-09-15', 10_000_000, 'Wire in: Cobalt Software partial repayment', 'Cobalt Software, Inc.', 'COBA-PREPAY-0915'),
    txn('BT-07', '2026-09-15', 1_210_000, 'Wire in: Cobalt Software interest', 'Cobalt Software, Inc.', 'COBA-INT-0915'),
    txn('BT-08', '2026-09-30', 1_520_000, 'Wire in: Northwind Logistics interest', 'Northwind Logistics, LLC', 'NWND-INT-0930'),
    txn('BT-09', '2026-09-30', 1_450_000, 'Wire in: Quillon Health interest', 'Quillon Health Partners, LLC', 'QUIL-INT-0930'),
  ];
  return {
    fundId: FUND_ID, fundCode: 'HSCF2-FUND', fundName: 'Halyard Senior Credit Fund II', clientId: 'BILL_MCMAHON', periodEnd: model.periodEnd, priorPeriodEnd: model.previous,
    accounts: [{ id: 'HSCF2-ACCT-OPS', code: 'HSCF2-ACCT-OPS', name: 'Operating account', bankName: 'Fifth Harbor Bank', accountNumber: '****4410' }],
    flows, transactions, rules: DEFAULT_CASH_RULES.map((rule) => ({ ...rule })), adjustments: [], locked: [],
  };
}

function pagesOf(model: HalyardModel, s: Statements, pack: PackInput): ScenarioPage[] {
  const accounts = pack.capitalAccounts;
  const quarterly = Math.round(model.terms.commitments * (model.terms.feeRatePct / 100) / 4);
  const charged = s.mgmt * K;
  return [
    { page: 1, part: 'Cover', text: 'Halyard Senior Credit Fund II. Quarterly NAV Package for the quarter ended September 30, 2026. Prepared by Quayside Fund Administration for Halyard Capital Partners II GP, LLC. Issued October 27, 2026. Unaudited.' },
    { page: 2, part: 'NAV summary and bridge', text: `Net asset value, June 30, 2026 ${money(s.beginning * K)}. Capital contributions ${money(s.chContributions * K)}. Distributions to partners (${money(Math.abs(s.chDistributions) * K)}). Total investment income ${money(s.income * K)}. Total expenses (${money(s.expenses * K)}). Net realized gain ${money(s.realized * K)}. Net change in unrealized ${s.unrealized < 0 ? '(' : ''}${money(Math.abs(s.unrealized) * K)}${s.unrealized < 0 ? ')' : ''}. Net asset value, September 30, 2026 ${money(s.netAssets * K)}.` },
    { page: 3, part: 'Statements of Assets and Liabilities', text: `(in thousands) As of September 30, 2026 and June 30, 2026. Total investments, at fair value ${thousands(s.investments)} / ${thousands(s.prior.investments)}. Cash and cash equivalents ${thousands(s.cash)} / ${thousands(model.prior.bs.cash)}. Interest receivable ${thousands(s.receivable)} / ${thousands(model.prior.bs.receivable)}. Revolving credit facility ${thousands(s.facility)} / ${thousands(model.prior.bs.facility)}. Management fees payable ${thousands(s.feePayable)} / ${thousands(model.prior.bs.feePayable)}. Accrued expenses and other liabilities ${thousands(s.accrued)} / ${thousands(model.restated?.accrued ?? model.prior.bs.accrued)}. Total net assets ${thousands(s.netAssets)} / ${thousands(s.beginning)}.` },
    { page: 7, part: 'Notes to the financial statements', text: [
      'Note 1. Organization. Halyard Senior Credit Fund II (the "Fund") is a Delaware limited partnership formed to make senior secured, unitranche, mezzanine and asset-based loans to middle-market companies. The Fund held its final close on September 30, 2024 with total commitments of $600,000,000. Its investment period ends on December 31, 2027.',
      'Note 2. Significant accounting policies. The Fund is an investment company under ASC 946 and reports investments at fair value under ASC 820. Each loan is valued by the general partner using a yield analysis, reviewed each quarter; about half the portfolio by value is also valued by an independent valuation firm.',
      `Note 3. Management fee and carried interest. The general partner charges a management fee of ${model.terms.feeRatePct.toFixed(2)}% a year on commitments during the investment period, payable quarterly in arrears. Carried interest is ${model.terms.carryPct}% of profits after a ${model.terms.prefPct}% preferred return, with a ${model.terms.catchUpPct}% catch-up. Carried interest is a reallocation of partners' capital from the limited partners to the general partner, worked on a hypothetical liquidation at net asset value; it is not an expense of the Fund.`,
      `Note 4. Credit facility. ${money(s.facility * K)} was drawn at September 30, 2026 (June 30, 2026: ${money(model.prior.bs.facility * K)}). Interest is Term SOFR plus 2.35%.`,
      'Note 6. Subsequent events. The general partner issued a notice for a capital call of $30,000,000 due November 16, 2026, and declared a distribution of $9,500,000 payable December 18, 2026.',
    ].join('\n') },
    { page: 10, part: 'Capital account summary', text: ['Investor | Beginning | Contributions | Distributions | Allocated income | Carry | Ending | Fee | Ownership %',
      ...accounts.map((a) => `${a.name} | ${money(a.opening!)} | ${money(a.contributions!)} | (${money(Math.abs(a.distributions!))}) | ${money(a.pnl!)} | ${money(a.carry!)} | ${money(a.closing!)} | ${money(a.mgmtFee!)} | ${a.ownershipPct!.toFixed(4)}`),
    ].join('\n') },
    { page: 11, part: 'Management fee calculation', text: `Fee basis: total commitments ${money(model.terms.commitments)}. Annual rate ${model.terms.feeRatePct.toFixed(2)}%, charged quarterly in arrears at one quarter of the annual rate. Fee for the quarter ${money(quarterly)}. Prior-period true-up and rounding ${money(charged - quarterly)}. Management fee charged for the quarter ${money(charged)}. Management fees payable at September 30, 2026 (paid in arrears after the quarter end) ${money(s.feePayable * K)}.` },
    { page: 13, part: 'Valuation support summary', text: pack.valuations.map((v) => `${v.name.replace(' valuation', '')}: fair value ${money(v.fairValue!)}, ${v.document} by ${v.provider}, ${v.method}, dated ${v.date}, range ${money(v.low!)} to ${money(v.high!)}.`).join('\n') },
    { page: 14, part: 'Capital calls and distributions', text: `Capital call 8, due August 14, 2026: called $30,000,000, received $30,000,000, outstanding nil. Contributions received in the quarter ${money(s.chContributions * K)}, as in the statements. Quarterly income distribution paid September 25, 2026: ${money(Math.abs(s.chDistributions) * K)}.` },
  ];
}

function historyOf(model: HalyardModel): ScenarioHistory[] {
  const prior = new Map(model.holdingsPrior.map((holding) => [holding.key, holding]));
  return model.holdings.filter((holding) => holding.fair > 0).map((holding) => {
    const q2 = markOf(prior.get(holding.key)) ?? 100;
    return {
      record: holding.company, attribute: 'POSITION_MARK',
      values: [{ asOf: '2026-03-31', value: Math.round((q2 - 0.25) * 100) / 100 }, { asOf: '2026-06-30', value: q2 }, { asOf: model.periodEnd, value: markOf(holding) ?? 100 }],
    };
  });
}

const BASE_LINEAGE: ScenarioLineage[] = [
  { figure: 'Statement lines (NAV_STATEMENT, every line)', source: 'FUND_ADMIN', from: 'halyard-senior-credit-fund-ii-q3-2026-nav-pack.pdf' },
  { figure: 'Bank statement balance (REC_EVIDENCE, EVIDENCE_AMOUNT)', source: 'BANK', from: 'Fifth Harbor Bank statement, account ****4410, September 2026' },
  { figure: 'Lender statement balance (REC_EVIDENCE, EVIDENCE_AMOUNT)', source: 'LENDER', from: 'Fifth Harbor Bank revolving facility statement, September 30, 2026' },
  { figure: 'Capital call and distribution notices (CAPITAL_ACTIVITY)', source: 'INVESTOR_SERVICES', from: 'Call and distribution notices issued by the general partner' },
  { figure: 'Position market values (POSITION, MARKET_VALUE)', source: 'INTERNAL', from: 'Our position book' },
  { figure: 'Agent marks (POSITION, POSITION_AGENT_MARK)', source: 'VALUATION_AGENT', from: 'Pricing from comparable spreads' },
  { figure: 'Our accrued interest (POSITION_ROLL, ROLL_OUR_ACCRUED)', source: 'INTERNAL', from: 'Loan-level accrual engine' },
];

/** The prior quarter's notes on the close record. */
const PRIOR_NOTES = [
  '## Outcome',
  'Q2 2026 certified on July 28, 2026 at $313,600,000. Every check tied once the load of the June pack was confirmed.',
  '## Queries for the administrator',
  'None open.',
].join('\n');

/** What a pack may change once the model is built and before the pack's pages are written: what was loaded. */
export interface ScenarioParts { model: HalyardModel; statements: Statements; input: RecInput; pack: PackInput }

/**
 * The clean close, built from a model. A pack that plants an error changes the
 * model (what the administrator reported), or changes what was loaded in edit,
 * or both.
 */
export function scenarioOf(model: HalyardModel = halyardModel(), edit?: (parts: ScenarioParts) => void): RecScenario {
  const s = statementsOf(model);
  const pack = packOf(model, s);
  const lines = statementLines(s, model);
  const positions = positionsOf(model, s);
  const scheduled = model.holdings.filter((holding) => holding.fair > 0);
  const input: RecInput = {
    fund: {
      id: FUND_ID, code: 'HSCF2-FUND', name: 'Halyard Senior Credit Fund II', strategy: 'Direct lending',
      frequency: 'QUARTERLY', lagDays: 37, commitments: model.terms.commitments, feeRatePct: model.terms.feeRatePct, prefPct: model.terms.prefPct,
      carryPct: model.terms.carryPct, catchUpPct: model.terms.catchUpPct, netIrr: null, hasFacility: true, capitalModel: 'DRAWDOWN',
      mgmtFeeBasis: 'COMMITMENTS', perfFeeBasis: 'WATERFALL', materialityBps: null,
    },
    periodEnd: model.periodEnd,
    priorAsOf: model.previous,
    priorKnowledge: '2026-07-28',
    today: '2026-11-03',
    statement: { id: STATEMENT_ID, label: 'Halyard Senior Credit Fund II, September 30, 2026', receivedDate: '2026-10-27', certified: false, tolerancePct: 0.5 },
    lines,
    positions,
    adminSchedule: {
      total: scheduled.reduce((total, holding) => total + holding.fair * K, 0), count: scheduled.length, sources: [],
      cost: scheduled.reduce((total, holding) => total + holding.cost * K, 0),
      positions: scheduled.map((holding) => ({ id: positionId(holding.key), name: holding.company, value: holding.fair * K, cost: holding.cost * K })),
    },
    pack,
    income: null,
    sourceChecks: null,
    evidence: {
      bank: s.cash * K, lender: s.facility * K,
      bankEntityId: 'HSCF2-EVID-BANK', bankEntityName: 'Fifth Harbor Bank statement, September 2026',
      lenderEntityId: 'HSCF2-EVID-LENDER', lenderEntityName: 'Lender statement, September 30, 2026',
    },
    capital: {
      calls: model.calls.map((call) => ({ date: call.date, amount: call.amount, id: `HSCF2-CALL-${call.no}`, name: `Capital call ${call.no}` })),
      callsInPeriod: model.calls.filter((call) => call.date > model.previous && call.date <= model.periodEnd).reduce((total, call) => total + call.amount, 0),
      distributionsInPeriod: model.distributions.filter((dist) => dist.date > model.previous && dist.date <= model.periodEnd).reduce((total, dist) => total + dist.amount, 0),
      distributions: model.distributions.map((_, index) => ({ id: `HSCF2-DIST-${index + 1}`, name: `Distribution ${index + 1}` })),
    },
    close: { id: 'HSCF2-CLOSE-2026Q3', name: 'Q3 2026 close', signoff: 'Not started', certifiedAt: null, certifiedBy: null, certifiedNav: null },
    dispositions: {},
    driftThresholdPct: 10,
  };
  edit?.({ model, statements: s, input, pack });
  return {
    input,
    cash: cashOf(model),
    pages: pagesOf(model, s, pack),
    history: historyOf(model),
    lineage: BASE_LINEAGE.map((entry) => ({ ...entry })),
    mapping: lines.map((line) => ({ printed: line.label, statement: line.statement, chartLine: line.label })),
    priorNotes: PRIOR_NOTES,
  };
}
