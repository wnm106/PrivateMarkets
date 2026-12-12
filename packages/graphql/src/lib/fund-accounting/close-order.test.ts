import { describe, expect, it } from 'vitest';
import { closeOrderStory, holderCloseRefusal, type CloseOrderRead } from './close-order';

const read = (more: Partial<CloseOrderRead> = {}): CloseOrderRead => ({
  to: '2026-11-30', bookId: 'master',
  entities: [
    { id: 'feeder', name: 'Offshore Feeder', canSee: true, keptHere: true, lockedThrough: '2026-10-31' },
    { id: 'master', name: 'Master Fund', canSee: true, keptHere: true, lockedThrough: '2026-10-31' },
    { id: 'blocker', name: 'Blocker Corp', canSee: true, keptHere: true, lockedThrough: '2026-10-31' },
    { id: 'spv', name: 'Co-invest SPV', canSee: true, keptHere: false, lockedThrough: null },
  ],
  holdings: [
    { holderId: 'feeder', investeeId: 'master', method: 'EQUITY_PICKUP', share: 0.4, pickedUp: false },
    { holderId: 'master', investeeId: 'blocker', method: 'FAIR_VALUE', share: 1, pickedUp: false },
    { holderId: 'master', investeeId: 'spv', method: 'COST', share: 0.25, pickedUp: false },
  ],
  ...more,
});

describe('closeOrderStory', () => {
  it('orders the entities held before their holders', () => {
    const story = closeOrderStory(read())!;
    expect(story.steps.map((row) => [row.name, row.level, row.standing])).toEqual([['Blocker Corp', 0, 'READY'], ['Co-invest SPV', 0, 'OUTSIDE'], ['Master Fund', 1, 'WAITING'], ['Offshore Feeder', 2, 'WAITING']]);
    expect(story.next).toEqual([{ id: 'blocker', name: 'Blocker Corp' }]);
    expect(story.steps[2].waitingOn).toEqual(['Lock Blocker Corp through 2026-11-30']);
    expect(story.steps[2].isThisFund).toBe(true);
    expect(story.totals).toMatchObject({ entities: 4, ready: 1, waiting: 2, outside: 1, levels: 3 });
    expect(story.done).toBe(false);
  });
  it('asks for the pickup once the investee is locked, then lets the holder lock', () => {
    const base = read();
    base.entities[2].lockedThrough = '2026-11-30';
    expect(closeOrderStory(base)!.steps.find((row) => row.id === 'master')!.waitingOn).toEqual(['Book the pickup from Blocker Corp']);
    expect(closeOrderStory(base)!.readyPickups).toEqual([{ holderId: 'master', holder: 'Master Fund', investeeId: 'blocker', investee: 'Blocker Corp' }]);
    base.holdings[1].pickedUp = true;
    const story = closeOrderStory(base)!;
    expect(story.readyPickups).toEqual([]);
    expect(story.steps.find((row) => row.id === 'master')!.standing).toBe('READY');
    expect(story.steps.find((row) => row.id === 'feeder')!.waitingOn).toEqual(['Lock Master Fund through 2026-11-30']);
  });
  it('is done when every entity kept here is locked, and flags one locked too early', () => {
    const base = read();
    for (const row of base.entities) if (row.keptHere) row.lockedThrough = '2026-11-30';
    base.holdings[0].pickedUp = true;
    const early = closeOrderStory(base)!;
    expect(early.done).toBe(true);
    expect(early.flags).toHaveLength(1);
    expect(early.flags[0]).toMatch(/Master Fund is locked through 2026-11-30.*pickup from Blocker Corp/);
    base.holdings[1].pickedUp = true;
    expect(closeOrderStory(base)!.flags).toEqual([]);
  });
  it('stands alone with no holdings, hides a name the reader cannot see, and survives a loop', () => {
    expect(closeOrderStory({ to: '2026-11-30', bookId: 'a', entities: [{ id: 'a', name: 'A', canSee: true, keptHere: true, lockedThrough: null }], holdings: [] })!.alone).toBe(true);
    const hidden = read();
    hidden.entities[0] = { ...hidden.entities[0], canSee: false, lockedThrough: null };
    expect(closeOrderStory(hidden)!.steps.find((row) => row.id === 'feeder')!.name).toBe('An entity you cannot see');
    const loop = read({ holdings: [{ holderId: 'master', investeeId: 'blocker', method: 'COST', share: 1, pickedUp: false }, { holderId: 'blocker', investeeId: 'master', method: 'COST', share: 1, pickedUp: false }] });
    expect(closeOrderStory(loop)!.steps).toHaveLength(4);
  });
});

describe('holderCloseRefusal', () => {
  it('holds a month back while something the book holds is not ready, unless a note says why', () => {
    const story = closeOrderStory(read());
    expect(holderCloseRefusal(story, null)).toContain('Lock Blocker Corp through 2026-11-30');
    expect(holderCloseRefusal(story, '  ')).toContain('not ready for 2026-11-30');
    expect(holderCloseRefusal(story, 'Blocker is dormant')).toBeNull();
  });
  it('lets a month through when what the book holds is locked and picked up, or nothing is held', () => {
    const ready = read({ holdings: [{ holderId: 'master', investeeId: 'blocker', method: 'FAIR_VALUE', share: 1, pickedUp: true }] });
    ready.entities = ready.entities.map((row) => (row.id === 'blocker' ? { ...row, lockedThrough: '2026-11-30' } : row));
    expect(holderCloseRefusal(closeOrderStory(ready), null)).toBeNull();
    expect(holderCloseRefusal(closeOrderStory(read({ entities: [read().entities[1]], holdings: [] })), null)).toBeNull();
    expect(holderCloseRefusal(null, null)).toBeNull();
  });
});
