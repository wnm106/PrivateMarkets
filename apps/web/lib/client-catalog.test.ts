import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fieldLock,
  fieldOn,
  fieldsState,
  fieldsToSet,
  filterTypes,
  groupsOf,
  matchedWords,
  nextOn,
  sectionsOf,
  shownName,
  typeState,
  typeSummary,
  unusedFieldIds,
  usageLabel,
  withType,
  type CatalogTree,
  type TreeField,
  type TreeType,
} from './client-catalog';

function field(patch: Partial<TreeField>): TreeField {
  return {
    attributeId: patch.attributeCode || 'id',
    attributeCode: 'CODE',
    catalogName: 'Name',
    displayName: null,
    sectionName: 'General',
    sortOrder: 0,
    isRequired: false,
    isDerived: false,
    catalogIsVisible: true,
    hidden: false,
    ...patch,
  };
}

const fields = [
  field({ attributeCode: 'RATING', catalogName: 'Rating', sectionName: 'Credit', sortOrder: 20 }),
  field({ attributeCode: 'COUNTRY', catalogName: 'Country', sectionName: 'General', sortOrder: 10, isRequired: true }),
  field({ attributeCode: 'LEVERAGE', catalogName: 'Net Leverage', displayName: 'Leverage', sectionName: 'Credit', sortOrder: 10 }),
  field({ attributeCode: 'FAX', catalogName: 'Fax', sectionName: 'general', sortOrder: 30, hidden: true }),
  field({ attributeCode: 'LEGACY', catalogName: 'Legacy', sectionName: 'Old', catalogIsVisible: false }),
];

function type(patch: Partial<TreeType> = {}): TreeType {
  return {
    domainCode: 'ISSUER',
    catalogName: 'Issuer',
    displayName: null,
    hidden: false,
    catalogIsActive: true,
    clientOwned: false,
    inModules: true,
    groupCode: 'SECURITIES',
    groupName: 'Securities',
    groupOrder: 10,
    displayOrder: 10,
    parentDomainCode: null,
    fieldCount: fields.length,
    hiddenFieldCount: 1,
    renamedFieldCount: 1,
    fieldsLoaded: true,
    aliases: [],
    sections: [
      { sectionName: 'General', displayOrder: 1 },
      { sectionName: 'Credit', displayOrder: 2 },
    ],
    fields,
    ...patch,
  };
}

describe('a field in the tree', () => {
  it('goes by the client name where the client has one', () => {
    assert.equal(shownName(fields[2]), 'Leverage');
    assert.equal(shownName(fields[0]), 'Rating');
  });

  it('is on unless this client or the catalog hides it', () => {
    assert.deepEqual(fields.map(fieldOn), [true, true, true, false, false]);
  });

  it('cannot be changed when it is required or hidden for everyone', () => {
    assert.deepEqual(fields.map(fieldLock), [null, 'Required on every record', null, null, 'Hidden for every client']);
  });
});

describe('sections of an entity type', () => {
  it('follow the type\'s own section order, then any section only a field names', () => {
    const sections = sectionsOf(type());
    assert.deepEqual(sections.map((section) => section.sectionName), ['General', 'Credit', 'Old']);
  });

  it('put a field under its section whatever the case, in field order', () => {
    const [general, credit] = sectionsOf(type());
    assert.deepEqual(general.fields.map((item) => item.attributeCode), ['COUNTRY', 'FAX']);
    assert.deepEqual(credit.fields.map((item) => item.attributeCode), ['LEVERAGE', 'RATING']);
  });

  it('leave out a section with no field', () => {
    const sections = sectionsOf(type({ sections: [{ sectionName: 'Empty', displayOrder: 0 }, { sectionName: 'General', displayOrder: 1 }] }));
    assert.ok(!sections.some((section) => section.sectionName === 'Empty'));
  });
});

describe('the boxes', () => {
  it('tick a section when every field a person can change is on', () => {
    const [general, credit, old] = sectionsOf(type());
    // General: Country is required and locked, Fax is off, so the changeable part is all off.
    assert.equal(fieldsState(general.fields), 'off');
    assert.equal(fieldsState(credit.fields), 'on');
    // Old holds only a field hidden for everyone.
    assert.equal(fieldsState(old.fields), 'off');
    assert.equal(fieldsState([fields[0], fields[3]]), 'some');
  });

  it('show an entity type as off, partly on, or on', () => {
    assert.equal(typeState(type({ hidden: true })), 'off');
    assert.equal(typeState(type()), 'some');
    assert.equal(typeState(type({ fields: fields.map((item) => ({ ...item, hidden: false })) })), 'on');
  });

  it('use the counts for a type whose fields are not loaded yet', () => {
    assert.equal(typeState(type({ fieldsLoaded: false, fields: [], hiddenFieldCount: 0 })), 'on');
    assert.equal(typeState(type({ fieldsLoaded: false, fields: [], hiddenFieldCount: 3 })), 'some');
  });

  it('turn everything on from a clear or partly ticked box, and off from a ticked one', () => {
    assert.equal(nextOn('off'), true);
    assert.equal(nextOn('some'), true);
    assert.equal(nextOn('on'), false);
  });

  it('change only the fields that differ and can be changed', () => {
    assert.deepEqual(fieldsToSet(fields, true), ['FAX']);
    assert.deepEqual(fieldsToSet(fields, false), ['RATING', 'LEVERAGE']);
  });
});

describe('the list of entity types', () => {
  const types = [
    type({ domainCode: 'DEAL', catalogName: 'Deal', groupCode: 'DEALS', groupName: 'Deals', groupOrder: 30 }),
    type({ domainCode: 'DEAL_TRANCHE', catalogName: 'Deal tranche', groupCode: 'DEALS', groupName: 'Deals', groupOrder: 30, displayOrder: 5, parentDomainCode: 'DEAL' }),
    type({ domainCode: 'SECURITY', catalogName: 'Security', displayOrder: 20 }),
    type({ displayName: 'Borrower', aliases: [{ id: 'a1', label: 'Obligor', shared: true }] }),
    type({ domainCode: 'ORDER', catalogName: 'Order', groupCode: null, groupName: null, groupOrder: 100000 }),
  ];

  it('groups them in catalog order, a child type after its parent', () => {
    const groups = groupsOf(types);
    assert.deepEqual(groups.map((group) => group.groupName), ['Securities', 'Deals', 'Other entity types']);
    assert.deepEqual(groups[0].types.map((item) => item.domainCode), ['ISSUER', 'SECURITY']);
    assert.deepEqual(groups[1].types.map((item) => `${item.domainCode}:${item.depth}`), ['DEAL:0', 'DEAL_TRANCHE:1']);
  });

  it('finds a type by its name, its code, the client name or a word', () => {
    assert.deepEqual(filterTypes(types, 'borrow').map((item) => item.domainCode), ['ISSUER']);
    assert.deepEqual(filterTypes(types, 'oblig').map((item) => item.domainCode), ['ISSUER']);
    assert.deepEqual(filterTypes(types, 'deal_tr').map((item) => item.domainCode), ['DEAL_TRANCHE']);
    assert.equal(filterTypes(types, ' ').length, types.length);
  });

  it('replaces one type and leaves the rest', () => {
    const tree: CatalogTree = { clientId: 'c1', clientName: 'Client', canEdit: true, sessionClient: false, types };
    const next = withType(tree, type({ hidden: true }));
    assert.equal(next.types.find((item) => item.domainCode === 'ISSUER')?.hidden, true);
    assert.equal(next.types.find((item) => item.domainCode === 'ISSUER')?.displayName, null);
    assert.equal(next.types.length, types.length);
    assert.equal(tree.types.find((item) => item.domainCode === 'ISSUER')?.hidden, false);
  });

  it('sums a type up in one line', () => {
    assert.equal(typeSummary(type()), '5 fields \u00b7 1 off \u00b7 1 renamed');
    assert.equal(typeSummary(type({ fieldsLoaded: false, fields: [], fieldCount: 1, hiddenFieldCount: 0, renamedFieldCount: 0 })), '1 field');
  });
});

describe('the words matched to a type', () => {
  it('lists the client name, the catalog name, the client words, then the shared ones', () => {
    const words = matchedWords(type({
      displayName: 'Borrower',
      aliases: [
        { id: 'a1', label: 'Portfolio company', shared: false },
        { id: 'a2', label: 'Obligor', shared: true },
      ],
    }));
    assert.deepEqual(words.map((word) => `${word.kind}:${word.label}`), [
      'name:Borrower', 'catalog:Issuer', 'own:Portfolio company', 'shared:Obligor',
    ]);
    assert.equal(words[2].id, 'a1');
  });

  it('lists a shared word once when the client uses it as the name', () => {
    const words = matchedWords(type({ displayName: 'Borrower', aliases: [{ id: 's1', label: 'borrower', shared: true }, { id: 's2', label: 'Obligor', shared: true }] }));
    assert.deepEqual(words.map((word) => `${word.kind}:${word.label}`), ['name:Borrower', 'catalog:Issuer', 'shared:Obligor']);
  });

  it('starts with the catalog name when the client has not named the type', () => {
    assert.deepEqual(matchedWords(type()).map((word) => word.kind), ['catalog']);
  });
});

describe('fields with no value', () => {
  const usage = new Map([['RATING', 12], ['COUNTRY', 0], ['LEVERAGE', 0], ['FAX', 0], ['LEGACY', 0]]);

  it('are the ones that are on, can be turned off, and hold nothing', () => {
    assert.deepEqual(unusedFieldIds(fields, usage), ['LEVERAGE']);
  });

  it('are none when usage was not counted', () => {
    assert.deepEqual(unusedFieldIds(fields, null), []);
  });

  it('are written as a count of records', () => {
    assert.equal(usageLabel(12, 40), '12 of 40');
    assert.equal(usageLabel(0, 40), 'None');
    assert.equal(usageLabel(1234, null), '1,234');
    assert.equal(usageLabel(undefined, 40), '\u2014');
  });
});
