/**
 * Position flows by calendar month: the roll-forward the deal's Servicing and Performance tabs draw.
 * Each part is one instrument's projection times the position's share of it, so the months are
 * read from the projected flows and accrual slices, never worked out a second way.
 */

import { addMonths, monthKey, monthLabel } from './dates';
import type { FlowLine, Projection } from './project';
import type { RateBuild } from './rates';

export interface PositionPart {
  projection: Projection;
  /** The position's share of the facility, from 0 to 1. */
  share: number;
  /** Which tranche the part is, for the screen. */
  label: string;
}

export interface MonthRate {
  label: string;
  balance: number;
  build: RateBuild;
}

export interface ScheduleMonth {
  key: string;
  label: string;
  date: string;
  actual: boolean;
  forecastStart: boolean;
  payment: boolean;
  commitment: number;
  opening: number | null;
  undrawn: number;
  drawdown: number;
  repayment: number;
  indexRate: number;
  spread: number;
  coupon: number;
  cashInterest: number;
  undrawnFee: number;
  accruedCash: number | null;
  paidCash: number;
  pikRate: number;
  pikInterest: number;
  accruedPik: number | null;
  capitalisedPik: number;
  pikPayment: number;
  closing: number;
  cashFlow: number;
  cumulative: number;
  /** Each part's rate in the month, for how the coupon is worked out. */
  rates: MonthRate[];
}

export interface SchedulePayment {
  date: string;
  interest: number;
  fees: number;
  amortization: number;
  total: number;
  pik: number;
  projected: boolean;
  /** The position's share of each projected flow paid on the date. */
  lines: Array<FlowLine & { part: string }>;
}

export interface Schedule {
  months: ScheduleMonth[];
  payments: SchedulePayment[];
}

const RECEIPTS = new Set(['INTEREST_CASH', 'COMMITMENT_FEE', 'PRINCIPAL_SCHEDULED', 'PRINCIPAL_PREPAY', 'BALLOON', 'INTEREST_PIK']);

/** Months from the start through the horizon, each month's flows and accruals at the position's share. */
export function monthlySchedule(parts: PositionPart[], input: { start: string; asOfDate: string; funded: boolean; months?: number }): Schedule {
  const count = input.months ?? 25;
  const asOfKey = monthKey(input.asOfDate);
  const months: ScheduleMonth[] = [];
  let closing = 0;
  let cumulative = 0;
  let accruedCash = 0;
  let accruedPik = 0;
  let seenActual = false;
  let seenForecast = false;
  let repaidToDate = 0;
  const commitment = parts.reduce((sum, part) => sum + part.projection.terms.commitment * part.share, 0);
  const lastRates = new Map<string, MonthRate>();

  for (let index = 0; index < count; index += 1) {
    const date = addMonths(input.start, index);
    const key = monthKey(date);
    let drawdown = 0;
    let repayment = 0;
    let paidCash = 0;
    let capitalisedPik = 0;
    let cashInterest = 0;
    let undrawnFee = 0;
    let pikInterest = 0;
    let payment = false;
    let weight = 0;
    let indexSum = 0;
    let spreadSum = 0;
    let couponSum = 0;
    let pikSum = 0;
    let undrawn = 0;
    const rates: MonthRate[] = [];
    for (const part of parts) {
      const { projection, share } = part;
      for (const flow of projection.flows) {
        if (monthKey(flow.date) !== key) continue;
        const amount = flow.amount * share;
        if (flow.type === 'FUNDING' || flow.type === 'DRAW') drawdown += -amount;
        else if (flow.type === 'INTEREST_CASH' || flow.type === 'COMMITMENT_FEE') { paidCash += amount; payment = true; }
        else if (flow.type === 'INTEREST_PIK') { capitalisedPik += amount; payment = true; }
        else { repayment += amount; payment = true; }
      }
      for (const slice of projection.slices) {
        if (monthKey(slice.start) !== key) continue;
        cashInterest += slice.cashInterest * share;
        undrawnFee += slice.fee * share;
        pikInterest += slice.pik * share;
        const build = projection.periods[slice.periodIndex]?.rate;
        if (!build) continue;
        // Weighted by the drawn balance: an undrawn commitment earns the fee, not the coupon.
        const w = slice.balance * share * slice.yearFraction;
        weight += w;
        const shown = shownRate(build);
        indexSum += shown.index * w;
        spreadSum += shown.spread * w;
        couponSum += build.allIn * w;
        pikSum += build.pik * w;
        lastRates.set(part.label, { label: part.label, balance: slice.balance * share, build });
      }
      const latest = lastRates.get(part.label);
      if (latest) rates.push(latest);
      const lent = projection.terms.fundedAtStart + projection.flows
        .filter((flow) => flow.type === 'DRAW' && monthKey(flow.date) <= key)
        .reduce((sum, flow) => sum - flow.amount, 0);
      const ended = key > monthKey(projection.terms.maturityDate);
      undrawn += ended ? 0 : Math.max(0, projection.terms.commitment - lent) * share;
    }
    repaidToDate += repayment;
    const opening = index === 0 ? null : closing;
    closing = (opening ?? 0) + drawdown + capitalisedPik - repayment;
    accruedCash += cashInterest + undrawnFee - paidCash;
    accruedPik += pikInterest - capitalisedPik;
    if (Math.abs(accruedCash) < 0.005) accruedCash = 0;
    if (Math.abs(accruedPik) < 0.005) accruedPik = 0;
    const cashFlow = -drawdown + paidCash + repayment;
    cumulative += cashFlow;
    const actual = input.funded && key < asOfKey;
    const forecastStart = !actual && seenActual && !seenForecast;
    if (actual) seenActual = true;
    if (!actual) seenForecast = true;
    // Rates in the month, weighted by balance; a month with no accrual keeps the last one.
    const fallback = rates.length ? rates : [...lastRates.values()];
    const fallbackWeight = fallback.reduce((sum, rate) => sum + Math.max(rate.balance, 1), 0) || 1;
    const rateOf = (sum: number, pick: (build: RateBuild) => number) => (weight > 0
      ? sum / weight
      : fallback.reduce((total, rate) => total + pick(rate.build) * Math.max(rate.balance, 1), 0) / fallbackWeight);
    months.push({
      key,
      label: monthLabel(date),
      date,
      actual,
      forecastStart,
      payment,
      commitment: Math.max(0, commitment - repaidToDate),
      opening,
      undrawn,
      drawdown,
      repayment,
      indexRate: rateOf(indexSum, (build) => shownRate(build).index),
      spread: rateOf(spreadSum, (build) => shownRate(build).spread),
      coupon: rateOf(couponSum, (build) => build.allIn),
      cashInterest,
      undrawnFee,
      accruedCash: payment || accruedCash === 0 ? null : accruedCash,
      paidCash,
      pikRate: rateOf(pikSum, (build) => build.pik),
      pikInterest,
      accruedPik: payment || accruedPik === 0 ? null : accruedPik,
      capitalisedPik,
      pikPayment: 0,
      closing,
      cashFlow,
      cumulative,
      rates: fallback,
    });
  }

  const horizon = months.length ? monthKey(months[months.length - 1].date) : '';
  const byDate = new Map<string, SchedulePayment>();
  for (const part of parts) {
    for (const flow of part.projection.flows) {
      if (!RECEIPTS.has(flow.type) || monthKey(flow.date) > horizon) continue;
      const row = byDate.get(flow.date) || {
        date: flow.date, interest: 0, fees: 0, amortization: 0, total: 0, pik: 0,
        projected: !(input.funded && monthKey(flow.date) < asOfKey), lines: [],
      };
      const amount = flow.amount * part.share;
      if (flow.type === 'INTEREST_CASH') row.interest += amount;
      else if (flow.type === 'COMMITMENT_FEE') row.fees += amount;
      else if (flow.type === 'INTEREST_PIK') row.pik += amount;
      else row.amortization += amount;
      row.total = row.interest + row.fees + row.amortization;
      row.lines.push({ ...flow, amount, balance: flow.balance * part.share, part: part.label });
      byDate.set(flow.date, row);
    }
  }
  const payments = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  return { months, payments };
}

/** A fixed coupon shows as spread over a zero index, so index plus spread is always the coupon. */
export function shownRate(build: RateBuild): { index: number; spread: number } {
  if (build.kind === 'FIXED') return { index: 0, spread: build.allIn };
  const index = build.effectiveIndex ?? 0;
  return { index, spread: build.allIn - index };
}
