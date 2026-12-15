import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildLoadMap, loadMapTabs, recordsFromRows } from './load-map';
import type { ColumnAssignment } from './suggest';

function column(sourceColumn: string, role: ColumnAssignment['role'], domainCode: string | null, extra: Partial<ColumnAssignment> = {}): ColumnAssignment {
  return {
    sourceColumn,
    samples: ['x'],
    distinctCount: 2,
    role,
    domainCode,
    attributeCode: role === 'attribute' ? sourceColumn.toUpperCase().replace(/\W+/g, '_') : null,
    parentDomainCode: null,
    filterEquals: null,
    transform: { kind: 'trim' },
    suggestion: { method: 'alias', confidence: 0.95, reason: 'Same name.' },
    ...extra,
  } as ColumnAssignment;
}

const holdings: ColumnAssignment[] = [
  column('Fund', 'identity', 'FUND'),
  column('Issuer', 'identity', 'ISSUER'),
  column('Security ID', 'identity', 'SECURITY'),
  column('Security', 'name', 'SECURITY'),
  column('Coupon', 'attribute', 'SECURITY', { transform: { kind: 'percent' } as any }),
  column('Position ID', 'identity', 'POSITION'),
  column('Par', 'attribute', 'POSITION', { transform: { kind: 'number' } as any }),
  column('Market value', 'attribute', 'POSITION', { suggestion: { method: 'ai', confidence: 0.5, reason: 'Unsure.' } as any }),
  column('As of', 'as_of', null),
  column('Desk', 'ignore', null),
];

describe('load map', () => {
  const map = buildLoadMap(holdings, [], new Set());

  it('lists each record type once, parents before children, then the file and kept-out groups', () => {
    assert.deepEqual(map.types.map((type) => type.key), ['FUND', 'ISSUER', 'SECURITY', 'POSITION', 'file', 'skip']);
    const position = map.types.find((type) => type.key === 'POSITION')!;
    const security = map.types.find((type) => type.key === 'SECURITY')!;
    assert.equal(security.depth, 1);
    assert.equal(position.depth, 2, 'a position sits under its security, the deeper of its two parents');
    assert.deepEqual(position.parents.map((parent) => parent.code).sort(), ['FUND', 'SECURITY']);
    assert.ok(security.children.some((child) => child.code === 'POSITION'));
  });

  it('places every column once, identity first, and counts what is left to decide', () => {
    assert.equal(map.types.reduce((sum, type) => sum + type.columns.length, 0), holdings.length);
    const security = map.types.find((type) => type.key === 'SECURITY')!;
    assert.deepEqual(security.columns.map((item) => item.section), ['identity', 'identity', 'field']);
    assert.equal(security.columns[0].assignment.role, 'identity');
    assert.equal(map.pending, 1);
    assert.equal(map.types.find((type) => type.key === 'POSITION')!.pending, 1);
  });

  it('builds one record per identity value with values cleaned up as the load stores them', () => {
    const position = map.types.find((type) => type.key === 'POSITION')!;
    const rows = [
      { 'Position ID': 'P1', Par: '1,000', 'Market value': '' },
      { 'Position ID': 'P1', Par: '2,000', 'Market value': '990' },
      { 'Position ID': 'P2', Par: '3,000', 'Market value': '2950' },
      { 'Position ID': '', Par: '4,000', 'Market value': '1' },
    ];
    const records = recordsFromRows(position, rows);
    assert.equal(records.length, 2);
    assert.deepEqual(records[0], { key: 'P1', rows: 2, values: { 'Position ID': 'P1', Par: '1000', 'Market value': '990' } });
  });

  it('publishes both tabs, with no data until a record type and its rows are there', () => {
    const empty = loadMapTabs(map, null, null, null);
    assert.equal(empty.columns.data, null);
    assert.equal(empty.records.data, null);
    const security = map.types.find((type) => type.key === 'SECURITY')!;
    const tabs = loadMapTabs(map, security, [], { domains: [{ domainCode: 'SECURITY', distinctEntities: 2, created: 1, matched: 1, failed: 0 }] });
    assert.equal(tabs.columns.data?.selected, 'Securities');
    assert.equal(tabs.records.data?.newRecords, 1);
  });
});
