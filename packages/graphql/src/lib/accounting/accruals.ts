/**
 * Accruals down to the tax lot: each lot's face over time, read against its position's rate terms,
 * gives accrual segments, and each segment gives a day's interest and PIK for every day in it.
 *
 * The rate and the day-count fraction are the cashflow engine's own (buildRate, yearFraction), so a
 * booked accrual and a projected one are worked out one way (docs/INVESTMENT_ACCOUNTING.md,
 * Decision 9). Pure and deterministic.
 *
 * Conventions:
 * - Face moved on a day counts for that day: a lot bought on a day accrues on it, and face sold or
 *   repaid on a day does not. A trade that settles after its trade date moves the face it accrues on at
 *   settlement (FaceMove.accrualDate): the buyer earns interest from the settle date, having paid the
 *   seller what accrued before it.
 * - The rate is set once for each interest period (docs/INVESTMENT_ACCOUNTING.md, "Interest periods"):
 *   in advance from the period's start, or compounded or averaged over the whole period in arrears.
 *   Every contract's start and end is a period boundary too, so a contract is its own period.
 * - PIK accrued in a period is added to principal at the end of its payment period: the period's own
 *   end, or the last of several reset periods paid together. A PIK capitalization booked
 *   from the cash flows does that; when none is on file the engine capitalizes it and says so, so PIK
 *   compounds either way.
 * - A rate adjustment (default interest, a covenant or grid step) adds its rate from its effective day
 *   to its end without a new interest period: the segments are cut at its days and the period keeps its
 *   rate fixing, pay date and PIK date. One on overdue amounts accrues on interest past its pay date and
 *   not yet received, as segments of its own (adjustment.appliesTo OVERDUE, face the amount overdue).
 * - A segment never crosses a month end, a face move, a change of terms or a period end, so the
 *   segments of a month add up to the month.
 * - A lot accrues on the contracts in its own currency when the facility has some (a multi-currency
 *   revolver), else on the facility's; its interest is in its currency.
 * - Each day's amount is the change in the segment's cumulative accrual rounded to the cent, so the
 *   days add up to the segment exactly.
 */

import { indexLabel } from '../cashflow-engine/indexes';
import {
  aalPieceOf, aalRulesOf, adjustmentCuts, adjustmentsOn, buildRate, describeAdjustments, interestPeriods, normalCurrency, numberOf, parsePricing, pieceLeg, PIECE_LABELS, resolveTerms, TERM_ATTRIBUTES, yearFraction,
  type CouponSchedule, type DayCount, type InterestPeriod, type MarketData, type RateAdjustment, type RateBuild, type RateTerm, type TermRecord,
} from '../cashflow-engine';

export type { InterestPeriod } from '../cashflow-engine';
import { nextDay } from './days';
import { money } from './money';
import type { AccrualSegment, FaceMove, LedgerFlag } from './types';

/** What a position accrues on, as the store read it. */
export interface PositionAccrualTerms {
  positionId: string;
  /** In date order; the cashflow engine's resolver made them. Empty when nothing on file prices the position. */
  rateTerms: RateTerm[];
  dayCount: DayCount;
  termsFrom: AccrualSegment['termsFrom'];
  /** On non-accrual over the whole of the books (the flag with no dates). nonAccrualPeriods dates it. */
  nonAccrual: boolean;
  /** The stretches the position is on non-accrual, as the flag's history reads at the books' Known: from (included) to (excluded, null open). */
  nonAccrualPeriods?: NonAccrualPeriod[];
  /** Why there are no terms, when there are none. */
  note: string | null;
  /** The day the position matures: the security's maturity, else the position's own. Discount and premium amortize to it. */
  maturity?: string | null;
  /**
   * The interest periods, in date order, from the terms' start to maturity. The rate is set once for
   * each, and PIK capitalizes at the end of each payment period. Absent, each segment is priced on its own and nothing
   * capitalizes.
   */
  periods?: InterestPeriod[];
  /** How the periods were laid out, in words for the Accrual terms tab. */
  periodBasis?: string | null;
  /** The facility's currency: rateTerms are in it. */
  currency?: string;
  /** Contracts in other currencies, running beside rateTerms; each leg names its currency. */
  otherTerms?: RateTerm[];
  /** The exit fee paid on principal repaid, as a decimal, from the facility's contracts; null when none. */
  exitFeeRate?: number | null;
  exitFeeContractId?: string | null;
  /** The piece of a split loan the position holds, and how its rate comes from the loan's: null when it holds the whole loan. */
  piece?: { piece: 'FIRST_OUT' | 'LAST_OUT'; notes: string[] } | null;
  /** Rates added for a stretch without a new interest period: default interest, covenant and grid steps. */
  adjustments?: RateAdjustment[];
  /** The facility (security) the position holds: a policy set for the facility applies to it. */
  securityId?: string | null;
  /** A bond's coupon schedule, from the security's dates: its periods follow it, and a trade between coupons carries accrued interest. */
  coupons?: CouponSchedule | null;
  /** Business days a trade in it settles after, from the security's settlement cycle. */
  settlementDays?: number | null;
}

/** A stretch on non-accrual: from its first day to the day it came off (excluded), null while it is still on. */
export interface NonAccrualPeriod { from: string; to: string | null }

/** Whether the position is on non-accrual on a day: the undated flag, or a dated stretch covering the day. */
export function onNonAccrual(terms: Pick<PositionAccrualTerms, 'nonAccrual' | 'nonAccrualPeriods'> | null | undefined, date: string): boolean {
  if (!terms) return false;
  if (terms.nonAccrual) return true;
  return (terms.nonAccrualPeriods || []).some((period) => period.from <= date && (period.to == null || date < period.to));
}

/** The days a position goes on non-accrual inside the books: each dated stretch's first day from `from` through `through`. */
export function nonAccrualStarts(terms: Pick<PositionAccrualTerms, 'nonAccrualPeriods'> | null | undefined, from: string, through: string): string[] {
  return (terms?.nonAccrualPeriods || []).map((period) => period.from).filter((day) => day >= from && day <= through).sort();
}

/** The terms a lot in `currency` accrues on: the contracts in its currency, else the facility's. */
export function termsIn(terms: PositionAccrualTerms | null | undefined, currency?: string | null): RateTerm[] {
  if (!terms) return [];
  const code = normalCurrency(currency);
  if (code && code !== normalCurrency(terms.currency)) {
    const own = (terms.otherTerms || []).filter((term) => normalCurrency(term.leg.currency) === code);
    if (own.length) return own;
  }
  return terms.rateTerms;
}

/**
 * The exit fee on file: the latest contract that states one (CONTRACT_EXIT_FEE_RATE, a percent of
 * principal repaid), as a decimal.
 */
export function exitFeeOf(contracts: readonly TermRecord[]): { rate: number; contractId: string } | null {
  const dated = contracts
    .map((contract) => ({ contract, rate: numberOf(contract.attributes.CONTRACT_EXIT_FEE_RATE), from: String(contract.attributes.CONTRACT_EFFECTIVE_DATE || '').slice(0, 10) }))
    .filter((item) => item.rate != null && item.rate > 0)
    .sort((a, b) => b.from.localeCompare(a.from));
  return dated.length ? { rate: (dated[0].rate as number) / 100, contractId: dated[0].contract.id } : null;
}

/** What the store reads for one position's terms. */
export interface PositionTermRecords {
  positionId: string;
  name: string;
  /** The day before accounting starts: terms run from it. */
  startDate: string;
  /** The position's own coupon text, such as "S+575" or "12.5% fixed". */
  coupon: string | null;
  security: TermRecord | null;
  contracts: TermRecord[];
  nonAccrual: boolean;
  /** The non-accrual flag's history, when it is dated: see PositionAccrualTerms.nonAccrualPeriods. */
  nonAccrualPeriods?: NonAccrualPeriod[];
  /** The position's own maturity date, used when the security gives none. */
  maturity?: string | null;
  /** The piece of a split loan the position holds (POSITION_AAL_PIECE): first-out or last-out. */
  piece?: string | null;
}

/** A coupon that names a rate. "Repaid" names none. */
export function pricedCoupon(label: string | null | undefined): boolean {
  const pricing = parsePricing(label);
  return Boolean(label) && (pricing.index != null || pricing.fixed != null || pricing.pik != null);
}

const SECURITY_RATE_CODES = TERM_ATTRIBUTES.SECURITY.filter((code) => ['COUPON_RATE', 'SPREAD_BPS', 'BENCHMARK_REFERENCE_RATE', 'IS_FIXED_RATE', 'PIK_MARGIN'].includes(code));

/**
 * A position's accrual terms, by the cashflow engine's resolver, as the income check reads them: the
 * facility's contracts, then the security's terms, then the position's own coupon. The position stands
 * in for the tranche: its coupon is the pricing label. The size the resolver needs is not used: each
 * lot accrues on its own face.
 */
export function positionAccrualTerms(records: PositionTermRecords): PositionAccrualTerms {
  const coupon = pricedCoupon(records.coupon) ? records.coupon : null;
  const securityRates = records.security
    ? SECURITY_RATE_CODES.some((code) => { const value = records.security!.attributes[code]; return value != null && value !== ''; })
    : false;
  const maturityText = String(records.security?.attributes.MATURITY_DATE || records.maturity || '').slice(0, 10);
  const maturity = /^\d{4}-\d{2}-\d{2}$/.test(maturityText) ? maturityText : null;
  const termsFrom: AccrualSegment['termsFrom'] = records.contracts.length ? 'CONTRACT' : securityRates ? 'SECURITY' : coupon ? 'POSITION' : null;
  const exit = exitFeeOf(records.contracts);
  const exitFee = { exitFeeRate: exit?.rate ?? null, exitFeeContractId: exit?.contractId ?? null };
  const securityId = records.security?.id ?? null;
  const none = (note: string): PositionAccrualTerms => ({ positionId: records.positionId, rateTerms: [], dayCount: 'ACT_360', termsFrom: null, nonAccrual: records.nonAccrual, ...(records.nonAccrualPeriods?.length ? { nonAccrualPeriods: records.nonAccrualPeriods } : {}), note, maturity, securityId, ...exitFee });
  if (!termsFrom) return none('No coupon or terms on file; nothing accrues.');
  // The resolver ends the terms at the security's maturity, else at the last contract's end: give it the
  // position's maturity when the security has none, so a dated contract rolls on instead of stopping.
  const security = maturity && !records.security?.attributes.MATURITY_DATE
    ? { id: records.security?.id || `${records.positionId}:maturity`, name: records.security?.name ?? null, attributes: { ...(records.security?.attributes || {}), MATURITY_DATE: maturity } }
    : records.security;
  const { terms } = resolveTerms({
    instrumentId: records.positionId,
    name: records.name,
    startDate: records.startDate,
    tranche: { id: records.positionId, name: records.name, attributes: { TRANCHE_SIZE: '1', ...(coupon ? { TRANCHE_PRICING: coupon } : {}) } },
    security,
    contracts: records.contracts,
    schedule: [],
    deal: null,
  });
  if (!terms) return none('Its terms could not be read; nothing accrues.');
  // Priced from the position's own coupon: name the term for it, not for the security the resolver stood it on.
  const named = termsFrom === 'POSITION' ? terms.rateTerms.map((term) => ({ ...term, label: `Coupon ${coupon}` })) : terms.rateTerms;
  // A piece of a loan split by an agreement among lenders accrues on its piece's rate, from the loan's (distribute.ts).
  const piece = aalPieceOf(records.piece);
  const rules = piece ? aalRulesOf(records.security) : null;
  const notes: string[] = [];
  const toPiece = (list: RateTerm[]) => (piece && rules ? list.map((term) => {
    const made = pieceLeg(term.leg, rules, piece);
    notes.push(made.note);
    return { ...term, leg: made.leg, label: `${term.label} (${PIECE_LABELS[piece]})` };
  }) : list);
  const rateTerms = toPiece(named);
  const otherTerms = terms.otherCurrencyTerms?.length ? toPiece(terms.otherCurrencyTerms) : null;
  // The books start on a day of their own, not the loan's close: periods fall on calendar period ends unless a roll day says otherwise.
  const laid = interestPeriods({ ...terms, rateTerms }, { calendarEnds: true });
  return {
    positionId: records.positionId, rateTerms, dayCount: terms.dayCount, termsFrom, nonAccrual: records.nonAccrual, note: null, maturity, securityId,
    ...(records.nonAccrualPeriods?.length ? { nonAccrualPeriods: records.nonAccrualPeriods } : {}),
    periods: laid.periods, periodBasis: laid.basis, currency: normalCurrency(terms.currency) || undefined,
    ...(otherTerms ? { otherTerms } : {}), ...exitFee,
    piece: piece && rules ? { piece, notes: [...new Set(notes)] } : null,
    ...(terms.adjustments?.length ? { adjustments: terms.adjustments } : {}),
    ...(terms.couponSchedule ? { coupons: terms.couponSchedule } : {}),
    ...(terms.settlementDays != null ? { settlementDays: terms.settlementDays } : {}),
  };
}

/** The interest period a day falls in, or null when the terms lay out none. */
export function periodOn(terms: PositionAccrualTerms | null | undefined, date: string): InterestPeriod | null {
  return terms?.periods?.find((period) => period.start <= date && date < period.end) || null;
}

/**
 * The coupon a position earns on a day, cash and PIK together, as an annual rate: the term in force,
 * priced by the cashflow engine the way the accrual prices it. PIK counts because it is booked as income
 * on its own, so effective interest must not accrete it again. Null when no term covers the day or a floating term
 * has no fixing or curve. The effective interest method solves its yield with it.
 */
export function couponOn(terms: PositionAccrualTerms | null | undefined, market: MarketData, date: string, currency?: string | null): number | null {
  const term = termsIn(terms, currency).find((item) => item.from <= date && date < item.to) || null;
  if (!term) return null;
  // Set for the interest period, as the accrual sets it.
  const period = periodOn(terms, date);
  const built = buildRate(term.leg, market, period ? { start: period.start, end: period.end } : { start: date, end: nextDay(date) });
  if (built.kind !== 'FIXED' && built.indexFrom === 'NONE') return null;
  return built.allIn + built.pik;
}

export interface AccrualInput {
  /** First day accrued: the day accounting starts. */
  from: string;
  /** Last day accrued, included. */
  through: string;
  /** Includes the face of capitalizations the engine made on an earlier pass (their event ids start ENGINE_PIK_PREFIX). */
  moves: readonly FaceMove[];
  terms: ReadonlyMap<string, PositionAccrualTerms>;
  market: MarketData;
  /** Interest received, by position and day: what settles interest due, so default interest on overdue amounts stops. */
  receipts?: ReadonlyArray<{ positionId: string; date: string; amount: number; within?: boolean }>;
  /** Interest paid from the commitment that is on file (a draw that settled interest), by position and day. */
  fundedInterest?: ReadonlyArray<{ positionId: string; eventId: string; date: string; amount: number }>;
  /**
   * The payments the engine already decided on an earlier pass, by position and pay date: the ledger booked
   * what the undrawn commitment could cover (perhaps nothing), so the accrual reads the face from the lots.
   */
  fundingsDecided?: ReadonlyArray<{ positionId: string; date: string }>;
}

export interface AccruedDay {
  date: string;
  positionId: string;
  /** The lots' currency; absent for the facility's. */
  currency?: string;
  cash: number;
  pik: number;
}

/** PIK the engine adds to principal at a period's end because no capitalization is booked for it. */
export interface PikCapitalization {
  positionId: string;
  /** The period's end: the day the face goes up. */
  date: string;
  amount: number;
  periodStart: string;
  periodEnd: string;
}

/**
 * Cash interest a contract pays from the undrawn commitment, due on a pay date with none on file for it.
 * The ledger draws it, up to the undrawn; the rest stays in interest receivable, due in cash.
 */
export interface InterestFunding {
  positionId: string;
  /** The pay date: the day the draw is made. */
  date: string;
  /** The cash interest accrued for the payment period. */
  amount: number;
  periodStart: string;
  periodEnd: string;
}

export interface AccrualResult {
  segments: AccrualSegment[];
  days: AccruedDay[];
  flags: LedgerFlag[];
  /** What the engine must capitalize for this accrual to hold, in date order. The ledger books them and runs again until they agree. */
  capitalizations: PikCapitalization[];
  /** Interest the engine must pay from the commitment, in date order. The ledger books them and runs again until they agree. */
  fundings: InterestFunding[];
}

/** Event ids of the interest the engine pays from the commitment start with this. */
export const ENGINE_FUNDED_PREFIX = 'interest-funded:';
export const engineFundedEventId = (positionId: string, date: string) => `${ENGINE_FUNDED_PREFIX}${positionId}:${date}`;

/** Event ids of the capitalizations the engine makes start with this, so the accrual tells them from booked ones. */
export const ENGINE_PIK_PREFIX = 'pik-capitalized:';
export const enginePikEventId = (positionId: string, date: string) => `${ENGINE_PIK_PREFIX}${positionId}:${date}`;

function monthStartsBetween(from: string, endExclusive: string): string[] {
  const out: string[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  for (;;) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
    const day = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
    if (day >= endExclusive) return out;
    out.push(day);
  }
}

/** The day a face move starts (or stops) accruing: its settle date when the trade settles later. */
const accruesFrom = (move: FaceMove) => (move.accrualDate && move.accrualDate > move.date ? move.accrualDate : move.date);

const daysBetween = (start: string, end: string) =>
  Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);

const percent = (rate: number) => `${(rate * 100).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}%`;
const shown = (value: number) => money(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A stretch the accrual walks: an interest period clipped to the books, or the whole span when the terms lay out none. */
interface Span {
  start: string;
  end: string;
  /** The interest period, unclipped; null when the terms lay out none, so each segment is priced on its own. */
  period: InterestPeriod | null;
}

export function accrue(input: AccrualInput): AccrualResult {
  const segments: AccrualSegment[] = [];
  const flags: LedgerFlag[] = [];
  const capitalizations: PikCapitalization[] = [];
  const fundings: InterestFunding[] = [];
  const flagged = new Set<string>();
  const byDay = new Map<string, AccruedDay>();
  const end = nextDay(input.through);
  if (input.from > input.through) return { segments, days: [], flags, capitalizations, fundings };

  const positions = new Map<string, Map<string, FaceMove[]>>();
  for (const move of input.moves) {
    const lots = positions.get(move.positionId) || new Map<string, FaceMove[]>();
    lots.set(move.lotId, [...(lots.get(move.lotId) || []), move]);
    positions.set(move.positionId, lots);
  }
  const months = monthStartsBetween(input.from, end);

  const flagOnce = (key: string, flag: LedgerFlag) => {
    if (flagged.has(key)) return;
    flagged.add(key);
    flags.push(flag);
  };

  const addDay = (date: string, positionId: string, currency: string, cash: number, pik: number) => {
    if (!cash && !pik) return;
    const key = `${date}|${positionId}|${currency}`;
    const held = byDay.get(key) || { date, positionId, ...(currency ? { currency } : {}), cash: 0, pik: 0 };
    held.cash = money(held.cash + cash);
    held.pik = money(held.pik + pik);
    byDay.set(key, held);
  };

  for (const positionId of [...positions.keys()].sort()) {
    const lots = [...positions.get(positionId)!.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([lotId, moves]) => ({ lotId, moves: [...moves].sort((a, b) => a.date.localeCompare(b.date)), currency: moves.find((move) => move.currency)?.currency || '' }));
    const terms = input.terms.get(positionId) || null;
    const periods = terms?.periods?.length ? terms.periods : null;
    const spans: Span[] = periods
      ? periods.filter((period) => period.end > input.from && period.start < end)
        .map((period) => ({ start: period.start > input.from ? period.start : input.from, end: period.end < end ? period.end : end, period }))
      : [{ start: input.from, end, period: null }];
    // Days outside every period (past maturity) are still walked, so they say why nothing accrues.
    if (periods && periods[0].start > input.from) spans.unshift({ start: input.from, end: periods[0].start < end ? periods[0].start : end, period: null });
    const lastEnd = periods ? periods[periods.length - 1].end : end;
    if (lastEnd < end) spans.push({ start: lastEnd > input.from ? lastEnd : input.from, end, period: null });

    // PIK capitalizations booked from the cash flows, each claimed by the period it closes.
    const allMoves = lots.flatMap((lot) => lot.moves);
    const bookedPik = new Map<string, { eventId: string; date: string; face: number; claimed: boolean }>();
    for (const move of allMoves) {
      if (move.cause !== 'PIK' || move.eventId.startsWith(ENGINE_PIK_PREFIX)) continue;
      const held = bookedPik.get(move.eventId) || { eventId: move.eventId, date: move.date, face: 0, claimed: false };
      held.face = money(held.face + move.face);
      bookedPik.set(move.eventId, held);
    }
    const booked = [...bookedPik.values()].sort((a, b) => a.date.localeCompare(b.date));
    const engineMade = new Set(allMoves.filter((move) => move.eventId.startsWith(ENGINE_PIK_PREFIX)).map((move) => move.date));
    // Face the engine capitalized on this pass, by lot, so later periods compound on it before the ledger books it.
    const added = new Map<string, Array<{ date: string; face: number }>>();
    const rates = new Map<string, RateBuild>();
    // PIK accrued since the last payment period ended, by lot, from the first period's start.
    let pending: { start: string | null; byLot: Map<string, number> } = { start: null, byLot: new Map() };
    // Interest paid from the commitment on file, each claimed by the payment period it pays.
    const fundedOnFile = (input.fundedInterest || []).filter((item) => item.positionId === positionId)
      .map((item) => ({ ...item, claimed: false })).sort((a, b) => a.date.localeCompare(b.date));
    const decided = new Set((input.fundingsDecided || []).filter((item) => item.positionId === positionId).map((item) => item.date));
    // Cash interest to be paid from the commitment since the last payment period ended, by lot.
    let owed: { start: string | null; byLot: Map<string, number> } = { start: null, byLot: new Map() };

    spans.forEach((span, spanIndex) => {
      const pikByLot = new Map<string, number>();
      const fundByLot = new Map<string, number>();
      for (const lot of lots) {
        const extra = added.get(lot.lotId) || [];
        const lotTerms = termsIn(terms, lot.currency);
        // The lot's accrual over the span, unrounded: each day is the change in it rounded to the cent,
        // so the days of a whole period add up to the period's amount, not to each month's rounded apart.
        const exact = { cash: 0, pik: 0 };
        const cuts = new Set<string>([span.start, span.end]);
        for (const day of months) if (day > span.start && day < span.end) cuts.add(day);
        for (const move of lot.moves) { const on = accruesFrom(move); if (on > span.start && on < span.end) cuts.add(on); }
        // Face the engine added on a pay date after its period's end starts accruing that day.
        for (const item of extra) if (item.date > span.start && item.date < span.end) cuts.add(item.date);
        for (const term of lotTerms) {
          for (const day of [term.from, term.to]) if (day > span.start && day < span.end) cuts.add(day);
        }
        // A rate adjustment cuts the segments at its days, not the interest period.
        for (const day of adjustmentCuts(terms?.adjustments, span.start, span.end)) cuts.add(day);
        // Going on or coming off non-accrual cuts the segments, not the interest period.
        for (const period of terms?.nonAccrualPeriods || []) {
          for (const day of [period.from, period.to]) if (day && day > span.start && day < span.end) cuts.add(day);
        }
        const days = [...cuts].sort();

        for (let index = 0; index < days.length - 1; index += 1) {
          const startsOn = days[index];
          const endsOn = days[index + 1];
          const face = money(lot.moves.filter((move) => accruesFrom(move) <= startsOn).reduce((sum, move) => sum + move.face, 0)
            + extra.filter((item) => item.date <= startsOn).reduce((sum, item) => sum + item.face, 0));
          if (face <= 0) continue;
          const count = daysBetween(startsOn, endsOn);
          const base = {
            lotId: lot.lotId, positionId, startsOn, endsOn, days: count, face,
            termsFrom: terms?.termsFrom ?? null,
            payDate: span.period?.payDate ?? null,
            paymentEnd: span.period ? (span.period.paymentEnd || span.period.end) : null,
          };

          const term = lotTerms.find((item) => item.from <= startsOn && startsOn < item.to) || null;
          if (!terms || !term) {
            const note = terms?.note || (terms?.rateTerms.length ? 'Past the last term on file; nothing accrues.' : 'No coupon or terms on file; nothing accrues.');
            flagOnce(`terms:${positionId}`, { eventId: null, positionId, kind: 'NO_TERMS', message: `${note} From ${startsOn}.` });
            segments.push({
              ...base, kind: 'NONE', indexRate: null, indexFrom: null, index: null, spread: null, floor: null, allInRate: null, pikRate: 0,
              dayCount: terms?.dayCount || 'ACT_360', yearFraction: 0, cash: 0, pik: 0, contractId: null, termLabel: '', note,
            });
            continue;
          }

          // One rate for the interest period: set in advance from its start, or over all of it in arrears.
          const rateKey = span.period ? `${span.period.start}|${term.from}|${term.leg.currency}` : `${startsOn}|${endsOn}|${term.leg.currency}`;
          let built = rates.get(rateKey);
          if (!built) {
            built = buildRate(term.leg, input.market, span.period ? { start: span.period.start, end: span.period.end } : { start: startsOn, end: endsOn });
            rates.set(rateKey, built);
          }
          const context = span.period ? { periodStart: span.period.start, periodEnd: span.period.end, perYear: span.period.perYear, ...(span.period.quasi ? { quasi: span.period.quasi } : {}) } : undefined;
          // The contract's own day count, else the facility's.
          const dayCount: DayCount = term.leg.dayCount || terms.dayCount;
          // Measured from the period's start, so the segments of a period add up to its own fraction: on
          // 30/360 a quarter from the 30th is 90 days, though its months measured apart give 91.
          const anchor = span.period ? span.period.start : startsOn;
          const before = yearFraction(anchor, startsOn, dayCount, context);
          const fraction = yearFraction(anchor, endsOn, dayCount, context) - before;
          const rated = built.kind === 'FIXED' || built.indexFrom !== 'NONE';
          const shape = {
            ...base,
            kind: built.kind,
            indexRate: built.kind === 'FLOATING' && rated ? built.index : null,
            indexFrom: built.kind === 'FLOATING' ? built.indexFrom : null,
            index: term.leg.index,
            spread: built.kind === 'FLOATING' ? built.spread : null,
            floor: built.floor,
            dayCount,
            yearFraction: Math.round(fraction * 1e9) / 1e9,
            contractId: term.contractId,
            termLabel: term.label,
          };
          if (!rated) {
            const note = `Floating at ${indexLabel(term.leg.index) || 'an index'} + ${percent(term.leg.spread)}, and no index fixing or curve is on file; nothing accrues.`;
            flagOnce(`rate:${positionId}:${term.label}`, { eventId: null, positionId, kind: 'NO_RATE', message: `${note} From ${startsOn} (${term.label}).` });
            segments.push({ ...shape, allInRate: null, pikRate: built.pik, cash: 0, pik: 0, note });
            continue;
          }
          if (onNonAccrual(terms, startsOn)) {
            segments.push({ ...shape, allInRate: built.allIn, pikRate: built.pik, cash: 0, pik: 0, note: 'On non-accrual: earns nothing.' });
            continue;
          }

          // Rate adjustments on the whole principal in force over the segment, on top of the period's rate.
          const adjusted = adjustmentsOn(terms.adjustments, startsOn);
          // Cumulative to the cent over the span, so the days add up to the segment and the segments to the period.
          let segmentCash = 0;
          let segmentPik = 0;
          let elapsedBefore = 0;
          let day = startsOn;
          for (let step = 1; step <= count; step += 1) {
            const next = nextDay(day);
            const elapsed = yearFraction(anchor, next, dayCount, context) - before;
            const cashFrom = money(exact.cash);
            const pikFrom = money(exact.pik);
            exact.cash += face * (built.allIn + adjusted.cash) * (elapsed - elapsedBefore);
            exact.pik += face * (built.pik + adjusted.pik) * (elapsed - elapsedBefore);
            const cash = money(money(exact.cash) - cashFrom);
            const pik = money(money(exact.pik) - pikFrom);
            addDay(day, positionId, lot.currency, cash, pik);
            segmentCash = money(segmentCash + cash);
            segmentPik = money(segmentPik + pik);
            elapsedBefore = elapsed;
            day = next;
          }
          const adjustment = adjusted.applying.length ? {
            rate: adjusted.cash + adjusted.pik,
            cash: money(face * adjusted.cash * fraction),
            pik: money(face * adjusted.pik * fraction),
            appliesTo: 'ALL' as const,
            onDemand: money(face * adjusted.applying.filter((item) => !item.inKind && item.pays === 'ON_DEMAND').reduce((sum, item) => sum + item.rate, 0) * fraction),
            label: describeAdjustments(adjusted.applying),
            contractIds: adjusted.applying.map((item) => item.contractId).filter((id): id is string => Boolean(id)),
          } : null;
          segments.push({ ...shape, allInRate: built.allIn, pikRate: built.pik, cash: segmentCash, pik: segmentPik, note: null, ...(adjustment ? { adjustment } : {}) });
          if (segmentPik) pikByLot.set(lot.lotId, money((pikByLot.get(lot.lotId) || 0) + segmentPik));
          // On demand interest is not part of the coupon, so the commitment does not pay it.
          const fromCommitment = term.leg.interestFromCommitment ? money(segmentCash - (adjustment?.onDemand || 0)) : 0;
          if (fromCommitment) fundByLot.set(lot.lotId, money((fundByLot.get(lot.lotId) || 0) + fromCommitment));
        }
      }

      // PIK goes into principal at the end of the payment period, once that end is inside the books:
      // each period's own end, or the last of several reset periods paid together.
      const period = span.period;
      if (!period) return;
      for (const [lotId, value] of pikByLot) pending.byLot.set(lotId, money((pending.byLot.get(lotId) || 0) + value));
      if (!pending.start) pending.start = period.start;
      for (const [lotId, value] of fundByLot) owed.byLot.set(lotId, money((owed.byLot.get(lotId) || 0) + value));
      if (!owed.start) owed.start = period.start;
      if ((period.paymentEnd || period.end) !== period.end) return;
      const nextEnd = spans[spanIndex + 1]?.period?.end || nextDay(input.through);
      {
        const groupStart = pending.start;
        const byLot = pending.byLot;
        pending = { start: null, byLot: new Map() };
        const pik = money([...byLot.values()].reduce((sum, value) => sum + value, 0));
        const claim = pik > 0 && period.end <= input.through ? booked.find((item) => !item.claimed && item.date > groupStart && item.date < nextEnd) : null;
        if (claim) {
          claim.claimed = true;
          // A period that began before the books has days of PIK the books did not accrue: no comparison.
          if (groupStart >= input.from && Math.abs(claim.face - pik) >= 0.01) {
            flags.push({ eventId: claim.eventId, positionId, kind: 'PIK_DIFFERS', message: `PIK capitalized on ${claim.date} is ${shown(claim.face)}; ${shown(pik)} accrued for ${groupStart} to ${period.end}, so ${shown(money(pik - claim.face))} stays in PIK receivable.` });
          }
        } else if (pik > 0 && period.end <= input.through) {
          capitalizations.push({ positionId, date: period.end, amount: pik, periodStart: groupStart, periodEnd: period.end });
          flags.push({ eventId: enginePikEventId(positionId, period.end), positionId, kind: 'PIK_BY_ENGINE', message: `No PIK capitalization is on file for ${groupStart} to ${period.end}; the engine added the ${shown(pik)} accrued to principal on ${period.end}.` });
          if (!engineMade.has(period.end)) {
            for (const [lotId, face] of byLot) added.set(lotId, [...(added.get(lotId) || []), { date: period.end, face }]);
          }
        }
      }
      // Interest a contract pays from the commitment is drawn on the pay date, once that day is inside the
      // books. One on file for the period stands; with none, the engine asks the ledger to draw it.
      {
        const groupStart = owed.start as string;
        const byLot = owed.byLot;
        owed = { start: null, byLot: new Map() };
        const due = money([...byLot.values()].reduce((sum, value) => sum + value, 0));
        const payDate = period.payDate && period.payDate > period.end ? period.payDate : period.end;
        if (due <= 0 || payDate > input.through) return;
        const claim = fundedOnFile.find((item) => !item.claimed && item.date > groupStart && item.date < nextEnd);
        if (claim) {
          claim.claimed = true;
          // A period that began before the books has days of interest the books did not accrue: no comparison.
          if (groupStart >= input.from && Math.abs(claim.amount - due) >= 0.01) {
            flags.push({ eventId: claim.eventId, positionId, kind: 'INTEREST_FUNDING_DIFFERS', message: `Loan-funded interest on ${claim.date} is ${shown(claim.amount)}; ${shown(due)} accrued for ${groupStart} to ${period.end}, so ${shown(money(due - claim.amount))} stays in interest receivable.` });
          }
          return;
        }
        fundings.push({ positionId, date: payDate, amount: due, periodStart: groupStart, periodEnd: period.end });
        // Until the ledger has decided the draw, later periods accrue on it as if the commitment covers it.
        if (!decided.has(payDate)) {
          for (const [lotId, face] of byLot) added.set(lotId, [...(added.get(lotId) || []), { date: payDate, face }]);
        }
      }
    });

    // Default interest on overdue amounts: on cash interest past its pay date and not yet received.
    const overdueTerms = (terms?.adjustments || []).filter((item) => item.appliesTo === 'OVERDUE');
    if (overdueTerms.length && terms && !terms.nonAccrual && lots.length) {
      overdue({ positionId, lotId: lots[0].lotId, currency: lots[0].currency, terms: terms!, adjustments: overdueTerms });
    }
  }

  /**
   * Interest due by its pay date, from the position's own segments (on demand adjustments left out),
   * against interest received: what is unpaid the day after a pay date is overdue until a receipt
   * settles it. Interest accrued before the books start is not counted, and receipts go to the
   * earliest interest due.
   */
  function overdue(args: { positionId: string; lotId: string; currency: string; terms: PositionAccrualTerms; adjustments: RateAdjustment[] }) {
    const { positionId, lotId, currency, terms, adjustments } = args;
    const dues = new Map<string, number>();
    for (const segment of segments) {
      if (segment.positionId !== positionId || !segment.payDate || segment.adjustment?.appliesTo === 'OVERDUE') continue;
      dues.set(segment.payDate, money((dues.get(segment.payDate) || 0) + segment.cash - (segment.adjustment?.onDemand || 0)));
    }
    // Accrued interest bought counts against what is due (negative); sold, as received.
    const received = (input.receipts || []).filter((item) => item.positionId === positionId && item.amount !== 0);
    const owedOn = (day: string) => Math.max(0, money(
      [...dues.entries()].filter(([pay]) => pay < day).reduce((sum, [, amount]) => sum + amount, 0)
      - received.filter((item) => item.date <= day).reduce((sum, item) => sum + item.amount, 0),
    ));
    const cuts = new Set<string>([input.from, end, ...months]);
    for (const pay of dues.keys()) { const after = nextDay(pay); if (after > input.from && after < end) cuts.add(after); }
    for (const item of received) if (item.date > input.from && item.date < end) cuts.add(item.date);
    for (const day of adjustmentCuts(adjustments, input.from, end)) cuts.add(day);
    for (const period of terms.nonAccrualPeriods || []) {
      for (const day of [period.from, period.to]) if (day && day > input.from && day < end) cuts.add(day);
    }
    const days = [...cuts].sort();
    for (let index = 0; index < days.length - 1; index += 1) {
      const startsOn = days[index];
      const endsOn = days[index + 1];
      // Nothing accrues on non-accrual, default interest included.
      if (onNonAccrual(terms, startsOn)) continue;
      const owed = owedOn(startsOn);
      const adjusted = adjustmentsOn(adjustments, startsOn, 'OVERDUE');
      if (owed <= 0 || !adjusted.applying.length) continue;
      const dayCount: DayCount = terms.dayCount;
      const fraction = yearFraction(startsOn, endsOn, dayCount);
      let exactCash = 0;
      let exactPik = 0;
      let cash = 0;
      let pik = 0;
      let day = startsOn;
      while (day < endsOn) {
        const next = nextDay(day);
        const part = yearFraction(day, next, dayCount);
        const cashFrom = money(exactCash);
        const pikFrom = money(exactPik);
        exactCash += owed * adjusted.cash * part;
        exactPik += owed * adjusted.pik * part;
        const dayCash = money(money(exactCash) - cashFrom);
        const dayPik = money(money(exactPik) - pikFrom);
        addDay(day, positionId, currency, dayCash, dayPik);
        cash = money(cash + dayCash);
        pik = money(pik + dayPik);
        day = next;
      }
      const label = describeAdjustments(adjusted.applying);
      segments.push({
        lotId, positionId, startsOn, endsOn, days: daysBetween(startsOn, endsOn), face: owed, termsFrom: terms.termsFrom,
        kind: 'FIXED', indexRate: null, indexFrom: null, index: null, spread: null, floor: null,
        allInRate: adjusted.cash, pikRate: adjusted.pik, dayCount, yearFraction: Math.round(fraction * 1e9) / 1e9,
        cash, pik, contractId: adjusted.applying[0].contractId, termLabel: label, note: null,
        payDate: null, paymentEnd: null,
        adjustment: { rate: adjusted.cash + adjusted.pik, cash, pik, appliesTo: 'OVERDUE', onDemand: adjusted.applying.some((item) => item.pays === 'ON_DEMAND') ? cash : 0, label, contractIds: adjusted.applying.map((item) => item.contractId).filter((id): id is string => Boolean(id)) },
      });
    }
  }

  const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date) || a.positionId.localeCompare(b.positionId) || (a.currency || '').localeCompare(b.currency || ''));
  return { segments, days, flags, capitalizations, fundings };
}
