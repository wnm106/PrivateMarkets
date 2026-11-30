/**
 * The instrument kernel: obligor cashflows from resolved terms and market data.
 *
 * One loop serves fixed bonds, floating notes and term loans with delayed draws. Each accrual
 * period: fix the rate, accrue cash interest, the undrawn fee and PIK over slices split at month
 * starts and principal dates, then on the period end pay interest and fees, capitalise PIK and
 * repay principal. The final period repays what is left.
 *
 * Amounts are facility level, from the holder's side: money lent is negative, money received positive.
 */

import { accrualPeriods, daysBetween, FREQUENCY_MONTHS, monthStartsBetween, yearFraction, type PeriodContext } from './dates';
import { buildRate, type RateBuild } from './rates';
import type { InstrumentTerms, MarketData, RateTerm } from './types';

export type FlowType =
  | 'FUNDING' | 'DRAW' | 'INTEREST_CASH' | 'COMMITMENT_FEE' | 'INTEREST_PIK'
  | 'PRINCIPAL_SCHEDULED' | 'PRINCIPAL_PREPAY' | 'BALLOON';

/** One cash (or capitalised) amount on a date, with what it was worked out from. */
export interface FlowLine {
  date: string;
  type: FlowType;
  amount: number;
  /** False for PIK: it adds to principal instead of paying cash. */
  cash: boolean;
  periodIndex: number | null;
  accrualStart: string | null;
  accrualEnd: string | null;
  /** The balance the amount accrued on (average over the period), or the balance it changed. */
  balance: number;
  rate: RateBuild | null;
  yearFraction: number | null;
  /** The principal row behind a draw or repayment. */
  eventId: string | null;
  label: string;
}

/** Accrual over part of a period, inside one calendar month. */
export interface AccrualSlice {
  periodIndex: number;
  start: string;
  end: string;
  yearFraction: number;
  balance: number;
  undrawn: number;
  cashRate: number;
  pikRate: number;
  feeRate: number;
  cashInterest: number;
  fee: number;
  pik: number;
}

export interface ProjectedPeriod {
  index: number;
  start: string;
  end: string;
  payDate: string;
  stub: boolean;
  rate: RateBuild;
  rateTerm: string;
  yearFraction: number;
  opening: number;
  closing: number;
  cashInterest: number;
  fee: number;
  pik: number;
  principal: number;
}

export interface ProjectionCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface Projection {
  terms: InstrumentTerms;
  periods: ProjectedPeriod[];
  slices: AccrualSlice[];
  flows: FlowLine[];
  checks: ProjectionCheck[];
  /** Terms assumptions plus any the projection itself made, such as a flat index. */
  assumptions: string[];
  /** Same inputs give the same hash, so a rerun can be skipped. */
  inputHash: string;
}

function legAt(terms: InstrumentTerms, date: string): RateTerm {
  return terms.rateTerms.find((term) => term.from <= date && date < term.to) || terms.rateTerms[terms.rateTerms.length - 1];
}

function hash(value: unknown): string {
  const body = JSON.stringify(value);
  let h = 0x811c9dc5;
  for (let index = 0; index < body.length; index += 1) {
    h ^= body.charCodeAt(index);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

const EPSILON = 0.005;

export function projectInstrument(terms: InstrumentTerms, market: MarketData): Projection {
  const assumptions = [...terms.assumptions];
  const periods = accrualPeriods({
    start: terms.startDate,
    maturity: terms.maturityDate,
    frequency: terms.frequency,
    stub: terms.stub,
    rollDay: terms.rollDay,
    businessDay: terms.businessDay,
    adjustAccrual: terms.adjustAccrual,
  });
  const perYear = FREQUENCY_MONTHS[terms.frequency] ? 12 / (FREQUENCY_MONTHS[terms.frequency] as number) : 1;
  const flows: FlowLine[] = [];
  const slices: AccrualSlice[] = [];
  const out: ProjectedPeriod[] = [];
  const checks: ProjectionCheck[] = [];

  let balance = terms.fundedAtStart;
  let undrawn = Math.max(0, terms.commitment - terms.fundedAtStart);
  let drawn = 0;
  let capitalised = 0;
  let repaid = 0;
  if (terms.fundedAtStart > 0) {
    flows.push({
      date: terms.startDate, type: 'FUNDING', amount: -terms.fundedAtStart, cash: true, periodIndex: null,
      accrualStart: null, accrualEnd: null, balance: terms.fundedAtStart, rate: null, yearFraction: null, eventId: null, label: 'Funded at close',
    });
  }

  const events = terms.principal.filter((event) => event.date <= terms.maturityDate);
  const late = terms.principal.length - events.length;
  if (late > 0) assumptions.push(`${late} principal row${late === 1 ? '' : 's'} dated after maturity left out.`);
  let nextEvent = 0;

  const applyEvents = (through: string, periodIndex: number | null, inclusive: boolean) => {
    while (nextEvent < events.length && (inclusive ? events[nextEvent].date <= through : events[nextEvent].date < through)) {
      const event = events[nextEvent];
      nextEvent += 1;
      if (event.kind === 'DRAW') {
        const amount = Math.min(event.amount, undrawn);
        if (amount < event.amount - EPSILON) assumptions.push(`Draw on ${event.date} is more than the undrawn commitment; capped at ${amount.toFixed(2)}.`);
        if (amount <= 0) continue;
        undrawn -= amount;
        balance += amount;
        drawn += amount;
        flows.push({
          date: event.date, type: 'DRAW', amount: -amount, cash: true, periodIndex,
          accrualStart: null, accrualEnd: null, balance, rate: null, yearFraction: null, eventId: event.id, label: event.label,
        });
      } else if (terms.amortization.method === 'SCHEDULE') {
        const amount = Math.min(event.amount, balance);
        if (amount <= 0) continue;
        balance -= amount;
        repaid += amount;
        flows.push({
          date: event.date, type: event.kind === 'SCHEDULED' ? 'PRINCIPAL_SCHEDULED' : event.kind === 'BALLOON' ? 'BALLOON' : 'PRINCIPAL_PREPAY',
          amount, cash: true, periodIndex, accrualStart: null, accrualEnd: null, balance, rate: null, yearFraction: null, eventId: event.id, label: event.label,
        });
      }
    }
  };

  // Rows dated on or before close apply at close.
  applyEvents(terms.startDate, null, true);
  let flatUsed = false;

  periods.forEach((period, index) => {
    const rateTerm = legAt(terms, period.start);
    const rate = buildRate(rateTerm.leg, market, period);
    if (rate.indexFrom === 'FLAT') flatUsed = true;
    const context: PeriodContext = { periodStart: period.start, periodEnd: period.end, perYear };
    // Rows dated on this period's start (the last period's end) apply before it accrues.
    applyEvents(period.start, index, true);
    const opening = balance;
    const cuts = new Set<string>([...monthStartsBetween(period.start, period.end)]);
    for (const event of events.slice(nextEvent)) {
      if (event.date > period.start && event.date < period.end) cuts.add(event.date);
    }
    const bounds = [period.start, ...[...cuts].sort(), period.end];
    let cashInterest = 0;
    let fee = 0;
    let pik = 0;
    let balanceDays = 0;
    for (let cut = 0; cut < bounds.length - 1; cut += 1) {
      const start = bounds[cut];
      const end = bounds[cut + 1];
      if (cut > 0) applyEvents(start, index, true);
      const fraction = yearFraction(start, end, terms.dayCount, context);
      const sliceInterest = balance * rate.allIn * fraction;
      const sliceFee = undrawn * terms.unfundedFeeRate * fraction;
      const slicePik = balance * rate.pik * fraction;
      cashInterest += sliceInterest;
      fee += sliceFee;
      pik += slicePik;
      balanceDays += balance * daysBetween(start, end);
      slices.push({
        periodIndex: index, start, end, yearFraction: fraction, balance, undrawn,
        cashRate: rate.allIn, pikRate: rate.pik, feeRate: terms.unfundedFeeRate,
        cashInterest: sliceInterest, fee: sliceFee, pik: slicePik,
      });
    }
    const fraction = yearFraction(period.start, period.end, terms.dayCount, context);
    const average = daysBetween(period.start, period.end) > 0 ? balanceDays / daysBetween(period.start, period.end) : balance;
    const base = { periodIndex: index, accrualStart: period.start, accrualEnd: period.end, balance: average, rate, yearFraction: fraction, eventId: null };
    if (cashInterest > 0) flows.push({ ...base, date: period.payDate, type: 'INTEREST_CASH', amount: cashInterest, cash: true, label: 'Cash interest' });
    if (fee > 0) {
      // The fee accrues on the undrawn amount at the fee rate, not at the coupon.
      flows.push({ ...base, date: period.payDate, type: 'COMMITMENT_FEE', amount: fee, cash: true, rate: null, label: `Undrawn fee at ${(terms.unfundedFeeRate * 100).toFixed(2)}%` });
    }
    if (pik > 0) {
      // Capitalised on the interest payment date.
      flows.push({ ...base, date: period.payDate, type: 'INTEREST_PIK', amount: pik, cash: false, label: 'PIK capitalised' });
      balance += pik;
      capitalised += pik;
    }

    // Principal due on the period end. Rows dated on the end apply at the next period's start.
    const last = index === periods.length - 1;
    if (!last && terms.amortization.method === 'PERCENT' && balance > 0) {
      const months = FREQUENCY_MONTHS[terms.frequency] ?? 3;
      const due = Math.min(balance, (terms.fundedAtStart + drawn) * terms.amortization.quarterlyRate * (months / 3));
      if (due > 0) {
        balance -= due;
        repaid += due;
        flows.push({ ...base, date: period.payDate, type: 'PRINCIPAL_SCHEDULED', amount: due, cash: true, balance, label: 'Scheduled amortization' });
      }
    }
    if (last) {
      applyEvents(period.end, index, true);
      if (balance > EPSILON) {
        flows.push({ ...base, date: period.payDate, type: 'BALLOON', amount: balance, cash: true, balance: 0, label: 'Repaid at maturity' });
        repaid += balance;
        balance = 0;
      }
      undrawn = 0;
    }
    out.push({
      index, start: period.start, end: period.end, payDate: period.payDate, stub: period.stub, rate, rateTerm: rateTerm.label,
      yearFraction: fraction, opening, closing: balance, cashInterest, fee, pik,
      principal: flows
        .filter((flow) => flow.periodIndex === index && PRINCIPAL_TYPES.has(flow.type))
        .reduce((sum, flow) => sum + flow.amount, 0),
    });
  });

  if (flatUsed && market.flat) {
    assumptions.push(`No forward curve for the index; held flat at ${(market.flat.rate * 100).toFixed(2)}% (${market.flat.source.label} on the deal).`);
  }
  if (out.some((period) => period.rate.kind === 'FLOATING' && period.rate.indexFrom === 'NONE')) {
    assumptions.push('No forward curve or index level for the index; projected at the spread alone.');
  }

  const lent = terms.fundedAtStart + drawn + capitalised;
  checks.push({
    name: 'Principal repaid equals principal lent',
    ok: Math.abs(lent - repaid) <= Math.max(EPSILON, lent * 1e-9),
    detail: `Lent ${lent.toFixed(2)} (funded, drawn and capitalised PIK); repaid ${repaid.toFixed(2)}.`,
  });
  checks.push({
    name: 'Draws within the commitment',
    ok: terms.fundedAtStart + drawn <= terms.commitment + EPSILON,
    detail: `Funded and drawn ${(terms.fundedAtStart + drawn).toFixed(2)} of ${terms.commitment.toFixed(2)}.`,
  });

  flows.sort((a, b) => a.date.localeCompare(b.date) || FLOW_ORDER.indexOf(a.type) - FLOW_ORDER.indexOf(b.type));
  return {
    terms,
    periods: out,
    slices,
    flows,
    checks,
    assumptions: [...new Set(assumptions)],
    inputHash: hash({ terms, curves: market.curves, flat: market.flat?.rate ?? null }),
  };
}

const PRINCIPAL_TYPES = new Set<FlowType>(['PRINCIPAL_SCHEDULED', 'PRINCIPAL_PREPAY', 'BALLOON']);

const FLOW_ORDER: FlowType[] = ['FUNDING', 'DRAW', 'INTEREST_CASH', 'COMMITMENT_FEE', 'INTEREST_PIK', 'PRINCIPAL_SCHEDULED', 'PRINCIPAL_PREPAY', 'BALLOON'];
