/**
 * Income from positions: what the fund's positions should have earned over the period at their own terms,
 * against the interest and PIK income the administrator's statement of operations reports.
 *
 * This is the oversight check for a manager that does not keep a full shadow book. It needs only what the
 * manager holds anyway: each position's par and its coupon (or the security's terms and interest contracts).
 * Each position is accrued by the cashflow engine's own rules, so a figure here is worked out the way every
 * projection is (docs/CASHFLOW_ENGINE.md):
 *
 *   terms     resolveTerms: interest contract, then the security master, then the position's coupon
 *             ("S+575", "12.5% fixed", "S + 5.50% (2.00% PIK)"), then stated defaults, each with its source
 *   rate      buildRate: a fixed coupon, or the index plus the spread, with floor and cap
 *   index     a forward curve when one is loaded; otherwise, stated as an assumption, the index the
 *             administrator's schedule implies (its all-in rates less their spreads, the median)
 *   accrual   yearFraction over the period by the instrument's day count, on the average of opening and
 *             closing par, so a purchase or repayment in the period counts for about half
 *
 * A position flagged non-accrual earns nothing. A position whose terms cannot be read is listed, not guessed.
 * Pure: the caller reads the records.
 */

import { buildRate, curveIndexOf, resolveTerms, yearFraction, parsePricing, type Curve, type MarketData, type TermRecord } from './cashflow-engine';
import type { RecBind } from './fund-rec';

/** The share of the reported figure the expected income may differ by before it is a review item, when the fund sets none. */
export const DEFAULT_INCOME_TOLERANCE_PCT = 5;

export interface IncomePosition {
  id: string;
  name: string;
  /** Par at the date the period is compared with, and at the period end. Null when not on file at that date. */
  openingPar: number | null;
  closingPar: number | null;
  /** Whose par it is: our book's, or the administrator's schedule when our book has none. */
  parFrom: 'BOOK' | 'ADMINISTRATOR' | null;
  /** The coupon as our book describes it, and as the administrator's schedule prints it ("S + 6.25%, 10.35%"). */
  coupon: string | null;
  adminCoupon: string | null;
  nonAccrual: boolean;
  /** The position's security and its interest contracts, as the cashflow engine reads them. */
  security: TermRecord | null;
  contracts: TermRecord[];
  sources: { par: RecBind[]; coupon: RecBind[]; adminCoupon: RecBind[]; security: RecBind[]; nonAccrual: RecBind[] };
}

export interface IncomeCheckInput {
  /** The date the period is compared with (its opening) and the period end. */
  previous: string;
  periodEnd: string;
  positions: IncomePosition[];
  curves: Curve[];
  /** Interest and PIK income the statement of operations reports for the period. */
  reported: { cash: number | null; pik: number | null; cashSources: RecBind[]; pikSources: RecBind[] };
  tolerancePct: number;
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

const present = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);
const percent = (value: number) => `${(value * 100).toFixed(2)}%`;

/** The all-in rate a schedule prints after the spread: "S + 6.25%, 10.35%" is 10.35%. */
export function printedAllIn(coupon: string | null | undefined): number | null {
  const parts = String(coupon || '').split(',');
  if (parts.length < 2) return null;
  const hit = parts[parts.length - 1].match(/(\d+(?:\.\d+)?)\s*%/);
  return hit ? Number(hit[1]) / 100 : null;
}

/**
 * The index levels the administrator's schedule implies, one for each index family it prints (SOFR, EURIBOR,
 * SONIA): each floating line's printed all-in rate less its spread (and less any PIK in it), the median, so one
 * odd line does not move it. A family with no line printing both has none.
 */
export function impliedIndexes(coupons: Array<string | null>): Map<string, { rate: number; from: number }> {
  const byFamily = new Map<string, number[]>();
  for (const coupon of coupons) {
    const pricing = parsePricing(coupon);
    const allIn = printedAllIn(coupon);
    if (!pricing.index || pricing.spread == null || allIn == null) continue;
    const level = allIn - pricing.spread - (pricing.pik ?? 0);
    if (level <= 0 || level >= 0.2) continue;
    byFamily.set(pricing.index, [...(byFamily.get(pricing.index) || []), level]);
  }
  const out = new Map<string, { rate: number; from: number }>();
  for (const [family, levels] of byFamily) {
    levels.sort((left, right) => left - right);
    const middle = Math.floor(levels.length / 2);
    const rate = levels.length % 2 ? levels[middle] : (levels[middle - 1] + levels[middle]) / 2;
    out.set(family, { rate: Math.round(rate * 1e6) / 1e6, from: levels.length });
  }
  return out;
}

/** The day after a date, where the period's accrual starts. */
function dayAfter(date: string): string {
  return new Date(new Date(`${date}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);
}

/**
 * The par a position earns on over the period. With par on file at both dates, the average, so a position
 * bought or repaid in the period (on file at one date, not the other) is held for half of it. When the fund has
 * no par at all at one of the dates (the first schedule loaded), the other date's par stands for the period.
 */
function averagePar(position: IncomePosition, both: boolean): number | null {
  if (!present(position.openingPar) && !present(position.closingPar)) return null;
  if (!both) return position.closingPar ?? position.openingPar;
  return ((position.openingPar ?? 0) + (position.closingPar ?? 0)) / 2;
}

export function expectedIncome(input: IncomeCheckInput): IncomeCheck {
  const implied = impliedIndexes(input.positions.map((position) => position.adminCoupon));
  // A floating position with no curve takes the level implied for its own index family, never another's.
  const marketFor = (index: string | null): MarketData => {
    const family = curveIndexOf(index);
    const level = family ? implied.get(family) : undefined;
    return {
      curves: input.curves,
      flat: level ? { rate: level.rate, source: { level: 'DEFAULT', entityId: null, domainCode: null, attributeCode: null, label: `${family} implied by the administrator's schedule`, raw: percent(level.rate) } } : null,
    };
  };
  const usedFamilies = new Set<string>();
  const assumptions = new Set<string>();
  const start = dayAfter(input.previous);
  const opened = input.positions.some((position) => present(position.openingPar));
  const closed = input.positions.some((position) => present(position.closingPar));
  const both = opened && closed;

  const rows: IncomeRow[] = input.positions.map((position) => {
    const par = averagePar(position, both);
    const label = position.coupon || position.adminCoupon;
    const termsFrom: IncomeRow['termsFrom'] = position.contracts.length ? 'CONTRACT' : position.coupon ? 'BOOK' : position.adminCoupon ? 'ADMINISTRATOR' : position.security ? 'SECURITY' : null;
    const couponSources = position.coupon ? position.sources.coupon : position.sources.adminCoupon;
    const rateSources = [...position.sources.security, ...couponSources];
    const base: IncomeRow = {
      id: position.id, name: position.name, averagePar: par, rate: null, pikRate: null, kind: null, index: null, indexFrom: null,
      spread: null, dayCount: null, yearFraction: null, expectedCash: null, expectedPik: null, termsFrom, note: null,
      sources: { par: position.sources.par, rate: rateSources, expected: [...position.sources.par, ...rateSources, ...position.sources.nonAccrual] },
    };
    if (!present(par) || par <= 0) return { ...base, note: 'No par on file at either date.' };

    const { terms } = resolveTerms({
      instrumentId: position.id,
      name: position.name,
      startDate: start,
      // The position is the instrument here: its average par is the face, and its coupon the pricing label.
      tranche: { id: position.id, name: position.name, attributes: { TRANCHE_SIZE: String(par), ...(label ? { TRANCHE_PRICING: label } : {}) } },
      security: position.security,
      contracts: position.contracts,
      schedule: [],
      deal: null,
    });
    if (!terms) return { ...base, note: 'Its terms could not be read.' };
    const term = terms.rateTerms.find((item) => item.from <= start && start < item.to) ?? terms.rateTerms[0];
    if (!term || (!label && !position.security && !position.contracts.length)) return { ...base, note: 'No coupon or terms on file: not interest-bearing, so not counted.' };
    for (const assumption of terms.assumptions) {
      // The maturity a position lacks does not move a quarter's income.
      if (!/maturity/i.test(assumption)) assumptions.add(assumption);
    }

    const build = buildRate(term.leg, marketFor(term.leg.index), { start, end: input.periodEnd });
    if (build.kind === 'FLOATING' && build.indexFrom === 'FLAT') usedFamilies.add(curveIndexOf(term.leg.index) || '');
    const fraction = yearFraction(input.previous, input.periodEnd, terms.dayCount);
    const indexFrom: IncomeRow['indexFrom'] = build.kind === 'FIXED' ? null : build.indexFrom === 'FLAT' ? 'IMPLIED' : build.indexFrom;
    const row: IncomeRow = {
      ...base,
      kind: build.kind,
      rate: build.allIn,
      pikRate: build.pik,
      index: build.kind === 'FLOATING' ? build.effectiveIndex : null,
      indexFrom,
      spread: build.kind === 'FLOATING' ? build.spread : null,
      dayCount: terms.dayCount,
      yearFraction: Math.round(fraction * 1e6) / 1e6,
    };
    if (build.kind === 'FLOATING' && indexFrom === 'NONE') return { ...row, note: 'Floating, and no curve or index level is on file for the period.' };
    if (position.nonAccrual) return { ...row, expectedCash: 0, expectedPik: 0, note: 'On non-accrual: earns nothing.' };
    return {
      ...row,
      expectedCash: Math.round(par * build.allIn * fraction * 100) / 100,
      expectedPik: Math.round(par * build.pik * fraction * 100) / 100,
    };
  });

  const used = [...usedFamilies].filter(Boolean).map((index) => ({ index, ...implied.get(index)! }));
  for (const level of used) {
    assumptions.add(`No ${level.index} curve is on file, so ${level.index} positions use ${percent(level.rate)}, the level the administrator's schedule implies (the median of ${level.from} all-in rates less their spreads).`);
  }
  if (rows.some((row) => present(row.expectedCash))) {
    assumptions.add(both
      ? 'Par is the average of opening and closing par, so a purchase or repayment during the period counts for about half of it.'
      : `No par is on file at ${opened ? input.periodEnd : input.previous}, so each position's par at ${opened ? input.previous : input.periodEnd} stands for the whole period.`);
  }
  const worked = rows.filter((row) => present(row.expectedCash));
  const expectedCash = Math.round(worked.reduce((total, row) => total + (row.expectedCash ?? 0), 0) * 100) / 100;
  const expectedPik = Math.round(worked.reduce((total, row) => total + (row.expectedPik ?? 0), 0) * 100) / 100;
  const differenceOf = (reported: number | null, expected: number) => (present(reported) && worked.length ? reported - expected : null);
  const pctOf = (difference: number | null, expected: number) => (present(difference) && expected ? (difference / expected) * 100 : null);
  const cashDifference = differenceOf(input.reported.cash, expectedCash);
  const pikDifference = differenceOf(input.reported.pik, expectedPik);
  const expectedSources = worked.flatMap((row) => row.sources.expected);
  return {
    present: input.positions.length > 0,
    rows,
    expectedCash,
    expectedPik,
    reportedCash: input.reported.cash,
    reportedPik: input.reported.pik,
    cashDifference,
    cashDifferencePct: pctOf(cashDifference, expectedCash),
    pikDifference,
    pikDifferencePct: pctOf(pikDifference, expectedPik),
    tolerancePct: input.tolerancePct,
    incomplete: rows.filter((row) => !present(row.expectedCash) && !row.note?.includes('not interest-bearing')).length,
    notInterestBearing: rows.filter((row) => row.note?.includes('not interest-bearing')).length,
    impliedIndex: used,
    assumptions: [...assumptions],
    sources: { expectedCash: expectedSources, expectedPik: expectedSources, reportedCash: input.reported.cashSources, reportedPik: input.reported.pikSources },
  };
}

/** The difference is beyond the tolerance: a review item. A difference on a figure the statement does not report is not. */
export function incomeOff(difference: number | null, differencePct: number | null, tolerancePct: number, floor = 5000): boolean {
  return present(difference) && present(differencePct) && Math.abs(difference) >= floor && Math.abs(differencePct) > tolerancePct;
}
