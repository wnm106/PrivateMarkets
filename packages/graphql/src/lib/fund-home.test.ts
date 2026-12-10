import { describe, expect, it } from 'vitest';
import { buildFundHome, figuresFor, FIGURE_SETS, strategyLabel, type HomeDealInput, type HomeInput, type HomePositionInput } from './fund-home';

const pos = (id: string, dealId: string | null, mv: number, extra: Partial<HomePositionInput> = {}): HomePositionInput => ({
  id, code: id.toUpperCase(), name: `Position ${id}`, holdingFundId: 'f', dealId, marketValue: mv, cost: mv - 1,
  income: 0.5, grossIrr: 10, coupon: null, mark: null, instrument: null, ...extra,
});
const deal = (id: string, strategy: string | null, figures: Record<string, number | null> = {}): HomeDealInput => ({
  id, code: id.toUpperCase(), name: `Deal ${id}`, strategy, sector: null, figures,
});
const input = (positions: HomePositionInput[], deals: HomeDealInput[]): HomeInput => ({
  asOfDate: '2026-11-30', knowledgeDate: '2026-12-09T00:00:00Z',
  fund: { id: 'f', code: 'F', name: 'Fund', nav: 200, cash: 10 }, sleeves: [], positions, deals, shape: {},
});

describe('fund home levels', () => {
  it('has a strategy level only when the fund holds more than one strategy', () => {
    const one = buildFundHome(input([pos('a', 'd1', 50), pos('b', 'd2', 30)], [deal('d1', 'DIRECT_LENDING'), deal('d2', 'DIRECT_LENDING')]));
    expect(one.levels.strategy).toBe(false);
    expect(one.strategies.map((s) => s.code)).toEqual(['DIRECT_LENDING']);

    const three = buildFundHome(input(
      [pos('a', 'd1', 50), pos('b', 'd2', 30), pos('c', 'd3', 20)],
      [deal('d1', 'DIRECT_LENDING'), deal('d2', 'ASSET_BASED_FINANCE'), deal('d3', 'REAL_ESTATE_CREDIT')],
    ));
    expect(three.levels.strategy).toBe(true);
    expect(three.strategies.map((s) => s.figureSet)).toEqual(['corporate', 'asset-based', 'real-estate']);
  });

  it('keeps positions with no deal in their own group, which does not make a second strategy', () => {
    const home = buildFundHome(input([pos('a', 'd1', 50), pos('loose', null, 5)], [deal('d1', 'DIRECT_LENDING')]));
    expect(home.levels.strategy).toBe(false);
    const nullGroup = home.strategies.find((s) => s.code === null);
    expect(nullGroup?.positionIds).toEqual(['loose']);
    expect(nullGroup?.label).toBe('Not linked to a deal');
    expect(home.total.positions).toBe(2);
  });
});

describe('fund home figures', () => {
  it('rolls market value, cost and NAV share up each level', () => {
    const home = buildFundHome(input([pos('a', 'd1', 60), pos('b', 'd1', 40)], [deal('d1', 'DIRECT_LENDING')]));
    expect(home.total.marketValue).toBe(100);
    expect(home.total.unrealized).toBe(2);
    expect(home.total.navShare).toBe(50);
    expect(home.deals[0].rollup.positions).toBe(2);
    expect(home.positions.find((p) => p.id === 'a')?.dealShare).toBe(60);
  });

  it('weights a figure by the market value held in each deal, and sums a SUM figure', () => {
    const set = FIGURE_SETS.find((s) => s.key === 'corporate') ?? null;
    const out = figuresFor(set, [
      { deal: deal('d1', 'DIRECT_LENDING', { DEAL_LEVERAGE_TOTAL: 4, DEAL_EBITDA: 100 }), marketValue: 75 },
      { deal: deal('d2', 'DIRECT_LENDING', { DEAL_LEVERAGE_TOTAL: 8, DEAL_EBITDA: 50 }), marketValue: 25 },
    ]);
    expect(out.find((f) => f.attributeCode === 'DEAL_LEVERAGE_TOTAL')?.value).toBe(5);
    expect(out.find((f) => f.attributeCode === 'DEAL_EBITDA')?.value).toBe(150);
  });

  it('leaves out a figure no deal has a value for, and gives an unknown strategy no figures', () => {
    const corporate = FIGURE_SETS.find((s) => s.key === 'corporate') ?? null;
    const out = figuresFor(corporate, [{ deal: deal('d1', 'DIRECT_LENDING', { DEAL_LEVERAGE_TOTAL: 5 }), marketValue: 10 }]);
    expect(out.map((f) => f.attributeCode)).toEqual(['DEAL_LEVERAGE_TOTAL']);
    const home = buildFundHome(input([pos('a', 'd1', 10)], [deal('d1', 'VENTURE_DEBT', { DEAL_LEVERAGE_TOTAL: 5 })]));
    expect(home.strategies[0].figureSet).toBeNull();
    expect(home.strategies[0].figures).toEqual([]);
  });

  it('labels strategy codes in sentence case', () => {
    expect(strategyLabel('REAL_ESTATE_CREDIT')).toBe('Real estate credit');
  });
});
