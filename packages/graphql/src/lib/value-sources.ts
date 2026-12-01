/**
 * Names the attribute and the source of stored value rows.
 *
 * Value rows are read on their own and their attribute and source looked up by
 * id, two small reads for any number of rows. A PostgREST embed such as
 * `source_registry!inner(...)` cannot be used here: the value table is
 * partitioned by client (20261128110000_partition_values_by_client), and the
 * schema cache no longer finds the relationship from the public
 * `entity_attribute_values` view to `source_registry` (PGRST200). Every reader
 * of value rows that needs a source's code or name calls this.
 */

export interface ValueRowIds {
  attribute_id?: string | null;
  source_id?: string | null;
}

export interface NamedValueRow {
  attribute_code: string;
  attribute_name: string;
  data_type: string | null;
  source_code: string;
  source_name: string;
}

interface Reader {
  from(table: string): any;
  schema(name: string): { from(table: string): any };
}

/**
 * The rows with attribute_code, attribute_name, data_type, source_code and source_name
 * added. A row whose attribute or source the caller cannot read is left out.
 */
export async function attachValueSources<T extends ValueRowIds>(supabase: Reader, rows: T[]): Promise<Array<T & NamedValueRow>> {
  if (rows.length === 0) return [];
  const attributeIds = [...new Set(rows.map((row) => row.attribute_id).filter(Boolean))] as string[];
  const sourceIds = [...new Set(rows.map((row) => row.source_id).filter(Boolean))] as string[];
  const [attributes, sources] = await Promise.all([
    attributeIds.length
      ? supabase.from('attribute_register').select('id, attribute_code, attribute_name, data_type').in('id', attributeIds)
      : Promise.resolve({ data: [], error: null }),
    sourceIds.length
      ? supabase.schema('entity_instances').from('source_registry').select('id, source_code, source_name').in('id', sourceIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (attributes.error) throw attributes.error;
  if (sources.error) throw sources.error;
  const attributeById = new Map<string, any>((attributes.data || []).map((attribute: any) => [attribute.id, attribute]));
  const sourceById = new Map<string, any>((sources.data || []).map((source: any) => [source.id, source]));
  const named: Array<T & NamedValueRow> = [];
  for (const row of rows) {
    const attribute = row.attribute_id ? attributeById.get(row.attribute_id) : undefined;
    const source = row.source_id ? sourceById.get(row.source_id) : undefined;
    if (!attribute?.attribute_code || !source?.source_code) continue;
    named.push({
      ...row,
      attribute_code: attribute.attribute_code,
      attribute_name: attribute.attribute_name,
      data_type: attribute.data_type ?? null,
      source_code: source.source_code,
      source_name: source.source_name,
    });
  }
  return named;
}
