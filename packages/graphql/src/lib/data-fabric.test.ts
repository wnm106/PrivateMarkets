import { describe, expect, it } from 'vitest';
import { loadEntityTypeGraph, loadDataFabric } from './data-fabric';

/** A query builder that answers from a table's rows and records what it was asked. */
function fakeDb(tables: Record<string, any[]>, winners: any[]) {
  const asked: Array<{ table: string; filters: Array<[string, string, unknown]> }> = [];
  const rpcs: Array<{ fn: string; args: any }> = [];
  const make = (table: string) => {
    const query = { table, filters: [] as Array<[string, string, unknown]>, count: false, range: null as null | [number, number] };
    const chain: any = {
      select: (_columns: string, options?: { count?: string }) => { query.count = options?.count === 'exact'; return chain; },
      in: (column: string, values: unknown[]) => { query.filters.push([column, 'in', values]); return chain; },
      lte: (column: string, value: unknown) => { query.filters.push([column, 'lte', value]); return chain; },
      gte: (column: string, value: unknown) => { query.filters.push([column, 'gte', value]); return chain; },
      gt: (column: string, value: unknown) => { query.filters.push([column, 'gt', value]); return chain; },
      order: () => chain,
      range: (from: number, to: number) => { query.range = [from, to]; return chain; },
      then: (resolve: (value: unknown) => void) => {
        asked.push({ table: query.table, filters: query.filters });
        let rows = tables[query.table] ?? [];
        for (const [column, op, value] of query.filters) {
          if (op === 'in') rows = rows.filter((row) => (value as unknown[]).includes(row[column]));
        }
        const total = rows.length;
        if (query.range) rows = rows.slice(query.range[0], query.range[1] + 1);
        resolve({ data: rows, error: null, count: query.count ? total : null });
      },
    };
    return chain;
  };
  const client: any = {
    from: (table: string) => make(table),
    schema: () => client,
    // The winning-value reader answers for the records and attributes it is asked about, and no others.
    rpc: async (fn: string, args: { p_entity_ids: string[]; p_attribute_ids: string[] }) => {
      rpcs.push({ fn, args });
      if (fn === 'domain_record_counts') return { data: tables.record_counts ?? [], error: null };
      return { data: winners.filter((row) => args.p_entity_ids.includes(row.entity_id) && args.p_attribute_ids.includes(row.attribute_id)), error: null };
    },
  };
  return { client, asked, rpcs };
}

const link = (id: string, parent: string, child: string, code: string, from: string, to = '9999-12-31') => ({
  id, parent_entity_id: parent, child_entity_id: child, relationship_code: code, relationship_type: code, is_primary: true, metadata: null,
  valid_from: from, valid_to: to, system_from: '2026-01-01T00:00:00+00:00', system_to: '9999-12-31T23:59:59+00:00',
});

function world() {
  return {
    entity_relationships: [
      link('e1', 'pos', 'fund', 'POSITION_FUND', '2026-03-31'),
      link('e2', 'pos', 'sec', 'POSITION_SECURITY', '2026-03-31'),
      link('e3', 'pos2', 'fund', 'POSITION_FUND', '2025-06-30', '2026-06-30'),
      link('e4', 'hidden', 'fund', 'POSITION_FUND', '2025-06-30'),
    ],
    entity_master: [
      { entity_id: 'fund', entity_code: 'F1', entity_name: 'Fund One', domain_code: 'FUND' },
      { entity_id: 'pos', entity_code: 'P1', entity_name: 'Position One', domain_code: 'POSITION' },
      { entity_id: 'pos2', entity_code: 'P2', entity_name: 'Position Two', domain_code: 'POSITION' },
      { entity_id: 'sec', entity_code: 'S1', entity_name: 'Security One', domain_code: 'SECURITY' },
      // 'hidden' has no row the caller can read.
    ],
    domain_types: [
      { domain_code: 'FUND', domain_name: 'Fund', group_id: 'g1', parent_domain_code: null },
      { domain_code: 'POSITION', domain_name: 'Position', group_id: 'g1', parent_domain_code: 'FUND' },
      { domain_code: 'SECURITY', domain_name: 'Security', group_id: null, parent_domain_code: null },
    ],
    domain_groups: [{ id: 'g1', group_name: 'Funds', color: '#7c3aed' }],
    attribute_register: [
      { id: 'a-name', attribute_code: 'FUND_NAME', attribute_name: 'Fund name', data_type: 'TEXT', is_time_varying: false, reference_domain_code: null, domain_code: 'FUND' },
      { id: 'a-nav', attribute_code: 'NAV', attribute_name: 'NAV', data_type: 'NUMBER', is_time_varying: true, reference_domain_code: null, domain_code: 'FUND' },
      { id: 'a-cost', attribute_code: 'COST', attribute_name: 'Cost', data_type: 'NUMBER', is_time_varying: false, reference_domain_code: null, domain_code: 'POSITION' },
    ],
    relationship_types: [
      { relationship_code: 'POSITION_FUND', relationship_name: 'Position in fund', parent_domain_code: 'POSITION', child_domain_code: 'FUND', cardinality: 'MANY_TO_ONE' },
    ],
    record_counts: [{ domain_code: 'FUND', total_count: 5 }, { domain_code: 'POSITION', total_count: 40 }, { domain_code: 'SECURITY', total_count: 12 }],
    source_registry: [
      { id: 's-admin', source_code: 'ADMIN', source_name: 'Fund administrator', source_type: 'VENDOR', precedence_rank: 40 },
      { id: 's-manual', source_code: 'MANUAL', source_name: 'Manual Entry', source_type: 'MANUAL', precedence_rank: 90 },
    ],
  };
}

const winners = [
  { entity_id: 'fund', attribute_id: 'a-name', source_id: 's-admin' },
  { entity_id: 'fund', attribute_id: 'a-nav', source_id: 's-manual' },
  { entity_id: 'pos', attribute_id: 'a-cost', source_id: 's-admin' },
];

describe('loadDataFabric', () => {
  it('builds records, links, sources, types and relationship types from the shared readers', async () => {
    const { client } = fakeDb(world(), winners);
    const graph = await loadDataFabric(client, { asOfDate: '2026-12-05' });

    expect(graph.nodes.map((node) => node.id).sort()).toEqual(['fund', 'pos', 'pos2', 'sec']);
    const fund = graph.nodes.find((node) => node.id === 'fund')!;
    expect(fund).toMatchObject({ name: 'Fund One', domainCode: 'FUND', since: '2025-06-30', valueCount: 2 });
    // The fund has three links across the client, one of them to a record the caller cannot read.
    expect(fund.degree).toBe(3);
    expect(fund.sources).toEqual([{ sourceCode: 'ADMIN', values: 1 }, { sourceCode: 'MANUAL', values: 1 }]);

    expect(graph.edges.map((edge) => edge.id).sort()).toEqual(['e1', 'e2', 'e3']);
    expect(graph.edges.find((edge) => edge.id === 'e3')).toMatchObject({ validFrom: '2025-06-30', validTo: '2026-06-30' });
    expect(graph.edges.find((edge) => edge.id === 'e1')?.validTo).toBe('9999-12-31');

    expect(graph.sources.map((source) => [source.code, source.values, source.entities])).toEqual([['ADMIN', 2, 2], ['MANUAL', 1, 1]]);
    expect(graph.totals).toMatchObject({ linksRead: 4, entitiesLinked: 5, truncated: false, valuesRead: 3 });
  });

  it('gives each record type its group, its attributes and where its values came from', async () => {
    const { client } = fakeDb(world(), winners);
    const graph = await loadDataFabric(client, { asOfDate: '2026-12-05' });
    const fund = graph.domains.find((domain) => domain.code === 'FUND')!;
    expect(fund).toMatchObject({ name: 'Fund', groupName: 'Funds', parentDomainCode: null, color: '#7c3aed', entities: 1 });
    expect(fund.attributes.map((attribute) => [attribute.code, attribute.timeVarying, attribute.values])).toEqual([['FUND_NAME', false, 1], ['NAV', true, 1]]);
    expect(graph.domains.find((domain) => domain.code === 'SECURITY')).toMatchObject({ groupName: 'Other', parentDomainCode: null, attributes: [] });
  });

  it('takes a relationship type as declared, else from the types its links join', async () => {
    const { client } = fakeDb(world(), winners);
    const graph = await loadDataFabric(client, { asOfDate: '2026-12-05' });
    expect(graph.linkTypes.find((type) => type.code === 'POSITION_FUND')).toMatchObject({ declared: true, cardinality: 'MANY_TO_ONE', links: 2 });
    expect(graph.linkTypes.find((type) => type.code === 'POSITION_SECURITY')).toMatchObject({ declared: false, parentDomain: 'POSITION', childDomain: 'SECURITY', cardinality: 'MANY_TO_MANY' });
  });

  it('reads links over the slider window at the known instant, and winning values at the As Of date', async () => {
    const { client, asked, rpcs } = fakeDb(world(), winners);
    await loadDataFabric(client, { asOfDate: '2026-12-05' });
    const links = asked.find((query) => query.table === 'entity_relationships')!;
    expect(links.filters).toContainEqual(['valid_from', 'lte', '2026-12-05']);
    expect(links.filters).toContainEqual(['valid_to', 'gte', '2025-03-31']);
    expect(rpcs.length).toBeGreaterThan(0);
    expect(rpcs.every((call) => call.fn === 'winning_attribute_values' && call.args.p_as_of === '2026-12-05')).toBe(true);
  });

  it('applies a past Knowledge date to links and values alike', async () => {
    const { client, asked, rpcs } = fakeDb(world(), winners);
    const graph = await loadDataFabric(client, { asOfDate: '2026-12-05', knowledgeDate: '2026-06-30' });
    expect(graph.knowledgeDate).toBe('2026-06-30');
    const links = asked.find((query) => query.table === 'entity_relationships')!;
    expect(links.filters).toContainEqual(['system_from', 'lte', '2026-06-30T23:59:59.999Z']);
    expect(rpcs[0].args.p_knowledge).toBe('2026-06-30T23:59:59.999Z');
  });

  it('centres on the focus record, and says so only when it has links', async () => {
    const { client } = fakeDb(world(), winners);
    expect((await loadDataFabric(client, { asOfDate: '2026-12-05', focusEntityId: 'sec' })).focusId).toBe('sec');
    expect((await loadDataFabric(client, { asOfDate: '2026-12-05', focusEntityId: 'nobody' })).focusId).toBeNull();
  });

  it('around one record, shows only that record, the records it links to and the links that touch it', async () => {
    const { client } = fakeDb(world(), winners);
    const graph = await loadDataFabric(client, { asOfDate: '2026-12-05', focusEntityId: 'pos' });
    expect(graph.nodes.map((node) => node.id).sort()).toEqual(['fund', 'pos', 'sec']);
    expect(graph.edges.map((edge) => edge.id).sort()).toEqual(['e1', 'e2']);
    expect(graph.focusId).toBe('pos');
    // A record linked to the fund but not to this record is left out, and so is its link.
    expect(graph.nodes.some((node) => node.id === 'pos2')).toBe(false);
    expect(graph.edges.some((edge) => edge.id === 'e3')).toBe(false);
  });

  it('around a record with no links, draws nothing, not another record\'s neighbourhood', async () => {
    const { client } = fakeDb(world(), winners);
    const graph = await loadDataFabric(client, { asOfDate: '2026-12-05', focusEntityId: 'nobody' });
    expect(graph.nodes).toEqual([]);
    expect(graph.edges).toEqual([]);
    expect(graph.focusId).toBeNull();
  });

  it('reads nothing for a client with no links', async () => {
    const empty = { ...world(), entity_relationships: [] };
    const { client } = fakeDb(empty, winners);
    const graph = await loadDataFabric(client, { asOfDate: '2026-12-05' });
    expect(graph.nodes).toEqual([]);
    expect(graph.edges).toEqual([]);
    expect(graph.totals).toMatchObject({ linksRead: 0, entitiesLinked: 0 });
  });
});

describe('loadEntityTypeGraph', () => {
  it('makes a node of each entity type and a line of each relationship type, placed by the data', async () => {
    const { client } = fakeDb(world(), winners);
    const graph = await loadEntityTypeGraph(client, { asOfDate: '2026-12-05' });

    expect(graph.level).toBe('types');
    expect(graph.nodes.map((node) => node.id).sort()).toEqual(['FUND', 'POSITION', 'SECURITY']);
    const fund = graph.nodes.find((node) => node.id === 'FUND')!;
    // Records are the sidebar's counts; the first link began with the oldest link touching the type.
    expect(fund).toMatchObject({ name: 'Fund', records: 5, since: '2025-06-30' });
    // Sources come from the sampled records' winning values.
    expect(fund.sources).toEqual([{ sourceCode: 'ADMIN', values: 1 }, { sourceCode: 'MANUAL', values: 1 }]);

    const fundLine = graph.edges.find((edge) => edge.code === 'POSITION_FUND')!;
    expect(fundLine).toMatchObject({ parentId: 'POSITION', childId: 'FUND', validFrom: '2025-06-30', validTo: '9999-12-31', links: 2 });
    // None before the first link began; the links that ended on 2026-06-30 are gone from the last two stops.
    expect(fundLine.counts).toEqual([0, 2, 2, 2, 3, 3, 2, 2]);
  });

  it('reads an undeclared relationship type from the types a sample of its links joins', async () => {
    const { client } = fakeDb(world(), winners);
    const graph = await loadEntityTypeGraph(client, { asOfDate: '2026-12-05' });
    expect(graph.linkTypes.find((type) => type.code === 'POSITION_SECURITY')).toMatchObject({ declared: false, parentDomain: 'POSITION', childDomain: 'SECURITY' });
  });

  it('counts links across the client but samples records for sources', async () => {
    const { client, rpcs } = fakeDb(world(), winners);
    const graph = await loadEntityTypeGraph(client, { asOfDate: '2026-12-05' });
    expect(graph.totals).toMatchObject({ linksRead: 4, truncated: false });
    expect(graph.totals.sampledRecords).toBeGreaterThan(0);
    expect(rpcs.filter((call) => call.fn === 'winning_attribute_values').every((call) => call.args.p_entity_ids.length <= 10)).toBe(true);
    expect(graph.domains.find((domain) => domain.code === 'FUND')).toMatchObject({ entities: 5, attributeCount: 2, timeVaryingCount: 1 });
    expect(graph.domains.find((domain) => domain.code === 'POSITION')).toMatchObject({ parentDomainCode: 'FUND' });
  });
});
