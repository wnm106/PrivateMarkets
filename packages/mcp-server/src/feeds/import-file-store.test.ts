import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { IMPORT_FILE_BUCKET, IMPORT_ROWS_PAGE, importFileBytes, importRows, importRowsPage, saveImportFile, saveImportRows } from './import-file-store';

type Row = Record<string, any>;

/** Storage and the two tables, enough for import-file-store. Every request is counted. */
function fakeDatabase(instances: Row[]) {
  const files = new Map<string, Buffer>();
  const rows: Row[] = [];
  const requests: { table: string; op: string; size: number }[] = [];
  const table = (name: string) => {
    const filters: ((row: Row) => boolean)[] = [];
    let op = 'select';
    let payload: any = null;
    let window: [number, number] | null = null;
    let limit: number | null = null;
    let one = false;
    const target = () => (name === 'import_rows' ? rows : instances);
    const run = () => {
      requests.push({ table: name, op, size: Array.isArray(payload) ? payload.length : 0 });
      if (op === 'insert') { rows.push(...payload); return { data: null, error: null }; }
      const matched = target().filter((row) => filters.every((keep) => keep(row)));
      if (op === 'delete') { for (const row of matched) target().splice(target().indexOf(row), 1); return { data: null, error: null }; }
      if (op === 'update') { for (const row of matched) Object.assign(row, payload); return { data: null, error: null }; }
      let data: any = [...matched].sort((a, b) => (a.row_index ?? 0) - (b.row_index ?? 0));
      if (window) data = data.slice(window[0], window[1] + 1);
      if (limit !== null) data = data.slice(0, limit);
      if (one) data = data[0] ?? null;
      return { data, error: null };
    };
    const builder: any = {
      select() { return builder; },
      insert(value: Row[]) { op = 'insert'; payload = value; return builder; },
      update(value: Row) { op = 'update'; payload = value; return builder; },
      delete() { op = 'delete'; return builder; },
      eq(column: string, value: unknown) { filters.push((row) => row[column] === value); return builder; },
      gte(column: string, value: number) { filters.push((row) => row[column] >= value); return builder; },
      order() { return builder; },
      range(from: number, to: number) { window = [from, to]; return builder; },
      limit(count: number) { limit = count; return builder; },
      maybeSingle() { one = true; return builder; },
      then(resolve: (value: unknown) => unknown) { return Promise.resolve(run()).then(resolve); },
    };
    return builder;
  };
  const client = {
    schema: () => ({ from: table }),
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, bytes: Buffer) => { files.set(`${bucket}/${path}`, bytes); return { data: { path }, error: null }; },
        download: async (path: string) => {
          const bytes = files.get(`${bucket}/${path}`);
          return bytes ? { data: new Blob([new Uint8Array(bytes)]), error: null } : { data: null, error: { message: 'not found' } };
        },
        remove: async (paths: string[]) => { for (const path of paths) files.delete(`${bucket}/${path}`); return { data: null, error: null }; },
      }),
    },
  } as unknown as SupabaseClient;
  return { client, files, rows, requests, instances };
}

const csvRows = (count: number) => Array.from({ length: count }, (_, n) => ({ position: `P-${n}`, quantity: String(n) }));

describe('import-file-store', () => {
  it('keeps the file in storage and the rows a page at a time, never in the import row', async () => {
    const db = fakeDatabase([{ id: 'i1', client_id: 'c1', rows_stored: false, parsed_rows: [], source_base64: '' }]);
    const bytes = Buffer.from('position,quantity\nP-0,0\n');
    const path = await saveImportFile(db.client, 'c1', 'i1', 'text/csv', bytes);
    await saveImportRows(db.client, 'c1', 'i1', csvRows(2500));

    expect(db.files.get(`${IMPORT_FILE_BUCKET}/${path}`)?.equals(bytes)).toBe(true);
    expect(db.instances[0]).toMatchObject({ file_path: path, rows_stored: true, row_count: 2500, source_base64: '', parsed_rows: [] });
    // 2,500 rows in three writes, none larger than a page.
    const writes = db.requests.filter((request) => request.table === 'import_rows' && request.op === 'insert');
    expect(writes.map((write) => write.size)).toEqual([IMPORT_ROWS_PAGE, IMPORT_ROWS_PAGE, 500]);
  });

  it('reads the rows back in file order, and a window reads only that window', async () => {
    const db = fakeDatabase([{ id: 'i1', client_id: 'c1', rows_stored: false }]);
    await saveImportRows(db.client, 'c1', 'i1', csvRows(2500));
    const instance = db.instances[0] as any;

    const all = await importRows(db.client, instance);
    expect(all).toHaveLength(2500);
    expect(all[2499]).toEqual({ position: 'P-2499', quantity: '2499' });

    const page = await importRowsPage(db.client, instance, 1200, 40);
    expect(page.total).toBe(2500);
    expect(page.rows.map((row) => row.position)).toEqual(Array.from({ length: 40 }, (_, n) => `P-${1200 + n}`));
  });

  it('replaces the rows when the file is read again', async () => {
    const db = fakeDatabase([{ id: 'i1', client_id: 'c1', rows_stored: false }]);
    await saveImportRows(db.client, 'c1', 'i1', csvRows(30));
    await saveImportRows(db.client, 'c1', 'i1', csvRows(3));
    expect(await importRows(db.client, db.instances[0] as any)).toHaveLength(3);
    expect(db.instances[0].row_count).toBe(3);
  });

  it('reads an import stored before the move from its own row', async () => {
    const legacy = { id: 'old', client_id: 'c1', rows_stored: false, file_path: null, parsed_rows: csvRows(5), source_base64: Buffer.from('old file').toString('base64') };
    const db = fakeDatabase([legacy]);
    // Selected without the heavy columns, as readers do: they are read only when needed.
    const selected = { id: 'old', rows_stored: false, file_path: null };

    expect((await importFileBytes(db.client, selected))?.toString()).toBe('old file');
    expect(await importRows(db.client, { ...selected })).toHaveLength(5);
    expect((await importRowsPage(db.client, { ...selected }, 3, 10)).rows.map((row) => row.position)).toEqual(['P-3', 'P-4']);
  });
});
