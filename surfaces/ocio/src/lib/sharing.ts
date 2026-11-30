/**
 * Sharing ratios for a pipeline deal: the one home for the allocation math.
 *
 * A sleeve's profile allocation is its program times its strategy target share for the
 * deal's profile, times its region share when one is set. What is left of it, spread over
 * the years left in its investment period, is its annual need. The sharing ratio is each
 * eligible sleeve's annual need over the total. The deal's hold is allocated to clients,
 * then to their sleeves, by that need, capped by each sleeve's compliance capacity (from
 * the engine) and target-max headroom. runAllocation is the one engine for it.
 */
import type { Commitment, Deal, Fund } from './types';
import { actualMap, effUsd, effUsdK, tagKeys, type Trees } from './tree';
import { endOf, startOf, yearsLeft } from './pacing';
import { commitmentsOf } from './tree';

export interface Profile {
  programUsd: number;
  strategyKey: string | null;
  strategyPct: number;
  regionPct: number | null;
  regionSource: 'sleeve' | 'client' | 'none';
  allocUsd: number;
  deployed: number;
  inProfile: number;
  remaining: number;
  start: Date;
  end: Date;
  years: number;
  annual: number;
  excluded: boolean;
  reason: string;
  eligible: boolean;
  targeted: boolean;
}

export function profileFor(m: Fund, d: Deal, funds: Fund[], all: Commitment[], trees: Trees, asOf: Date, excluded: boolean): Profile {
  const prog = m.programUsd || 0;
  let sKey: string | null = null;
  let sUsd: number | null = null;
  for (const k of tagKeys(d.tags, 'strategy').slice(1)) {
    const n = trees.nodes.strategy[k];
    if (!n) break;
    if (m.matrix.strategy[k]) {
      const u = effUsd(m, 'strategy', n);
      if (u != null) { sKey = k; sUsd = u; }
    }
  }
  const strategyPct = sKey && prog && sUsd != null ? sUsd / prog : 0;
  const rn = d.tags.rg ? trees.nodes.region[d.tags.rg] : undefined;
  let regionPct: number | null = null;
  let regionSource: Profile['regionSource'] = 'none';
  if (rn) {
    const own = m.matrix.region[rn.key] ? effUsd(m, 'region', rn) : null;
    if (own != null && prog) { regionPct = own / prog; regionSource = 'sleeve'; }
    else {
      const c = funds.find((f) => f.id === m.parentId);
      const theirs = c && c.matrix.region[rn.key] ? effUsd(c, 'region', rn) : null;
      if (c && theirs != null) { regionPct = theirs / (c.programUsd || 1); regionSource = 'client'; }
    }
  }
  const allocUsd = prog * strategyPct * (regionPct ?? 1);
  const mine = commitmentsOf(m, funds, all);
  const inProfile = mine.filter((c) => sKey && tagKeys(c.tags, 'strategy').includes(sKey) && (regionPct == null || c.tags.rg === d.tags.rg));
  const deployed = inProfile.reduce((s, c) => s + c.amount, 0);
  const remaining = allocUsd - deployed;
  const years = yearsLeft(m, asOf);
  const annual = years > 0 ? Math.max(0, remaining) / years : 0;
  const reason = !sKey ? 'No target for this profile' : excluded ? 'Excluded' : years <= 0 ? 'Investment period ended' : remaining <= 0 ? 'Profile fully deployed' : '';
  return {
    programUsd: prog, strategyKey: sKey, strategyPct, regionPct, regionSource, allocUsd, deployed, inProfile: inProfile.length,
    remaining, start: startOf(m, asOf), end: endOf(m, asOf), years, annual, excluded, reason, eligible: !reason, targeted: !!sKey,
  };
}

/** Headroom under the sleeve's typed maximums at the deal's levels. Null when no maximum applies. */
export function targetHeadroom(m: Fund, d: Deal, list: Commitment[], trees: Trees): { cap: number; basis: string } | null {
  let best: { cap: number; basis: string } | null = null;
  for (const lens of ['strategy', 'region'] as const) {
    const A = actualMap(list, lens);
    for (const k of tagKeys(d.tags, lens).slice(1)) {
      const n = trees.nodes[lens][k];
      if (!n || !m.matrix[lens][k]) continue;
      const mx = effUsdK(m, lens, n, 'Max');
      if (mx == null) continue;
      const cap = mx - (A[k]?.usd || 0);
      if (!best || cap < best.cap) best = { cap, basis: `${n.name} max` };
    }
  }
  return best;
}

export interface AllocRow {
  fund: Fund;
  profile: Profile;
  /** Compliance capacity from the engine; null when no rule caps the buy. */
  engineCap: number | null;
  headroom: { cap: number; basis: string } | null;
  capacity: number;
  binding: string | null;
  ratio: number;
  alloc: Array<number | null>;
  proRata: number[];
  overridden: boolean[];
  /** Per tranche: the sleeve stopped at its capacity and the rest went to others. */
  cappedAt: boolean[];
  capped: boolean;
  total: number;
  overCap: boolean;
}

/** A client: allocated first, then sub-allocated to its sleeves. */
export interface ParentRow {
  id: string;
  /** Its eligible sleeves' annual pace added up: the client's weight at the first step. */
  weight: number;
  ratio: number;
  capacity: number;
  alloc: number[];
  overridden: boolean[];
  cappedAt: boolean[];
  /** A client override that its sleeves cannot add up to, because their own overrides exceed it. */
  imbalance: boolean[];
  total: number;
}

export interface Allocation {
  rows: AllocRow[];
  parents: ParentRow[];
  unallocated: number[];
  allocated: number;
  hold: number;
}

export interface AllocInput {
  fund: Fund;
  profile: Profile;
  engineCap: number | null;
  bindingRule: string | null;
  headroom: { cap: number; basis: string } | null;
}

/**
 * Shares an amount by weight, capping each at its room and sharing what a capped one
 * leaves across the rest, again and again until nothing is left or everyone is at its cap.
 */
export function fillProRata(amount: number, weights: number[], caps: number[]): { amounts: number[]; capped: boolean[]; left: number } {
  const amounts = weights.map(() => 0);
  const capped = weights.map(() => false);
  let pool = amount;
  let open = weights.map((_, i) => i).filter((i) => weights[i] > 0 && caps[i] > 1e-9);
  for (let guard = 0; pool > 1e-6 && open.length && guard < 100; guard += 1) {
    const w = open.reduce((s, i) => s + weights[i], 0);
    const over = open.filter((i) => (pool * weights[i]) / w > caps[i] - amounts[i] + 1e-9);
    if (!over.length) {
      open.forEach((i) => { amounts[i] += (pool * weights[i]) / w; });
      pool = 0;
      break;
    }
    over.forEach((i) => {
      const room = Math.max(0, caps[i] - amounts[i]);
      amounts[i] += room;
      pool -= room;
      capped[i] = true;
    });
    open = open.filter((i) => !over.includes(i));
  }
  return { amounts, capped, left: Math.max(0, pool) };
}

/**
 * The allocation engine for this grid. Each tranche's hold is allocated across clients
 * first, pro rata by their eligible sleeves' annual pace and capped at those sleeves'
 * capacity, then each client's amount is sub-allocated to its sleeves the same way.
 *
 * An override is an amount a user typed, on a client or a sleeve. It is kept exactly and
 * comes off the amount to allocate; every other client and sleeve is reallocated. A sleeve
 * override locks that sleeve, not its client: the client's amount still comes from the
 * client-level step, and its other sleeves share the residual. An excluded
 * sleeve or client is ignored completely, as if it had no capacity, and its override with it.
 * Capacity is one figure per sleeve for the whole deal, so each tranche uses what the
 * tranches before it left.
 *
 * `fixed` names sleeves whose override is kept even though they take no share by pace: a
 * sleeve already committed to the deal (its committed amount), or one selling what it holds
 * (a negative amount).
 */
export function runAllocation(d: Deal, inputs: AllocInput[], overrides: Record<string, Record<number, number>>, fixed: Set<string> = new Set()): Allocation {
  const rows: AllocRow[] = inputs.map((x) => {
    const caps = [x.engineCap ?? Infinity, x.headroom ? Math.max(0, x.headroom.cap) : Infinity];
    const capacity = Math.max(0, Math.min(...caps));
    const binding = capacity === Infinity ? null : caps[0] <= caps[1] ? x.bindingRule : x.headroom?.basis ?? null;
    return {
      fund: x.fund, profile: x.profile, engineCap: x.engineCap, headroom: x.headroom, capacity, binding, ratio: 0,
      alloc: d.tranches.map(() => null), proRata: [], overridden: d.tranches.map(() => false), cappedAt: d.tranches.map(() => false),
      capped: false, total: 0, overCap: false,
    };
  });
  const tot = rows.filter((r) => r.profile.eligible).reduce((s, r) => s + r.profile.annual, 0);
  rows.forEach((r) => { r.ratio = r.profile.eligible && tot ? r.profile.annual / tot : 0; });
  const left = new Map(rows.map((r) => [r.fund.id, r.capacity]));
  const room = (r: AllocRow) => Math.max(0, left.get(r.fund.id) ?? 0);
  const take = (r: AllocRow, ti: number, amount: number) => {
    r.alloc[ti] = (r.alloc[ti] ?? 0) + amount;
    left.set(r.fund.id, (left.get(r.fund.id) ?? 0) - amount);
  };

  // A sleeve with no client is its own group; only a real client takes a client override.
  const groupOf = (r: AllocRow) => r.fund.parentId ?? `self:${r.fund.id}`;
  const groupIds = [...new Set(rows.map(groupOf))];
  const members = new Map(groupIds.map((g) => [g, rows.filter((r) => groupOf(r) === g)]));
  const parents: ParentRow[] = groupIds.map((id) => {
    const kids = (members.get(id) || []).filter((r) => r.ratio > 0);
    return {
      id,
      weight: kids.reduce((s, r) => s + r.profile.annual, 0),
      ratio: kids.reduce((s, r) => s + r.ratio, 0),
      capacity: kids.reduce((s, r) => s + r.capacity, 0),
      alloc: d.tranches.map(() => 0),
      overridden: d.tranches.map(() => false),
      cappedAt: d.tranches.map(() => false),
      imbalance: d.tranches.map(() => false),
      total: 0,
    };
  });

  const unallocated = d.tranches.map((t, ti) => {
    // 1. Sleeve overrides are kept as typed. An excluded or ineligible sleeve's is ignored.
    rows.forEach((r) => {
      const o = overrides[r.fund.id]?.[ti];
      if (o != null && (r.ratio > 0 || fixed.has(r.fund.id))) {
        r.overridden[ti] = true;
        r.alloc[ti] = 0;
        take(r, ti, o);
      }
    });
    const fixedIn = (g: string) => (members.get(g) || []).reduce((s, r) => s + (r.overridden[ti] ? r.alloc[ti] || 0 : 0), 0);
    const openIn = (g: string) => (members.get(g) || []).filter((r) => r.ratio > 0 && !r.overridden[ti]);
    // 2. A client override is kept as typed.
    const clientOverride = parents.map((p) => {
      if (p.id.startsWith('self:') || p.ratio <= 0) return null;
      return overrides[p.id]?.[ti] ?? null;
    });
    // 3. The hold, less the client overrides, is allocated across the other clients as if nothing
    // were typed on their sleeves: by every eligible sleeve's pace, capped at the sleeves' room.
    // A sleeve override locks that sleeve, not its client. Only a client whose share is smaller
    // than its sleeve overrides is held at their sum, and the excess comes off the other clients.
    const eligibleIn = (g: string) => (members.get(g) || []).filter((r) => r.ratio > 0);
    const floored = parents.map(() => false);
    let top = fillProRata(0, [], []);
    for (let guard = 0; guard <= parents.length; guard += 1) {
      const active = parents.map((_, pi) => clientOverride[pi] == null && !floored[pi]);
      const pool = parents.reduce((sum, p, pi) => sum - (clientOverride[pi] ?? (floored[pi] ? fixedIn(p.id) : 0)), t.hold);
      top = fillProRata(
        Math.max(0, pool),
        parents.map((p, pi) => (active[pi] ? eligibleIn(p.id).reduce((sum, r) => sum + r.profile.annual, 0) : 0)),
        parents.map((p, pi) => (active[pi] ? openIn(p.id).reduce((sum, r) => sum + room(r), 0) + fixedIn(p.id) : 0)),
      );
      let raised = false;
      parents.forEach((p, pi) => {
        if (active[pi] && fixedIn(p.id) > top.amounts[pi] + 1e-6) { floored[pi] = true; raised = true; }
      });
      if (!raised) break;
    }
    // 4. Each client's amount, less its sleeve overrides, is sub-allocated to its other sleeves the same way.
    parents.forEach((p, pi) => {
      const kids = openIn(p.id);
      const typed = clientOverride[pi];
      const share = typed ?? (floored[pi] ? fixedIn(p.id) : top.amounts[pi]);
      const toPlace = Math.max(0, share - fixedIn(p.id));
      kids.forEach((r) => { r.alloc[ti] = 0; });
      const sub = fillProRata(toPlace, kids.map((r) => r.profile.annual), kids.map(room));
      kids.forEach((r, ki) => {
        take(r, ti, sub.amounts[ki]);
        // Capped here, or filled to its room because its client was capped at the sleeves' room.
        r.cappedAt[ti] = sub.capped[ki] || (sub.amounts[ki] > 1 && room(r) < 1);
      });
      // A client override is placed in full: what its sleeves' capacity cannot take goes past it, by pace.
      if (typed != null && sub.left > 1e-6 && kids.length) {
        const w = kids.reduce((s, r) => s + r.profile.annual, 0);
        kids.forEach((r) => take(r, ti, sub.left * (w ? r.profile.annual / w : 1 / kids.length)));
      }
      const placed = (members.get(p.id) || []).reduce((s, r) => s + (r.alloc[ti] || 0), 0);
      p.overridden[ti] = typed != null;
      p.cappedAt[ti] = !floored[pi] && Boolean(top.capped[pi]);
      p.alloc[ti] = typed ?? placed;
      p.imbalance[ti] = typed != null && Math.abs(placed - typed) > 1;
    });
    rows.forEach((r) => { r.proRata[ti] = t.hold * r.ratio; });
    return Math.max(0, t.hold - parents.reduce((s, p) => s + p.alloc[ti], 0));
  });
  rows.forEach((r) => {
    r.total = r.alloc.reduce<number>((s, a) => s + (a || 0), 0);
    r.overCap = r.total > r.capacity + 1;
    r.capped = r.cappedAt.some(Boolean);
  });
  parents.forEach((p) => { p.total = p.alloc.reduce((s, a) => s + a, 0); });
  return {
    rows,
    parents,
    unallocated,
    allocated: parents.reduce((s, p) => s + p.total, 0),
    hold: d.tranches.reduce((s, t) => s + t.hold, 0),
  };
}
