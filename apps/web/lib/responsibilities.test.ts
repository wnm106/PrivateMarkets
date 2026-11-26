import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assignmentCounts,
  assignmentDraft,
  buildResponsibilityTree,
  coverageLabel,
  draftInput,
  draftProblem,
  editDraft,
  emptyDraft,
  holderLabel,
  recordDraft,
  responsibleSource,
  rowTarget,
  standing,
  type Responsibility,
} from './responsibilities';

function row(patch: Partial<Responsibility>): Responsibility {
  return {
    id: 'r-1',
    clientId: 'c-1',
    subjectType: 'ENTITY',
    entityId: 'e-1',
    entityName: 'Halyard II',
    domainCode: 'FUND',
    includeChildren: true,
    activityCode: null,
    activityName: null,
    userId: 'u-1',
    userName: 'Ana',
    roleCode: null,
    roleName: null,
    isBackup: false,
    note: null,
    isMine: false,
    canManage: true,
    createdAt: null,
    ...patch,
  };
}

describe('responsibilities', () => {
  it('names the person or the role', () => {
    assert.equal(holderLabel(row({})), 'Ana');
    assert.equal(holderLabel(row({ userId: null, userName: null, roleCode: 'OPS_LEAD', roleName: 'Operations lead' })), 'Anyone with the role Operations lead');
  });

  it('says what a row covers', () => {
    assert.equal(coverageLabel(row({})), 'Every activity · this record and the records under it');
    assert.equal(coverageLabel(row({ includeChildren: false, activityName: 'Reconciliation' })), 'Reconciliation · this record only');
    assert.equal(coverageLabel(row({ subjectType: 'DOMAIN', activityName: 'Data quality' })), 'Data quality');
  });

  it('checks a draft and builds its input', () => {
    const draft = emptyDraft();
    assert.match(draftProblem(draft) || '', /record/);
    draft.entityId = 'e-1';
    assert.match(draftProblem(draft) || '', /person/);
    draft.userId = 'u-1';
    assert.equal(draftProblem(draft), null);
    assert.deepEqual(draftInput(draft, 'c-1'), {
      subjectType: 'ENTITY',
      entityId: 'e-1',
      domainCode: null,
      activityCode: null,
      userId: 'u-1',
      roleCode: null,
      isBackup: false,
      includeChildren: true,
      note: null,
      clientId: null,
    });
    const domain = draftInput({ ...draft, subjectType: 'DOMAIN', domainCode: 'ISSUER', holderKind: 'ROLE', roleCode: 'OPS_LEAD', includeChildren: false, note: ' covers leave ' }, 'c-1');
    assert.deepEqual(
      { entityId: domain.entityId, domainCode: domain.domainCode, userId: domain.userId, roleCode: domain.roleCode, includeChildren: domain.includeChildren, note: domain.note, clientId: domain.clientId },
      { entityId: null, domainCode: 'ISSUER', userId: null, roleCode: 'OPS_LEAD', includeChildren: true, note: 'covers leave', clientId: 'c-1' },
    );
  });
});

describe('one record', () => {
  it('says where the people responsible now come from', () => {
    const person = { userId: 'u-1', name: 'Ana', isBackup: false };
    assert.equal(responsibleSource([], []), 'NONE');
    assert.equal(responsibleSource([person], []), 'ABOVE');
    assert.equal(responsibleSource([person], [row({ userId: 'u-1' })]), 'HERE');
  });

  it('starts an assignment on the record, with the records under it', () => {
    const draft = recordDraft('e-9', 'Fund A');
    assert.equal(draft.subjectType, 'ENTITY');
    assert.equal(draft.entityId, 'e-9');
    assert.equal(draft.includeChildren, true);
    assert.equal(draftProblem(draft), 'Choose the person who is responsible.');
    assert.equal(draftInput({ ...draft, userId: 'u-1' }, 'c-1').entityId, 'e-9');
  });
});

describe('the tree of entity types and entities', () => {
  const type = (code: string, name: string, displayOrder: number, parentCode: string | null = null) =>
    ({ code, name, groupName: 'Book', groupOrder: 1, displayOrder, parentCode });
  const domains = [type('FUND', 'Fund', 1), type('POSITION', 'Position', 2, 'FUND'), type('ISSUER', 'Issuer', 3)];
  const rows = [
    row({ id: 'a', isBackup: true, userName: 'Zed' }),
    row({ id: 'b', userName: 'Ana' }),
    row({ id: 'c', subjectType: 'DOMAIN', entityId: null, entityName: null, domainCode: 'ISSUER' }),
    row({ id: 'd', entityId: 'e-2', entityName: 'Brightwater III' }),
  ];

  it('lists every type, nested, with its assignments and backups last', () => {
    const tree = buildResponsibilityTree({ domains, rows });
    assert.deepEqual(tree.map((node) => [node.domain.code, node.depth]), [['FUND', 0], ['POSITION', 1], ['ISSUER', 0]]);
    assert.deepEqual(tree[0].records.map((record) => record.entityName), ['Brightwater III', 'Halyard II']);
    assert.deepEqual(tree[0].records[1].rows.map((entry) => entry.id), ['b', 'a']);
    assert.deepEqual(tree[2].typeRows.map((entry) => entry.id), ['c']);
  });

  it('keeps only what is assigned for one person', () => {
    const tree = buildResponsibilityTree({ domains, rows: [rows[2]], assignedOnly: true });
    assert.deepEqual(tree.map((node) => node.domain.code), ['ISSUER']);
    assert.deepEqual(buildResponsibilityTree({ domains, rows: [], assignedOnly: true }), []);
  });

  it('searches types and entities, adding the matches found elsewhere', () => {
    const matches = [{ id: 'e-7', entityName: 'Halyard position', domainCode: 'POSITION' }];
    const tree = buildResponsibilityTree({ domains, rows, query: 'halyard', matches });
    assert.deepEqual(tree.map((node) => [node.domain.code, node.records.map((record) => record.entityId)]), [['FUND', ['e-1']], ['POSITION', ['e-7']]]);
    const byType = buildResponsibilityTree({ domains, rows, query: 'fund' });
    assert.deepEqual(byType.map((node) => node.domain.code), ['FUND']);
    assert.equal(byType[0].records.length, 2);
  });

  it('never hides an assignment on a type the catalog does not list', () => {
    const tree = buildResponsibilityTree({ domains, rows: [row({ entityId: 'e-3', domainCode: 'RETIRED' })] });
    assert.ok(tree.some((node) => node.domain.code === 'RETIRED' && node.records.length === 1));
  });

  it('counts the types and entities assigned', () => {
    assert.deepEqual(assignmentCounts(rows), { types: 1, entities: 2 });
  });
});

describe('the row chosen in the tree', () => {
  it('finds where an assignment sits', () => {
    assert.deepEqual(rowTarget(row({}), 'Fund'), { subjectType: 'ENTITY', id: 'e-1', name: 'Halyard II', domainCode: 'FUND', typeName: 'Fund' });
    const onType = rowTarget(row({ subjectType: 'DOMAIN', entityId: null, entityName: null, domainCode: 'ISSUER' }), 'Issuer');
    assert.deepEqual([onType.subjectType, onType.id, onType.name], ['DOMAIN', 'ISSUER', 'Issuer']);
  });

  it('starts a new assignment on it, or opens one for change', () => {
    const entity = rowTarget(row({}), 'Fund');
    assert.equal(assignmentDraft(entity).entityId, 'e-1');
    assert.equal(draftProblem(assignmentDraft(entity, 'u-2')), null);
    const onType = rowTarget(row({ subjectType: 'DOMAIN', entityId: null, domainCode: 'ISSUER' }));
    assert.equal(assignmentDraft(onType, 'u-2').domainCode, 'ISSUER');
    const change = editDraft(entity, row({ userId: null, roleCode: 'OPS_LEAD', activityCode: 'REPORTING', isBackup: true, includeChildren: false, note: 'cover' }));
    assert.deepEqual(
      [change.holderKind, change.roleCode, change.activityCode, change.isBackup, change.includeChildren, change.note],
      ['ROLE', 'OPS_LEAD', 'REPORTING', true, false, 'cover'],
    );
  });

  it('says where the signed-in person stands', () => {
    const me = { userId: 'u-1', name: 'Ana', isBackup: false };
    assert.equal(standing({ subjectType: 'ENTITY', userId: null, people: [me], here: [] }), null);
    assert.match(standing({ subjectType: 'ENTITY', userId: 'u-1', people: [me], here: [] })!.text, /from above it or from its type/);
    assert.match(standing({ subjectType: 'ENTITY', userId: 'u-1', people: [{ ...me, isBackup: true }], here: [row({ isMine: true })] })!.text, /backup for this entity, named on it/);
    assert.equal(standing({ subjectType: 'ENTITY', userId: 'u-9', people: [me], here: [] })!.responsible, false);
    assert.equal(standing({ subjectType: 'DOMAIN', userId: null, people: [], here: [row({ subjectType: 'DOMAIN', isMine: true })] })!.responsible, true);
    assert.equal(standing({ subjectType: 'DOMAIN', userId: null, people: [], here: [] })!.responsible, false);
  });
});
