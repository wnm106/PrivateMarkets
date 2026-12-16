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

import { daysBetween, FREQUENCY_MONTHS, monthStartsBetween, yearFraction, type PeriodContext } from './dates';
import { adjustmentCuts, adjustmentsOn } from './adjustments';
import { interestPeriods, principalDates } from './periods';
import { buildRate, type RateBuild } from './rates';
import type { InstrumentTerms, MarketData, PrepaymentApplication, RateTerm } from './types';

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
  /** The all-in cash rate, with any rate adjustment paid with the period. */
  cashRate: number;
  pikRate: number;
  /** What rate adjustments add to the cash and PIK rates (on demand ones included); 0 when none. */
  adjustmentRate?: number;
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

/**
 * `calendarEnds` lays the periods and principal dates on calendar period ends, as the books do for a loan
 * held from a day of its own (a roll day on file still wins); without it they run from the start date.
 */
export function projectInstrument(terms: InstrumentTerms, market: MarketData, options: { calendarEnds?: boolean } = {}): Projection {
  const assumptions = [...terms.assumptions];
  const calendarEnds = Boolean(options.calendarEnds);
  // The same periods the ledger books on: each contract a period of its own, at its own frequency.
  const { periods } = interestPeriods(terms, { calendarEnds });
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

  const method = terms.amortization.method;
  // Where a prepayment goes against the installments to come.
  const facilityApplication = terms.amortization.prepayment || 'INVERSE_ORDER';
  /** What prepayments have taken off the next installments due (direct order). */
  let credit = 0;
  /** The share of each installment to come left after prepayments applied pro rata. */
  let scale = 1;
  let scheduleSkipped = false;
  /** The level payment of interest and principal, re-solved when the rate changes or a prepayment is applied pro rata. */
  let level: { payment: number; rate: number } | null = null;
  const prepaid = (amount: number, before: number, date: string, own?: PrepaymentApplication) => {
    if (method === 'BULLET' || method === 'PCT_OUTSTANDING') return;
    // A prepayment's own application (one applied under an earlier term) outranks the facility's.
    const application = own || facilityApplication;
    if (application === 'DIRECT_ORDER') {
      credit += amount;
      assumptions.push(`Prepayments are applied in direct order: the ${amount.toFixed(2)} on ${date} comes off the next installments due.`);
    } else if (application === 'PRO_RATA' && before > EPSILON) {
      scale *= (before - amount) / before;
      level = null;
      assumptions.push(`Prepayments are applied pro rata: the ${amount.toFixed(2)} on ${date} recasts each installment to come to ${(scale * 100).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}% of what it was.`);
    } else {
      assumptions.push(`Prepayments are applied in inverse order of maturity: the ${amount.toFixed(2)} on ${date} leaves the installments as they were and shortens the loan.`);
    }
  };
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
      } else if (event.kind === 'PREPAY' || event.kind === 'SWEEP') {
        // A prepayment comes off the balance under every method; where it goes against the installments to come is the prepayment application.
        const amount = Math.min(event.amount, balance);
        if (amount <= 0) continue;
        const before = balance;
        balance -= amount;
        repaid += amount;
        prepaid(amount, before, event.date, event.application);
        flows.push({
          date: event.date, type: 'PRINCIPAL_PREPAY',
          amount, cash: true, periodIndex, accrualStart: null, accrualEnd: null, balance, rate: null, yearFraction: null, eventId: event.id, label: event.label,
        });
      } else if (method === 'SCHEDULE') {
        // An installment on the schedule, less what a prepayment took off it.
        let amount = event.amount * scale;
        if (credit > 0) {
          const used = Math.min(credit, amount);
          credit -= used;
          amount -= used;
        }
        amount = Math.min(amount, balance);
        if (amount <= EPSILON) continue;
        balance -= amount;
        repaid += amount;
        flows.push({
          date: event.date, type: event.kind === 'SCHEDULED' ? 'PRINCIPAL_SCHEDULED' : 'BALLOON',
          amount, cash: true, periodIndex, accrualStart: null, accrualEnd: null, balance, rate: null, yearFraction: null, eventId: event.id,
          label: amount < event.amount - EPSILON ? `${event.label} (after prepayments)` : event.label,
        });
      } else if (!scheduleSkipped) {
        scheduleSkipped = true;
        assumptions.push('The contract\'s principal method replaces the scheduled rows on the security; prepayments on it still apply.');
      }
    }
  };

  // A share of what was drawn, due on the principal dates: the principal frequency and payment day when
  // the contract sets them, else each period end at the payment frequency. The balance falls on the due day.
  const dues = method === 'PERCENT' || method === 'PCT_OUTSTANDING' || method === 'LEVEL_PAYMENT' ? principalDates(terms, { calendarEnds }) : [];
  const dueMonths = FREQUENCY_MONTHS[terms.principalFrequency || terms.frequency] ?? 3;
  let nextDue = 0;
  /** Principal due on one due date under the method, before a direct-order credit. */
  const installment = (cashRate: number): number => {
    const share = terms.amortization.quarterlyRate * (dueMonths / 3);
    if (method === 'PERCENT') return (terms.fundedAtStart + drawn) * share * scale;
    if (method === 'PCT_OUTSTANDING') return balance * share;
    // Level payment: interest and principal together, the same each due date over the due dates left.
    // The due dates left, this one included, and maturity, which repays what is left.
    const left = dues.length - nextDue + 2;
    const r = cashRate * (dueMonths / 12);
    if (!level || Math.abs(level.rate - r) > 1e-12) {
      const payment = r > 0 ? balance * r / (1 - (1 + r) ** -left) : balance / left;
      level = { payment, rate: r };
    }
    return Math.max(0, level.payment - balance * r);
  };
  const applyDues = (through: string, periodIndex: number, cashRate: number) => {
    while (nextDue < dues.length && dues[nextDue].due <= through) {
      const item = dues[nextDue];
      nextDue += 1;
      let due = installment(cashRate);
      if (credit > 0 && method !== 'PCT_OUTSTANDING') {
        const used = Math.min(credit, due);
        credit -= used;
        due -= used;
      }
      due = Math.min(balance, due);
      if (due <= EPSILON) continue;
      balance -= due;
      repaid += due;
      flows.push({
        date: item.payDate, type: 'PRINCIPAL_SCHEDULED', amount: due, cash: true, periodIndex,
        accrualStart: null, accrualEnd: null, balance, rate: null, yearFraction: null, eventId: null,
        label: method === 'LEVEL_PAYMENT' ? 'Level payment principal' : method === 'PCT_OUTSTANDING' ? 'Amortization on the balance' : 'Scheduled amortization',
      });
    }
  };
  // Rate adjustments paid on demand, owed at the adjustment's end (or maturity).
  const demanded = new Map<string, { amount: number; date: string; label: string; from: string; to: string }>();
  if ((terms.adjustments || []).some((item) => item.appliesTo === 'OVERDUE')) {
    assumptions.push('Default interest on overdue amounts is not projected: the projection assumes every payment is made when due.');
  }

  // Rows dated on or before close apply at close.
  applyEvents(terms.startDate, null, true);
  // PIK accrued since the last payment period ended: it capitalizes at the end of the payment period.
  let pendingPik = 0;
  let flatUsed = false;

  periods.forEach((period, index) => {
    const rateTerm = legAt(terms, period.start);
    const rate = buildRate(rateTerm.leg, market, period);
    if (rate.indexFrom === 'FLAT') flatUsed = true;
    const context: PeriodContext = { periodStart: period.start, periodEnd: period.end, perYear: period.perYear };
    // Rows dated on this period's start (the last period's end) apply before it accrues.
    applyEvents(period.start, index, true);
    const opening = balance;
    const cuts = new Set<string>([...monthStartsBetween(period.start, period.end)]);
    for (const event of events.slice(nextEvent)) {
      if (event.date > period.start && event.date < period.end) cuts.add(event.date);
    }
    for (const item of dues.slice(nextDue)) {
      if (item.due > period.start && item.due < period.end) cuts.add(item.due);
    }
    // A rate adjustment splits the period's accrual at its dates, keeping the period's rate fixing and pay date.
    for (const day of adjustmentCuts(terms.adjustments, period.start, period.end)) cuts.add(day);
    const bounds = [period.start, ...[...cuts].sort(), period.end];
    let cashInterest = 0;
    let fee = 0;
    let pik = 0;
    let balanceDays = 0;
    for (let cut = 0; cut < bounds.length - 1; cut += 1) {
      const start = bounds[cut];
      const end = bounds[cut + 1];
      if (cut > 0) { applyEvents(start, index, true); applyDues(start, index, rate.allIn); }
      const fraction = yearFraction(start, end, period.dayCount, context);
      const adjusted = adjustmentsOn(terms.adjustments, start);
      let withPeriod = adjusted.cash;
      for (const item of adjusted.applying) {
        if (item.inKind || item.pays !== 'ON_DEMAND') continue;
        withPeriod -= item.rate;
        const owed = demanded.get(item.label + item.from) || { amount: 0, date: item.to < terms.maturityDate ? item.to : '', label: item.label, from: item.from, to: item.to };
        owed.amount += balance * item.rate * fraction;
        demanded.set(item.label + item.from, owed);
      }
      const sliceInterest = balance * (rate.allIn + withPeriod) * fraction;
      const sliceFee = undrawn * terms.unfundedFeeRate * fraction;
      const slicePik = balance * (rate.pik + adjusted.pik) * fraction;
      cashInterest += sliceInterest;
      fee += sliceFee;
      pik += slicePik;
      balanceDays += balance * daysBetween(start, end);
      slices.push({
        periodIndex: index, start, end, yearFraction: fraction, balance, undrawn,
        cashRate: rate.allIn + withPeriod, pikRate: rate.pik + adjusted.pik, ...(adjusted.applying.length ? { adjustmentRate: adjusted.cash + adjusted.pik } : {}), feeRate: terms.unfundedFeeRate,
        cashInterest: sliceInterest, fee: sliceFee, pik: slicePik,
      });
    }
    const fraction = yearFraction(period.start, period.end, period.dayCount, context);
    const average = daysBetween(period.start, period.end) > 0 ? balanceDays / daysBetween(period.start, period.end) : balance;
    const base = { periodIndex: index, accrualStart: period.start, accrualEnd: period.end, balance: average, rate, yearFraction: fraction, eventId: null };
    if (cashInterest > 0) flows.push({ ...base, date: period.payDate, type: 'INTEREST_CASH', amount: cashInterest, cash: true, label: slices.some((slice) => slice.periodIndex === index && slice.adjustmentRate) ? 'Cash interest, with the rate adjustment' : 'Cash interest' });
    if (fee > 0) {
      // The fee accrues on the undrawn amount at the fee rate, not at the coupon.
      flows.push({ ...base, date: period.payDate, type: 'COMMITMENT_FEE', amount: fee, cash: true, rate: null, label: `Undrawn fee at ${(terms.unfundedFeeRate * 100).toFixed(2)}%` });
    }
    // PIK is capitalised on the interest payment date that ends its payment period.
    const last = index === periods.length - 1;
    pendingPik += pik;
    if (pendingPik > 0 && (last || (period.paymentEnd || period.end) === period.end)) {
      flows.push({ ...base, date: period.payDate, type: 'INTEREST_PIK', amount: pendingPik, cash: false, label: 'PIK capitalised' });
      balance += pendingPik;
      capitalised += pendingPik;
      pendingPik = 0;
    }

    // Scheduled principal due on the period end. Rows dated on the end apply at the next period's start.
    if (!last) applyDues(period.end, index, rate.allIn);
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

  // Rate adjustments paid on demand: owed on the adjustment's end, or at maturity when it runs to it.
  const finalPay = out.length ? out[out.length - 1].payDate : terms.maturityDate;
  for (const owed of demanded.values()) {
    if (owed.amount <= EPSILON) continue;
    flows.push({
      date: owed.date || finalPay, type: 'INTEREST_CASH', amount: owed.amount, cash: true, periodIndex: null, accrualStart: owed.from, accrualEnd: owed.to,
      balance: 0, rate: null, yearFraction: null, eventId: null, label: `${owed.label}, paid on demand`,
    });
  }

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
