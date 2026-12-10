/**
 * What the Reports page tells the assistant about each of its tabs, open or not
 * (docs/SURFACE_TABS.md). The page publishes these from the preview it draws, and
 * read_surface builds them on the server from the same preview, so the story is
 * the same with or without the page open. No React here.
 */
import { ACCOUNTING_READERS, isAccountingReader, queryFields } from './accounting/report-readers';
import type { SurfaceTab } from './fund-surface-tabs';
import { outline, KIND_LABEL } from './report-engine/edit';
import type { ReportDefinition } from './report-engine/definition';

/** The parts of a preview (lib/report-service.ts) the tabs tell. */
export interface PreviewStory {
  template: { code: string; name: string; version: number; hasDraft: boolean; canDesign: boolean };
  using: 'published' | 'draft' | 'edit';
  invalid: string[];
  subject: { name: string; code: string; domain: string } | null;
  dates: { asOfDate: string; knowledgeDate: string } | null;
  report: { pages: unknown[] } | null;
  checks: Array<{ label: string; ties: boolean; difference: number | null }>;
  problems: string[];
  headline: Array<{ label: string; value: string }>;
  summary: string[];
  queries: Array<{ key: string; label?: string; rows: number; per?: string; parents?: number }>;
  timings: { readMs: number; layoutMs: number };
  bindings: Record<string, { kind: string }>;
  /** The definition the preview laid out. */
  definition?: ReportDefinition;
}

export interface RunStory {
  createdAt: string;
  createdByLabel?: string | null;
  asOfDate: string;
  knowledgeAt: string;
  status: string;
  pageCount?: number | null;
  figureCount?: number | null;
  templateVersion: number;
  checks?: Array<{ ties: boolean; difference?: number | null }>;
}

export const REPORT_TAB_INFO: Record<string, Omit<SurfaceTab, 'data'>> = {
  design: {
    label: 'Design',
    purpose: "How the template is built: its blocks in order (tables, charts, cards, text), or for a deck its slides and the frames on them, or for a workbook its sheets, the queries that feed them, its named formulas and checks, and its page or slide size, fonts and colours. Designers change all of it here by dragging blocks, fields and frames and editing their properties.",
    howToRead: '"Outline" lists the blocks top to bottom; a block inside "Only when" prints only when its test holds, and one inside "For each row" prints once per row of that query. Theme lists only what differs from the house theme. Changes are a draft until published; runs use the published version.',
  },
  preview: {
    label: 'Preview',
    purpose: 'The report laid out for one record at the chosen dates, exactly as its PDF prints: its headline figures and opening sentences.',
    howToRead: 'Figures are as printed, rounded for display. Every figure on the page opens its source or its formula on right-click. "Using" says whether the published template, a saved draft or an unsaved edit is shown.',
  },
  data: {
    label: 'Data',
    purpose: 'What each of the template\'s queries read for this record: rows returned, and for queries run once per row of another, for how many rows.',
    howToRead: 'A query that read no rows prints as a quiet line or as n/a in the report. Reads are the viewer\'s own, so a record they cannot see is not counted.',
  },
  checks: {
    label: 'Checks',
    purpose: 'Whether the report\'s tie-outs hold, and anything the run could not work out.',
    howToRead: 'A check ties when its difference is within its tolerance. "Not checked" means the record has no data for it (no statement on file), not that it failed. A problem names a query or formula that failed; the figures it feeds print as n/a.',
  },
  runs: {
    label: 'Runs',
    purpose: 'Runs kept for this template and record: who ran it, when, at which dates, and whether its checks tied.',
    howToRead: 'A run is kept as printed, with the template version and the exact knowledge instant it read at. Newest first.',
  },
};

/** What the Design tab tells: the template's structure, from the definition it shows. */
export function designStory(def: ReportDefinition | null | undefined, preview: PreviewStory | null): Record<string, unknown> | null {
  if (!def) return null;
  const nodes = outline(def);
  const counts: Record<string, number> = {};
  for (const n of nodes) counts[KIND_LABEL[n.kind]] = (counts[KIND_LABEL[n.kind]] ?? 0) + 1;
  const charts = nodes.filter((n) => n.kind === 'chart').map((n) => {
    const b = n.pointer.split('/').filter(Boolean).reduce((x: any, k) => x?.[k], def) as { type?: string; caption?: string };
    return `${b?.caption ?? 'Chart'} (${b?.type ?? 'chart'})`;
  });
  return {
    template: def.name,
    entityType: def.domainCode,
    // A document flows over pages (PDF); a deck is slides of frames (PowerPoint and PDF).
    canvas: def.canvas,
    slides: def.canvas === 'deck' ? nodes.filter((n) => n.kind === 'slide').length : undefined,
    sheets: def.canvas === 'workbook' ? nodes.filter((n) => n.kind === 'sheet').map((n) => n.label) : undefined,
    liveExcel: def.canvas === 'workbook' ? (def.tap ? 'Totals and worked-out columns are Excel formulas; figures read from records are =TAP formulas.' : 'Totals and worked-out columns are Excel formulas; figures read from records are values.') : undefined,
    using: preview?.using ?? 'published',
    canDesign: preview?.template.canDesign ?? null,
    blocks: nodes.length,
    byKind: counts,
    outline: nodes.slice(0, 40).map((n) => `${'  '.repeat(n.depth)}${KIND_LABEL[n.kind]}: ${n.label}`),
    charts,
    queries: def.queries.map((q) => ({ key: q.key, label: q.label ?? null, reads: (q.path ?? []).map((h) => `${h.direction} ${h.relationshipCode ?? ''} to ${h.domainCode ?? 'any'}`).join(', ') || (q.reader && isAccountingReader(q.reader) ? `the record's books: ${ACCOUNTING_READERS[q.reader].label}` : 'the record itself'), perRowOf: q.per ?? null, fields: queryFields(q).length })),
    namedFormulas: (def.names ?? []).map((n) => n.name),
    checks: (def.checks ?? []).map((c) => c.label),
    page: { widthPt: def.page.width, heightPt: def.page.height, margins: def.page.margin },
    theme: def.theme
      ? { font: def.theme.family ?? 'Inter (house)', colours: def.theme.colors ?? {}, changedStyles: Object.keys(def.theme.styles ?? {}), seriesColours: def.theme.series ?? null }
      : 'The house theme: Inter, house colours and styles.',
  };
}

export function reportTabs(preview: PreviewStory | null, runs: RunStory[] | null, definition?: ReportDefinition | null): Record<string, SurfaceTab> {
  const tab = (key: string, data: Record<string, unknown> | null): SurfaceTab => ({ ...REPORT_TAB_INFO[key], data });
  const ready = preview && !preview.invalid.length && preview.report;
  return {
    design: tab('design', designStory(definition ?? preview?.definition, preview)),
    preview: tab(
      'preview',
      !preview
        ? null
        : preview.invalid.length
          ? { template: preview.template.name, using: preview.using, invalid: preview.invalid.slice(0, 10) }
          : {
              template: preview.template.name,
              version: preview.template.version,
              using: preview.using,
              record: preview.subject?.name ?? null,
              asOf: preview.dates?.asOfDate ?? null,
              knownAt: preview.dates?.knowledgeDate ?? null,
              pages: preview.report?.pages.length ?? 0,
              headline: preview.headline,
              summary: preview.summary,
              boundFigures: Object.keys(preview.bindings).length,
            },
    ),
    data: tab(
      'data',
      !ready
        ? null
        : {
            queries: preview!.queries.map((q) => (q.per ? { query: q.label ?? q.key, rows: q.rows, perRowOf: q.per, forRows: q.parents } : { query: q.label ?? q.key, rows: q.rows })),
            readMs: preview!.timings.readMs,
          },
    ),
    checks: tab(
      'checks',
      !ready
        ? null
        : {
            tie: preview!.checks.filter((c) => c.ties).length,
            off: preview!.checks.filter((c) => !c.ties && c.difference !== null).map((c) => ({ check: c.label, difference: c.difference })),
            notChecked: preview!.checks.filter((c) => c.difference === null).map((c) => c.label),
            problems: preview!.problems.slice(0, 20),
          },
    ),
    runs: tab(
      'runs',
      !runs
        ? null
        : {
            count: runs.length,
            runs: runs.slice(0, 20).map((r) => ({
              when: r.createdAt,
              by: r.createdByLabel ?? null,
              asOf: r.asOfDate,
              knownAt: r.knowledgeAt,
              status: r.status,
              pages: r.pageCount ?? null,
              figures: r.figureCount ?? null,
              version: r.templateVersion,
              // A check with no difference could not be worked out (no data): not checked, not failed.
              checks: (() => {
                const done = (r.checks ?? []).filter((c) => c.difference !== null && c.difference !== undefined);
                if (!(r.checks ?? []).length) return 'none defined';
                if (!done.length) return 'not checked';
                const off = done.filter((c) => !c.ties).length;
                return off ? `${off} off` : 'all tie';
              })(),
            })),
          },
    ),
  };
}
