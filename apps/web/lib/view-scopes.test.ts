import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { favoriteValue, favoriteVariables, followedSummary, gapNotice, MY_FOLLOWS, pickerValue, scopeLabel, viewScopePromptBlock, type MyViewScope } from './view-scopes';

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
  clientId: 'c1', source: 'ROLE', everyRecord: false, favorite: null,
  inForce: [{ id: 's1', scopeCode: 'DL', scopeName: 'Direct Lending', domainCodes: ['DEAL', 'FUND'] }],
  gaps: [], options: [], ...patch,
});

describe('view scope picker', () => {
  it('marks the one scope in force, whatever put it there', () => {
    assert.equal(pickerValue(my({})), 's1');
    assert.equal(pickerValue(my({ source: 'PICK' })), 's1');
    assert.equal(scopeLabel(my({})), 'Direct Lending');
  });

  it('marks Every record when nothing narrows, and no row when roles put several scopes in force', () => {
    assert.equal(pickerValue(my({ source: 'PICK', everyRecord: true, inForce: [] })), 'ALL');
    assert.equal(pickerValue(null), 'ALL');
    assert.equal(pickerValue(my({ inForce: [
      { id: 's1', scopeCode: 'DL', scopeName: 'Direct Lending', domainCodes: ['DEAL'] },
      { id: 's2', scopeCode: 'SS', scopeName: 'Special Situations', domainCodes: ['DEAL'] },
    ] })), null);
  });

  it('stars the favorite: a scope, Every record, or none', () => {
    assert.equal(favoriteValue(my({})), null);
    assert.equal(favoriteValue(my({ favorite: { scopeId: 's1', everyRecord: false } })), 's1');
    assert.equal(favoriteValue(my({ favorite: { scopeId: null, everyRecord: true } })), 'ALL');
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

describe('My Follows in the picker', () => {
  const follows = my({
    source: 'PICK',
    inForce: [{ id: MY_FOLLOWS, scopeCode: MY_FOLLOWS, scopeName: 'My Follows', system: true, domainCodes: ['DEAL', 'FUND', 'POSITION'],
      recordCounts: [{ domainCode: 'DEAL', count: 1 }, { domainCode: 'FUND', count: 4 }, { domainCode: 'POSITION', count: 23 }] }],
  });

  it('marks My Follows in force and as the favorite', () => {
    assert.equal(pickerValue(follows), MY_FOLLOWS);
    assert.equal(favoriteValue(my({ favorite: { scopeId: null, systemScope: MY_FOLLOWS, everyRecord: false } })), MY_FOLLOWS);
  });

  it('stars each row with the right variables', () => {
    assert.deepEqual(favoriteVariables('ALL'), { everyRecord: true });
    assert.deepEqual(favoriteVariables(MY_FOLLOWS), { systemScope: MY_FOLLOWS });
    assert.deepEqual(favoriteVariables('s1'), { scopeId: 's1' });
  });

  it('says what it keeps, or that it keeps nothing yet', () => {
    assert.equal(followedSummary(follows), 'My Follows keeps 1 deal, 4 funds and 23 positions. Lists of other types show every record.');
    assert.match(followedSummary(my({ inForce: [{ id: MY_FOLLOWS, scopeCode: MY_FOLLOWS, scopeName: 'My Follows', domainCodes: [], recordCounts: [] }] }))!, /follow no records yet/);
    assert.equal(followedSummary(my({})), null);
  });

  it('tells the assistant what My Follows keeps', () => {
    const block = viewScopePromptBlock({ everyRecord: false, scopes: [{ id: MY_FOLLOWS, scopeName: 'My Follows', populations: [{ domainCode: 'FUND', certified: true }] }] });
    assert.match(block, /lists of FUND show My Follows only/);
    assert.match(block, /records they follow/);
  });
});
