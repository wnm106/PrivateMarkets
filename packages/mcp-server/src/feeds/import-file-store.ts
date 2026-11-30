import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Where an uploaded file and the rows read from it are kept
 * (supabase/migrations/20261124200000_import_file_storage.sql).
 *
 * The file goes to the import-files storage bucket and the rows to
 * entity_instances.import_rows, a page at a time. Neither travels in the
 * import_instances row: a 30,000-row file sent that way, as one request, once
 * restarted the hosted database. An import stored before keeps its file in
 * source_base64 and its rows in parsed_rows, and is read from there.
 *
 * Every reader and writer of an import's file or rows goes through here.
 */

export const IMPORT_FILE_BUCKET = 'import-files';
/** Rows per write and per read. A page of rows is well under a megabyte. */
export const IMPORT_ROWS_PAGE = 1000;

type Row = Record<string, string>;

/** The columns of import_instances these read: select them with the rest of the row. */
export const STORED_FILE_COLUMNS = 'file_path, rows_stored';

export interface StoredFileRow {
  id: string;
  file_path?: string | null;
  rows_stored?: boolean | null;
  /** Only an import stored before the file moved out of the row has these; select them only where needed. */
  source_base64?: string | null;
  parsed_rows?: unknown;
}

function filePath(clientId: string, instanceId: string): string {
  return `${clientId}/${instanceId}/original`;
}

/** Keep the original file in storage and note where on the import. */
export async function saveImportFile(db: SupabaseClient, clientId: string, instanceId: string, mediaType: string, bytes: Buffer): Promise<string> {
  const path = filePath(clientId, instanceId);
  const uploaded = await db.storage.from(IMPORT_FILE_BUCKET).upload(path, bytes, { contentType: mediaType || 'application/octet-stream', upsert: true });
  if (uploaded.error) throw new Error(`The file could not be stored: ${uploaded.error.message}`);
  const noted = await db.schema('entity_instances').from('import_instances').update({ file_path: path }).eq('id', instanceId).eq('client_id', clientId);
  if (noted.error) throw new Error(noted.error.message);
  return path;
}

/** The original bytes of an import, wherever they are kept. Null when none were kept. */
export async function importFileBytes(db: SupabaseClient, row: StoredFileRow): Promise<Buffer | null> {
  if (row.file_path) {
    const downloaded = await db.storage.from(IMPORT_FILE_BUCKET).download(row.file_path);
    if (downloaded.error || !downloaded.data) throw new Error(`The stored file could not be read: ${downloaded.error?.message || 'nothing came back'}`);
    return Buffer.from(await downloaded.data.arrayBuffer());
  }
  if (row.source_base64 === undefined) {
    // An import stored before the move: its bytes are in the row, read only now.
    const legacy = await db.schema('entity_instances').from('import_instances').select('source_base64').eq('id', row.id).maybeSingle();
    if (legacy.error) throw new Error(legacy.error.message);
    row.source_base64 = legacy.data?.source_base64 ?? null;
  }
  return row.source_base64 ? Buffer.from(row.source_base64, 'base64') : null;
}

/** Remove a file kept for an import that was not stored after all. */
export async function removeImportFile(db: SupabaseClient, clientId: string, instanceId: string): Promise<void> {
  await db.storage.from(IMPORT_FILE_BUCKET).remove([filePath(clientId, instanceId)]);
}

/**
 * Replace the rows of an import, a page at a time, and mark them as kept in
 * import_rows. The count is kept on the import with them.
 */
export async function saveImportRows(db: SupabaseClient, clientId: string, instanceId: string, rows: Row[]): Promise<void> {
  const cleared = await db.schema('entity_instances').from('import_rows').delete().eq('instance_id', instanceId);
  if (cleared.error) throw new Error(cleared.error.message);
  for (let offset = 0; offset < rows.length; offset += IMPORT_ROWS_PAGE) {
    const page = rows.slice(offset, offset + IMPORT_ROWS_PAGE).map((cells, index) => ({ instance_id: instanceId, row_index: offset + index, cells }));
    const inserted = await db.schema('entity_instances').from('import_rows').insert(page);
    if (inserted.error) throw new Error(`The rows could not be stored: ${inserted.error.message}`);
  }
  const marked = await db.schema('entity_instances').from('import_instances')
    .update({ rows_stored: true, parsed_rows: [], row_count: rows.length })
    .eq('id', instanceId).eq('client_id', clientId);
  if (marked.error) throw new Error(marked.error.message);
}

/** Every row of an import, in file order. */
export async function importRows(db: SupabaseClient, row: StoredFileRow): Promise<Row[]> {
  if (!row.rows_stored) return legacyRows(db, row);
  const rows: Row[] = [];
  for (let from = 0; ; from += IMPORT_ROWS_PAGE) {
    const page = await db.schema('entity_instances').from('import_rows').select('cells')
      .eq('instance_id', row.id).order('row_index').range(from, from + IMPORT_ROWS_PAGE - 1);
    if (page.error) throw new Error(page.error.message);
    const data = (page.data || []) as { cells: Row }[];
    for (const item of data) rows.push(item.cells);
    if (data.length < IMPORT_ROWS_PAGE) return rows;
  }
}

/** Some rows of an import, from a row index on, and how many it has. */
export async function importRowsPage(db: SupabaseClient, row: StoredFileRow & { row_count?: number | null }, from: number, count: number): Promise<{ rows: Row[]; total: number }> {
  if (!row.rows_stored) {
    const all = await legacyRows(db, row);
    return { rows: all.slice(from, from + count), total: all.length };
  }
  const page = await db.schema('entity_instances').from('import_rows').select('cells')
    .eq('instance_id', row.id).gte('row_index', from).order('row_index').limit(count);
  if (page.error) throw new Error(page.error.message);
  return { rows: ((page.data || []) as { cells: Row }[]).map((item) => item.cells), total: Number(row.row_count ?? 0) };
}

async function legacyRows(db: SupabaseClient, row: StoredFileRow): Promise<Row[]> {
  if (row.parsed_rows === undefined) {
    const legacy = await db.schema('entity_instances').from('import_instances').select('parsed_rows').eq('id', row.id).maybeSingle();
    if (legacy.error) throw new Error(legacy.error.message);
    row.parsed_rows = legacy.data?.parsed_rows ?? [];
  }
  return (Array.isArray(row.parsed_rows) ? row.parsed_rows : []) as Row[];
}
