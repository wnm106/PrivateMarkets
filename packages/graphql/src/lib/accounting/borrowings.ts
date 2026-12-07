/**
 * Borrowings: the credit facilities a book borrows on, as liabilities (docs/INVESTMENT_ACCOUNTING.md,
 * "Borrowings"). Pure.
 *
 * - A facility's terms come from its own interest contracts when it has some (FACILITY_CONTRACT), else
 *   from its pricing on file (benchmark and spread), through the cashflow engine's resolver: the same
 *   reset frequency, interest periods and pay days as a loan the book holds.
 * - Interest accrues each day on what is drawn, or on the minimum use after the ramp-up when that is
 *   more; the unused fee accrues on what is undrawn, at the lower rate once use is above the step.
 * - Draws, repayments and payments are the facility's movements on file (FACILITY_DRAW, settled); the
 *   ledger books them by their event types' rules, and what those post to borrowings moves the balance.
 * - Principal swept by the waterfall: after the reinvestment period, principal collected on the loans
 *   the facility lends against is due to repay it. The books measure what was collected against what
 *   was repaid; they do not book a repayment that is not on file.
 */

import { indexLabel } from '../cashflow-engine/indexes';
import {
  buildRate, daysBetween, interestPeriods, monthStartsBetween, normalCurrency, numberOf, resolveTerms, text, yearFraction,
  type DayCount, type InterestPeriod, type MarketData, type RateBuild, type RateTerm, type TermRecord,
} from '../cashflow-engine';
import { nextDay } from './days';
import { money } from './money';
import type { LedgerFlag } from './types';

/** The facility attributes the books read. */
export const FACILITY_TERM_ATTRIBUTES = [
  'FACILITY_COMMITMENT', 'FACILITY_DRAWN', 'FACILITY_MATURITY', 'FACILITY_BENCHMARK', 'FACILITY_SPREAD_BPS', 'FACILITY_UNUSED_FEE_BPS',
  'FACILITY_UNUSED_FEE_STEP_BPS', 'FACILITY_UNUSED_FEE_STEP_PCT', 'FACILITY_MIN_UTILIZATION_PCT', 'FACILITY_RAMP_END', 'FACILITY_REINVESTMENT_END',
  'FACILITY_LENDER', 'FACILITY_TYPE',
] as const;

/** What the store reads for one facility. */
export interface FacilityRecords {
  facilityId: string;
  name: string;
  /** The day before the books start: the terms run from it. */
  startDate: string;
  facility: TermRecord;
  /** INTEREST_CONTRACT records under the facility. */
  contracts: TermRecord[];
  currency?: string | null;
}

export interface BorrowingTerms {
  facilityId: string;
  name: string;
  commitment: number | null;
  maturity: string | null;
  rateTerms: RateTerm[];
  periods: InterestPeriod[];
  periodBasis: string;
  dayCount: DayCount;
  /** CONTRACT when the facility's contracts price it, FACILITY when its own pricing does, null when nothing does. */
  termsFrom: 'CONTRACT' | 'FACILITY' | null;
  note: string | null;
  unusedFee: { rate: number; stepRate: number | null; stepAbove: number | null } | null;
  /** The share of the commitment charged interest after the ramp-up, drawn or not. */
  minimumUse: { share: number; from: string | null } | null;
  reinvestmentEnd: string | null;
  currency: string | null;
}

const day = (raw: unknown) => { const value = text(raw).slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null; };
const bps = (raw: unknown) => { const value = numberOf(raw); return value == null ? null : value / 10000; };
const pct = (raw: unknown) => { const value = numberOf(raw); return value == null ? null : value / 100; };

/** A facility's terms: its contracts, else its pricing on file, read by the cashflow engine's resolver. */
export function borrowingTerms(records: FacilityRecords): BorrowingTerms {
  const attrs = records.facility.attributes;
  const commitment = numberOf(attrs.FACILITY_COMMITMENT);
  const maturity = day(attrs.FACILITY_MATURITY);
  const benchmark = text(attrs.FACILITY_BENCHMARK);
  const spread = numberOf(attrs.FACILITY_SPREAD_BPS);
  const pricing = benchmark || spread != null ? `${indexLabel(benchmark) || 'Fixed'}${spread != null ? ` + ${spread}` : ''}` : '';
  const fee = bps(attrs.FACILITY_UNUSED_FEE_BPS);
  const step = bps(attrs.FACILITY_UNUSED_FEE_STEP_BPS);
  const stepAt = pct(attrs.FACILITY_UNUSED_FEE_STEP_PCT);
  const minimum = pct(attrs.FACILITY_MIN_UTILIZATION_PCT);
  const base = {
    facilityId: records.facilityId, name: records.name, commitment, maturity,
    unusedFee: fee != null || step != null ? { rate: fee ?? 0, stepRate: step, stepAbove: stepAt } : null,
    minimumUse: minimum ? { share: minimum, from: day(attrs.FACILITY_RAMP_END) } : null,
    reinvestmentEnd: day(attrs.FACILITY_REINVESTMENT_END),
    currency: normalCurrency(records.currency) || null,
  };
  const none = (note: string): BorrowingTerms => ({ ...base, rateTerms: [], periods: [], periodBasis: '', dayCount: 'ACT_360', termsFrom: null, note });
  if (!maturity) return none('No maturity on file for the facility; nothing accrues.');
  if (!records.contracts.length && !pricing) return none('No contracts and no benchmark or spread on file for the facility; nothing accrues.');
  const { terms } = resolveTerms({
    instrumentId: records.facilityId,
    name: records.name,
    startDate: records.startDate,
    // The facility's own pricing stands in for a tranche's: the resolver reads "Term SOFR + 250" as it reads a deal's pricing.
    tranche: { id: records.facilityId, name: records.name, attributes: { TRANCHE_SIZE: commitment ?? 1, ...(pricing ? { TRANCHE_PRICING: pricing } : {}) } },
    security: { id: records.facilityId, name: records.name, attributes: { MATURITY_DATE: maturity, ...(records.currency ? { CURRENCY: records.currency } : {}) } },
    contracts: records.contracts,
    schedule: [],
    deal: null,
  });
  if (!terms) return none('The facility\'s terms could not be read; nothing accrues.');
  const laid = interestPeriods(terms, { calendarEnds: true });
  return {
    ...base, rateTerms: terms.rateTerms, periods: laid.periods, periodBasis: laid.basis, dayCount: terms.dayCount,
    termsFrom: records.contracts.length ? 'CONTRACT' : 'FACILITY', note: null,
    currency: base.currency || normalCurrency(terms.currency) || null,
  };
}

/** A change in what is drawn on a facility: positive borrows, negative repays. */
export interface BorrowingMove {
  facilityId: string;
  date: string;
  amount: number;
  eventId: string;
}

/** One stretch of constant drawn balance, rate and fee terms, and what accrued on it. */
export interface BorrowingSegment {
  facilityId: string;
  startsOn: string;
  endsOn: string;
  days: number;
  drawn: number;
  /** What interest is charged on: the drawn balance, or the minimum use when that is more. */
  charged: number;
  commitment: number | null;
  undrawn: number;
  index: string | null;
  indexRate: number | null;
  spread: number | null;
  allInRate: number | null;
  dayCount: DayCount;
  yearFraction: number;
  interest: number;
  feeRate: number | null;
  fee: number;
  contractId: string | null;
  termLabel: string;
  note: string | null;
}

export interface BorrowingDay {
  date: string;
  facilityId: string;
  interest: number;
  fee: number;
}

/** What the waterfall should have swept to a facility after its reinvestment period, against what was repaid. */
export interface BorrowingSweep {
  facilityId: string;
  from: string;
  /** Principal collected on the loans the facility lends against, from the reinvestment end. */
  collected: number;
  repaid: number;
  /** Collected and not yet repaid: due to the lenders at the next payment date. */
  due: number;
  /** POSITIONS when the loans are the ones pledged to the facility, BOOK when none are linked and the whole book is taken. */
  pool: 'PLEDGED' | 'BOOK';
}

export interface BorrowingInput {
  from: string;
  through: string;
  moves: readonly BorrowingMove[];
  terms: ReadonlyMap<string, BorrowingTerms>;
  market: MarketData;
}

/** Each facility's interest and unused fee, day by day, and the stretches they accrued over. */
export function accrueBorrowings(input: BorrowingInput): { segments: BorrowingSegment[]; days: BorrowingDay[]; flags: LedgerFlag[] } {
  const segments: BorrowingSegment[] = [];
  const flags: LedgerFlag[] = [];
  const byDay = new Map<string, BorrowingDay>();
  const end = nextDay(input.through);
  if (input.from > input.through) return { segments, days: [], flags };
  const flagged = new Set<string>();
  const flagOnce = (key: string, flag: LedgerFlag) => { if (!flagged.has(key)) { flagged.add(key); flags.push(flag); } };
  const months = monthStartsBetween(input.from, end);
  const facilities = [...new Set([...input.terms.keys(), ...input.moves.map((move) => move.facilityId)])].sort();

  for (const facilityId of facilities) {
    const terms = input.terms.get(facilityId) || null;
    const moves = input.moves.filter((move) => move.facilityId === facilityId).sort((a, b) => a.date.localeCompare(b.date));
    const drawnOn = (date: string) => money(moves.filter((move) => move.date <= date).reduce((sum, move) => sum + move.amount, 0));
    if (!moves.some((move) => move.amount !== 0)) continue;
    const cuts = new Set<string>([input.from, end, ...months]);
    for (const move of moves) cuts.add(move.date);
    for (const period of terms?.periods || []) { cuts.add(period.start); cuts.add(period.end); }
    for (const term of terms?.rateTerms || []) { cuts.add(term.from); cuts.add(term.to); }
    if (terms?.minimumUse?.from) cuts.add(terms.minimumUse.from);
    if (terms?.maturity) cuts.add(terms.maturity);
    const days = [...cuts].filter((item) => item >= input.from && item <= end).sort();
    const rates = new Map<string, RateBuild>();
    // Cumulative to the cent over each period, so the days add up to the period.
    const exact = { interest: 0, fee: 0 };
    let anchorKey = '';

    for (let index = 0; index < days.length - 1; index += 1) {
      const startsOn = days[index];
      const endsOn = days[index + 1];
      const drawn = drawnOn(startsOn);
      const count = daysBetween(startsOn, endsOn);
      if (drawn < -0.005) flagOnce(`below:${facilityId}`, { eventId: null, positionId: facilityId, kind: 'BORROWING_BELOW_ZERO', message: `More was repaid than was borrowed on the facility: the balance is ${money(drawn)} from ${startsOn}.` });
      const commitment = terms?.commitment ?? null;
      if (commitment != null && drawn > commitment + 0.005) flagOnce(`over:${facilityId}`, { eventId: null, positionId: facilityId, kind: 'BORROWING_OVER_COMMITMENT', message: `${money(drawn)} is drawn from ${startsOn}, more than the commitment of ${money(commitment)}.` });
      const base = { facilityId, startsOn, endsOn, days: count, drawn, commitment, contractId: null as string | null, termLabel: '' };
      const matured = terms?.maturity ? startsOn >= terms.maturity : false;
      if (matured && drawn > 0.005) flagOnce(`matured:${facilityId}`, { eventId: null, positionId: facilityId, kind: 'BORROWING_PAST_MATURITY', message: `${money(drawn)} is still drawn after the facility matured on ${terms?.maturity}; nothing accrues on it.` });
      const period = terms?.periods.find((item) => item.start <= startsOn && startsOn < item.end) || null;
      const term = terms?.rateTerms.find((item) => item.from <= startsOn && startsOn < item.to) || null;
      if (!terms || !term || !period || matured) {
        const note = terms?.note || (matured ? 'Past the facility\'s maturity; nothing accrues.' : 'No terms on file for the facility; nothing accrues.');
        if (!matured) flagOnce(`terms:${facilityId}`, { eventId: null, positionId: facilityId, kind: 'BORROWING_NO_TERMS', message: `${note} From ${startsOn}.` });
        segments.push({ ...base, charged: 0, undrawn: 0, index: null, indexRate: null, spread: null, allInRate: null, dayCount: terms?.dayCount || 'ACT_360', yearFraction: 0, interest: 0, feeRate: null, fee: 0, note });
        continue;
      }
      const minimum = terms.minimumUse && commitment != null && (!terms.minimumUse.from || startsOn >= terms.minimumUse.from) ? commitment * terms.minimumUse.share : 0;
      const charged = Math.max(drawn, minimum, 0);
      const undrawn = commitment != null ? Math.max(0, commitment - Math.max(drawn, 0)) : 0;
      const use = commitment ? Math.max(drawn, 0) / commitment : 0;
      const feeRate = terms.unusedFee
        ? (terms.unusedFee.stepRate != null && terms.unusedFee.stepAbove != null && use > terms.unusedFee.stepAbove ? terms.unusedFee.stepRate : terms.unusedFee.rate)
        : null;
      let built = rates.get(period.start);
      if (!built) { built = buildRate(term.leg, input.market, { start: period.start, end: period.end }); rates.set(period.start, built); }
      const rated = built.kind === 'FIXED' || built.indexFrom !== 'NONE';
      const dayCount: DayCount = term.leg.dayCount || terms.dayCount;
      const context = { periodStart: period.start, periodEnd: period.end, perYear: period.perYear };
      const key = `${period.start}|${dayCount}`;
      if (key !== anchorKey) { anchorKey = key; exact.interest = 0; exact.fee = 0; }
      const before = yearFraction(period.start, startsOn, dayCount, context);
      const shape = {
        ...base, charged, undrawn, contractId: term.contractId, termLabel: term.label, dayCount,
        index: term.leg.index, indexRate: built.kind === 'FLOATING' && rated ? built.index : null,
        spread: built.kind === 'FLOATING' ? built.spread : null,
        yearFraction: Math.round((yearFraction(period.start, endsOn, dayCount, context) - before) * 1e9) / 1e9,
        feeRate,
      };
      if (!rated) flagOnce(`rate:${facilityId}:${term.label}`, { eventId: null, positionId: facilityId, kind: 'BORROWING_NO_RATE', message: `Floating at ${indexLabel(term.leg.index) || 'an index'} + ${(term.leg.spread * 100).toFixed(2)}%, and no index fixing or curve is on file: no interest expense accrues from ${startsOn}. The unused fee still does.` });
      const rate = rated ? built.allIn : 0;
      let interest = 0;
      let fee = 0;
      let elapsedBefore = 0;
      let date = startsOn;
      for (let step = 1; step <= count; step += 1) {
        const next = nextDay(date);
        const elapsed = yearFraction(period.start, next, dayCount, context) - before;
        const interestFrom = money(exact.interest);
        const feeFrom = money(exact.fee);
        exact.interest += charged * rate * (elapsed - elapsedBefore);
        exact.fee += undrawn * (feeRate || 0) * (elapsed - elapsedBefore);
        const dayInterest = money(money(exact.interest) - interestFrom);
        const dayFee = money(money(exact.fee) - feeFrom);
        if (dayInterest || dayFee) {
          const held = byDay.get(`${date}|${facilityId}`) || { date, facilityId, interest: 0, fee: 0 };
          held.interest = money(held.interest + dayInterest);
          held.fee = money(held.fee + dayFee);
          byDay.set(`${date}|${facilityId}`, held);
        }
        interest = money(interest + dayInterest);
        fee = money(fee + dayFee);
        elapsedBefore = elapsed;
        date = next;
      }
      const notes = [
        charged > Math.max(drawn, 0) + 0.005 ? `Charged on the minimum use, ${money(charged)}, which is more than the ${money(Math.max(drawn, 0))} drawn.` : null,
        rated ? null : 'No index fixing or curve is on file; no interest accrues.',
      ].filter(Boolean);
      segments.push({ ...shape, allInRate: rated ? built.allIn : null, interest, fee, note: notes.length ? notes.join(' ') : null });
    }
  }
  const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date) || a.facilityId.localeCompare(b.facilityId));
  return { segments, days, flags };
}

/**
 * Principal the waterfall sweeps to each facility after its reinvestment period: principal collected on
 * its loans (the pledged ones, else the whole book) from the reinvestment end, against what was repaid.
 */
export function borrowingSweeps(input: {
  through: string;
  terms: ReadonlyMap<string, BorrowingTerms>;
  moves: readonly BorrowingMove[];
  /** Principal collected by position: each paydown's proceeds. */
  collections: ReadonlyArray<{ positionId: string; date: string; amount: number }>;
  /** The positions pledged to each facility; a facility with none takes the whole book. */
  pledged: ReadonlyMap<string, readonly string[]>;
}): BorrowingSweep[] {
  const out: BorrowingSweep[] = [];
  for (const [facilityId, terms] of input.terms) {
    const from = terms.reinvestmentEnd;
    if (!from || from > input.through) continue;
    const pool = input.pledged.get(facilityId) || [];
    const inPool = (positionId: string) => !pool.length || pool.includes(positionId);
    const collected = money(input.collections.filter((item) => item.date > from && item.date <= input.through && inPool(item.positionId)).reduce((sum, item) => sum + item.amount, 0));
    const repaid = money(-input.moves.filter((move) => move.facilityId === facilityId && move.amount < 0 && move.date > from && move.date <= input.through).reduce((sum, move) => sum + move.amount, 0));
    out.push({ facilityId, from, collected, repaid, due: money(Math.max(0, collected - repaid)), pool: pool.length ? 'PLEDGED' : 'BOOK' });
  }
  return out;
}
