import { describe, expect, it } from 'vitest';
import { CARRY_CAUSE, FEE_CAUSE, allocateStretch, capitalAccountCsv, capitalAccountsStory, type OwnerAllocationsRead } from './capital-accounts';
import type { CapitalEventRead, CapitalRead } from './capital';

const event = (key: string, kind: CapitalEventRead['kind'], date: string, lines: Array<[string, number]>, detail: CapitalEventRead['detail'] = {}): CapitalEventRead => ({
  key, version: 1, kind, date, amount: lines.reduce((sum, [, amount]) => sum + amount, 0), lines: lines.map(([interest, amount]) => ({ interest, amount })), detail, posts: true, status: 'ACTIVE', recordedAt: `${date}T10:00:00Z`,
});
const interest = (code: string, ownerName: string, classCode: string): CapitalRead['interests'][number] => ({
  code, ownerId: null, ownerName, ownerKind: 'INVESTOR', classCode, feeOverride: false, feeRate: null, excused: [], admittedOn: '2026-01-15', note: null, status: 'ACTIVE',
});
const result = (rows: Array<[string, string, number]>) => ({ openingNetAssets: 0, closingNetAssets: 0, capital: 0, lockedThrough: null, result: rows.map(([account, name, amount]) => ({ account, name, type: amount < 0 ? 'EXPENSE' : 'INCOME', amount })) });

function fund(): CapitalRead {
  return {
    from: '2026-06-01', to: '2026-06-30', canManage: true, keptBy: 'OURS',
    classes: [
      { code: 'A', name: 'Class A', measure: 'CAPITAL', feeRate: 0.02, feeBase: 'COMMITMENT', carry: 'PAYS', investments: null, status: 'ACTIVE' },
      { code: 'GP', name: 'General partner', measure: 'CAPITAL', feeRate: null, feeBase: 'COMMITMENT', carry: 'RECEIVES', investments: null, status: 'ACTIVE' },
    ],
    interests: [interest('LP1', 'Pension One', 'A'), interest('LP2', 'Offshore Feeder', 'A'), interest('GP1', 'The GP', 'GP')],
    events: [
      event('c1', 'COMMITMENT', '2026-01-15', [['LP1', 6_000_000], ['LP2', 3_000_000], ['GP1', 1_000_000]]),
      event('k1', 'CALL', '2026-02-01', [['LP1', 600_000], ['LP2', 300_000], ['GP1', 100_000]]),
      event('d1', 'DISTRIBUTION', '2026-06-15', [['LP1', 60_000], ['LP2', 30_000], ['GP1', 10_000]]),
    ],
    ledger: [{ role: 'MANAGEMENT_FEE_EXPENSE', account: '5200', balance: 0 }, { role: 'CARRY_EXPENSE', account: '5400', balance: 0 }],
    figures: { ...result([]), closingNetAssets: 935_000 },
  };
}
const may: OwnerAllocationsRead['kept'][number] = {
  from: '2026-02-01', periodEnd: '2026-05-31', version: 1, total: 20_000, keptAt: '2026-06-03T09:00:00Z', by: 'Controller',
  lines: [{ interest: 'LP1', cause: '4000 Interest income', amount: 12_000 }, { interest: 'LP2', cause: '4000 Interest income', amount: 6_000 }, { interest: 'GP1', cause: '4000 Interest income', amount: 2_000 }],
};
const june = result([['4000', 'Interest income', 30_000], ['5200', 'Management fee', -14_794.52], ['5400', 'Carried interest', -900.01]]);
const allocations = (more: Partial<OwnerAllocationsRead> = {}): OwnerAllocationsRead => ({ lockedThrough: '2026-06-30', keptThrough: '2026-05-31', openFrom: '2026-06-01', openFigures: june, kept: [may], ...more });

describe('allocateStretch', () => {
  it('shares every cent of the ledger result: the fee to those who bear it, carry to those who pay it', () => {
    const worked = allocateStretch(fund(), '2026-06-01', '2026-06-30', june, new Map());
    expect(worked.exact).toBe(true);
    expect(worked.total).toBe(14_305.47);
    const of = (code: string, cause: string) => worked.lines.filter((line) => line.interest === code && line.cause === cause).reduce((sum, line) => sum + line.amount, 0);
    expect(of('GP1', FEE_CAUSE)).toBe(0);
    expect(of('GP1', CARRY_CAUSE)).toBe(0);
    expect(of('LP1', FEE_CAUSE) + of('LP2', FEE_CAUSE)).toBeCloseTo(-14_794.52, 2);
    expect(of('LP1', CARRY_CAUSE)).toBeCloseTo(-600.01, 1);
    expect(of('GP1', '4000 Interest income')).toBe(3_000);
    expect(worked.problems).toEqual([]);
  });
  it('says so when the ledger holds a fee nobody bears', () => {
    const read = fund();
    read.classes[0].feeRate = null;
    const worked = allocateStretch(read, '2026-06-01', '2026-06-30', june, new Map());
    expect(worked.exact).toBe(true);
    expect(worked.problems.join(' ')).toMatch(/no owner bears one/);
  });
});

describe('capitalAccountsStory', () => {
  it('rolls each account from opening to closing, kept periods first and the open stretch worked out', () => {
    const story = capitalAccountsStory(fund(), allocations())!;
    const lp1 = story.accounts.find((row) => row.code === 'LP1')!;
    expect(lp1.period.opening).toBe(612_000);
    expect(lp1.period.contributions).toBe(0);
    expect(lp1.period.distributions).toBe(60_000);
    expect(lp1.period.transfers).toBe(0);
    expect(lp1.period.closing).toBe(Math.round((612_000 - 60_000 + lp1.period.result + lp1.period.fee + lp1.period.carry) * 100) / 100);
    expect(lp1.inception.contributions).toBe(600_000);
    expect(lp1.inception.result).toBe(Math.round((12_000 + lp1.period.result) * 100) / 100);
    expect(story.totals.period.closing).toBe(934_305.47);
    expect(story.tie).toMatchObject({ ledger: 935_000, agrees: false });
    expect(story.standing).toBe('Worked out, not kept');
    expect(story.toKeep).toMatchObject({ from: '2026-06-01', to: '2026-06-30', total: 14_305.47, canKeep: true, waitingOn: null });
    expect(story.kept[0]).toMatchObject({ periodEnd: '2026-05-31', owners: 3, canTakeBack: true });
  });
  it('waits for the lock and for the right to manage', () => {
    expect(capitalAccountsStory(fund(), allocations({ lockedThrough: '2026-06-20' }))!.toKeep).toMatchObject({ canKeep: false, waitingOn: expect.stringMatching(/Lock it through 2026-06-30/) });
    expect(capitalAccountsStory({ ...fund(), canManage: false }, allocations())!.toKeep!.canKeep).toBe(false);
  });
  it('reads a fully kept period as kept, with nothing left to keep', () => {
    const story = capitalAccountsStory({ ...fund(), from: '2026-02-01', to: '2026-05-31' }, allocations({ openFrom: '2026-06-01', openFigures: null }))!;
    expect(story.toKeep).toBeNull();
    expect(story.standing).toBe('Kept');
    expect(story.totals.period.result).toBe(20_000);
    expect(story.totals.period.closing).toBe(1_020_000);
  });
  it('moves allocated results with a transfer', () => {
    const read = fund();
    read.events.push(event('t1', 'TRANSFER', '2026-06-10', [], { from: 'LP2', to: 'LP1', fraction: 0.5 }));
    const story = capitalAccountsStory(read, allocations({ openFigures: result([]) }))!;
    const lp2 = story.accounts.find((row) => row.code === 'LP2')!;
    expect(lp2.period.opening).toBe(306_000);
    expect(lp2.period.transfers).toBe(-153_000);
    expect(story.totals.period.transfers).toBe(0);
  });
  it('values a unit of each class measured by units', () => {
    const read = fund();
    read.classes.push({ code: 'U', name: 'Class U units', measure: 'UNITS', feeRate: null, feeBase: 'CAPITAL', carry: 'NONE', investments: null, status: 'ACTIVE' });
    read.interests.push(interest('U1', 'Unit Holder', 'U'));
    read.events.push(event('s1', 'CALL', '2026-06-01', [['U1', 100_000]], { outsideCommitment: true, unitPrice: 100, units: { U1: 1000 } }));
    const story = capitalAccountsStory(read, allocations({ openFigures: result([]) }))!;
    expect(story.unitClasses).toEqual([{ code: 'U', name: 'Class U units', owners: 1, units: 1000, netAssets: 100_000, navPerUnit: 100 }]);
    expect(story.accounts.find((row) => row.code === 'U1')).toMatchObject({ units: 1000, navPerUnit: 100 });
    expect(story.accounts.find((row) => row.code === 'LP1')).toMatchObject({ units: null, navPerUnit: null });
  });
  it('writes one owner as CSV', () => {
    const story = capitalAccountsStory(fund(), allocations())!;
    const csv = capitalAccountCsv(story, 'GP1', 'Fund I');
    expect(csv).toContain('"Closing balance"');
    expect(csv).toContain('"The GP"');
    expect(capitalAccountCsv(story, 'NOBODY', 'Fund I')).toBe('');
  });
});
