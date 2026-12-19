import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NAV_ADMIN_KEY, NAV_FINANCE_KEY, NAV_TOOLS_KEY, resetNavSections, startsCollapsed } from './sidebar-collapse';

describe('sidebar start', () => {
  it('keeps the choice the person made', () => {
    assert.equal(startsCollapsed('1', 1920), true);
    assert.equal(startsCollapsed('0', 834), false);
  });

  it('starts collapsed on a narrow screen when nothing was chosen', () => {
    assert.equal(startsCollapsed(null, 834), true);
    assert.equal(startsCollapsed(null, 1194), false);
    assert.equal(startsCollapsed(null, 1440), false);
  });

  it('folds every menu section on login', () => {
    const removed: string[] = [];
    resetNavSections({ removeItem: (key) => removed.push(key) });
    assert.deepEqual(removed, [NAV_TOOLS_KEY, NAV_ADMIN_KEY, NAV_FINANCE_KEY]);
  });
});
