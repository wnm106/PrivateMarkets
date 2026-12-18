/**
 * The presentation half of a saved view: filter tree fields, conditional
 * columns and column sets, KPI cards, cell highlight rules and row detail
 * sections. Every rule is data over grid fields; this module interprets it
 * the same way on the grid, the cards and the row detail panel.
 */
import { attributeDisplayKind, formatAttributeDisplay, type AttributeDisplay } from './attribute-display';
import { numericValue } from './grid-aggregation';
import {
  RECORD_COUNT,
  VIEW_ROW_KEY,
  columnAlias,
  kpiMetricAlias,
  viewCellOwner,
  viewColumnKey,
  viewGridField,
  type EntityView,
  type EntityViewColumn,
  type ViewAggregate,
  type ViewCompareRow,
  type ViewCondition,
  type ViewDetailSection,
  type ViewFacet,
  type ViewFormat,
  type ViewHighlightRule,
  type ViewKpi,
  type ViewTone,
} from './entity-views';

// ---- conditions ----

function asText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  return JSON.stringify(value);
}

function lower(value: unknown): string {
  return asText(value).trim().toLowerCase();
}

function numberOrNull(value: unknown): number | null {
  return numericValue(value);
}

function conditionList(value: ViewCondition['value']): string[] {
  if (Array.isArray(value)) return value.map((entry) => asText(entry));
  if (typeof value === 'string') return value.split(',').map((entry) => entry.trim()).filter(Boolean);
  if (value == null) return [];
  return [asText(value)];
}

/** Whether one row value meets a condition. */
export function conditionMatches(condition: ViewCondition, raw: unknown): boolean {
  const op = condition.operator;
  const expected = condition.value;
  if (op === 'is_null') return raw == null || (typeof raw === 'string' && raw.trim() === '');
  if (op === 'is_not_null') return !(raw == null || (typeof raw === 'string' && raw.trim() === ''));
  if (op === 'equals') {
    const a = numberOrNull(raw);
    const b = numberOrNull(expected);
    if (a != null && b != null) return a === b;
    if (typeof expected === 'boolean') return lower(raw) === String(expected);
    return lower(raw) === lower(expected);
  }
  if (op === 'not_equals') {
    const a = numberOrNull(raw);
    const b = numberOrNull(expected);
    if (a != null && b != null) return a !== b;
    return lower(raw) !== lower(expected);
  }
  if (op === 'contains') return lower(raw).includes(lower(expected));
  if (op === 'starts_with') return lower(raw).startsWith(lower(expected));
  if (op === 'in') return conditionList(expected).some((entry) => conditionMatches({ ...condition, operator: 'equals', value: entry }, raw));
  if (op === 'not_in') return !conditionList(expected).some((entry) => conditionMatches({ ...condition, operator: 'equals', value: entry }, raw));
  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    const a = numberOrNull(raw);
    const b = numberOrNull(expected);
    if (a != null && b != null) {
      if (op === 'gt') return a > b;
      if (op === 'gte') return a >= b;
      if (op === 'lt') return a < b;
      return a <= b;
    }
    const left = lower(raw);
    const right = lower(expected);
    if (op === 'gt') return left > right;
    if (op === 'gte') return left >= right;
    if (op === 'lt') return left < right;
    return left <= right;
  }
  return false;
}

/** Every condition holds (they are joined with AND). No conditions means every row. */
export function conditionsMatch(conditions: ViewCondition[] | undefined | null, row: Record<string, unknown>): boolean {
  if (!conditions || conditions.length === 0) return true;
  return conditions.every((condition) => conditionMatches(condition, row[condition.field]));
}

/** Conditions in a line, for the assistant and the right-click panel. */
export function conditionSummary(conditions: ViewCondition[] | undefined | null, labelOf: (field: string) => string = (field) => field): string {
  if (!conditions || conditions.length === 0) return 'always';
  const OPS: Record<string, string> = {
    equals: '=', not_equals: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤', in: 'in', not_in: 'not in',
    contains: 'contains', starts_with: 'starts with', is_null: 'is blank', is_not_null: 'is present',
  };
  return conditions.map((condition) => {
    const op = condition.operator;
    if (op === 'is_null' || op === 'is_not_null') return `${labelOf(condition.field)} ${OPS[op]}`;
    const value = Array.isArray(condition.value) ? condition.value.join(', ') : asText(condition.value);
    return `${labelOf(condition.field)} ${OPS[op] || op} ${value}`;
  }).join(' and ');
}

// ---- column sets and conditional columns ----

/** The set a column belongs to: core (always shown), or its label or first condition's value. */
export function columnSetId(column: EntityViewColumn): string {
  if (!column.when || column.when.length === 0) return 'core';
  if (column.set?.trim()) return column.set.trim();
  const first = column.when[0];
  if (first) {
    if (Array.isArray(first.value) && first.value.length) return asText(first.value[0]);
    if (first.value != null && asText(first.value).trim()) return asText(first.value).trim();
    return first.field;
  }
  return 'other';
}

function setLabel(id: string): string {
  if (id === 'core') return 'Core';
  return id.replace(/[_-]+/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

export interface ViewColumnSet {
  id: string;
  label: string;
  count: number;
}

/** The column sets that hold at least one column. Core is always first. */
export function viewColumnSets(view: Pick<EntityView, 'columns'>): ViewColumnSet[] {
  const found = new Map<string, { label: string; count: number }>();
  for (const column of view.columns || []) {
    const id = columnSetId(column);
    const label = id === 'core' ? 'Core' : (column.set?.trim() || setLabel(id));
    const entry = found.get(id);
    if (entry) entry.count += 1;
    else found.set(id, { label, count: 1 });
  }
  const core = found.get('core');
  const rest = [...found.entries()].filter(([id]) => id !== 'core')
    .sort((a, b) => a[1].label.localeCompare(b[1].label));
  return [...(core ? [{ id: 'core', label: core.label, count: core.count }] : []), ...rest.map(([id, value]) => ({ id, label: value.label, count: value.count }))];
}

export interface ViewColumnChoice {
  id: string;
  label: string;
}

export interface ViewColumnSection {
  title: string | null;
  /** Indices into the column list, in the order the heading shows them. */
  indices: number[];
}

/**
 * Lay a view's columns out under their section headings. Columns that name the
 * same section share one heading and are kept together at the section's first
 * position; columns with no section stand on their own, in place.
 */
export function columnSectionGroups<T extends { section?: string | null }>(columns: ReadonlyArray<T>): ViewColumnSection[] {
  const entries: ViewColumnSection[] = [];
  const sections = new Map<string, ViewColumnSection>();
  columns.forEach((column, index) => {
    const title = (column.section || '').trim();
    if (title) {
      let entry = sections.get(title);
      if (!entry) {
        entry = { title, indices: [] };
        sections.set(title, entry);
        entries.push(entry);
      }
      entry.indices.push(index);
      return;
    }
    const last = entries[entries.length - 1];
    if (last && last.title === null) last.indices.push(index);
    else entries.push({ title: null, indices: [index] });
  });
  return entries;
}

/** The column selector's choices: Applicable, each set, and All columns. */
export function viewColumnChoices(view: Pick<EntityView, 'columns'>): ViewColumnChoice[] {
  const sets = viewColumnSets(view);
  const conditional = (view.columns || []).some((column) => column.when && column.when.length > 0);
  if (!conditional) return [];
  return [{ id: 'auto', label: 'Applicable' }, ...sets.map((set) => ({ id: set.id, label: set.label })), { id: 'all', label: 'All columns' }];
}

function conditionFieldKnown(condition: ViewCondition, row: Record<string, unknown>): boolean {
  return Object.prototype.hasOwnProperty.call(row, condition.field) && row[condition.field] !== undefined;
}

/**
 * The columns a view shows for the rows visible now.
 * - `auto`: core columns plus a conditional column when every visible row matches it.
 *   A set's columns switch on when the filter tree narrows the rows to that set,
 *   and stay off when rows of several kinds are mixed. When no visible row carries
 *   the condition's field, the column stays visible.
 * - `core` or a set id: core plus that set.
 * - `all`: every column.
 */
export function visibleColumns(
  view: Pick<EntityView, 'columns'>,
  rows: ReadonlyArray<Record<string, unknown>>,
  choice: string = 'auto',
): EntityViewColumn[] {
  const columns = view.columns || [];
  if (choice === 'all') return columns;
  if (choice && choice !== 'auto') {
    return columns.filter((column) => columnSetId(column) === 'core' || columnSetId(column) === choice);
  }
  return columns.filter((column) => {
    if (!column.when || column.when.length === 0) return true;
    if (rows.length === 0) return true;
    if (!rows.some((row) => column.when!.some((condition) => conditionFieldKnown(condition, row)))) return true;
    return rows.every((row) => conditionsMatch(column.when, row));
  });
}

// ---- filter tree ----

export interface FacetOption {
  value: string;
  count: number;
}

/** The distinct values of one facet's field, with how many visible rows carry each. */
export function facetOptions(facet: ViewFacet, rows: ReadonlyArray<Record<string, unknown>>): FacetOption[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const raw = row[facet.field];
    if (raw == null || raw === '') continue;
    const value = asText(raw);
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  const values = [...counts.entries()].map(([value, count]) => ({ value, count }));
  const allNumeric = values.every((entry) => numberOrNull(entry.value) != null);
  return values.sort((a, b) => (allNumeric
    ? (numberOrNull(a.value) || 0) - (numberOrNull(b.value) || 0)
    : a.value.localeCompare(b.value)));
}

/**
 * The tree filter's selection for one field. Undefined or null means every
 * value is selected; an array is the explicit subset, including [] for none.
 */
export type FacetSelection = Record<string, string[] | null | undefined>;

/** Narrow rows by the chosen values of each facet. Within one facet the values are ORed. */
export function applyFacetFilter(
  rows: ReadonlyArray<Record<string, unknown>>,
  facets: ViewFacet[] | undefined,
  selected: FacetSelection,
): Array<Record<string, unknown>> {
  const active = (facets || []).filter((facet) => Array.isArray(selected[facet.field]));
  if (active.length === 0) return [...rows];
  return rows.filter((row) => active.every((facet) => {
    const chosen = selected[facet.field] as string[];
    return chosen.includes(asText(row[facet.field]));
  }));
}

/** Whether a facet filters rows now (it has an explicit subset rather than all values). */
export function facetIsFiltered(selection: string[] | null | undefined): boolean {
  return Array.isArray(selection);
}

/**
 * The distinct values and counts of one filter field, counted over the rows the
 * other filter fields leave. The field's own selection is not applied, so its
 * unchecked values stay available to tick again.
 */
export function facetTreeOptions(
  facets: ReadonlyArray<ViewFacet>,
  rows: ReadonlyArray<Record<string, unknown>>,
  field: string,
  selected: FacetSelection,
): FacetOption[] {
  const facet = facets.find((item) => item.field === field) || { field };
  const scoped = rows.filter((row) => facets.every((other) => {
    if (other.field === field) return true;
    const chosen = selected[other.field];
    if (!Array.isArray(chosen)) return true;
    return chosen.includes(asText(row[other.field]));
  }));
  return facetOptions(facet, scoped);
}

/** Narrow rows to those whose text contains the search text. */

export function filterRowsBySearch(
  rows: ReadonlyArray<Record<string, unknown>>,
  text: string,
  fields?: string[],
): Array<Record<string, unknown>> {
  const needle = text.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter((row) => {
    const keys = fields || Object.keys(row).filter((key) => !key.startsWith('__'));
    return keys.some((key) => {
      const value = row[key];
      if (value == null || typeof value === 'object') return false;
      return String(value).toLowerCase().includes(needle);
    });
  });
}

// ---- cell highlights ----

/** The first highlight rule for this cell that matches the row, or null. */
export function highlightFor(
  rules: ViewHighlightRule[] | undefined,
  row: Record<string, unknown> | null | undefined,
  field: string,
): ViewHighlightRule | null {
  if (!rules || !row) return null;
  for (const rule of rules) {
    if (rule.field !== field) continue;
    if (conditionsMatch(rule.when, row)) return rule;
  }
  return null;
}

// ---- KPI cards ----

export interface KpiRecord {
  label: string;
  sub?: string;
  value: unknown;
  row: Record<string, unknown>;
}

export interface ComputedKpi {
  index: number;
  label: string;
  value: number | null;
  matched: number;
  fromTotal: boolean;
  records: KpiRecord[];
}

const KPI_RECORD_LIMIT = 50;

function recordLabel(row: Record<string, unknown>): string {
  return asText(row.entity_name) || asText(row.entity_code) || asText(row[VIEW_ROW_KEY]) || 'Record';
}

/** Work out one KPI over the rows visible now, or from a summary total when one was read. */
export function computeKpi(
  kpi: ViewKpi,
  rows: ReadonlyArray<Record<string, unknown>>,
  options: { totals?: Record<string, unknown> | null; index?: number } = {},
): ComputedKpi {
  const index = options.index ?? 0;
  const alias = kpiMetricAlias(index);
  const fromTotal = Boolean(
    options.totals
    && !(kpi.where && kpi.where.length)
    && Object.prototype.hasOwnProperty.call(options.totals, alias)
    && options.totals[alias] != null,
  );
  if (fromTotal) {
    const value = numberOrNull(options.totals![alias]);
    return { index, label: kpi.label, value, matched: numberOrNull(options.totals![RECORD_COUNT]) ?? 0, fromTotal: true, records: [] };
  }

  const filtered = (kpi.where && kpi.where.length)
    ? rows.filter((row) => conditionsMatch(kpi.where, row))
    : [...rows];
  const field = (kpi.field || '').trim();
  const fieldKey = field ? viewGridField({ field }) : '';
  const byOwner = new Map<string, Record<string, unknown>>();
  filtered.forEach((row, rowIndex) => {
    const owner = fieldKey
      ? (viewCellOwner(row, fieldKey) || asText(row.entity_id) || asText(row[VIEW_ROW_KEY]) || `row-${rowIndex}`)
      : (asText(row.entity_id) || asText(row[VIEW_ROW_KEY]) || `row-${rowIndex}`);
    if (!byOwner.has(owner)) byOwner.set(owner, row);
  });
  const unique = [...byOwner.values()];
  const records = filtered.slice(0, KPI_RECORD_LIMIT).map((row) => ({
    label: recordLabel(row),
    ...(asText(row.entity_code) && asText(row.entity_name) ? { sub: asText(row.entity_code) } : {}),
    value: fieldKey ? row[fieldKey] : null,
    row,
  }));

  const count = kpi.aggregate === 'count' || kpi.aggregate === 'count_distinct';
  if (count) {
    if (!fieldKey) return { index, label: kpi.label, value: filtered.length ? byOwner.size : 0, matched: byOwner.size, fromTotal: false, records };
    const values = unique
      .map((row) => row[fieldKey])
      .filter((value) => value != null && value !== '');
    // Count counts records with a value once; distinct count counts the distinct values.
    const result = kpi.aggregate === 'count_distinct'
      ? new Set(values.map((value) => asText(value))).size
      : values.length;
    return { index, label: kpi.label, value: result, matched: unique.length, fromTotal: false, records };
  }

  if (!fieldKey) return { index, label: kpi.label, value: null, matched: unique.length, fromTotal: false, records };
  let value: number | null = null;
  if (kpi.aggregate === 'weighted_avg') {
    const weightField = (kpi.weightField || '').trim();
    let weighted = 0;
    let weightTotal = 0;
    let plain = 0;
    let plainCount = 0;
    for (const row of unique) {
      const v = numberOrNull(row[fieldKey]);
      if (v == null) continue;
      const weight = weightField ? numberOrNull(row[weightField]) : null;
      if (weight != null) {
        weighted += v * weight;
        weightTotal += weight;
      } else {
        plain += v;
        plainCount += 1;
      }
    }
    value = weightTotal !== 0 ? weighted / weightTotal : plainCount ? plain / plainCount : null;
  } else {
    const values = unique.map((row) => numberOrNull(row[fieldKey])).filter((entry): entry is number => entry != null);
    if (values.length) {
      if (kpi.aggregate === 'sum') value = values.reduce((total, entry) => total + entry, 0);
      else if (kpi.aggregate === 'avg') value = values.reduce((total, entry) => total + entry, 0) / values.length;
      else if (kpi.aggregate === 'min') value = Math.min(...values);
      else if (kpi.aggregate === 'max') value = Math.max(...values);
    }
  }
  return { index, label: kpi.label, value, matched: unique.length, fromTotal: false, records };
}

export function computeKpis(
  kpis: ViewKpi[] | undefined,
  rows: ReadonlyArray<Record<string, unknown>>,
  options: { totals?: Record<string, unknown> | null } = {},
): ComputedKpi[] {
  return (kpis || []).map((kpi, index) => computeKpi(kpi, rows, { totals: options.totals, index }));
}

const AGGREGATE_WORDS: Record<ViewAggregate, string> = {
  sum: 'Sum of', avg: 'Average of', weighted_avg: 'Weighted average of', min: 'Minimum of', max: 'Maximum of',
  count: 'Count of', count_distinct: 'Distinct count of',
};

export function kpiFormula(kpi: ViewKpi, labelOf: (field: string) => string = (field) => field): string {
  const what = kpi.aggregate === 'count' && !kpi.field
    ? 'Records matching the current filters'
    : `${AGGREGATE_WORDS[kpi.aggregate]} ${kpi.field ? labelOf(kpi.field) : 'records'}`;
  const where = kpi.where && kpi.where.length ? `, by records where ${conditionSummary(kpi.where, labelOf)}` : '';
  const weight = kpi.aggregate === 'weighted_avg' && kpi.weightField ? `, weighted by ${labelOf(kpi.weightField)}` : '';
  return `${what}${where}${weight}. Each record counts once.`;
}

/** Number or date formatting for KPI cards and detail fields. */
export function formatViewValue(value: unknown, format: ViewFormat | undefined, attr?: AttributeDisplay | null): string {
  if (value == null || value === '') return '—';
  const text = asText(value);
  if (format === 'text') return text;
  if (format === 'date') return formatAttributeDisplay(text, { dataType: 'DATE' }) || text;
  if (format === 'percent') {
    const number = numberOrNull(value);
    if (number == null) return text;
    return `${number.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
  }
  if (format === 'multiple') {
    const number = numberOrNull(value);
    return number == null ? text : `${number.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}x`;
  }
  if (format === 'money' || format === 'number') {
    const number = numberOrNull(value);
    if (number == null) return text;
    if (format === 'money') return formatAttributeDisplay(text, { dataType: 'CURRENCY' }) || text;
    return number.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  // auto: let the attribute's data type and display format decide.
  if (attr?.dataType) {
    const kind = attributeDisplayKind(attr);
    if (kind === 'date') return formatAttributeDisplay(text, attr) || text;
    if (kind !== 'text' && kind !== 'boolean') return formatAttributeDisplay(text, attr) || text;
  }
  const number = numberOrNull(value);
  if (number != null && typeof value !== 'string' || (typeof value === 'string' && /^-?[0-9][0-9,]*(\.[0-9]+)?$/.test(value.trim()))) {
    return (number ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  return text;
}

// ---- row detail ----

/** The detail sections that apply to one row, in the order the view lists them. */
export function detailSectionsFor(
  sections: ViewDetailSection[] | undefined,
  row: Record<string, unknown>,
): ViewDetailSection[] {
  return (sections || []).filter((section) => conditionsMatch(section.when, row));
}

export interface CompareResult {
  from: number | null;
  to: number | null;
  delta: number | null;
  pct: number | null;
  tone: ViewTone | null;
}

/** The change between two fields of one row, coloured by which way is good. */
export function compareRowValues(row: Record<string, unknown>, item: ViewCompareRow): CompareResult {
  const from = numberOrNull(row[item.fromField]);
  const to = numberOrNull(row[item.toField]);
  if (from == null || to == null) return { from, to, delta: null, pct: null, tone: null };
  const delta = to - from;
  const pct = from !== 0 ? (delta / Math.abs(from)) * 100 : null;
  let tone: ViewTone | null = null;
  if (item.better && item.better !== 'none' && delta !== 0) {
    const good = item.better === 'down' ? delta < 0 : delta > 0;
    tone = good ? 'positive' : 'negative';
  }
  return { from, to, delta, pct, tone };
}

export interface DetailPathHop {
  direction: 'UP' | 'DOWN';
  domainCode?: string;
  relationshipCode?: string;
}

/** The relationship path from the view's entity type to a lookup alias. */
export function detailLookupPath(
  view: Pick<EntityView, 'lookups'>,
  alias: string | undefined,
): DetailPathHop[] | null {
  if (!alias) return null;
  const lookups = view.lookups || [];
  const chain: DetailPathHop[] = [];
  const seen = new Set<string>();
  let current = lookups.find((lookup) => lookup.alias === alias);
  while (current) {
    if (seen.has(current.alias)) return null;
    seen.add(current.alias);
    chain.unshift({
      direction: current.direction,
      ...(current.domainCode ? { domainCode: current.domainCode } : {}),
      ...(current.relationshipCode ? { relationshipCode: current.relationshipCode } : {}),
    });
    current = current.from ? lookups.find((lookup) => lookup.alias === current!.from) : undefined;
  }
  return chain.length ? chain : null;
}

/** The grid request that reads the related records of a `related` detail section. */
export function relatedDetailRequest(
  view: Pick<EntityView, 'lookups'>,
  row: Record<string, unknown>,
  section: ViewDetailSection,
  dates: { asOfDate?: string | null; knowledgeDate?: string | null },
): Record<string, unknown> | null {
  const entityId = asText(row.entity_id);
  const path = detailLookupPath(view, section.lookup);
  if (!entityId || !path) return null;
  const columns = [...new Set((section.fields || []).map((field) => field.field)
    .filter((field) => field !== 'entity_name' && field !== 'entity_code'))];
  return {
    start: 'CONTEXT',
    entityId,
    path,
    asOfDate: dates.asOfDate || null,
    knowledgeDate: dates.knowledgeDate || null,
    lookups: [],
    columns,
    sort: [{ field: 'entity_name', dir: 'asc' }],
    offset: 0,
    limit: 100,
  };
}

/** The grid request that reads other records of the same type sharing a field's value. */
export function peersDetailRequest(
  view: Pick<EntityView, 'domainCode' | 'lookups'>,
  row: Record<string, unknown>,
  section: ViewDetailSection,
  dates: { asOfDate?: string | null; knowledgeDate?: string | null },
): Record<string, unknown> | null {
  const match = section.matchField ? row[section.matchField] : null;
  if (!section.matchField || match == null || match === '') return null;
  const saved = view.lookups || [];
  const lookups = saved.map((lookup) => {
    const from = lookup.from ? saved.find((other) => other.alias === lookup.from)?.domainCode : view.domainCode;
    const sameType = !lookup.domainCode || lookup.domainCode === from;
    return { ...lookup, direction: sameType ? lookup.direction : 'BOTH', each: true };
  });
  const columns = [...new Set((section.fields || []).map((field) => field.field)
    .filter((field) => field !== 'entity_name' && field !== 'entity_code'))];
  return {
    start: 'DOMAIN',
    domainCode: view.domainCode,
    asOfDate: dates.asOfDate || null,
    knowledgeDate: dates.knowledgeDate || null,
    lookups,
    filters: [{ field: section.matchField, op: 'eq', value: match }],
    columns,
    sort: [{ field: 'entity_name', dir: 'asc' }],
    offset: 0,
    limit: 100,
  };
}

/** A field's alias prefix, for reading from a related record ("r1.CODE@WSO" -> "r1"). */
export function fieldLookupAlias(field: string): string | null {
  return columnAlias(field.split('@')[0]);
}

export { viewColumnKey };
