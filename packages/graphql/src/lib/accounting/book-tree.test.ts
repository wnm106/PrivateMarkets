import { describe, expect, it } from 'vitest';
import { bookTree, strategyLabel } from './book-tree';

const rows = [
  { bookId: 'master', bookName: 'Halyard Master', strategy: 'DIRECT_LENDING' },
  { bookId: 'on', bookName: 'Halyard Onshore Feeder', strategy: 'DIRECT_LENDING' },
  { bookId: 'off', bookName: 'Halyard Offshore Feeder', strategy: null },
  { bookId: 'blocker', bookName: 'Halyard Blocker', strategy: null },
  { bookId: 'abf', bookName: 'Calder ABF Fund', strategy: 'ASSET_BASED_FINANCE' },
  { bookId: 'new', bookName: 'New Fund', strategy: null },
];
const holdings = [
  { holderId: 'on', investeeId: 'master', share: 0.6 },
  { holderId: 'off', investeeId: 'master', share: 0.4 },
  { holderId: 'master', investeeId: 'blocker', share: 1 },
  { holderId: 'master', investeeId: 'gone', share: 0.2 },
];

describe('bookTree', () => {
  it('keeps a master with its feeders and blockers under the master\'s strategy', () => {
    const tree = bookTree(rows, holdings);
    expect(tree.strategies.map((row) => [row.label, row.funds])).toEqual([['Asset based finance', 1], ['Direct lending', 4], ['No strategy set', 1]]);
    const family = tree.strategies[1].families[0];
    expect(family.headId).toBe('master');
    expect(family.members).toEqual([
      { bookId: 'master', depth: 0, relation: null, short: null, role: null, parentId: null },
      { bookId: 'off', depth: 1, relation: 'Holds 40% of Halyard Master', short: 'Holds 40%', role: 'investor', parentId: 'master' },
      { bookId: 'on', depth: 1, relation: 'Holds 60% of Halyard Master', short: 'Holds 60%', role: 'investor', parentId: 'master' },
      { bookId: 'blocker', depth: 1, relation: '100% held by Halyard Master', short: '100% held', role: 'investment', parentId: 'master' },
    ]);
    expect(tree.byStrategy).toBe(true);
    expect(tree.hasFamilies).toBe(true);
  });
  it('nests a second level under the member that joins it', () => {
    const tree = bookTree(rows, [...holdings, { holderId: 'blocker', investeeId: 'new', share: 0.5 }]);
    expect(tree.strategies[1].families[0].members.find((row) => row.bookId === 'new')).toEqual({ bookId: 'new', depth: 2, relation: '50% held by Halyard Blocker', short: '50% held', role: 'investment', parentId: 'blocker' });
  });
  it('is one plain list when no strategy is set and nothing is held', () => {
    const tree = bookTree(rows.map((row) => ({ ...row, strategy: null })), null);
    expect(tree.byStrategy).toBe(false);
    expect(tree.hasFamilies).toBe(false);
    expect(tree.strategies).toHaveLength(1);
    expect(tree.strategies[0].families.map((row) => row.headId)).toEqual(['abf', 'blocker', 'master', 'off', 'on', 'new']);
  });
  it('reads a strategy code as words and leaves a name as it is', () => {
    expect(strategyLabel('SPECIAL_SITUATIONS')).toBe('Special situations');
    expect(strategyLabel('Real assets')).toBe('Real assets');
    expect(strategyLabel('')).toBe('No strategy set');
  });
});
