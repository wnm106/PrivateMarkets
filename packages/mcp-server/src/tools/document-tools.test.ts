import { describe, expect, it } from 'vitest';
import { groupByOwner, ownedCitation, ownerLabel } from './document-tools';

const brightwater = { entityId: 'e1', entityName: 'Project Brightwater', role: 'borrower' };
const cormorant = { entityId: 'e2', entityName: 'Project Cormorant', role: 'borrower' };

describe('document results keep their entity', () => {
  it('leads a citation with the record it binds', () => {
    expect(ownedCitation([brightwater], 'Credit Agreement, 7.1(b), page 91')).toBe('Project Brightwater · Credit Agreement, 7.1(b), page 91');
    expect(ownedCitation([], 'Credit Agreement')).toBe('Credit Agreement');
  });

  it('labels the owner with its role, or says the document is unlinked', () => {
    expect(ownerLabel([brightwater])).toBe('Project Brightwater (borrower)');
    expect(ownerLabel([])).toBe('Not linked to a record');
  });

  it('groups passages by entity so two deals never run together', () => {
    const groups = groupByOwner([
      { id: 1, owners: [brightwater] },
      { id: 2, owners: [cormorant] },
      { id: 3, owners: [brightwater] },
      { id: 4, owners: [] },
    ]);
    expect(groups.map((g) => [g.about, g.passages.map((p) => p.id)])).toEqual([
      ['Project Brightwater (borrower)', [1, 3]],
      ['Project Cormorant (borrower)', [2]],
      ['Not linked to a record', [4]],
    ]);
  });
});
