/**
 * Valuation models for one security, run on the security surfaces' Valuation tab and read by the
 * assistant through the same tab:
 *
 *   - A discounted cash flow (DCF) for a loan or a bond. The contractual cash flows come from the
 *     cashflow engine (resolveTerms + projectInstrument), projected per 100 of par from the As Of
 *     date, the same projection the deal, Operations and the books read. Each flow is weighted by
 *     the chance the borrower has not defaulted by then (an annual default rate), a default pays the
 *     recovery on the balance, and each is discounted at the base rate (the forward curve of the
 *     loan's index, or a flat level) plus a discount spread.
 *
 *   - The Takahashi-Alexander model (Yale, 2001) for an interest in another fund. From the latest NAV
 *     carried to today and the commitment still to be called, it projects calls, distributions and NAV
 *     year by year to the end of the fund's life, then discounts the net cash flows:
 *         call_t         = RC_t x unfunded_(t-1)
 *         distribution_t = RD_t x NAV_(t-1) x (1 + G),   RD_t = max(Y, (age_t / L) ^ B)
 *         NAV_t          = NAV_(t-1) x (1 + G) + call_t - distribution_t
 *
 * Pure functions of what the loader reads (security-valuation-store.ts); nothing here reads the
 * database. Amounts are dollars; prices per 100 of par; rates, spreads and growth are stated as
 * percent or basis points as their names say. Nothing is saved: a run is an estimate on screen.
 */
import { addMonths, daysBetween, findCurve, projectInstrument, rateOver, resolveTerms, type Curve, type FlatIndex, type InstrumentTerms, type Projection, type TermRecord, type TermSource } from './cashflow-engine';
import { xirr } from './calc-engine';
import type { CashFlowRow, FundInterest, PositionRow, SecurityBook } from './security-book';

const round = (n: number, d = 6) => Math.round(n * 10 ** d) / 10 ** d;
const sum = (values: Array<number | null | undefined>) => values.reduce<number>((total, v) => total + (v ?? 0), 0);
const years = (from: string, to: string) => daysBetween(from, to) / 365;

// ======================================================================================
// Loans and bonds: DCF
// ======================================================================================

/** Where the discount spread is taken from. */
export type SpreadFrom = 'CALIBRATED' | 'CONTRACTUAL' | 'MARK' | 'ENTERED';
export const SPREAD_FROM: readonly SpreadFrom[] = ['CALIBRATED', 'CONTRACTUAL', 'MARK', 'ENTERED'];

export interface DebtAssumptions {
  spreadFrom: SpreadFrom;
  /** The spread to discount at, basis points, when spreadFrom is ENTERED. */
  spreadBps: number | null;
  /** Added to the spread the source gives: a market move since it was set, basis points. */
  moveBps: number;
  /** A flat base rate, percent a year, used instead of the forward curve. Null reads the curve. */
  baseRatePct: number | null;
  /** The chance a year that the borrower defaults, percent. */
  defaultRatePct: number;
  /** What a default pays back, percent of the balance. */
  recoveryPct: number;
  /** Repaid in full on this date (an expected refinancing), instead of on the terms. Null keeps the terms. */
  exitDate: string | null;
  /**
   * Years from the valuation date after which the loan is taken as repaid at par (refinanced), capped at its maturity.
   * Null or zero runs to maturity. A loan starts at LOAN_EXPECTED_LIFE_YEARS; a bond at maturity. `exitDate` wins over it.
   * The calibration counts the same life from the trade date, so the spread and the valuation rest on one assumption.
   */
  expectedLifeYears: number | null;
}

/** A loan is refinanced well before maturity: the life the loan market quotes yield and discount margin to. */
export const LOAN_EXPECTED_LIFE_YEARS = 3.5;

export const DEFAULT_DEBT_ASSUMPTIONS: DebtAssumptions = {
  spreadFrom: 'CALIBRATED', spreadBps: null, moveBps: 0, baseRatePct: null, defaultRatePct: 0, recoveryPct: 70, exitDate: null, expectedLifeYears: null,
};

/** The date a life of `years` from `from` ends, or null for no life. */
export function lifeEndDate(from: string, years: number | null | undefined): string | null {
  return years != null && Number.isFinite(years) && years > 0 ? addMonths(from, Math.round(years * 12)) : null;
}

/** One projected cash flow date, per 100 of par outstanding at the start. */
export interface DebtFlow {
  date: string;
  interest: number;
  fee: number;
  principal: number;
  /** The balance owed just before the flow. */
  balance: number;
}

/** One row of the DCF: the contractual flow, what is expected after defaults, and its present value. */
export interface DcfRow extends DebtFlow {
  contractual: number;
  /** Chance the borrower has not defaulted by the date. */
  survival: number;
  /** Recovery on balances that defaulted since the last date. */
  recovery: number;
  expected: number;
  /** Base rate over the stretch since the last date, percent. */
  basePct: number;
  /** Base plus spread, percent. */
  ratePct: number;
  discountFactor: number;
  presentValue: number;
}

export interface DiscountCurve {
  /** The base rate over a stretch, as a decimal. */
  over: (start: string, end: string) => number;
  from: 'CURVE' | 'FLAT' | 'ENTERED' | 'IMPLIED' | 'NONE';
  label: string;
  curveId: string | null;
}

/** The flows after `from`, per 100 of the balance owed then, from a projection of the instrument. */
export function debtFlows(projection: Projection, from: string): { flows: DebtFlow[]; balance: number } {
  // The balance owed at `from`: funded and drawn, plus PIK capitalised, less principal repaid, on or before it.
  let balance = 0;
  for (const line of projection.flows) {
    if (line.date > from) continue;
    if (line.type === 'FUNDING' || line.type === 'DRAW') balance += -line.amount;
    else if (line.type === 'INTEREST_PIK') balance += line.amount;
    else if (line.type === 'PRINCIPAL_SCHEDULED' || line.type === 'PRINCIPAL_PREPAY' || line.type === 'BALLOON') balance -= line.amount;
  }
  if (balance <= 0) balance = projection.terms.fundedAtStart;
  const scale = balance > 0 ? 100 / balance : 0;
  const byDate = new Map<string, DebtFlow>();
  let running = 100;
  const after = [...projection.flows].filter((line) => line.date > from).sort((a, b) => a.date.localeCompare(b.date));
  for (const line of after) {
    const row = byDate.get(line.date) ?? { date: line.date, interest: 0, fee: 0, principal: 0, balance: running };
    if (line.type === 'INTEREST_CASH') row.interest += line.amount * scale;
    else if (line.type === 'COMMITMENT_FEE') row.fee += 0; // a fee on the undrawn amount: not owed on funded par
    else if (line.type === 'INTEREST_PIK') { running += line.amount * scale; }
    else if (line.type === 'PRINCIPAL_SCHEDULED' || line.type === 'PRINCIPAL_PREPAY' || line.type === 'BALLOON') { row.principal += line.amount * scale; running -= line.amount * scale; }
    else if (line.type === 'DRAW') { running += -line.amount * scale; }
    byDate.set(line.date, row);
  }
  const flows = [...byDate.values()].filter((f) => f.interest || f.principal || f.fee).map((f) => ({ ...f, interest: round(f.interest), principal: round(f.principal), balance: round(f.balance) }));
  return { flows, balance };
}

/** Cut the flows at an exit date: what falls after it is replaced by the balance repaid then, with interest to that day. */
export function exitAt(flows: DebtFlow[], from: string, exit: string | null): DebtFlow[] {
  if (!exit || exit <= from) return flows;
  const kept = flows.filter((f) => f.date <= exit);
  const next = flows.find((f) => f.date > exit);
  if (!next) return flows;
  const prevDate = kept.length ? kept[kept.length - 1].date : from;
  const owed = kept.length ? kept[kept.length - 1].balance - kept[kept.length - 1].principal : next.balance;
  const share = Math.max(0, Math.min(1, daysBetween(prevDate, exit) / Math.max(1, daysBetween(prevDate, next.date))));
  return [...kept, { date: exit, interest: round(next.interest * share), fee: 0, principal: round(owed), balance: round(owed) }];
}

/** Discount the flows at the base plus a spread, after expected defaults. */
export function discount(flows: DebtFlow[], from: string, curve: DiscountCurve, spreadBps: number, defaultRatePct: number, recoveryPct: number): { rows: DcfRow[]; value: number } {
  const hazard = Math.max(0, Math.min(0.999, defaultRatePct / 100));
  const rec = Math.max(0, recoveryPct / 100);
  let df = 1;
  let prevDate = from;
  let prevSurvival = 1;
  let value = 0;
  const rows: DcfRow[] = flows.map((f) => {
    const base = curve.over(prevDate, f.date);
    const rate = base + spreadBps / 10000;
    df /= 1 + rate * (Math.max(0, daysBetween(prevDate, f.date)) / 365);
    const survival = (1 - hazard) ** years(from, f.date);
    const contractual = f.interest + f.fee + f.principal;
    const recovery = (prevSurvival - survival) * f.balance * rec;
    const expected = contractual * survival + recovery;
    const pv = expected * df;
    value += pv;
    prevDate = f.date;
    prevSurvival = survival;
    return { ...f, contractual: round(contractual), survival: round(survival, 6), recovery: round(recovery), expected: round(expected), basePct: round(base * 100, 4), ratePct: round(rate * 100, 4), discountFactor: round(df, 8), presentValue: round(pv) };
  });
  return { rows, value: round(value, 6) };
}

/** The spread, basis points, that discounts the flows to a price. Null when no spread between -20% and 100% does. */
export function solveSpread(flows: DebtFlow[], from: string, curve: DiscountCurve, price: number, defaultRatePct: number, recoveryPct: number): number | null {
  if (!flows.length || !(price > 0)) return null;
  const pv = (s: number) => discount(flows, from, curve, s, defaultRatePct, recoveryPct).value;
  let lo = -2000;
  let hi = 10000;
  if ((pv(lo) - price) * (pv(hi) - price) > 0) return null;
  for (let i = 0; i < 100; i += 1) {
    const mid = (lo + hi) / 2;
    if (pv(mid) > price) lo = mid; else hi = mid;
  }
  return round((lo + hi) / 2, 1);
}

/** Weighted average life of the principal, years. */
export function weightedLife(flows: DebtFlow[], from: string): number | null {
  const principal = sum(flows.map((f) => f.principal));
  if (!principal) return null;
  return round(flows.reduce((s, f) => s + f.principal * years(from, f.date), 0) / principal, 2);
}

/** The base rate for discounting: an entered level, the curve of the loan's index, the index the coupon implies, or none. */
export function discountCurve(input: { curves: Curve[]; index: string | null; currency: string; flat: FlatIndex | null; enteredPct: number | null; impliedPct: number | null }): DiscountCurve {
  if (input.enteredPct != null) {
    const r = input.enteredPct / 100;
    return { over: () => r, from: 'ENTERED', label: `${round(input.enteredPct, 4)}% entered`, curveId: null };
  }
  const curve = findCurve(input.curves, input.index || 'SOFR', input.currency) ?? findCurve(input.curves, 'SOFR', input.currency);
  if (curve) return { over: (s, e) => rateOver(curve, s, e, false), from: 'CURVE', label: `${curve.name} forward curve${curve.asOf ? ` of ${curve.asOf}` : ''}`, curveId: curve.id };
  if (input.flat) { const r = input.flat.rate; return { over: () => r, from: 'FLAT', label: `${round(r * 100, 4)}% flat, ${input.flat.source.label}`, curveId: null }; }
  if (input.impliedPct != null) { const r = input.impliedPct / 100; return { over: () => r, from: 'IMPLIED', label: `${round(input.impliedPct, 4)}% flat, the coupon less the spread`, curveId: null }; }
  return { over: () => 0, from: 'NONE', label: 'No base rate on file: the discount rate is the spread alone', curveId: null };
}

export interface TermRead { term: string; label: string; level: TermSource['level']; entityId: string | null; domainCode: string | null; attributeCode: string | null; raw: string | null }

export interface DebtValuation {
  model: 'DCF';
  ok: boolean;
  /** Why it could not run, when it could not. */
  reason: string | null;
  asOfDate: string;
  inputs: DebtAssumptions;
  /** The spread each source gives, basis points, so the tab can show all four. */
  spreads: { contractual: number | null; calibrated: number | null; mark: number | null; entered: number | null };
  /** The spread discounted at, the source's plus the move, basis points. */
  spreadBps: number | null;
  base: { from: DiscountCurve['from']; label: string; curveId: string | null; nowPct: number | null };
  maturity: string | null;
  couponLabel: string;
  calibration: { tradeDate: string | null; purchasePrice: number | null; note: string | null };
  /** When the valuation takes the principal as repaid, and why: a date entered, the expected life, or the terms. */
  repayment: { date: string | null; from: 'ENTERED' | 'EXPECTED_LIFE' | 'MATURITY'; lifeYears: number | null; maturity: string | null };
  /** Value per 100 of par, before accrued interest: the present value of the flows less accrued. */
  price: number | null;
  /** Interest earned from the current period's start to the As Of date, per 100: in the next flow, taken off the price. */
  accrued: number;
  /** The date the terms were projected from: the accrual date on the security, else the earliest trade date, else the As Of date. */
  projectedFrom: string | null;
  markPrice: number | null;
  /** price less the mark, points. */
  differencePts: number | null;
  /** The yield the expected flows earn at the value, percent. */
  discountYieldPct: number | null;
  /** Percent change in value for 100 bp more spread, divided by 100: spread duration, years. */
  spreadDuration: number | null;
  weightedLife: number | null;
  /** What the value assumes defaults cost, points: value with no defaults less value. */
  expectedLossPts: number | null;
  heldPar: number;
  heldValue: number | null;
  heldFairValue: number | null;
  positions: Array<{ positionId: string; positionName: string; fundName: string; par: number | null; value: number | null; fairValue: number | null; difference: number | null; markPrice: number | null }>;
  sensitivity: Array<{ moveBps: number; price: number | null; heldValue: number | null }>;
  rows: DcfRow[];
  /** Total of the rows' present values: the price plus accrued. */
  totals: { contractual: number; expected: number; presentValue: number };
  terms: TermRead[];
  assumptions: string[];
}

export interface DebtValuationInput {
  book: Pick<SecurityBook, 'asOfDate' | 'security' | 'debt' | 'positions' | 'attributes'>;
  security: TermRecord | null;
  contracts: TermRecord[];
  curves: Curve[];
  assumptions?: Partial<DebtAssumptions> | null;
  /** LOAN starts from the expected life; anything else runs to maturity unless a life is entered. */
  assetClass?: string | null;
}

/** Project per 100 of par from a start date with the cashflow engine. */
export function projectFrom(start: string, input: { security: TermRecord | null; contracts: TermRecord[]; curves: Curve[]; flat: FlatIndex | null; maturity: string | null }): { terms: InstrumentTerms | null; projection: Projection | null } {
  const security: TermRecord | null = input.security || input.maturity
    ? { id: input.security?.id ?? 'security', name: input.security?.name ?? null, attributes: { ...(input.security?.attributes ?? {}), ...(input.maturity && !input.security?.attributes.MATURITY_DATE ? { MATURITY_DATE: input.maturity } : {}) } }
    : null;
  const { terms, flat } = resolveTerms({
    instrumentId: security?.id ?? 'security', name: 'Per 100 of par', startDate: start,
    tranche: { id: 'per-100', name: 'Per 100 of par', attributes: { TRANCHE_SIZE: '100' } },
    security, contracts: input.contracts, schedule: [], deal: null,
  });
  if (!terms) return { terms: null, projection: null };
  return { terms, projection: projectInstrument(terms, { curves: input.curves, flat: input.flat ?? flat }) };
}

const live = (positions: PositionRow[]) => positions.filter((p) => !p.hypothetical);

export function debtValuation(input: DebtValuationInput): DebtValuation {
  const { book } = input;
  const asOf = book.asOfDate;
  const d = book.debt;
  const recoveryOnFile = d?.recoveryPct != null ? (d.recoveryPct > 1 ? d.recoveryPct : d.recoveryPct * 100) : null;
  const inputs: DebtAssumptions = {
    ...DEFAULT_DEBT_ASSUMPTIONS,
    expectedLifeYears: String(input.assetClass || '').toUpperCase() === 'LOAN' ? LOAN_EXPECTED_LIFE_YEARS : null,
    recoveryPct: recoveryOnFile ?? (book.debt && /BOND|NOTE/i.test(book.attributes.find((a) => a.code === 'INSTRUMENT_TYPE')?.value ?? '') ? 40 : DEFAULT_DEBT_ASSUMPTIONS.recoveryPct),
    ...Object.fromEntries(Object.entries(input.assumptions ?? {}).filter(([, v]) => v !== undefined)),
  } as DebtAssumptions;
  if (!SPREAD_FROM.includes(inputs.spreadFrom)) inputs.spreadFrom = 'CALIBRATED';
  const positions = live(book.positions);
  const heldPar = sum(positions.map((p) => p.par));
  const heldFairValue = positions.some((p) => p.fairValue != null) ? sum(positions.map((p) => p.fairValue)) : null;
  const empty: DebtValuation = {
    model: 'DCF', ok: false, reason: null, asOfDate: asOf, inputs, spreads: { contractual: null, calibrated: null, mark: null, entered: inputs.spreadBps },
    spreadBps: null, base: { from: 'NONE', label: '', curveId: null, nowPct: null }, maturity: d?.maturity ?? null, couponLabel: '',
    calibration: { tradeDate: null, purchasePrice: null, note: null }, repayment: { date: null, from: 'MATURITY', lifeYears: null, maturity: d?.maturity ?? null }, price: null, accrued: 0, projectedFrom: null, markPrice: d?.price ?? null, differencePts: null, discountYieldPct: null,
    spreadDuration: null, weightedLife: null, expectedLossPts: null, heldPar, heldValue: null, heldFairValue, positions: [], sensitivity: [], rows: [],
    totals: { contractual: 0, expected: 0, presentValue: 0 }, terms: [], assumptions: [],
  };
  if (!d) return { ...empty, reason: 'Not a loan or a bond.' };
  if (!d.maturity && !input.contracts.length) return { ...empty, reason: 'No maturity date or contract on file, so there are no cash flows to project.' };
  if (d.maturity && d.maturity <= asOf) return { ...empty, reason: `The maturity date (${d.maturity}) is on or before the As Of date: nothing is left to project.` };

  // A floating coupon with a spread on file implies the index level it was set at.
  const impliedPct = d.couponType === 'FLOATING' && d.couponPct != null && d.spreadBps != null ? round(d.couponPct - d.spreadBps / 100, 4) : null;
  const flatFor = (pct: number | null): FlatIndex | null => pct == null ? null : { rate: pct / 100, source: { level: 'DEFAULT', entityId: null, domainCode: null, attributeCode: null, label: pct === inputs.baseRatePct ? 'Base rate entered on the Valuation tab' : 'Index implied by the coupon less the spread', raw: `${pct}%` } };
  const flat = flatFor(inputs.baseRatePct ?? impliedPct);
  // Project from when interest started accruing (the security's accrual date, else the earliest trade), so the
  // periods and coupon dates are the loan's own; the flows after the As Of date are what is valued.
  const traded = positions.filter((p) => p.tradeDate && p.tradeDate < asOf && p.cost != null && p.par);
  const tradeDate = traded.map((p) => p.tradeDate as string).sort()[0] ?? null;
  const accrualDate = String(input.security?.attributes.INTEREST_ACCRUAL_DATE ?? '').slice(0, 10);
  const start = [/^\d{4}-\d{2}-\d{2}$/.test(accrualDate) ? accrualDate : null, positions.map((p) => p.tradeDate).filter((x): x is string => Boolean(x)).sort()[0] ?? null]
    .filter((x): x is string => Boolean(x) && (x as string) < asOf).sort()[0] ?? asOf;
  const today = projectFrom(start, { security: input.security, contracts: input.contracts, curves: inputs.baseRatePct != null ? [] : input.curves, flat, maturity: d.maturity });
  if (!today.projection || !today.terms) return { ...empty, reason: 'The terms on file could not be read into a projection (no size, start or maturity).' };
  const terms = today.terms;
  const leg = terms.rateTerms.find((t) => t.from <= asOf && asOf < t.to)?.leg ?? terms.rateTerms[0]?.leg;
  const curve = discountCurve({ curves: input.curves, index: leg?.index ?? null, currency: terms.currency, flat: null, enteredPct: inputs.baseRatePct, impliedPct });
  const outstanding = debtFlows(today.projection, asOf);
  // When it is repaid: a date entered, else the expected life from the As Of date, else its terms. Never after maturity.
  const lastContractual = outstanding.flows.length ? outstanding.flows[outstanding.flows.length - 1].date : null;
  const entered = inputs.exitDate && inputs.exitDate > asOf ? inputs.exitDate : null;
  const byLife = entered ? null : lifeEndDate(asOf, inputs.expectedLifeYears);
  const exit = entered ?? byLife;
  const flows = exitAt(outstanding.flows, asOf, exit);
  const repaidOn = flows.length ? flows[flows.length - 1].date : null;
  const repayment: DebtValuation['repayment'] = {
    date: repaidOn,
    from: repaidOn && lastContractual && repaidOn < lastContractual ? (entered ? 'ENTERED' : 'EXPECTED_LIFE') : 'MATURITY',
    lifeYears: inputs.expectedLifeYears && inputs.expectedLifeYears > 0 ? inputs.expectedLifeYears : null,
    maturity: lastContractual,
  };
  // Interest earned from the period's start to the As Of date is in the next flow; it is taken off to give a clean price.
  const current = today.projection.periods.find((p) => p.start <= asOf && asOf < p.end);
  const accrued = current && outstanding.balance > 0
    ? round(current.cashInterest * (daysBetween(current.start, asOf) / Math.max(1, daysBetween(current.start, current.end))) * (100 / outstanding.balance), 6)
    : 0;
  if (!flows.length) return { ...empty, reason: 'The projection has no cash flows after the As Of date.' };
  const baseNow = curve.over(asOf, addMonths(asOf, 3));

  // Contractual: the loan's own spread (and credit adjustment); a fixed rate's coupon over the base across its life.
  const lifeEnd = flows[flows.length - 1].date;
  const contractual = leg
    ? leg.kind === 'FLOATING' ? round((leg.spread + leg.adjustment) * 10000, 1) : leg.fixedRate != null ? round((leg.fixedRate - curve.over(asOf, lifeEnd)) * 10000, 1) : null
    : null;
  const mark = d.price != null ? solveSpread(flows, asOf, curve, d.price + accrued, inputs.defaultRatePct, inputs.recoveryPct) : null;

  // Calibrated: the spread that prices the loan at what the funds paid, on the earliest trade date.
  const purchasePrice = traded.length ? round((sum(traded.map((p) => p.cost)) / sum(traded.map((p) => p.par))) * 100, 4) : null;
  let calibrated: number | null = null;
  let calibrationNote: string | null = null;
  if (tradeDate && purchasePrice != null && purchasePrice > 20 && purchasePrice < 150) {
    const then = projectFrom(tradeDate, { security: input.security, contracts: input.contracts, curves: inputs.baseRatePct != null ? [] : input.curves, flat, maturity: d.maturity });
    // The buyer priced it on the same expected life, counted from the trade date.
    const thenFlows = then.projection ? exitAt(debtFlows(then.projection, tradeDate).flows, tradeDate, lifeEndDate(tradeDate, inputs.expectedLifeYears)) : [];
    calibrated = solveSpread(thenFlows, tradeDate, curve, purchasePrice, inputs.defaultRatePct, inputs.recoveryPct);
    calibrationNote = `Cost over par across ${traded.length === 1 ? 'the position' : `${traded.length} positions`}, solved on the earliest trade date with today's base rates.`;
    if (calibrated == null) calibrationNote = 'No spread prices the loan at its cost on the trade date.';
  } else calibrationNote = traded.length ? 'The cost over par is not a price (below 20 or above 150), so there is nothing to calibrate to.' : 'No position carries a trade date before the As Of date with a cost and par, so there is nothing to calibrate to.';

  const spreads = { contractual, calibrated, mark, entered: inputs.spreadBps };
  const chosen = inputs.spreadFrom === 'CALIBRATED' ? calibrated ?? contractual
    : inputs.spreadFrom === 'MARK' ? mark ?? contractual
    : inputs.spreadFrom === 'ENTERED' ? inputs.spreadBps ?? contractual
    : contractual;
  const assumptions = [...today.projection.assumptions];
  if (inputs.spreadFrom === 'CALIBRATED' && calibrated == null) assumptions.push(`No calibrated spread (${calibrationNote}); the loan's own spread is used.`);
  if (inputs.spreadFrom === 'MARK' && mark == null) assumptions.push('No price on file to solve a spread from; the loan\'s own spread is used.');
  if (inputs.spreadFrom === 'ENTERED' && inputs.spreadBps == null) assumptions.push('No spread entered; the loan\'s own spread is used.');
  if (chosen == null) return { ...empty, spreads, reason: 'No spread to discount at: none on file, none could be solved and none was entered.', assumptions };
  const spreadBps = round(chosen + (inputs.moveBps || 0), 1);
  if (curve.from === 'NONE') assumptions.push('No forward curve, flat index or implied index: the discount rate is the spread alone. Enter a base rate to add one.');
  if (repayment.from === 'ENTERED') assumptions.push(`Repaid in full on ${repayment.date} at par, instead of on its terms.`);
  if (repayment.from === 'EXPECTED_LIFE') assumptions.push(`Taken as repaid at par on ${repayment.date}, an expected life of ${repayment.lifeYears} years from the As Of date, ahead of its maturity on ${repayment.maturity}. The calibrated spread counts the same life from the trade date. Set Expected life to 0 to run to maturity.`);
  if (repayment.from === 'MATURITY' && !entered && repayment.lifeYears) assumptions.push(`Maturity is within the expected life of ${repayment.lifeYears} years, so the loan runs to maturity.`);

  const run = discount(flows, asOf, curve, spreadBps, inputs.defaultRatePct, inputs.recoveryPct);
  const noLoss = inputs.defaultRatePct > 0 ? discount(flows, asOf, curve, spreadBps, 0, inputs.recoveryPct).value : run.value;
  const up = discount(flows, asOf, curve, spreadBps + 1, inputs.defaultRatePct, inputs.recoveryPct).value;
  const down = discount(flows, asOf, curve, spreadBps - 1, inputs.defaultRatePct, inputs.recoveryPct).value;
  const price = round(run.value - accrued, 4);
  // The flat yield that discounts the expected flows to the value paid (with accrued interest).
  const yieldOf = (() => {
    const dates = [asOf, ...run.rows.map((r) => r.date)];
    const amounts = [-run.value, ...run.rows.map((r) => r.expected)];
    const r = xirr(dates, amounts);
    return r != null ? round(r * 100, 3) : null;
  })();
  const valueOf = (per100: number | null, par: number | null) => (per100 != null && par != null ? round((per100 * par) / 100, 2) : null);
  const termsRead: TermRead[] = Object.entries(terms.sources).map(([term, s]) => ({ term, label: s.label, level: s.level, entityId: s.entityId, domainCode: s.domainCode, attributeCode: s.attributeCode, raw: s.raw }));
  return {
    ...empty,
    ok: true,
    spreads,
    spreadBps,
    base: { from: curve.from, label: curve.label, curveId: curve.curveId, nowPct: round(baseNow * 100, 4) },
    maturity: terms.maturityDate,
    couponLabel: leg ? leg.kind === 'FLOATING' ? `${leg.index ?? 'Index'} + ${round((leg.spread + leg.adjustment) * 10000, 1)} bp` : `${round((leg.fixedRate ?? 0) * 100, 4)}% fixed` : '',
    calibration: { tradeDate, purchasePrice, note: calibrationNote },
    repayment,
    price,
    differencePts: d.price != null ? round(price - d.price, 4) : null,
    discountYieldPct: yieldOf,
    spreadDuration: run.value ? round(((down - up) / (2 * run.value)) * 10000, 3) : null,
    weightedLife: weightedLife(flows, asOf),
    expectedLossPts: inputs.defaultRatePct > 0 ? round(noLoss - run.value, 4) : 0,
    heldValue: valueOf(price, heldPar || null),
    positions: positions.map((p) => {
      const value = valueOf(price, p.par);
      return { positionId: p.id, positionName: p.name, fundName: p.fundName, par: p.par, value, fairValue: p.fairValue, difference: value != null && p.fairValue != null ? round(value - p.fairValue, 2) : null, markPrice: p.price };
    }),
    sensitivity: [-100, -50, 0, 50, 100].map((move) => {
      const v = move === 0 ? price : round(discount(flows, asOf, curve, spreadBps + move, inputs.defaultRatePct, inputs.recoveryPct).value - accrued, 4);
      return { moveBps: move, price: v, heldValue: valueOf(v, heldPar || null) };
    }),
    rows: run.rows,
    totals: { contractual: round(sum(run.rows.map((r) => r.contractual)), 4), expected: round(sum(run.rows.map((r) => r.expected)), 4), presentValue: round(run.value, 4) },
    accrued,
    projectedFrom: start,
    terms: termsRead,
    assumptions,
  };
}

// ======================================================================================
// Interests in other funds: Takahashi-Alexander
// ======================================================================================

export interface FundAssumptions {
  /** Years from the vintage to the fund's last distribution. */
  lifeYears: number;
  /** How late distributions come: the higher, the more back-ended. */
  bow: number;
  /** NAV growth a year, percent. */
  growthPct: number;
  /** The least share of NAV distributed each year, percent. */
  yieldPct: number;
  /** Share of the unfunded commitment called in each year of the fund's life, percent; the last carries on. */
  contributionPcts: number[];
  /** The rate the net cash flows are discounted at, percent a year. */
  discountPct: number;
  /** The fund's vintage year. Null reads it from the record or the first call. */
  vintageYear: number | null;
}

/** Takahashi and Alexander's own illustration, with growth and discount set nearer a buyout fund today. */
export const DEFAULT_FUND_ASSUMPTIONS: FundAssumptions = {
  lifeYears: 12, bow: 2.5, growthPct: 10, yieldPct: 0, contributionPcts: [25, 33.3, 50], discountPct: 12, vintageYear: null,
};

export interface TaYear {
  year: number;
  date: string;
  /** Fund age at the year's end, years. */
  age: number;
  contributionRatePct: number;
  distributionRatePct: number;
  unfundedStart: number;
  call: number;
  growth: number;
  distribution: number;
  nav: number;
  net: number;
  discountFactor: number;
  presentValue: number;
}

export interface TaRun { years: TaYear[]; value: number; calls: number; distributions: number; lapsed: number }

/** The Takahashi-Alexander projection from a NAV and an unfunded commitment at a fund age. */
export function takahashiAlexander(input: { asOf: string; nav: number; unfunded: number; age: number; a: FundAssumptions }): TaRun {
  const { a } = input;
  const life = Math.max(1, a.lifeYears);
  const g = a.growthPct / 100;
  const y = Math.max(0, a.yieldPct / 100);
  const r = a.discountPct / 100;
  const rc = a.contributionPcts.length ? a.contributionPcts : DEFAULT_FUND_ASSUMPTIONS.contributionPcts;
  let nav = input.nav;
  let unfunded = Math.max(0, input.unfunded);
  const out: TaYear[] = [];
  let value = 0;
  // Each year to the end of the fund's life; one more if it is already past it, so it winds up.
  const steps = Math.max(1, Math.ceil(life - input.age - 1e-9));
  for (let k = 1; k <= Math.min(steps, 40); k += 1) {
    const ageStart = input.age + k - 1;
    const age = input.age + k;
    const last = k === steps;
    const rcPct = last ? 0 : rc[Math.min(rc.length - 1, Math.max(0, Math.floor(ageStart)))];
    const call = unfunded * (rcPct / 100);
    const rd = last ? 1 : Math.max(y, Math.min(1, (age / life) ** a.bow));
    const growth = nav * g;
    const grown = nav + growth;
    const distribution = rd * grown;
    const unfundedStart = unfunded;
    nav = grown + call - distribution;
    unfunded -= call;
    const net = distribution - call;
    const df = 1 / (1 + r) ** k;
    value += net * df;
    out.push({
      year: k, date: addMonths(input.asOf, 12 * k), age: round(age, 2), contributionRatePct: round(rcPct, 2), distributionRatePct: round(rd * 100, 2),
      unfundedStart: round(unfundedStart, 2), call: round(call, 2), growth: round(growth, 2), distribution: round(distribution, 2),
      nav: round(Math.max(0, nav), 2), net: round(net, 2), discountFactor: round(df, 6), presentValue: round(net * df, 2),
    });
  }
  return { years: out, value: round(value, 2), calls: round(sum(out.map((x) => x.call)), 2), distributions: round(sum(out.map((x) => x.distribution)), 2), lapsed: round(Math.max(0, unfunded), 2) };
}

export interface FundValuation {
  model: 'TAKAHASHI_ALEXANDER';
  ok: boolean;
  reason: string | null;
  asOfDate: string;
  inputs: FundAssumptions;
  vintage: { year: number | null; from: 'ENTERED' | 'RECORD' | 'FIRST_CALL' | 'FIRST_STATEMENT' | 'TRADE_DATE' | 'NONE'; code: string | null; date: string | null };
  /** Fund age at the As Of date, years. */
  age: number | null;
  start: { nav: number | null; navDate: string | null; commitment: number | null; called: number; distributed: number; unfunded: number | null };
  /** Present value of the projected distributions less calls: what the interest is worth. */
  value: number | null;
  /** Value less NAV carried to today. */
  difference: number | null;
  /** Value over NAV less one, percent: a premium above zero, a discount below. */
  premiumPct: number | null;
  projected: { calls: number; distributions: number; lapsed: number; endDate: string | null };
  /** With history: distributions to date plus projected over calls to date plus projected. */
  tvpiAtEnd: number | null;
  dpiAtEnd: number | null;
  /** IRR of every call and distribution, to date and projected, decimal. */
  irrAtEnd: number | null;
  years: TaYear[];
  /** Value at the discount rate and growth two points either side. */
  sensitivity: Array<{ discountPct: number; growthPct: number; value: number | null }>;
  assumptions: string[];
}

function vintageOf(book: Pick<SecurityBook, 'attributes' | 'positions'>, flows: CashFlowRow[], fund: FundInterest, entered: number | null): FundValuation['vintage'] {
  if (entered && entered > 1900) return { year: entered, from: 'ENTERED', code: null, date: `${entered}-01-01` };
  for (const code of ['OCIO_VINTAGE', 'FUND_VINTAGE', 'VINTAGE_YEAR']) {
    const a = book.attributes.find((x) => x.code === code);
    const n = a ? Number(String(a.value).slice(0, 4)) : NaN;
    if (Number.isFinite(n) && n > 1900) return { year: n, from: 'RECORD', code, date: `${n}-01-01` };
  }
  const firstCall = flows.filter((f) => f.bucket === 'INVESTED' && f.date).map((f) => f.date).sort()[0];
  if (firstCall) return { year: Number(firstCall.slice(0, 4)), from: 'FIRST_CALL', code: null, date: firstCall };
  const firstStatement = fund.statements.map((s) => s.periodEnd).sort()[0];
  if (firstStatement) return { year: Number(firstStatement.slice(0, 4)), from: 'FIRST_STATEMENT', code: null, date: firstStatement };
  const trade = book.positions.map((p) => p.tradeDate).filter((x): x is string => Boolean(x)).sort()[0];
  if (trade) return { year: Number(trade.slice(0, 4)), from: 'TRADE_DATE', code: null, date: trade };
  return { year: null, from: 'NONE', code: null, date: null };
}

export function fundValuation(input: { book: Pick<SecurityBook, 'asOfDate' | 'attributes' | 'positions' | 'fund' | 'cashFlows'>; assumptions?: Partial<FundAssumptions> | null }): FundValuation {
  const { book } = input;
  const asOf = book.asOfDate;
  const given = Object.fromEntries(Object.entries(input.assumptions ?? {}).filter(([, v]) => v !== undefined && v !== null)) as Partial<FundAssumptions>;
  const a: FundAssumptions = { ...DEFAULT_FUND_ASSUMPTIONS, ...given, vintageYear: input.assumptions?.vintageYear ?? null };
  if (!Array.isArray(a.contributionPcts) || !a.contributionPcts.every((x) => Number.isFinite(x))) a.contributionPcts = DEFAULT_FUND_ASSUMPTIONS.contributionPcts;
  const f = book.fund;
  const empty: FundValuation = {
    model: 'TAKAHASHI_ALEXANDER', ok: false, reason: null, asOfDate: asOf, inputs: a, vintage: { year: null, from: 'NONE', code: null, date: null }, age: null,
    start: { nav: f?.adjustedNav ?? null, navDate: f?.navDate ?? null, commitment: f?.commitment ?? null, called: f?.called ?? 0, distributed: f?.distributed ?? 0, unfunded: f?.unfunded ?? null },
    value: null, difference: null, premiumPct: null, projected: { calls: 0, distributions: 0, lapsed: 0, endDate: null }, tvpiAtEnd: null, dpiAtEnd: null, irrAtEnd: null,
    years: [], sensitivity: [], assumptions: [],
  };
  if (!f) return { ...empty, reason: 'Not an interest in a fund.' };
  if (f.adjustedNav == null) return { ...empty, reason: 'No NAV on file: no statement from the fund and no fair value on the positions.' };
  const flows = book.cashFlows.filter((x) => x.signed !== 0 && x.date <= asOf);
  const vintage = vintageOf(book, flows, f, a.vintageYear);
  if (!vintage.date) return { ...empty, vintage, reason: 'No vintage year: none on the record, no capital call, statement or trade date. Enter one.' };
  const age = Math.max(0, round(years(vintage.date, asOf), 2));
  const unfunded = Math.max(0, f.unfunded ?? 0);
  const assumptions: string[] = [];
  if (f.unfunded == null) assumptions.push('No commitment on file, so nothing is left to call.');
  if (age >= a.lifeYears) assumptions.push(`The fund is ${age.toFixed(1)} years old, at or past the ${a.lifeYears}-year life assumed: it is projected to distribute its NAV within a year. Set a longer life if it has been extended.`);
  if (f.navAgeDays != null && f.navAgeDays > 135) assumptions.push(`The latest statement is ${f.navAgeDays} days old; the projection starts from its NAV carried to today with calls and distributions since.`);
  const run = takahashiAlexander({ asOf, nav: f.adjustedNav, unfunded, age, a });
  const histDates = flows.map((x) => x.date);
  const histAmounts = flows.map((x) => x.signed);
  const projDates = run.years.map((y) => y.date);
  const projAmounts = run.years.map((y) => y.net);
  const order = [...histDates.map((d, i) => ({ d, v: histAmounts[i] })), ...projDates.map((d, i) => ({ d, v: projAmounts[i] }))].sort((x, y) => x.d.localeCompare(y.d));
  const irr = order.length > 1 ? xirr(order.map((x) => x.d), order.map((x) => x.v)) : null;
  const calledTotal = f.called + run.calls;
  const distTotal = f.distributed + run.distributions;
  const valueAt = (discountPct: number, growthPct: number) => takahashiAlexander({ asOf, nav: f.adjustedNav as number, unfunded, age, a: { ...a, discountPct, growthPct } }).value;
  const sens: FundValuation['sensitivity'] = [];
  for (const dg of [-2, 0, 2]) for (const dr of [-2, 0, 2]) sens.push({ discountPct: round(a.discountPct + dr, 2), growthPct: round(a.growthPct + dg, 2), value: valueAt(a.discountPct + dr, a.growthPct + dg) });
  return {
    ...empty,
    ok: true,
    vintage,
    age,
    value: run.value,
    difference: round(run.value - f.adjustedNav, 2),
    premiumPct: f.adjustedNav ? round((run.value / f.adjustedNav - 1) * 100, 2) : null,
    projected: { calls: run.calls, distributions: run.distributions, lapsed: run.lapsed, endDate: run.years.length ? run.years[run.years.length - 1].date : null },
    tvpiAtEnd: calledTotal ? round(distTotal / calledTotal, 4) : null,
    dpiAtEnd: calledTotal ? round(distTotal / calledTotal, 4) : null,
    irrAtEnd: irr != null ? round(irr, 6) : null,
    years: run.years,
    sensitivity: sens,
    assumptions,
  };
}

/** The valuation for a security's asset class. */
export type SecurityValuation = DebtValuation | FundValuation;

