/**
 * A deal's collateral pool, read on the server: the records of the collateral type the deal names
 * (DEAL_COLLATERAL_TYPE) that are linked to the deal, with that type's visible fields, as of the
 * As Of and Known dates.
 *
 * The deal's Collateral tab used to read every record of the type through `entities` and keep the
 * deal's own. A loan tape holds thousands of loans, each with a score of fields, so this reads only
 * the deal's records and sends their values as one array per record in the fields' order. The tab
 * adds the pool up itself (apps/web/lib/collateral-view.ts). Nothing here names a collateral type:
 * the link is found from the relationship types whose parent is the type and whose child is a deal.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant, links, loadEntities, read, text } from './fund-surface';
import { defsFor, inChunks, values } from './performance-store';

export interface CollateralPoolAttr {
  attributeCode: string;
  attributeName: string;
  dataType: string;
  description: string | null;
  displaySection: string | null;
  displayGroup: number | null;
  aggregationType: string | null;
  weightAttributeCode: string | null;
  listValues: string[];
}

export interface CollateralPool {
  /** The deal names no collateral type. */
  noType: boolean;
  domainCode: string | null;
  domainName: string | null;
  attrs: CollateralPoolAttr[];
  /** Each linked record; `values` holds one string per attr, in attrs' order ('' for none). */
  records: Array<{ id: string; code: string; name: string; values: string[] }>;
}

export async function loadCollateralPool(
  supabase: SupabaseClient,
  args: { dealId: string; asOfDate?: string | null; knowledgeDate?: string | null },
): Promise<CollateralPool> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const typeDefs = await defsFor(supabase, ['DEAL_COLLATERAL_TYPE']);
  const dealValues = await values(supabase, [args.dealId], typeDefs, asOf, knowledge);
  const domainCode = text(read(dealValues, args.dealId, typeDefs.get('DEAL_COLLATERAL_TYPE')));
  if (!domainCode) return { noType: true, domainCode: null, domainName: null, attrs: [], records: [] };

  const meta = supabase.schema('metadata_register');
  const [domain, register, relTypes] = await Promise.all([
    meta.from('domain_types').select('domain_name').eq('domain_code', domainCode).maybeSingle(),
    meta.from('attribute_register')
      .select('id, attribute_code, attribute_name, data_type, description, display_section, display_group, aggregation_type, weight_attribute_code, list_values, is_visible')
      .eq('domain_code', domainCode),
    meta.from('relationship_types').select('relationship_code').eq('parent_domain_code', domainCode).eq('child_domain_code', 'DEAL'),
  ]);
  for (const result of [domain, register, relTypes]) if (result.error) throw new Error(result.error.message);

  const attrRows = (register.data || []).filter((row) => row.is_visible !== false);
  const attrs: CollateralPoolAttr[] = attrRows.map((row) => ({
    attributeCode: row.attribute_code,
    attributeName: row.attribute_name,
    dataType: row.data_type,
    description: row.description ?? null,
    displaySection: row.display_section ?? null,
    displayGroup: row.display_group == null ? null : Number(row.display_group),
    aggregationType: row.aggregation_type ?? null,
    weightAttributeCode: row.weight_attribute_code ?? null,
    listValues: Array.isArray(row.list_values) ? row.list_values.map(String) : [],
  }));

  // The deal's records: linked to it by any link from the type to a deal, in force at the dates.
  const codes = (relTypes.data || []).map((row) => row.relationship_code as string);
  const rels = (await Promise.all(codes.map((code) => links(supabase, code, 'child_entity_id', [args.dealId], asOf, knowledge)))).flat();
  const ids = [...new Set(rels.map((row) => row.parent_entity_id))];
  const entities = (await inChunks(ids, 500, (chunk) => loadEntities(supabase, chunk))).filter((row) => row.domain_code === domainCode);
  const defs = new Map(attrRows.map((row) => [row.attribute_code as string, { id: row.id as string, code: row.attribute_code as string }]));
  const valueRows = await values(supabase, entities.map((row) => row.id), defs, asOf, knowledge);

  return {
    noType: false,
    domainCode,
    domainName: (domain.data?.domain_name as string | undefined) || domainCode,
    attrs,
    records: entities
      .map((row) => ({
        id: row.id,
        code: row.entity_code,
        name: row.entity_name,
        values: attrs.map((attr) => text(read(valueRows, row.id, defs.get(attr.attributeCode)))),
      }))
      .sort((a, b) => a.code.localeCompare(b.code)),
  };
}
