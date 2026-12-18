/**
 * Designed home widgets on the page (docs/HOME_WIDGETS.md, "Widgets you design"). Pure: the queries the
 * page sends, and the story each widget tells from what came back. The widget draws from the story and
 * the page publishes the same story to the assistant.
 */
import {
  checkWidgetSpec,
  describeData,
  outsideSourceOf,
  rowsFor,
  sourceAllowed,
  sourceLabel,
  type OutsideSource,
  type WidgetFormat,
  type WidgetSpec,
} from '@tapestrai/graphql/src/lib/home-widget-designs';
import type { OutsideRead } from '@tapestrai/graphql/src/lib/home-widget-reads';
import { compactMoney } from './home-fund-widgets';
import type { WidgetSize } from './home-widgets';

export type { OutsideRead, OutsideSource, WidgetSpec };
export { checkWidgetSpec, describeData, outsideSourceOf, sourceAllowed, sourceLabel };

export interface WidgetDesign {
  id: string;
  kind: 'MINE' | 'CLIENT_TEMPLATE' | 'SHARED_TEMPLATE';
  code: string | null;
  name: string;
  description: string | null;
  spec: unknown;
  allowedSources: OutsideSource[];
  allowedAt: string | null;
  homeSize: WidgetSize | null;
  canEdit: boolean;
  updatedAt: string | null;
}

const DESIGN_FIELDS = 'id kind code name description spec allowedSources allowedAt homeSize canEdit updatedAt';
export const WIDGET_DESIGNS_QUERY = `query HomeWidgetDesigns { homeWidgetDesigns { ${DESIGN_FIELDS} } }`;
export const SAVE_WIDGET_DESIGN = `
  mutation SaveHomeWidgetDesign($input: SaveHomeWidgetDesignInput!) {
    saveHomeWidgetDesign(input: $input) { design { ${DESIGN_FIELDS} } errors { message } }
  }
`;
export const DELETE_WIDGET_DESIGN = `mutation DeleteHomeWidgetDesign($id: ID!) { deleteHomeWidgetDesign(id: $id) { success errors { message } } }`;
export const WIDGET_QUERY = `
  query HomeDesignedWidget($queries: JSON!, $asOfDate: String, $knowledgeDate: String) {
    runDataQueries(queries: $queries, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { results warnings validationErrors asOfDate }
  }
`;

export const KIND_LABEL: Record<WidgetDesign['kind'], string> = {
  MINE: 'Your widgets',
  CLIENT_TEMPLATE: 'Your firm\'s templates',
  SHARED_TEMPLATE: 'Built-in templates',
};

/** A design's figure as text, in the format it asks for. */
export function formatValue(value: unknown, format: WidgetFormat | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = typeof value === 'number' ? value : Number(value);
  const numeric = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n));
  switch (format) {
    case 'money':
      return numeric ? compactMoney(n) : String(value);
    case 'percent':
      return numeric ? `${(Math.abs(n) <= 1 ? n * 100 : n).toFixed(1)}%` : String(value);
    case 'count':
      return numeric ? Math.round(n).toLocaleString('en-US') : String(value);
    case 'number':
      return numeric ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(value);
    case 'date':
      return String(value).slice(0, 10);
    case 'text':
      return String(value);
    default:
      return numeric ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(value);
  }
}

/** One row a widget shows: what it is called, its figure, and how to reach what is behind it. */
export interface StoryRow {
  label: string;
  /** The figure as shown. */
  text: string;
  value: number | null;
  href?: string;
  /** The record the row is, for a row-mode query. */
  entityId?: string;
  /** The group value, for a grouped query: narrows the records behind the row. */
  group?: unknown;
  cells?: Array<{ field: string; label: string; text: string }>;
}

export interface WidgetStory {
  title: string;
  display: WidgetSpec['display'];
  reads: string;
  /** Tapestrai data: the dates read at. Outside data: when and from where. */
  asOf?: string | null;
  known?: string | null;
  outside?: { source: string; readAt: string } | null;
  figure?: { text: string; value: number | null } | null;
  rows?: StoryRow[];
  /** Rows matched beyond those shown. */
  more?: number;
  note?: string;
  problem?: string | null;
}

interface QueryResult {
  mode: 'rows' | 'aggregate';
  columns: Array<{ name: string }>;
  rows: Array<Record<string, any>>;
  matched: number;
  total: number;
  error?: string;
}

function numberOf(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return value !== null && value !== undefined && value !== '' && Number.isFinite(n) ? n : null;
}

/** The story of a widget that reads Tapestrai's own data, from its query's result. */
export function queryStory(spec: WidgetSpec, size: WidgetSize, result: QueryResult | null, dates: { asOf: string | null; known: string | null }, problem?: string | null): WidgetStory {
  const base: WidgetStory = { title: spec.title, display: spec.display, reads: describeData(spec), asOf: dates.asOf, known: dates.known };
  if (spec.data.source !== 'tapestrai') return base;
  if (problem || result?.error) return { ...base, problem: problem || result?.error };
  if (!result) return base;
  const data = spec.data;
  if (spec.display === 'number') {
    const value = result.rows[0]?.[data.value || data.query.metrics?.[0]?.alias || ''];
    return { ...base, figure: { text: formatValue(value, data.format), value: numberOf(value) }, more: result.matched };
  }
  const limit = rowsFor(spec, size);
  const label = data.label || data.query.groupBy?.[0] || 'entity_name';
  const rows = result.rows.slice(0, limit).map((row): StoryRow => {
    const value = data.value ? row[data.value] : null;
    return {
      label: row[label] === null || row[label] === undefined || row[label] === '' ? 'Not set' : String(row[label]),
      text: formatValue(value, data.format),
      value: numberOf(value),
      ...(result.mode === 'rows' && row.entity_id ? { entityId: String(row.entity_id) } : {}),
      ...(result.mode === 'aggregate' && data.query.groupBy?.length ? { group: row[data.query.groupBy[0]] } : {}),
      ...(data.columns ? { cells: data.columns.map((column) => ({ field: column.field, label: column.label, text: formatValue(row[column.field], column.format) })) } : {}),
    };
  });
  return { ...base, rows, more: Math.max(0, result.total - rows.length) };
}

/** The story of a widget that reads a website or a connector. */
export function outsideStory(spec: WidgetSpec, read: OutsideRead | null, problem?: string | null): WidgetStory {
  const base: WidgetStory = { title: spec.title, display: spec.display, reads: describeData(spec) };
  if (spec.data.source !== 'website' && spec.data.source !== 'connector') return base;
  const format = spec.data.format;
  if (problem || read?.problem) return { ...base, problem: problem || read?.problem, outside: read ? { source: read.source, readAt: read.readAt } : null };
  if (!read) return base;
  const outside = { source: read.source, readAt: read.readAt };
  if (spec.display === 'number') return { ...base, outside, figure: { text: formatValue(read.value, format), value: numberOf(read.value) } };
  const columns = spec.data.columns;
  return {
    ...base,
    outside,
    rows: (read.rows || []).map((row) => ({
      label: row.label,
      text: row.value === undefined ? '' : formatValue(row.value, format),
      value: numberOf(row.value),
      ...(row.href ? { href: row.href } : {}),
      ...(columns ? { cells: columns.map((column) => ({ field: column.field, label: column.label, text: formatValue(row.cells?.[column.field], column.format) })) } : {}),
    })),
  };
}

/** A note's story: its text. */
export function noteStory(spec: WidgetSpec): WidgetStory {
  return { title: spec.title, display: 'note', reads: describeData(spec), note: spec.data.source === 'note' ? spec.data.text : '' };
}

/**
 * The query behind one figure: the widget's own query with the row's group as a filter, its
 * grouping and metrics taken off, so it lists the records the figure adds up.
 */
export function membersQuery(spec: WidgetSpec, group?: { field: string; value: unknown }) {
  if (spec.data.source !== 'tapestrai') return null;
  const query = spec.data.query;
  const field = query.metrics?.find((metric) => metric.alias === (spec.data as any).value)?.field || query.metrics?.[0]?.field;
  const filters = [...(query.filters || [])];
  if (group) filters.push(group.value === null || group.value === undefined ? { field: group.field, op: 'isNull' } : { field: group.field, op: 'eq', value: group.value as any });
  return {
    key: 'members',
    start: 'DOMAIN' as const,
    domainCode: query.domainCode,
    path: query.path,
    lookups: query.lookups,
    population: query.population,
    filters,
    select: ['entity_name', ...(field ? [field] : [])],
    orderBy: field ? [{ field, dir: 'desc' as const }] : undefined,
    limit: 25,
    field,
  };
}
