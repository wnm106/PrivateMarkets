/**
 * A CLO's model portfolio against its fills: the three sets the desk watches while the CLO
 * warehouses (design: "CLO warehouse model portfolio: design").
 *
 *   Filled   the booked book: the CLO fund's positions, and its warehouse fund's
 *   Blended  the fills, plus the rest of each active target bought at today's price
 *   Model    the active targets alone, each at its target par and target price
 *
 * This module is pure. It turns targets and fills into the pro forma legs the compliance engine
 * scores (clo-model-store.ts sends them to compliance.proforma_snapshot, and the Model's to
 * compliance.proforma_snapshot_alone), and works out from the same positions the figures the
 * engine does not hold: per-target progress, cost and price drift, par build and the splits.
 * One list of positions per set feeds both, so a test value and the split under it always
 * describe the same portfolio.
 *
 * Which test is which is read from the rule's own data (clo-book.ts tagRule), never a rule code.
 */
import { cushionOf, expectedInterest, isBreach, isWarning, type Direction, type Metric, type Test } from './clo-book';

export type SetKey = 'filled' | 'blended' | 'model';
export const SETS: SetKey[] = ['model', 'blended', 'filled'];

/** What a security looks like to the splits, read once for targets and fills alike. */
export interface SecurityFacts {
  securityId: string;
  name: string;
  issuerId: string | null;
  issuer: string;
  industry: string | null;
  obligorGroup: string | null;
  ratingMoodys: string | null;
  factor: number | null;
  ccc: boolean;
  spreadBps: number | null;
  fixedRate: boolean;
  maturity: string | null;
  lien: string | null;
  /** Today's market price per 100 (CURRENT_PRICE, else the offer price). */
  currentPrice: number | null;
  priceSource: 'CURRENT_PRICE' | 'CLO_OFFER_PRICE' | null;
}

export interface ModelTarget {
  targetId: string;
  securityId: string;
  par: number;
  /** Expected cost per 100 of par. */
  price: number | null;
  maxPrice: number | null;
  status: 'ACTIVE' | 'DROPPED';
  priority: number | null;
  reason: string | null;
  note: string | null;
}

export interface Fill {
  positionId: string;
  fundId: string;
  /** Booked in the CLO's separate warehouse fund rather than the CLO fund itself. */
  inWarehouseFund: boolean;
  securityId: string | null;
  par: number;
  /** Price paid per 100 (COST_BASIS_PRICE). */
  cost: number | null;
  /** Mark per 100 (FAIR_MARKET_PRICE). */
  mark: number | null;
  tradeDate: string | null;
  unsettled: boolean;
  /** The position's own values, carried onto a leg when the fill is not in the CLO fund. */
  attributes: Record<string, string>;
}

/** A pro forma leg as the engine takes it (compliance.materialize_proforma_legs). */
export interface Leg {
  security_id: string;
  par: number;
  attributes: Record<string, string>;
}

export type RowState = 'OPEN' | 'PARTIAL' | 'FILLED' | 'OVER' | 'UNPLANNED' | 'DROPPED';

/** One line of the Targets grid: a target, or a fill with no active target. */
export interface TargetRow {
  key: string;
  targetId: string | null;
  securityId: string;
  state: RowState;
  targetPar: number;
  targetPrice: number | null;
  maxPrice: number | null;
  priority: number | null;
  reason: string | null;
  note: string | null;
  filledPar: number;
  /** Par-weighted price paid. */
  fillPrice: number | null;
  fills: number;
  unsettledPar: number;
  inWarehouseFundPar: number;
  remainingPar: number;
  currentPrice: number | null;
  /** (price paid − target price) × filled par / 100. Positive is more than planned. */
  costDrift: number | null;
  /** (current price − target price) × remaining par / 100. Positive is dearer than planned. */
  priceDrift: number | null;
  /** The current price is above the target's max price. */
  aboveMax: boolean;
  /** Filled par as a share of target par, percent. */
  progressPct: number | null;
  /** The fills behind filledPar, each a position. */
  fillList: Array<{ positionId: string; fundId: string; par: number; cost: number | null; tradeDate: string | null; unsettled: boolean; inWarehouseFund: boolean }>;
}

/** One holding in a set, as the splits read it. */
export interface SetPosition { securityId: string; par: number; price: number | null; source: 'FILL' | 'REMAINING' | 'TARGET' }

export interface Bucket { key: string; label: string; par: number; pct: number }
export interface Split { dimension: SplitDimension; buckets: Bucket[] }
export type SplitDimension = 'industry' | 'rating' | 'maturity' | 'price' | 'spread';

export interface SetFigures {
  par: number;
  cost: number;
  count: number;
  obligors: number;
  weightedPrice: number | null;
  weightedSpreadBps: number | null;
  /** Par above what it cost: par × (1 − price / 100). */
  parBuild: number;
  splits: Split[];
}

export interface ModelSets {
  rows: TargetRow[];
  legs: { filled: Leg[]; blended: Leg[]; model: Leg[] };
  positions: Record<SetKey, SetPosition[]>;
  totals: {
    modelPar: number;
    targetPar: number | null;
    filledPar: number;
    unplannedPar: number;
    remainingPar: number;
    progressPct: number | null;
    costDrift: number;
    priceDrift: number;
    activeTargets: number;
    droppedTargets: number;
    openTargets: number;
    unsettledPar: number;
    /** Remaining targets with no market price: priced at the target price in Blended. */
    unpriced: number;
  };
}

/** Values a leg never carries: the engine writes them itself. */
const ENGINE_WRITES = new Set(['POSITION_IS_HYPOTHETICAL', 'POSITION_SCENARIO_CODE', 'FUNDED_PAR_AMOUNT', 'UNFUNDED_COMMITMENT_AMOUNT', 'MARKET_VALUE', 'POSITION_ALLOCATION_ROLE']);

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** The values a planned buy carries, so the engine reads it like a holding (as the Opportunities tab's buys do). */
export function buyAttributes(par: number, price: number | null, facts: SecurityFacts | undefined, terms: { benchmarkPct: number | null; periodsPerYear: number }): Record<string, string> {
  const at = String(price ?? 100);
  return {
    FAIR_MARKET_PRICE: at,
    COST_BASIS_PRICE: at,
    CLO_EXPECTED_INTEREST: String(round2(expectedInterest(par, terms.benchmarkPct, facts?.spreadBps ?? null, facts?.fixedRate ?? false, terms.periodsPerYear))),
    CLO_IS_DISCOUNT_OBLIGATION: 'false',
    CLO_DEFAULT_CARRY_VALUE: '0',
    CLO_DISCOUNT_HAIRCUT: '0',
  };
}

/** A fill booked outside the CLO fund, as a leg carrying the position's own values. */
export function fillLeg(fill: Fill): Leg | null {
  if (!fill.securityId || !(fill.par > 0)) return null;
  const attributes: Record<string, string> = {};
  for (const [code, value] of Object.entries(fill.attributes)) if (!ENGINE_WRITES.has(code) && value !== '') attributes[code] = value;
  return { security_id: fill.securityId, par: fill.par, attributes };
}

/**
 * Targets and fills to the Targets grid, the three sets' positions and the legs that score them.
 * Only active targets count in Model and Blended. A dropped target keeps its row so its fills show.
 */
export function modelSets(
  targets: ModelTarget[],
  fills: Fill[],
  facts: Map<string, SecurityFacts>,
  terms: { benchmarkPct: number | null; periodsPerYear: number; targetPar: number | null },
): ModelSets {
  const bySecurity = new Map<string, Fill[]>();
  for (const f of fills) {
    if (!f.securityId || !(f.par > 0)) continue;
    bySecurity.set(f.securityId, [...(bySecurity.get(f.securityId) || []), f]);
  }
  // One active target per security; a second active target on the same security adds to it.
  const active = new Map<string, ModelTarget>();
  for (const t of targets) {
    if (t.status !== 'ACTIVE' || !(t.par > 0)) continue;
    const held = active.get(t.securityId);
    active.set(t.securityId, held ? { ...held, par: held.par + t.par } : t);
  }

  const rows: TargetRow[] = [];
  const pos: Record<SetKey, SetPosition[]> = { filled: [], blended: [], model: [] };
  const legs: ModelSets['legs'] = { filled: [], blended: [], model: [] };

  for (const f of fills) {
    if (!f.securityId || !(f.par > 0)) continue;
    pos.filled.push({ securityId: f.securityId, par: f.par, price: f.cost ?? f.mark, source: 'FILL' });
    pos.blended.push({ securityId: f.securityId, par: f.par, price: f.cost ?? f.mark, source: 'FILL' });
    if (f.inWarehouseFund) {
      const leg = fillLeg(f);
      if (leg) { legs.filled.push(leg); legs.blended.push(leg); }
    }
  }

  const rowFor = (securityId: string, target: ModelTarget | null, state: RowState | null): TargetRow => {
    const own = bySecurity.get(securityId) || [];
    const filledPar = sum(own.map((f) => f.par));
    const priced = own.filter((f) => f.cost != null);
    const pricedPar = sum(priced.map((f) => f.par));
    const fillPrice = pricedPar ? sum(priced.map((f) => f.par * (f.cost as number))) / pricedPar : null;
    const counts = target?.status === 'ACTIVE';
    const targetPar = counts ? target!.par : 0;
    const remainingPar = counts ? Math.max(targetPar - filledPar, 0) : 0;
    const current = facts.get(securityId)?.currentPrice ?? null;
    const targetPrice = target?.price ?? null;
    const progress = targetPar ? (filledPar / targetPar) * 100 : null;
    const derived: RowState = state ?? (!counts ? 'DROPPED'
      : filledPar <= 0 ? 'OPEN'
        : filledPar < targetPar - 0.005 ? 'PARTIAL'
          : filledPar > targetPar + 0.005 ? 'OVER' : 'FILLED');
    return {
      key: target?.targetId ?? `fill:${securityId}`,
      targetId: target?.targetId ?? null,
      securityId,
      state: derived,
      targetPar,
      targetPrice,
      maxPrice: target?.maxPrice ?? null,
      priority: target?.priority ?? null,
      reason: target?.reason ?? null,
      note: target?.note ?? null,
      filledPar,
      fillPrice,
      fills: own.length,
      unsettledPar: sum(own.filter((f) => f.unsettled).map((f) => f.par)),
      inWarehouseFundPar: sum(own.filter((f) => f.inWarehouseFund).map((f) => f.par)),
      remainingPar,
      currentPrice: current,
      costDrift: fillPrice != null && targetPrice != null && counts ? round2(((fillPrice - targetPrice) * filledPar) / 100) : null,
      priceDrift: current != null && targetPrice != null && remainingPar > 0 ? round2(((current - targetPrice) * remainingPar) / 100) : null,
      aboveMax: Boolean(target?.maxPrice != null && current != null && current > (target.maxPrice as number) && remainingPar > 0),
      progressPct: progress,
      fillList: own.map((f) => ({ positionId: f.positionId, fundId: f.fundId, par: f.par, cost: f.cost, tradeDate: f.tradeDate, unsettled: f.unsettled, inWarehouseFund: f.inWarehouseFund })),
    };
  };

  const seen = new Set<string>();
  let unpriced = 0;
  for (const t of active.values()) {
    seen.add(t.securityId);
    const row = rowFor(t.securityId, t, null);
    rows.push(row);
    const f = facts.get(t.securityId);
    pos.model.push({ securityId: t.securityId, par: t.par, price: t.price, source: 'TARGET' });
    legs.model.push({ security_id: t.securityId, par: t.par, attributes: buyAttributes(t.par, t.price, f, terms) });
    if (row.remainingPar > 0) {
      const at = row.currentPrice ?? t.price;
      if (row.currentPrice == null) unpriced += 1;
      pos.blended.push({ securityId: t.securityId, par: row.remainingPar, price: at, source: 'REMAINING' });
      legs.blended.push({ security_id: t.securityId, par: row.remainingPar, attributes: buyAttributes(row.remainingPar, at, f, terms) });
    }
  }
  // Dropped targets keep a row (with their fills); fills outside the model show as unplanned.
  for (const t of targets) {
    if (seen.has(t.securityId) || t.status === 'ACTIVE') continue;
    seen.add(t.securityId);
    rows.push(rowFor(t.securityId, t, 'DROPPED'));
  }
  for (const securityId of bySecurity.keys()) {
    if (seen.has(securityId)) continue;
    seen.add(securityId);
    rows.push(rowFor(securityId, null, 'UNPLANNED'));
  }

  const order: Record<RowState, number> = { PARTIAL: 0, OPEN: 1, OVER: 2, FILLED: 3, UNPLANNED: 4, DROPPED: 5 };
  rows.sort((a, b) => order[a.state] - order[b.state] || (a.priority ?? 999) - (b.priority ?? 999) || b.targetPar - a.targetPar);

  const activeRows = rows.filter((r) => r.targetId && r.state !== 'DROPPED');
  const modelPar = sum([...active.values()].map((t) => t.par));
  const filledTowardModel = sum(activeRows.map((r) => Math.min(r.filledPar, r.targetPar)));
  return {
    rows,
    legs,
    positions: pos,
    totals: {
      modelPar,
      targetPar: terms.targetPar,
      filledPar: sum(pos.filled.map((p) => p.par)),
      unplannedPar: sum(rows.filter((r) => r.state === 'UNPLANNED' || r.state === 'DROPPED').map((r) => r.filledPar)),
      remainingPar: sum(activeRows.map((r) => r.remainingPar)),
      progressPct: modelPar ? (filledTowardModel / modelPar) * 100 : null,
      costDrift: round2(sum(rows.map((r) => r.costDrift ?? 0))),
      priceDrift: round2(sum(rows.map((r) => r.priceDrift ?? 0))),
      activeTargets: active.size,
      droppedTargets: targets.filter((t) => t.status === 'DROPPED').length,
      openTargets: activeRows.filter((r) => r.state === 'OPEN').length,
      unsettledPar: sum(rows.map((r) => r.unsettledPar)),
      unpriced,
    },
  };
}

// ---------------------------------------------------------------------------
// Splits
// ---------------------------------------------------------------------------

const RATING_BUCKETS: Array<{ key: string; label: string; test: (r: string) => boolean }> = [
  { key: 'BA', label: 'Ba and above', test: (r) => /^(Aaa|Aa|A|Baa|Ba)/.test(r) },
  { key: 'B1', label: 'B1', test: (r) => r === 'B1' },
  { key: 'B2', label: 'B2', test: (r) => r === 'B2' },
  { key: 'B3', label: 'B3', test: (r) => r === 'B3' },
  { key: 'CAA', label: 'Caa and below', test: (r) => /^(Caa|Ca|C)/.test(r) },
];

function bucketOf(dimension: SplitDimension, p: SetPosition, f: SecurityFacts | undefined): { key: string; label: string } {
  switch (dimension) {
    case 'industry': return { key: f?.industry || '—', label: f?.industry || 'Unclassified' };
    case 'rating': {
      const r = f?.ratingMoodys || '';
      const hit = RATING_BUCKETS.find((b) => b.test(r));
      return hit ? { key: hit.key, label: hit.label } : { key: '—', label: 'Unrated' };
    }
    case 'maturity': {
      const y = f?.maturity?.slice(0, 4);
      return y ? { key: y, label: y } : { key: '—', label: 'No maturity' };
    }
    case 'price': {
      const px = p.price;
      if (px == null) return { key: '—', label: 'No price' };
      if (px < 95) return { key: 'a', label: 'Below 95' };
      if (px < 98) return { key: 'b', label: '95 to 98' };
      if (px < 99) return { key: 'c', label: '98 to 99' };
      if (px < 100) return { key: 'd', label: '99 to 100' };
      return { key: 'e', label: '100 and above' };
    }
    case 'spread': {
      const s = f?.fixedRate ? null : f?.spreadBps;
      if (s == null) return { key: '—', label: f?.fixedRate ? 'Fixed rate' : 'No spread' };
      if (s < 325) return { key: 'a', label: 'Below 325' };
      if (s < 375) return { key: 'b', label: '325 to 375' };
      if (s < 425) return { key: 'c', label: '375 to 425' };
      return { key: 'd', label: '425 and above' };
    }
  }
}

export const SPLITS: SplitDimension[] = ['industry', 'rating', 'maturity', 'price', 'spread'];

/** A set's positions with the bucket each falls in on every split, so a page can list a bucket's members. */
export function bucketedPositions(positions: SetPosition[], facts: Map<string, SecurityFacts>): Array<SetPosition & { buckets: Record<SplitDimension, string> }> {
  return positions.map((p) => ({
    ...p,
    buckets: Object.fromEntries(SPLITS.map((d) => [d, bucketOf(d, p, facts.get(p.securityId)).key])) as Record<SplitDimension, string>,
  }));
}

export function setFigures(positions: SetPosition[], facts: Map<string, SecurityFacts>): SetFigures {
  const par = sum(positions.map((p) => p.par));
  const priced = positions.filter((p) => p.price != null);
  const pricedPar = sum(priced.map((p) => p.par));
  const cost = sum(priced.map((p) => (p.par * (p.price as number)) / 100));
  const spreads = positions.filter((p) => { const f = facts.get(p.securityId); return f && !f.fixedRate && f.spreadBps != null; });
  const spreadPar = sum(spreads.map((p) => p.par));
  const obligors = new Set(positions.map((p) => { const f = facts.get(p.securityId); return f?.obligorGroup || f?.issuerId || p.securityId; }));
  const splits = SPLITS.map((dimension): Split => {
    const by = new Map<string, Bucket>();
    for (const p of positions) {
      const b = bucketOf(dimension, p, facts.get(p.securityId));
      const held = by.get(b.key) || { key: b.key, label: b.label, par: 0, pct: 0 };
      held.par += p.par;
      by.set(b.key, held);
    }
    const buckets = [...by.values()].map((b) => ({ ...b, pct: par ? (b.par / par) * 100 : 0 }));
    buckets.sort(dimension === 'industry' ? (a, b) => b.par - a.par : (a, b) => a.key.localeCompare(b.key));
    return { dimension, buckets };
  });
  return {
    par,
    cost: round2(cost),
    count: positions.length,
    obligors: obligors.size,
    weightedPrice: pricedPar ? (cost / pricedPar) * 100 : null,
    weightedSpreadBps: spreadPar ? sum(spreads.map((p) => p.par * (facts.get(p.securityId)!.spreadBps as number))) / spreadPar : null,
    parBuild: round2(pricedPar - cost),
    splits,
  };
}

/** Blended minus Model for each bucket of each split, in percentage points of par. */
export interface SplitDrift { dimension: SplitDimension; buckets: Array<{ key: string; label: string; modelPct: number; blendedPct: number; filledPct: number; driftPts: number }> }

export function splitDrift(model: SetFigures, blended: SetFigures, filled: SetFigures): SplitDrift[] {
  return SPLITS.map((dimension) => {
    const get = (f: SetFigures) => new Map(f.splits.find((s) => s.dimension === dimension)!.buckets.map((b) => [b.key, b]));
    const m = get(model), b = get(blended), fl = get(filled);
    const keys = [...new Set([...m.keys(), ...b.keys(), ...fl.keys()])];
    const rows = keys.map((key) => {
      const label = (m.get(key) || b.get(key) || fl.get(key))!.label;
      const modelPct = m.get(key)?.pct ?? 0;
      const blendedPct = b.get(key)?.pct ?? 0;
      return { key, label, modelPct, blendedPct, filledPct: fl.get(key)?.pct ?? 0, driftPts: blendedPct - modelPct };
    });
    rows.sort(dimension === 'industry' ? (x, y) => Math.max(y.modelPct, y.blendedPct) - Math.max(x.modelPct, x.blendedPct) : (x, y) => x.key.localeCompare(y.key));
    return { dimension, buckets: rows };
  });
}

// ---------------------------------------------------------------------------
// Tests across the sets
// ---------------------------------------------------------------------------

export interface SetTest { value: number | null; limit: number | null; status: string; cushion: number | null; cushionPct: number | null; numerator: number | null; denominator: number | null }

/** One enrolled rule (and group) scored in each set. */
export interface TestAcross {
  ruleCode: string;
  ruleName: string;
  category: string;
  metric: Metric | null;
  rank: number | null;
  group: string | null;
  direction: Direction;
  unit: string | null;
  model: SetTest | null;
  blended: SetTest | null;
  filled: SetTest | null;
  /** Blended minus Model, signed so positive is better against the limit. */
  drift: number | null;
  /** Passes in Model but not in Blended: the fills so far, at today's prices, no longer reach the plan. */
  slipping: boolean;
  /** Before closing a coverage test on Filled reads a part-built book: shown, not judged. */
  filledInformational: boolean;
}

const pick = (t: Test | undefined): SetTest | null => (t ? { value: t.value, limit: t.limit, status: t.status, cushion: t.cushion, cushionPct: t.cushionPct, numerator: t.numerator, denominator: t.denominator } : null);
const failing = (s: SetTest | null) => Boolean(s && (isBreach(s.status) || isWarning(s.status)));

/**
 * Lines up each rule's result in the three sets. `beforeClosing` marks Filled coverage tests
 * as informational: the notes are planned, the book is part built.
 */
export function testsAcross(tests: Record<SetKey, Test[]>, beforeClosing: boolean): TestAcross[] {
  const key = (t: Test) => `${t.ruleCode}\u0000${t.group ?? ''}`;
  const maps = Object.fromEntries(SETS.map((s) => [s, new Map(tests[s].map((t) => [key(t), t]))])) as Record<SetKey, Map<string, Test>>;
  const keys = [...new Set(SETS.flatMap((s) => [...maps[s].keys()]))];
  const out = keys.map((k): TestAcross => {
    const any = (maps.model.get(k) || maps.blended.get(k) || maps.filled.get(k))!;
    const model = pick(maps.model.get(k));
    const blended = pick(maps.blended.get(k));
    const filled = pick(maps.filled.get(k));
    const sign = any.direction === 'MIN' ? 1 : -1;
    const drift = model?.value != null && blended?.value != null ? sign * (blended.value - model.value) : null;
    return {
      ruleCode: any.ruleCode, ruleName: any.ruleName, category: any.category, metric: any.metric, rank: any.rank, group: any.group,
      direction: any.direction, unit: any.unit, model, blended, filled, drift,
      slipping: Boolean(model && blended && !failing(model) && failing(blended)),
      filledInformational: beforeClosing && (any.metric === 'OC' || any.metric === 'IC'),
    };
  });
  const weight = (t: TestAcross) => (t.slipping ? 0 : failing(t.blended) ? 1 : failing(t.model) ? 2 : failing(t.filled) && !t.filledInformational ? 3 : 4);
  out.sort((a, b) => weight(a) - weight(b) || (a.group ? 1 : 0) - (b.group ? 1 : 0) || a.ruleName.localeCompare(b.ruleName));
  return out;
}

/** The headline measures (no group) in each set, with Blended − Model signed so positive is better. */
export interface KpiAcross { metric: Metric; rank: number | null; ruleCode: string; ruleName: string; direction: Direction; limit: number | null; model: number | null; blended: number | null; filled: number | null; drift: number | null; blendedCushion: number | null; status: Record<SetKey, string | null> }

export function kpisAcross(across: TestAcross[]): KpiAcross[] {
  const order: Metric[] = ['WARF', 'WAS', 'WAL', 'WARR', 'CCC', 'DIVERSITY', 'OC', 'IC'];
  return across
    .filter((t) => t.metric && !t.group)
    .map((t) => ({
      metric: t.metric as Metric, rank: t.rank, ruleCode: t.ruleCode, ruleName: t.ruleName, direction: t.direction,
      limit: t.blended?.limit ?? t.model?.limit ?? t.filled?.limit ?? null,
      model: t.model?.value ?? null, blended: t.blended?.value ?? null, filled: t.filled?.value ?? null, drift: t.drift,
      blendedCushion: t.blended ? cushionOf(t.direction, t.blended.value, t.blended.limit) : null,
      status: { model: t.model?.status ?? null, blended: t.blended?.status ?? null, filled: t.filled?.status ?? null },
    }))
    .sort((a, b) => order.indexOf(a.metric) - order.indexOf(b.metric) || (a.rank ?? 0) - (b.rank ?? 0));
}
