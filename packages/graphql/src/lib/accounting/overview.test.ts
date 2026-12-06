import { describe, expect, it } from 'vitest';
import { money } from './money';
import { bookOverviewData, gavBridge } from './overview';
import { BALANCE_LABELS, totalRoll, type BalanceKey, type MoveColumn, type PositionRoll } from './rollforward';

/** A position's roll from its openings and moves, the way positionRolls builds one. */
function roll(positionId: string, opening: Partial<Record<BalanceKey, number>>, moves: Partial<Record<BalanceKey, Partial<Record<MoveColumn, number>>>>, pnl: Record<string, number>): PositionRoll {
  const balances = (Object.keys(BALANCE_LABELS) as BalanceKey[]).map((key) => {
    const own = { broughtIn: 0, added: 0, relieved: 0, amortized: 0, accrued: 0, received: 0, revalued: 0, other: 0, ...(moves[key] || {}) };
    const start = opening[key] || 0;
    return { key, label: BALANCE_LABELS[key], opening: start, moves: own, closing: money(start + Object.values(own).reduce((sum, value) => sum + value, 0)) };
  });
  const of = (key: BalanceKey) => balances.find((row) => row.key === key)!;
  for (const [target, parts] of [['amortizedCost', ['cost', 'amortization']], ['fairValue', ['cost', 'amortization', 'unrealized']]] as Array<[BalanceKey, BalanceKey[]]>) {
    of(target).opening = money(parts.reduce((sum, key) => sum + of(key).opening, 0));
    of(target).closing = money(parts.reduce((sum, key) => sum + of(key).closing, 0));
  }
  return { bookId: 'B1', positionId, balances, pnl, pnlTotal: money(Object.values(pnl).reduce((sum, value) => sum + value, 0)), netCash: 0, untied: 0 };
}

// A loan that accrued 10,000 and was paid 8,000, with 1,000 of PIK capitalized and a mark up of 2,000.
const loan = roll('P1',
  { par: 1_000_000, cost: 990_000, interestReceivable: 5_000, pikReceivable: 500 },
  {
    cost: { added: 1_000 },
    amortization: { amortized: 300 },
    unrealized: { revalued: 2_000 },
    interestReceivable: { accrued: 10_000, received: -8_000 },
    pikReceivable: { accrued: 1_000, received: -1_000 },
  },
  { interest: 10_000, pik: 1_000, amortization: 300, unrealized: 2_000 });
// A loan repaid in part at a gain: 250,000 of carrying value relieved for 255,000.
const repaid = roll('P2',
  { par: 500_000, cost: 495_000, unrealized: 5_000 },
  { cost: { relieved: -247_500 }, unrealized: { relieved: -2_500 }, interestReceivable: { accrued: 2_000 } },
  { interest: 2_000, realized: 5_000, unrealized: -2_500 });

describe('the GAV bridge', () => {
  it('rolls opening to closing, and PIK capitalized moves neither', () => {
    const bridge = gavBridge(loan);
    expect(bridge.check).toBe(0);
    expect(bridge.pikCapitalized).toBe(1_000);
    const step = (key: string) => bridge.steps.find((row) => row.key === key)?.amount ?? 0;
    expect(step('opening')).toBe(995_500);
    expect(step('invested')).toBe(0);
    expect(step('earned')).toBe(11_300);
    expect(step('collected')).toBe(-8_000);
    expect(step('revalued')).toBe(2_000);
    expect(step('closing')).toBe(1_000_800);
    // A step with nothing in it is left out; the ends always show.
    expect(bridge.steps.map((row) => row.key)).toEqual(['opening', 'earned', 'collected', 'revalued', 'closing']);
  });
});

describe("the book's overview", () => {
  const data = bookOverviewData({
    book: 'Fund One', basis: 'GAAP', from: '2026-02-01', to: '2026-02-28',
    rolls: [{ roll: loan, name: 'Loan' }, { roll: repaid, name: 'Repaid' }],
    total: totalRoll([loan, repaid]),
    borrowings: null,
    status: { lockedThrough: '2026-01-31', lastRun: null, eventsSinceRun: 0, flags: 0, blocking: 0, nextStep: 'Up to date.' },
    days: [{ date: '2026-02-10', reported: 7_000 }, { date: '2026-02-28', reported: 10_800 }],
  });

  it('adds the positions up to the book and the contributions to its return', () => {
    expect(data.gav.opening).toBe(money(995_500 + 500_000));
    expect(data.bridgeCheck).toBe(0);
    expect(data.pnl.total).toBe(17_800);
    expect(data.pnl.income).toBe(13_300);
    expect(data.pnl.gains).toBe(4_500);
    const bps = data.positions.reduce((sum, row) => sum + (row.contributionBps || 0), 0);
    expect(Math.round(bps * 100) / 100).toBeCloseTo(data.pnl.return.periodPct! * 100, 1);
    expect(data.positions.map((row) => row.position)).toEqual(['Loan', 'Repaid']);
    expect(data.positions[1]).toMatchObject({ gav: 252_000, openingGav: 500_000 });
    expect(data.topContributors).toEqual(['Loan', 'Repaid']);
  });

  it('runs the daily P&L into a cumulative trend and annualizes the return simply', () => {
    expect(data.trend.at(-1)!.cumulative).toBe(17_800);
    expect(data.pnl.return.annualizedPct).toBe(Math.round(((data.pnl.return.periodPct! * 365) / 28) * 100) / 100);
  });
});
