/**
 * Previewing and running report templates (docs/REPORT_BUILDER.md). Node only: it
 * measures text with the theme's font files and writes PDFs, so the app calls it
 * from a Next route, not from the GraphQL schema the Workers build also serves.
 *
 * Every read is the caller's (`supabase` is their client), so row security applies.
 */
import { createHash, randomUUID } from 'node:crypto';
import { bindReport, REPORT_ENGINE_VERSION, ReportAccessError } from './report-bind';
import { renderDocument, validateDefinition, HOUSE_THEME, TypeSetter, type Binding, type CheckResult, type LaidReport, type LayoutEvents, type ReportDefinition } from './report-engine';
import { houseFonts } from './report-engine/fonts-node';
import { writePdf } from './report-engine/pdf';

export { ReportAccessError };

let typesetter: TypeSetter | null = null;
const house = () => (typesetter ??= new TypeSetter(houseFonts()));

export interface TemplateRecord {
  id: string;
  clientId: string | null;
  code: string;
  name: string;
  description: string | null;
  domainCode: string;
  exposedDomains: string[];
  canvas: string;
  version: number;
  definition: ReportDefinition;
  draft: ReportDefinition | null;
  draftUpdatedAt: string | null;
  isActive: boolean;
  updatedAt: string | null;
}

export const TEMPLATE_COLUMNS = 'id, client_id, template_code, template_name, description, domain_code, exposed_domains, canvas, version, definition, draft, draft_updated_at, is_active, updated_at';

export function mapTemplate(r: any): TemplateRecord {
  return {
    id: r.id,
    clientId: r.client_id ?? null,
    code: r.template_code,
    name: r.template_name,
    description: r.description ?? null,
    domainCode: r.domain_code,
    exposedDomains: r.exposed_domains ?? [],
    canvas: r.canvas,
    version: r.version,
    definition: r.definition,
    draft: r.draft ?? null,
    draftUpdatedAt: r.draft_updated_at ?? null,
    isActive: !!r.is_active,
    updatedAt: r.updated_at ?? null,
  };
}

export async function loadTemplate(supabase: any, id: string): Promise<TemplateRecord> {
  const { data, error } = await supabase.from('report_templates').select(TEMPLATE_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw new Error(`The report template could not be read: ${error.message}`);
  if (!data) throw new ReportAccessError('No such report template, or you cannot read it.');
  return mapTemplate(data);
}

export async function canDesign(supabase: any, clientId: string | null): Promise<boolean> {
  const { data, error } = await supabase.rpc('can_design_report', { p_client_id: clientId });
  if (error) return false;
  return data === true;
}

export interface PreviewInput {
  templateId: string;
  entityId: string;
  asOfDate: string;
  knowledgeDate?: string | null;
  params?: Record<string, unknown>;
  /** Which definition to show: the published one (default), the saved draft, or an edit not yet saved. */
  use?: 'published' | 'draft' | 'edit';
  definition?: ReportDefinition;
}

export interface Preview {
  template: { id: string; code: string; name: string; version: number; domainCode: string; hasDraft: boolean; canDesign: boolean };
  using: 'published' | 'draft' | 'edit';
  definition: ReportDefinition;
  invalid: string[];
  subject: { id: string; code: string; name: string; domain: string } | null;
  dates: { asOfDate: string; knowledgeDate: string } | null;
  report: LaidReport | null;
  bindings: Record<string, Binding>;
  checks: CheckResult[];
  problems: string[];
  events: LayoutEvents | null;
  /** The report's headline figures (its KPI cards) and its opening sentences, as printed. */
  headline: Array<{ label: string; value: string }>;
  summary: string[];
  /** What the queries returned, by query: rows read and, for per-row queries, rows for how many parents. */
  queries: Array<{ key: string; label?: string; rows: number; per?: string; parents?: number }>;
  timings: { readMs: number; layoutMs: number; calls: number; rows: number };
}

export async function previewReport(supabase: any, input: PreviewInput): Promise<Preview> {
  const template = await loadTemplate(supabase, input.templateId);
  const designer = await canDesign(supabase, template.clientId);
  const using = input.use ?? 'published';
  if (using !== 'published' && !designer) throw new ReportAccessError('Only report designers can preview a draft or an unsaved edit.');
  const definition = using === 'edit' && input.definition ? input.definition : using === 'draft' && template.draft ? template.draft : template.definition;
  const head = {
    template: { id: template.id, code: template.code, name: template.name, version: template.version, domainCode: template.domainCode, hasDraft: !!template.draft, canDesign: designer },
    using,
    definition,
  };
  const invalid = validateDefinition(definition);
  if (invalid.length) {
    return { ...head, invalid, subject: null, dates: null, report: null, bindings: {}, checks: [], problems: [], events: null, headline: [], summary: [], queries: [], timings: { readMs: 0, layoutMs: 0, calls: 0, rows: 0 } };
  }
  const bound = await bindReport(supabase, definition, input.entityId, { asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate, params: input.params });
  const t0 = Date.now();
  const out = renderDocument(definition, bound.data, house(), HOUSE_THEME);
  const layoutMs = Date.now() - t0;
  return {
    ...head,
    invalid,
    subject: bound.data.subject,
    dates: bound.data.dates,
    report: out.report,
    bindings: out.bindings,
    checks: out.checks,
    problems: [...bound.problems, ...out.problems],
    events: out.events,
    headline: out.spec.blocks.flatMap((b) => (b.kind === 'kpis' ? b.items.map((i) => ({ label: i.label, value: i.value })) : [])),
    summary: out.spec.blocks.filter((b) => b.kind === 'paragraph' && b.tone !== 'note').slice(0, 3).map((b) => (b as { text: string }).text),
    queries: definition.queries.map((q) =>
      q.per
        ? { key: q.key, label: q.label, per: q.per, parents: Object.keys(bound.data.perRow?.[q.key] ?? {}).length, rows: Object.values(bound.data.perRow?.[q.key] ?? {}).reduce((s, r) => s + r.length, 0) }
        : { key: q.key, label: q.label, rows: bound.data.results[q.key]?.length ?? 0 },
    ),
    timings: { readMs: bound.reads.ms, layoutMs, calls: bound.reads.calls, rows: bound.reads.rows },
  };
}

export interface RunResult {
  runId: string;
  status: 'COMPLETED' | 'FAILED';
  pageCount: number;
  figureCount: number;
  checks: CheckResult[];
  filePath: string | null;
  error?: string;
}

const LEDGER_CHUNK = 500;

/** Run the published definition for one record: write the PDF, store it, and keep every figure it printed. */
export async function runReport(supabase: any, input: Omit<PreviewInput, 'use' | 'definition'>): Promise<RunResult> {
  const template = await loadTemplate(supabase, input.templateId);
  const definition = template.definition;
  const invalid = validateDefinition(definition);
  if (invalid.length) throw new Error(`The published template is not valid: ${invalid.join('; ')}`);
  const bound = await bindReport(supabase, definition, input.entityId, { asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate, params: input.params });
  const out = renderDocument(definition, bound.data, house(), HOUSE_THEME);
  const pdf = await writePdf(out.report, house().files, { title: `${definition.name}: ${bound.data.subject.name}`, subject: `As of ${bound.data.dates.asOfDate}` });
  const figures = Object.entries(out.bindings);

  const id = randomUUID();
  const { data: run, error } = await supabase
    .from('report_runs')
    .insert({
      id,
      template_id: template.id,
      template_version: template.version,
      engine_version: REPORT_ENGINE_VERSION,
      entity_id: bound.data.subject.id,
      as_of_date: bound.data.dates.asOfDate,
      knowledge_at: bound.data.dates.knowledgeDate,
      parameters: input.params ?? {},
      status: 'COMPLETED',
      page_count: out.report.pages.length,
      figure_count: figures.length,
      checks: out.checks,
      problems: [...bound.problems, ...out.problems],
      layout_events: out.events,
    })
    .select('id, client_id')
    .single();
  if (error) throw new Error(`The run could not be recorded: ${error.message}`);

  // The figure ledger, a chunk at a time.
  for (let i = 0; i < figures.length; i += LEDGER_CHUNK) {
    const rows = figures.slice(i, i + LEDGER_CHUNK).map(([key, b]) => ({
      run_id: id,
      binding_key: key,
      kind: b.kind,
      label: b.label,
      entity_id: b.kind === 'attr' ? b.entityId : null,
      attribute_code: b.kind === 'attr' ? b.attribute : null,
      value: b.value === undefined ? null : b.value,
      display: b.display,
      formula: b.kind === 'derived' ? b.formula : null,
      inputs: b.kind === 'derived' ? b.inputs : null,
    }));
    const { error: ledgerError } = await supabase.from('report_run_values').insert(rows);
    if (ledgerError) throw new Error(`The run's figures could not be recorded: ${ledgerError.message}`);
  }

  const filePath = `${run.client_id}/${id}.pdf`;
  const { error: uploadError } = await supabase.storage.from('reports').upload(filePath, pdf, { contentType: 'application/pdf', upsert: false });
  if (uploadError) {
    await supabase.from('report_runs').update({ status: 'FAILED', error_message: `The file could not be stored: ${uploadError.message}` }).eq('id', id);
    return { runId: id, status: 'FAILED', pageCount: out.report.pages.length, figureCount: figures.length, checks: out.checks, filePath: null, error: uploadError.message };
  }
  await supabase
    .from('report_runs')
    .update({ file_path: filePath, file_bytes: pdf.byteLength, file_sha256: createHash('sha256').update(pdf).digest('hex') })
    .eq('id', id);
  return { runId: id, status: 'COMPLETED', pageCount: out.report.pages.length, figureCount: figures.length, checks: out.checks, filePath };
}
