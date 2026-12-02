import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gapNotice, pickerValue, scopeLabel, viewScopePromptBlock, viewScopesStory, type MyViewScope, type ViewScope } from './view-scopes';

describe('view scope prompt block', () => {
  it('is empty when nothing narrows', () => {
    assert.equal(viewScopePromptBlock(null), '');
    assert.equal(viewScopePromptBlock({ everyRecord: true, scopes: [] }), '');
  });

  it('names the scope and the types it narrows, certified ones only', () => {
    const block = viewScopePromptBlock({ everyRecord: false, scopes: [{ scopeName: 'Direct Lending', populations: [
      { domainCode: 'DEAL', certified: true }, { domainCode: 'FUND', certified: false },
    ] }] });
    assert.match(block, /lists of DEAL show Direct Lending only/);
    assert.doesNotMatch(block, /FUND/);
  });
});

const my = (patch: Partial<MyViewScope>): MyViewScope => ({
  clientId: 'c1', source: 'ROLE', everyRecord: false,
  inForce: [{ id: 's1', scopeCode: 'DL', scopeName: 'Direct Lending', domainCodes: ['DEAL', 'FUND'] }],
  gaps: [], options: [], ...patch,
});

describe('view scope picker', () => {
  it('shows the role default as My default', () => {
    assert.equal(pickerValue(my({})), 'default');
    assert.equal(scopeLabel(my({})), 'Direct Lending');
  });

  it('shows the person\'s own pick', () => {
    assert.equal(pickerValue(my({ source: 'CHOICE' })), 's1');
    assert.equal(pickerValue(my({ source: 'CHOICE', everyRecord: true, inForce: [] })), 'all');
  });

  it('names every record when nothing narrows, and joins several scopes', () => {
    assert.equal(scopeLabel(my({ everyRecord: true, inForce: [] })), 'Every record');
    assert.equal(scopeLabel(null), 'Every record');
    assert.equal(scopeLabel(my({ inForce: [
      { id: 's1', scopeCode: 'DL', scopeName: 'Direct Lending', domainCodes: ['DEAL'] },
      { id: 's2', scopeCode: 'SS', scopeName: 'Special Situations', domainCodes: ['DEAL'] },
    ] })), 'Direct Lending + Special Situations');
  });

  it('says which types are not narrowed and why', () => {
    assert.equal(gapNotice(my({})), null);
    const notice = gapNotice(my({ gaps: [{ scopeName: 'Direct Lending', domainCode: 'DEAL', filterName: 'DL deals' }] }));
    assert.match(notice!, /DEAL \(DL deals\)/);
    assert.match(notice!, /certif/);
  });
});

describe('the View Scopes tab story', () => {
  it('names each role\'s default and counts scopes needing certification', () => {
    const scope: ViewScope = {
      id: 's1', clientId: 'c1', scopeCode: 'DL', scopeName: 'Direct Lending', description: null, displayOrder: 0, isActive: true,
      populations: [{ domainCode: 'DEAL', filterId: 'f1', filterName: 'DL deals', populationCode: 'DL_DEALS', certified: false }],
    };
    const story = viewScopesStory([scope], [{ id: 'r1', roleName: 'Ops' }, { id: 'r2', roleName: 'DL team' }, { id: 'r3', roleName: 'Guest' }], { r1: 'all', r2: 's1' });
    assert.deepEqual(story.totals, { scopes: 1, inUse: 1, needingCertification: 1 });
    assert.deepEqual(story.roleDefaults.map((r) => r.opensWith), ['Every record', 'Direct Lending', 'No default']);
  });
});
