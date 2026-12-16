import { describe, expect, it } from 'vitest';
import { adminPackCsv, adminPackFiles, adminPackKey, adminPackStory, type AdminPackInput } from './admin-pack';

const column = { opening: 100, contributions: 50, distributions: 20, result: 10, fee: -2, carry: -1, transfers: 0, closing: 137 };
const input = (over: Partial<AdminPackInput> = {}): AdminPackInput => ({
  bookId: '0f3c9a12-aaaa-bbbb-cccc-000000000001', book: 'Halyard Holdco I', basis: 'GAAP', from: '2026-10-01', to: '2026-12-31', lockedThrough: '2026-12-31',
  transactions: [
    { entryId: 'e1', date: '2026-10-05', settles: '2026-10-07', type: 'Purchase', description: 'Bought, with a comma', position: 'Osprey TL', positionId: 'p1', face: 1000, cash: -990, cost: 990, amortization: 0, interestReceivable: 0, unrealized: 0, realizedGain: 0, fxGain: 0, pnl: 0, currency: null, cashLocal: null, status: 'Posted', adjustsDay: null, source: 'Trade' },
    { entryId: 'e2', date: '2026-11-15', settles: null, type: 'Return of capital', description: '=SUM(A1)', position: 'Lumenfield', positionId: 'p2', face: null, cash: 40, cost: -40, amortization: 0, interestReceivable: 0, unrealized: 0, realizedGain: 0, fxGain: 0, pnl: 0, currency: 'EUR', cashLocal: 37.5, status: 'Computed', adjustsDay: null, source: null },
  ],
  positions: [
    { positionId: 'p1', position: 'Osprey TL', par: 1000, amortizedCost: 992, interestReceivable: 8, pikReceivable: 0, fairValue: 1000, total: 18 },
    { positionId: null, position: 'Not on a position', par: 0, amortizedCost: 0, interestReceivable: 0, pikReceivable: 0, fairValue: 0, total: -3 },
  ],
  owners: [{ code: 'INT-1', owner: 'Halyard SCF II', className: 'Common', commitment: 500, unfunded: 350, units: null, share: 100, period: column }],
  accounts: [
    { account: '1000', name: 'Assets', type: 'ASSET', heading: true, opening: 0, debit: 0, credit: 0, closing: 0 },
    { account: '1010', name: 'Cash', type: 'ASSET', opening: 0, debit: 40, credit: 990, closing: -950 },
    { account: '1200', name: 'Investments at cost', type: 'ASSET', opening: 0, debit: 990, credit: 40, closing: 950 },
    { account: '1300', name: 'Unused', type: 'ASSET', opening: 0, debit: 0, credit: 0, closing: 0 },
  ],
  ...over,
});

describe('the administrator pack', () => {
  it('gives the same key for the same book, basis and period, and another when read as known', () => {
    expect(adminPackKey(input())).toBe('0F3C9A12-GAAP-20261001-20261231');
    expect(adminPackKey(input())).toBe(adminPackKey(input({ lockedThrough: null })));
    expect(adminPackKey(input({ knownAt: '2026-12-01T10:00:00Z' }))).toBe('0F3C9A12-GAAP-20261001-20261231-K20261201');
  });

  it('carries the key on every row of every file', () => {
    const key = adminPackKey(input());
    for (const file of adminPackFiles(input())) {
      expect(file.rows.length, file.code).toBeGreaterThan(0);
      for (const row of file.rows) {
        expect(row[0]).toBe(key);
        expect(row.length, file.code).toBe(file.columns.length);
      }
    }
  });

  it('leaves out headings, accounts with nothing in them and what is on no position', () => {
    const files = adminPackFiles(input());
    expect(files[1].rows.map((row) => row[5])).toEqual(['p1']);
    expect(files[3].rows.map((row) => row[5])).toEqual(['1010', '1200']);
  });

  it('shows distributions as negative in the capital accounts file', () => {
    const file = adminPackFiles(input())[2];
    expect(file.rows[0][file.columns.indexOf('Distributions')]).toBe(-20);
    expect(file.rows[0][file.columns.indexOf('Closing')]).toBe(137);
  });

  it('is final only when the period is locked through its end', () => {
    expect(adminPackStory(input())!.final).toBe(true);
    expect(adminPackStory(input())!.notes).toEqual([]);
    const part = adminPackStory(input({ lockedThrough: '2026-11-30' }))!;
    expect(part.final).toBe(false);
    expect(part.notes[0]).toContain('locked through 2026-11-30');
    expect(adminPackStory(input({ lockedThrough: null }))!.notes[0]).toContain('No day of the book is locked');
  });

  it('counts rows and adds each control total', () => {
    const story = adminPackStory(input())!;
    expect(story.files.map((file) => [file.code, file.rows, file.control])).toEqual([
      ['TRANSACTIONS', 2, -950], ['POSITIONS', 1, 1000], ['CAPITAL', 1, 137], ['TRIAL_BALANCE', 2, 1030],
    ]);
    expect(story.rows).toBe(6);
  });

  it('says a part is not read, and gives it no rows', () => {
    const story = adminPackStory(input({ owners: null, transactions: null }))!;
    expect(story.files.find((file) => file.code === 'CAPITAL')).toMatchObject({ read: false, rows: 0 });
    expect(story.files.find((file) => file.code === 'TRANSACTIONS')).toMatchObject({ read: false, rows: 0 });
    expect(adminPackStory(null)).toBeNull();
  });

  it('writes CSV that quotes commas and keeps formula-like text as text', () => {
    const csv = adminPackCsv(adminPackFiles(input())[0]).split('\n');
    expect(csv[0].startsWith('Pack,Book,Basis,Entry,Date')).toBe(true);
    expect(csv[1]).toContain('"Bought, with a comma"');
    expect(csv[1]).toContain(',-990,990,');
    expect(csv[2]).toContain("'=SUM(A1)");
    expect(csv[2]).toContain(',37.50,');
  });
});
