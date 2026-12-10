/**
 * The one interpreter that shares an amount among a fund's owners (docs/FUND_ACCOUNTING.md,
 * section 5): the period's result by class of income, a capital call, a distribution, a fee.
 * Pure. Classes, keys, rates, excuses and tracking are data passed in; nothing here names one.
 *
 * Rules it keeps:
 *   - Specific items go first: a management fee is charged to the interests that bear it, at
 *     their own rates. A class with no fee simply has no fee line.
 *   - Classes of income are never netted before they are shared.
 *   - An item that belongs to one investment is shared only among the interests that take part
 *     in it (a tracking class holds only its investments; an excused interest is left out).
 *   - Exact: every share is in cents and the shares add to the amount, the odd cents going to
 *     the largest holders.
 */

export type AllocationKey = 'CAPITAL' | 'COMMITMENT' | 'UNITS' | 'STATED';
export const ALLOCATION_KEY_LABELS: Record<AllocationKey, string> = {
  CAPITAL: 'Capital, weighted for the days it was in', COMMITMENT: 'Commitment in force', UNITS: 'Units outstanding', STATED: 'A stated percentage',
};

const cents = (amount: number) => Math.round(amount * 100);

/** An amount shared by weight, in cents, adding to the amount exactly. Zero and negative weights take nothing. */
export function share(amount: number, weights: ReadonlyArray<{ id: string; weight: number }>): Map<string, number> {
  const out = new Map<string, number>(weights.map((row) => [row.id, 0]));
  const live = weights.filter((row) => row.weight > 0);
  const total = live.reduce((sum, row) => sum + row.weight, 0);
  const whole = cents(amount);
  if (!live.length || total <= 0 || whole === 0) return out;
  const sign = whole < 0 ? -1 : 1;
  const size = Math.abs(whole);
  let given = 0;
  const parts = live.map((row) => {
    const exact = (size * row.weight) / total;
    const floor = Math.floor(exact + 1e-9);
    given += floor;
    return { id: row.id, weight: row.weight, floor, rest: exact - floor };
  });
  // The cents left over go one each to the largest remainders, then the largest holders, then by id: the same answer every run.
  const order = [...parts].sort((a, b) => b.rest - a.rest || b.weight - a.weight || a.id.localeCompare(b.id));
  for (let i = 0; i < size - given; i += 1) order[i % order.length].floor += 1;
  for (const part of parts) out.set(part.id, (sign * part.floor) / 100);
  return out;
}

const dayNumber = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86_400_000;
/** Days from one day to another, both counted. */
export const daysInclusive = (from: string, to: string) => Math.max(0, dayNumber(to) - dayNumber(from) + 1);

/**
 * Capital weighted for the days it was in: opening capital for the whole period, each
 * contribution (positive) or distribution (negative) from its own day to the period's end.
 */
export function timeWeightedCapital(opening: number, flows: ReadonlyArray<{ date: string; amount: number }>, from: string, to: string): number {
  const days = daysInclusive(from, to);
  if (days === 0) return 0;
  let weighted = opening * days;
  for (const flow of flows) {
    if (flow.date < from || flow.date > to) continue;
    weighted += flow.amount * daysInclusive(flow.date, to);
  }
  return Math.max(0, weighted / days);
}

export interface FundClassTerms {
  id: string;
  name: string;
  /** How the class's interests share what the class takes. */
  key: AllocationKey;
  /** The yearly management fee rate as a fraction (0.02), or null when the class pays none. */
  feeRate: number | null;
  /** What the fee is charged on. */
  feeBase: 'COMMITMENT' | 'CAPITAL';
  /** The investments the class takes part in, or null for all of them (a tracking class names its own). */
  investments: string[] | null;
}

export interface FundInterest {
  id: string;
  owner: string;
  classId: string;
  commitment: number;
  /** Capital at the start of the period, and what moved it in the period. */
  openingCapital: number;
  capitalFlows?: Array<{ date: string; amount: number }>;
  units?: number;
  /** The stated share, for a class shared by STATED. */
  stated?: number;
  /** A side letter's fee rate, which outranks the class's. null means no fee for this interest. */
  feeRate?: number | null;
  /** Investments this interest is excused from. */
  excused?: string[];
}

export interface ResultItem {
  /** The class of income: the cause on the journal lines it adds up. */
  cause: string;
  /** Positive raises the owners' capital. */
  amount: number;
  /** The one investment it came from, when it has one. */
  investmentId?: string | null;
}

export interface AllocationInput {
  from: string;
  to: string;
  /** How the entity's result is shared between interests of every class that takes part. */
  entityKey: AllocationKey;
  classes: FundClassTerms[];
  interests: FundInterest[];
  items: ResultItem[];
  /** The days in the fee year (365 unless the terms say otherwise). */
  feeYearDays?: number;
}

export const MANAGEMENT_FEE_CAUSE = 'MANAGEMENT_FEE';

function weightOf(key: AllocationKey, interest: FundInterest, from: string, to: string): number {
  if (key === 'COMMITMENT') return Math.max(0, interest.commitment);
  if (key === 'UNITS') return Math.max(0, interest.units || 0);
  if (key === 'STATED') return Math.max(0, interest.stated || 0);
  return timeWeightedCapital(interest.openingCapital, interest.capitalFlows || [], from, to);
}

/**
 * A period's allocation to every interest: the management fee each bears, then each class of
 * income shared. Returns each interest's lines, and for every cause the proof that the shares add
 * to what was shared.
 */
export function allocatePeriod(input: AllocationInput) {
  const classOf = new Map(input.classes.map((row) => [row.id, row]));
  const problems: string[] = [];
  const lines = new Map<string, Array<{ cause: string; amount: number; investmentId: string | null; basis: string }>>(input.interests.map((row) => [row.id, []]));
  for (const interest of input.interests) if (!classOf.has(interest.classId)) problems.push(`Interest ${interest.id} is in class ${interest.classId}, which the fund does not have.`);
  const interests = input.interests.filter((row) => classOf.has(row.classId));
  const days = daysInclusive(input.from, input.to);
  const yearDays = input.feeYearDays || 365;

  // 1. Specific items: the management fee, to those who bear it, at their own rates.
  const fees: Array<{ interestId: string; base: number; rate: number; amount: number }> = [];
  for (const interest of interests) {
    const terms = classOf.get(interest.classId)!;
    const rate = interest.feeRate !== undefined ? interest.feeRate : terms.feeRate;
    if (!rate) continue;
    const base = terms.feeBase === 'COMMITMENT' ? interest.commitment : timeWeightedCapital(interest.openingCapital, interest.capitalFlows || [], input.from, input.to);
    const amount = Math.round(base * rate * (days / yearDays) * 100) / 100;
    if (amount === 0) continue;
    fees.push({ interestId: interest.id, base, rate, amount });
    lines.get(interest.id)!.push({ cause: MANAGEMENT_FEE_CAUSE, amount: -amount, investmentId: null, basis: `${(rate * 100).toFixed(4).replace(/\.?0+$/, '')}% a year on ${terms.feeBase === 'COMMITMENT' ? 'commitment' : 'capital'} for ${days} days` });
  }

  // 2. Each class of income, never netted, among the interests that take part in it.
  const proof: Array<{ cause: string; investmentId: string | null; amount: number; allocated: number; holders: number }> = [];
  for (const item of input.items) {
    const investment = item.investmentId || null;
    const takers = interests.filter((interest) => {
      const terms = classOf.get(interest.classId)!;
      if (!investment) return terms.investments === null;
      if (terms.investments !== null && !terms.investments.includes(investment)) return false;
      return !(interest.excused || []).includes(investment);
    });
    const shares = share(item.amount, takers.map((interest) => ({ id: interest.id, weight: weightOf(input.entityKey, interest, input.from, input.to) })));
    let allocated = 0;
    let holders = 0;
    for (const [id, amount] of shares) {
      if (amount === 0) continue;
      allocated += cents(amount);
      holders += 1;
      lines.get(id)!.push({ cause: item.cause, amount, investmentId: investment, basis: ALLOCATION_KEY_LABELS[input.entityKey] });
    }
    if (cents(item.amount) !== 0 && allocated !== cents(item.amount)) problems.push(`${item.cause}${investment ? ` on ${investment}` : ''}: nobody takes part, so ${item.amount.toFixed(2)} is not allocated.`);
    proof.push({ cause: item.cause, investmentId: investment, amount: item.amount, allocated: allocated / 100, holders });
  }

  const byInterest = input.interests.map((interest) => {
    const own = lines.get(interest.id) || [];
    const total = own.reduce((sum, line) => sum + cents(line.amount), 0) / 100;
    return { interestId: interest.id, owner: interest.owner, classId: interest.classId, className: classOf.get(interest.classId)?.name || interest.classId, lines: own, fee: -(own.find((line) => line.cause === MANAGEMENT_FEE_CAUSE)?.amount || 0), total };
  });
  const sum = (values: number[]) => values.reduce((total, value) => total + cents(value), 0) / 100;
  return {
    period: { from: input.from, to: input.to, days },
    interests: byInterest,
    fees,
    proof,
    totals: { result: sum(input.items.map((item) => item.amount)), allocated: sum(proof.map((row) => row.allocated)), fees: sum(fees.map((row) => row.amount)), toOwners: sum(byInterest.map((row) => row.total)) },
    /** True when every class of income is shared to the cent. */
    exact: proof.every((row) => cents(row.amount) === cents(row.allocated)),
    problems,
  };
}
export type PeriodAllocation = ReturnType<typeof allocatePeriod>;
