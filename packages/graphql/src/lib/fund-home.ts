/**
 * The fund home (surfaces/fund-home): a fund's book as one tree, fund > strategy > deal >
 * position, with each level's figures worked out here so the page, the assistant's reader and the
 * tests share one copy (docs/SURFACE_SHAPE.md).
 *
 * The tree follows what the fund holds. A fund whose deals are all one strategy has no strategy
 * level. Each strategy shows the figures of its kind of lending (FIGURE_SETS) and no other, and a
 * figure no deal has a value for is left out.
 */

export type Unit = 'currency' | 'percent' | 'multiple';
export type Weighting = 'MV_WEIGHTED' | 'SUM';

export interface FigureDef {
  attributeCode: string;
  label: string;
  unit: Unit;
  how: Weighting;
}

export interface FigureSet {
  key: string;
  label: string;
  /** DEAL_STRATEGY codes whose deals are read this way. */
  strategies: string[];
  figures: FigureDef[];
}

/**
 * How each kind of lending is read. Corporate lending is read on the borrower's earnings,
 * asset-based lending on its collateral, real estate lending on the property's value and income.
 * A strategy code not listed here gets no figure set: only the figures every level has.
 */
export const FIGURE_SETS: FigureSet[] = [
  {
    key: 'corporate',
    label: 'Corporate credit',
    strategies: ['DIRECT_LENDING', 'OPPORTUNISTIC_CREDIT', 'SPECIAL_SITUATIONS'],
    figures: [
      { attributeCode: 'DEAL_LEVERAGE_TOTAL', label: 'Net leverage', unit: 'multiple', how: 'MV_WEIGHTED' },
      { attributeCode: 'DEAL_INTEREST_COVERAGE', label: 'Interest cover', unit: 'multiple', how: 'MV_WEIGHTED' },
      { attributeCode: 'DEAL_EBITDA', label: 'Borrower EBITDA', unit: 'currency', how: 'SUM' },
    ],
  },
  {
    key: 'asset-based',
    label: 'Asset-based',
    strategies: ['ASSET_BASED_FINANCE'],
    figures: [
      { attributeCode: 'DEAL_ADVANCE_RATE', label: 'Advance rate', unit: 'percent', how: 'MV_WEIGHTED' },
    ],
  },
  {
    key: 'real-estate',
    label: 'Real estate credit',
    strategies: ['REAL_ESTATE_CREDIT'],
    figures: [
      { attributeCode: 'DEAL_LTV', label: 'Loan to value', unit: 'percent', how: 'MV_WEIGHTED' },
      { attributeCode: 'DEAL_DSCR', label: 'Debt service cover', unit: 'multiple', how: 'MV_WEIGHTED' },
    ],
  },
];

export const FIGURE_ATTRIBUTES = [...new Set(FIGURE_SETS.flatMap((set) => set.figures.map((figure) => figure.attributeCode)))];

export function figureSetFor(strategy: string | null): FigureSet | null {
  if (!strategy) return null;
  return FIGURE_SETS.find((set) => set.strategies.includes(strategy)) ?? null;
}

/** "DIRECT_LENDING" -> "Direct lending". */
export function strategyLabel(code: string | null): string {
  if (!code) return 'Not linked to a deal';
  const words = code.toLowerCase().split('_').filter(Boolean);
  return words.map((word, index) => (index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word)).join(' ');
}

// ---------- inputs ----------

export interface HomePositionInput {
  id: string;
  code: string;
  name: string;
  /** The fund that holds it: the fund itself or one of its sleeves. */
  holdingFundId: string;
  dealId: string | null;
  marketValue: number | null;
  cost: number | null;
  income: number | null;
  grossIrr: number | null;
  coupon: string | null;
  mark: number | null;
  instrument: string | null;
}

export interface HomeDealInput {
  id: string;
  code: string;
  name: string;
  strategy: string | null;
  sector: string | null;
  /** Figure attribute code -> value, for the attributes in FIGURE_ATTRIBUTES. */
  figures: Record<string, number | null>;
}

export interface HomeInput {
  asOfDate: string;
  knowledgeDate: string;
  fund: { id: string; code: string; name: string; nav: number | null; cash: number | null };
  sleeves: Array<{ id: string; code: string; name: string }>;
  positions: HomePositionInput[];
  deals: HomeDealInput[];
  shape: Record<string, unknown>;
}

// ---------- outputs ----------

export interface Rollup {
  marketValue: number;
  cost: number;
  unrealized: number;
  income: number;
  /** Gross IRR weighted by market value, over the positions that have one. */
  grossIrr: number | null;
  positions: number;
  deals: number;
  /** Market value over the fund's NAV, in percent. */
  navShare: number | null;
}

export interface FigureValue extends FigureDef {
  value: number;
  /** Deals with a value, of the deals in the group. */
  dealsWithValue: number;
  deals: number;
}

export interface HomeStrategy {
  code: string | null;
  label: string;
  figureSet: string | null;
  rollup: Rollup;
  figures: FigureValue[];
  dealIds: string[];
  /** Positions held with no deal on file. Only in the group whose code is null. */
  positionIds: string[];
}

export interface HomeDeal {
  id: string;
  code: string;
  name: string;
  strategy: string | null;
  strategyLabel: string;
  sector: string | null;
  figureSet: string | null;
  rollup: Rollup;
  figures: FigureValue[];
  positionIds: string[];
}

export interface HomePosition extends HomePositionInput {
  holdingFundName: string;
  unrealized: number | null;
  navShare: number | null;
  dealShare: number | null;
}

export interface FundHome {
  asOfDate: string;
  knowledgeDate: string;
  fund: HomeInput['fund'] & { sleeves: HomeInput['sleeves'] };
  shape: Record<string, unknown>;
  /** Which tree levels the fund has. strategy is false when every deal is one strategy. */
  levels: { strategy: boolean };
  total: Rollup;
  strategies: HomeStrategy[];
  deals: HomeDeal[];
  positions: HomePosition[];
}

const sum = (values: Array<number | null | undefined>) => values.reduce<number>((total, value) => total + (value ?? 0), 0);

export function rollup(positions: HomePositionInput[], nav: number | null, deals: number): Rollup {
  const marketValue = sum(positions.map((p) => p.marketValue));
  const cost = sum(positions.map((p) => p.cost));
  const weighted = positions.filter((p) => p.grossIrr != null && (p.marketValue ?? 0) > 0);
  const weight = sum(weighted.map((p) => p.marketValue));
  return {
    marketValue,
    cost,
    unrealized: marketValue - cost,
    income: sum(positions.map((p) => p.income)),
    grossIrr: weight > 0 ? sum(weighted.map((p) => (p.grossIrr as number) * (p.marketValue as number))) / weight : null,
    positions: positions.length,
    deals,
    navShare: nav && nav > 0 ? (marketValue / nav) * 100 : null,
  };
}

/** A figure set's figures over a group of deals, each deal weighted by the market value held in it. */
export function figuresFor(set: FigureSet | null, deals: Array<{ deal: HomeDealInput; marketValue: number }>): FigureValue[] {
  if (!set) return [];
  const out: FigureValue[] = [];
  for (const figure of set.figures) {
    const having = deals.filter(({ deal }) => deal.figures[figure.attributeCode] != null);
    if (!having.length) continue;
    let value: number | null;
    if (figure.how === 'SUM') value = sum(having.map(({ deal }) => deal.figures[figure.attributeCode]));
    else {
      const weight = sum(having.map(({ marketValue }) => marketValue));
      value = weight > 0
        ? sum(having.map(({ deal, marketValue }) => (deal.figures[figure.attributeCode] as number) * marketValue)) / weight
        : sum(having.map(({ deal }) => deal.figures[figure.attributeCode])) / having.length;
    }
    if (value == null || !Number.isFinite(value)) continue;
    out.push({ ...figure, value, dealsWithValue: having.length, deals: deals.length });
  }
  return out;
}

const byValue = <T extends { rollup: Rollup; label?: string; name?: string }>(a: T, b: T) =>
  b.rollup.marketValue - a.rollup.marketValue || String(a.label ?? a.name).localeCompare(String(b.label ?? b.name));

export function buildFundHome(input: HomeInput): FundHome {
  const nav = input.fund.nav;
  const fundNames = new Map<string, string>([[input.fund.id, input.fund.name], ...input.sleeves.map((s) => [s.id, s.name] as [string, string])]);
  const dealById = new Map(input.deals.map((deal) => [deal.id, deal]));
  // A position whose deal is not among the deals read is treated as having none.
  const positionsIn = input.positions.map((p) => (p.dealId && !dealById.has(p.dealId) ? { ...p, dealId: null } : p));

  const byDeal = new Map<string, HomePositionInput[]>();
  for (const position of positionsIn) {
    if (!position.dealId) continue;
    const list = byDeal.get(position.dealId) ?? [];
    list.push(position);
    byDeal.set(position.dealId, list);
  }

  const deals: HomeDeal[] = [...byDeal.entries()].map(([dealId, held]) => {
    const deal = dealById.get(dealId) as HomeDealInput;
    const set = figureSetFor(deal.strategy);
    const r = rollup(held, nav, 1);
    return {
      id: deal.id, code: deal.code, name: deal.name, strategy: deal.strategy, strategyLabel: strategyLabel(deal.strategy),
      sector: deal.sector, figureSet: set?.key ?? null, rollup: r,
      figures: figuresFor(set, [{ deal, marketValue: r.marketValue }]),
      positionIds: held.map((p) => p.id),
    };
  }).sort(byValue);

  const groups = new Map<string | null, HomeDeal[]>();
  for (const deal of deals) {
    const list = groups.get(deal.strategy) ?? [];
    list.push(deal);
    groups.set(deal.strategy, list);
  }
  const loose = positionsIn.filter((p) => !p.dealId);

  const strategies: HomeStrategy[] = [...groups.entries()].map(([code, inGroup]) => {
    const set = figureSetFor(code);
    const held = inGroup.flatMap((deal) => byDeal.get(deal.id) ?? []);
    return {
      code, label: strategyLabel(code), figureSet: set?.key ?? null,
      rollup: rollup(held, nav, inGroup.length),
      figures: figuresFor(set, inGroup.map((deal) => ({ deal: dealById.get(deal.id) as HomeDealInput, marketValue: deal.rollup.marketValue }))),
      dealIds: inGroup.map((deal) => deal.id),
      positionIds: [],
    };
  }).sort(byValue);
  if (loose.length) {
    const nullGroup = strategies.find((s) => s.code === null);
    if (nullGroup) nullGroup.positionIds = loose.map((p) => p.id);
    else strategies.push({ code: null, label: strategyLabel(null), figureSet: null, rollup: rollup(loose, nav, 0), figures: [], dealIds: [], positionIds: loose.map((p) => p.id) });
  }

  const dealMv = new Map(deals.map((deal) => [deal.id, deal.rollup.marketValue]));
  const positions: HomePosition[] = positionsIn.map((p) => {
    const inDeal = p.dealId ? dealMv.get(p.dealId) ?? 0 : 0;
    return {
      ...p,
      holdingFundName: fundNames.get(p.holdingFundId) ?? '',
      unrealized: p.marketValue != null && p.cost != null ? p.marketValue - p.cost : null,
      navShare: nav && nav > 0 && p.marketValue != null ? (p.marketValue / nav) * 100 : null,
      dealShare: inDeal > 0 && p.marketValue != null ? (p.marketValue / inDeal) * 100 : null,
    };
  }).sort((a, b) => (b.marketValue ?? 0) - (a.marketValue ?? 0) || a.name.localeCompare(b.name));

  const named = strategies.filter((s) => s.code !== null);
  return {
    asOfDate: input.asOfDate,
    knowledgeDate: input.knowledgeDate,
    fund: { ...input.fund, sleeves: input.sleeves },
    shape: input.shape,
    levels: { strategy: named.length > 1 },
    total: rollup(positionsIn, nav, deals.length),
    strategies,
    deals,
    positions,
  };
}
