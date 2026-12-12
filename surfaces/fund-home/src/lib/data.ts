/**
 * Reads one fund through the public GraphQL schema (`fundHome`), with the user's As Of and
 * Knowledge dates. Every figure is worked out by the platform (packages/graphql/src/lib/fund-home.ts);
 * the surface only arranges what comes back. The types mirror that module's JSON.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';

export type Unit = 'currency' | 'percent' | 'multiple';

export interface Rollup {
  marketValue: number;
  cost: number;
  unrealized: number;
  income: number;
  grossIrr: number | null;
  positions: number;
  deals: number;
  navShare: number | null;
}

export interface FigureValue {
  attributeCode: string;
  label: string;
  unit: Unit;
  how: 'MV_WEIGHTED' | 'SUM';
  value: number;
  dealsWithValue: number;
  deals: number;
}

export interface Strategy {
  code: string | null;
  label: string;
  figureSet: string | null;
  rollup: Rollup;
  figures: FigureValue[];
  dealIds: string[];
  positionIds: string[];
}

export interface Deal {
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

export interface Position {
  id: string;
  code: string;
  name: string;
  holdingFundId: string;
  holdingFundName: string;
  dealId: string | null;
  marketValue: number | null;
  cost: number | null;
  income: number | null;
  grossIrr: number | null;
  coupon: string | null;
  mark: number | null;
  instrument: string | null;
  unrealized: number | null;
  navShare: number | null;
  dealShare: number | null;
}

export interface Home {
  asOfDate: string;
  knowledgeDate: string;
  fund: { id: string; code: string; name: string; nav: number | null; cash: number | null; sleeves: Array<{ id: string; code: string; name: string }> };
  shape: Record<string, unknown>;
  levels: { strategy: boolean };
  total: Rollup;
  strategies: Strategy[];
  deals: Deal[];
  positions: Position[];
}

/** The attribute each stored value is read from (packages/graphql/src/lib/fund-home-store.ts HOME_ATTR). */
export const ATTR = {
  fund: { nav: 'NAV', cash: 'FUND_CASH_BALANCE' },
  position: {
    marketValue: 'MARKET_VALUE', cost: 'POSITION_COST', income: 'POSITION_INCOME', grossIrr: 'POSITION_GROSS_IRR',
    coupon: 'POSITION_COUPON', mark: 'POSITION_MARK', instrument: 'POSITION_STRATEGY',
  },
  deal: { strategy: 'DEAL_STRATEGY', sector: 'DEAL_SECTOR' },
} as const;

export const HOME_QUERY = `query FundHome($fundId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
  fundHome(fundId: $fundId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;

/** The variables the page and the assistant's reader both send, so a prefetch and the page share one cached answer. */
export const homeVariables = (host: Pick<SurfaceHost, 'asOfDate' | 'knowledgeDate'>, fundId: string) => ({
  fundId, asOfDate: host.asOfDate, knowledgeDate: host.knowledgeDate,
});

export async function loadHome(host: SurfaceHost, fundId: string): Promise<{ home?: Home; error?: string }> {
  const result = await host.query<{ fundHome: Home }>(HOME_QUERY, homeVariables(host, fundId), 'cache-first');
  if (result.error) return { error: result.error.message };
  return { home: result.data?.fundHome };
}
