/**
 * Previewing and running report templates (docs/REPORT_BUILDER.md). Node only: it
 * measures text with the theme's font files and writes PDFs, so the app calls it
 * from a Next route, not from the GraphQL schema the Workers build also serves.
 *
 * Every read is the caller's (`supabase` is their client), so row security applies.
 */
import { createHash, randomUUID } from 'node:crypto';
import { bindReport, REPORT_ENGINE_VERSION, ReportAccessError } from './report-bind';
import { Binder, compileFormula, deckTheme, Evaluator, formatValue, renderDocument, stampWorkbook, themeFor, validateDefinition, HOUSE_THEME, TypeSetter, type Binding, type CheckResult, type LaidReport, type LayoutEvents, type ReportDefinition, type Scope } from './report-engine';
import { familiesFor, reportFonts } from './report-engine/fonts-node';
import { writePdf } from './report-engine/pdf';

export { ReportAccessError };

/**
 * A typesetter for the families a template's theme uses, the house family first. Each
 * set is loaded once and kept; a report in the house font unpacks and parses three font
 * files, not every shipped family (a Worker's CPU and memory are limited).
 */
const typesetters = new Map<string, Promise<TypeSetter>>();
function typesetterFor(definition: ReportDefinition): Promise<TypeSetter> {
  const names = familiesFor(definition.theme);
  const key = names.join('|');
  let ts = typesetters.get(key);
  if (!ts) {
    ts = reportFonts(names).then((fonts) => new TypeSetter(fonts));
    ts.catch(() => typesetters.delete(key));
    typesetters.set(key, ts);
  }
  return ts;
}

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
  /**
   * Formulas the designer's expression builder is trying, worked out for this record:
   * at the report's level, or on the first row of a query (`from`) as a table cell would be.
   */
  probes?: ProbeInput[];
}

export interface ProbeInput {
  formula: string;
  from?: string;
  format?: string;
}

export interface ProbeResult {
  formula: string;
  from?: string;
  value: unknown;
  display: string | null;
  error: string | null;
  /** How many rows the formula read, for an aggregate. */
  rows: number;
}

const MAX_PROBES = 12;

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
  probes: ProbeResult[];
}

/** Work out the designer's trial formulas against the bound data, with the report's own evaluator. */
function probe(definition: ReportDefinition, data: Parameters<typeof renderDocument>[1], probes: ProbeInput[]): ProbeResult[] {
  return probes.slice(0, MAX_PROBES).map((p) => {
    const base = { formula: p.formula, from: p.from, rows: 0 };
    try {
      compileFormula(p.formula);
    } catch (e) {
      return { ...base, value: null, display: null, error: `It does not read: ${(e as Error).message}` };
    }
    const ev = new Evaluator(definition, data, new Binder(data));
    let scope: Scope = {};
    if (p.from) {
      const rows = ev.rowsOf(p.from, {});
      scope = { row: rows[0], rowQuery: p.from, rows, rowsQuery: p.from };
      if (!rows.length) return { ...base, value: null, display: null, error: `${p.from} read no rows for this record, so a row's value cannot be shown.` };
    }
    const r = ev.evaluate(p.formula, scope);
    const problem = ev.problems[0] ?? null;
    let display: string | null = null;
    try {
      display = formatValue(r.value, p.format);
    } catch (e) {
      return { ...base, value: r.value, display: null, error: (e as Error).message, rows: r.rows };
    }
    return { ...base, value: r.value, display, error: problem ? problem.replace(/^"[^"]*": /, '') : null, rows: r.rows };
  });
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
    return { ...head, invalid, subject: null, dates: null, report: null, bindings: {}, checks: [], problems: [], events: null, headline: [], summary: [], queries: [], timings: { readMs: 0, layoutMs: 0, calls: 0, rows: 0 }, probes: [] };
  }
  const bound = await bindReport(supabase, definition, input.entityId, { asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate, params: input.params });
  const t0 = Date.now();
  const out = renderDocument(definition, bound.data, await typesetterFor(definition), HOUSE_THEME);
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
    probes: input.probes?.length && designer ? probe(definition, bound.data, input.probes) : [],
  };
}

export interface RunResult {
  runId: string;
  status: 'COMPLETED' | 'FAILED';
  pageCount: number;
  figureCount: number;
  checks: CheckResult[];
  filePath: string | null;
  /** The files kept: pdf, and pptx for a deck. */
  formats: string[];
  error?: string;
}

const LEDGER_CHUNK = 500;
const OFFICE_TYPES = {
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;
/** How a run says its Office file was not kept; the run's formats leave it out then. */
export const PPTX_NOT_STORED = 'The PowerPoint file could not be stored:';
export const XLSX_NOT_STORED = 'The Excel file could not be stored:';

export interface WorkbookFile {
  subject: { id: string; code: string; name: string; domain: string };
  asOfDate: string;
  fileName: string;
  /** The .xlsx, base64. */
  xlsx: string;
  /** The sheets it holds, in order, the Live settings sheet last. */
  sheets: string[];
}

/**
 * The published workbook template built for one record as an Excel file, without
 * keeping a run: what the Tapestrai add-in's Run for another record puts into the open
 * workbook. Its figures are =TAP formulas, so the file is a live view, not a record of
 * what was printed; Run and keep on the Runs tab is still how a run is kept.
 */
export async function buildReportWorkbook(supabase: any, input: Omit<PreviewInput, 'use' | 'definition' | 'probes'>): Promise<WorkbookFile> {
  const template = await loadTemplate(supabase, input.templateId);
  const definition = template.definition;
  if (definition.canvas !== 'workbook') throw new Error('This template is not a workbook.');
  const invalid = validateDefinition(definition);
  if (invalid.length) throw new Error(`The published template is not valid: ${invalid.join('; ')}`);
  const bound = await bindReport(supabase, definition, input.entityId, { asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate, params: input.params });
  const out = renderDocument(definition, bound.data, await typesetterFor(definition), HOUSE_THEME);
  if (!out.workbook) throw new Error('The template wrote no sheets for this record.');
  stampWorkbook(out.workbook, { templateId: template.id, subject: bound.data.subject });
  const info = { title: `${definition.name}: ${bound.data.subject.name}`, subject: `As of ${bound.data.dates.asOfDate}` };
  const bytes = await (await import('./report-engine/xlsx')).writeXlsx(out.workbook, themeFor(definition.theme, HOUSE_THEME), info);
  return {
    subject: bound.data.subject,
    asOfDate: bound.data.dates.asOfDate,
    fileName: `${definition.name} - ${bound.data.subject.name}.xlsx`.replace(/[\\/:*?"<>|]/g, ' '),
    xlsx: Buffer.from(bytes).toString('base64'),
    sheets: out.workbook.sheets.map((s) => s.name),
  };
}

/** Run the published definition for one record: write the PDF, store it, and keep every figure it printed. */
export async function runReport(supabase: any, input: Omit<PreviewInput, 'use' | 'definition'>): Promise<RunResult> {
  const template = await loadTemplate(supabase, input.templateId);
  const definition = template.definition;
  const invalid = validateDefinition(definition);
  if (invalid.length) throw new Error(`The published template is not valid: ${invalid.join('; ')}`);
  const bound = await bindReport(supabase, definition, input.entityId, { asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate, params: input.params });
  const ts = await typesetterFor(definition);
  const out = renderDocument(definition, bound.data, ts, HOUSE_THEME);
  if (out.workbook) stampWorkbook(out.workbook, { templateId: template.id, subject: bound.data.subject });
  const info = { title: `${definition.name}: ${bound.data.subject.name}`, subject: `As of ${bound.data.dates.asOfDate}` };
  const pdf = await writePdf(out.report, ts.families, info);
  // A deck is also written as PowerPoint, its charts native, and a workbook as Excel; the PDF stays the reference.
  // Each writer is loaded only when it is needed.
  const extra: { format: 'pptx' | 'xlsx'; bytes: Uint8Array } | null =
    definition.canvas === 'deck'
      ? { format: 'pptx', bytes: await (await import('./report-engine/pptx')).writePptx(out.report, ts.families, themeFor(definition.theme, deckTheme(HOUSE_THEME)), info) }
      : definition.canvas === 'workbook' && out.workbook
        ? { format: 'xlsx', bytes: await (await import('./report-engine/xlsx')).writeXlsx(out.workbook, themeFor(definition.theme, HOUSE_THEME), info) }
        : null;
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
      // A deck's PowerPoint, kept beside its PDF; listed here, where the run is written, until runs get an outputs table.
      layout_events: extra
        ? { ...out.events, ...(out.workbook ? { formulas: out.workbook.formulas, tapped: out.workbook.tapped } : {}), outputs: [{ format: extra.format, file: `${id}.${extra.format}`, bytes: extra.bytes.byteLength, sha256: createHash('sha256').update(extra.bytes).digest('hex') }] }
        : out.events,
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
    return { runId: id, status: 'FAILED', pageCount: out.report.pages.length, figureCount: figures.length, checks: out.checks, filePath: null, formats: [], error: uploadError.message };
  }
  const formats = ['pdf'];
  let pptxError: string | undefined;
  if (extra) {
    const { error: e } = await supabase.storage.from('reports').upload(`${run.client_id}/${id}.${extra.format}`, extra.bytes, { contentType: OFFICE_TYPES[extra.format], upsert: false });
    if (e) pptxError = `${extra.format === 'pptx' ? PPTX_NOT_STORED : XLSX_NOT_STORED} ${e.message}`;
    else formats.push(extra.format);
  }
  await supabase
    .from('report_runs')
    .update({ file_path: filePath, file_bytes: pdf.byteLength, file_sha256: createHash('sha256').update(pdf).digest('hex'), ...(pptxError ? { error_message: pptxError } : {}) })
    .eq('id', id);
  return { runId: id, status: 'COMPLETED', pageCount: out.report.pages.length, figureCount: figures.length, checks: out.checks, filePath, formats, error: pptxError };
}
