import test from 'node:test';
import assert from 'node:assert/strict';
import { toDataSourceOptions } from './data-source-options';

test('a source takes its own colour, then its metadata colour, then grey', () => {
  const options = toDataSourceOptions([
    { sourceCode: 'ADMIN_X', sourceName: 'Admin X', color: '#112233', metadata: { color: '#999999' } },
    { sourceCode: 'ADMIN_Y', sourceName: 'Admin Y', color: null, metadata: { color: '#445566' } },
    { sourceCode: 'ADMIN_Z', sourceName: 'Admin Z', color: null, metadata: null },
  ]);
  assert.deepEqual(options.map((o) => [o.key, o.name, o.hex]), [
    ['admin_x', 'Admin X', '#112233'],
    ['admin_y', 'Admin Y', '#445566'],
    ['admin_z', 'Admin Z', '#475569'],
  ]);
});

test('with no sources from the API, the built-in list is used', () => {
  assert.ok(toDataSourceOptions([]).length > 0);
  assert.ok(toDataSourceOptions(null).length > 0);
});
