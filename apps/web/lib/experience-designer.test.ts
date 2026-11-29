import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defaultExperience, emptySection, experienceInput, mergeProposal, type ExperienceDraft, type RecordExperience } from './experience';

const base = (over: Partial<RecordExperience>): RecordExperience => ({
  id: over.experienceCode || 'x', experienceCode: 'X', experienceName: 'X', anchorDomainCode: 'FUND',
  sections: [], isDefault: false, isActive: true, ...over,
});

describe('experience designer', () => {
  it('opens a record in its client\'s own default, then the shared default, then the first', () => {
    const shared = base({ experienceCode: 'SHARED', isDefault: true, clientId: null });
    const mine = base({ experienceCode: 'MINE', isDefault: true, clientId: 'c1' });
    const plain = base({ experienceCode: 'PLAIN' });
    assert.equal(defaultExperience([shared, mine, plain])?.experienceCode, 'MINE');
    assert.equal(defaultExperience([plain, shared])?.experienceCode, 'SHARED');
    assert.equal(defaultExperience([plain])?.experienceCode, 'PLAIN');
    assert.equal(defaultExperience([]), null);
  });

  it('puts a new form on the main tab over the anchor, and anything else on its own tab', () => {
    assert.deepEqual([emptySection('FORM', 0, 'FUND').placement, emptySection('FORM', 0, 'FUND').domainCode], ['CANVAS', 'FUND']);
    assert.deepEqual([emptySection('GRID', 1, 'FUND').placement, emptySection('GRID', 1, 'FUND').domainCode], ['TAB', null]);
  });

  it('merges an assistant proposal: sections replace, other fields merge, a null board clears it', () => {
    const draft: ExperienceDraft = {
      experienceName: 'Old', description: 'Keep me', anchorDomainCode: 'FUND', isDefault: false, isActive: true,
      sections: [emptySection('FORM', 0, 'FUND')],
      pipeline: { stageAttribute: 'STAGE', stages: [{ code: 'A', label: 'A' }], cardAttributes: [] },
    };
    const next = mergeProposal(draft, {
      experienceName: 'Fund desk',
      sections: [{ title: 'Positions', kind: 'grid', relationshipCode: 'FUND_POSITION', direction: 'DOWN', domainCode: 'POSITION', columns: ['MARKET_VALUE'] }],
      pipeline: null,
    });
    assert.equal(next.experienceName, 'Fund desk');
    assert.equal(next.description, 'Keep me');
    assert.equal(next.sections.length, 1);
    assert.deepEqual([next.sections[0].kind, next.sections[0].placement, next.sections[0].columns], ['GRID', 'TAB', ['MARKET_VALUE']]);
    assert.equal(next.pipeline, null);
  });

  it('saves no board when the draft\'s board is empty', () => {
    const input = experienceInput({
      experienceName: 'X', description: '', anchorDomainCode: 'FUND', sections: [], isDefault: false, isActive: true,
      pipeline: { stageAttribute: '', stages: [], cardAttributes: [] },
    });
    assert.equal(input.pipeline, null);
    assert.equal(input.description, null);
  });
});
