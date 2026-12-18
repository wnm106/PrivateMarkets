import { describe, expect, it } from 'vitest';
import {
  DATA_FABRIC_TAB_INFO,
  RECORD_GRAPH_TAB_INFO,
  recordGraphTab,
  relationshipSentence,
  linkShape,
  linkShapes,
  linkShapeSentence,
  addMonths,
  dataFabricTabs,
  entityScopeCodes,
  entityScopeOptions,
  graphClusters,
  pickNeighbourhood,
  previousPoint,
  quarterEnd,
  schemaModel,
  sliceGraph,
  timePoints,
  type DataFabric,
} from './data-fabric-model';

function graph(): DataFabric {
  return {
    level: 'records',
    asOfDate: '2026-12-05',
    knowledgeDate: null,
    focusId: null,
    nodes: [
      { id: 'fund', code: 'F1', name: 'Fund One', domainCode: 'FUND', since: '2025-03-31', degree: 5, valueCount: 6, sources: [{ sourceCode: 'ADMIN', values: 4 }, { sourceCode: 'MANUAL', values: 2 }] },
      { id: 'pos', code: 'P1', name: 'Position One', domainCode: 'POSITION', since: '2026-03-31', degree: 2, valueCount: 3, sources: [{ sourceCode: 'ADMIN', values: 3 }] },
      { id: 'sec', code: 'S1', name: 'Security One', domainCode: 'SECURITY', since: '2026-10-31', degree: 2, valueCount: 0, sources: [] },
    ],
    edges: [
      { id: 'e1', parentId: 'pos', childId: 'fund', code: 'POSITION_FUND', validFrom: '2026-03-31', validTo: '9999-12-31', knownFrom: '2026-04-01T00:00:00Z', knownTo: '9999-12-31T23:59:59Z' },
      { id: 'e2', parentId: 'pos', childId: 'sec', code: 'POSITION_SECURITY', validFrom: '2026-10-31', validTo: '9999-12-31', knownFrom: '2026-11-01T00:00:00Z', knownTo: '9999-12-31T23:59:59Z' },
      { id: 'e3', parentId: 'pos', childId: 'sec', code: 'POSITION_SECURITY', validFrom: '2025-03-31', validTo: '2026-06-30', knownFrom: '2025-04-01T00:00:00Z', knownTo: '9999-12-31T23:59:59Z' },
    ],
    sources: [
      { code: 'ADMIN', name: 'Fund administrator', type: 'VENDOR', rank: 40, values: 7, entities: 2 },
      { code: 'MANUAL', name: 'Manual Entry', type: 'MANUAL', rank: 90, values: 2, entities: 1 },
    ],
    domains: [
      {
        code: 'FUND', name: 'Fund', groupName: 'Funds', parentDomainCode: null, color: '#7c3aed', entities: 1,
        attributes: [
          { code: 'FUND_NAME', name: 'Fund name', dataType: 'TEXT', timeVarying: false, refDomain: null, values: 1 },
          { code: 'NAV', name: 'NAV', dataType: 'NUMBER', timeVarying: true, refDomain: null, values: 1 },
        ],
        attributeCount: 2, timeVaryingCount: 1, referenceCount: 0,
      },
      { code: 'POSITION', name: 'Position', groupName: 'Securities', parentDomainCode: null, color: '#2563eb', entities: 1, attributes: [{ code: 'COST', name: 'Cost', dataType: 'NUMBER', timeVarying: false, refDomain: null, values: 1 }], attributeCount: 1, timeVaryingCount: 0, referenceCount: 0 },
      { code: 'SECURITY', name: 'Security', groupName: 'Securities', parentDomainCode: null, color: '#2563eb', entities: 1, attributes: [], attributeCount: 0, timeVaryingCount: 0, referenceCount: 0 },
    ],
    linkTypes: [
      { code: 'POSITION_FUND', name: 'Position in fund', parentDomain: 'POSITION', childDomain: 'FUND', cardinality: 'MANY_TO_ONE', declared: true, links: 1 },
      { code: 'POSITION_SECURITY', name: 'Position in security', parentDomain: 'POSITION', childDomain: 'SECURITY', cardinality: 'MANY_TO_MANY', declared: true, links: 2 },
    ],
    totals: { linksRead: 3, entitiesLinked: 3, truncated: false, valuesRead: 9, sampledRecords: 0 },
  };
}

describe('time points', () => {
  it('ends on the As Of date and steps back by quarter ends', () => {
    expect(timePoints('2026-12-05')).toEqual([
      '2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30', '2026-12-05',
    ]);
  });

  it('skips a quarter end that falls on the As Of date', () => {
    const points = timePoints('2026-09-30');
    expect(points[points.length - 1]).toBe('2026-09-30');
    expect(points[points.length - 2]).toBe('2026-06-30');
    expect(new Set(points).size).toBe(points.length);
  });

  it('holds a month end to the shorter month', () => {
    expect(addMonths('2026-05-31', -3)).toBe('2026-02-28');
    expect(quarterEnd(addMonths('2026-06-30', -3))).toBe('2026-03-31');
  });
});

describe('neighbourhood', () => {
  const ring = [
    { parentId: 'a', childId: 'b' }, { parentId: 'a', childId: 'c' }, { parentId: 'a', childId: 'd' },
    { parentId: 'd', childId: 'e' }, { parentId: 'x', childId: 'y' },
  ];

  it('walks outward from the busiest record, within the budget', () => {
    const { ids } = pickNeighbourhood(ring, { budget: 3, seeds: 1 });
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe('a');
  });

  it('centres on the focus record when it has links', () => {
    expect(pickNeighbourhood(ring, { budget: 10, focusId: 'e' }).ids[0]).toBe('e');
    expect(pickNeighbourhood(ring, { budget: 10, focusId: 'nobody' }).ids[0]).toBe('a');
  });

  it('carries on into another piece when the first is used up', () => {
    expect(new Set(pickNeighbourhood(ring, { budget: 20, seeds: 1 }).ids)).toEqual(new Set(['a', 'b', 'c', 'd', 'e', 'x', 'y']));
  });

  it('counts links, not neighbours, for degree', () => {
    const { degree } = pickNeighbourhood([{ parentId: 'a', childId: 'b' }, { parentId: 'a', childId: 'b' }], {});
    expect(degree.get('a')).toBe(2);
  });
});

describe('a date\'s slice', () => {
  const points = timePoints('2026-12-05');

  it('keeps only links live on the date and the records they touch', () => {
    const slice = sliceGraph(graph(), '2026-06-30', previousPoint(points, 5));
    expect(slice.edges.map((edge) => edge.id).sort()).toEqual(['e1', 'e3']);
    expect(slice.nodes.map((node) => node.id).sort()).toEqual(['fund', 'pos', 'sec']);
  });

  it('marks links that began since the previous stop as new', () => {
    const slice = sliceGraph(graph(), '2026-12-05', '2026-09-30');
    expect(slice.edges.find((edge) => edge.id === 'e2')?.status).toBe('new');
    expect(slice.edges.find((edge) => edge.id === 'e1')?.status).toBe('live');
  });

  it('shows links that ended since the previous stop only when asked', () => {
    expect(sliceGraph(graph(), '2026-09-30', '2026-06-30').edges.some((edge) => edge.status === 'ended')).toBe(false);
    const withEnded = sliceGraph(graph(), '2026-09-30', '2026-06-30', true);
    expect(withEnded.edges.find((edge) => edge.id === 'e3')?.status).toBe('ended');
  });

  it('drops a record with no live link', () => {
    const slice = sliceGraph(graph(), '2025-06-30', '2025-03-31');
    expect(slice.nodes.map((node) => node.id).sort()).toEqual(['pos', 'sec']);
  });
});

describe('graph clusters', () => {
  const domain = (code: string, name: string, groupName: string, parentDomainCode: string | null = null) => ({
    code, name, groupName, parentDomainCode, color: groupName === 'Funds' ? '#7c3aed' : '#2563eb',
    entities: 1, attributes: [], attributeCount: 0, timeVaryingCount: 0, referenceCount: 0,
  });

  it('gives every parent with children its own group, with its non-parent children, and leaves the rest in the category group', () => {
    const clusters = graphClusters({
      domains: [
        domain('FUND', 'Fund', 'Funds'),
        domain('CAPITAL_ACTIVITY', 'Capital Activity', 'Funds', 'FUND'),
        domain('NAV_STATEMENT', 'NAV Statement', 'Funds', 'FUND'),
        domain('NAV_LINE', 'NAV Line', 'Funds', 'NAV_STATEMENT'),
        domain('POSITION', 'Position', 'Funds'),
        domain('CASH_FLOW', 'Cash Flow', 'Funds', 'POSITION'),
        domain('CUSTODIAN', 'Custodian', 'Funds'),
        domain('ISSUER', 'Issuer', 'Securities'),
        domain('SECURITY', 'Security', 'Securities', 'ISSUER'),
        domain('PRICE', 'Price', 'Securities', 'SECURITY'),
      ],
    });
    const shape = (key: string) => {
      const cluster = clusters.byKey.get(key);
      return cluster && { label: cluster.label, parent: cluster.parentDomainCode, types: cluster.domainCodes.slice().sort() };
    };
    expect(shape('parent:FUND')).toEqual({ label: 'Fund', parent: 'FUND', types: ['CAPITAL_ACTIVITY', 'FUND'] });
    expect(shape('parent:NAV_STATEMENT')).toEqual({ label: 'NAV Statement', parent: 'NAV_STATEMENT', types: ['NAV_LINE', 'NAV_STATEMENT'] });
    expect(shape('parent:POSITION')).toEqual({ label: 'Position', parent: 'POSITION', types: ['CASH_FLOW', 'POSITION'] });
    expect(shape('group:Funds')).toEqual({ label: 'Funds', parent: null, types: ['CUSTODIAN'] });
    // A parent whose only child is itself a parent still starts a group of its own.
    expect(shape('parent:ISSUER')).toEqual({ label: 'Issuer', parent: 'ISSUER', types: ['ISSUER'] });
    expect(shape('parent:SECURITY')).toEqual({ label: 'Security', parent: 'SECURITY', types: ['PRICE', 'SECURITY'] });
    expect(clusters.of('CAPITAL_ACTIVITY').key).toBe('parent:FUND');
    expect(clusters.of('NAV_LINE').key).toBe('parent:NAV_STATEMENT');
    expect(clusters.of('CUSTODIAN').key).toBe('group:Funds');
    expect(clusters.list).toHaveLength(6);
  });

  it('keeps a type in its own category when its catalog parent sits in another category', () => {
    const clusters = graphClusters({
      domains: [
        domain('FUND', 'Fund', 'Funds'),
        domain('SECURITY', 'Security', 'Securities', 'FUND'),
        domain('OTHER', 'Other', 'Other', 'OTHER'),
      ],
    });
    expect(clusters.of('SECURITY').key).toBe('group:Securities');
    expect(clusters.of('FUND').key).toBe('group:Funds');
    expect(clusters.of('OTHER').key).toBe('group:Other');
  });
});

describe('Show entity type scopes', () => {
  const domain = (code: string, groupName: string, entities: number) => ({ ...({
    code, name: code, groupName, parentDomainCode: null, color: '#2563eb',
    entities, attributes: [], attributeCount: 0, timeVaryingCount: 0, referenceCount: 0,
  }) });

  it('offers the same Show choices from one shared list', () => {
    const graph = typeGraph();
    expect(entityScopeOptions(graph)).toEqual([
      { value: 'busiest', label: 'The 3 busiest entity types' },
      { value: 'group:Securities', label: 'Securities and what it links to (2 types)' },
      { value: 'group:Funds', label: 'Funds and what it links to (1 types)' },
      { value: 'all', label: 'All 3 entity types' },
    ]);
  });

  it('keeps one category and its direct relationship neighbours, and all types for all', () => {
    const graph = typeGraph();
    expect([...entityScopeCodes(graph, 'group:Funds')].sort()).toEqual(['FUND', 'POSITION']);
    expect([...entityScopeCodes(graph, 'group:Securities')].sort()).toEqual(['FUND', 'POSITION', 'SECURITY']);
    expect([...entityScopeCodes(graph, 'all')].sort()).toEqual(['FUND', 'POSITION', 'SECURITY']);
  });

  it('keeps the 16 busiest by relationship types touching them, then records', () => {
    const domains = Array.from({ length: 20 }, (_, i) => domain(`D${i}`, 'Group', i + 1));
    const linkTypes = Array.from({ length: 10 }, (_, i) => ({
      code: `L${i}`, name: `L${i}`, parentDomain: 'D19', childDomain: `D${i}`, cardinality: 'ONE_TO_MANY', declared: true, links: 1,
    }));
    const keep = entityScopeCodes({ domains, linkTypes }, 'busiest');
    expect(keep.size).toBe(16);
    expect([...keep].sort()).toEqual(['D0', 'D1', 'D14', 'D15', 'D16', 'D17', 'D18', 'D19', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9']);
  });
});

describe('table schema', () => {
  const model = schemaModel(graph(), '2026-12-05');

  it('draws a table per record type, with a history table for attributes that change', () => {
    expect(model.tables.filter((table) => table.kind === 'entity').map((table) => table.name).sort()).toEqual(['fund', 'position', 'security']);
    expect(model.tables.find((table) => table.name === 'fund_history')?.columns.map((column) => column.name)).toContain('nav');
    expect(model.tables.find((table) => table.name === 'fund')?.columns.map((column) => column.name)).not.toContain('nav');
  });

  it('stores a many to one link as a foreign key on the many side, and any other as a bridge table', () => {
    const fk = model.links.find((link) => link.code === 'POSITION_FUND');
    expect(fk).toMatchObject({ shape: 'foreign key', where: 'position.position_fund_id' });
    expect(model.tables.find((table) => table.name === 'position')?.columns.some((column) => column.name === 'position_fund_id' && column.key === 'FK')).toBe(true);
    expect(model.links.find((link) => link.code === 'POSITION_SECURITY')?.shape).toBe('bridge table');
    expect(model.tables.find((table) => table.name === 'position_security')?.kind).toBe('bridge');
  });

  it('counts what the design needs from the model itself', () => {
    expect(model.figures).toMatchObject({ entityTables: 3, historyTables: 1, bridgeTables: 1, attributes: 3, sources: 2, perSourceColumns: 6, timeVaryingAttributes: 1 });
  });

  it('asks the question about the busiest record with a query per link table naming its type', () => {
    expect(model.question?.subject).toBe('Fund One');
    expect(model.question?.linkTables).toBe(1);
    expect(model.question?.sql).toContain("l.valid_from <= '2026-12-05'");
  });
});

/** The same model at the types level: a node is an entity type and a line a relationship type. */
function typeGraph(): DataFabric {
  const base = graph();
  const counts = (live: boolean[]) => live.map((on) => (on ? 3 : 0));
  return {
    ...base,
    level: 'types',
    domains: base.domains.map((domain) => ({ ...domain, entities: ({ FUND: 5, POSITION: 40, SECURITY: 12 } as Record<string, number>)[domain.code] ?? 0 })),
    nodes: [
      { id: 'FUND', code: 'FUND', name: 'Fund', domainCode: 'FUND', since: '2025-06-30', degree: 9, valueCount: 4, sources: [{ sourceCode: 'ADMIN', values: 3 }, { sourceCode: 'MANUAL', values: 1 }], records: 5 },
      { id: 'POSITION', code: 'POSITION', name: 'Position', domainCode: 'POSITION', since: '2025-06-30', degree: 9, valueCount: 3, sources: [{ sourceCode: 'ADMIN', values: 3 }], records: 40 },
      { id: 'SECURITY', code: 'SECURITY', name: 'Security', domainCode: 'SECURITY', since: '2026-10-31', degree: 3, valueCount: 0, sources: [], records: 12 },
    ],
    edges: [
      { id: 'POSITION_FUND', parentId: 'POSITION', childId: 'FUND', code: 'POSITION_FUND', validFrom: '2025-06-30', validTo: '9999-12-31', knownFrom: '', knownTo: '', links: 3, counts: counts([false, true, true, true, true, true, true, true]) },
      { id: 'POSITION_SECURITY', parentId: 'POSITION', childId: 'SECURITY', code: 'POSITION_SECURITY', validFrom: '2026-10-31', validTo: '9999-12-31', knownFrom: '', knownTo: '', links: 3, counts: counts([false, false, false, false, false, false, false, true]) },
    ],
    totals: { linksRead: 18, entitiesLinked: 30, truncated: false, valuesRead: 7, sampledRecords: 12 },
  };
}

describe('tabs for the assistant', () => {
  it('publishes both tabs of the page, table schema first, with their purpose before the graph has loaded', () => {
    const tabs = dataFabricTabs(null, null);
    expect(Object.keys(tabs)).toEqual(['tableSchema', 'dataFabric']);
    for (const key of Object.keys(tabs) as Array<keyof typeof tabs>) {
      expect(tabs[key].data).toBeNull();
      expect(tabs[key].purpose).toBe(DATA_FABRIC_TAB_INFO[key].purpose);
      expect(tabs[key].howToRead).toBeTruthy();
    }
    expect(recordGraphTab(null, null)).toMatchObject({ label: 'Data Fabric', data: null, purpose: RECORD_GRAPH_TAB_INFO.purpose });
  });

  it('tells the entity types story for the date chosen, from the same slice the screen draws', () => {
    const tabs = dataFabricTabs(typeGraph(), '2026-12-05');
    const story = tabs.dataFabric.data as Record<string, any>;
    expect(story).toMatchObject({ entityTypes: 3, relationshipTypes: 2, linksOnDate: 6, newRelationshipTypes: 1, records: 57, sampledRecords: 12 });
    expect(story.relationshipList[0]).toMatchObject({ from: 'Position', to: 'Fund', cardinality: 'MANY_TO_ONE' });
    expect(story.entityTypeList[0]).toMatchObject({ entityType: 'Position', records: 40 });
    expect(story.sources[0]).toMatchObject({ source: 'Fund administrator', entityTypes: 2 });
    expect(story.timeline).toHaveLength(8);
    expect(story.timeline[0]).toMatchObject({ entityTypes: 0, relationshipTypes: 0 });
    expect(story.timeline[1]).toMatchObject({ entityTypes: 2, relationshipTypes: 1, links: 3 });
    expect(story.timeline[7]).toMatchObject({ entityTypes: 3, relationshipTypes: 2, links: 6 });
  });

  it('publishes the parent groups the graph draws and which parent each type is grouped under', () => {
    const grouped = typeGraph();
    grouped.domains = grouped.domains.map((domain) => (domain.code === 'SECURITY' ? { ...domain, parentDomainCode: 'POSITION' } : domain));
    const story = dataFabricTabs(grouped, '2026-12-05').dataFabric.data as Record<string, any>;
    expect(story.typeGroups).toContainEqual({ group: 'Position', category: 'Securities', parentEntityType: 'Position', entityTypes: 2 });
    expect(story.group).toBeUndefined();
    expect(story.entityTypeList.find((row: any) => row.entityType === 'Security')).toMatchObject({ group: 'Securities', groupedUnder: 'Position' });
    expect(story.entityTypeList.find((row: any) => row.entityType === 'Fund')).toMatchObject({ groupedUnder: null });
  });

  it('puts the table schema story beside it, with each relationship in a sentence', () => {
    const schema = dataFabricTabs(typeGraph(), '2026-12-05').tableSchema.data as Record<string, any>;
    expect(schema.figures.bridgeTables).toBe(1);
    expect(schema.relationships.find((row: any) => row.relationship === 'Position in fund').meaning).toBe('Many Position records belong to one Fund.');
    expect(schema.tables.find((row: any) => row.table === 'fund')).toMatchObject({ kind: 'entity', rows: 5 });
    expect(schema.question.about).toBe('one Fund record');
  });

  it('tells a record\'s own graph the way the records level reads', () => {
    const tab = recordGraphTab(graph(), '2026-12-05');
    const story = tab.data as Record<string, any>;
    expect(story).toMatchObject({ entities: 3, links: 2, newLinks: 1, multiSourceRecords: 1 });
    expect(story.timeline[story.timeline.length - 1]).toMatchObject({ date: '2026-12-05', links: 2 });
    expect(story.sources[0]).toMatchObject({ source: 'Fund administrator' });
  });
});

describe('relationship sentences', () => {
  it('say which side is one and which is many', () => {
    expect(relationshipSentence('ONE_TO_MANY', 'Fund', 'Position')).toBe('One Fund has many Position records.');
    expect(relationshipSentence('MANY_TO_MANY', 'A', 'B')).toContain('many B records');
    expect(relationshipSentence('ONE_TO_ONE', 'A', 'B')).toContain('Each A');
    expect(relationshipSentence('', 'A', 'B')).toBe('A A is linked to B records.');
  });
});

describe('linkShapes', () => {
  const type = (code: string, parentDomain: string, childDomain: string, cardinality: string, declared = true) =>
    ({ code, name: code, parentDomain, childDomain, cardinality, declared, links: 1 });

  it('splits the many end and runs one way when nothing joins the types the other way', () => {
    const shapes = linkShapes([type('POSITION_FUND', 'POSITION', 'FUND', 'MANY_TO_ONE'), type('FUND_BANK', 'FUND', 'BANK', 'ONE_TO_MANY')]);
    expect(linkShape(shapes, 'POSITION_FUND')).toEqual({ parent: 'many', child: 'one', twoWay: false, inverse: null });
    expect(linkShape(shapes, 'FUND_BANK')).toEqual({ parent: 'one', child: 'many', twoWay: false, inverse: null });
  });

  it('reads two types joining the same two types in opposite directions as one relationship both ways', () => {
    const shapes = linkShapes([type('SECURITY_ISSUER', 'SECURITY', 'ISSUER', 'ONE_TO_ONE'), type('ISSUER_SECURITY', 'ISSUER', 'SECURITY', 'ONE_TO_MANY')]);
    // Security is the many end from either side, because the inverse says one issuer has many securities.
    expect(linkShape(shapes, 'SECURITY_ISSUER')).toEqual({ parent: 'many', child: 'one', twoWay: true, inverse: 'ISSUER_SECURITY' });
    expect(linkShape(shapes, 'ISSUER_SECURITY')).toEqual({ parent: 'one', child: 'many', twoWay: true, inverse: 'SECURITY_ISSUER' });
  });

  it('does not call a type related to itself, or one read from its links, two-way', () => {
    const shapes = linkShapes([
      type('FUND_PARENT', 'FUND', 'FUND', 'MANY_TO_ONE'),
      type('FUND_CHILD', 'FUND', 'FUND', 'ONE_TO_MANY'),
      type('A_B', 'A', 'B', '', false),
      type('B_A', 'B', 'A', '', false),
    ]);
    expect(linkShape(shapes, 'FUND_PARENT').twoWay).toBe(false);
    expect(linkShape(shapes, 'A_B')).toEqual({ parent: 'unknown', child: 'unknown', twoWay: false, inverse: null });
    expect(linkShape(shapes, 'MISSING')).toEqual({ parent: 'unknown', child: 'unknown', twoWay: false, inverse: null });
  });

  it('says how the ends read', () => {
    expect(linkShapeSentence({ parent: 'many', child: 'one', twoWay: false, inverse: null }, 'Position', 'Fund'))
      .toBe('The line splits at Position: many Position records go with one Fund. It runs from Position to Fund, the way the arrow and the dots go.');
    expect(linkShapeSentence({ parent: 'one', child: 'many', twoWay: true, inverse: 'X' }, 'Issuer', 'Security', 'Security to issuer'))
      .toContain('declared both ways (with Security to issuer)');
  });
});
