import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextLine, nameInContext, sharedLabels, type RecordContext } from './record-context';

const deal = (id: string, name: string) => ({ id, entityCode: id.toUpperCase(), entityName: name, domainCode: 'DEAL' });
const covenant = (entityId: string, path: RecordContext['path'], otherParents = 0, key: RecordContext['key'] = []): RecordContext => ({ entityId, domainCode: 'DEAL_COVENANT', parentDomainCode: 'DEAL', path, otherParents, key });

test('a child record reads with its parent chain, or says none is linked', () => {
  assert.equal(contextLine(covenant('c1', [deal('d1', 'Project Linden')])), 'Project Linden');
  assert.equal(contextLine(covenant('c1', [deal('d1', 'Project Linden')], 2)), 'Project Linden (+2 more)');
  assert.equal(contextLine(covenant('c2', []), { DEAL: 'Deal' }), 'No deal linked');
  assert.equal(contextLine({ entityId: 'd', domainCode: 'DEAL', parentDomainCode: null, path: [], otherParents: 0, key: [] }), null);
  assert.equal(nameInContext('Maximum net leverage', covenant('c1', [deal('d1', 'Project Linden')])), 'Project Linden › Maximum net leverage');
});

test('only records whose name and chain both repeat need their code', () => {
  const contexts = new Map([
    ['a', covenant('a', [deal('d1', 'Project Linden')])],
    ['b', covenant('b', [deal('d2', 'Project Halyard')])],
    ['c', covenant('c', [deal('d2', 'Project Halyard')])],
  ]);
  const rows = [{ id: 'a', name: 'Minimum liquidity' }, { id: 'b', name: 'Minimum liquidity' }, { id: 'c', name: 'Minimum liquidity' }];
  assert.deepEqual([...sharedLabels(rows, (row) => row.id, (row) => row.name, contexts)].sort(), ['b', 'c']);
});

test('a key tells apart records that share a name and parent', () => {
  const due = (value: string) => [{ attributeCode: 'REPORT_DUE_DATE', attributeName: 'Due', value }];
  const linden = [deal('d1', 'Project Linden')];
  const nov = covenant('a', linden, 0, due('2026-11-20'));
  assert.equal(contextLine(nov), 'Project Linden · 2026-11-20');
  assert.equal(contextLine(nov, {}, (_code, value) => `due ${value}`), 'Project Linden · due 2026-11-20');
  assert.equal(nameInContext('Monthly financials', nov), 'Project Linden › Monthly financials (2026-11-20)');
  const contexts = new Map([['a', nov], ['b', covenant('b', linden, 0, due('2026-12-20'))]]);
  const rows = [{ id: 'a', name: 'Monthly financials' }, { id: 'b', name: 'Monthly financials' }];
  assert.equal(sharedLabels(rows, (row) => row.id, (row) => row.name, contexts).size, 0);
});
