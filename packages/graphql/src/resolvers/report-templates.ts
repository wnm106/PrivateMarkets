/**
 * Report templates and runs (docs/REPORT_BUILDER.md). Reading, drafting and
 * publishing definitions, and listing runs and their files. These touch only the
 * database, so the Workers build serves them too; laying a report out and writing
 * its PDF happen in the app's /api/reports route (lib/report-service.ts).
 */
import type { Context } from '../context';
import { validateDefinition, type ReportDefinition } from '../lib/report-engine/definition';
import { starter } from '../lib/report-engine/starters';
import { callerClientId } from './jobs';

const TEMPLATE_COLUMNS = 'id, client_id, template_code, template_name, description, domain_code, exposed_domains, canvas, version, definition, draft, draft_updated_at, is_active, updated_at';
const RUN_COLUMNS = 'id, template_id, template_version, engine_version, entity_id, as_of_date, knowledge_at, status, page_count, figure_count, checks, problems, layout_events, file_path, file_bytes, error_message, created_at, created_by_label';

const err = (field: string, message: string, code = 'VALIDATION_ERROR') => ({ field, message, code });

async function designer(context: Context, clientId: string | null): Promise<boolean> {
  const { data } = await context.supabase.rpc('can_design_report', { p_client_id: clientId });
  return data === true;
}

async function mapTemplate(context: Context, r: any) {
  return {
    id: r.id,
    code: r.template_code,
    name: r.template_name,
    description: r.description,
    domainCode: r.domain_code,
    exposedDomains: r.exposed_domains ?? [],
    canvas: r.canvas,
    version: r.version,
    definition: r.definition,
    draft: r.draft ?? null,
    draftUpdatedAt: r.draft_updated_at ?? null,
    isActive: !!r.is_active,
    isShared: r.client_id == null,
    canDesign: await designer(context, r.client_id ?? null),
    updatedAt: r.updated_at,
  };
}

function mapRun(r: any) {
  return {
    id: r.id,
    templateId: r.template_id,
    templateVersion: r.template_version,
    engineVersion: r.engine_version,
    entityId: r.entity_id,
    asOfDate: r.as_of_date,
    knowledgeAt: r.knowledge_at,
    status: r.status,
    pageCount: r.page_count,
    figureCount: r.figure_count,
    checks: r.checks ?? [],
    problems: r.problems ?? [],
    hasFile: !!r.file_path,
    // The files a run kept: its PDF, and a deck's PowerPoint (layout_events.outputs).
    formats: r.file_path ? ['pdf', ...(/^The (PowerPoint|Excel) file could not be stored/.test(String(r.error_message ?? '')) ? [] : ((r.layout_events?.outputs ?? []) as Array<{ format: string }>).map((o) => o.format))] : [],
    fileBytes: r.file_bytes,
    errorMessage: r.error_message,
    createdAt: r.created_at,
    createdByLabel: r.created_by_label,
  };
}

async function readTemplate(context: Context, id: string) {
  const { data, error } = await context.supabase.from('report_templates').select(TEMPLATE_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw new Error(`Failed to read the report template: ${error.message}`);
  return data;
}

export const reportTemplateResolvers = {
  Query: {
    reportTemplates: async (_: unknown, args: { domainCode?: string | null; includeInactive?: boolean | null }, context: Context) => {
      let q = context.supabase.from('report_templates').select(TEMPLATE_COLUMNS).order('template_name');
      if (!args.includeInactive) q = q.eq('is_active', true);
      if (args.domainCode) q = q.or(`domain_code.eq.${args.domainCode},exposed_domains.cs.{${args.domainCode}}`);
      const { data, error } = await q;
      if (error) throw new Error(`Failed to list report templates: ${error.message}`);
      return Promise.all((data ?? []).map((r: any) => mapTemplate(context, r)));
    },
    reportTemplate: async (_: unknown, args: { id?: string | null; code?: string | null }, context: Context) => {
      let q = context.supabase.from('report_templates').select(TEMPLATE_COLUMNS);
      if (args.id) q = q.eq('id', args.id);
      else if (args.code) q = q.eq('template_code', args.code);
      else return null;
      const { data, error } = await q.limit(1);
      if (error) throw new Error(`Failed to read the report template: ${error.message}`);
      return data?.[0] ? mapTemplate(context, data[0]) : null;
    },
    reportRuns: async (_: unknown, args: { templateId?: string | null; entityId?: string | null; first?: number | null }, context: Context) => {
      let q = context.supabase.from('report_runs').select(RUN_COLUMNS).order('created_at', { ascending: false }).limit(Math.min(args.first ?? 25, 100));
      if (args.templateId) q = q.eq('template_id', args.templateId);
      if (args.entityId) q = q.eq('entity_id', args.entityId);
      const { data, error } = await q;
      if (error) throw new Error(`Failed to list report runs: ${error.message}`);
      return (data ?? []).map(mapRun);
    },
    reportRunFileUrl: async (_: unknown, args: { runId: string; format?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.from('report_runs').select('file_path, layout_events').eq('id', args.runId).maybeSingle();
      if (error) throw new Error(`Failed to read the run: ${error.message}`);
      if (!data?.file_path) return null;
      const format = args.format ?? 'pdf';
      // Other files sit beside the PDF, under the run's client: <client>/<run>.pptx.
      const output = format === 'pdf' ? null : ((data.layout_events as any)?.outputs ?? []).find((o: { format: string }) => o.format === format);
      if (format !== 'pdf' && !output?.file) return null;
      const path = format === 'pdf' ? String(data.file_path) : String(data.file_path).replace(/[^/]+$/, String(output.file));
      const signed = await context.supabase.storage.from('reports').createSignedUrl(path, 300);
      return signed.data?.signedUrl ?? null;
    },
  },
  Mutation: {
    /**
     * A new template for the caller's client, from a blank document or deck or a copy of a
     * shipped example. It starts as a draft over a first published version, so it can be
     * previewed at once and runs use it only once it is published again.
     */
    createReportTemplate: async (_: unknown, args: { input: { name: string; code: string; domainCode?: string | null; starter: string } }, context: Context) => {
      const { name, code } = args.input;
      const from = starter(args.input.starter);
      if (!from) return { template: null, errors: [err('starter', 'Choose what the template starts from.')] };
      const domainCode = from.domainCode ?? args.input.domainCode ?? '';
      if (!domainCode) return { template: null, errors: [err('domainCode', 'Choose the type of record the report is for.')] };
      const clientId = await callerClientId(context);
      if (!(await designer(context, clientId))) return { template: null, errors: [err('starter', 'Only report designers can make a template.', 'FORBIDDEN')] };
      const definition = from.make(code, name, domainCode);
      const problems = validateDefinition(definition);
      if (problems.length) return { template: null, errors: problems.map((p) => err(p.startsWith('code') ? 'code' : 'definition', p)) };
      const { data, error } = await context.supabase
        .from('report_templates')
        .insert({ client_id: clientId, template_code: code, template_name: name, description: definition.description ?? null, domain_code: domainCode, exposed_domains: definition.exposedDomains ?? [], canvas: definition.canvas, definition, version: 1 })
        .select(TEMPLATE_COLUMNS)
        .single();
      if (error) return { template: null, errors: [err('code', error.code === '23505' ? `A template called ${code} already exists.` : error.message, error.code === '23505' ? 'DUPLICATE' : 'DATABASE_ERROR')] };
      await context.supabase.from('report_template_versions').insert({ template_id: data.id, version: 1, definition, note: `Started from ${from.label.toLowerCase()}` });
      return { template: await mapTemplate(context, data), errors: [] };
    },
    saveReportDraft: async (_: unknown, args: { templateId: string; definition: ReportDefinition }, context: Context) => {
      const row = await readTemplate(context, args.templateId);
      if (!row) return { template: null, errors: [err('templateId', 'No such report template.', 'NOT_FOUND')] };
      if (!(await designer(context, row.client_id ?? null))) return { template: null, errors: [err('templateId', 'Only report designers can change a template.', 'FORBIDDEN')] };
      const problems = validateDefinition(args.definition);
      if (problems.length) return { template: null, errors: problems.map((p) => err('definition', p)) };
      const { data, error } = await context.supabase
        .from('report_templates')
        .update({ draft: args.definition, draft_updated_at: new Date().toISOString(), draft_updated_by: context.user?.id ?? null })
        .eq('id', args.templateId)
        .select(TEMPLATE_COLUMNS)
        .single();
      if (error) return { template: null, errors: [err('draft', error.message, 'DATABASE_ERROR')] };
      return { template: await mapTemplate(context, data), errors: [] };
    },
    discardReportDraft: async (_: unknown, args: { templateId: string }, context: Context) => {
      const row = await readTemplate(context, args.templateId);
      if (!row) return { template: null, errors: [err('templateId', 'No such report template.', 'NOT_FOUND')] };
      const { data, error } = await context.supabase
        .from('report_templates')
        .update({ draft: null, draft_updated_at: null, draft_updated_by: null })
        .eq('id', args.templateId)
        .select(TEMPLATE_COLUMNS)
        .single();
      if (error) return { template: null, errors: [err('draft', error.message, 'DATABASE_ERROR')] };
      return { template: await mapTemplate(context, data), errors: [] };
    },
    publishReportTemplate: async (_: unknown, args: { templateId: string; definition?: ReportDefinition | null; note?: string | null }, context: Context) => {
      const row = await readTemplate(context, args.templateId);
      if (!row) return { template: null, errors: [err('templateId', 'No such report template.', 'NOT_FOUND')] };
      const definition = args.definition ?? row.draft;
      if (!definition) return { template: null, errors: [err('definition', 'There is no draft to publish.')] };
      const problems = validateDefinition(definition);
      if (problems.length) return { template: null, errors: problems.map((p) => err('definition', p)) };
      if (definition.code !== row.template_code) return { template: null, errors: [err('definition', `The definition's code must stay ${row.template_code}.`)] };
      const { data, error } = await context.supabase.rpc('publish_report_template', { p_template_id: args.templateId, p_definition: definition, p_note: args.note ?? null });
      if (error) return { template: null, errors: [err('definition', error.message, error.code === '42501' ? 'FORBIDDEN' : 'DATABASE_ERROR')] };
      return { template: await mapTemplate(context, data), errors: [] };
    },
  },
};
