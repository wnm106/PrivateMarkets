/**
 * What the funds' own records say will move cash over the next twelve months, for the Operations hub's
 * Cash ladder: each position's interest, undrawn fees, amortization and repayment at maturity; each
 * credit facility's interest, unused fees and repayment at maturity; and each fund's management fee
 * and expenses.
 *
 * Nothing here is a second way of working out interest or fees. A position or facility is projected by
 * the cashflow engine (resolveTerms, then projectInstrument: docs/CASHFLOW_ENGINE.md), as income-check
 * accrues a fund's positions; a management fee is split by nav-pack's feeSegments, as the NAV pack
 * checks the administrator's fee.
 *
 *   positions   the position is the instrument: its par is the face and its coupon the pricing label,
 *               with the security's terms and interest contracts where they are on file. It accrues from
 *               the start of the current quarter on today's par. Its unfunded commitment is a second,
 *               unfunded part that earns only its commitment fee. A non-accrual position is left out.
 *   facilities  the drawn balance is one part (interest at the benchmark plus the spread, repaid at the
 *               facility's maturity); the undrawn commitment is another (the unused fee).
 *   index       a forward curve when one is loaded; otherwise the level the positions' printed coupons
 *               imply for that index (all-in less spread, the median), stated as an assumption.
 *   fees        the management fee rate on its basis (commitments unless the fund says otherwise), charged
 *               at each quarter end, stepping down where the fund's terms say; expenses at the fund's
 *               expense ratio on NAV, in equal quarters.
 *
 * Pure: the store reads the records.
 */

import { curveIndexOf, projectInstrument, resolveTerms, type Curve, type MarketData, type TermRecord } from './cashflow-engine';
import { impliedIndexes } from './income-check';
import { feeSegments } from './nav-pack';

/** What a projected amount is: a receipt from a position, a cost of a facility, or a cost of the fund. */
export type ProjectedKind =
  | 'INTEREST' | 'FEE_INCOME' | 'AMORTIZATION' | 'MATURITY' | 'PREPAYMENT'
  | 'FACILITY_INTEREST' | 'FACILITY_FEE' | 'FACILITY_MATURITY'
  | 'MANAGEMENT_FEE' | 'FUND_EXPENSES';

export interface ProjectedFlow {
  fundId: string;
  /** The position, facility or fund it comes from. */
  sourceId: string;
  date: string;
  kind: ProjectedKind;
  /** Signed: a receipt is positive, a cost negative. */
  amount: number;
  /** What it accrued on or repaid: par, the drawn or undrawn balance, or the fee basis. */
  balance: number;
  /** The annual rate it accrued at (all-in coupon, unused fee, fee rate), or null for principal. */
  rate: number | null;
  /** The share of a year it accrued over, or null for principal. */
  years: number | null;
}

export interface OperationsProjection {
  /** The last day projected. */
  horizonEnd: string;
  flows: ProjectedFlow[];
  /** Funds with at least one position projected: their quarterly forecast's interest and repayments are then not used. */
  projectedFunds: string[];
  /** Funds with a management fee or expenses projected: their quarterly forecast's fees are then not used. */
  feeFunds: string[];
  positions: { projected: number; projectedPar: number; skipped: Array<{ id: string; fundId: string; par: number; reason: string }> };
  /** The index level held flat for each index with no curve, and how many coupons it was implied from. */
  indexes: Array<{ index: string; rate: number; from: number }>;
  assumptions: string[];
  gaps: {
    /** Funds with no parent (they charge the fee) and no management fee rate. */
    noFeeRate: string[];
    /** Funds with no parent and no expense ratio. */
    noExpenseRatio: string[];
    /** Facilities with a balance or commitment and no spread. */
    noFacilitySpread: string[];
  };
}

export interface ProjectionFund {
  id: string; parentId: string | null; nav: number | null; commitments: number | null;
  feeRatePct: number | null; feeBasis: string | null; feeStepDownDate: string | null; feeStepDownRatePct: number | null; feeStepDownBasis: string | null;
  expensePct: number | null;
}
export interface ProjectionPosition {
  id: string; fundId: string; securityId: string | null; par: number | null; unfunded: number | null; cost: number | null;
  coupon: string | null; maturity: string; nonAccrual: boolean;
}
export interface ProjectionFacility {
  id: string; fundId: string | null; commitment: number; drawn: number; benchmark: string; spreadBps: number | null; unusedFeeBps: number | null; maturity: string;
}
export interface ProjectionInput {
  asOf: string;
  horizonEnd: string;
  funds: ProjectionFund[];
  positions: ProjectionPosition[];
  facilities: ProjectionFacility[];
  securities: Map<string, TermRecord>;
  contracts: Map<string, TermRecord[]>;
  curves: Curve[];
}

const DAY = 86_400_000;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const quarterStart = (day: string) => `${day.slice(0, 4)}-${String(Math.floor((Number(day.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;
const quarterEndOf = (day: string) => {
  const start = quarterStart(day);
  const y = Number(start.slice(0, 4)); const m = Number(start.slice(5, 7)) + 2;
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** Twelve months of cash from the records, as the Cash ladder reads it. */
export function projectOperations(input: ProjectionInput): OperationsProjection {
  const { asOf, horizonEnd } = input;
  const start = quarterStart(asOf);
  const flows: ProjectedFlow[] = [];
  const assumptions = new Set<string>();
  const implied = impliedIndexes(input.positions.map((p) => p.coupon));
  const usedIndexes = new Set<string>();
  const marketFor = (index: string | null): MarketData => {
    const family = curveIndexOf(index);
    const level = family ? implied.get(family) : undefined;
    if (family && level && !input.curves.some((curve) => curveIndexOf(curve.index) === family)) usedIndexes.add(family);
    return {
      curves: input.curves,
      flat: level ? { rate: level.rate, source: { level: 'DEFAULT', entityId: null, domainCode: null, attributeCode: null, label: `${family} implied by the positions' coupons`, raw: `${(level.rate * 100).toFixed(2)}%` } } : null,
    };
  };
  const within = (date: string) => date >= asOf && date <= horizonEnd;
  /** A fee on an undrawn amount: the engine carries the funded balance (none), so say what it accrued on and at what rate. */
  const feeRate = (amount: number, size: number, years: number | null) => (years ? amount / (size * years) : null);

  /** One part of an instrument, projected, with its cash flows in the window. */
  const project = (part: { id: string; name: string; size: number; pricing: string | null; unfunded?: boolean; feePct?: number | null; security: TermRecord | null; contracts: TermRecord[] }) => {
    const { terms } = resolveTerms({
      instrumentId: part.id, name: part.name, startDate: start,
      tranche: {
        id: part.id, name: part.name,
        attributes: {
          TRANCHE_SIZE: String(part.size),
          ...(part.pricing ? { TRANCHE_PRICING: part.pricing } : {}),
          ...(part.unfunded ? { TRANCHE_IS_UNFUNDED: 'true' } : {}),
          ...(part.feePct != null ? { TRANCHE_COMMITMENT_FEE_PCT: String(part.feePct) } : {}),
        },
      },
      security: part.security, contracts: part.contracts, schedule: [], deal: null,
    });
    if (!terms) return null;
    const leg = terms.rateTerms[0]?.leg;
    const projection = projectInstrument(terms, marketFor(leg?.index ?? null));
    // Maturity and holiday notes are per loan; the held-flat index is listed once, under indexes.
    for (const text of projection.assumptions) if (!/maturity|holiday|no forward curve/i.test(text)) assumptions.add(text);
    return projection.flows.filter((line) => line.cash && within(line.date));
  };

  // Positions.
  const projectedFunds = new Set<string>();
  const skipped: OperationsProjection['positions']['skipped'] = [];
  let projected = 0; let projectedPar = 0;
  for (const p of input.positions) {
    const par = p.par ?? 0;
    const unfunded = p.unfunded ?? 0;
    const skip = (reason: string) => skipped.push({ id: p.id, fundId: p.fundId, par, reason });
    if (!p.fundId) continue;
    // Repaid in full, or never funded: nothing left to project, and nothing missing.
    if (par <= 0 && unfunded <= 0) continue;
    if (p.nonAccrual) { skip('Non-accrual: no receipts assumed'); continue; }
    if (p.maturity && p.maturity < asOf) { skip('Past its maturity date and still on the book'); continue; }
    const loaded = p.securityId ? input.securities.get(p.securityId) ?? null : null;
    const contracts = p.securityId ? input.contracts.get(p.securityId) ?? [] : [];
    if (!p.coupon && !loaded && !contracts.length) { skip('No coupon or terms on file'); continue; }
    const security: TermRecord = {
      id: p.securityId ?? p.id, name: null,
      attributes: { ...(loaded?.attributes ?? {}), ...(p.maturity && !loaded?.attributes.MATURITY_DATE ? { MATURITY_DATE: p.maturity } : {}) },
    };
    let any = false;
    if (par > 0) {
      const lines = project({ id: p.id, name: p.id, size: par, pricing: p.coupon, security, contracts });
      if (!lines) { skip('Its terms could not be read'); continue; }
      any = true;
      for (const line of lines) {
        const kind: ProjectedKind | null = line.type === 'INTEREST_CASH' ? 'INTEREST' : line.type === 'PRINCIPAL_SCHEDULED' ? 'AMORTIZATION'
          : line.type === 'BALLOON' ? 'MATURITY' : line.type === 'PRINCIPAL_PREPAY' ? 'PREPAYMENT' : line.type === 'COMMITMENT_FEE' ? 'FEE_INCOME' : null;
        if (!kind || !line.amount) continue;
        flows.push({ fundId: p.fundId, sourceId: p.id, date: line.date, kind, amount: line.amount, balance: line.balance, rate: line.rate?.allIn ?? null, years: line.yearFraction });
      }
    }
    if (unfunded > 0) {
      const lines = project({ id: `${p.id}:unfunded`, name: p.id, size: unfunded, pricing: p.coupon, unfunded: true, security, contracts }) ?? [];
      any = true;
      for (const line of lines) {
        if (line.type !== 'COMMITMENT_FEE' || !line.amount) continue;
        flows.push({ fundId: p.fundId, sourceId: p.id, date: line.date, kind: 'FEE_INCOME', amount: line.amount, balance: unfunded, rate: feeRate(line.amount, unfunded, line.yearFraction), years: line.yearFraction });
      }
    }
    if (any) { projected += 1; projectedPar += par; projectedFunds.add(p.fundId); }
  }

  // Credit facilities: the fund pays interest on what it has drawn and the unused fee on the rest.
  const noFacilitySpread: string[] = [];
  for (const f of input.facilities) {
    if (!f.fundId || (f.drawn <= 0 && f.commitment <= f.drawn)) continue;
    if (f.spreadBps == null) { noFacilitySpread.push(f.id); continue; }
    const benchmark = f.benchmark || 'SOFR';
    if (!f.benchmark) assumptions.add('A facility with no benchmark on file is priced off SOFR.');
    const pricing = `${benchmark} + ${(f.spreadBps / 100).toFixed(2)}%`;
    const security: TermRecord = { id: f.id, name: null, attributes: f.maturity ? { MATURITY_DATE: f.maturity } : {} };
    if (f.drawn > 0) {
      for (const line of project({ id: `${f.id}:drawn`, name: f.id, size: f.drawn, pricing, security, contracts: [] }) ?? []) {
        const kind: ProjectedKind | null = line.type === 'INTEREST_CASH' ? 'FACILITY_INTEREST' : line.type === 'BALLOON' || line.type === 'PRINCIPAL_SCHEDULED' ? 'FACILITY_MATURITY' : null;
        if (!kind || !line.amount) continue;
        flows.push({ fundId: f.fundId, sourceId: f.id, date: line.date, kind, amount: -line.amount, balance: line.balance, rate: line.rate?.allIn ?? null, years: line.yearFraction });
      }
    }
    const undrawn = f.commitment - f.drawn;
    if (undrawn > 0 && (f.unusedFeeBps ?? 0) > 0) {
      for (const line of project({ id: `${f.id}:undrawn`, name: f.id, size: undrawn, pricing, unfunded: true, feePct: f.unusedFeeBps! / 100, security, contracts: [] }) ?? []) {
        if (line.type !== 'COMMITMENT_FEE' || !line.amount) continue;
        flows.push({ fundId: f.fundId, sourceId: f.id, date: line.date, kind: 'FACILITY_FEE', amount: -line.amount, balance: undrawn, rate: f.unusedFeeBps! / 10_000, years: line.yearFraction });
      }
    }
  }
  if (input.facilities.some((f) => f.fundId && f.drawn > 0)) assumptions.add('Facility interest is on the drawn balance at the As Of date; draws and repayments in the ladder do not change it.');

  // Management fees and fund expenses, at each quarter end in the window.
  const feeFunds = new Set<string>();
  const noFeeRate: string[] = [];
  const noExpenseRatio: string[] = [];
  const quarterEnds: string[] = [];
  for (let q = quarterEndOf(asOf); q <= horizonEnd; q = quarterEndOf(addDays(q, 1))) quarterEnds.push(q);
  const costOf = new Map<string, number>();
  for (const p of input.positions) costOf.set(p.fundId, (costOf.get(p.fundId) ?? 0) + (p.cost ?? 0));
  for (const fund of input.funds) {
    if (fund.parentId) continue;
    if (fund.feeRatePct == null) noFeeRate.push(fund.id);
    if (fund.expensePct == null) noExpenseRatio.push(fund.id);
    const baseOf = (basis: string): number | null => {
      const b = basis.toUpperCase();
      if (b === 'NET_ASSETS') return fund.nav;
      if (b === 'TOTAL_ASSETS') return fund.nav;
      if (b === 'INVESTED_CAPITAL') return costOf.get(fund.id) || null;
      return fund.commitments;
    };
    for (const q of quarterEnds) {
      const previous = addDays(quarterStart(q), -1);
      if (fund.feeRatePct != null) {
        const segments = feeSegments({
          ratePct: fund.feeRatePct, basis: fund.feeBasis || 'COMMITMENTS', stepDownDate: fund.feeStepDownDate,
          stepDownRatePct: fund.feeStepDownRatePct, stepDownBasis: fund.feeStepDownBasis,
        }, previous, q, 3);
        const parts = segments.map((s) => ({ base: baseOf(s.basis), rate: (s.ratePct ?? 0) / 100, share: s.share }));
        if (parts.every((s) => s.base != null)) {
          const amount = parts.reduce((sum, s) => sum + s.base! * s.rate * s.share, 0);
          if (amount) {
            feeFunds.add(fund.id);
            flows.push({ fundId: fund.id, sourceId: fund.id, date: q, kind: 'MANAGEMENT_FEE', amount: -amount, balance: parts[parts.length - 1].base!, rate: parts[parts.length - 1].rate, years: 0.25 });
          }
        }
      }
      if (fund.expensePct != null && fund.nav) {
        const amount = fund.nav * (fund.expensePct / 100) * 0.25;
        if (amount) {
          feeFunds.add(fund.id);
          flows.push({ fundId: fund.id, sourceId: fund.id, date: q, kind: 'FUND_EXPENSES', amount: -amount, balance: fund.nav, rate: fund.expensePct / 100, years: 0.25 });
        }
      }
    }
  }
  if (input.funds.some((f) => !f.parentId && f.feeRatePct != null)) assumptions.add('Management fees are charged at each quarter end on today’s basis (commitments unless the fund says otherwise; total assets read as NAV).');
  if (input.funds.some((f) => !f.parentId && f.expensePct != null)) assumptions.add('Fund expenses are a year’s expense ratio on today’s NAV, in equal quarters.');
  if (projected) assumptions.add('Each position accrues from the start of the current quarter on today’s par and is paid on its contract’s dates (quarterly when none are on file).');

  return {
    horizonEnd,
    // Cents, and rates and year fractions to six places: the book carries a few thousand of these.
    flows: flows.sort((a, b) => a.date.localeCompare(b.date)).map((f) => ({
      ...f, amount: Math.round(f.amount * 100) / 100, balance: Math.round(f.balance * 100) / 100,
      rate: f.rate == null ? null : Math.round(f.rate * 1e6) / 1e6, years: f.years == null ? null : Math.round(f.years * 1e6) / 1e6,
    })),
    projectedFunds: [...projectedFunds],
    feeFunds: [...feeFunds],
    positions: { projected, projectedPar, skipped },
    indexes: [...usedIndexes].map((index) => ({ index, rate: implied.get(index)!.rate, from: implied.get(index)!.from })),
    assumptions: [...assumptions],
    gaps: { noFeeRate, noExpenseRatio, noFacilitySpread },
  };
}
