import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clientDomainCodes, relationshipInScope } from './client-entity-types';

const types = [
  { domainCode: 'FUND', isActive: true, clientId: null },
  { domainCode: 'DEAL', isActive: true, clientId: null },
  { domainCode: 'OFF', isActive: false, clientId: null },
  { domainCode: 'HARBOR_ONLY', isActive: true, clientId: 'harbor' },
  { domainCode: 'OTHER_ONLY', isActive: true, clientId: 'other' },
];

describe('the entity types a client uses', () => {
  it('a full-catalog client has the shared active types and its own, not another client\'s', () => {
    const codes = clientDomainCodes(types, [{ id: 'harbor', features: { curated: false, grants: [] } }]);
    assert.deepEqual([...codes].sort(), ['DEAL', 'FUND', 'HARBOR_ONLY']);
  });

  it('a curated client has only the shared types granted to it, and its own', () => {
    const codes = clientDomainCodes(types, [{ id: 'harbor', features: { curated: true, grants: [{ kind: 'domain', code: 'FUND' }] } }]);
    assert.deepEqual([...codes].sort(), ['FUND', 'HARBOR_ONLY']);
  });

  it('someone in two clients sees what either uses', () => {
    const codes = clientDomainCodes(types, [
      { id: 'harbor', features: { curated: true, grants: [{ kind: 'domain', code: 'FUND' }] } },
      { id: 'other', features: { curated: true, grants: [{ kind: 'domain', code: 'DEAL' }] } },
    ]);
    assert.deepEqual([...codes].sort(), ['DEAL', 'FUND', 'HARBOR_ONLY', 'OTHER_ONLY']);
  });

  it('with no client, only shared active types', () => {
    assert.deepEqual([...clientDomainCodes(types, [])].sort(), ['DEAL', 'FUND']);
  });

  it('a link counts only when both ends are the client\'s', () => {
    const codes = new Set(['FUND', 'DEAL']);
    assert.equal(relationshipInScope({ parentDomainCode: 'FUND', childDomainCode: 'DEAL' }, codes), true);
    assert.equal(relationshipInScope({ parentDomainCode: 'FUND', childDomainCode: 'OTHER_ONLY' }, codes), false);
    assert.equal(relationshipInScope({ parentDomainCode: 'FUND', childDomainCode: 'OTHER_ONLY' }, null), true);
  });
});
