import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  baseName, buildStack, debtBreaks, defaultPeriod, stackSeries, trancheAmount, trancheHistory,
  type StackPeriodInput, type StackTrancheInput,
} from './capital-structure';

function tranche(id: string, priority: number | null, outstanding: number, extra: Partial<StackTrancheInput> = {}): StackTrancheInput {
  return {
    id, name: id, priority, lien: null, isEquity: false, holder: null,
    commitment: outstanding, outstanding, coupon: null, securityId: null, ...extra,
  };
}

function period(tranches: StackTrancheInput[], extra: Partial<StackPeriodInput> = {}): StackPeriodInput {
  return {
    structureId: 's1', structureName: 'Stack', statementId: 'p1', end: '2026-09-30',
    enterpriseValue: 400, valuationBasis: '10x', ltmEbitda: 40, cash: 20, statementDebt: 200,
    tranches, ...extra,
  };
}

describe('capital structure', () => {
  const stack = period([
    tranche('tl', 1, 150, { lien: '1st lien senior secured' }),
    tranche('rcf', 1, 0, { commitment: 30, lien: '1st lien senior secured' }),
    tranche('mezz', 3, 50, { lien: 'Subordinated' }),
    tranche('common', 5, 190, { isEquity: true, lien: 'Common equity' }),
    tranche('warrant', 5, 10, { isEquity: true, lien: 'Common equity' }),
  ]);

  it('attaches each level at the levels senior to it and detaches after its own amount', () => {
    const view = buildStack(stack);
    assert.deepEqual(view.levels.map((level) => [level.level, level.attach, level.detach]), [[1, 0, 150], [2, 150, 200], [3, 200, 400]]);
    assert.equal(view.levels[1].attachTurns, 150 / 40);
    assert.equal(view.levels[1].detachShare, 0.5);
    assert.equal(view.levels[1].cushion, 200);
    assert.equal(view.levels[2].cushion, 0);
  });

  it('gives pari passu tranches the level\'s points and their share of it', () => {
    const view = buildStack(stack);
    const [first] = view.levels;
    assert.equal(first.tranches.length, 2);
    for (const item of first.tranches) {
      assert.equal(item.attach, 0);
      assert.equal(item.detach, 150);
    }
    assert.equal(first.tranches.find((item) => item.id === 'tl')?.shareOfLevel, 1);
    assert.equal(first.tranches.find((item) => item.id === 'rcf')?.undrawn, 30);
  });

  it('counts undrawn commitments only on the committed basis, and never for equity', () => {
    const drawn = buildStack(stack, 'drawn');
    const committed = buildStack(stack, 'committed');
    assert.equal(drawn.totalDebt, 200);
    assert.equal(committed.totalDebt, 230);
    assert.equal(committed.levels[1].attach, 180);
    assert.equal(trancheAmount(tranche('pe', 4, 20, { isEquity: true, commitment: 50 }), 'committed'), 20);
  });

  it('works out leverage through each debt level, total and net of cash', () => {
    const view = buildStack(stack);
    assert.deepEqual(view.leverage.map((row) => [row.label, row.turns]), [
      ['Through level 1 (1st lien senior secured)', 150 / 40],
      ['Total debt', 5],
      ['Net of cash', 4.5],
    ]);
    assert.equal(view.levels[2].leverageThrough, null);
    assert.equal(view.evMultiple, 10);
  });

  it('measures shares against debt plus equity when there is no enterprise value', () => {
    const view = buildStack({ ...stack, enterpriseValue: null });
    assert.equal(view.valueBaseLabel, 'total capitalization');
    assert.equal(view.valueBase, 400);
  });

  it('leaves turns blank without EBITDA', () => {
    const view = buildStack({ ...stack, ltmEbitda: null });
    assert.equal(view.totalLeverage, null);
    assert.equal(view.levels[0].detachTurns, null);
  });

  it('ranks debt ahead of equity and unranked debt after ranked debt', () => {
    const view = buildStack(period([
      tranche('pref', 1, 20, { isEquity: true }),
      tranche('loose', null, 10),
      tranche('senior', 2, 100),
    ]));
    assert.deepEqual(view.levels.map((level) => level.tranches[0].id), ['senior', 'loose', 'pref']);
  });

  it('flags drawn debt that does not tie to the statement', () => {
    assert.equal(debtBreaks(buildStack(stack)), false);
    assert.equal(debtBreaks(buildStack({ ...stack, statementDebt: 210 })), true);
  });

  it('follows a tranche across periods by its security, else its name', () => {
    const early = period([tranche('Existing senior term loan, Mar 30, 2025', 1, 160)], { end: '2025-03-30', structureId: 'a' });
    const late = period([
      tranche('Term Loan, Sep 30, 2025', 1, 150, { securityId: 'sec-tl' }),
      tranche('Sponsor common equity, Sep 30, 2025', 5, 200, { isEquity: true }),
    ], { end: '2025-09-30', structureId: 'b' });
    const series = stackSeries([late, early]);
    assert.deepEqual(series.map((view) => view.end), ['2025-03-30', '2025-09-30']);
    const rows = trancheHistory(series);
    assert.deepEqual(rows.map((row) => row.name), ['Existing senior term loan', 'Term Loan', 'Sponsor common equity']);
    assert.equal(rows[0].byPeriod['2025-09-30'], null);
    assert.equal(rows[1].byPeriod['2025-09-30']?.amount, 150);
    assert.equal(baseName('Term Loan, Sep 30, 2025'), 'Term Loan');
  });

  it('opens on the latest period on or before the As Of date', () => {
    const series = stackSeries([
      period([], { end: '2026-06-30' }),
      period([], { end: '2026-09-30' }),
      period([], { end: '2026-12-30' }),
    ]);
    assert.equal(defaultPeriod(series, '2026-11-26')?.end, '2026-09-30');
    assert.equal(defaultPeriod(series, '2020-01-01')?.end, '2026-06-30');
  });
});
