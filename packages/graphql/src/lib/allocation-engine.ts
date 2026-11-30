/**
 * Progressive-fill allocation.
 *
 * Each tranche hold is shared across eligible portfolios in proportion to
 * available capital. When a fund carries compliance capacity pools, each
 * security is capped at the lowest remaining capacity of the rules that
 * security would make worse, and securities that share a rule share that
 * rule's capacity. The residual of a capped tranche is shared again across
 * the portfolios that are still eligible and still under their capacity, and
 * again until nothing is left or every portfolio is at its cap.
 *
 * Allocation runs at the portfolio level first, then each portfolio's amount
 * is sub-allocated to its sleeves the same way, by sleeve available capital
 * and sleeve caps. What a sleeve's caps leave unplaced goes back up to be
 * shared across the other portfolios.
 *
 * An override is an amount a user typed. It is kept exactly and taken off the
 * total to allocate; everyone else is reallocated. A sleeve override locks
 * that sleeve only: its parent's amount still comes from the portfolio-level
 * fill, and the parent's other sleeves share the residual. When a parent's
 * sleeve overrides add up to more than its share, the parent is held at their
 * sum and the excess comes off the other portfolios. A saved amount (saved: true) is
 * shown as saved, but it is not an override: callers drop saved amounts to
 * re-run. Exclusions remove a fund entirely, as if it had no capacity: its
 * capital weights nothing and its share moves to whoever is still eligible.
 *
 * Money is in one unit throughout. Two-decimal rounding uses largest
 * remainder so sleeve amounts add up to the portfolio amount.
 */

export interface AllocationTranche {
  id: string;
  name: string;
  size: number;
  /** 0 to 100. */
  holdPct: number;
  unfunded: boolean;
  instrumentType: string;
}

/** One compliance rule's remaining room, shared by the tranches it covers. */
export interface AllocationCapacityPool {
  trancheIds: string[];
  /** Additional amount, in the same unit as the tranche sizes. Already the rule's capacity. */
  capacity: number;
  ruleName: string;
  /** The rule's limit for this fund and group. 0 means the fund may not hold the security at all. */
  hardLimit?: number | null;
  /** The rule group the security lands in, such as the instrument type or issuer. */
  groupValue?: string | null;
}

export interface AllocationSleeve {
  id: string;
  name: string;
  nav: number;
  cash: number;
  undrawn: number;
  line: number;
  reserve: number;
  allowed: string[];
  denyNote: string;
  /**
   * Present when caps come from compliance.deal_capacity_observations.
   * An empty list means no rule constrains this sleeve.
   */
  capacityPools?: AllocationCapacityPool[];
}

export interface AllocationPortfolio {
  id: string;
  name: string;
  nav: number;
  /** Fractions of NAV. 0.05 is a five percent limit. */
  issuerLimit: number;
  sponsorLimit: number;
  unfundedLimit: number;
  sponsorExposure: number;
  unfundedExposure: number;
  allowed: string[];
  denyNote: string;
  sleeves: AllocationSleeve[];
  /**
   * Present when caps come from compliance.deal_capacity_observations.
   * Issuer, sponsor, and unfunded limits on the fund are not applied on top.
   */
  capacityPools?: AllocationCapacityPool[];
}

export type AdjustmentType = 'override' | 'exclude';

export interface AllocationAdjustment {
  fundId: string;
  /** Tranche id, or '*' for every tranche of the fund. */
  trancheId: string;
  type: AdjustmentType;
  amount?: number;
  reason?: string;
  note?: string;
  /** Holds a position that was already saved. It is shown as saved, not as a manual override. */
  saved?: boolean;
}

export interface AllocationRequest {
  tranches: AllocationTranche[];
  portfolios: AllocationPortfolio[];
  adjustments?: AllocationAdjustment[];
}

export interface AllocationCellResult {
  trancheId: string;
  eligible: boolean;
  amount: number;
  systemAmount: number;
  capReason: string | null;
  /** Every child fund in this tranche is overridden and the children do not sum to this amount. */
  imbalance: boolean;
  exclusionKind: string | null;
  exclusionCode: string | null;
  exclusionText: string | null;
  overridden: boolean;
  reasonCode: string | null;
}

export interface AllocationRowResult {
  fundId: string;
  fundName: string;
  parentFundId: string | null;
  level: 'PORTFOLIO' | 'SLEEVE';
  availableCapital: number;
  nav: number;
  total: number;
  cells: AllocationCellResult[];
}

export interface AllocationTrancheResult {
  id: string;
  name: string;
  size: number;
  holdPct: number;
  unfunded: boolean;
  instrumentType: string;
  targetAmount: number;
  allocated: number;
}

export interface AllocationResult {
  facilitySize: number;
  targetHold: number;
  allocated: number;
  unallocated: number;
  tranches: AllocationTrancheResult[];
  rows: AllocationRowResult[];
}

const REASON_LABELS: Record<string, string> = {
  LIQ: 'Liquidity or reserve constraint',
  CONC: 'Concentration or exposure limit',
  MAND: 'Mandate or guideline restriction',
  TAX: 'Tax or regulatory',
  CONF: 'Conflict of interest or affiliate',
  PORT: 'Portfolio construction or diversification',
  IC: 'Investment committee directive',
  CLNT: 'Client instruction',
  OTH: 'Other (note required)',
};

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function reasonLabel(code: string | undefined): string {
  if (!code) return '';
  return REASON_LABELS[code] || code;
}

function sleeveAvailable(sleeve: AllocationSleeve): number {
  return sleeve.cash + sleeve.undrawn + sleeve.line - sleeve.reserve;
}

function portfolioAvailable(portfolio: AllocationPortfolio): number {
  return sum(portfolio.sleeves.map(sleeveAvailable));
}

interface FillPool {
  members: number[];
  cap: number;
  label: string;
}

interface FillInput {
  targets: number[];
  weight: number[];
  /** Per participant and tranche, when the weight differs by tranche. */
  weightPerTranche?: number[][];
  capTotal: number[];
  capPerTranche: number[][];
  eligible: boolean[][];
  /** Per participant, the shared compliance capacities that cover a subset of tranches. */
  pools?: FillPool[][];
  capWhy?: string[][];
}

interface FillResult {
  alloc: number[][];
  left: number[];
  flagTotal: boolean[];
  flagPerTranche: boolean[][];
}

function fill(input: FillInput): FillResult {
  const count = input.weight.length;
  const trancheCount = input.targets.length;
  const alloc = input.weight.map(() => Array(trancheCount).fill(0));
  const remainingTarget = input.targets.slice();
  const remainingCap = input.capTotal.slice();
  const remainingPerTranche = input.capPerTranche.map((row) => row.slice());
  const flagTotal = Array(count).fill(false);
  const flagPerTranche = input.weight.map(() => Array(trancheCount).fill(false));

  for (let iteration = 0; iteration < 80; iteration += 1) {
    const tentative = input.weight.map(() => Array(trancheCount).fill(0));
    for (let tranche = 0; tranche < trancheCount; tranche += 1) {
      if (remainingTarget[tranche] < 1e-7) continue;
      const participants: number[] = [];
      let weight = 0;
      const weightOf = (index: number) => input.weightPerTranche?.[index]?.[tranche] ?? input.weight[index];
      for (let index = 0; index < count; index += 1) {
        if (
          input.eligible[index][tranche]
          && remainingCap[index] > 1e-7
          && remainingPerTranche[index][tranche] > 1e-7
          && weightOf(index) > 0
        ) {
          participants.push(index);
          weight += weightOf(index);
        }
      }
      if (!participants.length) continue;
      for (const index of participants) {
        let amount = remainingTarget[tranche] * weightOf(index) / weight;
        if (amount > remainingPerTranche[index][tranche]) {
          amount = remainingPerTranche[index][tranche];
          flagPerTranche[index][tranche] = true;
        }
        tentative[index][tranche] = amount;
      }
    }
    for (let index = 0; index < count; index += 1) {
      for (const pool of input.pools?.[index] || []) {
        const taken = sum(pool.members.map((tranche) => tentative[index][tranche] || 0));
        if (taken > pool.cap + 1e-9 && taken > 0) {
          const scale = Math.max(0, pool.cap) / taken;
          for (const tranche of pool.members) {
            tentative[index][tranche] *= scale;
            flagPerTranche[index][tranche] = true;
            if (input.capWhy) input.capWhy[index][tranche] = pool.label;
          }
        }
      }
      const taken = sum(tentative[index]);
      if (taken > remainingCap[index] + 1e-9) {
        const scale = remainingCap[index] / taken;
        for (let tranche = 0; tranche < trancheCount; tranche += 1) tentative[index][tranche] *= scale;
        flagTotal[index] = true;
      }
    }
    let moved = false;
    for (let index = 0; index < count; index += 1) {
      for (let tranche = 0; tranche < trancheCount; tranche += 1) {
        const amount = tentative[index][tranche];
        if (amount > 1e-9) {
          alloc[index][tranche] += amount;
          remainingTarget[tranche] -= amount;
          remainingCap[index] -= amount;
          remainingPerTranche[index][tranche] -= amount;
          moved = true;
        }
      }
    }
    if (!moved || remainingTarget.every((value) => value < 1e-7)) break;
  }

  return { alloc, left: remainingTarget, flagTotal, flagPerTranche };
}

function adjustmentKey(fundId: string, trancheId: string): string {
  return `${fundId}|${trancheId}`;
}

function indexAdjustments(adjustments: AllocationAdjustment[]): Map<string, AllocationAdjustment> {
  const map = new Map<string, AllocationAdjustment>();
  for (const adjustment of adjustments) map.set(adjustmentKey(adjustment.fundId, adjustment.trancheId), adjustment);
  return map;
}

interface RawRow {
  fundId: string;
  amounts: number[];
  eligible: boolean[];
  available: number;
  excludedEntirely: AllocationAdjustment | null;
  override: Array<AllocationAdjustment | null>;
  why: Array<{ kind: string; code?: string; text: string } | null>;
  cap: Array<string | null>;
  imbalance: boolean[];
}

interface RawResult {
  targets: number[];
  rows: Map<string, RawRow>;
  totals: number[];
}

interface ResolvedCaps {
  capTotal: number;
  totalWhy: string;
  capPerTranche: number[];
  whyPerTranche: string[];
  pools: FillPool[];
}

/** Funding room, then the lowest compliance capacity on each security, with shared rules kept intact. */
function resolveComplianceCaps(
  pools: AllocationCapacityPool[],
  trancheIds: string[],
  fundingCap: number,
): ResolvedCaps {
  const indexOf = new Map(trancheIds.map((id, index) => [id, index]));
  const perCap = trancheIds.map(() => Number.POSITIVE_INFINITY);
  const perWhy = trancheIds.map(() => '');
  let total = fundingCap;
  let totalWhy = 'available capital';
  const fillPools: FillPool[] = [];
  for (const pool of pools) {
    const members = [...new Set(
      pool.trancheIds
        .map((id) => indexOf.get(id))
        .filter((index): index is number => index !== undefined),
    )];
    if (!members.length || !Number.isFinite(pool.capacity)) continue;
    const capacity = Math.max(0, pool.capacity);
    fillPools.push({ members, cap: capacity, label: pool.ruleName });
    if (members.length === trancheIds.length && capacity < total) {
      total = capacity;
      totalWhy = pool.ruleName;
    }
    for (const member of members) {
      if (capacity < perCap[member]) {
        perCap[member] = capacity;
        perWhy[member] = pool.ruleName;
      }
    }
  }
  const cappedTotal = Math.max(0, total);
  perCap.forEach((cap, index) => {
    if (cappedTotal < cap) {
      perCap[index] = cappedTotal;
      perWhy[index] = totalWhy;
    }
  });
  return { capTotal: cappedTotal, totalWhy, capPerTranche: perCap, whyPerTranche: perWhy, pools: fillPools };
}

interface RuleBlock {
  rule: string;
  /** The rule's limit is 0: a prohibition, not a limit that has been used up. */
  prohibited: boolean;
  group: string | null;
}

/** The rule that leaves no room for this tranche, when one does. A prohibition wins over a full limit. */
function blockingRule(pools: AllocationCapacityPool[] | undefined, trancheId: string): RuleBlock | null {
  let full: RuleBlock | null = null;
  for (const pool of pools || []) {
    if (!pool.trancheIds.includes(trancheId) || !Number.isFinite(pool.capacity)) continue;
    if (pool.capacity > 1e-7) continue;
    const block = { rule: pool.ruleName, prohibited: pool.hardLimit === 0, group: pool.groupValue ?? null };
    if (block.prohibited) return block;
    full = full || block;
  }
  return full;
}

function groupWords(group: string | null): string {
  if (!group) return 'this security';
  return group.toLowerCase().replace(/_/g, ' ');
}

/** The cell reason for a rule block. A prohibition on a portfolio reads as its mandate, on a sleeve as its guidelines. */
function blockReason(block: RuleBlock, level: 'fund' | 'sleeve'): { kind: string; text: string } {
  if (block.prohibited) {
    return {
      kind: level === 'fund' ? 'mandate' : 'guideline',
      text: `${block.rule}: ${groupWords(block.group)} is not permitted${level === 'fund' ? ' for this fund' : ' for this sub-portfolio'} (limit 0)`,
    };
  }
  return {
    kind: 'limit',
    text: `No room under ${block.rule}${block.group ? ` (${block.group})` : ''}: ${level === 'fund' ? 'the fund' : 'this sub-portfolio'} is at or over this limit`,
  };
}

function poolsAfterLocks(pools: FillPool[], locks: Array<number | null>): FillPool[] {
  return pools.map((pool) => ({
    ...pool,
    cap: Math.max(0, pool.cap - sum(pool.members.map((tranche) => locks[tranche] || 0))),
  }));
}

function compute(request: AllocationRequest, adjustments: AllocationAdjustment[]): RawResult {
  const tranches = request.tranches;
  const portfolios = request.portfolios.filter((portfolio) => portfolio.sleeves.length > 0);
  const targets = tranches.map((tranche) => tranche.size * tranche.holdPct / 100);
  const adj = indexAdjustments(adjustments);

  const exclusion = (fundId: string, trancheId: string): AllocationAdjustment | null => {
    const entire = adj.get(adjustmentKey(fundId, '*'));
    if (entire && entire.type === 'exclude') return entire;
    const cell = adj.get(adjustmentKey(fundId, trancheId));
    return cell && cell.type === 'exclude' ? cell : null;
  };
  const override = (fundId: string, trancheId: string): AllocationAdjustment | null => {
    const cell = adj.get(adjustmentKey(fundId, trancheId));
    return cell && cell.type === 'override' ? cell : null;
  };
  const allowed = (list: string[], instrument: string) => list.includes(instrument);
  // A compliance rule already at or over its limit leaves a fund no room for this
  // security. The cell is shown as blocked by that rule, not as eligible with nothing.
  // A manual override still places an amount, and the score then shows the breach.
  // An override that places an amount gets past a rule block; one of 0 places nothing, so the block shows.
  const placesAmount = (fundId: string, trancheId: string) => (override(fundId, trancheId)?.amount ?? 0) > 1e-7;
  const ruleBlock = (fund: AllocationPortfolio | AllocationSleeve, trancheId: string): RuleBlock | null => (
    placesAmount(fund.id, trancheId) ? null : blockingRule(fund.capacityPools, trancheId)
  );

  const sleeveCap = (portfolio: AllocationPortfolio, sleeve: AllocationSleeve) => {
    const available = sleeveAvailable(sleeve);
    const issuer = portfolio.issuerLimit * sleeve.nav;
    return available <= issuer
      ? { value: available, why: 'available capital' }
      : { value: issuer, why: 'pro forma single-issuer limit' };
  };
  const sleeveOpen = (portfolio: AllocationPortfolio, sleeve: AllocationSleeve, trancheIndex: number) => {
    const tranche = tranches[trancheIndex];
    return allowed(portfolio.allowed, tranche.instrumentType)
      && allowed(sleeve.allowed, tranche.instrumentType)
      && !exclusion(portfolio.id, tranche.id)
      && !exclusion(sleeve.id, tranche.id)
      && !ruleBlock(portfolio, tranche.id);
  };
  const sleeveEligible = (portfolio: AllocationPortfolio, sleeve: AllocationSleeve, trancheIndex: number) => {
    if (!sleeveOpen(portfolio, sleeve, trancheIndex)) return false;
    const tranche = tranches[trancheIndex];
    if (sleeve.id === portfolio.id || !ruleBlock(sleeve, tranche.id)) return true;
    // An amount placed on the fund goes to the sleeves a rule lets hold it. Only when
    // no sleeve may hold it does the override carry the amount past the sleeves' rules.
    if (!placesAmount(portfolio.id, tranche.id)) return false;
    return !portfolio.sleeves.some((other) => (
      other.id !== sleeve.id && sleeveOpen(portfolio, other, trancheIndex) && !ruleBlock(other, tranche.id)
    ));
  };
  const portfolioEligible = (portfolio: AllocationPortfolio, trancheIndex: number) => (
    portfolio.sleeves.some((sleeve) => sleeveEligible(portfolio, sleeve, trancheIndex))
  );
  const portfolioCap = (portfolio: AllocationPortfolio) => {
    const sleeveCaps = portfolio.sleeves.map((sleeve) => sleeveCap(portfolio, sleeve));
    const sleeveReasons = [...new Set(sleeveCaps.map((cap) => cap.why))];
    const parts = [
      {
        value: sum(sleeveCaps.map((cap) => cap.value)),
        why: sleeveReasons.length === 1 ? sleeveReasons[0] : 'sub-portfolio capacity',
      },
      { value: portfolio.issuerLimit * portfolio.nav, why: 'pro forma single-issuer limit' },
      { value: portfolio.sponsorLimit * portfolio.nav - portfolio.sponsorExposure, why: 'sponsor concentration limit' },
    ];
    const tightest = parts.reduce((best, part) => (part.value < best.value ? part : best));
    return { value: Math.max(0, tightest.value), why: tightest.why };
  };

  // An excluded sub-portfolio is ignored completely: its capital neither weights nor sizes its parent.
  const activeAvailable = (portfolio: AllocationPortfolio) => sum(portfolio.sleeves
    .filter((sleeve) => sleeve.id === portfolio.id || !exclusion(sleeve.id, '*'))
    .map(sleeveAvailable));
  const locks = portfolios.map(() => tranches.map(() => null as number | null));
  portfolios.forEach((portfolio, portfolioIndex) => {
    tranches.forEach((tranche, trancheIndex) => {
      const cell = override(portfolio.id, tranche.id);
      if (cell && portfolioEligible(portfolio, trancheIndex) && cell.amount != null) locks[portfolioIndex][trancheIndex] = cell.amount;
    });
  });
  // A sub-portfolio override locks that sub-portfolio's amount, not its parent's. The parent's
  // amount comes from the portfolio-level fill as if nothing were typed below it, and its other
  // sub-portfolios share the residual. Only when the overrides add up to more than that share
  // is the parent held at their sum (a floor), and the excess comes off the other portfolios.
  const childOverride = (portfolio: AllocationPortfolio, sleeve: AllocationSleeve, trancheIndex: number): number | null => {
    if (sleeve.id === portfolio.id) return null;
    const cell = override(sleeve.id, tranches[trancheIndex].id);
    return cell && cell.amount != null && sleeveEligible(portfolio, sleeve, trancheIndex) ? cell.amount : null;
  };
  const childLocked = portfolios.map((portfolio) => tranches.map((_, trancheIndex) => (
    sum(portfolio.sleeves.map((sleeve) => childOverride(portfolio, sleeve, trancheIndex) ?? 0))
  )));
  const floored = portfolios.map(() => tranches.map(() => false));
  // A portfolio is weighted by the capital of the sub-portfolios that may take each tranche:
  // an excluded or ineligible sub-portfolio adds nothing to its share. An overridden one still counts.
  const eligibleWeight = portfolios.map((portfolio) => tranches.map((_, trancheIndex) => sum(portfolio.sleeves
    .filter((sleeve) => sleeveEligible(portfolio, sleeve, trancheIndex))
    .map((sleeve) => Math.max(0, sleeveAvailable(sleeve))))));
  /** What a portfolio holds of a tranche outside the fill: its override, or its children's when they floor it. */
  const committed = (portfolioIndex: number, trancheIndex: number) => (
    locks[portfolioIndex][trancheIndex]
    ?? (floored[portfolioIndex][trancheIndex] ? childLocked[portfolioIndex][trancheIndex] : 0)
  );

  const unfundedSize = sum(tranches.filter((tranche) => tranche.unfunded).map((tranche) => tranche.size)) || 1;
  const trancheIds = tranches.map((tranche) => tranche.id);
  const compliance = portfolios.some((portfolio) => Array.isArray(portfolio.capacityPools));
  const compliancePlan = compliance
    ? portfolios.map((portfolio) => resolveComplianceCaps(portfolio.capacityPools ?? [], trancheIds, activeAvailable(portfolio)))
    : null;
  const sleevePlan = compliance
    ? portfolios.map((portfolio) => portfolio.sleeves.map((sleeve) => resolveComplianceCaps(
      sleeve.capacityPools ?? [],
      trancheIds,
      sleeveAvailable(sleeve),
    )))
    : null;
  const capPerTranche = compliancePlan
    ? compliancePlan.map((plan) => plan.capPerTranche.slice())
    : portfolios.map((portfolio) => tranches.map((tranche) => (
      tranche.unfunded
        ? Math.max(0, portfolio.unfundedLimit * portfolio.nav - portfolio.unfundedExposure) * tranche.size / unfundedSize
        : Number.POSITIVE_INFINITY
    )));
  const capWhy: string[][] = compliancePlan
    ? compliancePlan.map((plan) => plan.whyPerTranche.slice())
    : portfolios.map(() => tranches.map((tranche) => (tranche.unfunded ? 'unfunded commitment limit' : '')));

  let portfolioFill: FillResult | null = null;
  let sleeveFills: Array<FillResult & { locks: Array<Array<number | null>> }> = [];
  let portfolioAmounts: number[][] = [];

  // Each raise to a floor costs a pass, so the limit leaves room for every cell to be raised once.
  for (let pass = 0; pass < 12 + portfolios.length * tranches.length; pass += 1) {
    const committedByPortfolio = portfolios.map((_, portfolioIndex) => tranches.map((_, trancheIndex) => committed(portfolioIndex, trancheIndex)));
    const lockedByTranche = tranches.map((_, trancheIndex) => sum(committedByPortfolio.map((row) => row[trancheIndex])));
    const lockedByPortfolio = committedByPortfolio.map((row) => sum(row));
    portfolioFill = fill({
      targets: targets.map((target, trancheIndex) => Math.max(0, target - lockedByTranche[trancheIndex])),
      weight: portfolios.map(activeAvailable),
      weightPerTranche: eligibleWeight,
      capTotal: portfolios.map((portfolio, portfolioIndex) => Math.max(0, (
        compliancePlan ? compliancePlan[portfolioIndex].capTotal : portfolioCap(portfolio).value
      ) - lockedByPortfolio[portfolioIndex])),
      capPerTranche,
      pools: compliancePlan?.map((plan, portfolioIndex) => poolsAfterLocks(plan.pools, committedByPortfolio[portfolioIndex])),
      capWhy,
      eligible: portfolios.map((portfolio, portfolioIndex) => tranches.map((_, trancheIndex) => (
        portfolioEligible(portfolio, trancheIndex)
        && locks[portfolioIndex][trancheIndex] === null
        && !floored[portfolioIndex][trancheIndex]
      ))),
    });
    // A share smaller than the sub-portfolio overrides under it is raised to their sum, and the fill runs again.
    let raised = false;
    portfolios.forEach((_, portfolioIndex) => tranches.forEach((_, trancheIndex) => {
      if (locks[portfolioIndex][trancheIndex] !== null || floored[portfolioIndex][trancheIndex]) return;
      if (childLocked[portfolioIndex][trancheIndex] > portfolioFill!.alloc[portfolioIndex][trancheIndex] + 1e-6) {
        floored[portfolioIndex][trancheIndex] = true;
        raised = true;
      }
    }));
    if (raised) continue;
    portfolioAmounts = portfolios.map((portfolio, portfolioIndex) => tranches.map((_, trancheIndex) => (
      locks[portfolioIndex][trancheIndex] !== null
        ? locks[portfolioIndex][trancheIndex] as number
        : floored[portfolioIndex][trancheIndex]
          ? childLocked[portfolioIndex][trancheIndex]
          : portfolioFill!.alloc[portfolioIndex][trancheIndex]
    )));

    sleeveFills = portfolios.map((portfolio, portfolioIndex) => {
      // Overridden children keep the amount that was typed, never scaled. When they miss a
      // parent override, the gap is reported on the parent instead of being scaled away.
      const sleeveLocks = portfolio.sleeves.map((sleeve) => tranches.map((tranche, trancheIndex) => {
        if (sleeve.id === portfolio.id) {
          const cell = override(sleeve.id, tranche.id);
          return cell && sleeveEligible(portfolio, sleeve, trancheIndex) && cell.amount != null ? cell.amount : null;
        }
        return childOverride(portfolio, sleeve, trancheIndex);
      }));
      const lockedByTranche = tranches.map((_, trancheIndex) => sum(sleeveLocks.map((row) => row[trancheIndex] || 0)));
      const lockedBySleeve = sleeveLocks.map((row) => sum(row.map((value) => value || 0)));
      const sleeveCaps = sleevePlan?.[portfolioIndex];
      const result = fill({
        targets: tranches.map((_, trancheIndex) => Math.max(0, portfolioAmounts[portfolioIndex][trancheIndex] - lockedByTranche[trancheIndex])),
        weight: portfolio.sleeves.map(sleeveAvailable),
        capTotal: portfolio.sleeves.map((sleeve, sleeveIndex) => Math.max(0, (
          sleeveCaps ? sleeveCaps[sleeveIndex].capTotal : sleeveCap(portfolio, sleeve).value
        ) - lockedBySleeve[sleeveIndex])),
        capPerTranche: sleeveCaps
          ? sleeveCaps.map((plan) => plan.capPerTranche)
          : portfolio.sleeves.map(() => tranches.map(() => Number.POSITIVE_INFINITY)),
        pools: sleeveCaps?.map((plan, sleeveIndex) => poolsAfterLocks(plan.pools, sleeveLocks[sleeveIndex])),
        eligible: portfolio.sleeves.map((sleeve, sleeveIndex) => tranches.map((_, trancheIndex) => (
          sleeveEligible(portfolio, sleeve, trancheIndex) && sleeveLocks[sleeveIndex][trancheIndex] === null
        ))),
      });
      // A parent override is placed in full. What its children's caps cannot take is shared
      // across the children not overridden, by available capital, and the score shows the breach.
      tranches.forEach((_, trancheIndex) => {
        if (locks[portfolioIndex][trancheIndex] === null) return;
        const leftover = result.left[trancheIndex];
        if (leftover <= 1e-6) return;
        const open = portfolio.sleeves
          .map((sleeve, sleeveIndex) => sleeveIndex)
          .filter((sleeveIndex) => sleeveEligible(portfolio, portfolio.sleeves[sleeveIndex], trancheIndex) && sleeveLocks[sleeveIndex][trancheIndex] === null);
        const weight = sum(open.map((sleeveIndex) => Math.max(0, sleeveAvailable(portfolio.sleeves[sleeveIndex]))));
        if (!open.length) return;
        open.forEach((sleeveIndex) => {
          const share = weight > 0 ? Math.max(0, sleeveAvailable(portfolio.sleeves[sleeveIndex])) / weight : 1 / open.length;
          result.alloc[sleeveIndex][trancheIndex] += leftover * share;
        });
        result.left[trancheIndex] = 0;
      });
      return { ...result, locks: sleeveLocks };
    });

    let changed = false;
    portfolios.forEach((portfolio, portfolioIndex) => {
      tranches.forEach((_, trancheIndex) => {
        if (locks[portfolioIndex][trancheIndex] !== null) return;
        const leftover = sleeveFills[portfolioIndex].left[trancheIndex];
        if (leftover > 1e-6) {
          capPerTranche[portfolioIndex][trancheIndex] = Math.max(
            0,
            Math.min(capPerTranche[portfolioIndex][trancheIndex], portfolioFill!.alloc[portfolioIndex][trancheIndex] - leftover),
          );
          const reasons = portfolio.sleeves.flatMap((sleeve, sleeveIndex) => {
            const fillResult = sleeveFills[portfolioIndex];
            const binding = fillResult.flagTotal[sleeveIndex] || fillResult.flagPerTranche[sleeveIndex][trancheIndex];
            if (!binding) return [];
            const planned = sleevePlan?.[portfolioIndex]?.[sleeveIndex];
            if (planned) {
              const reason = fillResult.flagPerTranche[sleeveIndex][trancheIndex]
                ? planned.whyPerTranche[trancheIndex] || planned.totalWhy
                : planned.totalWhy;
              return reason ? [reason] : [];
            }
            return [sleeveCap(portfolio, sleeve).why];
          });
          const unique = [...new Set(reasons)];
          capWhy[portfolioIndex][trancheIndex] = unique.length === 1 ? unique[0] : 'sub-portfolio capacity';
          changed = true;
        }
      });
    });
    if (!changed) break;
  }

  const parentReason = (portfolio: AllocationPortfolio, trancheIndex: number) => {
    const tranche = tranches[trancheIndex];
    const excluded = exclusion(portfolio.id, tranche.id);
    if (excluded) return { kind: 'manual', code: excluded.reason, text: `Excluded: ${reasonLabel(excluded.reason) || 'manual exclusion'}` };
    if (!allowed(portfolio.allowed, tranche.instrumentType)) {
      return { kind: 'mandate', text: portfolio.denyNote || 'Not permitted by mandate' };
    }
    const block = ruleBlock(portfolio, tranche.id);
    if (block) return blockReason(block, 'fund');
    const sleeveBlocks = portfolio.sleeves.map((sleeve) => ruleBlock(sleeve, tranche.id)).filter((item): item is RuleBlock => Boolean(item));
    if (sleeveBlocks.length && portfolio.sleeves.every((sleeve) => !allowed(sleeve.allowed, tranche.instrumentType) || ruleBlock(sleeve, tranche.id) || exclusion(sleeve.id, tranche.id))) {
      const names = [...new Set(sleeveBlocks.map((item) => item.rule))].join(', ');
      return sleeveBlocks.every((item) => item.prohibited)
        ? { kind: 'guideline', text: `${names}: no sub-portfolio may hold ${groupWords(sleeveBlocks[0].group)}` }
        : { kind: 'limit', text: `No sub-portfolio has room under ${names}` };
    }
    return { kind: 'sub', text: 'No sub-portfolio is eligible' };
  };
  const sleeveReason = (portfolio: AllocationPortfolio, sleeve: AllocationSleeve, trancheIndex: number) => {
    const tranche = tranches[trancheIndex];
    const parentExcluded = exclusion(portfolio.id, tranche.id);
    if (parentExcluded) return { kind: 'manual', code: parentExcluded.reason, text: `Fund excluded: ${reasonLabel(parentExcluded.reason) || 'manual exclusion'}` };
    if (!allowed(portfolio.allowed, tranche.instrumentType)) {
      return { kind: 'mandate', text: portfolio.denyNote || 'Fund mandate does not permit this security' };
    }
    if (!allowed(sleeve.allowed, tranche.instrumentType)) {
      return { kind: 'guideline', text: sleeve.denyNote || 'Guidelines do not permit this security' };
    }
    const sleeveExcluded = exclusion(sleeve.id, tranche.id);
    if (sleeveExcluded) {
      return { kind: 'manual', code: sleeveExcluded.reason, text: `Excluded: ${reasonLabel(sleeveExcluded.reason) || 'manager discretion'}` };
    }
    const parentBlock = ruleBlock(portfolio, tranche.id);
    if (parentBlock) return blockReason(parentBlock, 'fund');
    const block = ruleBlock(sleeve, tranche.id);
    if (block) return blockReason(block, 'sleeve');
    return { kind: 'guideline', text: 'Not eligible' };
  };

  const rows = new Map<string, RawRow>();
  const totals = tranches.map(() => 0);

  portfolios.forEach((portfolio, portfolioIndex) => {
    const raw = portfolio.sleeves.map((sleeve, sleeveIndex) => tranches.map((_, trancheIndex) => (
      sleeveFills[portfolioIndex].locks[sleeveIndex][trancheIndex] !== null
        ? sleeveFills[portfolioIndex].locks[sleeveIndex][trancheIndex] as number
        : sleeveFills[portfolioIndex].alloc[sleeveIndex][trancheIndex]
    )));
    const sleeveAmounts = portfolio.sleeves.map(() => tranches.map(() => 0));
    tranches.forEach((_, trancheIndex) => {
      let remainder = Math.round(sum(raw.map((row) => row[trancheIndex])) * 100);
      const fractions: Array<[number, number]> = [];
      raw.forEach((row, sleeveIndex) => {
        if (sleeveFills[portfolioIndex].locks[sleeveIndex][trancheIndex] !== null) {
          const cents = Math.round(row[trancheIndex] * 100);
          sleeveAmounts[sleeveIndex][trancheIndex] = cents;
          remainder -= cents;
        } else {
          const cents = Math.floor(row[trancheIndex] * 100 + 1e-9);
          sleeveAmounts[sleeveIndex][trancheIndex] = cents;
          remainder -= cents;
          fractions.push([sleeveIndex, row[trancheIndex] * 100 - cents]);
        }
      });
      fractions.sort((left, right) => right[1] - left[1]);
      for (let index = 0; index < fractions.length && remainder > 0; index += 1) {
        sleeveAmounts[fractions[index][0]][trancheIndex] += 1;
        remainder -= 1;
      }
      sleeveAmounts.forEach((row) => {
        row[trancheIndex] = row[trancheIndex] / 100;
      });
    });
    // An overridden parent shows the amount typed; any other parent is the sum of its children.
    const parentLocked = (trancheIndex: number) => locks[portfolioIndex][trancheIndex] !== null;
    const amounts = tranches.map((_, trancheIndex) => (
      parentLocked(trancheIndex)
        ? portfolioAmounts[portfolioIndex][trancheIndex]
        : sum(sleeveAmounts.map((row) => row[trancheIndex]))
    ));
    const imbalance = tranches.map((_, trancheIndex) => (
      parentLocked(trancheIndex)
      && Math.abs(sum(sleeveAmounts.map((row) => row[trancheIndex])) - portfolioAmounts[portfolioIndex][trancheIndex]) > 0.01
    ));
    const eligible = tranches.map((_, trancheIndex) => portfolioEligible(portfolio, trancheIndex));
    const cap = portfolioCap(portfolio);
    rows.set(portfolio.id, {
      fundId: portfolio.id,
      amounts,
      eligible,
      available: portfolioAvailable(portfolio),
      excludedEntirely: exclusion(portfolio.id, '*'),
      override: tranches.map((tranche, trancheIndex) => (eligible[trancheIndex] ? override(portfolio.id, tranche.id) : null)),
      why: tranches.map((_, trancheIndex) => (eligible[trancheIndex] ? null : parentReason(portfolio, trancheIndex))),
      imbalance,
      cap: tranches.map((_, trancheIndex) => {
        if (!eligible[trancheIndex] || locks[portfolioIndex][trancheIndex] !== null) return null;
        if (portfolioFill!.flagPerTranche[portfolioIndex][trancheIndex]) return capWhy[portfolioIndex][trancheIndex] || null;
        if (portfolioFill!.flagTotal[portfolioIndex] && amounts[trancheIndex] > 0) {
          return compliancePlan ? compliancePlan[portfolioIndex].totalWhy : cap.why;
        }
        return null;
      }),
    });
    portfolio.sleeves.forEach((sleeve, sleeveIndex) => {
      if (sleeve.id === portfolio.id) return;
      const sleeveEligibleFlags = tranches.map((_, trancheIndex) => sleeveEligible(portfolio, sleeve, trancheIndex));
      const sleeveCapResult = sleeveCap(portfolio, sleeve);
      rows.set(sleeve.id, {
        fundId: sleeve.id,
        amounts: sleeveAmounts[sleeveIndex],
        eligible: sleeveEligibleFlags,
        available: sleeveAvailable(sleeve),
        excludedEntirely: exclusion(sleeve.id, '*'),
        override: tranches.map((tranche, trancheIndex) => (sleeveEligibleFlags[trancheIndex] ? override(sleeve.id, tranche.id) : null)),
        why: tranches.map((_, trancheIndex) => (sleeveEligibleFlags[trancheIndex] ? null : sleeveReason(portfolio, sleeve, trancheIndex))),
        imbalance: tranches.map(() => false),
        cap: tranches.map((_, trancheIndex) => {
          const fillResult = sleeveFills[portfolioIndex];
          if (!sleeveEligibleFlags[trancheIndex] || fillResult.locks[sleeveIndex][trancheIndex] !== null) return null;
          if (sleeveAmounts[sleeveIndex][trancheIndex] <= 0) return null;
          const planned = sleevePlan?.[portfolioIndex]?.[sleeveIndex];
          if (fillResult.flagPerTranche[sleeveIndex][trancheIndex]) {
            return planned?.whyPerTranche[trancheIndex] || planned?.totalWhy || null;
          }
          if (fillResult.flagTotal[sleeveIndex]) return planned?.totalWhy || sleeveCapResult.why;
          return null;
        }),
      });
    });
    tranches.forEach((_, trancheIndex) => {
      totals[trancheIndex] += amounts[trancheIndex];
    });
  });

  return { targets, rows, totals };
}

function cellFrom(
  trancheId: string,
  raw: RawRow,
  system: RawRow | undefined,
  trancheIndex: number,
): AllocationCellResult {
  const systemAmount = system && system.eligible[trancheIndex] ? system.amounts[trancheIndex] : 0;
  const why = raw.why[trancheIndex];
  const cellOverride = raw.override[trancheIndex];
  return {
    trancheId,
    eligible: raw.eligible[trancheIndex],
    amount: raw.amounts[trancheIndex],
    systemAmount,
    capReason: raw.cap[trancheIndex],
    imbalance: Boolean(raw.imbalance[trancheIndex]),
    exclusionKind: why ? why.kind : null,
    exclusionCode: why?.code || null,
    exclusionText: why ? why.text : null,
    overridden: Boolean(cellOverride && !cellOverride.saved),
    reasonCode: cellOverride?.reason || why?.code || null,
  };
}

export function allocate(request: AllocationRequest): AllocationResult {
  const adjustments = request.adjustments || [];
  const final = compute(request, adjustments);
  const system = adjustments.length ? compute(request, []) : final;
  const rows: AllocationRowResult[] = [];

  for (const portfolio of request.portfolios) {
    const portfolioRow = final.rows.get(portfolio.id);
    if (!portfolioRow) continue;
    const systemRow = system.rows.get(portfolio.id);
    rows.push({
      fundId: portfolio.id,
      fundName: portfolio.name,
      parentFundId: null,
      level: 'PORTFOLIO',
      availableCapital: portfolioRow.available,
      nav: portfolio.nav,
      total: sum(portfolioRow.amounts),
      cells: request.tranches.map((tranche, index) => cellFrom(tranche.id, portfolioRow, systemRow, index)),
    });
    for (const sleeve of portfolio.sleeves) {
      if (sleeve.id === portfolio.id) continue;
      const sleeveRow = final.rows.get(sleeve.id);
      if (!sleeveRow) continue;
      rows.push({
        fundId: sleeve.id,
        fundName: sleeve.name,
        parentFundId: portfolio.id,
        level: 'SLEEVE',
        availableCapital: sleeveRow.available,
        nav: sleeve.nav,
        total: sum(sleeveRow.amounts),
        cells: request.tranches.map((tranche, index) => cellFrom(tranche.id, sleeveRow, system.rows.get(sleeve.id), index)),
      });
    }
  }

  const facilitySize = sum(request.tranches.map((tranche) => tranche.size));
  const targetHold = sum(final.targets);
  const allocated = sum(final.totals);
  return {
    facilitySize,
    targetHold,
    allocated,
    unallocated: targetHold - allocated,
    tranches: request.tranches.map((tranche, index) => ({
      id: tranche.id,
      name: tranche.name,
      size: tranche.size,
      holdPct: tranche.holdPct,
      unfunded: tranche.unfunded,
      instrumentType: tranche.instrumentType,
      targetAmount: final.targets[index],
      allocated: final.totals[index] || 0,
    })),
    rows,
  };
}
