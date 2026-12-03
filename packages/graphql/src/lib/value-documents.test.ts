import { describe, expect, it } from 'vitest';
import { loadValueDocuments } from './value-documents';

function reader(files: Array<{ id: string; file_name: string }>) {
  const asked: string[][] = [];
  return {
    asked,
    schema: () => ({
      from: () => ({
        select: () => ({
          in: async (_column: string, ids: string[]) => {
            asked.push(ids);
            return { data: files.filter((file) => ids.includes(file.id)), error: null };
          },
        }),
      }),
    }),
  };
}

describe('loadValueDocuments', () => {
  it('names the file and reads the box a value was read from', async () => {
    const row = { metadata: { source_ref: { instance_id: 'f1', table_id: 'nav-report-statement', row: 0, column: 'NAV_TOTAL', location: { page: 3, x: 56, y: 136, w: 30, h: 9, precision: 'cell' } } } };
    const found = await loadValueDocuments(reader([{ id: 'f1', file_name: 'pack.pdf' }]), [row]);
    expect(found.get(row)).toEqual({ instanceId: 'f1', fileName: 'pack.pdf', tableId: 'nav-report-statement', row: 0, column: 'NAV_TOTAL', page: 3, x: 56, y: 136, w: 30, h: 9, precision: 'cell' });
  });

  it('keeps the cell when the reader gave no place on a page', async () => {
    const row = { metadata: { source_ref: { instance_id: 'f2', table_id: 't', row: 4, column: 'Par', location: null } } };
    const found = await loadValueDocuments(reader([{ id: 'f2', file_name: 'positions.xlsx' }]), [row]);
    expect(found.get(row)).toMatchObject({ fileName: 'positions.xlsx', row: 4, column: 'Par', page: null });
  });

  it('gives nothing for a value not read from a file, and keeps the pointer when the file cannot be named', async () => {
    const typed = { metadata: { raw_value: '5' } };
    const hidden = { metadata: { source_ref: { instance_id: 'other', row: 0, column: 'A', location: { page: 2, x: 1, y: 2, w: 3, h: 4, precision: 'cell' } } } };
    const files = reader([]);
    const found = await loadValueDocuments(files, [typed, hidden]);
    expect(found.get(typed)).toBeNull();
    expect(found.get(hidden)).toMatchObject({ instanceId: 'other', fileName: null, page: 2 });
    expect(files.asked).toEqual([['other']]);
  });

  it('takes the name the load stored, without reading uploads', async () => {
    const row = { metadata: { source_ref: { instance_id: 'f3', file_name: 'q3.pdf', row: 0, column: 'A', location: null } } };
    const files = reader([]);
    const found = await loadValueDocuments(files, [row]);
    expect(found.get(row)).toMatchObject({ fileName: 'q3.pdf' });
    expect(files.asked).toEqual([]);
  });
});
