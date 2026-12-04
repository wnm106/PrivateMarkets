/**
 * Pro-forma capacity for one security.
 *
 * Capacity is the largest additional par of that security such that every rule
 * the purchase worsens still meets its limit. Rules the security does not move,
 * and rules it improves, stay out of the minimum. Null capacity means no rule
 * puts a ceiling on the buy. Zero means a rule already blocks it.
 *
 * The algebra is closed form. A ratio (n + a x) / (d + b x) and a par-weighted
 * average both solve in one step from a baseline and two probes. Rank bands,
 * exception baskets, and excess haircuts are piecewise, so the caller checks
 * the closed form against a full proforma and searches down when a larger size
 * would breach a piece the unit probes did not enter.
 *
 * The same formulas are what `investmentCapacity` runs after
 * `compliance.proforma_snapshot`. Keep the two in step: the snapshot returns
 * the numerators, and this module turns them into par.
 */

export type CapacityImpact = 'worsens' | 'improves' | 'neutral' | 'blocks' | 'unbounded' | 'no_data';
export type CapacityShape = 'ratio' | 'sum' | 'wavg' | 'none';
export type LimitKind = 'HARD' | 'SOFT';

const EPS = 1e-8;

export interface CapacityObservation {
  direction: 'MAX' | 'MIN';
  /** Limit in the rule's displayed unit (percent points, rating factor, par). */
  limit: number | null;
  resultUnit?: string | null;
  shape?: 'auto' | CapacityShape;
  /** The security's own metric for a par-weighted average. Null when the rule is not one. */
  securityMetric?: number | null;
  probePar: number;
  baseNum: number | null;
  baseDen: number | null;
  baseValue: number | null;
  baseStatus: string | null;
  probeNum: number | null;
  probeDen: number | null;
  probeValue: number | null;
  probeStatus: string | null;
  /** Per unit of par added to the numerator. */
  numeratorSlope?: number | null;
  /** Per unit of par added to the denominator. */
  denominatorSlope?: number | null;
  limitKind?: LimitKind;
}

export interface CapacityLineResult {
  impact: CapacityImpact;
  capacityPar: number | null;
  nativeHeadroom: number | null;
  shape: CapacityShape;
}

export interface SnapshotRow {
  ruleCode: string;
  ruleName: string;
  groupByValue: string | null;
  limitDirection: 'MAX' | 'MIN' | null;
  numeratorValue: number | null;
  denominatorValue: number | null;
  computedValue: number | null;
  softLimitValue: number | null;
  hardLimitValue: number | null;
  status: string | null;
  resultUnit: string | null;
  errorMessage?: string | null;
}

export interface CapacityLine {
  ruleCode: string;
  ruleName: string;
  groupByValue: string | null;
  limitDirection: 'MAX' | 'MIN' | null;
  impact: CapacityImpact;
  baselineValue: number | null;
  limitValue: number | null;
  nativeHeadroom: number | null;
  capacityPar: number | null;
  binding: boolean;
  /**
   * The rule's figures on the booked book, as the evaluator returned them, so a reader can
   * show the figure with an amount added (numerator + amount, over denominator + amount
   * when denominatorSlope is above 0). Null when the evaluator gave none.
   */
  baseNumerator?: number | null;
  baseDenominator?: number | null;
  denominatorSlope?: number | null;
  hardLimitValue?: number | null;
  softLimitValue?: number | null;
  resultUnit?: string | null;
}

export interface CapacityQuote {
  /** Additional par of the security. Null means no constraining rule. */
  capacityPar: number | null;
  bindingRuleCode: string | null;
  bindingGroup: string | null;
  lines: CapacityLine[];
}

export interface ProformaLegInput {
  securityId?: string | null;
  securityCode?: string | null;
  par: number;
  attributes?: Record<string, unknown> | null;
}

export interface NormalizedProformaLeg {
  security_id: string | null;
  security_code: string | null;
  par: number;
  attributes: Record<string, string> | null;
}

export function rowKey(ruleCode: string, groupByValue: string | null | undefined): string {
  return `${ruleCode}::${groupByValue ?? ''}`;
}

export function failsLimit(status: string | null | undefined, kind: LimitKind): boolean {
  if (kind === 'SOFT') return status === 'SOFT_BREACH' || status === 'HARD_BREACH';
  return status === 'HARD_BREACH';
}

function finite(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
}

export function nativeHeadroom(value: number | null, limit: number | null, direction: 'MAX' | 'MIN'): number | null {
  if (!finite(value) || !finite(limit)) return null;
  return direction === 'MIN' ? value - limit : limit - value;
}

function line(impact: CapacityImpact, capacityPar: number | null, headroom: number | null, shape: CapacityShape): CapacityLineResult {
  return { impact, capacityPar, nativeHeadroom: headroom, shape };
}

function alreadyThrough(obs: CapacityObservation, limit: number): boolean {
  const kind = obs.limitKind ?? 'HARD';
  if (failsLimit(obs.baseStatus, kind)) return true;
  if (!finite(obs.baseValue)) return false;
  return obs.direction === 'MIN' ? obs.baseValue < limit - EPS : obs.baseValue > limit + EPS;
}

function scaledLimit(limit: number, resultUnit: string | null | undefined, hasDenominator: boolean): number {
  if (hasDenominator && resultUnit === 'PERCENTAGE') return limit / 100;
  return limit;
}

function solveRatio(obs: CapacityObservation, a: number, b: number, headroom: number | null, limit: number): CapacityLineResult {
  const n = obs.baseNum ?? 0;
  const d = obs.baseDen;
  if (!finite(d) || Math.abs(d) <= EPS) {
    if (Math.abs(b) > EPS) {
      const own = a / b;
      const L = scaledLimit(limit, obs.resultUnit, true);
      const worse = obs.direction === 'MIN' ? own < L - EPS : own > L + EPS;
      return worse
        ? line('worsens', 0, headroom, 'ratio')
        : line('unbounded', null, headroom, 'ratio');
    }
    return line('no_data', null, headroom, 'ratio');
  }

  const L = scaledLimit(limit, obs.resultUnit, true);
  const marginal = a * d - b * n;
  const worsens = obs.direction === 'MIN' ? marginal < -EPS : marginal > EPS;
  const improves = obs.direction === 'MIN' ? marginal > EPS : marginal < -EPS;
  if (improves) return line('improves', null, headroom, 'ratio');
  if (!worsens) return line('neutral', null, headroom, 'ratio');
  if (alreadyThrough(obs, limit)) return line('worsens', 0, headroom, 'ratio');

  const slope = a - L * b;
  const bounds = obs.direction === 'MIN' ? slope < -EPS : slope > EPS;
  if (!bounds) return line('unbounded', null, headroom, 'ratio');
  const capacity = (L * d - n) / slope;
  if (!Number.isFinite(capacity) || capacity <= EPS) return line('worsens', 0, headroom, 'ratio');
  return line('worsens', capacity, headroom, 'ratio');
}

function solveSum(obs: CapacityObservation, a: number, headroom: number | null, limit: number): CapacityLineResult {
  const level = finite(obs.baseValue) ? obs.baseValue : (obs.baseNum ?? 0);
  const worsens = obs.direction === 'MIN' ? a < -EPS : a > EPS;
  const improves = obs.direction === 'MIN' ? a > EPS : a < -EPS;
  if (improves) return line('improves', null, headroom, 'sum');
  if (!worsens) return line('neutral', null, headroom, 'sum');
  if (alreadyThrough(obs, limit)) return line('worsens', 0, headroom, 'sum');
  const capacity = (limit - level) / a;
  if (!Number.isFinite(capacity) || capacity <= EPS) return line('worsens', 0, headroom, 'sum');
  return line('worsens', capacity, headroom, 'sum');
}

function solveWavg(obs: CapacityObservation, headroom: number | null, limit: number): CapacityLineResult {
  const metric = obs.securityMetric;
  if (!finite(metric)) return line('no_data', null, headroom, 'wavg');
  const current = obs.baseValue;
  const probed = obs.probeValue;
  // A security the weighted set filters out does not move the average.
  if (finite(current) && finite(probed) && close(probed, current)) {
    return line('neutral', null, headroom, 'wavg');
  }
  if (!finite(current)) {
    const worse = obs.direction === 'MIN' ? metric < limit - EPS : metric > limit + EPS;
    return worse ? line('worsens', 0, headroom, 'wavg') : line('unbounded', null, headroom, 'wavg');
  }

  const worsens = obs.direction === 'MIN' ? metric < current - EPS : metric > current + EPS;
  const improves = obs.direction === 'MIN' ? metric > current + EPS : metric < current - EPS;
  if (improves) return line('improves', null, headroom, 'wavg');
  if (!worsens) return line('neutral', null, headroom, 'wavg');
  if (alreadyThrough(obs, limit)) return line('worsens', 0, headroom, 'wavg');

  const inside = obs.direction === 'MIN' ? metric >= limit - EPS : metric <= limit + EPS;
  if (inside) return line('unbounded', null, headroom, 'wavg');

  if (!finite(probed)) return line('no_data', null, headroom, 'wavg');
  const weight = obs.probePar * (metric - probed) / (probed - current);
  if (!Number.isFinite(weight) || weight <= EPS) return line('no_data', null, headroom, 'wavg');
  const capacity = weight * (limit - current) / (metric - limit);
  if (!Number.isFinite(capacity) || capacity <= EPS) return line('worsens', 0, headroom, 'wavg');
  return line('worsens', capacity, headroom, 'wavg');
}

/**
 * Room, in par, for one rule given the book's level and how one par of the
 * security moves the numerator and the denominator.
 */
export function solveCapacityLine(obs: CapacityObservation): CapacityLineResult {
  const limit = obs.limit;
  const headroom = nativeHeadroom(obs.baseValue, limit, obs.direction);
  if (!finite(limit)) return line('no_data', null, headroom, 'none');
  if (!finite(obs.probePar) || obs.probePar === 0) return line('no_data', null, headroom, 'none');

  const baseNum = obs.baseNum ?? 0;
  const probeNum = obs.probeNum ?? baseNum;
  const a = finite(obs.numeratorSlope) ? obs.numeratorSlope : (probeNum - baseNum) / obs.probePar;
  const baseDen = obs.baseDen;
  const probeDen = obs.probeDen;
  const b = finite(obs.denominatorSlope)
    ? obs.denominatorSlope
    : (baseDen == null && probeDen == null ? 0 : ((probeDen ?? 0) - (baseDen ?? 0)) / obs.probePar);

  const valueMoved = finite(obs.baseValue) && finite(obs.probeValue)
    ? Math.abs(obs.probeValue - obs.baseValue) > EPS * Math.max(1, Math.abs(obs.baseValue))
    : obs.baseValue !== obs.probeValue;
  const entered = Math.abs(a) > EPS || Math.abs(b) > EPS || valueMoved;

  if (!entered) {
    const kind = obs.limitKind ?? 'HARD';
    if (failsLimit(obs.probeStatus, kind) && !failsLimit(obs.baseStatus, kind)) {
      return line('blocks', 0, headroom, 'none');
    }
    return line('neutral', null, headroom, 'none');
  }

  const shape = obs.shape && obs.shape !== 'auto'
    ? obs.shape
    : (obs.baseDen == null && obs.probeDen == null
      ? (finite(obs.securityMetric) ? 'wavg' : 'sum')
      : 'ratio');

  if (shape === 'wavg') return solveWavg(obs, headroom, limit);
  if (shape === 'sum') return solveSum(obs, a, headroom, limit);
  if (shape === 'none') return line('neutral', null, headroom, 'none');
  return solveRatio(obs, a, b, headroom, limit);
}

interface ProbeLevels {
  num: number | null;
  den: number | null;
  value: number | null;
  status: string | null;
}

/**
 * Recover the pre-trade numerator, denominator, and per-par slopes from the
 * booked row plus the same group at `probePar` and `2 * probePar`. A group the
 * security creates has no booked row; the two probes still separate a fixed
 * denominator from one that grows with the trade.
 */
export function observationFromProbes(input: {
  direction: 'MAX' | 'MIN';
  limit: number | null;
  resultUnit?: string | null;
  shape?: 'auto' | CapacityShape;
  securityMetric?: number | null;
  probePar: number;
  limitKind?: LimitKind;
  base: ProbeLevels | null;
  probe: ProbeLevels | null;
  probeAgain: ProbeLevels | null;
}): CapacityObservation {
  const step = input.probePar;
  const n1 = input.probe?.num ?? null;
  const n2 = input.probeAgain?.num ?? null;
  const d1 = input.probe?.den ?? null;
  const d2 = input.probeAgain?.den ?? null;

  let numeratorSlope: number | null = null;
  if (finite(n1) && finite(n2)) numeratorSlope = (n2 - n1) / step;
  else if (finite(n1) && finite(input.base?.num)) numeratorSlope = (n1 - (input.base?.num as number)) / step;

  let denominatorSlope: number | null = null;
  if (finite(d1) && finite(d2)) denominatorSlope = (d2 - d1) / step;
  else if (finite(d1) && finite(input.base?.den)) denominatorSlope = (d1 - (input.base?.den as number)) / step;

  let baseNum = input.base?.num ?? null;
  let baseDen = input.base?.den ?? null;
  if (baseNum == null && finite(n1) && finite(numeratorSlope)) baseNum = n1 - numeratorSlope * step;
  if (baseDen == null && finite(d1) && finite(denominatorSlope)) baseDen = d1 - denominatorSlope * step;

  return {
    direction: input.direction,
    limit: input.limit,
    resultUnit: input.resultUnit,
    shape: input.shape,
    securityMetric: input.securityMetric,
    probePar: step,
    limitKind: input.limitKind,
    baseNum,
    baseDen,
    baseValue: input.base?.value ?? null,
    baseStatus: input.base?.status ?? null,
    probeNum: n1,
    probeDen: d1,
    probeValue: input.probe?.value ?? null,
    probeStatus: input.probe?.status ?? null,
    numeratorSlope,
    denominatorSlope,
  };
}

function limitOf(row: SnapshotRow, kind: LimitKind): number | null {
  if (kind === 'SOFT') return row.softLimitValue ?? row.hardLimitValue;
  return row.hardLimitValue;
}

function levels(row: SnapshotRow | undefined): ProbeLevels | null {
  if (!row) return null;
  return {
    num: row.numeratorValue,
    den: row.denominatorValue,
    value: row.computedValue,
    status: row.status,
  };
}

function indexRows(rows: SnapshotRow[]): Map<string, SnapshotRow> {
  const out = new Map<string, SnapshotRow>();
  for (const row of rows) {
    if (row.status === 'ERROR') continue;
    out.set(rowKey(row.ruleCode, row.groupByValue), row);
  }
  return out;
}

const IMPACT_ORDER: Record<CapacityImpact, number> = {
  blocks: 0,
  worsens: 1,
  unbounded: 2,
  improves: 3,
  no_data: 4,
  neutral: 5,
};

export function buildCapacityQuote(args: {
  baseline: SnapshotRow[];
  probe: SnapshotRow[];
  probeAgain: SnapshotRow[];
  probePar: number;
  limitKind?: LimitKind;
  /** Rules whose result is a par-weighted average, and the security's metric. */
  weightedMetrics?: Map<string, number | null>;
}): CapacityQuote {
  const kind = args.limitKind ?? 'HARD';
  const base = indexRows(args.baseline);
  const probe = indexRows(args.probe);
  const again = indexRows(args.probeAgain);
  const keys = new Set<string>([...base.keys(), ...probe.keys(), ...again.keys()]);
  const lines: CapacityLine[] = [];

  for (const key of keys) {
    const sample = probe.get(key) ?? again.get(key) ?? base.get(key);
    if (!sample) continue;
    const booked = base.get(key);
    const direction = sample.limitDirection ?? booked?.limitDirection ?? 'MAX';
    const limit = limitOf(sample, kind) ?? (booked ? limitOf(booked, kind) : null);
    const metric = args.weightedMetrics?.get(sample.ruleCode);
    const isWeighted = args.weightedMetrics?.has(sample.ruleCode) ?? false;
    const observed = observationFromProbes({
      direction,
      limit,
      resultUnit: sample.resultUnit ?? booked?.resultUnit,
      shape: isWeighted ? 'wavg' : 'auto',
      securityMetric: metric ?? null,
      probePar: args.probePar,
      limitKind: kind,
      base: levels(booked),
      probe: levels(probe.get(key)),
      probeAgain: levels(again.get(key)),
    });
    const solved = solveCapacityLine(observed);
    if (solved.impact === 'neutral') continue;
    if (solved.impact === 'no_data' && !isWeighted) continue;
    lines.push({
      ruleCode: sample.ruleCode,
      ruleName: sample.ruleName,
      groupByValue: sample.groupByValue,
      limitDirection: direction,
      impact: solved.impact,
      baselineValue: booked?.computedValue ?? null,
      limitValue: limit,
      nativeHeadroom: solved.nativeHeadroom,
      capacityPar: solved.capacityPar,
      binding: false,
      baseNumerator: observed.baseNum,
      baseDenominator: observed.baseDen,
      denominatorSlope: observed.denominatorSlope ?? null,
      hardLimitValue: booked?.hardLimitValue ?? sample.hardLimitValue,
      softLimitValue: booked?.softLimitValue ?? sample.softLimitValue,
      resultUnit: sample.resultUnit ?? booked?.resultUnit ?? null,
    });
  }

  return markBinding(lines);
}

export function markBinding(lines: CapacityLine[]): CapacityQuote {
  const finiteLines = lines.filter((line) => finite(line.capacityPar));
  if (finiteLines.length === 0) {
    return {
      capacityPar: null,
      bindingRuleCode: null,
      bindingGroup: null,
      lines: sortLines(lines.map((line) => ({ ...line, binding: false }))),
    };
  }
  const capacityPar = Math.min(...finiteLines.map((line) => line.capacityPar as number));
  let bindingRuleCode: string | null = null;
  let bindingGroup: string | null = null;
  const marked = lines.map((line) => {
    const binding = finite(line.capacityPar) && Math.abs((line.capacityPar as number) - capacityPar) <= 0.005;
    if (binding && bindingRuleCode == null) {
      bindingRuleCode = line.ruleCode;
      bindingGroup = line.groupByValue;
    }
    return { ...line, binding };
  });
  return { capacityPar, bindingRuleCode, bindingGroup, lines: sortLines(marked) };
}

function sortLines(lines: CapacityLine[]): CapacityLine[] {
  return [...lines].sort((left, right) => {
    if (left.binding !== right.binding) return left.binding ? -1 : 1;
    const impact = IMPACT_ORDER[left.impact] - IMPACT_ORDER[right.impact];
    if (impact !== 0) return impact;
    const leftCap = left.capacityPar ?? Number.POSITIVE_INFINITY;
    const rightCap = right.capacityPar ?? Number.POSITIVE_INFINITY;
    if (leftCap !== rightCap) return leftCap - rightCap;
    return left.ruleCode.localeCompare(right.ruleCode);
  });
}

/**
 * After a full proforma shows the closed form is too high, pin the rules that
 * actually breach there down to the largest size that still passes.
 */
export function applyVerifiedCapacity(
  quote: CapacityQuote,
  verified: number,
  breachingKeys: string[],
  scenario: SnapshotRow[] = [],
): CapacityQuote {
  const breach = new Set(breachingKeys);
  const lines = quote.lines.map((line) => {
    if (!breach.has(rowKey(line.ruleCode, line.groupByValue))) return line;
    const next = line.capacityPar == null || line.capacityPar > verified ? verified : line.capacityPar;
    const impact = line.impact === 'no_data' || line.impact === 'neutral' || line.impact === 'improves' ? 'worsens' as const : line.impact;
    return { ...line, impact, capacityPar: next };
  });
  const present = new Set(lines.map((line) => rowKey(line.ruleCode, line.groupByValue)));
  for (const key of breachingKeys) {
    if (present.has(key)) continue;
    const row = scenario.find((item) => rowKey(item.ruleCode, item.groupByValue) === key);
    if (!row) continue;
    lines.push({
      ruleCode: row.ruleCode,
      ruleName: row.ruleName,
      groupByValue: row.groupByValue,
      limitDirection: row.limitDirection,
      impact: 'worsens',
      baselineValue: null,
      limitValue: row.hardLimitValue,
      nativeHeadroom: null,
      capacityPar: verified,
      binding: false,
    });
  }
  return markBinding(lines);
}

/**
 * How finely a capacity is searched: a hundredth of a percent of the closed form.
 * Each try scores every rule, so a finer answer costs seconds per step.
 */
export function feasibleStep(closedForm: number): number {
  return Math.max(1, closedForm * 1e-4);
}

/** Largest par in `[lo, hi]` for which `feasible` is true, `lo` taken as feasible; stops once the gap is within `tolerance`. */
export async function bisectFeasiblePar(
  lo: number,
  hi: number,
  feasible: (par: number) => Promise<boolean>,
  iterations = 20,
  tolerance = 0,
): Promise<number> {
  for (let i = 0; i < iterations && hi - lo > tolerance; i += 1) {
    const mid = (lo + hi) / 2;
    if (await feasible(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Largest par in `[0, closedForm]` for which `feasible` is true, to within
 * `feasibleStep`. `closedForm` itself is returned when it already passes. A
 * closed form that lands on a limit can fail it by rounding, so one step below
 * it is tried next; only when that fails too does the search halve its way down.
 */
export async function searchFeasiblePar(
  closedForm: number,
  feasible: (par: number) => Promise<boolean>,
  iterations = 20,
): Promise<number> {
  if (closedForm <= 0) return 0;
  if (await feasible(closedForm)) return closedForm;
  const step = feasibleStep(closedForm);
  const near = closedForm - step;
  if (near <= 0) return 0;
  if (await feasible(near)) return near;
  return bisectFeasiblePar(0, near, feasible, iterations, step);
}

/** Rule groups that fail at `scenario` and did not fail on the baseline. */
export function newBreachKeys(baseline: SnapshotRow[], scenario: SnapshotRow[], kind: LimitKind = 'HARD'): string[] {
  const booked = indexRows(baseline);
  const keys: string[] = [];
  for (const row of scenario) {
    if (row.status === 'ERROR') continue;
    if (!failsLimit(row.status, kind)) continue;
    const prior = booked.get(rowKey(row.ruleCode, row.groupByValue));
    if (prior && failsLimit(prior.status, kind)) continue;
    keys.push(rowKey(row.ruleCode, row.groupByValue));
  }
  return keys;
}

export function normalizeProformaLegs(legs: ProformaLegInput[] | null | undefined): NormalizedProformaLeg[] {
  if (!legs || legs.length === 0) {
    throw new Error('A proforma needs at least one buy or sell');
  }
  return legs.map((leg, index) => {
    const label = `Leg ${index + 1}`;
    if (leg.par == null || !Number.isFinite(Number(leg.par)) || Number(leg.par) === 0) {
      throw new Error(`${label} needs a non-zero par. Positive par is a buy and negative par is a sell.`);
    }
    const securityId = leg.securityId?.trim() || null;
    const securityCode = leg.securityCode?.trim() || null;
    if (!securityId && !securityCode) {
      throw new Error(`${label} needs a security`);
    }
    const attributes: Record<string, string> = {};
    for (const [code, value] of Object.entries(leg.attributes ?? {})) {
      if (value == null) continue;
      attributes[code] = typeof value === 'string' ? value : String(value);
    }
    return {
      security_id: securityId,
      security_code: securityCode,
      par: Number(leg.par),
      attributes: Object.keys(attributes).length ? attributes : null,
    };
  });
}

export function asNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// ---------------------------------------------------------------------------
// Deal capacity from compliance.deal_capacity_observations
// ---------------------------------------------------------------------------

/** What one leg added to one rule group in the probe. */
export interface LegContribution {
  par: number;
  /** Added to the numerator. Null when the rule does not sum the leg's value. */
  numerator: number | null;
  /** Added to the denominator. */
  denominator: number | null;
}

/** One row of compliance.deal_capacity_observations: one fund, rule and group. */
export interface DealObservationRow {
  fund_id: string;
  rule_code: string;
  rule_name: string | null;
  group_value: string | null;
  group_label: string | null;
  limit_direction: string | null;
  result_unit: string | null;
  base_numerator: number | string | null;
  base_denominator: number | string | null;
  base_value: number | string | null;
  base_status: string | null;
  base_soft_limit: number | string | null;
  base_hard_limit: number | string | null;
  probe_numerator: number | string | null;
  probe_denominator: number | string | null;
  probe_value: number | string | null;
  probe_status: string | null;
  probe_soft_limit: number | string | null;
  probe_hard_limit: number | string | null;
  probe_rank: number | null;
  contributions: Record<string, { par: number | string; numerator: number | string | null; denominator: number | string | null }> | null;
  rank_sensitive: boolean | null;
  error_message: string | null;
}

/** The room one security has on one fund, rule and group. */
export interface DealCapacityLine {
  fundId: string;
  securityId: string;
  ruleCode: string;
  ruleName: string;
  groupValue: string | null;
  groupLabel: string | null;
  direction: 'MAX' | 'MIN';
  resultUnit: string | null;
  baseNumerator: number | null;
  baseDenominator: number | null;
  /** The evaluator's figure for the group on the book without the buy. */
  baseValue?: number | null;
  hardLimit: number | null;
  softLimit: number | null;
  /** Per unit of par of this security. */
  numeratorSlope: number;
  denominatorSlope: number;
  impact: CapacityImpact;
  /** Additional par before the hard limit. Null when the rule puts no ceiling on it. */
  capacity: number | null;
  rankSensitive: boolean;
  /** The room was solved against an exception basket (basketCapacity), not from this line alone. */
  basketed?: boolean;
}

/** One security of the deal booked into the fund's book: its par and what a unit adds to a line's figures. */
export interface BookedLeg {
  par: number;
  numeratorSlope: number;
  denominatorSlope: number;
}

/**
 * The line for a deal whose fund already holds par booked from that same deal
 * (deal-bookings.ts). The evaluator read a book with that par in it, and the deal's
 * allocation counts it again, so the room is solved as if it were not there: the base
 * figures lose what every booked security of the deal adds to this rule and group (an
 * issuer limit counts the term loan and the revolver both), and the room is solved from
 * them, the same algebra as solveObservedLine. A number is this line's own security alone.
 * A walked or basketed room cannot be re-solved from one line; what the booked par adds,
 * in this security's units, is given back to it, which is what re-solving gives a rule
 * whose limit does not move with the buy.
 */
export function withoutBookedPar(line: DealCapacityLine, booked: number | BookedLeg[]): DealCapacityLine {
  const legs: BookedLeg[] = typeof booked === 'number'
    ? [{ par: booked, numeratorSlope: line.numeratorSlope, denominatorSlope: line.denominatorSlope }]
    : booked;
  const live = legs.filter((leg) => leg.par > 0.005);
  if (!live.length || line.capacity == null) return line;
  const a = line.numeratorSlope;
  const b = line.denominatorSlope;
  const removedNum = live.reduce((sum, leg) => sum + leg.numeratorSlope * leg.par, 0);
  const removedDen = live.reduce((sum, leg) => sum + leg.denominatorSlope * leg.par, 0);
  if (Math.abs(removedNum) < EPS && Math.abs(removedDen) < EPS) return line;
  const givenBack = Math.abs(a) > EPS ? removedNum / a : live.reduce((sum, leg) => sum + leg.par, 0);
  const num = line.baseNumerator == null ? null : line.baseNumerator - removedNum;
  const den = line.baseDenominator == null ? null : line.baseDenominator - removedDen;
  const figure = baseFigure(num, den, line.resultUnit);
  const addedBack = { ...line, baseNumerator: num, baseDenominator: den, baseValue: figure, capacity: downToCents(line.capacity + givenBack) };
  const expected = baseFigure(line.baseNumerator, line.baseDenominator, line.resultUnit);
  const figureIsRatio = line.baseValue == null || expected == null || close(line.baseValue, expected);
  const solvable = num != null && figureIsRatio;
  const solved = solvable ? solveCapacityLine({
    direction: line.direction,
    limit: line.hardLimit,
    resultUnit: line.resultUnit,
    shape: den == null ? 'sum' : 'ratio',
    probePar: 1,
    baseNum: num,
    baseDen: den,
    baseValue: figure,
    baseStatus: null,
    probeNum: num! + a,
    probeDen: den == null ? null : den + b,
    probeValue: null,
    probeStatus: null,
    numeratorSlope: a,
    denominatorSlope: b,
    limitKind: 'HARD',
  }) : null;
  const solvedRoom = solved?.impact === 'worsens' && solved.capacityPar != null ? downToCents(solved.capacityPar) : null;
  if (line.rankSensitive || line.basketed || line.impact === 'blocks') {
    // A walked room grows by exactly what the booking takes up, since the booked par and the
    // new par are the same securities in the same fund. A room the walk stopped at nothing
    // lost how far the booking went past the limit, so it cannot be added back to; the room
    // solved from the figures without the booking is then the better reading, if smaller.
    const clamped = line.capacity <= 0.005;
    if (clamped && solvedRoom != null && addedBack.capacity != null && solvedRoom < addedBack.capacity) {
      return { ...addedBack, impact: 'worsens', capacity: solvedRoom };
    }
    return addedBack;
  }
  if (solvedRoom == null) return addedBack;
  return { ...addedBack, impact: solved!.impact, capacity: solvedRoom };
}

/**
 * A quote for a fund that already holds `bookedPar` of the security from the commitment
 * being sized (an OCIO sleeve's traded plan): each finite room gains it back, as
 * withoutBookedPar does for a walked room, and the binding rule is marked again.
 */
export function quoteWithoutBookedPar(quote: CapacityQuote, bookedPar: number | null | undefined): CapacityQuote {
  if (!bookedPar || !(bookedPar > 0.005)) return quote;
  return markBinding(quote.lines.map((line) => (finite(line.capacityPar)
    ? {
      ...line,
      capacityPar: Math.max(0, line.capacityPar) + bookedPar,
      // The figures shown as the book without the commitment. The quote's rules measure par.
      baseNumerator: line.baseNumerator == null ? line.baseNumerator : line.baseNumerator - bookedPar,
      baseDenominator: line.baseDenominator == null ? line.baseDenominator : line.baseDenominator - bookedPar * (line.denominatorSlope ?? 0),
    }
    : line)));
}

function contributionsOf(row: DealObservationRow): Map<string, LegContribution> {
  const out = new Map<string, LegContribution>();
  for (const [securityId, value] of Object.entries(row.contributions || {})) {
    const par = asNumber(value.par);
    if (par == null || par === 0) continue;
    out.set(securityId, { par, numerator: asNumber(value.numerator), denominator: asNumber(value.denominator) ?? 0 });
  }
  return out;
}

/** The book's numerator and denominator for the group before any leg, and what all legs added. */
function groupBase(row: DealObservationRow, legs: Map<string, LegContribution>): { num: number | null; den: number | null } {
  let addedNum = 0;
  let addedDen = 0;
  for (const leg of legs.values()) {
    addedNum += leg.numerator ?? 0;
    addedDen += leg.denominator ?? 0;
  }
  const baseNum = asNumber(row.base_numerator);
  const baseDen = asNumber(row.base_denominator);
  const probeNum = asNumber(row.probe_numerator);
  const probeDen = asNumber(row.probe_denominator);
  return {
    num: baseNum ?? (probeNum == null ? null : probeNum - addedNum),
    den: baseDen ?? (probeDen == null ? null : probeDen - addedDen),
  };
}

function direction(value: string | null | undefined): 'MAX' | 'MIN' {
  return value === 'MIN' ? 'MIN' : 'MAX';
}

/** Solve one security on one observed group with a given hard limit. */
export function solveObservedLine(row: DealObservationRow, securityId: string, limitOverride?: number | null): DealCapacityLine | null {
  const legs = contributionsOf(row);
  const leg = legs.get(securityId);
  if (!leg || leg.numerator == null) return null;
  const base = groupBase(row, legs);
  const a = leg.numerator / leg.par;
  const b = (leg.denominator ?? 0) / leg.par;
  const limit = limitOverride !== undefined ? limitOverride : (asNumber(row.probe_hard_limit) ?? asNumber(row.base_hard_limit));
  const dir = direction(row.limit_direction);
  const hasDenominator = base.den != null || row.probe_denominator != null;
  const solved = solveCapacityLine({
    direction: dir,
    limit,
    resultUnit: row.result_unit,
    shape: hasDenominator ? 'ratio' : 'sum',
    probePar: leg.par,
    baseNum: base.num ?? 0,
    baseDen: hasDenominator ? base.den : null,
    baseValue: asNumber(row.base_value),
    baseStatus: row.base_status,
    probeNum: (base.num ?? 0) + leg.numerator,
    probeDen: hasDenominator ? (base.den ?? 0) + (leg.denominator ?? 0) : null,
    probeValue: null,
    probeStatus: null,
    numeratorSlope: a,
    denominatorSlope: b,
    limitKind: 'HARD',
  });
  return {
    fundId: row.fund_id,
    securityId,
    ruleCode: row.rule_code,
    ruleName: row.rule_name || row.rule_code,
    groupValue: row.group_value,
    groupLabel: row.group_label,
    direction: dir,
    resultUnit: row.result_unit,
    baseNumerator: base.num,
    baseDenominator: hasDenominator ? base.den : null,
    baseValue: asNumber(row.base_value) ?? baseFigure(base.num, hasDenominator ? base.den : null, row.result_unit),
    hardLimit: limit,
    softLimit: asNumber(row.probe_soft_limit) ?? asNumber(row.base_soft_limit),
    numeratorSlope: a,
    denominatorSlope: b,
    impact: solved.impact,
    capacity: downToCents(solved.capacityPar),
    rankSensitive: Boolean(row.rank_sensitive),
  };
}

/**
 * The group's figure on the book without the buy, from its numerator and
 * denominator, scaled as the evaluator scales the unit. The probe-first read
 * returns no base row, so this is the reading the room is solved from.
 */
function baseFigure(num: number | null, den: number | null, unit: string | null): number | null {
  if (num == null) return null;
  if (den == null) return num;
  if (den === 0) return null;
  return (num / den) * scaleOf(unit);
}

/**
 * Room is rounded down to a whole cent. A closed form that lands exactly on a
 * limit (a third of the book, say) is a hair over it in floating point, and the
 * evaluator's exact arithmetic would call buying the room a breach.
 */
function downToCents(value: number | null): number | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return value;
  return Math.max(0, Math.floor(value * 100 + 1e-7) / 100);
}

/** Every security on every observed group, solved. Errors are returned, not thrown. */
export function solveDealObservations(rows: DealObservationRow[]): { lines: DealCapacityLine[]; errors: string[] } {
  const lines: DealCapacityLine[] = [];
  const errors: string[] = [];
  for (const row of rows) {
    if (row.error_message) {
      if (!errors.includes(row.error_message)) errors.push(`${row.rule_code}: ${row.error_message}`);
      continue;
    }
    for (const securityId of contributionsOf(row).keys()) {
      const solved = solveObservedLine(row, securityId);
      if (solved && (solved.impact === 'worsens' || solved.impact === 'blocks')) lines.push(solved);
    }
  }
  return { lines, errors };
}

function newHardBreach(rows: DealObservationRow[]): boolean {
  return rows.some((row) => row.probe_status === 'HARD_BREACH' && row.base_status !== 'HARD_BREACH');
}

function scaleOf(unit: string | null | undefined): number {
  return unit === 'PERCENTAGE' ? 100 : 1;
}

/**
 * Par at which this security's group reaches another group's figure, the next
 * point where ranks, and so rank-band limits, can change. Infinity when none.
 */
function nextCrossing(line: DealCapacityLine, rows: DealObservationRow[], after: number): number {
  const s = line.baseDenominator == null ? 1 : scaleOf(line.resultUnit);
  const n0 = line.baseNumerator ?? 0;
  const d0 = line.baseDenominator;
  let best = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    if (row.group_value === line.groupValue) continue;
    // The other group's figure from its exact numerator and denominator; the
    // stored result is rounded, which can put a crossing just behind us.
    const otherNum = asNumber(row.probe_numerator);
    const otherDen = asNumber(row.probe_denominator);
    const other = otherNum != null && d0 != null && otherDen != null && otherDen !== 0
      ? (otherNum / otherDen) * s
      : otherNum != null && d0 == null
        ? otherNum
        : asNumber(row.probe_value);
    if (other == null) continue;
    let x: number;
    if (d0 == null) {
      if (Math.abs(line.numeratorSlope) <= EPS) continue;
      x = (other - n0) / line.numeratorSlope;
    } else {
      const slope = line.numeratorSlope * s - other * line.denominatorSlope;
      if (Math.abs(slope) <= EPS) continue;
      x = (other * d0 - n0 * s) / slope;
    }
    // Only a group still ahead: one this security has already passed, or is
    // level with, is not the next change.
    if (Number.isFinite(x) && x > after && x < best) best = x;
  }
  return best;
}

/**
 * The largest par, counted up from zero without a gap, that keeps every group
 * of a rank-banded rule inside its limit. A rank band changes the limit when
 * this security passes another group, and a group it passes can then breach
 * its own tighter band, so a closed form from one probe is not enough.
 * `observeAt(par)` is the evaluator's result for every group of the rule with
 * this security alone at `par` (deal_capacity_observations with p_all_groups).
 */
export async function walkRankedCapacity(
  line: DealCapacityLine,
  observeAt: (par: number) => Promise<DealObservationRow[]>,
  maxSteps = 12,
): Promise<number | null> {
  const nudge = (par: number) => Math.max(1, Math.abs(par) * 1e-9);
  let known = 0;
  for (let step = 0; step < maxSteps; step += 1) {
    const here = await observeAt(known + nudge(known));
    if (newHardBreach(here)) return known;
    const own = here.find((row) => row.group_value === line.groupValue && row.contributions && row.contributions[line.securityId]);
    if (!own) return known;
    const solved = solveObservedLine(
      { ...own, base_numerator: line.baseNumerator, base_denominator: line.baseDenominator },
      line.securityId,
    );
    const closed = solved && solved.impact === 'worsens' && solved.capacity != null ? solved.capacity : Number.POSITIVE_INFINITY;
    const crossing = nextCrossing(line, here, known + nudge(known));
    const target = Math.min(closed, crossing);
    if (!Number.isFinite(target)) return null;
    if (target <= known + nudge(known)) return known;
    const there = await observeAt(target);
    if (newHardBreach(there)) {
      return searchFeasiblePar(target, async (par) => par <= known || !newHardBreach(await observeAt(par)), 12);
    }
    if (closed <= crossing) return closed;
    known = downToCents(target) ?? target;
  }
  return known;
}

/**
 * An exception basket (rule metadata `exception_basket`): a group may pass
 * `perGroupLimit` while what every such group holds above it totals no more
 * than `basketLimit`.
 */
export interface ExceptionBasket {
  perGroupLimit: number;
  basketLimit: number;
}

/** The group compliance.evaluate_rule reports the basket's total under. */
const BASKET_GROUP = 'Exception basket';

export function exceptionBasketOf(metadata: unknown): ExceptionBasket | null {
  const basket = (metadata as { exception_basket?: Record<string, number | string | null> } | null)?.exception_basket;
  const perGroupLimit = asNumber(basket?.per_group_limit);
  const basketLimit = asNumber(basket?.basket_limit);
  return perGroupLimit == null || basketLimit == null ? null : { perGroupLimit, basketLimit };
}

/**
 * Room on a rule with an exception basket. The closed form stops at the
 * per-group limit, but passing it is no breach while the basket has space, so
 * the security's group may grow to that limit plus what the other groups leave
 * of the basket. With no space left, the closed form's room stands.
 * `baskets` are the baskets rules of this code carry; `observeAt` is as for
 * walkRankedCapacity. The room found is confirmed with the evaluator.
 */
export async function basketCapacity(
  line: DealCapacityLine,
  baskets: ExceptionBasket[],
  observeAt: (par: number) => Promise<DealObservationRow[]>,
): Promise<number | null> {
  if (line.capacity == null) return line.capacity;
  const here = await observeAt(1);
  const total = here.find((row) => row.group_value === BASKET_GROUP);
  const basket = total && baskets.find((item) => item.basketLimit === asNumber(total.probe_hard_limit));
  const own = here.find((row) => row.group_value === line.groupValue && row.contributions && row.contributions[line.securityId]);
  if (!total || !basket || !own) return line.capacity;
  const excess = asNumber(total.probe_value) ?? asNumber(total.probe_numerator);
  const figure = baseFigure(asNumber(own.probe_numerator), asNumber(own.probe_denominator), own.result_unit) ?? asNumber(own.probe_value);
  if (excess == null || figure == null) return line.capacity;
  const others = excess - Math.max(0, figure - basket.perGroupLimit);
  if (others >= basket.basketLimit) return line.capacity;
  const solved = solveObservedLine(
    { ...own, base_numerator: line.baseNumerator, base_denominator: line.baseDenominator },
    line.securityId,
    basket.perGroupLimit + basket.basketLimit - others,
  );
  const room = solved?.capacity;
  if (room == null) return line.capacity;
  if (room > 0 && newHardBreach(await observeAt(room))) {
    return searchFeasiblePar(room, async (par) => !newHardBreach(await observeAt(par)));
  }
  return room;
}
