import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { VIEWS_KINDS, filterHref, kindHref, legacyScopesHref, scopeHref, viewHref, viewTypes, viewsKind } from './views-page';

describe('Tools, Views', () => {
  it('offers the three kinds, Views first', () => {
    assert.deepEqual(VIEWS_KINDS.map((item) => item.label), ['Views', 'Population filters', 'Scope filters']);
  });

  it('reads the kind from the URL and falls back to Views', () => {
    assert.equal(viewsKind('filters'), 'filters');
    assert.equal(viewsKind('scopes'), 'scopes');
    assert.equal(viewsKind(null), 'views');
    assert.equal(viewsKind('nonsense'), 'views');
  });

  it('links each item with its kind', () => {
    assert.equal(kindHref('scopes'), '/views?kind=scopes');
    assert.equal(viewHref('FUND'), '/views?kind=views&type=FUND');
    assert.equal(viewHref('FUND', 'v1'), '/views?kind=views&type=FUND&view=v1');
    assert.equal(filterHref('f1', 'records'), '/views?kind=filters&filter=f1&tab=records');
    assert.equal(scopeHref('s 1'), '/views?kind=scopes&scope=s+1');
  });

  it('sends an old View Scopes link to Scope filters, and leaves other tabs alone', () => {
    assert.equal(legacyScopesHref('?tab=view-scopes&scope=s1'), '/views?kind=scopes&scope=s1');
    assert.equal(legacyScopesHref('?tab=view-scopes'), '/views?kind=scopes');
    assert.equal(legacyScopesHref('?tab=members'), null);
    assert.equal(legacyScopesHref(''), null);
  });

  it('lists active entity types by name, narrowed by the search', () => {
    const types = [
      { domainCode: 'SECURITY', domainName: 'Securities', isActive: true },
      { domainCode: 'FUND', domainName: 'Funds', isActive: true },
      { domainCode: 'OLD', domainName: 'Old things', isActive: false },
    ];
    assert.deepEqual(viewTypes(types, '').map((t) => t.domainCode), ['FUND', 'SECURITY']);
    assert.deepEqual(viewTypes(types, 'sec').map((t) => t.domainCode), ['SECURITY']);
    assert.deepEqual(viewTypes(types, 'old'), []);
  });
});
