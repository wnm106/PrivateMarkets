import { describe, expect, it } from 'vitest';
import { consolidationCsv, consolidationStory, type ConsolidationRead } from './consolidation';

const bal = (account: string, type: string, closing: number, movement = 0) => ({ account, name: `Account ${account}`, type, closing, movement });

// The fund holds 80% of a blocker at fair value. The blocker has 1,600 of net assets and earned 600 in the period.
const read = (more: Partial<ConsolidationRead> = {}): ConsolidationRead => ({
  from: '2026-11-01', to: '2026-11-30', bookId: 'fund',
  entities: [
    { id: 'fund', name: 'Master Fund', canSee: true, keptHere: true, lockedThrough: '2026-11-30',
      balances: [bal('1000', 'ASSET', 5000, 0), bal('1250', 'ASSET', 1280, 480), bal('3100', 'EQUITY', -5800), bal('4650', 'INCOME', -480, -480)] },
    { id: 'blocker', name: 'Blocker Corp', canSee: true, keptHere: true, lockedThrough: '2026-11-30',
      balances: [bal('1000', 'ASSET', 1800, 700), bal('2100', 'LIABILITY', -200, -100), bal('3100', 'EQUITY', -1000), bal('4000', 'INCOME', -625, -625), bal('5200', 'EXPENSE', 25, 25)] },
    { id: 'spv', name: 'Co-invest SPV', canSee: true, keptHere: true, lockedThrough: null, balances: [bal('1000', 'ASSET', 400)] },
  ],
  holdings: [
    { holderId: 'fund', investeeId: 'blocker', method: 'FAIR_VALUE', share: 0.8, booked: [{ role: 'AFFILIATE_INVESTMENT', account: '1250', closing: 1280, movement: 480 }, { role: 'AFFILIATE_UNREALIZED', account: '4650', closing: -480, movement: -480 }] },
    { holderId: 'fund', investeeId: 'spv', method: 'COST', share: 0.25, booked: [] },
  ],
  ...more,
});

describe('consolidationStory', () => {
  it('adds the controlled entity in line by line and takes out what the holder booked for it', () => {
    const story = consolidationStory(read())!;
    expect(story.members.map((row) => [row.name, row.ownedPercent])).toEqual([['Master Fund', 100], ['Blocker Corp', 80]]);
    expect(story.outside).toMatchObject([{ investee: 'Co-invest SPV', sharePercent: 25, reason: 'Half or less is held, so it is not controlled' }]);
    const cash = story.position.find((row) => row.account === '1000')!;
    expect([cash.amounts.fund, cash.amounts.blocker, cash.eliminations, cash.consolidated]).toEqual([5000, 1800, 0, 6800]);
    const stake = story.position.find((row) => row.account === '1250')!;
    expect([stake.amounts.fund, stake.eliminations, stake.consolidated]).toEqual([1280, -1280, 0]);
    expect(stake.eliminated).toEqual([{ label: "Master Fund's pickups from Blocker Corp", amount: -1280 }]);
    expect(story.netAssets).toMatchObject({ amounts: { fund: 6280, blocker: 1600 }, eliminations: -1280, consolidated: 6600 });
  });
  it('shows the outside owners part and ties the rest to the fund where the stake is carried at its share', () => {
    const story = consolidationStory(read())!;
    expect(story.outsideOwners.netAssets).toEqual([{ id: 'blocker', name: 'Blocker Corp', outsidePercent: 20, base: 1600, amount: 320 }]);
    expect(story.attributable.netAssets).toBe(6280);
    expect(story.tie).toEqual({ fundOwn: 6280, attributable: 6280, difference: 0, agrees: true });
    // Result: the blocker's 600 comes in by account, the fund's 480 of pickup goes out, 20% of 600 is outside owners'.
    expect(story.netResult).toMatchObject({ amounts: { fund: 480, blocker: 600 }, eliminations: -480, consolidated: 600 });
    expect(story.outsideOwners.resultTotal).toBe(120);
    expect(story.attributable.result).toBe(480);
    expect(story.flags).toEqual([]);
  });
  it('carries ownership down the levels and leaves out what cannot be consolidated', () => {
    const story = consolidationStory(read({
      entities: [...read().entities.slice(0, 2), { id: 'sub', name: 'Sub LLC', canSee: true, keptHere: true, lockedThrough: null, balances: [bal('1000', 'ASSET', 1000)] }, { id: 'hid', canSee: false, keptHere: true, lockedThrough: null, balances: null }],
      holdings: [read().holdings[0], { holderId: 'blocker', investeeId: 'sub', method: 'COST', share: 0.6, booked: [] }, { holderId: 'blocker', investeeId: 'hid', method: 'FAIR_VALUE', share: 1, booked: null }],
    }))!;
    expect(story.members.map((row) => [row.name, row.level, row.ownedPercent])).toEqual([['Master Fund', 0, 100], ['Blocker Corp', 1, 80], ['Sub LLC', 2, 48]]);
    expect(story.outsideOwners.netAssets.find((row) => row.id === 'sub')).toMatchObject({ outsidePercent: 52, amount: 520 });
    expect(story.outside).toMatchObject([{ reason: 'You cannot see its books' }]);
    expect(story.flags).toEqual(['Sub LLC is not locked through 2026-11-30, so its figures can still move.', 'Blocker Corp holds an entity you cannot see. It stays in the figures as Blocker Corp carries it.']);
  });
  it('says when a pickup is booked and not in the journal yet, and reads a fund alone as itself', () => {
    const fund = { ...read().entities[0], balances: [bal('1000', 'ASSET', 5000)] };
    const waiting = consolidationStory(read({ entities: [fund, read().entities[1]], holdings: [read().holdings[0]] }))!;
    expect(waiting.flags[0]).toContain('not in Master Fund\'s journal yet');
    expect(waiting.position.find((row) => row.account === '1250')).toBeUndefined();
    const alone = consolidationStory(read({ entities: [read().entities[0]], holdings: [] }))!;
    expect(alone.alone).toBe(true);
    expect(alone.netAssets.consolidated).toBe(6280);
    expect(consolidationStory(null)).toBeNull();
  });
  it('writes the figures as a file', () => {
    const csv = consolidationCsv(consolidationStory(read())!, { book: 'Master Fund', basis: 'GAAP' });
    expect(csv).toContain('Account,Name,Master Fund,Blocker Corp,Eliminations,Consolidated');
    expect(csv).toContain('1250,Account 1250,1280.00,0.00,-1280.00,0.00');
    expect(csv).toContain(",Belonging to the fund's owners,,,,6280.00");
  });
});
