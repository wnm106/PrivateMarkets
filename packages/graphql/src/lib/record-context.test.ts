import { describe, expect, it } from 'vitest';
import { contextLabel, keyFields, linkReads, workOutContexts, type ContextReader, type RelationshipTypeRow } from './record-context';
import type { EntityRow, Rel } from './fund-surface';

const types: RelationshipTypeRow[] = [
  // Declared child-first, as the covenant link is: the covenant is the "parent" side.
  { relationship_code: 'COV_DEAL', parent_domain_code: 'DEAL_COVENANT', child_domain_code: 'DEAL' },
  { relationship_code: 'PERIOD_ISSUER', parent_domain_code: 'ISSUER', child_domain_code: 'PERIOD' },
  { relationship_code: 'STRUCT_PERIOD', parent_domain_code: 'PERIOD', child_domain_code: 'STRUCT' },
  { relationship_code: 'OLD', parent_domain_code: 'DEAL', child_domain_code: 'DEAL_COVENANT', is_active: false },
];

const entity = (id: string, name: string, domain: string): EntityRow => ({ id, entity_code: id.toUpperCase(), entity_name: name, domain_code: domain });
const rel = (parent: string, child: string): Rel => ({ parent_entity_id: parent, child_entity_id: child, valid_from: null, valid_to: null, system_from: null, system_to: null });

function reader(entities: EntityRow[], links: Record<string, Rel[]>, values: Record<string, string> = {}): ContextReader {
  const byId = new Map(entities.map((row) => [row.id, row]));
  return {
    identifiers: async () => [
      { domain_code: 'STRUCT', attribute_codes: ['NOT_THIS'], is_primary: false },
      { domain_code: 'STRUCT', attribute_codes: ['DUE', 'KIND'], is_primary: true },
    ],
    attributes: async (codes) => codes.map((code) => ({ id: `attr-${code}`, attribute_code: code, attribute_name: code.toLowerCase() })),
    values: async (ids, attributeIds) => ids.flatMap((id) => attributeIds
      .filter((attributeId) => values[`${id}|${attributeId.slice(5)}`] != null)
      .map((attributeId) => ({ entity_id: id, attribute_id: attributeId, golden_value: values[`${id}|${attributeId.slice(5)}`], golden_value_numeric: null }))),
    domainParents: async () => new Map<string, string | null>([
      ['DEAL', null], ['DEAL_COVENANT', 'DEAL'], ['ISSUER', null], ['PERIOD', 'ISSUER'], ['STRUCT', 'PERIOD'],
    ]),
    relationshipTypes: async () => types,
    entities: async (ids) => ids.map((id) => byId.get(id)).filter((row): row is EntityRow => Boolean(row)),
    links: async (read, ids) => (links[read.code] || []).filter((row) => ids.includes(read.column === 'parent_entity_id' ? row.parent_entity_id : row.child_entity_id)),
  };
}

describe('linkReads', () => {
  it('reads a relationship type in whichever direction it was declared, and skips inactive ones', () => {
    expect(linkReads(types, 'DEAL_COVENANT', 'DEAL')).toEqual([{ code: 'COV_DEAL', column: 'parent_entity_id' }]);
    expect(linkReads(types, 'PERIOD', 'ISSUER')).toEqual([{ code: 'PERIOD_ISSUER', column: 'child_entity_id' }]);
    expect(linkReads(types, 'DEAL', 'DEAL')).toEqual([]);
  });
});

describe('keyFields', () => {
  it('takes the primary identifier\'s fields, then a required one\'s', () => {
    expect(keyFields([{ domain_code: 'A', attribute_codes: ['X'], is_required: true }, { domain_code: 'A', attribute_codes: ['Y', 'Z'], is_primary: true }], 'A')).toEqual(['Y', 'Z']);
    expect(keyFields([{ domain_code: 'A', attribute_codes: ['X'], is_required: true }], 'A')).toEqual(['X']);
    expect(keyFields([{ domain_code: 'A', attribute_codes: [], is_primary: true }, { domain_code: 'A', attribute_codes: ['X'], is_active: false }], 'A')).toEqual([]);
  });
});

describe('workOutContexts', () => {
  it('reads the identifier fields that have a value as the record\'s key', async () => {
    const rows = [entity('s1', 'Monthly financials', 'STRUCT'), entity('s2', 'Monthly financials', 'STRUCT')];
    const contexts = await workOutContexts(reader(rows, {}, { 's1|DUE': '2026-11-20', 's1|KIND': 'Monthly', 's2|DUE': '2026-12-20' }), ['s1', 's2']);
    expect(contexts.map((context) => context.key.map((part) => part.value))).toEqual([['2026-11-20', 'Monthly'], ['2026-12-20']]);
  });

  it('tells apart same-named covenants by their deal', async () => {
    const rows = [
      entity('c1', 'Maximum net leverage', 'DEAL_COVENANT'),
      entity('c2', 'Maximum net leverage', 'DEAL_COVENANT'),
      entity('lib', 'House standard', 'DEAL_COVENANT'),
      entity('d1', 'Project Linden', 'DEAL'),
      entity('d2', 'Project Halyard', 'DEAL'),
    ];
    const contexts = await workOutContexts(reader(rows, { COV_DEAL: [rel('c1', 'd1'), rel('c2', 'd2')] }), ['c1', 'c2', 'lib', 'd1']);
    expect(contexts.map((context) => [context.entityId, contextLabel(context.path), context.parentDomainCode])).toEqual([
      ['c1', 'Project Linden', 'DEAL'],
      ['c2', 'Project Halyard', 'DEAL'],
      // A covenant with no deal says it has none; a deal has no parent type.
      ['lib', '', 'DEAL'],
      ['d1', '', null],
    ]);
  });

  it('follows the chain up to three records, outermost first', async () => {
    const rows = [entity('s', 'Senior debt', 'STRUCT'), entity('p', 'FY2025', 'PERIOD'), entity('i', 'Halyard Systems', 'ISSUER')];
    const [context] = await workOutContexts(reader(rows, { STRUCT_PERIOD: [rel('p', 's')], PERIOD_ISSUER: [rel('i', 'p')] }), ['s']);
    expect(contextLabel(context.path)).toBe('Halyard Systems › FY2025');
  });

  it('picks the first-named parent when a record has several and counts the others', async () => {
    const rows = [entity('c', 'Minimum liquidity', 'DEAL_COVENANT'), entity('b', 'Beta', 'DEAL'), entity('a', 'Alpha', 'DEAL')];
    const [context] = await workOutContexts(reader(rows, { COV_DEAL: [rel('c', 'b'), rel('c', 'a')] }), ['c']);
    expect(contextLabel(context.path)).toBe('Alpha');
    expect(context.otherParents).toBe(1);
  });

  it('ignores a linked record of the wrong type', async () => {
    const rows = [entity('c', 'Minimum liquidity', 'DEAL_COVENANT'), entity('x', 'Not a deal', 'ISSUER')];
    const [context] = await workOutContexts(reader(rows, { COV_DEAL: [rel('c', 'x')] }), ['c']);
    expect(context.path).toEqual([]);
  });
});
