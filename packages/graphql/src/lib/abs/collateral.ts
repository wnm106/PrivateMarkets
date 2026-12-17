/**
 * Collateral cash flows for a structured vehicle (an SPV or a securitization trust): each pool line
 * (a stratified group of loans) projected month by month from its balance date, for the kinds of
 * collateral the platform models. Pure: no database, so the surface, the assistant's reader and the
 * tests get the same answer.
 *
 *   RESIDENTIAL_MORTGAGE  level-pay amortizing over the remaining term (after any interest-only
 *                         months), voluntary prepayment at a CPR from the first month.
 *   COMMERCIAL_MORTGAGE   interest-only months, then amortizing on its amortization term, with the
 *                         rest paid as a balloon at maturity; no voluntary prepayment while locked
 *                         out (lockout or defeasance), a CPR after.
 *
 * Each month: a share of the performing balance defaults (the CDR as a monthly rate, MDR); the rest
 * pays interest at its rate (fixed, or the index forward plus a margin, with a floor) and its
 * scheduled principal; a share of what is left prepays (the CPR as a monthly rate, SMM). A default
 * stops paying at once; its recovery (1 - severity) comes in, and the loss (severity) is realized,
 * after the recovery lag.
 *
 * Conventions: amounts in the pool's currency; rates as percent (5.25 means 5.25%), spreads in bp.
 */
import { addMonths, monthEnd } from '../cashflow-engine/dates';

export type CollateralType = 'RESIDENTIAL_MORTGAGE' | 'COMMERCIAL_MORTGAGE';
export const COLLATERAL_TYPES: readonly CollateralType[] = ['RESIDENTIAL_MORTGAGE', 'COMMERCIAL_MORTGAGE'];
export const COLLATERAL_LABEL: Record<CollateralType, string> = { RESIDENTIAL_MORTGAGE: 'Residential mortgage', COMMERCIAL_MORTGAGE: 'Commercial mortgage' };

/** How a pool line behaves when nothing on file or on the page says otherwise. */
export const COLLATERAL_DEFAULTS: Record<CollateralType, { cprPct: number; cdrPct: number; severityPct: number; recoveryLagMonths: number }> = {
  RESIDENTIAL_MORTGAGE: { cprPct: 10, cdrPct: 1, severityPct: 30, recoveryLagMonths: 12 },
  COMMERCIAL_MORTGAGE: { cprPct: 5, cdrPct: 1.5, severityPct: 35, recoveryLagMonths: 18 },
};

/** One stratified group of loans in the pool, as its record holds it. */
export interface PoolLine {
  id: string;
  name: string;
  type: CollateralType;
  /** Current principal balance at the balance date. */
  balance: number;
  originalBalance: number | null;
  /** The cut-off the balance is at: collections after it are projected. */
  balanceDate: string;
  /** Gross coupon for a fixed-rate line, percent. */
  couponPct: number | null;
  floating: boolean;
  /** Margin over the index for a floating line, bp. */
  marginBps: number | null;
  /** Floor on the index, percent. */
  indexFloorPct: number | null;
  remainingTermMonths: number;
  /** Months left on the amortization schedule once interest-only ends; null amortizes over the remaining term. */
  amortTermMonths: number | null;
  ioMonthsRemaining: number;
  lockoutMonthsRemaining: number;
  loanCount: number | null;
  ltvPct: number | null;
  fico: number | null;
  dscr: number | null;
  propertyType: string | null;
  delinquent60Pct: number | null;
  /** Assumptions kept on the line, each null when none. */
  cprPct: number | null;
  cdrPct: number | null;
  severityPct: number | null;
  recoveryLagMonths: number | null;
}

/** The assumptions a projection runs at. Each is null when the level gives none. */
export interface Assumptions {
  cprPct: number | null;
  cdrPct: number | null;
  severityPct: number | null;
  recoveryLagMonths: number | null;
}

export type AssumptionFrom = 'PAGE' | 'LINE' | 'VEHICLE' | 'DEFAULT';
export interface ResolvedAssumption { value: number; from: AssumptionFrom }
export interface LineAssumptions { cprPct: ResolvedAssumption; cdrPct: ResolvedAssumption; severityPct: ResolvedAssumption; recoveryLagMonths: ResolvedAssumption }

/** Page over line over vehicle over the collateral type's default. */
export function resolveAssumptions(line: PoolLine, vehicle: Assumptions, page: Assumptions): LineAssumptions {
  const pick = (k: keyof Assumptions): ResolvedAssumption => {
    if (page[k] != null) return { value: page[k] as number, from: 'PAGE' };
    if (line[k] != null) return { value: line[k] as number, from: 'LINE' };
    if (vehicle[k] != null) return { value: vehicle[k] as number, from: 'VEHICLE' };
    return { value: COLLATERAL_DEFAULTS[line.type][k], from: 'DEFAULT' };
  };
  return { cprPct: pick('cprPct'), cdrPct: pick('cdrPct'), severityPct: pick('severityPct'), recoveryLagMonths: pick('recoveryLagMonths') };
}

/** An annual rate as the monthly rate that compounds to it: 1 - (1 - annual)^(1/12). */
export const monthlyRate = (annualPct: number) => 1 - Math.pow(1 - Math.min(Math.max(annualPct, 0), 100) / 100, 1 / 12);

/** One month of one line's (or the pool's) collections. */
export interface CollateralMonth {
  /** Last day of the collection month. */
  date: string;
  month: number;
  begin: number;
  defaulted: number;
  interest: number;
  scheduled: number;
  prepaid: number;
  /** Balloon paid at maturity (inside scheduled). */
  balloon: number;
  recovered: number;
  loss: number;
  end: number;
  /** The line's rate this month, percent; for the pool, weighted by the performing balance. */
  ratePct: number;
}

export interface LineProjection { line: PoolLine; assumptions: LineAssumptions; months: CollateralMonth[] }

/** The index (decimal) on a date, from the forward curve or a flat level. */
export type IndexAt = (date: string) => number;

/** The rate a line pays in a month, percent. */
export function lineRatePct(line: PoolLine, date: string, indexAt: IndexAt, shiftBps = 0): number {
  if (!line.floating) return line.couponPct ?? 0;
  const index = Math.max(indexAt(date) * 100 + shiftBps / 100, line.indexFloorPct ?? -Infinity);
  return index + (line.marginBps ?? 0) / 100;
}

/** One line projected from its balance date until it is paid down and its last recovery is in. */
export function projectLine(line: PoolLine, assumptions: LineAssumptions, indexAt: IndexAt, shiftBps = 0): LineProjection {
  const mdr = monthlyRate(assumptions.cdrPct.value);
  const smm = monthlyRate(assumptions.cprPct.value);
  const severity = Math.min(Math.max(assumptions.severityPct.value, 0), 100) / 100;
  const lag = Math.max(0, Math.round(assumptions.recoveryLagMonths.value));
  const term = Math.max(1, Math.round(line.remainingTermMonths));
  const io = Math.max(0, Math.round(line.ioMonthsRemaining));
  const amort = line.amortTermMonths != null ? Math.max(1, Math.round(line.amortTermMonths)) : Math.max(1, term - io);
  const lockout = Math.max(0, Math.round(line.lockoutMonthsRemaining));
  const months: CollateralMonth[] = [];
  const pending = new Map<number, { recovered: number; loss: number }>();
  let balance = Math.max(0, line.balance);
  const last = term + lag;
  for (let k = 1; k <= last; k += 1) {
    const date = monthEnd(addMonths(line.balanceDate, k));
    const begin = balance;
    const ratePct = lineRatePct(line, date, indexAt, shiftBps);
    const r = ratePct / 100 / 12;
    const defaulted = k <= term ? begin * mdr : 0;
    if (defaulted > 0 && lag >= 0) {
      const at = Math.min(k + lag, last);
      const slot = pending.get(at) ?? { recovered: 0, loss: 0 };
      slot.recovered += defaulted * (1 - severity);
      slot.loss += defaulted * severity;
      pending.set(at, slot);
    }
    const performing = begin - defaulted;
    const interest = performing * r;
    let scheduled = 0;
    let balloon = 0;
    if (performing > 0 && k <= term) {
      let regular = 0;
      if (k > io) {
        const n = amort - (k - io - 1);
        regular = n <= 1 ? performing : r > 0 ? performing * r / (1 - Math.pow(1 + r, -n)) - interest : performing / n;
        regular = Math.min(Math.max(regular, 0), performing);
      }
      scheduled = regular;
      // At maturity whatever the schedule has not paid is the balloon.
      if (k === term) { balloon = performing - regular; scheduled = performing; }
    }
    const prepaid = k <= term && k > lockout ? Math.max(0, performing - scheduled) * smm : 0;
    balance = Math.max(0, performing - scheduled - prepaid);
    const due = pending.get(k);
    months.push({ date, month: k, begin, defaulted, interest, scheduled, prepaid, balloon, recovered: due?.recovered ?? 0, loss: due?.loss ?? 0, end: balance, ratePct });
    if (balance < 0.005 && ![...pending.keys()].some((at) => at > k)) break;
  }
  return { line, assumptions, months };
}

/** The pool: every line's months added up by month, with the rate weighted by the performing balance. */
export function poolMonths(lines: LineProjection[]): CollateralMonth[] {
  const byDate = new Map<string, CollateralMonth & { weight: number }>();
  for (const l of lines) {
    for (const m of l.months) {
      const row = byDate.get(m.date) ?? { date: m.date, month: m.month, begin: 0, defaulted: 0, interest: 0, scheduled: 0, prepaid: 0, balloon: 0, recovered: 0, loss: 0, end: 0, ratePct: 0, weight: 0 };
      row.begin += m.begin; row.defaulted += m.defaulted; row.interest += m.interest; row.scheduled += m.scheduled; row.prepaid += m.prepaid;
      row.balloon += m.balloon; row.recovered += m.recovered; row.loss += m.loss; row.end += m.end;
      const w = m.begin - m.defaulted;
      row.ratePct += m.ratePct * w; row.weight += w;
      byDate.set(m.date, row);
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).map(({ weight, ...row }) => ({ ...row, ratePct: weight > 0 ? row.ratePct / weight : 0 }));
}
