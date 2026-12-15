/**
 * View scopes: which records a person's lists show by default.
 *
 * A scope is a named set of certified population filters, one per entity type
 * (supabase/migrations/20261201200000_view_scopes.sql). The database decides
 * which scopes are in force for the caller (public.view_scope_for_caller: this
 * visit's pick, sent as the X-View-Scope header; else their starred favorite;
 * else their roles' defaults). This module joins the populations of
 * those scopes for one entity type into one condition set, and the record list
 * and the grid narrow by it. Records are matched by
 * compliance.entity_matches_condition_set, as every population is.
 *
 * It narrows lists only. A record's own page, the records linked to it, and
 * everything that is computed for one record (compliance, capacity, a fund's
 * own NAV and positions) read every record, as before. A list's totals add
 * the records it lists (the Fund surface's group and firm totals).
 */

import type { Context } from '../context';
import { populationRows } from './condition-rows';

export interface ScopePopulation {
  domainCode: string;
  filterId: string;
  filterName: string;
  populationCode: string | null;
  certified: boolean;
  conditions: Array<Record<string, any>>;
  /** A system scope's records of this type (My Follows), in place of conditions. */
  entityIds: string[] | null;
}

export interface ScopeInForce {
  id: string;
  scopeCode: string;
  scopeName: string;
  /** A scope the app provides (My Follows) rather than one the client defines. */
  system: boolean;
  populations: ScopePopulation[];
}

/** The scope a person starred: one scope, a system scope (My Follows), or every record. */
export interface ViewScopeFavorite {
  scopeId: string | null;
  systemScope: string | null;
  everyRecord: boolean;
}

/** The system scope that narrows each entity type to the records the person follows. */
export const MY_FOLLOWS = 'MY_FOLLOWS';

export type ViewScopeSource = 'PICK' | 'FAVORITE' | 'ROLE' | 'NONE';

export interface CallerViewScope {
  clientId: string | null;
  /** PICK: this visit's pick. FAVORITE: their starred scope. ROLE: their roles' defaults. NONE: nothing set. */
  source: ViewScopeSource;
  everyRecord: boolean;
  /** What they starred, whatever is in force now. Null: no favorite. */
  favorite: ViewScopeFavorite | null;
  scopes: ScopeInForce[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A view scope pick as sent: ALL, MY_FOLLOWS, or a scope id. Anything else is no pick. */
export function cleanViewScopePick(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.toUpperCase() === 'ALL') return 'ALL';
  if (text.toUpperCase() === MY_FOLLOWS) return MY_FOLLOWS;
  return UUID.test(text) ? text.toLowerCase() : null;
}

/** A population a scope cannot narrow by until it is certified again. */
export interface ScopeGap {
  scopeName: string;
  domainCode: string;
  filterName: string;
}

export interface ScopeNarrowing {
  /** Condition rows as the builder saves them, joined across the scopes in force. Null: not narrowed by conditions. */
  conditions: Array<Record<string, any>> | null;
  /** The records a system scope keeps (My Follows). Null: not narrowed by records. */
  entityIds?: string[] | null;
  gaps: ScopeGap[];
}

const EVERY_RECORD: CallerViewScope = { clientId: null, source: 'NONE', everyRecord: true, favorite: null, scopes: [] };

const SOURCES: readonly ViewScopeSource[] = ['PICK', 'FAVORITE', 'ROLE', 'NONE'];

/** The caller's scope as the database returns it, cleaned. */
export function parseCallerViewScope(raw: any): CallerViewScope {
  if (!raw || typeof raw !== 'object') return EVERY_RECORD;
  // CHOICE is what the function answered before favorites: the saved pick, now the favorite.
  const source: ViewScopeSource = raw.source === 'CHOICE' ? 'FAVORITE' : SOURCES.includes(raw.source) ? raw.source : 'NONE';
  const favoriteRaw = raw.favorite && typeof raw.favorite === 'object' ? raw.favorite : null;
  const favorite: ViewScopeFavorite | null = favoriteRaw
    ? {
      scopeId: favoriteRaw.scopeId ? String(favoriteRaw.scopeId) : null,
      systemScope: favoriteRaw.systemScope ? String(favoriteRaw.systemScope) : null,
      everyRecord: !favoriteRaw.scopeId && !favoriteRaw.systemScope,
    }
    : null;
  const scopes: ScopeInForce[] = (Array.isArray(raw.scopes) ? raw.scopes : []).map((s: any) => ({
    id: String(s.id),
    scopeCode: String(s.scopeCode || ''),
    scopeName: String(s.scopeName || s.scopeCode || ''),
    system: s.system === true,
    populations: (Array.isArray(s.populations) ? s.populations : []).map((p: any) => ({
      domainCode: String(p.domainCode || ''),
      filterId: String(p.filterId || ''),
      filterName: String(p.filterName || ''),
      populationCode: p.populationCode ?? null,
      certified: p.certified === true,
      conditions: Array.isArray(p.conditions) ? p.conditions : [],
      entityIds: Array.isArray(p.entityIds) ? p.entityIds.map(String) : null,
    })),
  }));
  const everyRecord = raw.everyRecord === true || scopes.length === 0;
  return { clientId: raw.clientId ?? null, source, everyRecord, favorite, scopes: everyRecord ? [] : scopes };
}

/**
 * The conditions that narrow a list of one entity type, joined across the
 * scopes in force. A record is kept when it is in any scope's population, so
 * each population's condition groups are renumbered after the previous one's
 * (the matcher keeps a record that matches any one group).
 *
 * A system scope (My Follows) keeps the records it names instead: its
 * population carries their ids, and the ids of every scope in force are joined.
 *
 * Not narrowed when nothing is in force, when any scope in force leaves the
 * entity type out (that scope shows all of its records), when any of the
 * populations is not certified (it changed since it was certified; the gap
 * says which, so the screen can say why), or when records and conditions
 * would have to be joined (a pick or a favorite is one scope, so they never are).
 */
export function scopeNarrowing(scope: CallerViewScope, domainCode: string | null | undefined): ScopeNarrowing {
  if (!domainCode || scope.everyRecord || scope.scopes.length === 0) return { conditions: null, gaps: [] };
  const populations: ScopePopulation[] = [];
  const gaps: ScopeGap[] = [];
  for (const s of scope.scopes) {
    const population = s.populations.find((p) => p.domainCode === domainCode);
    if (!population) return { conditions: null, gaps: [] };
    if (!population.certified) gaps.push({ scopeName: s.scopeName, domainCode, filterName: population.filterName });
    populations.push(population);
  }
  if (gaps.length) return { conditions: null, gaps };

  const named = populations.filter((p) => p.entityIds);
  if (named.length) {
    if (named.length !== populations.length) return { conditions: null, gaps: [] };
    return { conditions: null, entityIds: [...new Set(named.flatMap((p) => p.entityIds as string[]))], gaps: [] };
  }

  const rows: Array<Record<string, any>> = [];
  let offset = 0;
  for (const population of populations) {
    const lines = population.conditions.filter((c) => c && typeof c.attributeCode === 'string' && c.attributeCode);
    if (!lines.length) return { conditions: null, gaps: [] };
    let highest = 0;
    for (const line of lines) {
      const group = Number(line.conditionGroup) || 1;
      highest = Math.max(highest, group);
      rows.push({ ...line, conditionGroup: group + offset });
    }
    offset += highest;
  }
  return { conditions: rows, gaps };
}

/** Every population in force that is not certified, so the top bar can say which entity types are not narrowed. */
export function scopeGaps(scope: CallerViewScope): ScopeGap[] {
  return scope.scopes.flatMap((s) => s.populations
    .filter((p) => !p.certified)
    .map((p) => ({ scopeName: s.scopeName, domainCode: p.domainCode, filterName: p.filterName })));
}

export interface ViewScopeInput {
  clientId: string;
  scopeCode: string;
  scopeName: string;
  description: string | null;
  displayOrder: number | null;
  isActive: boolean;
  populations: Array<{ domainCode: string; filterId: string }>;
}

export interface ViewScopeInputError {
  field: string;
  message: string;
  code: string;
}

const SCOPE_CODE = /^[A-Z][A-Z0-9_]{0,79}$/;
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Clean a scope before it is saved and list what is wrong with it. */
export function normalizeViewScopeInput(raw: any): { value: ViewScopeInput; errors: ViewScopeInputError[] } {
  const errors: ViewScopeInputError[] = [];
  const invalid = (field: string, message: string) => errors.push({ field, message, code: 'VALIDATION_ERROR' });
  const clientId = text(raw?.clientId);
  const scopeCode = text(raw?.scopeCode).toUpperCase().replace(/[\s-]+/g, '_');
  const scopeName = text(raw?.scopeName);
  if (!clientId) invalid('clientId', 'Choose the client the scope belongs to.');
  if (!scopeCode) invalid('scopeCode', 'Give the scope a code.');
  else if (!SCOPE_CODE.test(scopeCode)) invalid('scopeCode', 'A code is letters, digits and _, starting with a letter.');
  if (!scopeName) invalid('scopeName', 'Give the scope a name.');
  if (scopeName.length > 200) invalid('scopeName', 'Keep the name under 200 characters.');

  const populations: Array<{ domainCode: string; filterId: string }> = [];
  const seen = new Set<string>();
  for (const p of Array.isArray(raw?.populations) ? raw.populations : []) {
    const domainCode = text(p?.domainCode);
    const filterId = text(p?.filterId);
    if (!domainCode || !filterId) continue;
    if (seen.has(domainCode)) {
      invalid('populations', `Choose one population for ${domainCode}. Put "this or that" in one population as two groups.`);
      continue;
    }
    seen.add(domainCode);
    populations.push({ domainCode, filterId });
  }
  if (!populations.length) invalid('populations', 'Add a population for at least one entity type.');

  const order = Number(raw?.displayOrder);
  return {
    value: {
      clientId,
      scopeCode,
      scopeName,
      description: text(raw?.description) || null,
      displayOrder: Number.isFinite(order) && raw?.displayOrder != null ? Math.trunc(order) : null,
      isActive: raw?.isActive !== false,
      populations,
    },
    errors,
  };
}

const loaded = new WeakMap<object, Promise<CallerViewScope>>();

/**
 * The caller's scope from the database, with this visit's pick. A database
 * whose function takes no pick yet (before 20261202150000) answers without it.
 */
export async function readCallerViewScope(
  supabase: Context['supabase'],
  pick: string | null | undefined,
): Promise<{ data: unknown; error: unknown }> {
  const p_pick = cleanViewScopePick(pick);
  const first = await supabase.rpc('view_scope_for_caller', { p_pick });
  if (!first.error) return first;
  return supabase.rpc('view_scope_for_caller');
}

/** The caller's scope, read once per request. */
export function callerViewScope(context: Context): Promise<CallerViewScope> {
  let pending = loaded.get(context);
  if (!pending) {
    pending = (async () => {
      if (!context.user) return EVERY_RECORD;
      const { data, error } = await readCallerViewScope(context.supabase, context.viewScopePick);
      // A database without the function yet narrows nothing.
      if (error) return EVERY_RECORD;
      return parseCallerViewScope(data);
    })();
    loaded.set(context, pending);
  }
  return pending;
}

/** Forget the caller's scope for this request, after their favorite or a scope changes. */
export function forgetCallerViewScope(context: Context): void {
  loaded.delete(context);
}

/**
 * Search hits with the ones outside the caller's view scope tagged and listed
 * after the rest, each group in the search's own order. Search is not
 * narrowed: a person looking for one record by name must find it, and learn
 * it is outside their scope. A type the scope does not narrow is never tagged,
 * and a check that fails tags nothing.
 */
export async function tagHitsByViewScope<T extends { id: string; domainCode: string }>(
  context: Context,
  hits: T[],
): Promise<Array<T & { outsideScope: boolean }>> {
  const untagged = hits.map((hit) => ({ ...hit, outsideScope: false }));
  if (!hits.length) return untagged;
  const scope = await callerViewScope(context);
  if (scope.everyRecord) return untagged;

  const byDomain = new Map<string, string[]>();
  for (const hit of hits) byDomain.set(hit.domainCode, [...(byDomain.get(hit.domainCode) || []), hit.id]);
  const outside = new Set<string>();
  await Promise.all([...byDomain].map(async ([domainCode, ids]) => {
    const { conditions, entityIds } = scopeNarrowing(scope, domainCode);
    if (entityIds) {
      const kept = new Set(entityIds);
      for (const id of ids) if (!kept.has(id)) outside.add(id);
      return;
    }
    if (!conditions) return;
    const { data, error } = await context.supabase.rpc('entity_ids_matching', {
      p_ids: ids,
      p_conditions: populationRows(conditions),
    });
    if (error || !Array.isArray(data)) return;
    const inside = new Set(data as string[]);
    for (const id of ids) if (!inside.has(id)) outside.add(id);
  }));
  const tagged = untagged.map((hit) => ({ ...hit, outsideScope: outside.has(hit.id) }));
  return [...tagged.filter((hit) => !hit.outsideScope), ...tagged.filter((hit) => hit.outsideScope)];
}

/**
 * How the caller's view scope narrows a list of one entity type, or null: the
 * matcher's rows (rule_conditions names) of a defined scope, or the records a
 * system scope keeps (My Follows).
 */
export type ViewScopeFilter =
  | { rows: Array<Record<string, unknown>>; entityIds: null }
  | { rows: null; entityIds: string[] };

export async function viewScopeFilter(context: Context, domainCode: string | null | undefined): Promise<ViewScopeFilter | null> {
  if (!domainCode) return null;
  const { conditions, entityIds } = scopeNarrowing(await callerViewScope(context), domainCode);
  if (entityIds) return { rows: null, entityIds };
  return conditions ? { rows: populationRows(conditions), entityIds: null } : null;
}

/** public.entity_ids_matching takes at most 200 ids in one call. */
const MATCH_ID_LIMIT = 200;

/**
 * Which of the given records of one entity type the caller's view scope keeps, or null when the
 * scope does not narrow that type. Conditions are matched as of the dates given; a system scope
 * keeps the records it names. For a list a page builds itself (the Accounting page's books and
 * facilities), not for what is computed from them.
 */
export async function idsInViewScope(
  context: Context,
  domainCode: string,
  ids: readonly string[],
  dates: { asOfDate?: string | null; knowledgeDate?: string | null } = {},
): Promise<Set<string> | null> {
  const filter = await viewScopeFilter(context, domainCode);
  if (!filter) return null;
  if (filter.entityIds) {
    const kept = new Set(filter.entityIds);
    return new Set(ids.filter((id) => kept.has(id)));
  }
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let at = 0; at < unique.length; at += MATCH_ID_LIMIT) chunks.push(unique.slice(at, at + MATCH_ID_LIMIT));
  const kept = new Set<string>();
  await Promise.all(chunks.map(async (chunk) => {
    const { data, error } = await context.supabase.rpc('entity_ids_matching', {
      p_ids: chunk,
      p_conditions: filter.rows,
      ...(dates.asOfDate ? { p_as_of_date: dates.asOfDate.slice(0, 10) } : {}),
      ...(dates.knowledgeDate ? { p_knowledge_date: dates.knowledgeDate } : {}),
    });
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    for (const id of (Array.isArray(data) ? data : []) as string[]) kept.add(id);
  }));
  return kept;
}

/**
 * The record list of one entity type (entity_master's rows), narrowed by a view
 * scope filter, for the caller to filter, order and page as it does
 * entity_master. Conditions are matched by public.entity_master_matching as of
 * the dates given; records named by a system scope are kept by
 * public.entity_master_among. Both send their arguments in the request body.
 */
export function narrowedEntityMaster(
  supabase: Context['supabase'],
  domainCode: string,
  filter: ViewScopeFilter,
  dates: { asOfDate?: string | null; knowledgeDate?: string | null } = {},
  options?: { count: 'exact' },
) {
  if (filter.entityIds) {
    return supabase.rpc('entity_master_among', { p_domain_code: domainCode, p_entity_ids: filter.entityIds }, options);
  }
  return supabase.rpc('entity_master_matching', {
    p_domain_code: domainCode,
    p_conditions: filter.rows,
    ...(dates.asOfDate !== undefined ? { p_as_of_date: dates.asOfDate } : {}),
    ...(dates.knowledgeDate !== undefined ? { p_knowledge_date: dates.knowledgeDate } : {}),
  }, options);
}

/** reporting.grid takes at most 1,000 keys in one key filter. */
export const GRID_KEY_LIMIT = 1000;

/**
 * What a grid of one entity type's records adds for the caller's view scope:
 * the scope's conditions as one more population set, or the records a system
 * scope keeps as a key filter on entity_id. More records than one key filter
 * holds are not narrowed.
 */
export function gridScopeNarrowing(filter: ViewScopeFilter | null): {
  alsoPopulation: Array<Record<string, unknown>> | null;
  keyFilter: { fields: string[]; keys: Array<Array<string | null>> } | null;
} {
  if (!filter) return { alsoPopulation: null, keyFilter: null };
  if (filter.rows) return { alsoPopulation: filter.rows, keyFilter: null };
  if (!filter.entityIds.length || filter.entityIds.length > GRID_KEY_LIMIT) return { alsoPopulation: null, keyFilter: null };
  return { alsoPopulation: null, keyFilter: { fields: ['entity_id'], keys: filter.entityIds.map((id) => [id]) } };
}
