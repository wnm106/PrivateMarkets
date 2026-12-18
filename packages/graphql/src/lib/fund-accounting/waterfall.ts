/**
 * The one waterfall interpreter (docs/FUND_ACCOUNTING.md, section 8): an amount run through tiers
 * that are data. Pure. Three uses: a real distribution (the cash being paid), the period-end
 * carry accrual (a hypothetical liquidation at net assets) and the NAV pack's check of the
 * administrator's carry.
 *
 *   CAPITAL     to the owners until their unreturned capital is back.
 *   PREFERRED   to the owners until the preferred return outstanding is paid.
 *   CATCH_UP    shared with the carry receiver at the tier's share until the receiver holds the
 *               carry rate of everything paid above capital.
 *   SPLIT       what is left, shared at the tier's share; `upTo` ends the tier after that much has
 *               gone through it, so a further hurdle with its own split is one more tier.
 *
 * European (whole fund), run owner by owner: `waterfall-story.ts` gives each owner its own dated
 * flows and share and adds them up for the fund. Deal by deal, loss carry-forward and performance
 * fees on unit classes are not here yet.
 */
import { daysInclusive } from './allocate';

export type WaterfallTierKind = 'CAPITAL' | 'PREFERRED' | 'CATCH_UP' | 'SPLIT';
export interface WaterfallTierTerms {
  key: string; label: string; kind: WaterfallTierKind;
  /** The carry receiver's share of the tier, as a fraction. Nothing for CAPITAL and PREFERRED. */
  gpShare?: number;
  /** SPLIT only: the most that passes through this tier before the next one starts. */
  upTo?: number | null;
}
export interface WaterfallState {
  /** Capital not yet returned to the owners. */
  capital: number;
  /** Preferred return accrued and not yet paid. */
  preferred: number;
  /** The carry rate the catch-up runs to, as a fraction. */
  carryRate: number;
}
export interface WaterfallTierResult { key: string; label: string; total: number; gp: number; lp: number }

/** An amount through the tiers, in order. What no tier takes is returned as `left`. */
export function runWaterfall(amount: number, state: WaterfallState, tiers: ReadonlyArray<WaterfallTierTerms>) {
  let left = Math.max(0, amount);
  let preferredPaid = 0;
  const out: WaterfallTierResult[] = [];
  for (const tier of tiers) {
    const share = Math.min(1, Math.max(0, tier.gpShare || 0));
    let total = 0;
    let gp = 0;
    if (tier.kind === 'CAPITAL') total = Math.min(left, Math.max(0, state.capital));
    else if (tier.kind === 'PREFERRED') { total = Math.min(left, Math.max(0, state.preferred)); preferredPaid += total; }
    else if (tier.kind === 'CATCH_UP') {
      // Until the receiver holds the carry rate of all profit paid so far: X with share * X = carry * (preferred + X).
      const span = share > state.carryRate && state.carryRate > 0 ? (state.carryRate * preferredPaid) / (share - state.carryRate) : 0;
      total = Math.min(left, span);
      gp = total * share;
    } else {
      total = tier.upTo != null ? Math.min(left, Math.max(0, tier.upTo)) : left;
      gp = total * share;
    }
    left -= total;
    out.push({ key: tier.key, label: tier.label, total, gp, lp: total - gp });
  }
  const sum = (pick: (row: WaterfallTierResult) => number) => out.reduce((total, row) => total + pick(row), 0);
  return { tiers: out, gp: sum((row) => row.gp), lp: sum((row) => row.lp), left };
}

export interface CarryTerms {
  /** The carry receiver's share of profit, as a fraction (0.2). */
  carryRate: number;
  /** The preferred return a year, as a fraction (0.08), or 0 for none. */
  preferredRate: number;
  compounding: 'SIMPLE' | 'COMPOUND';
  /** The receiver's share of the catch-up tier (1 for a full catch-up, 0 for none). */
  catchUpShare: number;
  yearDays?: number;
}

/** The standard tiers for a set of terms: capital back, preferred return, catch-up, split. */
export function standardTiers(terms: Pick<CarryTerms, 'carryRate' | 'catchUpShare'>, options: { returnCapital?: boolean } = {}): WaterfallTierTerms[] {
  const percent = Math.round(terms.carryRate * 10000) / 100;
  return [
    ...(options.returnCapital === false ? [] : [{ key: 'capital', label: 'Return of contributed capital', kind: 'CAPITAL' as const }]),
    { key: 'pref', label: 'Preferred return', kind: 'PREFERRED' },
    { key: 'catchUp', label: 'GP catch-up', kind: 'CATCH_UP', gpShare: terms.catchUpShare },
    { key: 'split', label: `Carry split (${percent}% to the GP)`, kind: 'SPLIT', gpShare: terms.carryRate },
  ];
}

export interface DatedFlow {
  date: string; amount: number;
  /** A return of capital that pays no preferred return: what an investor close pays an earlier owner back when it rebalances contributions. The return accrued to that day stays owed. */
  capitalOnly?: boolean;
}
export interface PreferredStep {
  /** The flow's day, or the as-of day for the last step. */
  date: string;
  /** The flow that moved the owner's position on that day, or null for the as-of step. */
  flow: DatedFlow | null;
  /** Days since the step before and the preferred return accrued in them. */
  days: number; accrued: number;
  /** Of a distribution: what paid the preferred return and what returned capital. */
  toPreferred: number; toCapital: number;
  /** The position after the step. */
  capital: number; preferred: number;
}

/**
 * The owner's position step by step from its dated flows: each flow's accrual since the one before,
 * how a distribution was applied, and the capital and preferred return outstanding after it. The
 * last step is the as-of day. One interpreter: `preferredPosition` is its last step.
 */
export function preferredLedger(flows: ReadonlyArray<DatedFlow>, terms: Pick<CarryTerms, 'preferredRate' | 'compounding' | 'yearDays'>, asOf: string): { steps: PreferredStep[]; capital: number; preferred: number; accrued: number } {
  const yearDays = terms.yearDays || 365;
  const ordered = flows.filter((flow) => flow.date <= asOf && flow.amount !== 0).sort((a, b) => a.date.localeCompare(b.date));
  let capital = 0;
  let preferred = 0;
  let accruedTotal = 0;
  let day: string | null = null;
  const steps: PreferredStep[] = [];
  const accrue = (to: string) => {
    let days = 0;
    let gained = 0;
    if (day && to > day && terms.preferredRate > 0) {
      days = daysInclusive(day, to) - 1;
      const base = terms.compounding === 'COMPOUND' ? capital + preferred : capital;
      const add = terms.compounding === 'COMPOUND' ? base * (Math.pow(1 + terms.preferredRate, days / yearDays) - 1) : base * terms.preferredRate * (days / yearDays);
      gained = Math.max(0, add);
      preferred += gained;
      accruedTotal += gained;
    } else if (day && to > day) days = daysInclusive(day, to) - 1;
    day = to;
    return { days, gained };
  };
  for (const flow of ordered) {
    const gone = accrue(flow.date);
    let toPreferred = 0;
    let toCapital = 0;
    if (flow.amount > 0) capital += flow.amount;
    else {
      let paid = -flow.amount;
      toPreferred = flow.capitalOnly ? 0 : Math.min(paid, preferred);
      preferred -= toPreferred;
      paid -= toPreferred;
      toCapital = Math.min(paid, capital);
      capital = Math.max(0, capital - paid);
    }
    steps.push({ date: flow.date, flow, days: gone.days, accrued: gone.gained, toPreferred, toCapital, capital, preferred });
  }
  const last = accrue(asOf);
  steps.push({ date: asOf, flow: null, days: last.days, accrued: last.gained, toPreferred: 0, toCapital: 0, capital, preferred });
  const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
  return { steps, capital: round(capital), preferred: round(preferred), accrued: round(accruedTotal) };
}

/**
 * The owners' position to a day from their dated flows (a contribution positive, a distribution
 * negative): capital not yet returned, and the preferred return accrued and unpaid. Distributions
 * pay the preferred return first, then return capital, each on its own day.
 */
export function preferredPosition(flows: ReadonlyArray<DatedFlow>, terms: Pick<CarryTerms, 'preferredRate' | 'compounding' | 'yearDays'>, asOf: string) {
  const { capital, preferred, accrued } = preferredLedger(flows, terms, asOf);
  return { capital, preferred, accrued };
}

/**
 * The carry accrued at a day: what the carry receiver would get if the fund paid out its net assets
 * today, less the carry already paid. A negative figure is carry paid that would have to come back.
 */
export function carryAccrual(input: { netAssets: number; flows: ReadonlyArray<{ date: string; amount: number }>; terms: CarryTerms; asOf: string; carryPaid?: number }) {
  const position = preferredPosition(input.flows, input.terms, input.asOf);
  const run = runWaterfall(input.netAssets, { capital: position.capital, preferred: position.preferred, carryRate: input.terms.carryRate }, standardTiers(input.terms));
  const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
  const earned = round(run.gp);
  const paid = round(input.carryPaid || 0);
  return {
    asOf: input.asOf, netAssets: input.netAssets, unreturnedCapital: position.capital, preferredOutstanding: position.preferred,
    tiers: run.tiers.map((tier) => ({ ...tier, total: round(tier.total), gp: round(tier.gp), lp: round(tier.lp) })),
    earned, paid, accrued: round(earned - paid), clawback: earned < paid ? round(paid - earned) : 0,
    toOwners: round(run.lp),
  };
}
export type CarryAccrual = ReturnType<typeof carryAccrual>;
