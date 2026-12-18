import type { SupabaseClient } from '@supabase/supabase-js';
import type { Context } from '@tapestrai/graphql/src/context';
import { runGrid } from '@tapestrai/graphql/src/lib/data-query-engine';
import { normalizeEntityView } from '@tapestrai/graphql/src/lib/entity-views';
import { describeConditions, normalizePopulationFilter } from '@tapestrai/graphql/src/lib/population-filters';
import {
  gridScopeNarrowing,
  normalizeViewScopeInput,
  parseCallerViewScope,
  readCallerViewScope,
  viewScopeFilter,
} from '@tapestrai/graphql/src/lib/view-scope';
import { isSummaryView, viewGridRequest } from '../../../../apps/web/lib/entity-views';
import type { ToolRegistry } from '../lib/tool-registry';
import type { ChangeSummary, ToolDefinition } from '../lib/types';

/**
 * Views, population filters and view scopes, designed and saved through the
 * assistant. Validation is the same code the Views page uses; every write runs
 * as the caller under row security. A client's own views and filters are open
 * to its members (docs/SECURITY_REVAMP.md F1), and its view scopes are managed
 * by someone holding role.manage (or platform staff); certification is for a
 * platform tenant admin. Record matching stays in the database: a filter's
 * conditions are handed to reporting.grid, never interpreted here.
 */

type Row = Record<string, any>;
type Errors = Array<{ field?: string; message?: string; code?: string }>;

function parseObject(value: unknown, what: string): Row {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch (error: any) {
      throw new Error(`${what} is not valid JSON: ${error?.message || String(error)}`);
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${what} must be a JSON object.`);
  }
  return parsed as Row;
}

function errorText(errors: Errors): string {
  return errors.map((error) => `${error.field ? `${error.field}: ` : ''}${error.message || error.code || 'Invalid input.'}`).join(' ');
}

function assertNoErrors(errors: Errors, what: string): void {
  if (errors.length) throw new Error(`${what}: ${errorText(errors)}`);
}

function mapView(row: Row) {
  return {
    id: row.id,
    clientId: row.client_id,
    domainCode: row.domain_code,
    viewName: row.view_name,
    description: row.description ?? null,
    columns: row.columns ?? [],
    lookups: row.lookups ?? [],
    sort: row.sort ?? [],
    filterId: row.filter_id ?? null,
    facets: row.facets ?? [],
    kpis: row.kpis ?? [],
    highlights: row.highlights ?? [],
    detail: row.detail ?? [],
    rowGroup: row.row_group ?? [],
    displayOrder: row.display_order ?? 0,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

function mapFilter(row: Row) {
  return {
    id: row.id,
    clientId: row.client_id,
    domainCode: row.domain_code,
    filterName: row.filter_name,
    populationCode: row.population_code ?? null,
    certifiedAt: row.certified_at ?? null,
    certifiedBy: row.certified_by ?? null,
    certificationNote: row.certification_note ?? null,
    description: row.description ?? null,
    conditions: row.conditions ?? [],
    definition: describeConditions(row.conditions || []),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

function mapScope(row: Row, populations: Row[]) {
  return {
    id: row.id,
    clientId: row.client_id,
    scopeCode: row.scope_code,
    scopeName: row.scope_name,
    description: row.description ?? null,
    displayOrder: row.display_order ?? 0,
    isActive: row.is_active !== false,
    populations: populations
      .filter((population) => population.scope_id === row.id)
      .map((population) => ({
        domainCode: population.domain_code,
        filterId: population.filter_id,
        filterName: population.population_filters?.filter_name ?? null,
        populationCode: population.population_filters?.population_code ?? null,
        certified: Boolean(population.population_filters?.certified_at),
      }))
      .sort((a, b) => a.domainCode.localeCompare(b.domainCode)),
  };
}

async function loadScopes(supabase: SupabaseClient, filter: { clientId?: string | null; ids?: string[]; code?: string | null; activeOnly?: boolean }) {
  let query = supabase.from('view_scopes').select('*');
  if (filter.clientId) query = query.eq('client_id', filter.clientId);
  if (filter.ids) query = query.in('id', filter.ids.length ? filter.ids : ['00000000-0000-0000-0000-000000000000']);
  if (filter.activeOnly) query = query.eq('is_active', true);
  const { data: scopes, error } = await query.order('display_order').order('scope_name');
  if (error) throw new Error(`Failed to read view scopes: ${error.message}`);
  let rows = (scopes || []) as Row[];
  if (filter.code) {
    const wanted = filter.code.trim().toUpperCase();
    rows = rows.filter((row) => String(row.scope_code || '').toUpperCase() === wanted);
  }
  const ids = rows.map((row) => row.id);
  if (!ids.length) return [];
  const { data: populations, error: populationError } = await supabase
    .from('view_scope_populations')
    .select('scope_id, domain_code, filter_id, population_filters(filter_name, population_code, certified_at)')
    .in('scope_id', ids);
  if (populationError) throw new Error(`Failed to read view scope populations: ${populationError.message}`);
  return rows.map((row) => mapScope(row, (populations || []) as Row[]));
}

async function filterUses(supabase: SupabaseClient, id: string) {
  const [views, scopes] = await Promise.all([
    supabase.from('entity_views').select('id, view_name, domain_code').eq('filter_id', id).order('view_name'),
    supabase.from('view_scope_populations').select('view_scopes(id, scope_name, scope_code, is_active)').eq('filter_id', id),
  ]);
  if (views.error) throw new Error(`Failed to read the views that use this filter: ${views.error.message}`);
  if (scopes.error) throw new Error(`Failed to read the scopes that use this filter: ${scopes.error.message}`);
  return {
    views: (views.data || []).map((view: Row) => ({ id: view.id, viewName: view.view_name, domainCode: view.domain_code })),
    scopes: (scopes.data || [])
      .map((row: Row) => (Array.isArray(row.view_scopes) ? row.view_scopes[0] : row.view_scopes))
      .filter(Boolean)
      .map((scope: Row) => ({ id: scope.id, scopeName: scope.scope_name, scopeCode: scope.scope_code, isActive: scope.is_active !== false }))
      .sort((a: { scopeName: string }, b: { scopeName: string }) => a.scopeName.localeCompare(b.scopeName)),
  };
}

function viewFriendly(message: string): string {
  if (/uq_population_filters_code/i.test(message)) return 'Another population already uses this code.';
  if (/population_filters_certified_complete/i.test(message)) return 'A certified population needs a code and a description.';
  if (/uq_population_filters_name/i.test(message)) return 'A filter with this name already exists for this entity type.';
  if (/entity_views_filter_id_fkey/i.test(message)) return 'That filter no longer exists.';
  if (/view_scope_populations_filter_id_fkey/i.test(message)) return 'A view scope uses this population. Take it out of the scope first.';
  if (/uq_entity_views_name|duplicate key/i.test(message)) return 'A view with this name already exists for this entity type.';
  return message;
}

function scopeFriendly(message: string): string {
  if (/uq_view_scopes_code|duplicate key/i.test(message)) return 'Another scope already uses this code.';
  if (/row-level security/i.test(message)) return "Only someone who manages this client's roles can change its scopes.";
  if (/population_filters_certified_complete/i.test(message)) return 'A population needs a code and a description before it can be certified.';
  return message;
}

async function resolveClientId(supabase: SupabaseClient, requested?: unknown): Promise<string> {
  const wanted = typeof requested === 'string' && requested.trim() ? requested.trim() : null;
  const { data, error } = await supabase.rpc('my_clients');
  if (error) throw new Error(error.message);
  const rows = (Array.isArray(data) ? data : []) as Row[];
  const members = [...new Set(rows.map((row) => String(row.client_id || '')).filter(Boolean))];
  const working = rows.find((row) => row.is_current === true)?.client_id ? String(rows.find((row) => row.is_current === true)!.client_id) : null;
  if (working) {
    if (wanted && wanted !== working) throw new Error('New records belong to the client you are working in. Switch client to add records elsewhere.');
    return working;
  }
  if (wanted) {
    if (members.includes(wanted)) return wanted;
    const admin = await supabase.schema('tenancy').rpc('is_tenant_admin');
    if (!admin.error && admin.data === true) return wanted;
    throw new Error('You cannot add records for that client.');
  }
  if (members.length === 1) return members[0];
  if (members.length === 0) throw new Error('Choose a client first.');
  throw new Error('Open the client you are working in before creating a record.');
}

async function checkViewFilter(supabase: SupabaseClient, domainCode: string, filterId: string | null | undefined) {
  if (!filterId) return null;
  const { data, error } = await supabase.from('population_filters').select('id, domain_code, filter_name').eq('id', filterId).maybeSingle();
  if (error) throw new Error(`Could not read the filter: ${error.message}`);
  if (!data) return 'That filter no longer exists.';
  if (data.domain_code && data.domain_code !== domainCode) return `That filter is for ${data.domain_code}, not ${domainCode}.`;
  return null;
}

function viewColumnsSummary(columns: any[]): string {
  return columns.map((column) => `${column.field}${column.source ? `@${column.source}` : ''}${column.aggregate ? ` (${column.aggregate})` : column.group ? ' (group)' : ''}`).join(', ');
}

function viewReview(args: Row, supabase: SupabaseClient): Promise<ChangeSummary> {
  return (async () => {
    const raw = parseObject(args.input, 'input');
    const { value, errors } = normalizeEntityView(raw);
    assertNoErrors(errors, 'The view is not valid');
    const filterProblem = await checkViewFilter(supabase, value.domainCode, value.filterId);
    if (filterProblem) throw new Error(filterProblem);
    let filterName = 'None';
    if (value.filterId) {
      const { data } = await supabase.from('population_filters').select('filter_name').eq('id', value.filterId).maybeSingle();
      filterName = data?.filter_name ? String(data.filter_name) : value.filterId;
    }
    const facts = [
      { label: 'Entity type', value: value.domainCode },
      { label: 'Table type', value: isSummaryView({ columns: value.columns }) ? 'Summary (group by / totals)' : 'Records' },
      { label: 'Columns', value: viewColumnsSummary(value.columns) || 'None' },
      { label: 'Related records', value: value.lookups.map((lookup) => `${lookup.alias} (${lookup.domainCode || lookup.relationshipCode || lookup.direction})`).join(', ') || 'None' },
      { label: 'Filter', value: filterName },
      ...(value.rowGroup.length ? [{ label: 'Row grouping', value: value.rowGroup.join(', ') }] : []),
      ...(value.facets.length ? [{ label: 'Filter tree fields', value: value.facets.map((facet) => facet.field).join(', ') }] : []),
      ...(value.kpis.length ? [{ label: 'KPI cards', value: value.kpis.map((kpi) => kpi.label).join(', ') }] : []),
      ...(value.highlights.length ? [{ label: 'Highlights', value: `${value.highlights.length} rule(s)` }] : []),
      ...(value.detail.length ? [{ label: 'Row detail sections', value: value.detail.map((section) => section.title).join(', ') }] : []),
    ];
    return {
      title: `${args.id ? 'Update' : 'Create'} view "${value.viewName}"`,
      items: [{ heading: value.viewName, facts }],
      ...(value.description ? { warnings: [value.description] } : {}),
    };
  })();
}

async function findView(supabase: SupabaseClient, args: Row): Promise<Row | null> {
  if (typeof args.id === 'string' && args.id.trim()) {
    const { data, error } = await supabase.from('entity_views').select('*').eq('id', args.id.trim()).maybeSingle();
    if (error) throw new Error(`Failed to fetch view: ${error.message}`);
    return data ? mapView(data) : null;
  }
  const domainCode = typeof args.domainCode === 'string' ? args.domainCode.trim().toUpperCase() : '';
  const viewName = typeof args.viewName === 'string' ? args.viewName.trim() : '';
  if (!domainCode || !viewName) return null;
  const { data, error } = await supabase.from('entity_views').select('*').eq('domain_code', domainCode);
  if (error) throw new Error(`Failed to fetch views: ${error.message}`);
  const match = (data || []).find((row: Row) => String(row.view_name || '').toLowerCase() === viewName.toLowerCase());
  return match ? mapView(match) : null;
}

async function findFilter(supabase: SupabaseClient, args: Row): Promise<Row | null> {
  if (typeof args.id === 'string' && args.id.trim()) {
    const { data, error } = await supabase.from('population_filters').select('*').eq('id', args.id.trim()).maybeSingle();
    if (error) throw new Error(`Failed to fetch filter: ${error.message}`);
    return data ? mapFilter(data) : null;
  }
  const code = typeof args.populationCode === 'string' ? args.populationCode.trim().toUpperCase() : '';
  if (code) {
    const { data, error } = await supabase.from('population_filters').select('*').eq('population_code', code).maybeSingle();
    if (error) throw new Error(`Failed to fetch population: ${error.message}`);
    return data ? mapFilter(data) : null;
  }
  const domainCode = typeof args.domainCode === 'string' ? args.domainCode.trim().toUpperCase() : '';
  const filterName = typeof args.filterName === 'string' ? args.filterName.trim() : '';
  if (!domainCode || !filterName) return null;
  const { data, error } = await supabase.from('population_filters').select('*').eq('domain_code', domainCode);
  if (error) throw new Error(`Failed to fetch filters: ${error.message}`);
  const match = (data || []).find((row: Row) => String(row.filter_name || '').toLowerCase() === filterName.toLowerCase());
  return match ? mapFilter(match) : null;
}

async function scopePopulationErrors(
  supabase: SupabaseClient,
  value: ReturnType<typeof normalizeViewScopeInput>['value'],
  existing: Map<string, string>,
): Promise<Errors> {
  const errors: Errors = [];
  const ids = [...new Set(value.populations.map((population) => population.filterId))];
  if (!ids.length) return errors;
  const { data, error } = await supabase
    .from('population_filters')
    .select('id, client_id, domain_code, filter_name, certified_at')
    .in('id', ids);
  if (error) throw new Error(`Could not read the populations: ${error.message}`);
  const rows = new Map(((data || []) as Row[]).map((row) => [String(row.id), row]));
  for (const population of value.populations) {
    const row = rows.get(population.filterId);
    if (!row) {
      errors.push({ field: 'populations', message: `The population for ${population.domainCode} was not found.` });
      continue;
    }
    if (row.client_id !== value.clientId) {
      errors.push({ field: 'populations', message: `The population "${row.filter_name}" belongs to another client.` });
      continue;
    }
    if (row.domain_code !== population.domainCode) {
      errors.push({ field: 'populations', message: `The population "${row.filter_name}" is for ${row.domain_code}, not ${population.domainCode}.` });
      continue;
    }
    const unchanged = existing.get(population.domainCode) === population.filterId;
    if (!row.certified_at && !unchanged) {
      errors.push({ field: 'populations', message: `Only a certified population can join a view scope. Certify "${row.filter_name}" first.` });
    }
  }
  return errors;
}

async function currentScopePopulations(supabase: SupabaseClient, id?: unknown): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (typeof id !== 'string' || !id.trim()) return map;
  const { data, error } = await supabase.from('view_scope_populations').select('domain_code, filter_id').eq('scope_id', id.trim());
  if (error) throw new Error(`Could not read the scope's populations: ${error.message}`);
  for (const row of (data || []) as Row[]) map.set(String(row.domain_code), String(row.filter_id));
  return map;
}

const viewInputHelp =
  'JSON string or object: { domainCode, viewName, description?, columns, lookups?, sort?, filterId?, facets?, kpis?, highlights?, detail?, rowGroup?, displayOrder?, clientId? }. '
  + 'columns is a required list of { field, source?, label?, pinned?, group?, aggregate?, when?, set?, section? }; a field is an attribute code of the entity type or "<lookupAlias>.<CODE>" and source names a source code. '
  + 'lookups is a list of { alias, direction: UP|DOWN, relationshipCode?, domainCode?, from?, label? }. '
  + 'Conditions in when/where are { field, operator: equals|not_equals|gt|gte|lt|lte|in|not_in|contains|starts_with|is_null|is_not_null, value? }. '
  + 'A column with group:true or aggregate (sum|avg|weighted_avg|min|max|count|count_distinct) makes a summary view. '
  + 'call get_template_metadata, get_relationship_types and get_entity_view / get_app_guide first so no field, lookup or shape is invented.';

const filterInputHelp =
  'JSON string or object: { domainCode, filterName, populationCode?, description?, conditions, clientId? }. '
  + 'conditions is a non-empty list of condition rows in the form the rule builder saves: { conditionGroup?, conditionOrder?, attributeCode, operator, value?, attributeDimension?, compareAttributeCode?, compareDimension?, logicOperator? }. '
  + 'Use operator equals, not_equals, gt, gte, lt, lte, in, not_in, is_null, is_not_null or contains; value for in/not_in is a JSON array string. A populationCode is UPPER_SNAKE and unique in the client.';

const scopeInputHelp =
  'JSON string or object: { clientId, scopeCode, scopeName, description?, displayOrder?, isActive?, populations }. '
  + 'scopeCode is UPPER_SNAKE. populations is a non-empty list of { domainCode, filterId } with one certified population per entity type. '
  + 'Call list_population_filters and certify_population_filter first when a population is not certified.';

const listEntityViews: ToolDefinition = {
  name: 'list_entity_views',
  description:
    'List saved views, optionally for one entity type (domainCode, from list_domain_types), in display order. Each result is the full saved definition: columns, lookups, sort, filterId, facets, KPIs, highlights, detail sections and rowGroup. Call this before designing or saving a view so you extend or copy an existing one instead of duplicating it.',
  category: 'reporting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      domainCode: { type: 'string', description: 'Only views of this entity type, such as POSITION.' },
    },
  },
  execute: async (args, supabase) => {
    let query = supabase.from('entity_views').select('*');
    if (typeof args.domainCode === 'string' && args.domainCode.trim()) query = query.eq('domain_code', args.domainCode.trim().toUpperCase());
    const { data, error } = await query.order('display_order', { ascending: true }).order('view_name', { ascending: true });
    if (error) throw new Error(`Failed to fetch views: ${error.message}`);
    return { views: (data || []).map(mapView), count: (data || []).length };
  },
};

const getEntityView: ToolDefinition = {
  name: 'get_entity_view',
  description:
    'One saved view by id, or by domainCode and viewName (case-insensitive). Returns its full definition, including columns, lookups, filter, facets, KPIs, highlights, row detail and rowGroup. Use it to copy or change a view; call validate_entity_view and preview_entity_view before save_entity_view.',
  category: 'reporting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The view id, from list_entity_views.' },
      domainCode: { type: 'string', description: 'Entity type, when finding by name.' },
      viewName: { type: 'string', description: 'View name, case-insensitive, with domainCode.' },
    },
  },
  execute: async (args, supabase) => {
    const view = await findView(supabase, args);
    if (!view) return { found: false, note: 'No view with that id or name was found. Call list_entity_views to see the saved views.' };
    return { found: true, view };
  },
};

const validateEntityView: ToolDefinition = {
  name: 'validate_entity_view',
  description:
    `Check a view definition without saving it. Returns valid, the normalized definition (if valid) and any validation errors. ${viewInputHelp}`,
  category: 'reporting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      input: { type: 'string', description: viewInputHelp },
    },
    required: ['input'],
  },
  execute: async (args, supabase) => {
    let raw: Row;
    try {
      raw = parseObject(args.input, 'input');
    } catch (error: any) {
      return { valid: false, normalized: null, errors: [{ field: 'input', message: error.message, code: 'VALIDATION_ERROR' }] };
    }
    const { value, errors } = normalizeEntityView(raw);
    if (!errors.length) {
      const filterProblem = await checkViewFilter(supabase, value.domainCode, value.filterId);
      if (filterProblem) errors.push({ field: 'filterId', message: filterProblem, code: 'VALIDATION_ERROR' });
    }
    return { valid: errors.length === 0, normalized: errors.length ? null : value, errors };
  },
};

const previewEntityView: ToolDefinition = {
  name: 'preview_entity_view',
  description:
    'Run a draft view (input) or a saved view (id) through the same grid the Views page uses, without saving it. Returns the grid mode, column metadata, rows (limited to limit, default 20), totals/matched and groupBy. It reads only records the caller may read and applies the caller\'s view scope, as the page does. Use this after validate_entity_view and before presenting or saving; fix errors or empty results first.',
  category: 'reporting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      input: { type: 'string', description: viewInputHelp },
      id: { type: 'string', description: 'A saved view id, instead of input.' },
      asOfDate: { type: 'string', description: 'As Of date YYYY-MM-DD. Defaults to today.' },
      knowledgeDate: { type: 'string', description: 'Knowledge date, a day or ISO timestamp. Defaults to now.' },
      limit: { type: 'number', description: 'Most rows to return, 1 to 100. Default 20.' },
    },
  },
  execute: async (args, supabase) => {
    let raw: Row;
    if (typeof args.id === 'string' && args.id.trim()) {
      const existing = await findView(supabase, { id: args.id });
      if (!existing) return { valid: false, error: 'The view was not found.' };
      const { id: _id, clientId: _clientId, createdAt: _createdAt, updatedAt: _updatedAt, displayOrder: _displayOrder, ...draft } = existing;
      raw = draft;
    } else {
      try {
        raw = parseObject(args.input, 'input');
      } catch (error: any) {
        return { valid: false, errors: [{ field: 'input', message: error.message, code: 'VALIDATION_ERROR' }] };
      }
    }
    const { value, errors } = normalizeEntityView(raw);
    if (errors.length) return { valid: false, errors };
    let conditions: Array<Record<string, any>> = [];
    if (value.filterId) {
      const { data, error } = await supabase.from('population_filters').select('id, domain_code, filter_name, conditions').eq('id', value.filterId).maybeSingle();
      if (error) return { valid: false, error: `Could not read the filter: ${error.message}` };
      if (!data) return { valid: false, error: 'The saved filter this view opens with no longer exists.' };
      if (data.domain_code !== value.domainCode) return { valid: false, error: `That filter is for ${data.domain_code}, not ${value.domainCode}.` };
      conditions = Array.isArray(data.conditions) ? data.conditions : [];
    }
    const limit = Math.min(Math.max(Math.trunc(Number(args.limit) || 20), 1), 100);
    const asOfDate = typeof args.asOfDate === 'string' && args.asOfDate.trim() ? args.asOfDate.trim().slice(0, 10) : null;
    const knowledgeDate = typeof args.knowledgeDate === 'string' && args.knowledgeDate.trim() ? args.knowledgeDate.trim() : null;
    const request: any = viewGridRequest(value as any, { asOfDate, knowledgeDate }, limit, conditions);
    const context = {
      supabase,
      user: { id: 'assistant-tool', email: '', role: 'readonly' },
    } as unknown as Context;
    const narrowing = gridScopeNarrowing(await viewScopeFilter(context, value.domainCode));
    if (narrowing.alsoPopulation) request.alsoPopulations = [...(request.alsoPopulations || []), narrowing.alsoPopulation];
    if (narrowing.keyFilter) request.keyFilters = [...(request.keyFilters || []), narrowing.keyFilter];
    try {
      const grid = await runGrid(supabase, request);
      const rows = (grid.rows || []).slice(0, limit);
      return {
        valid: true,
        view: value,
        grid: {
          mode: grid.mode,
          total: grid.total,
          matched: grid.matched,
          columns: grid.columns,
          groupBy: grid.groupBy,
          summary: grid.summary ?? null,
          asOfDate: grid.asOfDate ?? asOfDate,
          knowledgeDate: grid.knowledgeDate ?? knowledgeDate,
          rowCount: rows.length,
          truncated: grid.total > rows.length,
          rows,
        },
      };
    } catch (error: any) {
      return { valid: true, view: value, error: error?.message || String(error) };
    }
  },
};

const saveEntityView: ToolDefinition = {
  name: 'save_entity_view',
  description:
    `Create a saved view, or update one when id is given, so it appears in the Views tree and its entity type page. Validates the definition first and waits for the user's confirmation before writing. Do not invent attribute or relationship codes: use get_template_metadata / get_relationship_types / get_entity_view. ${viewInputHelp}`,
  category: 'reporting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The saved view id to update; leave out to create a new view.' },
      input: { type: 'string', description: viewInputHelp },
    },
    required: ['input'],
  },
  review: viewReview,
  execute: async (args, supabase) => {
    const raw = parseObject(args.input, 'input');
    const { value, errors } = normalizeEntityView(raw);
    assertNoErrors(errors, 'The view is not valid');
    const filterProblem = await checkViewFilter(supabase, value.domainCode, value.filterId);
    if (filterProblem) throw new Error(filterProblem);
    const row = {
      domain_code: value.domainCode,
      view_name: value.viewName,
      description: value.description ?? null,
      columns: value.columns,
      lookups: value.lookups,
      sort: value.sort,
      filter_id: value.filterId ?? null,
      facets: value.facets,
      kpis: value.kpis,
      highlights: value.highlights,
      detail: value.detail,
      row_group: value.rowGroup,
      ...(value.displayOrder != null ? { display_order: value.displayOrder } : {}),
    };
    if (typeof args.id === 'string' && args.id.trim()) {
      const { data, error } = await supabase
        .from('entity_views')
        .update({ ...row, updated_at: new Date().toISOString() })
        .eq('id', args.id.trim())
        .select()
        .maybeSingle();
      if (error) throw new Error(viewFriendly(error.message));
      if (!data) throw new Error('That view was not found.');
      return { saved: true, action: 'updated', view: mapView(data) };
    }
    const clientId = await resolveClientId(supabase, raw.clientId ?? args.clientId);
    const { data, error } = await supabase
      .from('entity_views')
      .insert({ ...row, client_id: clientId })
      .select()
      .single();
    if (error) throw new Error(viewFriendly(error.message));
    return { saved: true, action: 'created', view: mapView(data) };
  },
};

const deleteEntityView: ToolDefinition = {
  name: 'delete_entity_view',
  description: 'Delete a saved view by id. The view disappears from the Views tree and its entity type page. Only call after the user asks to remove it; waits for confirmation.',
  category: 'reporting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The view id, from list_entity_views.' } },
    required: ['id'],
  },
  review: async (args, supabase) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('Give the view id.');
    const existing = await findView(supabase, { id });
    if (!existing) throw new Error('That view was not found.');
    return {
      title: `Delete view "${existing.viewName}"`,
      items: [{ heading: existing.viewName, facts: [{ label: 'Entity type', value: existing.domainCode }, { label: 'Columns', value: String(existing.columns.length) }] }],
      warnings: ['Deleting a view removes it for everyone in the client.'],
    };
  },
  execute: async (args, supabase) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('Give the view id.');
    const { data, error } = await supabase.from('entity_views').delete().eq('id', id).select('id');
    if (error) throw new Error(viewFriendly(error.message));
    if (!data?.length) throw new Error('That view was not found.');
    return { deleted: true, id };
  },
};

const listPopulationFilters: ToolDefinition = {
  name: 'list_population_filters',
  description:
    'List saved population filters (the conditions a view or view scope narrows records by), including drafts that are not certified yet. Each result has its id, name, populationCode, description, certification state, conditions and a plain-words definition. Filter by domainCode, populationCode, or certifiedOnly. Use list_populations for certified populations in the assistant\'s query format.',
  category: 'reporting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      domainCode: { type: 'string', description: 'Only filters of this entity type.' },
      populationCode: { type: 'string', description: 'Only the filter with this population code.' },
      certifiedOnly: { type: 'boolean', description: 'Only certified populations.' },
    },
  },
  execute: async (args, supabase) => {
    let query = supabase.from('population_filters').select('*');
    if (typeof args.domainCode === 'string' && args.domainCode.trim()) query = query.eq('domain_code', args.domainCode.trim().toUpperCase());
    if (typeof args.populationCode === 'string' && args.populationCode.trim()) query = query.eq('population_code', args.populationCode.trim().toUpperCase());
    if (args.certifiedOnly === true) query = query.not('certified_at', 'is', null);
    const { data, error } = await query.order('domain_code', { ascending: true }).order('filter_name', { ascending: true });
    if (error) throw new Error(`Failed to fetch filters: ${error.message}`);
    return { filters: (data || []).map(mapFilter), count: (data || []).length };
  },
};

const getPopulationFilter: ToolDefinition = {
  name: 'get_population_filter',
  description:
    'One saved population filter by id, populationCode, or domainCode + filterName. Returns its conditions in the stored form, a plain-words definition, certification state, and the views and view scopes that use it. Call before changing or deleting a filter, and before certifying it.',
  category: 'reporting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The filter id.' },
      populationCode: { type: 'string', description: 'The UPPER_SNAKE population code.' },
      domainCode: { type: 'string', description: 'Entity type, with filterName.' },
      filterName: { type: 'string', description: 'Filter name, case-insensitive, with domainCode.' },
    },
  },
  execute: async (args, supabase) => {
    const filter = await findFilter(supabase, args);
    if (!filter) return { found: false, note: 'No population filter with that id, code or name was found. Call list_population_filters.' };
    return { found: true, filter, uses: await filterUses(supabase, filter.id) };
  },
};

const savePopulationFilter: ToolDefinition = {
  name: 'save_population_filter',
  description:
    `Create or update a saved population filter (when id is given). The conditions narrow which records a view or view scope reads; the database matches them, so do not evaluate them yourself. Editing a certified filter withdraws its certification. Waits for the user's confirmation before writing. ${filterInputHelp}`,
  category: 'reporting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The filter id to update; leave out to create a new filter.' },
      input: { type: 'string', description: filterInputHelp },
    },
    required: ['input'],
  },
  review: async (args, supabase) => {
    const raw = parseObject(args.input, 'input');
    const { value, errors } = normalizePopulationFilter(raw);
    assertNoErrors(errors, 'The filter is not valid');
    const facts = [
      { label: 'Entity type', value: value.domainCode },
      { label: 'Name', value: value.filterName },
      { label: 'Population code', value: value.populationCode || 'None' },
      { label: 'Description', value: value.description || 'None' },
      { label: 'Conditions', value: describeConditions(value.conditions) },
    ];
    const warnings: string[] = [];
    if (typeof args.id === 'string' && args.id.trim()) {
      const { data } = await supabase.from('population_filters').select('certified_at, conditions, domain_code, population_code').eq('id', args.id.trim()).maybeSingle();
      if (!data) throw new Error('That filter was not found.');
      if (data?.certified_at) warnings.push('This population is certified. Changing its entity type, code or conditions withdraws its certification.');
    }
    return { title: `${args.id ? 'Update' : 'Create'} population filter "${value.filterName}"`, items: [{ heading: value.filterName, facts }], ...(warnings.length ? { warnings } : {}) };
  },
  execute: async (args, supabase) => {
    const raw = parseObject(args.input, 'input');
    const { value, errors } = normalizePopulationFilter(raw);
    assertNoErrors(errors, 'The filter is not valid');
    const row = {
      domain_code: value.domainCode,
      filter_name: value.filterName,
      population_code: value.populationCode ?? null,
      description: value.description ?? null,
      conditions: value.conditions,
    };
    if (typeof args.id === 'string' && args.id.trim()) {
      const { data, error } = await supabase
        .from('population_filters')
        .update({ ...row, updated_at: new Date().toISOString() })
        .eq('id', args.id.trim())
        .select()
        .maybeSingle();
      if (error) throw new Error(viewFriendly(error.message));
      if (!data) throw new Error('That filter was not found.');
      return { saved: true, action: 'updated', filter: mapFilter(data) };
    }
    const clientId = await resolveClientId(supabase, raw.clientId ?? args.clientId);
    const { data, error } = await supabase
      .from('population_filters')
      .insert({ ...row, client_id: clientId })
      .select()
      .single();
    if (error) throw new Error(viewFriendly(error.message));
    return { saved: true, action: 'created', filter: mapFilter(data) };
  },
};

const deletePopulationFilter: ToolDefinition = {
  name: 'delete_population_filter',
  description: 'Delete a saved population filter by id. Views that opened with it stop filtered; a view scope using it refuses the delete until it is removed from the scope. Check get_population_filter uses first; waits for confirmation.',
  category: 'reporting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The filter id.' } },
    required: ['id'],
  },
  review: async (args, supabase) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('Give the filter id.');
    const existing = await findFilter(supabase, { id });
    if (!existing) throw new Error('That filter was not found.');
    const uses = await filterUses(supabase, id);
    const warnings: string[] = [];
    if (uses.views.length) warnings.push(`${uses.views.length} view(s) use this filter and will open unfiltered: ${uses.views.map((view) => view.viewName).join(', ')}.`);
    if (uses.scopes.length) warnings.push(`${uses.scopes.length} view scope(s) use this filter: ${uses.scopes.map((scope) => scope.scopeName).join(', ')}. The delete is refused until it is taken out of them.`);
    return {
      title: `Delete population filter "${existing.filterName}"`,
      items: [{ heading: existing.filterName, facts: [{ label: 'Entity type', value: existing.domainCode }, { label: 'Definition', value: existing.definition }] }],
      ...(warnings.length ? { warnings } : {}),
    };
  },
  execute: async (args, supabase) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('Give the filter id.');
    const { data, error } = await supabase.from('population_filters').delete().eq('id', id).select('id');
    if (error) throw new Error(viewFriendly(error.message));
    if (!data?.length) throw new Error('That filter was not found.');
    return { deleted: true, id };
  },
};

const certifyPopulationFilter: ToolDefinition = {
  name: 'certify_population_filter',
  description:
    'Certify a population filter so an agent and a view scope can rely on its populationCode and definition. Platform tenant admins only; the database stamps who and when. The filter needs a populationCode and a non-blank description first (save_population_filter). Waits for confirmation.',
  category: 'reporting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The filter id.' },
      note: { type: 'string', description: 'Reviewer note kept with the certification.' },
    },
    required: ['id'],
  },
  review: async (args, supabase) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('Give the filter id.');
    const existing = await findFilter(supabase, { id });
    if (!existing) throw new Error('That filter was not found.');
    if (!existing.populationCode || !existing.description) throw new Error('Save the filter with a populationCode and a description before certifying it.');
    if (existing.certifiedAt) throw new Error('That population is already certified.');
    return {
      title: `Certify population "${existing.filterName}"`,
      items: [{ heading: existing.filterName, facts: [{ label: 'Entity type', value: existing.domainCode }, { label: 'Code', value: existing.populationCode }, { label: 'Definition', value: existing.definition }, { label: 'Note', value: String(args.note || '').trim() || 'None' }] }],
    };
  },
  execute: async (args, supabase) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('Give the filter id.');
    const { data, error } = await supabase
      .from('population_filters')
      .update({ certified_at: new Date().toISOString(), certification_note: typeof args.note === 'string' ? args.note.trim() || null : null })
      .eq('id', id)
      .select()
      .maybeSingle();
    if (error) throw new Error(scopeFriendly(error.message));
    if (!data) throw new Error('That filter was not found.');
    return { certified: true, filter: mapFilter(data) };
  },
};

const withdrawPopulationCertification: ToolDefinition = {
  name: 'withdraw_population_certification',
  description: 'Withdraw a population filter\'s certification. It stays saved as a draft, and any view scope using it stops narrowing that entity type until it is certified again. Platform tenant admins only; waits for confirmation.',
  category: 'reporting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The filter id.' } },
    required: ['id'],
  },
  review: async (args, supabase) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('Give the filter id.');
    const existing = await findFilter(supabase, { id });
    if (!existing) throw new Error('That filter was not found.');
    if (!existing.certifiedAt) throw new Error('That population is not certified.');
    const uses = await filterUses(supabase, id);
    const warnings = uses.scopes.length ? [`These view scopes will stop narrowing with it: ${uses.scopes.map((scope) => scope.scopeName).join(', ')}.`] : [];
    return {
      title: `Withdraw certification from "${existing.filterName}"`,
      items: [{ heading: existing.filterName, facts: [{ label: 'Entity type', value: existing.domainCode }, { label: 'Code', value: existing.populationCode || 'None' }] }],
      ...(warnings.length ? { warnings } : {}),
    };
  },
  execute: async (args, supabase) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('Give the filter id.');
    const { data, error } = await supabase.from('population_filters').update({ certified_at: null }).eq('id', id).select().maybeSingle();
    if (error) throw new Error(scopeFriendly(error.message));
    if (!data) throw new Error('That filter was not found.');
    return { certified: false, filter: mapFilter(data) };
  },
};

const listViewScopes: ToolDefinition = {
  name: 'list_view_scopes',
  description:
    'List the client\'s view scopes: named lenses over which records a person\'s lists show, each a set of certified populations by entity type. Filter by clientId or activeOnly. Call before creating, changing or assigning a scope.',
  category: 'reporting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      clientId: { type: 'string', description: 'Only scopes of this client.' },
      activeOnly: { type: 'boolean', description: 'Only active scopes.' },
    },
  },
  execute: async (args, supabase) => {
    const scopes = await loadScopes(supabase, {
      clientId: typeof args.clientId === 'string' && args.clientId.trim() ? args.clientId.trim() : null,
      activeOnly: args.activeOnly === true,
    });
    return { scopes, count: scopes.length };
  },
};

const getViewScope: ToolDefinition = {
  name: 'get_view_scope',
  description: 'One view scope by id or scopeCode, with its populations (domainCode, filterId, filter name, populationCode and whether each is certified).',
  category: 'reporting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The scope id.' },
      scopeCode: { type: 'string', description: 'The scope code, UPPER_SNAKE.' },
      clientId: { type: 'string', description: 'Client id, when a scope code could exist in more than one client.' },
    },
  },
  execute: async (args, supabase) => {
    const id = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : null;
    const code = typeof args.scopeCode === 'string' && args.scopeCode.trim() ? args.scopeCode.trim().toUpperCase() : null;
    if (!id && !code) return { found: false, note: 'Give a scope id or scopeCode. Call list_view_scopes first.' };
    const scopes = await loadScopes(supabase, {
      ids: id ? [id] : undefined,
      code: id ? null : code,
      clientId: typeof args.clientId === 'string' && args.clientId.trim() ? args.clientId.trim() : null,
    });
    if (!scopes.length) return { found: false, note: 'No view scope with that id or code was found.' };
    return { found: true, scope: scopes[0] };
  },
};

const saveViewScope: ToolDefinition = {
  name: 'save_view_scope',
  description:
    `Create or update a view scope (when id is given). Needs role.manage in the client or platform staff; the database checks. Every population must be certified and belong to its entity type; keep unchanged uncertified populations on a scope you are updating. Waits for confirmation. ${scopeInputHelp}`,
  category: 'reporting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The scope id to update; leave out to create a new scope.' },
      input: { type: 'string', description: scopeInputHelp },
    },
    required: ['input'],
  },
  review: async (args, supabase) => {
    const raw = parseObject(args.input, 'input');
    const { value, errors } = normalizeViewScopeInput(raw);
    assertNoErrors(errors, 'The view scope is not valid');
    const existing = await currentScopePopulations(supabase, args.id);
    const populationErrors = await scopePopulationErrors(supabase, value, existing);
    assertNoErrors(populationErrors, 'The view scope is not valid');
    const facts = [
      { label: 'Client', value: value.clientId },
      { label: 'Code', value: value.scopeCode },
      { label: 'Name', value: value.scopeName },
      { label: 'Description', value: value.description || 'None' },
      { label: 'Active', value: value.isActive ? 'Yes' : 'No' },
      { label: 'Populations', value: value.populations.map((population) => `${population.domainCode}: ${population.filterId}`).join(', ') },
    ];
    return { title: `${args.id ? 'Update' : 'Create'} view scope "${value.scopeName}"`, items: [{ heading: value.scopeName, facts }] };
  },
  execute: async (args, supabase) => {
    const raw = parseObject(args.input, 'input');
    const { value, errors } = normalizeViewScopeInput(raw);
    assertNoErrors(errors, 'The view scope is not valid');
    const existing = await currentScopePopulations(supabase, args.id);
    const populationErrors = await scopePopulationErrors(supabase, value, existing);
    assertNoErrors(populationErrors, 'The view scope is not valid');
    const row: Record<string, unknown> = {
      client_id: value.clientId,
      scope_code: value.scopeCode,
      scope_name: value.scopeName,
      description: value.description,
      is_active: value.isActive,
      ...(value.displayOrder != null ? { display_order: value.displayOrder } : {}),
    };
    let scopeId = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : null;
    if (scopeId) {
      const { data, error } = await supabase.from('view_scopes').update(row).eq('id', scopeId).select('id');
      if (error) throw new Error(scopeFriendly(error.message));
      if (!data?.length) throw new Error('The scope was not found, or you cannot change it.');
    } else {
      const { data, error } = await supabase.from('view_scopes').insert(row).select('id').single();
      if (error) throw new Error(scopeFriendly(error.message));
      scopeId = String(data.id);
    }
    const wanted = new Map(value.populations.map((population) => [population.domainCode, population.filterId]));
    const dropped = [...existing.keys()].filter((domainCode) => !wanted.has(domainCode));
    if (dropped.length) {
      const { error } = await supabase.from('view_scope_populations').delete().eq('scope_id', scopeId).in('domain_code', dropped);
      if (error) throw new Error(scopeFriendly(error.message));
    }
    const changed = value.populations.filter((population) => existing.get(population.domainCode) !== population.filterId);
    if (changed.length) {
      const { error } = await supabase.from('view_scope_populations').upsert(
        changed.map((population) => ({ scope_id: scopeId, domain_code: population.domainCode, filter_id: population.filterId, client_id: value.clientId })),
        { onConflict: 'scope_id,domain_code' },
      );
      if (error) throw new Error(scopeFriendly(error.message));
    }
    const [scope] = await loadScopes(supabase, { ids: [scopeId as string] });
    return { saved: true, scope: scope ?? null };
  },
};

const deleteViewScope: ToolDefinition = {
  name: 'delete_view_scope',
  description: 'Delete a view scope by id. People whose role default or favorite pointed at it stop being narrowed by it. Needs role.manage or platform staff; waits for confirmation.',
  category: 'reporting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The scope id.' } },
    required: ['id'],
  },
  review: async (args, supabase) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('Give the scope id.');
    const [scope] = await loadScopes(supabase, { ids: [id] });
    if (!scope) throw new Error('The scope was not found, or you cannot delete it.');
    return {
      title: `Delete view scope "${scope.scopeName}"`,
      items: [{ heading: scope.scopeName, facts: [{ label: 'Code', value: scope.scopeCode }, { label: 'Populations', value: scope.populations.map((population) => `${population.domainCode}: ${population.filterName || population.filterId}`).join(', ') || 'None' }] }],
      warnings: ['Anyone whose role default opens with this scope will see every record of a type it covered.'],
    };
  },
  execute: async (args, supabase) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new Error('Give the scope id.');
    const { data, error } = await supabase.from('view_scopes').delete().eq('id', id).select('id');
    if (error) throw new Error(scopeFriendly(error.message));
    if (!data?.length) throw new Error('The scope was not found, or you cannot delete it.');
    return { deleted: true, id };
  },
};

const listViewScopeRoleDefaults: ToolDefinition = {
  name: 'list_view_scope_role_defaults',
  description: 'List the view scopes each role opens with in a client. A role with a scopeId opens narrowed to that scope; no scopeId means every record; a role with no row adds nothing. Includes role code and name when readable.',
  category: 'reporting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: { clientId: { type: 'string', description: 'Client id; leave out for every client this session may see.' } },
  },
  execute: async (args, supabase) => {
    let query = supabase.from('view_scope_role_defaults').select('client_id, role_id, scope_id');
    if (typeof args.clientId === 'string' && args.clientId.trim()) query = query.eq('client_id', args.clientId.trim());
    const { data, error } = await query;
    if (error) throw new Error(`Failed to read role defaults: ${error.message}`);
    const rows = (data || []) as Row[];
    const roleIds = [...new Set(rows.map((row) => String(row.role_id)).filter(Boolean))];
    const roleNames = new Map<string, { roleCode: string | null; roleName: string | null }>();
    if (roleIds.length) {
      const roles = await supabase.schema('tenancy').from('roles').select('id, role_code, role_name').in('id', roleIds);
      for (const role of ((roles.data || []) as Row[])) {
        roleNames.set(String(role.id), { roleCode: role.role_code ?? null, roleName: role.role_name ?? null });
      }
    }
    return {
      defaults: rows.map((row) => ({
        clientId: row.client_id,
        roleId: row.role_id,
        roleCode: roleNames.get(String(row.role_id))?.roleCode ?? null,
        roleName: roleNames.get(String(row.role_id))?.roleName ?? null,
        scopeId: row.scope_id ?? null,
      })),
    };
  },
};

const setViewScopeRoleDefault: ToolDefinition = {
  name: 'set_view_scope_role_default',
  description:
    'Set the view scope a role opens with in a client, or clear it. Give scopeId to open with that scope; give everyRecord true to open with every record; give neither to remove the role default (the role adds nothing). Needs role.manage or platform staff; waits for confirmation.',
  category: 'reporting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      clientId: { type: 'string', description: 'The client id.' },
      roleId: { type: 'string', description: 'The role id, from the Roles page or list_view_scope_role_defaults.' },
      scopeId: { type: 'string', description: 'The view scope id the role opens with.' },
      everyRecord: { type: 'boolean', description: 'True to set the role to open with every record.' },
    },
    required: ['clientId', 'roleId'],
  },
  review: async (args, supabase) => {
    const clientId = typeof args.clientId === 'string' ? args.clientId.trim() : '';
    const roleId = typeof args.roleId === 'string' ? args.roleId.trim() : '';
    if (!clientId || !roleId) throw new Error('Give clientId and roleId.');
    const scopeId = typeof args.scopeId === 'string' && args.scopeId.trim() ? args.scopeId.trim() : null;
    let scopeName: string | null = null;
    if (scopeId) {
      const [scope] = await loadScopes(supabase, { ids: [scopeId] });
      if (!scope) throw new Error('That view scope was not found.');
      if (scope.clientId !== clientId) throw new Error('That view scope belongs to another client.');
      scopeName = scope.scopeName;
    }
    const action = scopeId ? `Open with scope "${scopeName}"` : args.everyRecord === true ? 'Open with every record' : 'Remove the role default';
    return {
      title: `Set view scope default for role ${roleId}`,
      items: [{ heading: `Client ${clientId}`, facts: [{ label: 'Role id', value: roleId }, { label: 'Default', value: action }] }],
    };
  },
  execute: async (args, supabase) => {
    const clientId = typeof args.clientId === 'string' ? args.clientId.trim() : '';
    const roleId = typeof args.roleId === 'string' ? args.roleId.trim() : '';
    if (!clientId || !roleId) throw new Error('Give clientId and roleId.');
    const scopeId = typeof args.scopeId === 'string' && args.scopeId.trim() ? args.scopeId.trim() : null;
    const result = scopeId || args.everyRecord === true
      ? await supabase.from('view_scope_role_defaults').upsert({ client_id: clientId, role_id: roleId, scope_id: scopeId }, { onConflict: 'client_id,role_id' }).select('role_id')
      : await supabase.from('view_scope_role_defaults').delete().eq('client_id', clientId).eq('role_id', roleId).select('role_id');
    if (result.error) throw new Error(scopeFriendly(result.error.message));
    if ((scopeId || args.everyRecord === true) && !result.data?.length) throw new Error('Only someone who manages this client\'s roles can set its defaults.');
    return { success: true, clientId, roleId, scopeId: scopeId ?? null, everyRecord: Boolean(scopeId ? false : args.everyRecord === true) };
  },
};

const getMyViewScope: ToolDefinition = {
  name: 'get_my_view_scope',
  description:
    'The view scope in force for the signed-in person in the client they work in: its source (PICK, FAVORITE, ROLE or NONE), whether every record shows, the favorite, the scopes in force with their entity types, and any uncertified population gaps. Use it to explain why lists are narrowed.',
  category: 'reporting',
  effect: 'read',
  inputSchema: { type: 'object', properties: {} },
  execute: async (_args, supabase) => {
    const { data, error } = await readCallerViewScope(supabase, null);
    if (error) throw new Error(`Could not read the view scope: ${(error as any)?.message || String(error)}`);
    const scope = parseCallerViewScope(data);
    return {
      clientId: scope.clientId,
      source: scope.source,
      everyRecord: scope.everyRecord,
      favorite: scope.favorite,
      inForce: scope.scopes.map((item) => ({
        id: item.id,
        scopeCode: item.scopeCode,
        scopeName: item.scopeName,
        system: item.system,
        domainCodes: item.populations.map((population) => population.domainCode),
        populations: item.populations.map((population) => ({
          domainCode: population.domainCode,
          filterName: population.filterName,
          populationCode: population.populationCode,
          certified: population.certified,
        })),
      })),
      gaps: scope.scopes.flatMap((item) => item.populations.filter((population) => !population.certified).map((population) => ({
        scopeName: item.scopeName,
        domainCode: population.domainCode,
        filterName: population.filterName,
      }))),
    };
  },
};

export function registerViewTools(registry: ToolRegistry): void {
  for (const tool of [
    listEntityViews,
    getEntityView,
    validateEntityView,
    previewEntityView,
    saveEntityView,
    deleteEntityView,
    listPopulationFilters,
    getPopulationFilter,
    savePopulationFilter,
    deletePopulationFilter,
    certifyPopulationFilter,
    withdrawPopulationCertification,
    listViewScopes,
    getViewScope,
    saveViewScope,
    deleteViewScope,
    listViewScopeRoleDefaults,
    setViewScopeRoleDefault,
    getMyViewScope,
  ]) {
    registry.registerTool(tool);
  }
}
