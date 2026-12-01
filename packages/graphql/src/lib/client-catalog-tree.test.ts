import { describe, expect, it } from 'vitest';
import { parseTree, shapeTreeType } from './client-catalog';
import { parseAliasWords } from './semantic-aliases';

const TYPE_ROW = {
  domain_code: 'ISSUER',
  catalog_name: 'Issuer',
  display_name: 'Borrower',
  hidden: false,
  catalog_is_active: true,
  client_owned: false,
  in_modules: true,
  group_code: 'SECURITIES',
  group_name: 'Securities & market data',
  group_order: 10,
  display_order: 10,
  parent_domain_code: null,
  field_count: 2,
  hidden_field_count: 1,
  renamed_field_count: 1,
  fields_loaded: true,
  aliases: [
    { id: 's1', label: 'Obligor', client: false },
    { id: 'c1', label: 'Portfolio company', client: true },
  ],
  sections: [{ section_name: 'General', display_order: 1 }],
  fields: [
    { attribute_id: 'a1', attribute_code: 'COUNTRY', catalog_name: 'Country', display_name: null, section_name: 'General', sort_order: 10, is_required: true, is_derived: false, catalog_is_visible: true, hidden: false },
    { attribute_id: 'a2', attribute_code: 'FAX', catalog_name: 'Fax', display_name: 'Facsimile', section_name: '', sort_order: null, is_required: false, is_derived: false, catalog_is_visible: true, hidden: true },
  ],
};

describe('shapeTreeType', () => {
  it('reads one entity type of a client tree', () => {
    const type = shapeTreeType(TYPE_ROW);
    expect(type).toMatchObject({
      domainCode: 'ISSUER',
      catalogName: 'Issuer',
      displayName: 'Borrower',
      hidden: false,
      inModules: true,
      groupName: 'Securities & market data',
      fieldCount: 2,
      hiddenFieldCount: 1,
      renamedFieldCount: 1,
      fieldsLoaded: true,
    });
    // The client's own words come before the shared ones.
    expect(type.aliases).toEqual([
      { id: 'c1', label: 'Portfolio company', shared: false },
      { id: 's1', label: 'Obligor', shared: true },
    ]);
    expect(type.sections).toEqual([{ sectionName: 'General', displayOrder: 1 }]);
    expect(type.fields[0]).toMatchObject({ attributeCode: 'COUNTRY', isRequired: true, hidden: false, displayName: null });
    expect(type.fields[1]).toMatchObject({ attributeCode: 'FAX', displayName: 'Facsimile', hidden: true, sectionName: 'General', sortOrder: 0 });
  });

  it('reads the list form, which leaves sections and fields out', () => {
    const type = shapeTreeType({ ...TYPE_ROW, fields_loaded: false, sections: [], fields: [] });
    expect(type.fieldsLoaded).toBe(false);
    expect(type.fields).toEqual([]);
    expect(type.fieldCount).toBe(2);
  });

  it('treats a type as in the client modules and active unless told otherwise', () => {
    const type = shapeTreeType({ domain_code: 'ORDER' });
    expect(type).toMatchObject({ catalogName: 'ORDER', inModules: true, catalogIsActive: true, hidden: false, groupCode: null });
    expect(shapeTreeType({ domain_code: 'ORDER', in_modules: false, catalog_is_active: false }))
      .toMatchObject({ inModules: false, catalogIsActive: false });
  });
});

describe('parseTree', () => {
  it('reads the database answer, as an object or as text', () => {
    const answer = { client_id: 'c1', can_edit: true, session_client: false, types: [TYPE_ROW, { nothing: true }] };
    const tree = parseTree(answer);
    expect(tree).toMatchObject({ clientId: 'c1', canEdit: true, sessionClient: false });
    expect(tree.types.map((type) => type.domainCode)).toEqual(['ISSUER']);
    expect(parseTree(JSON.stringify(answer))).toEqual(tree);
  });

  it('refuses an answer that names no client', () => {
    expect(() => parseTree(null)).toThrow();
    expect(() => parseTree({ types: [] })).toThrow();
  });
});

describe('the words a client uses', () => {
  it('carry its field names and the entity types it turned off', () => {
    const words = parseAliasWords({
      client_id: 'c1',
      labels: { ISSUER: 'Borrower' },
      attribute_labels: { a2: 'Facsimile', a3: '' },
      types: [],
      names: [],
      attributes: [{ attribute_id: 'a2', alias_label: 'Facsimile', alias_code: 'FACSIMILE', domain_code: 'ISSUER', client: true }],
      hidden_attribute_ids: ['a9'],
      hidden_domain_codes: ['PRICE'],
    });
    expect(words.attributeLabels).toEqual({ a2: 'Facsimile' });
    expect(words.hiddenDomainCodes).toEqual(['PRICE']);
    expect(words.attributeAliases[0].aliasLabel).toBe('Facsimile');
  });

  it('have none of either on a database that does not send them yet', () => {
    const words = parseAliasWords({ client_id: 'c1', labels: {}, types: [], names: [], attributes: [], hidden_attribute_ids: [] });
    expect(words.attributeLabels).toEqual({});
    expect(words.hiddenDomainCodes).toEqual([]);
  });
});
