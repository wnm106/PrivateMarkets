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
  it('draws the fund as a balance sheet whose net assets the holders above share', () => {
    const sheet = { investments: 400, cash: 50, receivables: 10, otherAssets: 40, assets: 500, borrowings: 110, payables: 10, nav: 380 };
    const holdings = { holds: [{ investeeId: 'blocker', investee: 'Blocker Corp', carrying: 30, sharePercent: 80 }, { investeeId: 'funding', investee: 'Funding I', carrying: 0, sharePercent: 100 }], heldBy: [{ holderId: 'on', holder: 'Onshore Feeder', sharePercent: 62 }, { holderId: 'off', holder: 'Offshore Feeder', sharePercent: 38 }] };
    const balance = structureDiagram(closeOrderStory(read), sheet, holdings)!.balance!;
    expect(balance.assets.map((row) => [row.label, row.amount])).toEqual([['Loans and other investments', 400], ['Blocker Corp', 30], ['Funding I', 0], ['Cash', 50], ['Interest and fees receivable', 10], ['Other assets', 10]]);
    expect(balance.liabilities.map((row) => row.amount)).toEqual([110, 10]);
    expect(balance.owners.map((row) => [row.label, row.amount])).toEqual([['Onshore Feeder', 235.6], ['Offshore Feeder', 144.4]]);
    expect(balance.totalAssets).toBe(balance.liabilities.reduce((sum, row) => sum + row.amount, 0) + balance.netAssets);
  });
  it('draws nothing for a fund joined to no other', () => {
    expect(structureDiagram(closeOrderStory({ ...read, entities: [entity('master', 'Master Fund')], holdings: [] }))).toBeNull();
  });
});
