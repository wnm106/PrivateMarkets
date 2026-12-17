import { describe, expect, it } from 'vitest';
import { incomeFromRollforward, INCOME_LINES } from './performance-income';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS } from './accounting/standard-setup';

describe('income by basis from a roll-forward read', () => {
  it('groups each position\'s P&L by line, income positive, and leaves out positions with none', () => {
    const lines = incomeFromRollforward({
      basis: 'GAAP', from: '2026-01-01', to: '2026-12-31',
      opening: [],
      moves: [
        { bookId: 'B1', positionId: 'P1', account: '1210', cause: 'AMORTIZATION', amount: 1_200 },
        { bookId: 'B1', positionId: 'P1', account: '4050', cause: 'AMORTIZATION', amount: -1_200 },
        { bookId: 'B1', positionId: 'P1', account: '1100', cause: 'INTEREST_INCOME', amount: 8_000 },
        { bookId: 'B1', positionId: 'P1', account: '4000', cause: 'INTEREST_INCOME', amount: -8_000 },
        { bookId: 'B1', positionId: 'P2', account: '1200', cause: 'PURCHASE', amount: 100 },
        { bookId: 'B1', positionId: 'P2', account: '1000', cause: 'PURCHASE', amount: -100 },
      ],
      faceOpening: [], faceMoves: [], books: [{ bookId: 'B1', bookName: 'Fund', lockedThrough: null }],
      setup: { accounts: STANDARD_ACCOUNTS, accountMap: STANDARD_ACCOUNT_MAP },
    });
    expect(lines).toEqual([{ bookId: 'B1', positionId: 'P1', pnl: { amortization: 1_200, interest: 8_000 }, total: 9_200 }]);
    expect(INCOME_LINES.map((line) => line.key)).toContain('amortization');
  });
});
