import { describe, expect, it } from 'vitest';
import { compareColumns, differingColumns } from './map-compare';
import { importMapTabs, valueRows } from './import-map-tabs';
import type { ImportMapDetail } from './import-maps';
import type { ColumnAssignment, MappingTarget } from './suggest';

function column(sourceColumn: string, attributeCode: string | null, extra: Partial<ColumnAssignment> = {}): ColumnAssignment {
  return {
    sourceColumn,
    samples: [],
    role: attributeCode ? 'attribute' : 'ignore',
    domainCode: attributeCode ? 'POSITION' : null,
    attributeCode,
    parentDomainCode: null,
    filterEquals: null,
    transform: { kind: 'trim' },
    suggestion: { method: 'source_map', confidence: 1, reason: '' },
    ...extra,
  };
}

const targets: MappingTarget[] = [
  { key: 'ignore', group: 'File', label: 'Do not load', role: 'ignore', domainCode: null, attributeCode: null, parentDomainCode: null, dataType: null, referenceListCode: null },
  { key: 'attribute:POSITION:PAR', group: 'Position', label: 'Position · Par', role: 'attribute', domainCode: 'POSITION', attributeCode: 'PAR', parentDomainCode: null, dataType: 'NUMBER', referenceListCode: null },
  { key: 'attribute:POSITION:COST', group: 'Position', label: 'Position · Cost', role: 'attribute', domainCode: 'POSITION', attributeCode: 'COST', parentDomainCode: null, dataType: 'NUMBER', referenceListCode: null },
  { key: 'attribute:POSITION:CURRENCY', group: 'Position', label: 'Position · Currency', role: 'attribute', domainCode: 'POSITION', attributeCode: 'CURRENCY', parentDomainCode: null, dataType: 'STRING', referenceListCode: 'CURRENCY' },
];
const lists = [{ listCode: 'CURRENCY', values: [{ code: 'USD', label: 'US Dollar', synonyms: ['US$'] }, { code: 'EUR', label: 'Euro' }] }];

describe('comparing column choices', () => {
  it('finds a column moved to another field, and ignores one that did not change', () => {
    const changes = compareColumns([column('Par', 'PAR'), column('Cost', 'COST')], [column('Par', 'COST'), column('Cost', 'COST')]);
    expect(changes).toHaveLength(1);
    expect(changes[0].column).toBe('Par');
    expect(changes[0].before?.key).toBe('attribute:POSITION:PAR');
    expect(changes[0].after?.key).toBe('attribute:POSITION:COST');
  });

  it('counts a new value translation as a change', () => {
    const before = column('Ccy', 'CURRENCY', { transform: { kind: 'list', values: [] } });
    const after = column('Ccy', 'CURRENCY', { transform: { kind: 'list', values: [{ from: 'Dollars', to: 'USD' }] } });
    expect(compareColumns([before], [after])).toHaveLength(1);
  });

  it('does not count a column the saved map has never seen as differing from it', () => {
    const saved = [column('Par', 'PAR')];
    const file = [column('Par', 'PAR'), column('New column', 'COST')];
    expect(differingColumns(file, saved)).toEqual([]);
    expect(differingColumns([column('Par', 'COST')], saved)).toHaveLength(1);
  });

  it('matches column names whatever their case', () => {
    expect(compareColumns([column('PAR', 'PAR')], [column('par', 'PAR')])).toEqual([]);
  });
});

function detail(columns: ColumnAssignment[], extra: Partial<ImportMapDetail> = {}): ImportMapDetail {
  return {
    mapCode: 'TABLE-abc',
    name: 'Positions · Par, Cost',
    kind: 'POSITIONS',
    kindLabel: 'Positions',
    sourceCode: 'POSITION_FILE',
    sourceName: 'Position File',
    shared: false,
    version: 3,
    updatedAt: '2026-12-04T10:00:00Z',
    columnCount: columns.length,
    columnsPreview: '',
    fileCount: 2,
    lastLoadedAt: '2026-12-04T10:00:00Z',
    description: '',
    headers: columns.map((item) => item.sourceColumn),
    coreHeaders: columns.map((item) => item.sourceColumn),
    columns,
    changedBy: 'Ada',
    changeReason: 'Par was going to cost',
    files: [
      { id: 'f2', fileName: 'positions-nov.csv', receivedAt: '2026-12-01T00:00:00Z', asOfDate: '2026-11-30', status: 'SUCCEEDED', mapVersion: 3, mapChoice: null, created: 0, matched: 10, failed: 0 },
      { id: 'f1', fileName: 'positions-oct.csv', receivedAt: '2026-11-01T00:00:00Z', asOfDate: '2026-10-31', status: 'SUCCEEDED', mapVersion: 2, mapChoice: 'FILE', created: 10, matched: 0, failed: 1 },
    ],
    versions: [
      { version: 3, changedAt: '2026-12-04T10:00:00Z', changedBy: 'Ada', reason: 'Par was going to cost', changes: compareColumns([column('Par', 'COST')], [column('Par', 'PAR')]) },
      { version: 2, changedAt: '2026-11-01T00:00:00Z', changedBy: null, reason: null, changes: [] },
    ],
    latestValues: { Ccy: [{ value: 'Dollars', count: 4 }, { value: 'US$', count: 3 }, { value: 'Yen', count: 2 }, { value: 'EUR', count: 1 }] },
    latestFile: { id: 'f2', fileName: 'positions-nov.csv' },
    completeness: { scope: null, limits: { maxShare: 0.1, maxCount: 25, maxRowDrop: 0.2 }, recordTypes: [], loads: [] },
    ...extra,
  };
}

describe('the Import maps tabs', () => {
  const columns = [column('Par', 'PAR'), column('Notes', null), column('Ccy', 'CURRENCY', { transform: { kind: 'list', values: [{ from: 'Dollars', to: 'USD' }] } })];

  it('publishes every tab with data null until the map has loaded', () => {
    const tabs = importMapTabs(null, null, null);
    expect(Object.keys(tabs)).toEqual(['columns', 'values', 'completeness', 'files', 'history']);
    for (const tab of Object.values(tabs)) {
      expect(tab.data).toBeNull();
      expect(tab.purpose).toBeTruthy();
    }
  });

  it('says where each column goes in the words the screen uses', () => {
    const tabs = importMapTabs(detail(columns), targets, lists);
    const data = tabs.columns.data as { loaded: number; notLoaded: number; placement: Array<{ column: string; goesTo: string }> };
    expect(data.loaded).toBe(2);
    expect(data.notLoaded).toBe(1);
    expect(data.placement.find((row) => row.column === 'Par')?.goesTo).toBe('Position · Par');
    expect(data.placement.find((row) => row.column === 'Notes')?.goesTo).toBe('Not loaded');
  });

  it('lists the values that match nothing first, and reads a translation and a spelling as matched', () => {
    const map = detail(columns);
    const rows = valueRows(map, columns[2], lists[0]);
    expect(rows[0]).toMatchObject({ value: 'Yen', unmatched: true });
    expect(rows.find((row) => row.value === 'Dollars')).toMatchObject({ translatedTo: 'USD', unmatched: false });
    expect(rows.find((row) => row.value === 'US$')).toMatchObject({ matchedList: true, unmatched: false });
    expect(rows.find((row) => row.value === 'EUR')).toMatchObject({ matchedList: true });
    const values = importMapTabs(map, targets, lists).values.data as { columns: Array<{ unmatchedInLatestFile: Array<{ value: string }>; translations: Array<{ to: string }> }> };
    expect(values.columns[0].unmatchedInLatestFile.map((row) => row.value)).toEqual(['Yen']);
    expect(values.columns[0].translations[0].to).toBe('US Dollar');
  });

  it('counts files read with an earlier version and kept off the map', () => {
    const files = importMapTabs(detail(columns), targets, lists).files.data as { loadedWithAnEarlierVersion: number; keptOffTheMap: number };
    expect(files.loadedWithAnEarlierVersion).toBe(1);
    expect(files.keptOffTheMap).toBe(1);
  });

  it('tells each version with who made it, and names a version a load saved', () => {
    const history = importMapTabs(detail(columns), targets, lists).history.data as { versions: Array<{ by: string; changed: Array<{ column: string; before: string; after: string }> }> };
    expect(history.versions[0].changed[0]).toEqual({ column: 'Par', before: 'Position · Cost', after: 'Position · Par' });
    expect(history.versions[1].by).toBe('Saved by a load');
  });

  it('tells what the map is complete for, what a record left out means, and what the latest loads closed', () => {
    const map = detail(columns, {
      completeness: {
        scope: { domains: [{ domainCode: 'POSITION', partitionDomain: 'FUND' }] },
        limits: { maxShare: 0.1, maxCount: 25, maxRowDrop: 0.2 },
        recordTypes: [{ domainCode: 'POSITION', parentTypes: ['FUND'], policy: { domainCode: 'POSITION', clientId: null, zeroAttributes: ['QUANTITY'], endAttributes: [], endLinks: [], status: null } }],
        loads: [{ batchId: 'b1', fileName: 'positions-nov.csv', asOfDate: '2026-11-30', status: 'PROMOTED', at: null, absent: 3, closed: 0, kept: 0, held: 3, reverted: 0, guardrails: ['The file has 20 rows against 40.'] }],
      },
    });
    const data = importMapTabs(map, targets, lists).completeness.data as any;
    expect(data.completeFor).toEqual(['POSITION, for each FUND in the file']);
    expect(data.recordTypes[0].whenLeftOut).toBe('QUANTITY set to zero (shared rule).');
    expect(data.latestLoads[0]).toMatchObject({ leftOut: 3, held: 3, heldBecause: ['The file has 20 rows against 40.'] });
    expect((importMapTabs(detail(columns), targets, lists).completeness.data as any).completeFor).toMatch(/^Nothing/);
  });
});
