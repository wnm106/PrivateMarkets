import { describe, expect, it } from 'vitest';
import { closeOrderStory, type CloseOrderRead } from './close-order';
import { structureDiagram } from './structure-diagram';

const entity = (id: string, name: string) => ({ id, name, canSee: true, keptHere: true, lockedThrough: '2026-10-31' });
const read: CloseOrderRead = {
  to: '2026-11-30', bookId: 'master',
  entities: [entity('off', 'Offshore Feeder'), entity('on', 'Onshore Feeder'), entity('master', 'Master Fund'), entity('blocker', 'Blocker Corp'), entity('funding', 'Funding I'), entity('spv', 'Aviation SPV')],
  holdings: [
    { holderId: 'off', investeeId: 'master', method: 'FAIR_VALUE', share: 0.38, pickedUp: false },
    { holderId: 'on', investeeId: 'master', method: 'FAIR_VALUE', share: 0.62, pickedUp: false },
    { holderId: 'master', investeeId: 'funding', method: 'PASS_THROUGH', share: 1, pickedUp: false },
    { holderId: 'master', investeeId: 'blocker', method: 'EQUITY_PICKUP', share: 0.8, pickedUp: false },
    { holderId: 'blocker', investeeId: 'spv', method: 'EQUITY_PICKUP', share: 0.45, pickedUp: false },
  ],
};

describe('structureDiagram', () => {
  it('sets holders above what they hold, one edge a holding, with the fund\'s share through every level', () => {
    const diagram = structureDiagram(closeOrderStory(read))!;
    expect(diagram.rows.map((row) => row.boxes.map((box) => box.name))).toEqual([['Offshore Feeder', 'Onshore Feeder'], ['Master Fund'], ['Blocker Corp', 'Funding I'], ['Aviation SPV']]);
    expect(diagram.edges).toHaveLength(5);
    expect(diagram.edges.find((edge) => edge.to === 'spv')).toMatchObject({ holder: 'Blocker Corp', sharePercent: 45 });
    const box = (id: string) => diagram.rows.flatMap((row) => row.boxes).find((item) => item.id === id)!;
    expect(box('spv').ownedByFund).toBe(36);
    expect(box('master').isThisFund).toBe(true);
    expect(box('off').ownedByFund).toBeNull();
  });
  it('draws nothing for a fund joined to no other', () => {
    expect(structureDiagram(closeOrderStory({ ...read, entities: [entity('master', 'Master Fund')], holdings: [] }))).toBeNull();
  });
});
