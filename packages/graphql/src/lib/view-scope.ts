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
 * everything that is computed (compliance, capacity, fund totals) read every
 * record, as before.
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
}

export interface ScopeInForce {
  id: string;
  scopeCode: string;
  scopeName: string;
  populations: ScopePopulation[];
}

/** The scope a person starred: one scope, or every record. */
export interface ViewScopeFavorite {
  scopeId: string | null;
  everyRecord: boolean;
}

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

/** A view scope pick as sent: ALL, or a scope id. Anything else is no pick. */
export function cleanViewScopePick(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.toUpperCase() === 'ALL') return 'ALL';
  return UUID.test(text) ? text.toLowerCase() : null;
}

/** A population a scope cannot narrow by until it is certified again. */
export interface ScopeGap {
  scopeName: string;
  domainCode: string;
  filterName: string;
}

export interface ScopeNarrowing {
  /** Condition rows as the builder saves them, joined across the scopes in force. Null: not narrowed. */
  conditions: Array<Record<string, any>> | null;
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
    ? { scopeId: favoriteRaw.scopeId ? String(favoriteRaw.scopeId) : null, everyRecord: !favoriteRaw.scopeId }
    : null;
  const scopes: ScopeInForce[] = (Array.isArray(raw.scopes) ? raw.scopes : []).map((s: any) => ({
    id: String(s.id),
    scopeCode: String(s.scopeCode || ''),
    scopeName: String(s.scopeName || s.scopeCode || ''),
    populations: (Array.isArray(s.populations) ? s.populations : []).map((p: any) => ({
      domainCode: String(p.domainCode || ''),
      filterId: String(p.filterId || ''),
      filterName: String(p.filterName || ''),
      populationCode: p.populationCode ?? null,
      certified: p.certified === true,
      conditions: Array.isArray(p.conditions) ? p.conditions : [],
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
 * Not narrowed when nothing is in force, when any scope in force leaves the
 * entity type out (that scope shows all of its records), or when any of the
 * populations is not certified (it changed since it was certified; the gap
 * says which, so the screen can say why).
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
    const { conditions } = scopeNarrowing(scope, domainCode);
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

/** The matcher's rows (rule_conditions names) that narrow a list of one entity type, or null. */
export async function viewScopeRows(context: Context, domainCode: string | null | undefined): Promise<Array<Record<string, unknown>> | null> {
  if (!domainCode) return null;
  const { conditions } = scopeNarrowing(await callerViewScope(context), domainCode);
  return conditions ? populationRows(conditions) : null;
}
