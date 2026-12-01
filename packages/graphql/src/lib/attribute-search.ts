import { aliasPhrase, assembleAttributeSearch, loadAliasWords, NO_ALIAS_WORDS, type AliasSearchResult } from './semantic-aliases';
import { hiddenDomainCodes } from './entity-search';

/**
 * Find a field, an entity type, or a record-name word from the words a person used.
 * Chat (`search_attributes`) and the Excel formula builder (`searchAttributes`) both read
 * this, so a word finds the same field in both places.
 */

type SearchClient = { from: (table: string) => any; rpc?: (fn: string, args?: Record<string, unknown>) => any };

const ATTRIBUTE_COLUMNS = 'id, attribute_code, attribute_name, description, data_type, reference_domain_code, domain_code';

export async function fetchAttributeSearch(
  supabase: SearchClient,
  query: string,
  limit?: number,
  options: {
    /**
     * Leave out fields on entity types turned off for search (Enabled for Search), the same
     * types record search leaves out. A field on no entity type stays in. The assistant's
     * @ list sets it; the formula builder and search_attributes find every field.
     */
    searchableOnly?: boolean;
  } = {},
): Promise<AliasSearchResult & { query: string }> {
  const phrase = String(query || '').replace(/[%_,()*]/g, ' ').trim().slice(0, 80);
  if (!phrase) throw new Error('query is required');
  const code = phrase.toUpperCase().replace(/\s+/g, '_');
  const cap = Math.min(Math.max(Number(limit) || 15, 1), 30);
  // Fields on hidden types are dropped after the read, so read more to still fill the list.
  const readCap = options.searchableOnly ? cap * 3 : cap;
  // The words of the client this session is working in: its own aliases win over the shared ones.
  const [attributes, words, domains] = await Promise.all([
    supabase.from('attribute_register').select(ATTRIBUTE_COLUMNS).or(`attribute_code.ilike.%${code}%,attribute_name.ilike.%${phrase}%,description.ilike.%${phrase}%`).order('attribute_code').limit(readCap),
    loadAliasWords(supabase).catch(() => NO_ALIAS_WORDS),
    supabase.from('domain_types').select('domain_code, domain_name, enabled_for_search').eq('is_active', true),
  ]);
  if (attributes.error) throw attributes.error;
  const wanted = aliasPhrase(phrase);
  const matches = (alias: { aliasLabel: string; aliasCode?: string | null }) =>
    aliasPhrase(alias.aliasLabel).includes(wanted) || aliasPhrase(alias.aliasCode || '').includes(wanted);
  const attributeAliases = wanted ? words.attributeAliases.filter(matches).slice(0, readCap) : [];
  const aliasIds = [...new Set(attributeAliases.map((alias) => alias.attributeId))];
  const known = new Set((attributes.data || []).map((row: { id: string }) => row.id));
  const missing = aliasIds.filter((id) => !known.has(id));
  const extra = missing.length
    ? await supabase.from('attribute_register').select(ATTRIBUTE_COLUMNS).in('id', missing)
    : { data: [], error: null };
  if (extra.error) throw extra.error;
  const found = assembleAttributeSearch(phrase, {
    attributes: [...(attributes.data || []), ...(extra.data || [])],
    attributeAliases: attributeAliases.map((alias) => ({
      attributeId: alias.attributeId,
      aliasLabel: alias.aliasLabel,
      aliasCode: alias.aliasCode || undefined,
      domainCode: alias.domainCode,
    })),
    nameAliases: words.nameAliases,
    domainAliases: words.domainAliases,
    domains: domains.error ? [] : (domains.data || []).map((row: any) => ({ domainCode: row.domain_code, domainName: row.domain_name })),
    limit: readCap,
  });
  if (!options.searchableOnly) return { ...found, query: phrase };
  const hidden = hiddenDomainCodes((domains.error ? [] : domains.data || []).map((row: any) => ({
    domainCode: String(row.domain_code || ''),
    domainName: String(row.domain_name || ''),
    enabledForSearch: row.enabled_for_search !== false,
  })));
  const shown = (domainCode: string | null | undefined) => !domainCode || !hidden.has(String(domainCode).toUpperCase());
  return {
    attributes: found.attributes.filter((hit) => shown(hit.domain_code)).slice(0, cap),
    entityTypes: found.entityTypes.filter((hit) => shown(hit.domain_code)).slice(0, cap),
    entityNames: found.entityNames.slice(0, cap),
    query: phrase,
  };
}
