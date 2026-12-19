import type { GraphQLResolveInfo } from 'graphql';
import { Context } from '../context';
import { loadAttributeSequences, pickPersistedWinner, sequenceLabel, sequencePosition, storedRuleLabel } from '../lib/attribute-sequence';
import { fetchEntitySearchHits } from '../lib/entity-search';
import { applyOnReadAttributes, loadOnReadValues, mergeOnReadLineage } from '../lib/on-read-values';
import { calendarDay, knowledgeInstant, needsTemporalRead, overlayTemporalAttributes } from '../lib/temporal-attributes';
import { narrowedEntityMaster, tagHitsByViewScope, viewScopeFilter } from '../lib/view-scope';
import { entityListColumns, entityListSelection, entitySelection } from '../lib/entity-list-selection';
import { templateSide } from '../lib/template-inheritance';
import { dirtyAttributeCodes } from './calculation';
import { ensureAttributeSection } from './metadata';
import { resolveEntityClientId, resolveSchemaClientId, withClientNames } from './schema-scope';
import { OPEN_SYSTEM_TO, personValueColumns, personValueSourceCode, writeGoldenValue } from '../lib/golden-write';
import { ok } from '../lib/db-result';
import { groupBy, loaderFor } from '../lib/request-loaders';
import { assertRequiredParents } from '../lib/required-parents';
import { afterDealValueWrite } from '../lib/deal-bookings';

function normalizePrecedenceChain(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

function normalizeChainVersion(value: unknown): number {
  const version = Number(value);
  return Number.isFinite(version) && version > 0 ? Math.trunc(version) : 1;
}

const DOMAIN_TYPE_COLUMNS =
  'id, domain_code, domain_name, description, is_active, created_at, updated_at, client_id, group_id, parent_domain_code, is_core, display_order, enabled_for_search';

type CatalogCounts = {
  shared: number;
  owned: Record<string, number>;
  templates: Record<string, number>;
};

const catalogCountCache = new WeakMap<object, Promise<CatalogCounts>>();
interface CatalogType {
  name: string;
  isActive: boolean;
}

const catalogNameCache = new WeakMap<object, Promise<Map<string, CatalogType>>>();

/**
 * The catalog's own name and active flag for every entity type, read once per
 * request from the catalog table. The public view's name is what the session's
 * client calls the type, and its flag is false for a type that client turned off.
 */
function catalogNames(context: Context): Promise<Map<string, CatalogType>> {
  const cached = catalogNameCache.get(context);
  if (cached) return cached;
  const pending = (async () => {
    const { data, error } = await context.supabase
      .schema('metadata_register')
      .from('domain_types')
      .select('domain_code, domain_name, is_active');
    if (error) throw error;
    return new Map((data || []).map((row: { domain_code: string; domain_name: string; is_active: boolean | null }) =>
      [row.domain_code, { name: row.domain_name, isActive: row.is_active !== false }]));
  })();
  catalogNameCache.set(context, pending);
  return pending;
}

const GROUP_COLORS = ['#2563eb', '#7c3aed', '#059669', '#c2410c', '#be185d', '#0369a1', '#b45309', '#0f766e'];

function groupCodeFromName(name: string) {
  const base = name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return base || 'GROUP';
}

function mapGroup(row: any) {
  if (!row) return null;
  return {
    id: row.id,
    groupCode: row.group_code,
    groupName: row.group_name,
    description: row.description ?? null,
    color: row.color,
    displayOrder: row.display_order ?? 0,
  };
}

function mapDomainRow(row: any, group: ReturnType<typeof mapGroup>) {
  return {
    id: row.id,
    domainCode: row.domain_code,
    domainName: row.domain_name,
    description: row.description,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    clientId: row.client_id ?? null,
    isCore: Boolean(row.is_core),
    displayOrder: row.display_order ?? 0,
    enabledForSearch: row.enabled_for_search !== false,
    parentDomainCode: row.parent_domain_code ?? null,
    group,
  };
}

async function loadCatalogCounts(supabase: Context['supabase']): Promise<CatalogCounts> {
  const { data, error } = await supabase.rpc('domain_type_catalog_counts');
  if (error) throw error;
  const payload = typeof data === 'string' ? JSON.parse(data) : (data || {});
  return {
    shared: Number(payload.shared || 0),
    owned: payload.owned && typeof payload.owned === 'object' ? payload.owned : {},
    templates: payload.templates && typeof payload.templates === 'object' ? payload.templates : {},
  };
}

function catalogCounts(context: Context): Promise<CatalogCounts> {
  const cached = catalogCountCache.get(context);
  if (cached) return cached;
  const pending = loadCatalogCounts(context.supabase);
  catalogCountCache.set(context, pending);
  return pending;
}

async function loadGroups(supabase: Context['supabase']) {
  const { data, error } = await supabase
    .from('domain_groups')
    .select('id, group_code, group_name, description, color, display_order')
    .order('display_order');
  if (error) throw error;
  return data || [];
}

async function groupIdForCode(supabase: Context['supabase'], groupCode: string | null) {
  if (!groupCode) return null;
  const { data, error } = await supabase.from('domain_groups').select('id').eq('group_code', groupCode).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`Unknown entity group ${groupCode}.`);
  return data.id as string;
}

async function assertParentPlacement(
  supabase: Context['supabase'],
  domainCode: string,
  parentCode: string | null,
  groupId: string | null,
) {
  if (!parentCode) return;
  if (parentCode === domainCode) throw new Error('An entity type cannot sit under itself.');
  const { data: parent, error } = await supabase
    .from('domain_types')
    .select('group_id')
    .eq('domain_code', parentCode)
    .maybeSingle();
  if (error) throw error;
  if (!parent) throw new Error(`Unknown parent entity type ${parentCode}.`);
  if (!groupId || parent.group_id !== groupId) {
    throw new Error('Nest an entity type under another type in the same group.');
  }

  const seen = new Set<string>([domainCode]);
  let cursor: string | null = parentCode;
  while (cursor) {
    if (seen.has(cursor)) throw new Error('That parent would create a loop.');
    seen.add(cursor);
    const { data: row, error: walkError }: { data: { parent_domain_code: string | null } | null; error: Error | null } = await supabase
      .from('domain_types')
      .select('parent_domain_code')
      .eq('domain_code', cursor)
      .maybeSingle();
    if (walkError) throw walkError;
    cursor = row?.parent_domain_code ?? null;
  }
}

async function nextDisplayOrder(supabase: Context['supabase'], groupId: string | null) {
  let query = supabase.from('domain_types').select('display_order').order('display_order', { ascending: false }).limit(1);
  query = groupId ? query.eq('group_id', groupId) : query.is('group_id', null);
  const { data, error } = await query;
  if (error) throw error;
  return Number(data?.[0]?.display_order || 0) + 10;
}

async function presentDomain(context: Context, row: any) {
  const groups = await loadGroups(context.supabase);
  const group = mapGroup(groups.find((item: any) => item.id === row.group_id));
  const [presented] = await withClientNames(context, [mapDomainRow(row, group)]);
  return presented;
}

type LinkInput = {
  parentEntityId?: string;
  childEntityId?: string;
  relationshipType: string;
  relationshipCode: string;
  isPrimary?: boolean | null;
  validFrom: string;
};

/**
 * Makes one side of a record's current links match `wanted`. `parent` means the
 * record is the child of each link. A wanted link that is already current is
 * left alone. A current link that is no longer wanted ends as current knowledge
 * (system_to = now) and keeps its valid dates, so earlier knowledge dates still
 * see it. A new link is added. A link whose only change is its primary flag or
 * type is updated in place: links are unique on (parent, child, code, valid_from)
 * whatever their system time, so it cannot be ended and written again.
 */
export async function replaceLinks(context: Context, entityId: string, side: 'parent' | 'child', wanted: LinkInput[]) {
  const own = side === 'parent' ? 'child_entity_id' : 'parent_entity_id';
  const other = side === 'parent' ? 'parent_entity_id' : 'child_entity_id';
  const { data: current, error } = await context.supabase
    .from('entity_relationships')
    .select('id, parent_entity_id, child_entity_id, relationship_code, relationship_type, is_primary, valid_from')
    .eq(own, entityId)
    .eq('system_to', OPEN_SYSTEM_TO);
  if (error) throw error;

  const keyOf = (otherId: string, code: string, validFrom: string) => `${otherId}|${code}|${String(validFrom).slice(0, 10)}`;
  const currentByKey = new Map((current || []).map((row: any) => [keyOf(row[other], row.relationship_code, row.valid_from), row]));
  const rows = wanted.map((rel) => ({
    parent_entity_id: side === 'parent' ? rel.parentEntityId : entityId,
    child_entity_id: side === 'parent' ? entityId : rel.childEntityId,
    relationship_type: rel.relationshipType,
    relationship_code: rel.relationshipCode,
    is_primary: rel.isPrimary ?? false,
    valid_from: rel.validFrom,
  }));
  const wantedKeys = new Set(rows.map((row) => keyOf(String(row[other]), row.relationship_code, row.valid_from)));

  for (const row of current || []) {
    if (wantedKeys.has(keyOf((row as any)[other], row.relationship_code, row.valid_from))) continue;
    const { data: ended, error: endError } = await context.supabase
      .from('entity_relationships')
      .update({ system_to: new Date().toISOString() })
      .eq('id', row.id)
      .eq('system_to', OPEN_SYSTEM_TO)
      .select('id');
    if (endError) throw endError;
    if (!ended?.length) throw new Error('A link could not be ended. You may not edit one of the linked records.');
  }

  for (const row of rows) {
    const existing = currentByKey.get(keyOf(String(row[other]), row.relationship_code, row.valid_from));
    if (existing) {
      if (existing.is_primary === row.is_primary && existing.relationship_type === row.relationship_type) continue;
      // Ended and written again, so the link's earlier version stays in history.
      const { data: changed, error: changeError } = await context.supabase
        .schema('entity_instances')
        .rpc('revise_relationship', {
          p_id: existing.id,
          p_is_primary: row.is_primary,
          p_relationship_type: row.relationship_type,
        });
      if (changeError) throw changeError;
      if (!changed) throw new Error('A link could not be changed. You may not edit one of the linked records.');
      continue;
    }
    const { error: insertError } = await context.supabase.from('entity_relationships').insert(row);
    if (insertError) {
      if ((insertError as { code?: string }).code === '23505') {
        throw new Error(`A ${row.relationship_code} link that started on ${row.valid_from} was ended before. Give the new link a different start date.`);
      }
      throw insertError;
    }
  }
}

interface RelationshipFilter {
  entityId?: string | null;
  entityIds?: string[] | null;
  entityCode?: string | null;
  domainCode?: string | null;
  relationshipCode?: string | null;
  relationshipType?: string | null;
}

const NO_MATCH = '00000000-0000-0000-0000-000000000000';

/**
 * The ids of records linked to the ones a relationship filter names, for the
 * entities query's hasChild and hasParent. `listed` is the side of the link
 * the records being listed sit on: hasChild lists parents, hasParent lists
 * children. A link counts when it is in force at the As Of date and known at
 * the Knowledge date (now when none is given).
 */
async function linkedEntityIds(
  supabase: Context['supabase'],
  filter: RelationshipFilter,
  listed: 'parent' | 'child',
  asOfDate?: string | null,
  knowledgeDate?: string | null,
): Promise<string[]> {
  const related = listed === 'parent' ? 'child_entity_id' : 'parent_entity_id';
  const own = listed === 'parent' ? 'parent_entity_id' : 'child_entity_id';
  let relatedIds = [...(filter.entityIds || []), ...(filter.entityId ? [filter.entityId] : [])];
  if (filter.entityCode) {
    let lookup = supabase.from('master_entities').select('id').eq('entity_code', filter.entityCode);
    if (filter.domainCode) lookup = lookup.eq('domain_code', filter.domainCode);
    const { data } = ok(await lookup);
    relatedIds.push(...(data || []).map((row: { id: string }) => row.id));
    if (!relatedIds.length) return [];
  }
  const asOf = String(asOfDate || new Date().toISOString()).slice(0, 10);
  const ids = new Set<string>();
  const read = async (chunk: string[] | null) => {
    let query = supabase.from('entity_relationships').select(`${own}, ${related}`)
      .lte('valid_from', asOf)
      .or(`valid_to.is.null,valid_to.gte.${asOf}`);
    if (knowledgeDate) {
      const knowledge = knowledgeInstant(knowledgeDate);
      query = query.lte('system_from', knowledge).gt('system_to', knowledge);
    } else {
      query = query.eq('system_to', OPEN_SYSTEM_TO);
    }
    if (filter.relationshipCode) query = query.eq('relationship_code', filter.relationshipCode);
    if (filter.relationshipType) query = query.eq('relationship_type', filter.relationshipType);
    if (chunk) query = query.in(related, chunk);
    const { data } = ok(await query);
    return (data || []) as Array<Record<string, string>>;
  };
  const rows: Array<Record<string, string>> = [];
  if (relatedIds.length) {
    relatedIds = [...new Set(relatedIds)];
    for (let index = 0; index < relatedIds.length; index += 150) rows.push(...await read(relatedIds.slice(index, index + 150)));
  } else {
    rows.push(...await read(null));
  }
  // The related side's entity type, when only a type was named.
  let allowed: Set<string> | null = null;
  if (filter.domainCode && !filter.entityCode) {
    allowed = new Set();
    const candidates = [...new Set(rows.map((row) => row[related]))];
    for (let index = 0; index < candidates.length; index += 150) {
      const { data } = ok(await supabase.from('master_entities').select('id').eq('domain_code', filter.domainCode).in('id', candidates.slice(index, index + 150)));
      for (const row of data || []) allowed.add((row as { id: string }).id);
    }
  }
  for (const row of rows) if (!allowed || allowed.has(row[related])) ids.add(row[own]);
  return [...ids];
}

export const entityResolvers = {
  Query: {
    entities: async (
      _: any,
      args: { filter?: any; pagination?: any; asOfDate?: string; knowledgeDate?: string },
      context: Context,
      info?: GraphQLResolveInfo,
    ) => {
      const { filter, pagination, asOfDate, knowledgeDate } = args;
      
      try {
        // Read from the entity_master view only the costly parts the query
        // asks for: each relationship array and an exact count cost about as
        // much as the rest of the read (lib/entity-list-selection.ts).
        const selection = entityListSelection(info);
        const linkedIds: string[][] = [];
        if (filter) {
          // Relationship filters: only records linked to the ones named, so a
          // screen reads one borrower's statements, not every borrower's.
          for (const [key, listed] of [['hasChild', 'parent'], ['hasParent', 'child']] as const) {
            if (!filter[key]) continue;
            linkedIds.push(await linkedEntityIds(context.supabase, filter[key], listed, asOfDate, knowledgeDate));
          }
        }
        // The caller's view scope narrows a list of one entity type. Not a record
        // looked up by code, nor the records linked to one: a record's own page
        // shows all of its children (lib/view-scope.ts).
        const scope = filter?.domainCode && !filter.entityCode && !filter.hasParent && !filter.hasChild && !filter.ignoreViewScope
          ? await viewScopeFilter(context, filter.domainCode)
          : null;
        const source = (columns: string, options?: { count: 'exact'; head?: boolean }) => {
          if (!scope) return context.supabase.from('entity_master').select(columns, options);
          // The same rows as entity_master, kept to the scope's records; filtered and paged as it is.
          const narrowed = narrowedEntityMaster(
            context.supabase,
            filter.domainCode,
            scope,
            { asOfDate: calendarDay(asOfDate), knowledgeDate: knowledgeInstant(knowledgeDate) },
            options ? { count: options.count } : undefined,
          ).select(columns);
          // A count alone reads one row, not none: a head request would send the conditions in the URL.
          return options?.head ? narrowed.limit(1) : narrowed;
        };
        const filtered = (columns: string, options?: { count: 'exact'; head?: boolean }) => {
          let query = source(columns, options) as any;

          // Apply filters
          if (filter) {
            if (filter.domainCode) {
              query = query.eq('domain_code', filter.domainCode);
            }
            if (filter.templateCode) {
              query = query.eq('template_code', filter.templateCode);
            }
            if (filter.entityCode) {
              query = query.eq('entity_code', filter.entityCode);
            }
            if (filter.entityName) {
              query = query.ilike('entity_name', `%${filter.entityName}%`);
            }
            if (filter.isActive !== undefined) {
              query = query.eq('is_active', filter.isActive);
            }
            // Attribute-based filtering using JSONB operators
            if (filter.attributes) {
              for (const [key, value] of Object.entries(filter.attributes)) {
                query = query.contains('attributes', { [key]: { value } });
              }
            }
          }
          for (const ids of linkedIds) query = query.in('entity_id', ids.length ? ids : [NO_MATCH]);
          return query;
        };
        
        // Apply pagination
        const limit = pagination?.first || 20;
        // A cursor is the index of the last row returned, so the next page starts after it.
        const offset = pagination?.after ? parseInt(atob(pagination.after), 10) + 1 : 0;
        
        // Without totalCount, one extra row says whether there is a next page.
        const wanted = selection.totalCount ? limit : limit + 1;
        const { data: fetched, error, count: exactCount } = await filtered(
          entityListColumns(selection),
          selection.totalCount ? { count: 'exact' } : undefined,
        ).range(offset, offset + wanted - 1).order('entity_name');
        
        if (error) {
          console.error('Error fetching entities:', error);
          throw error;
        }
        const rows = (fetched || []) as any[];
        let hasNextPage: boolean;
        const count = exactCount || 0;
        if (selection.totalCount) {
          hasNextPage = (offset + limit) < count;
        } else if (rows.length > limit) {
          hasNextPage = true;
        } else if (rows.length === limit) {
          // The server's row cap may have cut the extra row off; count to be sure.
          const { count: total, error: countError } = await filtered('entity_id', { count: 'exact', head: true });
          if (countError) throw countError;
          hasNextPage = (offset + limit) < (total || 0);
        } else {
          hasNextPage = false;
        }
        const data = rows.slice(0, limit);
        
        const edges = data.map((row: any, index: number) => ({
          node: mapEntityRow(row),
          cursor: btoa(String(offset + index)),
        }));

        if (needsTemporalRead(asOfDate, knowledgeDate)) {
          await overlayTemporalAttributes(
            context.supabase,
            edges.map((edge) => edge.node),
            asOfDate,
            knowledgeDate,
            filter?.domainCode,
          );
        }
        
        return {
          edges,
          pageInfo: {
            hasNextPage,
            hasPreviousPage: offset > 0,
            startCursor: edges[0]?.cursor,
            endCursor: edges[edges.length - 1]?.cursor,
          },
          totalCount: count,
        };
      } catch (error: any) {
        console.error('Exception in entities resolver:', error);
        throw error;
      }
    },
    
    entity: async (
      _: any,
      args: { id?: string; entityCode?: string; asOfDate?: string; knowledgeDate?: string },
      context: Context,
      info?: GraphQLResolveInfo,
    ) => {
      // Relationship arrays and their composite members only when asked for:
      // a query for attributes alone skipped half its time on them.
      const selection = entitySelection(info);
      const withLinks = selection.parentRelationships || selection.childRelationships;
      let query = context.supabase.from('entity_master').select(entityListColumns(selection));
      
      if (args.id) {
        query = query.eq('entity_id', args.id);
      } else if (args.entityCode) {
        query = query.eq('entity_code', args.entityCode);
      } else {
        return null;
      }
      
      const { data, error } = await query.single();
      
      if (error) {
        if (error.code === 'PGRST116') return null;
        throw error;
      }
      
      const entity = mapEntityRow(data);
      // The master projection keeps every still-open value. Replace it with the
      // values in force at this as-of and knowledge time, so a later value cannot
      // fill an attribute that was blank then. The entity itself stays.
      // The reads are independent; on-read values are put in after the overlay, and a calculation that works out wins.
      const [, reads] = await Promise.all([
        withLinks ? attachCompositeMembers(entity, context) : null,
        loadOnReadValues(context.supabase, entity.id, args.asOfDate, args.knowledgeDate),
        overlayTemporalAttributes(
          context.supabase,
          [entity],
          args.asOfDate,
          args.knowledgeDate,
          entity.domainCode,
        ),
        withLinks ? attachLinkCardinality(entity, context) : null,
      ]);
      applyOnReadAttributes(entity, reads);
      return entity;
    },

    // Code, name and type only. Read under the caller's own access, so an
    // unreadable record comes back as null.
    entityIdentity: async (_: any, args: { entityId: string }, context: Context) => {
      const { data, error } = await context.supabase
        .schema('entity_instances')
        .from('master_entities')
        .select('id, entity_code, entity_name, domain_code')
        .eq('id', args.entityId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return {
        entityId: data.id,
        entityCode: data.entity_code,
        entityName: data.entity_name,
        domainCode: data.domain_code,
      };
    },

    searchEntities: async (
      _: any,
      args: { query: string; limit?: number; domainCode?: string | null },
      context: Context,
    ) => tagHitsByViewScope(context, await fetchEntitySearchHits(context.supabase, args.query, args.limit, args.domainCode)),
    
    // Queries for entity management
    entityIdentifierDefinitions: async (_: any, args: { domainCode?: string }, context: Context) => {
      let query = context.supabase
        .from('entity_identifier_definitions')
        .select(`
          id,
          identifier_code,
          identifier_name,
          domain_code,
          attribute_codes,
          parent_domain_codes,
          is_primary,
          is_required,
          description,
          is_active,
          created_at,
          updated_at
        `)
        .eq('is_active', true);

      if (args.domainCode) {
        query = query.eq('domain_code', args.domainCode);
      }

      const { data, error } = await query;

      if (error) throw error;

      // Fetch domain names to enrich the response
      const domainCodes = [...new Set(data?.map(item => item.domain_code))];
      const { data: domains, error: domainError } = await context.supabase
        .from('domain_types')
        .select('domain_code, domain_name')
        .in('domain_code', domainCodes);

      if (domainError) throw domainError;

      const domainMap: Record<string, string> = {};
      domains.forEach((domain: any) => {
        domainMap[domain.domain_code] = domain.domain_name;
      });

      return data?.map((item: any) => ({
        id: item.id,
        identifierCode: item.identifier_code,
        identifierName: item.identifier_name,
        domainCode: item.domain_code,
        domainName: domainMap[item.domain_code] || item.domain_code,
        attributeCodes: item.attribute_codes,
        parentDomainCodes: item.parent_domain_codes || [],
        isPrimary: item.is_primary,
        isRequired: item.is_required === true,
        description: item.description,
        isActive: item.is_active,
        createdAt: item.created_at,
        updatedAt: item.updated_at,
      })) || [];
    },

    domainRecordCounts: async (_: any, __: any, context: Context) => {
      const [{ data: domains, error: domainError }, { data: counted, error: countError }] = await Promise.all([
        context.supabase.from('domain_types').select('domain_code').eq('is_active', true),
        context.supabase.rpc('domain_record_counts'),
      ]);
      if (domainError) throw domainError;
      if (countError) throw countError;

      const counts = new Map<string, number>();
      for (const row of counted || []) counts.set(row.domain_code, row.total_count || 0);
      // A type the caller's view scope narrows also gets its count within the scope,
      // so the sidebar agrees with the list it opens (lib/view-scope.ts).
      const scoped = new Map<string, number>();
      await Promise.all((domains || []).map(async (domain: { domain_code: string }) => {
        if (!counts.get(domain.domain_code)) return;
        const scope = await viewScopeFilter(context, domain.domain_code);
        if (!scope) return;
        const { count, error } = await narrowedEntityMaster(context.supabase, domain.domain_code, scope, {}, { count: 'exact' })
          .select('entity_id')
          .eq('is_active', true)
          .limit(1);
        if (!error && typeof count === 'number') scoped.set(domain.domain_code, count);
      }));
      return (domains || []).map((domain: { domain_code: string }) => ({
        domainCode: domain.domain_code,
        totalCount: counts.get(domain.domain_code) || 0,
        scopedCount: scoped.get(domain.domain_code) ?? null,
      }));
    },

    domainGroups: async (_: any, __: any, context: Context) => {
      const groups = await loadGroups(context.supabase);
      return groups.map(mapGroup);
    },

    domainTypes: async (_: any, __: any, context: Context) => {
      const [domainsResult, groups] = await Promise.all([
        context.supabase.from('domain_types').select(DOMAIN_TYPE_COLUMNS),
        loadGroups(context.supabase),
      ]);
      if (domainsResult.error) throw domainsResult.error;

      const byId = new Map(groups.map((group: any) => [group.id, mapGroup(group)]));
      const rows = (domainsResult.data || []).map((item: any) =>
        mapDomainRow(item, item.group_id ? byId.get(item.group_id) ?? null : null),
      );
      rows.sort((a, b) => {
        const groupOrder = (a.group?.displayOrder ?? 9999) - (b.group?.displayOrder ?? 9999);
        if (groupOrder !== 0) return groupOrder;
        if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
        return String(a.domainName).localeCompare(String(b.domainName));
      });
      return withClientNames(context, rows);
    },
    
    // Domain-specific convenience queries - delegate to entities with domainCode filter
    funds: async (_: any, args: any, context: Context, info?: GraphQLResolveInfo) => {
      return entityResolvers.Query.entities(_, { 
        ...args, 
        filter: { ...args.filter, domainCode: 'FUND' } 
      }, context, info);
    },
    
    issuers: async (_: any, args: any, context: Context, info?: GraphQLResolveInfo) => {
      return entityResolvers.Query.entities(_, { 
        ...args, 
        filter: { ...args.filter, domainCode: 'ISSUER' } 
      }, context, info);
    },
    
    securities: async (_: any, args: any, context: Context, info?: GraphQLResolveInfo) => {
      return entityResolvers.Query.entities(_, { 
        ...args, 
        filter: { ...args.filter, domainCode: 'SECURITY' } 
      }, context, info);
    },
    
    deals: async (_: any, args: any, context: Context, info?: GraphQLResolveInfo) => {
      return entityResolvers.Query.entities(_, { 
        ...args, 
        filter: { ...args.filter, domainCode: 'DEAL' } 
      }, context, info);
    },
    
    investors: async (_: any, args: any, context: Context, info?: GraphQLResolveInfo) => {
      return entityResolvers.Query.entities(_, { 
        ...args, 
        filter: { ...args.filter, domainCode: 'INVESTOR' } 
      }, context, info);
    },
    
    positions: async (_: any, args: any, context: Context, info?: GraphQLResolveInfo) => {
      return entityResolvers.Query.entities(_, { 
        ...args, 
        filter: { ...args.filter, domainCode: 'POSITION' } 
      }, context, info);
    },
    
    relationshipTypes: async (_: any, __: any, context: Context) => {
      const { data, error } = await context.supabase
        .from('relationship_types')
        .select('*')
        .eq('is_active', true)
        .order('relationship_code');
      
      if (error) throw error;
      
      const rows = (data || []).map((row: any) => ({
        id: row.id,
        relationshipCode: row.relationship_code,
        relationshipName: row.relationship_name,
        parentDomainCode: row.parent_domain_code,
        childDomainCode: row.child_domain_code,
        cardinality: row.cardinality || 'ONE_TO_ONE',
        compositeKey: row.composite_key || [],
        description: row.description,
        isActive: row.is_active,
        isRequired: row.is_required || false,
        templateFromSide: row.template_from_side ?? null,
        coverageFromSide: row.coverage_from_side ?? null,
        clientId: row.client_id ?? null,
      }));
      return withClientNames(context, rows);
    },
  },
  
  Entity: {
    lineage: async (entity: any, _: any, context: Context) => {
      // Current values, with their attribute and source, for every entity asked about in this request at once.
      const rows = await loaderFor(context, 'currentValuesByEntity', async (entityIds) => {
        const { data } = ok(await context.supabase
          .from('entity_attribute_values')
          .select('*')
          .in('entity_id', [...entityIds])
          .eq('valid_to', '9999-12-31')
          .eq('system_to', '9999-12-31 23:59:59+00'));
        const values = (data || []) as any[];
        const attributeIds = [...new Set(values.map((row) => row.attribute_id).filter(Boolean))];
        const sourceIds = [...new Set(values.map((row) => row.source_id).filter(Boolean))];
        const [{ data: attributes }, { data: sourceRows }] = await Promise.all([
          attributeIds.length
            ? context.supabase.from('attribute_register').select('id, attribute_code, attribute_name').in('id', attributeIds).then(ok)
            : Promise.resolve({ data: [] as any[], error: null }),
          sourceIds.length
            ? context.supabase.schema('entity_instances').from('source_registry').select('id, source_code, source_name').in('id', sourceIds).then(ok)
            : Promise.resolve({ data: [] as any[], error: null }),
        ]);
        const attributeById = new Map((attributes || []).map((attribute: any) => [attribute.id, attribute]));
        const sourceById = new Map((sourceRows || []).map((source: any) => [source.id, source]));
        const enriched = values.map((row) => ({
          ...row,
          attribute_code: attributeById.get(row.attribute_id)?.attribute_code,
          attribute_name: attributeById.get(row.attribute_id)?.attribute_name,
          source_code: sourceById.get(row.source_id)?.source_code,
          source_name: sourceById.get(row.source_id)?.source_name,
        })).filter((row) => row.attribute_code && row.source_code);
        return groupBy(enriched, 'entity_id');
      }, () => [] as any[]).load(entity.id);

      // Group by attribute
      const byAttribute = new Map<string, any[]>();
      rows.forEach((row: any) => {
        const code = row.attribute_code;
        if (!byAttribute.has(code)) byAttribute.set(code, []);
        byAttribute.get(code)!.push(row);
      });
      
      const sequences = await loadAttributeSequences(context.supabase, entity.id, [...byAttribute.keys()]);
      const dirty = await dirtyAttributeCodes(context, entity.id);

      const built = Array.from(byAttribute.entries()).map(([code, values]) => {
        const sequence = sequences.get(code) ?? { chain: [], tier: 'source' as const };
        const winningRecord = pickPersistedWinner(values);
        const ordered = [
          ...(winningRecord ? [winningRecord] : []),
          ...values
            .filter((row: any) => row !== winningRecord)
            .sort((a: any, b: any) =>
              sequencePosition(a.source_code, sequence.chain, a.precedence_rank ?? 999) -
              sequencePosition(b.source_code, sequence.chain, b.precedence_rank ?? 999)
            ),
        ];
        return {
          attributeCode: code,
          attributeName: winningRecord?.attribute_name ?? values[0]?.attribute_name,
          currentValue: winningRecord?.golden_value ?? null,
          competingValues: ordered.map((v: any) => {
            const sequenceIndex = sequence.chain.indexOf(v.source_code);
            return {
              source: v.source_code,
              sourceName: v.source_name,
              value: v.golden_value,
              precedenceRank: sequenceIndex >= 0 ? sequenceIndex + 1 : v.precedence_rank,
              validFrom: v.valid_from,
              validTo: v.valid_to,
              confidenceScore: v.confidence_score,
              receivedAt: v.received_at || v.last_received_at || v.system_from,
            };
          }),
          resolutionRule: storedRuleLabel(winningRecord?.resolution_rule_applied) || sequenceLabel(sequence),
          lastUpdated: winningRecord?.system_from,
          calcDirty: dirty.has(code),
        };
      });
      const asOf = new Date().toISOString().slice(0, 10);
      const reads = await loadOnReadValues(context.supabase, entity.id, asOf);
      return mergeOnReadLineage(built, reads, asOf);
    },
  },
  
  Mutation: {
    createEntity: async (
      _: any,
      args: { input: any },
      context: Context
    ) => {
      const { input } = args;
      const userId = context.user?.id;
      
      try {
        // Get template_id if templateCode provided
        let templateId = null;
        if (input.templateCode) {
          const { data: template } = ok(await context.supabase
            .from('domain_templates')
            .select('id')
            .eq('template_code', input.templateCode)
            .single());
          templateId = template?.id;
        }
        
        const clientId = await resolveEntityClientId(context, input.clientId);

        // A record whose entity type needs a parent (a Security its Issuer) is refused without
        // one, before anything is written. The web form asks for it; this is every other caller.
        await assertRequiredParents(context.supabase, {
          domainCode: input.domainCode,
          attributes: input.attributes,
          linkedEntityIds: [
            ...(input.parentRelationships || []).map((rel: { parentEntityId: string }) => rel.parentEntityId),
            ...(input.childRelationships || []).map((rel: { childEntityId: string }) => rel.childEntityId),
          ],
        });

        // Insert into master_entities
        const { data: entity, error: entityError } = await context.supabase
          .from('master_entities')
          .insert({
            entity_code: input.entityCode,
            entity_name: input.entityName,
            domain_code: input.domainCode,
            template_id: templateId,
            description: input.description,
            client_id: clientId,
            created_by: userId,
          })
          .select()
          .single();
        
        if (entityError) throw entityError;
        
        // Insert attributes into golden_master, valid from the day the caller names (a contract's
        // effective day) or today, so a record added after midnight UTC still shows on today's screen.
        const valuesFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(input.asOfDate || '')) ? String(input.asOfDate) : new Date().toISOString().split('T')[0];
        if (input.attributes) {
          for (const [attrCode, value] of Object.entries(input.attributes)) {
            const { data: attr } = ok(await context.supabase
              .from('attribute_register')
              .select('id, default_precedence_rank')
              .eq('attribute_code', attrCode)
              .single());
            
            if (attr) {
              const { data: source } = ok(await context.supabase
                .schema('entity_instances')
                .from('source_registry')
                .select('id')
                .eq('source_code', 'MANUAL')
                .single());
              
              await context.supabase.from('entity_attribute_values').insert({
                entity_id: entity.id,
                client_id: entity.client_id,
                attribute_id: attr.id,
                source_id: source?.id,
                golden_value: typeof value === 'string' ? value : null,
                golden_value_numeric: typeof value === 'number' ? value : null,
                valid_from: valuesFrom,
                precedence_rank: attr.default_precedence_rank,
                created_by: userId,
              });
            }
          }
        }
        
        // Insert relationships
        if (input.parentRelationships) {
          for (const rel of input.parentRelationships) {
            const { error: relError } = await context.supabase.from('entity_relationships').insert({
              parent_entity_id: rel.parentEntityId,
              child_entity_id: entity.id,
              relationship_type: rel.relationshipType,
              relationship_code: rel.relationshipCode,
              is_primary: rel.isPrimary ?? false,
              valid_from: rel.validFrom,
            });
            if (relError) throw relError;
          }
        }
        
        if (input.childRelationships) {
          for (const rel of input.childRelationships) {
            const { error: relError } = await context.supabase.from('entity_relationships').insert({
              parent_entity_id: entity.id,
              child_entity_id: rel.childEntityId,
              relationship_type: rel.relationshipType,
              relationship_code: rel.relationshipCode,
              is_primary: rel.isPrimary ?? false,
              valid_from: rel.validFrom,
            });
            if (relError) throw relError;
          }
        }
        
        // Fetch the created entity from the view
        const { data: createdEntity } = ok(await context.supabase
          .from('entity_master')
          .select('*')
          .eq('entity_id', entity.id)
          .single());
        
        return { 
          entity: createdEntity ? mapEntityRow(createdEntity) : null, 
          errors: [] 
        };
      } catch (error: any) {
        return {
          entity: null,
          errors: [{ field: '', message: error.message, code: 'CREATE_FAILED' }],
        };
      }
    },
    
    updateEntity: async (
      _: any,
      args: { input: any },
      context: Context
    ) => {
      const { input } = args;
      const userId = context.user?.id;
      
      try {
        const patch: Record<string, unknown> = {
          updated_by: userId,
          updated_at: new Date().toISOString(),
        };
        if (typeof input.entityName === 'string') {
          const entityName = input.entityName.trim();
          if (!entityName) {
            return {
              entity: null,
              errors: [{ field: 'entityName', message: 'Entity name is required', code: 'VALIDATION' }],
            };
          }
          patch.entity_name = entityName;
        }
        if (input.description !== undefined) patch.description = input.description;
        if (typeof input.isActive === 'boolean') patch.is_active = input.isActive;

        // Update master_entities. Only fields present on the input are written,
        // so an attribute save does not clear the name.
        const { data: entity, error: entityError } = await context.supabase
          .from('master_entities')
          .update(patch)
          .eq('id', input.id)
          .select()
          .single();
        
        if (entityError) throw entityError;
        
        // Update attributes (bi-temporal split)
        if (input.attributes) {
          for (const [attrCode, value] of Object.entries(input.attributes)) {
            const { data: attr } = ok(await context.supabase
              .from('attribute_register')
              .select('id, default_precedence_rank')
              .eq('attribute_code', attrCode)
              .single());
            
            if (attr) {
              const boxed = value && typeof value === 'object' && !Array.isArray(value) && 'value' in (value as Record<string, unknown>)
                ? value as { value: unknown; sourceCode?: unknown }
                : null;
              const raw = boxed ? boxed.value : value;
              const sourceCode = personValueSourceCode(boxed?.sourceCode);
              if (!personValueColumns(raw, { code: sourceCode })) continue;

              const { data: source, error: sourceError } = await context.supabase
                .schema('entity_instances')
                .from('source_registry')
                .select('id, precedence_rank')
                .eq('source_code', sourceCode)
                .single();
              if (sourceError || !source?.id) throw sourceError || new Error(`Source ${sourceCode} is not registered`);
              const columns = personValueColumns(raw, { code: sourceCode, precedenceRank: source.precedence_rank })!;

              // The edit takes effect on the date the user is viewing, so the
              // record page shows it without waiting for the next calendar day.
              const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(input.asOfDate || ''))
                ? String(input.asOfDate)
                : new Date().toISOString().split('T')[0];

              // Replace only this source, from the viewed date until its next later value.
              // The fund administrator and the internal amount stay beside each other, and
              // earlier dates and earlier knowledge dates keep their values.
              await writeGoldenValue(context.supabase, {
                entityId: input.id,
                attributeId: attr.id,
                sourceId: source.id,
                validFrom: asOf,
                value: columns,
              });
            }
          }
        }
        
        // Links are history too: one already current is kept, one no longer wanted
        // ends as current knowledge, and a new one is added.
        if (input.parentRelationships) await replaceLinks(context, input.id, 'parent', input.parentRelationships);
        if (input.childRelationships) await replaceLinks(context, input.id, 'child', input.childRelationships);

        // A deal's new stage books its allocation into its funds' positions, or takes it back
        // out. The stage is saved either way; a booking that fails is said.
        const bookingErrors: Array<{ field: string; message: string; code: string }> = [];
        if (input.attributes && Object.prototype.hasOwnProperty.call(input.attributes, 'DEAL_STAGE')) {
          try {
            await afterDealValueWrite(context.supabase, { entityId: input.id, attributeCode: 'DEAL_STAGE', asOf: input.asOfDate, userId });
          } catch (error: any) {
            bookingErrors.push({ field: 'DEAL_STAGE', message: `The stage was saved, but the deal's positions were not brought in line: ${error.message}`, code: 'BOOKING_FAILED' });
          }
        }
        
        // Fetch the updated entity from the view
        const { data: updatedEntity } = ok(await context.supabase
          .from('entity_master')
          .select('*')
          .eq('entity_id', input.id)
          .single());
        
        return { 
          entity: updatedEntity ? mapEntityRow(updatedEntity) : null, 
          errors: bookingErrors,
        };
      } catch (error: any) {
        return {
          entity: null,
          errors: [{ field: '', message: error.message, code: 'UPDATE_FAILED' }],
        };
      }
    },
    
    createRelationship: async (
      _: any,
      args: { input: any },
      context: Context
    ) => {
      const { input } = args;

      if (!input.parentEntityId || !input.childEntityId) {
        return {
          relationship: null,
          errors: [
            {
              field: !input.parentEntityId ? 'parentEntityId' : 'childEntityId',
              message: 'Both parentEntityId and childEntityId are required to create a standalone relationship.',
              code: 'VALIDATION_ERROR',
            },
          ],
        };
      }

      try {
        const { data, error } = await context.supabase
          .from('entity_relationships')
          .insert({
            parent_entity_id: input.parentEntityId,
            child_entity_id: input.childEntityId,
            relationship_type: input.relationshipType,
            relationship_code: input.relationshipCode,
            is_primary: input.isPrimary ?? false,
            valid_from: input.validFrom,
          })
          .select()
          .single();
        
        if (error) throw error;
        
        // Fetch related entities to build the relationship object
        const { data: parentEntity } = ok(await context.supabase
          .from('master_entities')
          .select('entity_code, entity_name, domain_code')
          .eq('id', input.parentEntityId)
          .single());
        
        const { data: childEntity } = ok(await context.supabase
          .from('master_entities')
          .select('entity_code, entity_name, domain_code')
          .eq('id', input.childEntityId)
          .single());
        
        const relationship = {
          parentEntityId: data.parent_entity_id,
          parentEntityCode: parentEntity?.entity_code,
          parentEntityName: parentEntity?.entity_name,
          parentDomainCode: parentEntity?.domain_code,
          childEntityId: data.child_entity_id,
          childEntityCode: childEntity?.entity_code,
          childEntityName: childEntity?.entity_name,
          childDomainCode: childEntity?.domain_code,
          relationshipType: data.relationship_type,
          relationshipCode: data.relationship_code,
          isPrimary: data.is_primary,
        };
        
        return { relationship, errors: [] };
      } catch (error: any) {
        return {
          relationship: null,
          errors: [{ field: '', message: error.message, code: 'CREATE_FAILED' }],
        };
      }
    },
    
    updateRelationship: async (
      _: any,
      args: { input: any },
      context: Context
    ) => {
      const { input } = args;
      
      try {
        // Ended and written again, so the link's earlier version stays in history.
        const { data, error } = await context.supabase
          .schema('entity_instances')
          .rpc('revise_relationship', {
            p_id: input.id,
            p_is_primary: input.isPrimary ?? null,
            p_valid_from: input.validFrom ?? null,
            p_valid_to: input.validTo ?? null,
          });

        if (error) throw error;
        if (!data) throw new Error('That link was not found, or you may not edit it.');
        
        // Fetch related entities
        const { data: parentEntity } = ok(await context.supabase
          .from('master_entities')
          .select('entity_code, entity_name, domain_code')
          .eq('id', data.parent_entity_id)
          .single());
        
        const { data: childEntity } = ok(await context.supabase
          .from('master_entities')
          .select('entity_code, entity_name, domain_code')
          .eq('id', data.child_entity_id)
          .single());
        
        const relationship = {
          parentEntityId: data.parent_entity_id,
          parentEntityCode: parentEntity?.entity_code,
          parentEntityName: parentEntity?.entity_name,
          parentDomainCode: parentEntity?.domain_code,
          childEntityId: data.child_entity_id,
          childEntityCode: childEntity?.entity_code,
          childEntityName: childEntity?.entity_name,
          childDomainCode: childEntity?.domain_code,
          relationshipType: data.relationship_type,
          relationshipCode: data.relationship_code,
          isPrimary: data.is_primary,
        };
        
        return { relationship, errors: [] };
      } catch (error: any) {
        return {
          relationship: null,
          errors: [{ field: '', message: error.message, code: 'UPDATE_FAILED' }],
        };
      }
    },
    
    deleteRelationship: async (
      _: any,
      args: { id: string },
      context: Context
    ) => {
      try {
        // The link ends as current knowledge rather than being deleted, so earlier
        // knowledge dates still see it. Its valid dates are left as recorded.
        const { data, error } = await context.supabase
          .from('entity_relationships')
          .update({ system_to: new Date().toISOString() })
          .eq('id', args.id)
          .eq('system_to', OPEN_SYSTEM_TO)
          .select('id');
        
        if (error) throw error;
        if (!data?.length) throw new Error('No current link was ended. It may have ended already, or you may not edit these records.');
        
        return { success: true, errors: [] };
      } catch (error: any) {
        return {
          success: false,
          errors: [{ field: '', message: error.message, code: 'DELETE_FAILED' }],
        };
      }
    },
    

    
    createAttribute: async (
      _: any,
      args: { input: any },
      context: Context
    ) => {
      const { input } = args;
      
      try {
        const domainCode = String(input.domainCode || '').trim();
        if (!domainCode) {
          return {
            attribute: null,
            errors: [{ field: 'domainCode', message: 'Choose an entity type.', code: 'DOMAIN_REQUIRED' }],
          };
        }
        const clientId = await resolveSchemaClientId(context, input.clientId, { required: false });
        const displaySection = String(input.displaySection || '').trim() || 'General';
        const requestedGroup = Number(input.displayGroup);
        let displayGroup = Number.isFinite(requestedGroup) ? Math.round(requestedGroup) : null;
        if (displayGroup == null) {
          const { data: peers } = ok(await context.supabase
            .from('attribute_register')
            .select('display_group, display_section')
            .eq('domain_code', domainCode));
          const key = displaySection.toLowerCase();
          const highest = (peers || [])
            .filter((row) => String(row.display_section || 'General').trim().toLowerCase() === key)
            .reduce((max, row) => Math.max(max, Number(row.display_group) || 0), 0);
          displayGroup = highest + 10;
        }
        // The catalog table: the public view's attribute_name is what the session's client calls the field.
        const { data, error } = await context.supabase
          .schema('metadata_register')
          .from('attribute_register')
          .insert({
            attribute_code: input.attributeCode,
            attribute_name: input.attributeName,
            data_type: input.dataType,
            description: input.description,
            unit_of_measure: input.unitOfMeasure,
            validation_regex: input.validationRegex,
            is_required: input.isRequired ?? false,
            is_multi_valued: input.isMultiValued ?? false,
            reference_domain_code: input.referenceDomainCode,
            domain_code: domainCode,
            display_section: displaySection,
            display_group: displayGroup ?? 10,
            client_id: clientId,
          })
          .select()
          .single();
        
        if (error) throw error;
        await ensureAttributeSection(context.supabase, domainCode, displaySection, clientId);
        
        return {
          attribute: {
            id: data.id,
            attributeCode: data.attribute_code,
            attributeName: data.attribute_name,
            dataType: data.data_type,
            description: data.description,
            unitOfMeasure: data.unit_of_measure,
            isRequired: data.is_required,
            isMultiValued: data.is_multi_valued,
            referenceDomainCode: data.reference_domain_code,
            defaultPrecedenceRank: data.default_precedence_rank,
            clientId: data.client_id ?? null,
          },
          errors: [],
        };
      } catch (error: any) {
        return {
          attribute: null,
          errors: [{ field: '', message: error.message, code: 'CREATE_FAILED' }],
        };
      }
    },
    
    createTemplate: async (
      _: any,
      args: { input: any },
      context: Context
    ) => {
      const { input } = args;
      
      try {
        const clientId = await resolveSchemaClientId(context, input.clientId, { required: false });
        const { data, error } = await context.supabase
          .from('domain_templates')
          .insert({
            template_code: input.templateCode,
            domain_code: input.domainCode,
            template_name: input.templateName,
            description: input.description,
            client_id: clientId,
          })
          .select()
          .single();
        
        if (error) throw error;
        
        return {
          template: {
            id: data.id,
            templateCode: data.template_code,
            domainCode: data.domain_code,
            templateName: data.template_name,
            description: data.description,
            isActive: data.is_active,
            clientId: data.client_id ?? null,
            attributes: [],
          },
          errors: [],
        };
      } catch (error: any) {
        return {
          template: null,
          errors: [{ field: '', message: error.message, code: 'CREATE_FAILED' }],
        };
      }
    },
    
    assignAttributeToTemplate: async (
      _: any,
      args: { input: any },
      context: Context
    ) => {
      const { input } = args;
      
      try {
        const insertRow: Record<string, unknown> = {
          template_id: input.templateId,
          attribute_id: input.attributeId,
          is_required: input.isRequired ?? false,
          precedence_rank: input.precedenceRank ?? 100,
          display_order: input.displayOrder ?? 0,
          display_label: input.displayLabel,
        };
        if (input.defaultPrecedenceChain !== undefined) {
          insertRow.default_precedence_chain = input.defaultPrecedenceChain ?? [];
        }

        const { data, error } = await context.supabase
          .from('template_attribute_assignments')
          .insert(insertRow)
          .select()
          .single();
        
        if (error) throw error;
        
        // Fetch attribute details
        const { data: attr } = ok(await context.supabase
          .from('attribute_register')
          .select('*')
          .eq('id', input.attributeId)
          .single());
        
        return {
          assignment: {
            attributeId: data.attribute_id,
            attribute: {
              id: attr.id,
              attributeCode: attr.attribute_code,
              attributeName: attr.attribute_name,
              dataType: attr.data_type,
              description: attr.description,
              unitOfMeasure: attr.unit_of_measure,
              isRequired: attr.is_required,
              isMultiValued: attr.is_multi_valued,
              referenceDomainCode: attr.reference_domain_code,
              defaultPrecedenceRank: attr.default_precedence_rank,
            },
            isRequired: data.is_required,
            precedenceRank: data.precedence_rank,
            displayOrder: data.display_order,
            displayLabel: data.display_label,
            defaultPrecedenceChain: normalizePrecedenceChain(data.default_precedence_chain),
            chainVersion: normalizeChainVersion(data.chain_version),
          },
          errors: [],
        };
      } catch (error: any) {
        return {
          assignment: null,
          errors: [{ field: '', message: error.message, code: 'ASSIGN_FAILED' }],
        };
      }
    },

    updateTemplateAttribute: async (
      _: any,
      args: { input: any },
      context: Context
    ) => {
      const { input } = args;

      try {
        const updateData: any = {};
        if (input.isRequired !== undefined) updateData.is_required = input.isRequired;
        if (input.precedenceRank !== undefined) updateData.precedence_rank = input.precedenceRank;
        if (input.displayOrder !== undefined) updateData.display_order = input.displayOrder;
        if (input.displayLabel !== undefined) updateData.display_label = input.displayLabel;

        const { data, error } = await context.supabase
          .from('template_attribute_assignments')
          .update(updateData)
          .eq('template_id', input.templateId)
          .eq('attribute_id', input.attributeId)
          .select()
          .single();

        if (error) throw error;

        const { data: attr } = ok(await context.supabase
          .from('attribute_register')
          .select('*')
          .eq('id', input.attributeId)
          .single());

        return {
          assignment: {
            attributeId: data.attribute_id,
            attribute: {
              id: attr.id,
              attributeCode: attr.attribute_code,
              attributeName: attr.attribute_name,
              dataType: attr.data_type,
              description: attr.description,
              unitOfMeasure: attr.unit_of_measure,
              isRequired: attr.is_required,
              isMultiValued: attr.is_multi_valued,
              referenceDomainCode: attr.reference_domain_code,
              defaultPrecedenceRank: attr.default_precedence_rank,
            },
            isRequired: data.is_required,
            precedenceRank: data.precedence_rank,
            displayOrder: data.display_order,
            displayLabel: data.display_label,
            defaultPrecedenceChain: normalizePrecedenceChain(data.default_precedence_chain),
            chainVersion: normalizeChainVersion(data.chain_version),
          },
          errors: [],
        };
      } catch (error: any) {
        return {
          assignment: null,
          errors: [{ field: '', message: error.message, code: 'UPDATE_FAILED' }],
        };
      }
    },

    updateTemplateSourcePreference: async (
      _: any,
      args: { input: { templateId: string; attributeId: string; defaultPrecedenceChain: string[] } },
      context: Context
    ) => {
      const { input } = args;
      const chain = normalizePrecedenceChain(input.defaultPrecedenceChain);

      try {
        const { data, error } = await context.supabase
          .from('template_attribute_assignments')
          .update({ default_precedence_chain: chain })
          .eq('template_id', input.templateId)
          .eq('attribute_id', input.attributeId)
          .select()
          .maybeSingle();

        if (error) throw error;
        if (!data) {
          return {
            assignment: null,
            errors: [{
              field: 'attributeId',
              message: 'That attribute is not assigned to this template',
              code: 'NOT_FOUND',
            }],
          };
        }

        const { data: attr, error: attrError } = await context.supabase
          .from('attribute_register')
          .select('*')
          .eq('id', input.attributeId)
          .single();

        if (attrError) throw attrError;

        return {
          assignment: {
            attributeId: data.attribute_id,
            attribute: {
              id: attr.id,
              attributeCode: attr.attribute_code,
              attributeName: attr.attribute_name,
              dataType: attr.data_type,
              description: attr.description,
              unitOfMeasure: attr.unit_of_measure,
              isRequired: attr.is_required,
              isMultiValued: attr.is_multi_valued,
              referenceDomainCode: attr.reference_domain_code,
              defaultPrecedenceRank: attr.default_precedence_rank,
            },
            isRequired: data.is_required,
            precedenceRank: data.precedence_rank,
            displayOrder: data.display_order,
            displayLabel: data.display_label,
            defaultPrecedenceChain: normalizePrecedenceChain(data.default_precedence_chain),
            chainVersion: normalizeChainVersion(data.chain_version),
          },
          errors: [],
        };
      } catch (error: any) {
        return {
          assignment: null,
          errors: [{ field: 'defaultPrecedenceChain', message: error.message, code: 'UPDATE_FAILED' }],
        };
      }
    },

    reorderTemplateAttributes: async (
      _: any,
      args: { input: any },
      context: Context
    ) => {
      const { input } = args;

      try {
        const updates = input.attributeIds.map((attributeId: string, index: number) =>
          context.supabase
            .from('template_attribute_assignments')
            .update({ display_order: index + 1 })
            .eq('template_id', input.templateId)
            .eq('attribute_id', attributeId)
        );

        await Promise.all(updates);

        return { success: true, errors: [] };
      } catch (error: any) {
        return { success: false, errors: [{ field: '', message: error.message, code: 'REORDER_FAILED' }] };
      }
    },

    updateTemplate: async (
      _: any,
      args: { id: string; input: any },
      context: Context
    ) => {
      const { id, input } = args;

      try {
        const updateData: any = { updated_at: new Date().toISOString() };
        if (input.templateName !== undefined) updateData.template_name = input.templateName;
        if (input.description !== undefined) updateData.description = input.description;
        if (input.isActive !== undefined) updateData.is_active = input.isActive;
        if (input.applicabilityRules !== undefined) updateData.applicability_rules = input.applicabilityRules;

        const { data, error } = await context.supabase
          .from('domain_templates')
          .update(updateData)
          .eq('id', id)
          .select()
          .single();

        if (error) throw error;

        const { data: assignments } = ok(await context.supabase
          .from('template_attribute_assignments')
          .select('*, attribute_register!inner(*)')
          .eq('template_id', data.id));

        return {
          template: {
            id: data.id,
            templateCode: data.template_code,
            domainCode: data.domain_code,
            templateName: data.template_name,
            description: data.description,
            isActive: data.is_active,
            applicabilityRules: data.applicability_rules || {},
            attributes: (assignments || []).map((a: any) => ({
              attributeId: a.attribute_id,
              attribute: {
                id: a.attribute_register.id,
                attributeCode: a.attribute_register.attribute_code,
                attributeName: a.attribute_register.attribute_name,
                dataType: a.attribute_register.data_type,
                description: a.attribute_register.description,
                unitOfMeasure: a.attribute_register.unit_of_measure,
                isRequired: a.attribute_register.is_required,
                isMultiValued: a.attribute_register.is_multi_valued,
                referenceDomainCode: a.attribute_register.reference_domain_code,
                defaultPrecedenceRank: a.attribute_register.default_precedence_rank,
              },
              isRequired: a.is_required,
              precedenceRank: a.precedence_rank,
              displayOrder: a.display_order,
              displayLabel: a.display_label,
              defaultPrecedenceChain: normalizePrecedenceChain(a.default_precedence_chain),
              chainVersion: normalizeChainVersion(a.chain_version),
            })),
          },
          errors: [],
        };
      } catch (error: any) {
        return {
          template: null,
          errors: [{ field: '', message: error.message, code: 'UPDATE_FAILED' }],
        };
      }
    },

    unassignAttributeFromTemplate: async (
      _: any,
      args: { templateId: string; attributeId: string },
      context: Context
    ) => {
      const { templateId, attributeId } = args;

      try {
        const { error } = await context.supabase
          .from('template_attribute_assignments')
          .delete()
          .eq('template_id', templateId)
          .eq('attribute_id', attributeId);

        if (error) throw error;

        return { success: true, errors: [] };
      } catch (error: any) {
        return {
          success: false,
          errors: [{ field: '', message: error.message, code: 'UNASSIGN_FAILED' }],
        };
      }
    },


    // Domain Type mutations
    createDomainGroup: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;
      try {
        const name = String(input.groupName || '').trim();
        if (!name) throw new Error('Enter a group name.');
        const description = String(input.description || '').trim() || null;
        const groups = await loadGroups(context.supabase);
        const taken = new Set(groups.map((group: any) => group.group_code));
        let code = groupCodeFromName(name);
        let suffix = 2;
        while (taken.has(code)) {
          const tail = `_${suffix++}`;
          code = `${groupCodeFromName(name).slice(0, 50 - tail.length)}${tail}`;
        }
        const used = new Set(groups.map((group: any) => String(group.color || '').toLowerCase()));
        const color = GROUP_COLORS.find((entry) => !used.has(entry)) || GROUP_COLORS[groups.length % GROUP_COLORS.length];
        const displayOrder = groups.reduce((max: number, group: any) => Math.max(max, Number(group.display_order) || 0), 0) + 10;
        const { data, error } = await context.supabase
          .from('domain_groups')
          .insert({
            group_code: code,
            group_name: name,
            description,
            color,
            display_order: displayOrder,
          })
          .select('id, group_code, group_name, description, color, display_order')
          .single();
        if (error) throw error;
        return { group: mapGroup(data), errors: [] };
      } catch (error: any) {
        return {
          group: null,
          errors: [{ field: 'groupName', message: error.message, code: 'CREATE_FAILED' }],
        };
      }
    },

    createDomainType: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;

      try {
        const clientId = await resolveSchemaClientId(context, input.clientId, { required: false });
        const groupId = input.groupCode ? await groupIdForCode(context.supabase, input.groupCode) : null;
        const parentCode = input.parentDomainCode || null;
        await assertParentPlacement(context.supabase, input.domainCode, parentCode, groupId);
        const displayOrder = await nextDisplayOrder(context.supabase, groupId);
        // The catalog table: the public view's name is what the session's client calls the type.
        const { data, error } = await context.supabase
          .schema('metadata_register')
          .from('domain_types')
          .insert({
            domain_code: input.domainCode,
            domain_name: input.domainName,
            description: input.description,
            client_id: clientId,
            group_id: groupId,
            parent_domain_code: parentCode,
            is_core: Boolean(input.isCore),
            enabled_for_search: input.enabledForSearch !== false,
            display_order: displayOrder,
          })
          .select(DOMAIN_TYPE_COLUMNS)
          .single();

        if (error) throw error;

        // A type added under a parent starts out of search (the database sets it). When the
        // person ticked Enabled for Search, that choice is applied as the change it is.
        let created = data;
        if (parentCode && input.enabledForSearch === true && data && (data as any).enabled_for_search === false) {
          const { data: searchable, error: searchError } = await context.supabase
            .schema('metadata_register')
            .from('domain_types')
            .update({ enabled_for_search: true })
            .eq('domain_code', input.domainCode)
            .select(DOMAIN_TYPE_COLUMNS)
            .single();
          if (searchError) throw searchError;
          created = searchable;
        }

        return {
          domainType: await presentDomain(context, created),
          errors: [],
        };
      } catch (error: any) {
        return {
          domainType: null,
          errors: [{ field: '', message: error.message, code: 'CREATE_FAILED' }],
        };
      }
    },

    updateDomainType: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;

      try {
        const { data: current, error: currentError } = await context.supabase
          .from('domain_types')
          .select('domain_code, group_id, parent_domain_code')
          .eq('id', input.id)
          .single();
        if (currentError) throw currentError;

        const updateData: Record<string, any> = {
          updated_at: new Date().toISOString(),
        };
        if (input.domainName !== undefined) updateData.domain_name = input.domainName;
        if (input.description !== undefined) updateData.description = input.description;
        if (input.isActive !== undefined) updateData.is_active = input.isActive;
        if (input.isCore !== undefined) updateData.is_core = input.isCore;
        if (input.enabledForSearch !== undefined) updateData.enabled_for_search = input.enabledForSearch;
        if (input.displayOrder !== undefined) updateData.display_order = input.displayOrder;

        let groupId = current.group_id as string | null;
        if (input.groupCode !== undefined) {
          groupId = await groupIdForCode(context.supabase, input.groupCode || null);
          updateData.group_id = groupId;
        }
        let parentCode = (current.parent_domain_code as string | null) ?? null;
        if (input.parentDomainCode !== undefined) {
          parentCode = input.parentDomainCode || null;
          updateData.parent_domain_code = parentCode;
        }
        if (input.groupCode !== undefined || input.parentDomainCode !== undefined) {
          await assertParentPlacement(context.supabase, current.domain_code, parentCode, groupId);
        }

        const { data, error } = await context.supabase
          .schema('metadata_register')
          .from('domain_types')
          .update(updateData)
          .eq('id', input.id)
          .select(DOMAIN_TYPE_COLUMNS)
          .maybeSingle();

        if (error) throw error;
        // Row security matched nothing: the caller can read the type but not write it.
        // A shared type is written only by a tenant admin outside any client
        // (tenancy.can_write_schema_row); a client names it in client_domain_settings.
        if (!data) {
          throw new Error(
            'This entity type is shared by every client, and the shared catalog can only be changed by a platform admin who is not working in a client. To rename it for one client, change what that client calls it.'
          );
        }

        return {
          domainType: await presentDomain(context, data),
          errors: [],
        };
      } catch (error: any) {
        return {
          domainType: null,
          errors: [{ field: '', message: error.message, code: 'UPDATE_FAILED' }],
        };
      }
    },

    deleteDomainType: async (_: any, args: { id: string }, context: Context) => {
      try {
        const { data: domain, error: fetchError } = await context.supabase
          .from('domain_types')
          .select('domain_code')
          .eq('id', args.id)
          .single();

        if (fetchError) throw fetchError;

        const domainCode = domain.domain_code;

        // Block deletion if the domain type is still referenced anywhere,
        // since domain_code is a natural key with FK references that don't cascade.
        const [entitiesCheck, templatesCheck, attributesCheck] = await Promise.all([
          context.supabase
            .from('master_entities')
            .select('id', { count: 'exact', head: true })
            .eq('domain_code', domainCode),
          context.supabase
            .from('domain_templates')
            .select('id', { count: 'exact', head: true })
            .eq('domain_code', domainCode),
          context.supabase
            .from('attribute_register')
            .select('id', { count: 'exact', head: true })
            .eq('reference_domain_code', domainCode),
        ]);

        const entityCount = entitiesCheck.count || 0;
        const templateCount = templatesCheck.count || 0;
        const attributeCount = attributesCheck.count || 0;

        if (entityCount > 0 || templateCount > 0 || attributeCount > 0) {
          const parts = [];
          if (entityCount > 0) parts.push(`${entityCount} entit${entityCount === 1 ? 'y' : 'ies'}`);
          if (templateCount > 0) parts.push(`${templateCount} template${templateCount === 1 ? '' : 's'}`);
          if (attributeCount > 0) parts.push(`${attributeCount} attribute${attributeCount === 1 ? '' : 's'}`);

          return {
            success: false,
            errors: [
              {
                field: '',
                message: `Cannot delete domain type "${domainCode}" — it is still referenced by ${parts.join(', ')}.`,
                code: 'IN_USE',
              },
            ],
          };
        }

        const { error } = await context.supabase.from('domain_types').delete().eq('id', args.id);
        if (error) throw error;

        return { success: true, errors: [] };
      } catch (error: any) {
        return {
          success: false,
          errors: [{ field: '', message: error.message, code: 'DELETE_FAILED' }],
        };
      }
    },

    createRelationshipType: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;

      try {
        const { data, error } = await context.supabase
          .from('relationship_types')
          .insert({
            relationship_code: input.relationshipCode,
            relationship_name: input.relationshipName,
            parent_domain_code: input.parentDomainCode,
            child_domain_code: input.childDomainCode,
            cardinality: input.cardinality || 'ONE_TO_ONE',
            composite_key: input.compositeKey || [],
            description: input.description,
            ...(templateSide(input.templateFromSide) ? { template_from_side: templateSide(input.templateFromSide) } : {}),
            ...(templateSide(input.coverageFromSide) ? { coverage_from_side: templateSide(input.coverageFromSide) } : {}),
            client_id: await resolveSchemaClientId(context, input.clientId, { required: false }),
          })
          .select()
          .single();

        if (error) throw error;

        return {
          relationshipType: {
            id: data.id,
            relationshipCode: data.relationship_code,
            relationshipName: data.relationship_name,
            parentDomainCode: data.parent_domain_code,
            childDomainCode: data.child_domain_code,
            cardinality: data.cardinality,
            compositeKey: data.composite_key,
            description: data.description,
            isActive: data.is_active,
            isRequired: data.is_required || false,
            templateFromSide: data.template_from_side ?? null,
            coverageFromSide: data.coverage_from_side ?? null,
            clientId: data.client_id ?? null,
          },
          errors: [],
        };
      } catch (error: any) {
        return {
          relationshipType: null,
          errors: [{ field: '', message: error.message, code: 'CREATE_FAILED' }],
        };
      }
    },

    updateRelationshipType: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;

      try {
        const updateData: Record<string, any> = {};
        if (input.relationshipName !== undefined) updateData.relationship_name = input.relationshipName;
        if (input.description !== undefined) updateData.description = input.description;
        if (input.parentDomainCode !== undefined) updateData.parent_domain_code = input.parentDomainCode;
        if (input.childDomainCode !== undefined) updateData.child_domain_code = input.childDomainCode;
        if (input.cardinality !== undefined) updateData.cardinality = input.cardinality;
        if (input.compositeKey !== undefined) updateData.composite_key = input.compositeKey;
        if (input.isActive !== undefined) updateData.is_active = input.isActive;
        if (input.templateFromSide !== undefined) updateData.template_from_side = templateSide(input.templateFromSide);
        if (input.coverageFromSide !== undefined) updateData.coverage_from_side = templateSide(input.coverageFromSide);

        const { data, error } = await context.supabase
          .from('relationship_types')
          .update(updateData)
          .eq('id', input.id)
          .select()
          .single();

        if (error) throw error;

        return {
          relationshipType: {
            id: data.id,
            relationshipCode: data.relationship_code,
            relationshipName: data.relationship_name,
            parentDomainCode: data.parent_domain_code,
            childDomainCode: data.child_domain_code,
            cardinality: data.cardinality,
            compositeKey: data.composite_key,
            description: data.description,
            isActive: data.is_active,
            isRequired: data.is_required || false,
            templateFromSide: data.template_from_side ?? null,
            coverageFromSide: data.coverage_from_side ?? null,
            clientId: data.client_id ?? null,
          },
          errors: [],
        };
      } catch (error: any) {
        return {
          relationshipType: null,
          errors: [{ field: '', message: error.message, code: 'UPDATE_FAILED' }],
        };
      }
    },

    deleteRelationshipType: async (_: any, args: { id: string }, context: Context) => {
      try {
        const { data: relType, error: fetchError } = await context.supabase
          .from('relationship_types')
          .select('relationship_code')
          .eq('id', args.id)
          .single();

        if (fetchError) throw fetchError;

        // Block deletion if any live entity relationship instances currently use this type,
        // since entity_relationships.relationship_code has no FK/cascade tie to relationship_types.
        const { count: usageCount } = await context.supabase
          .from('entity_relationships')
          .select('id', { count: 'exact', head: true })
          .eq('relationship_code', relType.relationship_code)
          .eq('system_to', '9999-12-31 23:59:59');

        if ((usageCount || 0) > 0) {
          return {
            success: false,
            errors: [
              {
                field: '',
                message: `Cannot delete relationship type "${relType.relationship_code}" — it is currently used by ${usageCount} relationship${usageCount === 1 ? '' : 's'}.`,
                code: 'IN_USE',
              },
            ],
          };
        }

        const { error } = await context.supabase.from('relationship_types').delete().eq('id', args.id);
        if (error) throw error;

        return { success: true, errors: [] };
      } catch (error: any) {
        return {
          success: false,
          errors: [{ field: '', message: error.message, code: 'DELETE_FAILED' }],
        };
      }
    },

    createEntityIdentifier: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;

      try {
        const { data, error } = await context.supabase
          .from('entity_identifier_definitions')
          .insert({
            domain_code: input.domainCode,
            identifier_code: input.identifierCode,
            identifier_name: input.identifierName,
            attribute_codes: input.attributeCodes,
            is_primary: input.isPrimary ?? false,
            description: input.description,
          })
          .select()
          .single();

        if (error) throw error;

        return {
          identifier: await mapIdentifierRow(data, context),
          errors: [],
        };
      } catch (error: any) {
        return {
          identifier: null,
          errors: [{ field: '', message: error.message, code: 'CREATE_FAILED' }],
        };
      }
    },

    updateEntityIdentifier: async (_: any, args: { input: any }, context: Context) => {
      const { input } = args;

      try {
        const updateData: Record<string, any> = {
          updated_at: new Date().toISOString(),
        };
        if (input.identifierName !== undefined) updateData.identifier_name = input.identifierName;
        if (input.attributeCodes !== undefined) updateData.attribute_codes = input.attributeCodes;
        if (input.isPrimary !== undefined) updateData.is_primary = input.isPrimary;
        if (input.description !== undefined) updateData.description = input.description;
        if (input.isActive !== undefined) updateData.is_active = input.isActive;

        const { data, error } = await context.supabase
          .from('entity_identifier_definitions')
          .update(updateData)
          .eq('id', input.id)
          .select()
          .single();

        if (error) throw error;

        return {
          identifier: await mapIdentifierRow(data, context),
          errors: [],
        };
      } catch (error: any) {
        return {
          identifier: null,
          errors: [{ field: '', message: error.message, code: 'UPDATE_FAILED' }],
        };
      }
    },

    deleteEntityIdentifier: async (_: any, args: { id: string }, context: Context) => {
      try {
        const { error } = await context.supabase
          .from('entity_identifier_definitions')
          .delete()
          .eq('id', args.id);

        if (error) throw error;

        return { success: true, errors: [] };
      } catch (error: any) {
        return {
          success: false,
          errors: [{ field: '', message: error.message, code: 'DELETE_FAILED' }],
        };
      }
    },

  },

  DomainTypeRecord: {
    catalogName: async (parent: { domainCode: string; domainName: string }, _: unknown, context: Context) => {
      const names = await catalogNames(context);
      return names.get(parent.domainCode)?.name ?? parent.domainName;
    },
    catalogIsActive: async (parent: { domainCode: string; isActive: boolean }, _: unknown, context: Context) => {
      const names = await catalogNames(context);
      return names.get(parent.domainCode)?.isActive ?? parent.isActive !== false;
    },
    hiddenForClient: async (parent: { domainCode: string; isActive: boolean }, _: unknown, context: Context) => {
      const names = await catalogNames(context);
      return (names.get(parent.domainCode)?.isActive ?? true) && parent.isActive === false;
    },
    ownedAttributeCount: async (parent: { domainCode: string }, _: unknown, context: Context) => {
      const counts = await catalogCounts(context);
      return Number(counts.owned[parent.domainCode] || 0);
    },
    sharedAttributeCount: async (_parent: unknown, _: unknown, context: Context) => {
      const counts = await catalogCounts(context);
      return counts.shared;
    },
    templateCount: async (parent: { domainCode: string }, _: unknown, context: Context) => {
      const counts = await catalogCounts(context);
      return Number(counts.templates[parent.domainCode] || 0);
    },
  },
};

async function mapIdentifierRow(row: any, context: Context): Promise<any> {
  const { data: domain } = ok(await context.supabase
    .from('domain_types')
    .select('domain_name')
    .eq('domain_code', row.domain_code)
    .single());

  return {
    id: row.id,
    identifierCode: row.identifier_code,
    identifierName: row.identifier_name,
    domainCode: row.domain_code,
    domainName: domain?.domain_name || row.domain_code,
    attributeCodes: row.attribute_codes,
    parentDomainCodes: row.parent_domain_codes || [],
    isPrimary: row.is_primary,
    isRequired: row.is_required === true,
    description: row.description,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// read_projections.entity_master aggregates parent/child relationships as JSONB
// arrays with snake_case keys (see supabase/migrations/00010_generic_read_projection.sql).
// Each entry only carries fields for the "other" side of the relationship -- the
// entity itself is implied -- so this maps to the nullable EntityRelationship schema
// fields rather than assuming both parent* and child* are present.
function mapParentRelationship(rel: any): any {
  return {
    parentEntityId: rel.parent_entity_id,
    parentEntityCode: rel.parent_entity_code,
    parentEntityName: rel.parent_entity_name,
    parentDomainCode: rel.parent_domain_code,
    childEntityId: null,
    childEntityCode: null,
    childEntityName: null,
    childDomainCode: null,
    relationshipType: rel.relationship_type,
    relationshipCode: rel.relationship_code,
    isPrimary: rel.is_primary,
    cardinality: null,
    members: [],
  };
}

function mapChildRelationship(rel: any): any {
  return {
    parentEntityId: null,
    parentEntityCode: null,
    parentEntityName: null,
    parentDomainCode: null,
    childEntityId: rel.child_entity_id,
    childEntityCode: rel.child_entity_code,
    childEntityName: rel.child_entity_name,
    childDomainCode: rel.child_domain_code,
    relationshipType: rel.relationship_type,
    relationshipCode: rel.relationship_code,
    isPrimary: rel.is_primary,
    cardinality: null,
    members: [],
  };
}

// Each link carries its type's cardinality, so the record page can place a one-to-many
// link (stored from the "one" side, such as fund -> CLO account) on the right side.
async function attachLinkCardinality(entity: any, context: Context): Promise<void> {
  const relationships = [...(entity.parentRelationships || []), ...(entity.childRelationships || [])];
  const codes = [...new Set(relationships.map((relationship) => relationship.relationshipCode).filter(Boolean))];
  if (codes.length === 0) return;
  const { data, error } = await context.supabase
    .from('relationship_types')
    .select('relationship_code, cardinality')
    .in('relationship_code', codes);
  if (error) throw error;
  const byCode = new Map<string, string>();
  for (const row of data || []) {
    if (row.relationship_code && row.cardinality && !byCode.has(row.relationship_code)) byCode.set(row.relationship_code, row.cardinality);
  }
  for (const relationship of relationships) relationship.cardinality = byCode.get(relationship.relationshipCode) ?? null;
}

// A tranche or position is an intersection. Attach only the declared constituents
// (a tranche's security, a position's fund and security), not every record that points at it.
async function attachCompositeMembers(entity: any, context: Context): Promise<any> {
  const relationships = [...(entity.parentRelationships || []), ...(entity.childRelationships || [])];
  for (const relationship of relationships) relationship.members = relationship.members || [];
  if (relationships.length === 0) return entity;

  const { data: types, error: typeError } = await context.supabase
    .from('intersection_types')
    .select('intersection_code, intersection_type_members(domain_code, display_order)')
    .eq('is_active', true);
  if (typeError) throw typeError;

  const orderByDomain = new Map<string, Map<string, number>>();
  for (const type of types || []) {
    const order = new Map<string, number>();
    for (const member of type.intersection_type_members || []) {
      order.set(member.domain_code, member.display_order ?? 0);
    }
    orderByDomain.set(type.intersection_code, order);
  }
  if (orderByDomain.size === 0) return entity;

  const compositeIds = [...new Set(relationships.flatMap((relationship) => {
    const related = [
      { id: relationship.parentEntityId, domain: relationship.parentDomainCode },
      { id: relationship.childEntityId, domain: relationship.childDomainCode },
    ];
    return related.filter((item) => item.id && orderByDomain.has(item.domain)).map((item) => item.id as string);
  }))];
  if (compositeIds.length === 0) return entity;

  const membersById = new Map<string, Array<{ entityId: string; entityCode: string; entityName: string; domainCode: string }>>();
  for (let index = 0; index < compositeIds.length; index += 100) {
    const { data: rows, error } = await context.supabase
      .from('entity_master')
      .select('entity_id, domain_code, parent_relationships, child_relationships')
      .in('entity_id', compositeIds.slice(index, index + 100));
    if (error) throw error;
    for (const row of rows || []) {
      const order = orderByDomain.get(row.domain_code) || new Map<string, number>();
      const seen = new Set<string>();
      const members: Array<{ entityId: string; entityCode: string; entityName: string; domainCode: string }> = [];
      const consider = (related: any, side: 'parent' | 'child') => {
        const member = {
          entityId: related[`${side}_entity_id`] as string,
          entityCode: related[`${side}_entity_code`] as string,
          entityName: related[`${side}_entity_name`] as string,
          domainCode: related[`${side}_domain_code`] as string,
        };
        if (!member.entityId || !member.entityName || member.entityId === entity.id) return;
        if (!order.has(member.domainCode) || seen.has(member.entityId)) return;
        seen.add(member.entityId);
        members.push(member);
      };
      for (const parent of row.parent_relationships || []) consider(parent, 'parent');
      for (const child of row.child_relationships || []) consider(child, 'child');
      members.sort((a, b) => (order.get(a.domainCode) ?? 999) - (order.get(b.domainCode) ?? 999));
      membersById.set(row.entity_id, members);
    }
  }

  for (const relationship of relationships) {
    relationship.members = membersById.get(relationship.parentEntityId)
      || membersById.get(relationship.childEntityId)
      || [];
  }
  return entity;
}

function mapEntityRow(row: any): any {
  return {
    id: row.entity_id,
    entityCode: row.entity_code,
    entityName: row.entity_name,
    domainCode: row.domain_code,
    domainName: row.domain_name,
    templateCode: row.template_code,
    templateName: row.template_name,
    description: row.description,
    isActive: row.is_active,
    attributes: row.attributes || {},
    parentRelationships: (row.parent_relationships || []).map(mapParentRelationship),
    childRelationships: (row.child_relationships || []).map(mapChildRelationship),
    metadata: row.metadata,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
