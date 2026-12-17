/**
 * What every tab tells the assistant, open or not (docs/SURFACE_TABS.md). Each tab's data is built
 * from the same fund home the tab draws, for the node selected in the tree, with the user's dates
 * applied. No React: the assistant's reader (read_surface) builds the same tabs on the server from
 * the same load.
 */
import type { SurfaceTabPayload, SurfacePaneSummary } from '@tapestrai/surface-sdk';
import type { FigureValue, Home, Position, Rollup } from './data';
import { select, type Selection } from './tree';

export const TABS = ['overview', 'holdings', 'compliance'] as const;
export type TabKey = (typeof TABS)[number];

export const TAB_INFO: Record<TabKey, { label: string; purpose: string; howToRead: string }> = {
  overview: {
    label: 'Overview',
    purpose: 'The selected level of the fund (the fund, a strategy, a deal or a position): its market value, cost, unrealized, income, gross IRR and share of NAV, its own figures for its kind of lending, and what sits under it.',
    howToRead: 'Money is in the fund\'s currency. navSharePct is market value over the fund\'s NAV. grossIrrPct is weighted by market value over the positions that have one. Own figures depend on the strategy: corporate lending shows net leverage, interest cover (both multiples, MV-weighted) and borrower EBITDA (summed); asset-based lending shows advance rate; real estate lending shows loan to value and debt service cover. A figure no deal has a value for is left out. hasStrategyLevel false means every deal is one strategy, so the fund has no strategy level and its deals sit straight under it.',
  },
  holdings: {
    label: 'Holdings',
    purpose: 'Every position under the selected level, with its deal, strategy, holding fund, market value, cost, unrealized, share of NAV and gross IRR, largest first.',
    howToRead: 'Positions are the fund\'s own and its sleeves\' (child funds). Hypothetical (pro forma) positions are left out. dealSharePct is the position\'s market value over all the fund holds in that deal. Rows past the first 60 are counted in more.',
  },
  compliance: {
    label: 'Compliance',
    purpose: 'Tools > Compliance\'s Results for the fund and the funds under it, whichever level is selected in the tree: each rule they are scored for, with its warning, limit, result, status and capacity.',
    howToRead: 'Compliance is scored on the fund and its sleeves, not on a strategy, deal or position, so this tab is the same at every level of the tree. See the data\'s own howToRead from the Compliance page.',
  },
};

const round = (value: number | null | undefined, digits = 2) => (value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits)));

const rollupData = (r: Rollup | null) => r && ({
  marketValue: round(r.marketValue, 0), cost: round(r.cost, 0), unrealized: round(r.unrealized, 0), income: round(r.income, 0),
  grossIrrPct: round(r.grossIrr), navSharePct: round(r.navShare), positions: r.positions, deals: r.deals,
});

const figureData = (figures: FigureValue[]) => figures.map((f) => ({
  figure: f.label, value: round(f.value, f.unit === 'currency' ? 0 : 2), unit: f.unit, how: f.how === 'SUM' ? 'summed over deals' : 'weighted by market value held',
  dealsWithValue: f.dealsWithValue, deals: f.deals,
}));

const positionRow = (p: Position, home: Home) => ({
  position: p.name, deal: home.deals.find((d) => d.id === p.dealId)?.name ?? null, holdingFund: p.holdingFundName,
  marketValue: round(p.marketValue, 0), cost: round(p.cost, 0), unrealized: round(p.unrealized, 0), navSharePct: round(p.navShare),
  dealSharePct: round(p.dealShare), grossIrrPct: round(p.grossIrr), coupon: p.coupon, mark: round(p.mark), instrument: p.instrument,
});

function overviewData(home: Home, at: Selection): Record<string, unknown> {
  const base = {
    fund: home.fund.name, asOfDate: home.asOfDate, level: at.kind, selected: at.label,
    hasStrategyLevel: home.levels.strategy, shapeFacts: home.shape,
  };
  if (at.kind === 'fund') {
    return {
      ...base,
      nav: round(home.fund.nav, 0), cash: round(home.fund.cash, 0), sleeves: home.fund.sleeves.map((s) => s.name),
      ...rollupData(home.total),
      strategies: home.strategies.map((s) => ({ strategy: s.label, ...rollupData(s.rollup), ownFigures: figureData(s.figures) })),
      largestDeals: home.deals.slice(0, 10).map((d) => ({ deal: d.name, strategy: d.strategyLabel, ...rollupData(d.rollup) })),
    };
  }
  if (at.kind === 'strategy' && at.strategy) {
    return {
      ...base, ...rollupData(at.rollup), ownFigures: figureData(at.strategy.figures),
      deals: home.deals.filter((d) => at.strategy?.dealIds.includes(d.id)).map((d) => ({ deal: d.name, sector: d.sector, ...rollupData(d.rollup), ownFigures: figureData(d.figures) })),
    };
  }
  if (at.kind === 'deal' && at.deal) {
    return {
      ...base, strategy: at.deal.strategyLabel, sector: at.deal.sector, ...rollupData(at.rollup), ownFigures: figureData(at.deal.figures),
      positions: at.positions.map((p) => positionRow(p, home)),
    };
  }
  if (at.kind === 'position' && at.position) {
    return { ...base, strategy: at.strategy?.label ?? null, ...positionRow(at.position, home) };
  }
  return base;
}

/** Every tab's payload for the node selected (the fund when none is). Null while the book loads. */
export function buildTabs(input: {
  home: Home | null;
  node?: string | null;
  /** Tools > Compliance's Results for the fund and its sleeves, as the platform builds it (host.useComplianceResults). */
  compliance?: SurfaceTabPayload | null;
}): Record<TabKey, SurfaceTabPayload> {
  const { home, compliance = null } = input;
  const at = home ? select(home, input.node ?? null) : null;
  const holdings = at ? at.positions : [];
  return {
    overview: { ...TAB_INFO.overview, data: home && at ? overviewData(home, at) : null },
    holdings: {
      ...TAB_INFO.holdings,
      data: home && at ? {
        selected: at.label, level: at.kind, positions: holdings.length,
        rows: holdings.slice(0, 60).map((p) => positionRow(p, home)),
        more: Math.max(0, holdings.length - 60),
      } : null,
    },
    compliance: {
      ...TAB_INFO.compliance,
      howToRead: [TAB_INFO.compliance.howToRead.replace(' See the data\'s own howToRead from the Compliance page.', ''), compliance?.howToRead].filter(Boolean).join(' '),
      data: compliance?.data ?? null,
    },
  };
}

/**
 * What the Outlook pane shows for a fund on this surface (pane summary, docs/SURFACE_TABS.md), by tab,
 * from the fund-level data buildTabs publishes. The server reader adds Compliance after these.
 */
export const PANE: SurfacePaneSummary = {
  overview: [
    { label: 'NAV', path: 'nav', format: 'amount' },
    { label: 'Market value', path: 'marketValue', format: 'amount' },
    { label: 'Cost', path: 'cost', format: 'amount' },
    { label: 'Unrealized', path: 'unrealized', format: 'amount' },
    { label: 'Income', path: 'income', format: 'amount' },
    { label: 'Gross IRR', path: 'grossIrrPct', format: 'percent' },
    { label: 'Deals', path: 'deals', format: 'number' },
    { label: 'Positions', path: 'positions', format: 'number' },
  ],
  holdings: [
    { label: 'Positions', path: 'positions', format: 'number' },
    { label: 'Largest position', path: 'rows.0.position' },
    { label: 'Its market value', path: 'rows.0.marketValue', format: 'amount' },
    { label: 'Its share of NAV', path: 'rows.0.navSharePct', format: 'percent' },
  ],
};
