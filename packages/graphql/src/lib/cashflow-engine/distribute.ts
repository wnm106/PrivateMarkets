/**
 * Distribution rules: an agreement among lenders splits one borrower's loan into a first-out and a
 * last-out piece (docs/CASHFLOW_ENGINE.md, "Distribution rules").
 *
 * - The borrower's flows are worked out once, from the loan's own terms, and split: nothing about the
 *   loan is projected twice.
 * - The first-out earns its own rate on its balance: its spread over the loan's index (after the
 *   loan's floor), or a fixed rate. The last-out earns the rest: everything the borrower pays less what
 *   the first-out is owed, so its rate is the residual, (loan rate - share x first-out rate) / (1 - share).
 * - PIK is the last-out's. An undrawn fee and draws are shared by commitment.
 * - Principal is shared pro rata to the balances until a trigger date on file, and paid first-out first
 *   (sequential) from it.
 *
 * The rules are data on the loan's security (AAL_*), and which piece a holder owns is data on its
 * position or tranche. Pure.
 */

import { numberOf, text, type TermRecord } from './terms';
import type { FlowLine, FlowType, Projection, ProjectionCheck, ProjectedPeriod, AccrualSlice } from './project';
import type { RateBuild } from './rates';
import type { RateLeg } from './types';

export type AalPiece = 'FIRST_OUT' | 'LAST_OUT';

export interface AalRules {
  /** The first-out's share of the loan, as a decimal: 0.6 is 60 percent. */
  firstOutShare: number;
  /** The first-out's margin over the loan's index, as a decimal. */
  firstOutSpread: number | null;
  /** The first-out's fixed rate, as a decimal, when it is fixed. */
  firstOutFixedRate: number | null;
  /** From this day principal is paid first-out first. Null means pro rata throughout. */
  triggerDate: string | null;
  /** The security the rules are on, so a figure can open its sources. */
  securityId: string | null;
}

/** Attribute codes the rules are read from, on the loan's security. */
export const AAL_ATTRIBUTES = ['AAL_FIRST_OUT_SHARE', 'AAL_FIRST_OUT_SPREAD_BPS', 'AAL_FIRST_OUT_FIXED_RATE', 'AAL_TRIGGER_DATE'] as const;

/** The rules on a security, or null when it has no first-out share on file. */
export function aalRulesOf(security: TermRecord | null | undefined): AalRules | null {
  if (!security) return null;
  const share = numberOf(security.attributes.AAL_FIRST_OUT_SHARE);
  if (share == null || share <= 0 || share >= 100) return null;
  const spread = numberOf(security.attributes.AAL_FIRST_OUT_SPREAD_BPS);
  const fixed = numberOf(security.attributes.AAL_FIRST_OUT_FIXED_RATE);
  const trigger = text(security.attributes.AAL_TRIGGER_DATE).slice(0, 10);
  return {
    firstOutShare: share / 100,
    firstOutSpread: spread == null ? null : spread / 10000,
    firstOutFixedRate: fixed == null ? null : fixed / 100,
    triggerDate: /^\d{4}-\d{2}-\d{2}$/.test(trigger) ? trigger : null,
    securityId: security.id,
  };
}

/** The piece a holder owns, from a list code or its words. */
export function aalPieceOf(raw: unknown): AalPiece | null {
  const value = text(raw).toUpperCase().replace(/[\s-]+/g, '_');
  if (['FIRST_OUT', 'FO', 'FIRST_OUT_PIECE', 'SENIOR'].includes(value)) return 'FIRST_OUT';
  if (['LAST_OUT', 'LO', 'LAST_OUT_PIECE', 'FLLO', 'FIRST_LIEN_LAST_OUT'].includes(value)) return 'LAST_OUT';
  return null;
}

export const PIECE_LABELS: Record<AalPiece, string> = { FIRST_OUT: 'first-out', LAST_OUT: 'last-out' };

const pct = (rate: number) => `${(rate * 100).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}%`;

/**
 * The rate leg a piece accrues on, from the loan's leg. The first-out takes its own spread (or fixed
 * rate) and no PIK; the last-out takes the residual spread and all the PIK. A fixed first-out under a
 * floating loan leaves the last-out a rate that moves with a multiple of the index, which one leg cannot
 * hold: the last-out then stays on the loan's leg and the note says so.
 */
export function pieceLeg(leg: RateLeg, rules: AalRules, piece: AalPiece): { leg: RateLeg; note: string } {
  const s = rules.firstOutShare;
  const rest = 1 - s;
  const share = `${pct(s)} first-out`;
  if (piece === 'FIRST_OUT') {
    if (rules.firstOutFixedRate != null) {
      return { leg: { ...leg, kind: 'FIXED', fixedRate: rules.firstOutFixedRate, index: null, spread: 0, adjustment: 0, floor: null, cap: null, pikRate: 0, pikElection: null, fixing: null }, note: `First-out of a ${share} split: fixed at ${pct(rules.firstOutFixedRate)}, no PIK.` };
    }
    if (rules.firstOutSpread == null) return { leg, note: `First-out of a ${share} split, but no first-out spread or rate is on file: accrues at the loan's rate.` };
    if (leg.kind === 'FIXED') return { leg, note: `First-out of a ${share} split with a spread, but the loan is fixed: accrues at the loan's rate.` };
    return { leg: { ...leg, spread: rules.firstOutSpread, pikRate: 0, pikElection: null }, note: `First-out of a ${share} split: the loan's index plus ${pct(rules.firstOutSpread)}, no PIK.` };
  }
  const pik = leg.pikRate / rest;
  if (rules.firstOutFixedRate != null) {
    if (leg.kind !== 'FIXED' || leg.fixedRate == null) return { leg, note: `Last-out of a ${share} split under a fixed first-out on a floating loan: the residual cannot be held as one rate, so it accrues at the loan's rate.` };
    const fixedRate = (leg.fixedRate - s * rules.firstOutFixedRate) / rest;
    return { leg: { ...leg, fixedRate, pikRate: pik }, note: `Last-out of a ${share} split: the residual, (${pct(leg.fixedRate)} - ${pct(s)} x ${pct(rules.firstOutFixedRate)}) / ${pct(rest)} = ${pct(fixedRate)}${pik ? `, with all the PIK (${pct(pik)})` : ''}.` };
  }
  if (rules.firstOutSpread == null) return { leg, note: `Last-out of a ${share} split, but no first-out spread or rate is on file: accrues at the loan's rate.` };
  if (leg.kind === 'FIXED') return { leg, note: `Last-out of a ${share} split with a first-out spread, but the loan is fixed: accrues at the loan's rate.` };
  const spread = (leg.spread - s * rules.firstOutSpread) / rest;
  return { leg: { ...leg, spread, pikRate: pik }, note: `Last-out of a ${share} split: the loan's index plus the residual spread, (${pct(leg.spread)} - ${pct(s)} x ${pct(rules.firstOutSpread)}) / ${pct(rest)} = ${pct(spread)}${pik ? `, with all the PIK (${pct(pik)})` : ''}.` };
}

/** How one principal amount is shared: pro rata to the balances, or first-out first from the trigger date. */
export function principalSplit(amount: number, date: string, balances: { firstOut: number; lastOut: number }, rules: AalRules): { firstOut: number; lastOut: number; method: 'PRO_RATA' | 'SEQUENTIAL' } {
  if (rules.triggerDate && date >= rules.triggerDate) {
    const firstOut = Math.min(amount, Math.max(0, balances.firstOut));
    return { firstOut, lastOut: amount - firstOut, method: 'SEQUENTIAL' };
  }
  const total = balances.firstOut + balances.lastOut;
  const share = total > 0 ? Math.max(0, balances.firstOut) / total : rules.firstOutShare;
  const firstOut = amount * share;
  return { firstOut, lastOut: amount - firstOut, method: 'PRO_RATA' };
}

const PRINCIPAL = new Set<FlowType>(['PRINCIPAL_SCHEDULED', 'PRINCIPAL_PREPAY', 'BALLOON']);
const EPSILON = 0.005;

export interface PieceProjections {
  firstOut: Projection;
  lastOut: Projection;
  /** Whether the pieces add up to the loan, flow type by flow type. */
  checks: ProjectionCheck[];
}

/** Split a loan's projection into its first-out and last-out pieces by the rules. */
export function distribute(whole: Projection, rules: AalRules): PieceProjections {
  const s = rules.firstOutShare;
  const notes: string[] = [];
  const foRateOf = (build: RateBuild) => (rules.firstOutFixedRate != null
    ? rules.firstOutFixedRate
    : (build.effectiveIndex ?? build.index ?? 0) + build.adjustment + (rules.firstOutSpread ?? build.spread));
  if (rules.firstOutFixedRate == null && rules.firstOutSpread == null) notes.push('No first-out spread or rate is on file: the first-out takes the loan\'s rate.');

  // Balances by piece. The last-out is the rest of the loan, so the pieces always add up to it.
  let foBalance = whole.terms.fundedAtStart * s;
  const pieces = { firstOut: { flows: [] as FlowLine[], slices: [] as AccrualSlice[] }, lastOut: { flows: [] as FlowLine[], slices: [] as AccrualSlice[] } };
  const byPeriod = new Map<number, { fo: number; lo: number; foPik: number; loPik: number; foWeight: number; loWeight: number; foFee: number }>();
  let shortfall = false;
  let sequential = false;

  // One timeline: flows that move the balance come before the slices that start on their day.
  const timeline: Array<{ date: string; order: number; flow?: FlowLine; slice?: AccrualSlice }> = [
    ...whole.flows.map((flow) => ({ date: flow.date, order: 0, flow })),
    ...whole.slices.map((slice) => ({ date: slice.start, order: 1, slice })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);

  for (const item of timeline) {
    if (item.slice) {
      const slice = item.slice;
      const period = whole.periods[slice.periodIndex];
      const fo = Math.min(foBalance, slice.balance);
      const lo = slice.balance - fo;
      const foRate = period ? foRateOf(period.rate) : 0;
      let foInterest = fo * foRate * slice.yearFraction;
      if (foInterest > slice.cashInterest + EPSILON) { shortfall = true; foInterest = slice.cashInterest; }
      const loInterest = slice.cashInterest - foInterest;
      const fee = slice.fee;
      pieces.firstOut.slices.push({ ...slice, balance: fo, undrawn: slice.undrawn * s, cashRate: foRate, pikRate: 0, feeRate: slice.feeRate, cashInterest: foInterest, fee: fee * s, pik: 0 });
      pieces.lastOut.slices.push({
        ...slice, balance: lo, undrawn: slice.undrawn * (1 - s),
        cashRate: lo > 0 && slice.yearFraction > 0 ? loInterest / (lo * slice.yearFraction) : 0,
        pikRate: lo > 0 && slice.yearFraction > 0 ? slice.pik / (lo * slice.yearFraction) : 0,
        cashInterest: loInterest, fee: fee * (1 - s), pik: slice.pik,
      });
      const sums = byPeriod.get(slice.periodIndex) || { fo: 0, lo: 0, foPik: 0, loPik: 0, foWeight: 0, loWeight: 0, foFee: 0 };
      sums.fo += foInterest;
      sums.lo += loInterest;
      sums.loPik += slice.pik;
      sums.foWeight += fo * slice.yearFraction;
      sums.loWeight += lo * slice.yearFraction;
      sums.foFee += fee * s;
      byPeriod.set(slice.periodIndex, sums);
      continue;
    }
    const flow = item.flow as FlowLine;
    const push = (foAmount: number, loAmount: number, foBal: number, loBal: number) => {
      pieces.firstOut.flows.push({ ...flow, amount: foAmount, balance: foBal, label: `${flow.label} (first-out)` });
      pieces.lastOut.flows.push({ ...flow, amount: loAmount, balance: loBal, label: `${flow.label} (last-out)` });
    };
    if (flow.type === 'FUNDING') {
      push(flow.amount * s, flow.amount * (1 - s), flow.balance * s, flow.balance * (1 - s));
    } else if (flow.type === 'DRAW') {
      // Draws come from the undrawn commitment, which is shared by commitment.
      foBalance += -flow.amount * s;
      push(flow.amount * s, flow.amount * (1 - s), foBalance, flow.balance - foBalance);
    } else if (flow.type === 'INTEREST_CASH') {
      // The period's interest, as its slices shared it. A grouped payment date carries each period's own flow.
      const sums = flow.periodIndex != null ? byPeriod.get(flow.periodIndex) : undefined;
      const fo = sums ? Math.min(sums.fo, flow.amount) : flow.amount * s;
      push(fo, flow.amount - fo, foBalance, Math.max(0, flow.balance - foBalance));
    } else if (flow.type === 'COMMITMENT_FEE') {
      push(flow.amount * s, flow.amount * (1 - s), foBalance, Math.max(0, flow.balance - foBalance));
    } else if (flow.type === 'INTEREST_PIK') {
      // PIK is the last-out's: it adds to the last-out's balance only.
      push(0, flow.amount, foBalance, Math.max(0, flow.balance - foBalance));
    } else if (PRINCIPAL.has(flow.type)) {
      const before = flow.balance + flow.amount;
      const split = principalSplit(flow.amount, flow.date, { firstOut: foBalance, lastOut: before - foBalance }, rules);
      if (split.method === 'SEQUENTIAL') sequential = true;
      foBalance -= split.firstOut;
      push(split.firstOut, split.lastOut, foBalance, flow.balance - foBalance);
    } else {
      push(flow.amount * s, flow.amount * (1 - s), foBalance, Math.max(0, flow.balance - foBalance));
    }
  }

  if (shortfall) notes.push('In some periods the borrower\'s cash interest does not cover the first-out\'s rate: the first-out takes all of it and the last-out none.');
  if (sequential) notes.push(`From ${rules.triggerDate}, the trigger date on file, principal is paid first-out first.`);
  else notes.push(rules.triggerDate ? `Principal is shared pro rata until ${rules.triggerDate}, the trigger date on file.` : 'Principal is shared pro rata to the balances: no trigger date is on file.');

  const piecePeriods = (piece: AalPiece): ProjectedPeriod[] => {
    const own = piece === 'FIRST_OUT' ? pieces.firstOut : pieces.lastOut;
    let balance = piece === 'FIRST_OUT' ? whole.terms.fundedAtStart * s : whole.terms.fundedAtStart * (1 - s);
    return whole.periods.map((period) => {
      const sums = byPeriod.get(period.index) || { fo: 0, lo: 0, foPik: 0, loPik: 0, foWeight: 0, loWeight: 0, foFee: 0 };
      const mine = own.flows.filter((flow) => flow.periodIndex === period.index);
      const opening = own.slices.find((slice) => slice.periodIndex === period.index)?.balance ?? balance;
      const principal = mine.filter((flow) => PRINCIPAL.has(flow.type)).reduce((sum, flow) => sum + flow.amount, 0);
      const drawn = mine.filter((flow) => flow.type === 'DRAW').reduce((sum, flow) => sum - flow.amount, 0);
      const pik = piece === 'FIRST_OUT' ? 0 : sums.loPik;
      balance = opening + drawn + (piece === 'FIRST_OUT' ? 0 : mine.filter((flow) => flow.type === 'INTEREST_PIK').reduce((sum, flow) => sum + flow.amount, 0)) - principal;
      const interest = piece === 'FIRST_OUT' ? sums.fo : sums.lo;
      const weight = piece === 'FIRST_OUT' ? sums.foWeight : sums.loWeight;
      const allIn = weight > 0 ? interest / weight : (piece === 'FIRST_OUT' ? foRateOf(period.rate) : period.rate.allIn);
      const index = period.rate.effectiveIndex ?? period.rate.index ?? 0;
      const rate: RateBuild = piece === 'FIRST_OUT' && rules.firstOutFixedRate != null
        ? { ...period.rate, kind: 'FIXED', index: null, effectiveIndex: null, spread: 0, fixed: allIn, allIn, pik: 0, stated: allIn }
        : { ...period.rate, spread: period.rate.kind === 'FLOATING' ? allIn - index - period.rate.adjustment : period.rate.spread, fixed: period.rate.kind === 'FIXED' ? allIn : period.rate.fixed, allIn, pik: weight > 0 ? pik / weight : 0, stated: allIn + (weight > 0 ? pik / weight : 0) };
      return {
        ...period, rate, opening, closing: balance, cashInterest: interest, pik,
        fee: piece === 'FIRST_OUT' ? sums.foFee : period.fee - sums.foFee, principal,
      };
    });
  };

  const make = (piece: AalPiece): Projection => {
    const share = piece === 'FIRST_OUT' ? s : 1 - s;
    const own = piece === 'FIRST_OUT' ? pieces.firstOut : pieces.lastOut;
    const lent = whole.terms.fundedAtStart * share - own.flows.filter((flow) => flow.type === 'DRAW').reduce((sum, flow) => sum + flow.amount, 0)
      + own.flows.filter((flow) => flow.type === 'INTEREST_PIK').reduce((sum, flow) => sum + flow.amount, 0);
    const repaid = own.flows.filter((flow) => PRINCIPAL.has(flow.type)).reduce((sum, flow) => sum + flow.amount, 0);
    return {
      terms: {
        ...whole.terms,
        instrumentId: `${whole.terms.instrumentId}:${piece}`,
        name: `${whole.terms.name} ${PIECE_LABELS[piece]}`,
        commitment: whole.terms.commitment * share,
        fundedAtStart: whole.terms.fundedAtStart * share,
      },
      periods: piecePeriods(piece),
      slices: own.slices,
      flows: own.flows,
      checks: [{
        name: 'Principal repaid equals principal lent',
        ok: Math.abs(lent - repaid) <= Math.max(EPSILON, lent * 1e-9),
        detail: `Lent ${lent.toFixed(2)} to the ${PIECE_LABELS[piece]}; repaid ${repaid.toFixed(2)}.`,
      }],
      assumptions: [...new Set([...whole.assumptions, `The ${PIECE_LABELS[piece]} piece of a ${pct(s)} first-out split under an agreement among lenders.`, ...notes])],
      inputHash: `${whole.inputHash}:${piece}`,
    };
  };

  const firstOut = make('FIRST_OUT');
  const lastOut = make('LAST_OUT');
  const checks: ProjectionCheck[] = [];
  for (const type of [...new Set(whole.flows.map((flow) => flow.type))]) {
    const total = whole.flows.filter((flow) => flow.type === type).reduce((sum, flow) => sum + flow.amount, 0);
    const split = [...firstOut.flows, ...lastOut.flows].filter((flow) => flow.type === type).reduce((sum, flow) => sum + flow.amount, 0);
    checks.push({ name: `Pieces add up to the loan: ${type.toLowerCase().replace(/_/g, ' ')}`, ok: Math.abs(total - split) <= EPSILON, detail: `Loan ${total.toFixed(2)}; first-out and last-out ${split.toFixed(2)}.` });
  }
  return { firstOut, lastOut, checks };
}
