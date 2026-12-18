import { populationRows } from '../lib/condition-rows';
import { Context } from '../context';
import {
  runDataQueries, validateDataQueries, runGrid, bindFilters, resolveEntityId, GridRequest,
} from '../lib/data-query-engine';
import { validateNarrative } from '../lib/narrative-engine';
import { assertSchedulable, nextCronRun } from '../lib/cron';
import { callerClientId } from './jobs';
import { knowledgeInstant, overlayTemporalAttributes } from '../lib/temporal-attributes';
import { gridScopeNarrowing, viewScopeFilter } from '../lib/view-scope';
import { normalizeFacts } from '../lib/surface-composition/resolve';
import { applyRowParameters, factsFromAttributes, selectDashboardRule, type DashboardRuleRow } from '../lib/dashboard-resolve';

const err = (field: string, message: string, code = 'DATABASE_ERROR') => ({ field, message, code });

function mapDashboard(r: any) {
  return {
    id: r.id,
    dashboardCode: r.dashboard_code,
    dashboardName: r.dashboard_name,
    description: r.description,
    domainCode: r.domain_code,
    familyCode: r.family_code ?? null,
    applicabilityRules: r.applicability_rules ?? { logic: 'AND', conditions: [] },
    qualificationPriority: r.qualification_priority ?? 100,
    htmlTemplate: r.html_template ?? '',
    dataQueries: r.data_queries ?? [],
    parameters: r.parameters ?? [],
    isActive: r.is_active,
    metadata: r.metadata ?? {},
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapNarrative(r: any) {
  return {
    id: r.id,
    narrativeCode: r.narrative_code,
    narrativeName: r.narrative_name,
    description: r.description,
    domainCode: r.domain_code,
    instructions: r.instructions ?? '',
    dataQueries: r.data_queries ?? [],
    parameters: r.parameters ?? [],
    outputBlocks: r.output_blocks ?? [],
    sections: r.sections ?? [],
    persona: r.persona,
    audience: r.audience,
    rules: r.rules ?? [],
    exposedDomains: r.exposed_domains ?? [],
    allowExternalSearch: !!r.allow_external_search,
    model: r.model,
    isActive: r.is_active,
    metadata: r.metadata ?? {},
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapRun(r: any) {
  return {
    id: r.id,
    narrativeId: r.narrative_id,
    entityId: r.entity_id,
    parameters: r.parameters ?? {},
    blocks: r.blocks ?? [],
    status: r.status,
    errorMessage: r.error_message,
    model: r.model,
    createdAt: r.created_at,
    createdBy: r.created_by,
    asOfDate: r.as_of_date,
    sources: r.sources ?? [],
    verification: r.verification ?? {},
    plan: r.plan ?? [],
    origin: r.origin ?? 'APP',
    createdByLabel: r.created_by_label ?? null,
    publishedAt: r.published_at ?? null,
    publishedBy: r.published_by ?? null,
    publishedByLabel: r.published_by_label ?? null,
    publishedLabel: r.published_label ?? null,
    scheduleId: r.schedule_id ?? null,
    requestedBy: r.requested_by ?? null,
  };
}

/** A narrative schedule as narrative_schedules / narrative_schedule_save return it (camelCase already). */
function mapNarrativeSchedule(r: any) {
  return {
    id: r.id,
    narrativeId: r.narrativeId,
    entityId: r.entityId,
    asOf: r.asOf || 'today',
    cronExpression: r.cronExpression,
    timezone: r.timezone || 'UTC',
    isActive: r.isActive !== false,
    nextRunAt: r.nextRunAt ?? null,
    lastRunAt: r.lastRunAt ?? null,
    lastRunStatus: r.lastRunStatus ?? null,
    lastRunError: r.lastRunError ?? null,
    createdByLabel: r.createdByLabel ?? null,
    mine: r.mine === true,
    canChange: r.canChange === true,
  };
}

function mapRunSection(r: any) {
  return {
    id: r.id,
    runId: r.run_id,
    sectionKey: r.section_key,
    ord: r.ord,
    title: r.title,
    status: r.status,
    blocks: r.blocks ?? [],
    research: r.research ?? {},
    verification: r.verification ?? {},
    notes: r.notes ?? [],
    errorMessage: r.error_message,
    model: r.model,
    updatedAt: r.updated_at,
  };
}

/** Maps a camelCase input object to a snake_case row, only for keys that were provided. */
function toRow(input: Record<string, any>, map: Record<string, string>) {
  const row: Record<string, any> = {};
  for (const [k, col] of Object.entries(map)) {
    if (input[k] !== undefined) row[col] = input[k];
  }
  return row;
}

const DASHBOARD_COLUMNS = {
  dashboardCode: 'dashboard_code',
  dashboardName: 'dashboard_name',
  description: 'description',
  domainCode: 'domain_code',
  familyCode: 'family_code',
  applicabilityRules: 'applicability_rules',
  qualificationPriority: 'qualification_priority',
  htmlTemplate: 'html_template',
  dataQueries: 'data_queries',
  parameters: 'parameters',
  isActive: 'is_active',
  metadata: 'metadata',
};

const NARRATIVE_COLUMNS = {
  narrativeCode: 'narrative_code',
  narrativeName: 'narrative_name',
  description: 'description',
  domainCode: 'domain_code',
  instructions: 'instructions',
  dataQueries: 'data_queries',
  parameters: 'parameters',
  outputBlocks: 'output_blocks',
  sections: 'sections',
  persona: 'persona',
  audience: 'audience',
  rules: 'rules',
  exposedDomains: 'exposed_domains',
  allowExternalSearch: 'allow_external_search',
  model: 'model',
  isActive: 'is_active',
  metadata: 'metadata',
};

function validationErrors(input: any): Array<ReturnType<typeof err>> {
  const errors: Array<ReturnType<typeof err>> = [];
  if (input.dataQueries !== undefined) {
    errors.push(...validateDataQueries(input.dataQueries).map((m) => err('dataQueries', m, 'VALIDATION_ERROR')));
  }
  if (Array.isArray(input.sections) && input.sections.length) {
    errors.push(...validateNarrative({ ...input, sections: input.sections }).map((m) => err('sections', m, 'VALIDATION_ERROR')));
  }
  return errors;
}

export const reportingResolvers = {
  NarrativeRun: {
    sections: async (run: { id: string }, _args: unknown, { supabase }: Context) => {
      const { data, error } = await supabase
        .from('narrative_run_sections')
        .select('*')
        .eq('run_id', run.id)
        .order('ord', { ascending: true });
      if (error) throw new Error(`Failed to fetch run sections: ${error.message}`);
      return (data || []).map(mapRunSection);
    },
  },

  Query: {
    dashboards: async (_: any, args: { domainCode?: string; isActive?: boolean }, { supabase }: Context) => {
      let q = supabase.from('dashboard_templates').select('*').order('dashboard_name');
      if (args.domainCode) q = q.eq('domain_code', args.domainCode);
      if (args.isActive !== undefined) q = q.eq('is_active', args.isActive);
      const { data, error } = await q;
      if (error) throw new Error(`Failed to fetch dashboards: ${error.message}`);
      return (data || []).map(mapDashboard);
    },

    dashboard: async (_: any, args: { id?: string; dashboardCode?: string }, { supabase }: Context) => {
      let q = supabase.from('dashboard_templates').select('*').limit(1);
      if (args.id) q = q.eq('id', args.id);
      else if (args.dashboardCode) q = q.eq('dashboard_code', args.dashboardCode);
      else return null;
      const { data, error } = await q.maybeSingle();
      if (error) throw new Error(`Failed to fetch dashboard: ${error.message}`);
      return data ? mapDashboard(data) : null;
    },

    dashboardForEntity: async (
      _: any,
      args: { domainCode: string; entityId: string; family?: string | null; dashboardCode?: string | null; asOfDate?: string | null; knowledgeDate?: string | null },
      context: Context,
    ) => {
      const { supabase } = context;
      const [entityRead, dashboardsRead] = await Promise.all([
        supabase
          .from('entity_master')
          .select('entity_id, entity_code, entity_name, domain_code, template_id, attributes, parent_relationships, child_relationships')
          .eq('entity_id', args.entityId)
          .maybeSingle(),
        supabase.from('dashboard_templates').select('*').eq('domain_code', args.domainCode).eq('is_active', true),
      ]);
      if (entityRead.error) throw new Error(`Failed to load the record: ${entityRead.error.message}`);
      if (dashboardsRead.error) throw new Error(`Failed to fetch dashboards: ${dashboardsRead.error.message}`);
      const entity = entityRead.data as any;
      if (!entity) throw new Error('The record could not be found or is not accessible.');
      if (entity.domain_code !== args.domainCode) throw new Error(`The record is a ${entity.domain_code}, not a ${args.domainCode}.`);

      const timed = { id: String(entity.entity_id), attributes: (entity.attributes || {}) as Record<string, unknown> };
      let attributes: Record<string, string | number | boolean | null> = factsFromAttributes(entity.attributes);
      try {
        await overlayTemporalAttributes(supabase, [timed], args.asOfDate || null, args.knowledgeDate || null, entity.domain_code);
        attributes = factsFromAttributes(timed.attributes);
      } catch {
        // Fall back to the read projection's values when the temporal overlay is unavailable.
      }
      const relationships: string[] = [];
      for (const rel of [...(Array.isArray(entity.parent_relationships) ? entity.parent_relationships : []), ...(Array.isArray(entity.child_relationships) ? entity.child_relationships : [])]) {
        if (!rel || typeof rel !== 'object') continue;
        if (rel.relationship_code) relationships.push(String(rel.relationship_code));
        if (rel.relationship_type) relationships.push(String(rel.relationship_type));
      }
      const facts = { ...normalizeFacts({ attributes, relationships }).map };
      if (entity.entity_name) facts.ENTITY_NAME = String(entity.entity_name);

      let rows = (dashboardsRead.data || []) as any[];
      if (args.dashboardCode) rows = rows.filter((row) => row.dashboard_code === args.dashboardCode);
      else if (args.family) rows = rows.filter((row) => row.family_code === args.family);
      const chosen = selectDashboardRule(rows as DashboardRuleRow[], facts);
      if (!chosen.selected) {
        return { dashboard: null, ruleTrace: chosen.ruleTrace, candidates: chosen.candidates };
      }
      const parameters = applyRowParameters(chosen.selected.parameters ?? [], facts).parameters;
      return {
        dashboard: mapDashboard({ ...chosen.selected, parameters }),
        ruleTrace: chosen.ruleTrace,
        candidates: chosen.candidates,
      };
    },

    narratives: async (_: any, args: { domainCode?: string; isActive?: boolean }, { supabase }: Context) => {
      let q = supabase.from('narrative_templates').select('*').order('narrative_name');
      if (args.domainCode) {
        // Offered on its own entity type and on every type it is exposed to.
        const code = args.domainCode.replace(/[^A-Za-z0-9_]/g, '');
        q = q.or(`domain_code.eq.${code},exposed_domains.cs.{${code}}`);
      }
      if (args.isActive !== undefined) q = q.eq('is_active', args.isActive);
      const { data, error } = await q;
      if (error) throw new Error(`Failed to fetch narratives: ${error.message}`);
      return (data || []).map(mapNarrative);
    },

    narrative: async (_: any, args: { id?: string; narrativeCode?: string }, { supabase }: Context) => {
      let q = supabase.from('narrative_templates').select('*').limit(1);
      if (args.id) q = q.eq('id', args.id);
      else if (args.narrativeCode) q = q.eq('narrative_code', args.narrativeCode);
      else return null;
      const { data, error } = await q.maybeSingle();
      if (error) throw new Error(`Failed to fetch narrative: ${error.message}`);
      return data ? mapNarrative(data) : null;
    },

    narrativeRuns: async (_: any, args: { narrativeId: string; entityId?: string; first?: number; statuses?: string[] }, { supabase }: Context) => {
      // Runs that stopped reporting progress are closed so they are never offered as the latest report.
      // Best effort: a failure here must not hide the runs.
      await Promise.resolve(supabase.rpc('close_stale_narrative_runs', { p_minutes: 30 })).catch(() => undefined);
      let q = supabase
        .from('narrative_runs')
        .select('*')
        .eq('narrative_id', args.narrativeId)
        .order('created_at', { ascending: false })
        .limit(Math.min(args.first ?? 10, 50));
      if (args.entityId) q = q.eq('entity_id', args.entityId);
      if (args.statuses?.length) q = q.in('status', args.statuses);
      const { data, error } = await q;
      if (error) throw new Error(`Failed to fetch narrative runs: ${error.message}`);
      return (data || []).map(mapRun);
    },

    narrativeSchedules: async (_: any, args: { entityId: string }, { supabase }: Context) => {
      const { data, error } = await supabase.rpc('narrative_schedules', { p_entity_id: args.entityId });
      if (error) throw new Error(`Failed to fetch narrative schedules: ${error.message}`);
      return ((data as any[] | null) || []).map(mapNarrativeSchedule);
    },

    narrativeRun: async (_: any, args: { id: string }, { supabase }: Context) => {
      const { data, error } = await supabase.from('narrative_runs').select('*').eq('id', args.id).maybeSingle();
      if (error) throw new Error(`Failed to fetch narrative run: ${error.message}`);
      return data ? mapRun(data) : null;
    },

    runDataQueries: async (
      _: any,
      args: {
        queries: any; entityId?: string; entityCode?: string; params?: Record<string, any>;
        asOfDate?: string; knowledgeDate?: string;
      },
      { supabase }: Context
    ) => {
      const validation = validateDataQueries(args.queries);
      if (validation.length > 0) {
        return { anchor: null, results: {}, warnings: [], validationErrors: validation };
      }
      const response = await runDataQueries(supabase, args.queries, {
        entityId: args.entityId,
        entityCode: args.entityCode,
        params: args.params || {},
        asOfDate: args.asOfDate,
        knowledgeDate: args.knowledgeDate,
      });
      return { ...response, validationErrors: [] };
    },

    gridQuery: async (_: any, args: { input: any }, context: Context) => {
      const { supabase } = context;
      const i = args.input || {};
      if (i.start !== 'CONTEXT' && i.start !== 'DOMAIN') throw new Error('start must be CONTEXT or DOMAIN');
      let contextEntityId: string | null = null;
      if (i.start === 'CONTEXT') {
        contextEntityId = await resolveEntityId(supabase, i.entityId, i.entityCode);
        if (!contextEntityId) throw new Error('The context entity could not be found or is not accessible.');
      }
      const params = { ...(i.params || {}) };
      const asOf = i.asOfDate || params.asOfDate || null;
      const req: GridRequest = {
        start: i.start,
        domainCode: i.domainCode || null,
        contextEntityId,
        path: Array.isArray(i.path) ? i.path : [],
        includeAnchor: !!i.includeAnchor,
        lookups: Array.isArray(i.lookups) ? i.lookups : [],
        asOfDate: asOf ? String(asOf).slice(0, 10) : null,
        knowledgeDate: i.knowledgeDate ? knowledgeInstant(i.knowledgeDate) : null,
        // filters may carry "param" bindings (dashboard filter inputs) or literal values
        filters: bindFilters(Array.isArray(i.filters) ? i.filters : [], params),
        populationConditions: Array.isArray(i.populationConditions) ? populationRows(i.populationConditions) : [],
        alsoPopulations: Array.isArray(i.alsoPopulations)
          ? i.alsoPopulations.filter(Array.isArray).map((set: any[]) => populationRows(set))
          : [],
        keyFilters: Array.isArray(i.keyFilters) ? i.keyFilters : [],
        recordTotals: !!i.recordTotals,
        columns: i.columns || [],
        sort: Array.isArray(i.sort) ? i.sort : [],
        groupBy: i.groupBy || [],
        groupKeys: Array.isArray(i.groupKeys) ? i.groupKeys : [],
        metrics: Array.isArray(i.metrics) ? i.metrics : [],
        flat: !!i.flat,
        offset: Math.max(0, i.offset ?? 0),
        limit: i.limit ?? 50,
        export: !!i.export,
      };
      // A grid of one entity type's records is narrowed by the caller's view
      // scope: one more set a record must match, or the records My Follows
      // keeps as a key filter. A grid that starts at a record (its children)
      // is not (lib/view-scope.ts).
      if (i.start === 'DOMAIN' && !i.ignoreViewScope) {
        const { alsoPopulation, keyFilter } = gridScopeNarrowing(await viewScopeFilter(context, req.domainCode));
        if (alsoPopulation) req.alsoPopulations = [...(req.alsoPopulations || []), alsoPopulation];
        if (keyFilter) req.keyFilters = [...(req.keyFilters || []), keyFilter];
      }
      return runGrid(supabase, req);
    },
  },

  Mutation: {
    createDashboard: async (_: any, args: { input: any }, { supabase, user }: Context) => {
      const errors = validationErrors(args.input);
      if (errors.length) return { dashboard: null, errors };
      const row = toRow(args.input, DASHBOARD_COLUMNS);
      if (user?.id) row.created_by = user.id;
      const { data, error } = await supabase.from('dashboard_templates').insert(row).select().single();
      if (error) return { dashboard: null, errors: [err('general', error.message)] };
      return { dashboard: mapDashboard(data), errors: [] };
    },

    updateDashboard: async (_: any, args: { id: string; input: any }, { supabase }: Context) => {
      const errors = validationErrors(args.input);
      if (errors.length) return { dashboard: null, errors };
      const row = { ...toRow(args.input, DASHBOARD_COLUMNS), updated_at: new Date().toISOString() };
      const { data, error } = await supabase.from('dashboard_templates').update(row).eq('id', args.id).select().single();
      if (error) return { dashboard: null, errors: [err('general', error.message)] };
      return { dashboard: mapDashboard(data), errors: [] };
    },

    deleteDashboard: async (_: any, args: { id: string }, { supabase }: Context) => {
      const { error } = await supabase.from('dashboard_templates').delete().eq('id', args.id);
      if (error) return { success: false, errors: [err('general', error.message)] };
      return { success: true, errors: [] };
    },

    createNarrative: async (_: any, args: { input: any }, { supabase, user }: Context) => {
      const errors = validationErrors(args.input);
      if (errors.length) return { narrative: null, errors };
      const row = toRow(args.input, NARRATIVE_COLUMNS);
      if (user?.id) row.created_by = user.id;
      const { data, error } = await supabase.from('narrative_templates').insert(row).select().single();
      if (error) return { narrative: null, errors: [err('general', error.message)] };
      return { narrative: mapNarrative(data), errors: [] };
    },

    updateNarrative: async (_: any, args: { id: string; input: any }, { supabase }: Context) => {
      const errors = validationErrors(args.input);
      if (errors.length) return { narrative: null, errors };
      const row = { ...toRow(args.input, NARRATIVE_COLUMNS), updated_at: new Date().toISOString() };
      const { data, error } = await supabase.from('narrative_templates').update(row).eq('id', args.id).select().single();
      if (error) return { narrative: null, errors: [err('general', error.message)] };
      return { narrative: mapNarrative(data), errors: [] };
    },

    publishNarrativeRun: async (_: any, args: { id: string; label?: string }, { supabase }: Context) => {
      const { data, error } = await supabase.rpc('publish_narrative_run', { p_run_id: args.id, p_label: args.label ?? null });
      if (error) throw new Error(error.message);
      return mapRun(data);
    },

    saveNarrativeSchedule: async (_: any, args: { input: Record<string, any> }, context: Context) => {
      const input = args.input;
      const cron = String(input.cronExpression || '').trim();
      const timezone = String(input.timezone || 'UTC').trim() || 'UTC';
      try {
        assertSchedulable(cron, timezone);
      } catch (e) {
        const text = e instanceof Error ? e.message : 'The schedule is not valid.';
        return { schedule: null, errors: [err(/time zone/.test(text) ? 'timezone' : 'cronExpression', text, 'VALIDATION')] };
      }
      const asOf = String(input.asOf || 'today');
      if (!['today', 'month_end', 'quarter_end'].includes(asOf)) {
        return { schedule: null, errors: [err('asOf', 'The As Of date must be today, month_end or quarter_end.', 'VALIDATION')] };
      }
      try {
        // A new schedule belongs to the client the caller works in; an existing one keeps its own.
        const clientId = input.id ? null : await callerClientId(context);
        if (!input.id && !clientId) return { schedule: null, errors: [err('general', 'Choose a client before adding a schedule.', 'NO_CLIENT')] };
        const isActive = input.isActive !== false;
        const { data, error } = await context.supabase.rpc('narrative_schedule_save', {
          p_id: input.id || null,
          p_client_id: clientId,
          p_narrative_id: input.narrativeId,
          p_entity_id: input.entityId,
          p_cron_expression: cron,
          p_timezone: timezone,
          p_as_of: asOf,
          p_is_active: isActive,
          p_next_run_at: isActive ? nextCronRun(cron, new Date(), timezone)?.toISOString() || null : null,
        });
        if (error) return { schedule: null, errors: [err('general', error.message)] };
        return { schedule: mapNarrativeSchedule(data), errors: [] };
      } catch (e: any) {
        return { schedule: null, errors: [err('general', e?.message || 'The schedule could not be saved.')] };
      }
    },

    deleteNarrativeSchedule: async (_: any, args: { id: string }, { supabase }: Context) => {
      const { data, error } = await supabase.rpc('narrative_schedule_delete', { p_id: args.id });
      if (error) return { success: false, errors: [err('id', error.message, 'DELETE_FAILED')] };
      if (data !== true) return { success: false, errors: [err('id', 'Schedule was not found.', 'NOT_FOUND')] };
      return { success: true, errors: [] };
    },

    unpublishNarrativeRun: async (_: any, args: { id: string }, { supabase }: Context) => {
      const { data, error } = await supabase.rpc('unpublish_narrative_run', { p_run_id: args.id });
      if (error) throw new Error(error.message);
      return mapRun(data);
    },

    deleteNarrative: async (_: any, args: { id: string }, { supabase }: Context) => {
      const { error } = await supabase.from('narrative_templates').delete().eq('id', args.id);
      if (error) return { success: false, errors: [err('general', error.message)] };
      return { success: true, errors: [] };
    },
  },
};
