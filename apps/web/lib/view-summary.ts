/**
 * Summary views: a view whose columns are grouped by or totalled, and opening
 * its rows in another view.
 *
 * A column with `group` is a group by field; a column with `aggregate` is a
 * total. A view with either is a summary: one row for each combination of group
 * values, calculated by reporting.grid, where each record's values count once.
 * Choosing summary rows and opening a view reads that view with the rows' group
 * values as further filters (see applyDrills).
 */

import { attributeDisplayKind } from './attribute-display';
import { attributeAggregation } from './grid-aggregation';
import {
  columnAlias,
  columnCode,
  viewColumnKey,
  viewGridField,
  RECORD_COUNT,
  type EntityView,
  type EntityViewColumn,
  type EntityViewDraft,
  type ViewAggregate,
  type ViewGridLookup,
  type ViewGridRequest,
  nextLookupAlias,
} from './entity-views';

export const AGGREGATE_NAMES: Record<ViewAggregate, string> = {
  sum: 'Sum',
  avg: 'Average',
  weighted_avg: 'Weighted average',
  min: 'Minimum',
  max: 'Maximum',
  count: 'Count',
  count_distinct: 'Distinct count',
};

const HEADINGS: Record<ViewAggregate, string> = {
  sum: 'Sum of',
  avg: 'Average',
  weighted_avg: 'Weighted average',
  min: 'Minimum',
  max: 'Maximum',
  count: 'Count of',
  count_distinct: 'Distinct count of',
};

/** A summary column's heading when it has no alias: "Sum of Market value". */
export function summaryHeading(column: Pick<EntityViewColumn, 'aggregate'>, name: string): string {
  return column.aggregate ? `${HEADINGS[column.aggregate]} ${name}` : name;
}

/** What a column holds, which decides the totals it can take. */
export type SummaryKind = 'number' | 'date' | 'text';

export interface SummaryColumnInfo {
  kind: SummaryKind;
  /** The attribute register's aggregation for it, with the data type's default applied. */
  aggregation: string;
  /** The attribute names a weight, so a weighted average can be taken. */
  weighted: boolean;
}

/** What a summary needs to know about a column's attribute. An attribute not yet loaded reads as text. */
export function summaryColumnInfo(attr?: {
  dataType?: string | null;
  aggregationType?: string | null;
  weightAttributeCode?: string | null;
  referenceListCode?: string | null;
} | null): SummaryColumnInfo {
  // A list attribute stores a code: it is grouped and counted, never added up.
  const display = attr?.referenceListCode ? 'text' : attributeDisplayKind({ dataType: attr?.dataType || 'TEXT' });
  return {
    kind: display === 'date' ? 'date' : display === 'text' || display === 'boolean' ? 'text' : 'number',
    aggregation: attributeAggregation(attr?.aggregationType, attr?.dataType),
    weighted: Boolean(attr?.weightAttributeCode),
  };
}

export function aggregatesFor(info: Pick<SummaryColumnInfo, 'kind' | 'weighted'>): ViewAggregate[] {
  if (info.kind === 'number') {
    return ['sum', 'avg', ...(info.weighted ? ['weighted_avg' as const] : []), 'min', 'max', 'count', 'count_distinct'];
  }
  if (info.kind === 'date') return ['min', 'max', 'count', 'count_distinct'];
  return ['count', 'count_distinct'];
}

const REGISTER_AGGREGATES: Record<string, ViewAggregate> = {
  SUM: 'sum', AVG: 'avg', AVERAGE: 'avg', WEIGHTED_AVG: 'weighted_avg', MIN: 'min', MAX: 'max',
  COUNT: 'count', COUNT_DISTINCT: 'count_distinct',
};

/**
 * What a column does when its view becomes a summary: a number takes the total
 * its attribute names, a name or code is counted, anything else groups.
 */
export function defaultSummaryChoice(
  column: Pick<EntityViewColumn, 'field'>,
  info: SummaryColumnInfo,
): Pick<EntityViewColumn, 'group' | 'aggregate'> {
  const code = columnCode(column.field);
  if (code === 'entity_name' || code === 'entity_code') return { aggregate: 'count_distinct' };
  if (info.kind !== 'number') return { group: true };
  const named = REGISTER_AGGREGATES[info.aggregation];
  return { aggregate: named && aggregatesFor(info).includes(named) ? named : 'sum' };
}

/** The same view as a summary. Columns that already say what they do keep it. */
export function toSummary<T extends EntityViewDraft>(view: T, infoOf: (column: EntityViewColumn) => SummaryColumnInfo): T {
  const renamed = new Map<string, string>();
  const columns = view.columns.map((column) => {
    if (column.group || column.aggregate) return column;
    const next = { ...column, ...defaultSummaryChoice(column, infoOf(column)) };
    renamed.set(viewColumnKey(column), viewColumnKey(next));
    return next;
  });
  const keys = new Set(columns.map(viewColumnKey));
  const sort = view.sort
    .map((item) => ({ ...item, field: renamed.get(item.field) ?? item.field }))
    .filter((item) => keys.has(item.field) || item.field === RECORD_COUNT);
  return { ...view, columns, sort };
}

/** The same view with a row for each record: no groups or totals, each attribute once per source. */
export function toRecords<T extends EntityViewDraft>(view: T): T {
  const renamed = new Map<string, string>();
  const seen = new Set<string>();
  const columns: EntityViewColumn[] = [];
  for (const column of view.columns) {
    const field = viewGridField(column);
    renamed.set(viewColumnKey(column), field);
    if (seen.has(field)) continue;
    seen.add(field);
    const { group, aggregate, ...plain } = column;
    // An alias written for a total ("Total par") would mislabel the value itself.
    if (aggregate) delete plain.label;
    columns.push(plain);
  }
  const used = new Set<string>();
  const sort = view.sort
    .map((item) => ({ ...item, field: renamed.get(item.field) ?? item.field }))
    .filter((item) => {
      if (used.has(item.field) || !(seen.has(item.field) || item.field === 'entity_name' || item.field === 'entity_code')) return false;
      used.add(item.field);
      return true;
    });
  return { ...view, columns, sort };
}

/** The records behind a summary's rows: its attributes, one row for each record, name first. */
export function recordsBehind(view: EntityViewDraft): EntityViewDraft {
  const records = toRecords(view);
  const columns = records.columns.some((column) => column.field === 'entity_name')
    ? records.columns
    : [{ field: 'entity_name' }, ...records.columns];
  return { ...records, id: null, viewName: 'Records', description: null, columns, filterId: null };
}

/**
 * The records behind one figure of a summary: their names and that attribute,
 * with the related entities the view already reaches.
 */
export function figureView<T extends EntityViewDraft>(view: T, column: EntityViewColumn | null): T {
  const columns: EntityViewColumn[] = [{ field: 'entity_name' }];
  if (column && column.field !== 'entity_name') {
    columns.push({ field: column.field, ...(column.source ? { source: column.source } : {}) });
  }
  return { ...view, columns, sort: [] };
}

// ---- summary rows ----

/** Keys under which a summary row keeps its identity and its group values as the grid reads them back. */
export const SUMMARY_ROW_KEY = '__key';
export const SUMMARY_ROW_KEYS = '__keys';

export type SummaryRow = Record<string, unknown> & { __key: string; __keys: Array<string | null> };

/** Grid rows of a summary, keyed by column key, with the record count under RECORD_COUNT. */
export function summaryRows(rows: Array<Record<string, any>>, view: Pick<EntityView, 'columns'>): SummaryRow[] {
  return rows.map((row) => {
    const keys: Array<string | null> = Array.isArray(row._keys) ? row._keys : [];
    return {
      ...summaryValues(row, view),
      [SUMMARY_ROW_KEY]: JSON.stringify(keys),
      [SUMMARY_ROW_KEYS]: keys,
    } as SummaryRow;
  });
}

/** A summary row's, or the grand total's, values by column key. */
export function summaryValues(row: Record<string, any>, view: Pick<EntityView, 'columns'>): Record<string, unknown> {
  const out: Record<string, unknown> = { [RECORD_COUNT]: row._count ?? 0 };
  for (const column of view.columns) {
    const key = viewColumnKey(column);
    out[key] = row[key] ?? null;
  }
  return out;
}

// ---- opening rows in another view ----

/** One step from a record to a related one, as the view that grouped by it reached it. */
export interface DrillStep {
  domainCode?: string;
  direction: 'UP' | 'DOWN';
  relationshipCode?: string;
  label?: string;
}

/** A group by field, said without the view's own lookup names so any view of the type can be filtered by it. */
export interface DrillField {
  path: DrillStep[];
  code: string;
  source?: string;
  /** How the filter is named on screen. */
  label: string;
}

export interface ViewDrill {
  /** The view the rows were chosen in. */
  from: string;
  fields: DrillField[];
  /** The chosen rows' group values, one list per row, aligned with fields. Null is blank. */
  keys: Array<Array<string | null>>;
  /** The chosen rows in words, aligned with keys. */
  rows: string[];
  /** The population conditions in use where the rows were chosen. */
  populationConditions: Array<Record<string, any>>;
}

export function drillField(view: Pick<EntityViewDraft, 'lookups'>, column: EntityViewColumn, label: string): DrillField {
  const path: DrillStep[] = [];
  let alias = columnAlias(column.field);
  while (alias) {
    const lookup = view.lookups.find((item) => item.alias === alias);
    if (!lookup) break;
    path.unshift({
      direction: lookup.direction,
      ...(lookup.domainCode ? { domainCode: lookup.domainCode } : {}),
      ...(lookup.relationshipCode ? { relationshipCode: lookup.relationshipCode } : {}),
      ...(lookup.label ? { label: lookup.label } : {}),
    });
    alias = lookup.from || null;
  }
  return { path, code: columnCode(column.field), ...(column.source ? { source: column.source } : {}), label };
}

/**
 * A view's grid request narrowed by the rows chosen on the way to it. Every
 * drill applies. A related entity the view already reaches the same way is
 * filtered where it is, so the view shows only the matching related records;
 * one it does not reach is added for the filter alone and adds no rows.
 */
export function applyDrills(request: ViewGridRequest, drills: ViewDrill[]): ViewGridRequest {
  if (!drills.length) return request;
  const lookups: ViewGridLookup[] = [...request.lookups];
  const keyFilters: Array<{ fields: string[]; keys: Array<Array<string | null>> }> = [];
  const alsoPopulations: Array<Array<Record<string, any>>> = [];
  const seenSets = new Set([JSON.stringify(request.populationConditions ?? [])]);

  const aliasOf = (path: DrillStep[]): string | null => {
    let from: string | null = null;
    let fromDomain = request.domainCode;
    for (const step of path) {
      // A step to the same entity type keeps its direction: that tells a parent from a child.
      const sameType = !step.domainCode || step.domainCode === fromDomain;
      let found = lookups.find((lookup) => (lookup.from || null) === from
        && lookup.domainCode === step.domainCode
        && (lookup.relationshipCode || '') === (step.relationshipCode || '')
        && (!sameType || lookup.direction === step.direction));
      if (!found) {
        found = {
          ...step,
          alias: nextLookupAlias(lookups),
          direction: sameType ? step.direction : 'BOTH',
          each: true,
          ...(from ? { from } : {}),
        };
        lookups.push(found);
      }
      from = found.alias;
      fromDomain = step.domainCode || fromDomain;
    }
    return from;
  };

  for (const drill of drills) {
    if (drill.fields.length && drill.keys.length) {
      const fields = drill.fields.map((field) => {
        const alias = aliasOf(field.path);
        return viewGridField({ field: alias ? `${alias}.${field.code}` : field.code, source: field.source });
      });
      keyFilters.push({ fields, keys: drill.keys });
    }
    const set = JSON.stringify(drill.populationConditions);
    if (drill.populationConditions.length && !seenSets.has(set)) {
      seenSets.add(set);
      alsoPopulations.push(drill.populationConditions);
    }
  }
  return {
    ...request,
    lookups,
    ...(keyFilters.length ? { keyFilters } : {}),
    ...(alsoPopulations.length ? { alsoPopulations } : {}),
  };
}

/** The chosen rows of a drill in a line: "Software · USD", or the first few and how many more. */
export function drillSummary(drill: ViewDrill, limit = 3): string {
  if (!drill.rows.length) return 'every record';
  const shown = drill.rows.slice(0, limit).join('; ');
  const more = drill.rows.length - limit;
  return more > 0 ? `${shown}; and ${more} more` : shown;
}
