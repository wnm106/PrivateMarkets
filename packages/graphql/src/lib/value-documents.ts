/**
 * Where a stored value was read from in a document.
 *
 * A load from a file writes `metadata.source_ref` on each value it stores: the
 * upload (import instance), the table and cell it was read from, and where that
 * cell sits on a page of the original file (feeds/feed-loader.ts `sourceRef`).
 * This reads that pointer back for the Sources view, naming the file, so a value
 * can open the document at the place it came from. A signed-in caller may not read
 * uploads directly (only the feed routes do, for the caller's client), so the name
 * comes from the pointer when the load stored it, else from the upload when it can
 * be read, else it is left for the screen to ask the feed route.
 */

export interface SourceDocument {
  instanceId: string;
  /** Null when neither the pointer nor a readable upload names it. */
  fileName: string | null;
  tableId: string | null;
  row: number | null;
  column: string | null;
  /** 1-based page of the file. Null when the reader gave no position (a spreadsheet, or a value with no box). */
  page: number | null;
  /** The box on the page, in points from the top left. */
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  /** How tight the box is: the value itself, its row, or only its table. */
  precision: string | null;
}

interface Reader {
  schema(name: string): { from(table: string): any };
}

interface StoredRef {
  instance_id?: string;
  file_name?: string;
  table_id?: string | null;
  row?: number;
  column?: string;
  location?: { page?: number; x?: number; y?: number; w?: number; h?: number; precision?: string } | null;
}

function refOf(row: { metadata?: unknown }): StoredRef | null {
  const metadata = row.metadata && typeof row.metadata === 'object' ? (row.metadata as Record<string, unknown>) : null;
  const ref = metadata?.source_ref as StoredRef | undefined;
  return ref && typeof ref.instance_id === 'string' ? ref : null;
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * The document each row was read from, by row, with the file named where it can be. Rows
 * with no pointer map to null.
 */
export async function loadValueDocuments<T extends { metadata?: unknown }>(supabase: Reader, rows: T[]): Promise<Map<T, SourceDocument | null>> {
  const out = new Map<T, SourceDocument | null>();
  const refs = rows.map((row) => [row, refOf(row)] as const);
  const ids = [...new Set(refs.filter(([, ref]) => ref && !ref.file_name).map(([, ref]) => ref!.instance_id))] as string[];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data, error } = await supabase.schema('entity_instances').from('import_instances').select('id, file_name').in('id', ids);
    if (!error) for (const item of (data || []) as Array<{ id: string; file_name: string }>) names.set(item.id, item.file_name);
  }
  for (const [row, ref] of refs) {
    if (!ref) {
      out.set(row, null);
      continue;
    }
    const fileName = (typeof ref.file_name === 'string' && ref.file_name) || names.get(ref.instance_id!) || null;
    const at = ref.location || null;
    out.set(row, {
      instanceId: ref.instance_id!,
      fileName,
      tableId: ref.table_id ?? null,
      row: num(ref.row),
      column: typeof ref.column === 'string' ? ref.column : null,
      page: num(at?.page),
      x: num(at?.x),
      y: num(at?.y),
      w: num(at?.w),
      h: num(at?.h),
      precision: typeof at?.precision === 'string' ? at.precision : null,
    });
  }
  return out;
}
