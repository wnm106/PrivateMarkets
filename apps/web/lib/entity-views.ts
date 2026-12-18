/**
 * Views: saved data tables that belong to an entity type.
 *
 * A column is an attribute of the view's entity type ("PRICE") or of a related
 * record reached through a lookup ("sec.PRICE"). It reads the golden value
 * unless it names a source; the grid field is then "PRICE@BLOOMBERG".
 * A column with `group` or `aggregate` makes the view a summary (see
 * lib/view-summary.ts). The server checks the same shape in packages/graphql/src/lib/entity-views.ts.
 */

export const GOLDEN = 'GOLDEN';

export interface EntityViewLookup {
  alias: string;
  direction: 'UP' | 'DOWN';
  relationshipCode?: string;
  domainCode?: string;
  from?: string;
  label?: string;
}

export const VIEW_CONDITION_OPERATORS = [
  'equals', 'not_equals', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in',
  'contains', 'starts_with', 'is_null', 'is_not_null',
] as const;
export type ViewConditionOperator = (typeof VIEW_CONDITION_OPERATORS)[number];

/** A rule over one field of a row. The field is a grid field: "[alias.]CODE[@SOURCE]". */
export interface ViewCondition {
  field: string;
  operator: ViewConditionOperator;
  value?: string | number | boolean | Array<string | number>;
}

export const VIEW_TONES = ['positive', 'negative', 'warning', 'info', 'muted'] as const;
export type ViewTone = (typeof VIEW_TONES)[number];

export const VIEW_FORMATS = ['auto', 'money', 'number', 'percent', 'multiple', 'text', 'date'] as const;
export type ViewFormat = (typeof VIEW_FORMATS)[number];

export interface ViewFacet {
  field: string;
  label?: string;
  style?: 'chips' | 'select';
}

export interface ViewKpi {
  label: string;
  field?: string;
  aggregate: ViewAggregate;
  where?: ViewCondition[];
  weightField?: string;
  format?: ViewFormat;
}

export interface ViewHighlightRule {
  id?: string;
  field: string;
  when: ViewCondition[];
  tone: ViewTone;
  badge?: boolean;
}

export const VIEW_DETAIL_KINDS = ['dashboard', 'fields', 'compare', 'related', 'peers'] as const;
export type ViewDetailKind = (typeof VIEW_DETAIL_KINDS)[number];

export interface ViewDetailField {
  field: string;
  label?: string;
  format?: ViewFormat;
}

export interface ViewCompareRow {
  label: string;
  fromField: string;
  toField: string;
  format?: ViewFormat;
  better?: 'up' | 'down' | 'none';
}

export interface ViewDetailSection {
  id?: string;
  title: string;
  kind: ViewDetailKind;
  when?: ViewCondition[];
  fields?: ViewDetailField[];
  rows?: ViewCompareRow[];
  lookup?: string;
  matchField?: string;
  dashboardFamily?: string;
  dashboardCode?: string;
  subjectLookup?: string;
  fromLabel?: string;
  toLabel?: string;
}

export interface EntityViewColumn {
  field: string;
  source?: string;
  label?: string;
  /** Locked to the left edge of the grid. */
  pinned?: boolean;
  /** A group by field of a summary view. */
  group?: boolean;
  /** How a summary view totals this column. */
  aggregate?: ViewAggregate;
  /** Show the column only when at least one visible row matches these conditions. */
  when?: ViewCondition[];
  /** Column set label for a conditional column; derived from the condition when omitted. */
  set?: string;
  /** A heading that groups columns into a section, such as "Security Details". */
  section?: string;
}

export type ViewAggregate = 'sum' | 'avg' | 'weighted_avg' | 'min' | 'max' | 'count' | 'count_distinct';

/** A summary row's count of records, as a column and a sort field. */
export const RECORD_COUNT = '_count';
/** The most orderings a view keeps. */
export const MAX_VIEW_SORTS = 8;

export interface EntityViewSort {
  /** A column's key (see viewColumnKey), or in a summary the record count. */
  field: string;
  dir: 'asc' | 'desc';
}

export interface EntityView {
  id: string;
  domainCode: string;
  viewName: string;
  description?: string | null;
  columns: EntityViewColumn[];
  lookups: EntityViewLookup[];
  sort: EntityViewSort[];
  /** The saved population filter the view opens with. */
  filterId?: string | null;
  facets?: ViewFacet[];
  kpis?: ViewKpi[];
  highlights?: ViewHighlightRule[];
  detail?: ViewDetailSection[];
  rowGroup?: string[];
  displayOrder: number;
  updatedAt?: string | null;
}

export type EntityViewDraft = Omit<EntityView, 'id' | 'displayOrder' | 'updatedAt'> & { id?: string | null; displayOrder?: number };

const VIEW_FIELDS = 'id domainCode viewName description columns lookups sort filterId facets kpis highlights detail rowGroup displayOrder updatedAt';

export const ENTITY_VIEWS_QUERY = `
  query EntityViews($domainCode: String!) {
    entityViews(domainCode: $domainCode) { ${VIEW_FIELDS} }
  }
`;

/** Just enough of every saved view to build the Views tree, grouped by entity type. */
export const VIEW_TREE_QUERY = `
  query ViewTree {
    entityViews { id domainCode viewName displayOrder }
  }
`;

export const SAVE_ENTITY_VIEW_MUTATION = `
  mutation SaveEntityView($id: ID, $input: EntityViewInput!) {
    saveEntityView(id: $id, input: $input) {
      view { ${VIEW_FIELDS} }
      errors { field message code }
    }
  }
`;

export const DELETE_ENTITY_VIEW_MUTATION = `
  mutation DeleteEntityView($id: ID!) {
    deleteEntityView(id: $id) { success errors { field message code } }
  }
`;

/** The field the grid reads for a column. */
export function viewGridField(column: Pick<EntityViewColumn, 'field' | 'source'>): string {
  const source = (column.source || '').trim();
  return source && source !== GOLDEN ? `${column.field}@${source}` : column.field;
}

/** A view with a group by or a total shows summary rows, not a row for each record. */
export function isSummaryView(view: Pick<EntityView, 'columns'>): boolean {
  return (view.columns || []).some((column) => column.group || column.aggregate);
}

/** What names a column in a view: its grid field, plus the total it takes ("PRICE|max"). */
export function viewColumnKey(column: Pick<EntityViewColumn, 'field' | 'source' | 'aggregate'>): string {
  const field = viewGridField(column);
  return column.aggregate ? `${field}|${column.aggregate}` : field;
}

export function columnAlias(field: string): string | null {
  const dot = field.indexOf('.');
  return dot >= 0 ? field.slice(0, dot) : null;
}

export function columnCode(field: string): string {
  const dot = field.indexOf('.');
  return dot >= 0 ? field.slice(dot + 1) : field;
}

/** A lookup as the grid is asked for it. */
export interface ViewGridLookup extends Omit<EntityViewLookup, 'direction'> {
  direction: 'UP' | 'DOWN' | 'BOTH';
  /** A row for every related record, not only the first. */
  each: true;
}

export interface ViewGridRequest {
  start: 'DOMAIN';
  domainCode: string;
  asOfDate: string | null;
  knowledgeDate: string | null;
  lookups: ViewGridLookup[];
  columns: string[];
  sort: EntityViewSort[];
  /** Conditions that narrow the records read (see lib/population-filters.ts). Omitted when there are none. */
  populationConditions?: Array<Record<string, any>>;
  /** A summary: the group by fields and the totals, each record's values counted once. */
  groupBy?: string[];
  metrics?: Array<{ alias: string; field: string; agg: ViewAggregate; weightField?: string }>;
  filters?: Array<{ field: string; op: string; value: unknown }>;
  flat?: boolean;
  recordTotals?: boolean;
  /** Rows chosen in a summary: a record matches one key of every entry (see lib/view-summary.ts). */
  keyFilters?: Array<{ fields: string[]; keys: Array<Array<string | null>> }>;
  /** Further population condition sets, each of which a record must also match. */
  alsoPopulations?: Array<Array<Record<string, any>>>;
  offset: number;
  limit: number;
}

/**
 * The grid request for a view: a row for every related record. A relationship
 * can be stored either way round, so a related type is reached both ways. A
 * lookup back to the type it starts from keeps its direction, which is what
 * tells a parent from a child.
 */
/** The alias a grid field reads from, if it reads a related record ("r1.CODE@WSO" -> "r1"). */
function fieldAlias(field: string): string | null {
  const base = field.split('@')[0];
  return columnAlias(base);
}

/**
 * Fields the view's presentation reads besides its columns: conditions on
 * columns, filter tree fields, KPI cards, cell highlights and row detail.
 * They are requested with the view so the grid rows carry what the rules test.
 */
export function viewAuxFields(
  view: Pick<EntityView, 'columns' | 'facets' | 'kpis' | 'highlights' | 'detail' | 'rowGroup'>,
): string[] {
  const out = new Set<string>();
  const add = (field?: string) => { if (field && field.trim()) out.add(field.trim()); };
  for (const field of view.rowGroup || []) add(field);
  const addConditions = (conditions?: ViewCondition[]) => {
    for (const condition of conditions || []) add(condition.field);
  };
  for (const column of view.columns || []) addConditions(column.when);
  for (const facet of view.facets || []) add(facet.field);
  for (const kpi of view.kpis || []) { add(kpi.field); add(kpi.weightField); addConditions(kpi.where); }
  for (const rule of view.highlights || []) { add(rule.field); addConditions(rule.when); }
  for (const section of view.detail || []) {
    addConditions(section.when);
    for (const field of section.fields || []) if (section.kind === 'fields') add(field.field);
    for (const row of section.rows || []) { add(row.fromField); add(row.toField); }
    if (section.kind === 'peers') add(section.matchField);
    if (section.kind === 'dashboard' && section.subjectLookup) add(`${section.subjectLookup}.entity_id`);
  }
  return [...out];
}

export function viewGridRequest(
  view: Pick<EntityView, 'domainCode' | 'columns' | 'lookups' | 'sort' | 'facets' | 'kpis' | 'highlights' | 'detail' | 'rowGroup'>,
  dates: { asOfDate?: string | null; knowledgeDate?: string | null },
  limit = 10000,
  populationConditions: Array<Record<string, any>> = [],
): ViewGridRequest {
  const saved = view.lookups || [];
  const lookups = saved.map((lookup): ViewGridLookup => {
    const from = lookup.from ? saved.find((other) => other.alias === lookup.from)?.domainCode : view.domainCode;
    const sameType = !lookup.domainCode || lookup.domainCode === from;
    return { ...lookup, direction: sameType ? lookup.direction : 'BOTH', each: true };
  });
  const base = {
    start: 'DOMAIN' as const,
    domainCode: view.domainCode,
    asOfDate: dates.asOfDate || null,
    knowledgeDate: dates.knowledgeDate || null,
    lookups,
    ...(populationConditions.length ? { populationConditions } : {}),
    offset: 0,
    limit,
  };
  if (isSummaryView(view)) {
    const keys = new Set([RECORD_COUNT, ...view.columns.map(viewColumnKey)]);
    const kpiMetrics = (view.kpis || []).flatMap((kpi, index) => (
      !kpi.field && kpi.aggregate !== 'count' && kpi.aggregate !== 'count_distinct'
        ? []
        : [{
          alias: kpiMetricAlias(index),
          field: kpi.field || 'entity_id',
          agg: !kpi.field ? 'count_distinct' as const : kpi.aggregate,
          ...(kpi.weightField ? { weightField: kpi.weightField } : {}),
        }]
    ));
    return {
      ...base,
      columns: [],
      groupBy: view.columns.filter((column) => column.group).map(viewGridField),
      metrics: [
        ...view.columns.flatMap((column) => (column.aggregate
          ? [{ alias: viewColumnKey(column), field: viewGridField(column), agg: column.aggregate }]
          : [])),
        ...kpiMetrics,
      ],
      flat: true,
      recordTotals: true,
      // With no ordering the grid orders the rows by their group values.
      sort: (view.sort || []).filter((item) => keys.has(item.field)).map((item) => ({ field: item.field, dir: item.dir })),
    };
  }
  const exposed = (view.columns || []).map(viewGridField);
  const fields = [...new Set([...exposed, ...viewAuxFields(view)])];
  const builtins = new Set(['entity_code', 'entity_name']);
  const aliases = [...new Set([...fields, ...exposed].map(fieldAlias).filter((alias): alias is string => !!alias))];
  // The related record on each row, so a cell can open that record's sources.
  const recordFields = aliases.flatMap((alias) => [`${alias}.entity_id`, `${alias}.entity_name`]);
  return {
    ...base,
    columns: [...new Set([...fields.filter((field) => !builtins.has(field)), ...recordFields])],
    sort: (view.sort && view.sort.length ? view.sort : [{ field: 'entity_name', dir: 'asc' as const }])
      .map((item) => ({ field: item.field, dir: item.dir })),
  };
}

/** The metric alias a summary request uses for the KPI card at this index. */
export function kpiMetricAlias(index: number): string {
  return `__kpi:${index}`;
}

/** The related record a cell's value came from. */
export interface ViewCellRecord {
  id: string;
  name: string;
}

/** Key under which a view row keeps, per related column, the record its value came from. */
export const VIEW_ROW_RECORDS = '__records';
/** Key under which a view row keeps its own identity: its record and the related records on it. */
export const VIEW_ROW_KEY = '__key';

/**
 * Grid rows keyed by grid field. A record with several related records has a row
 * for each, and each related column notes which record that row shows.
 */
export function viewRows(
  rows: Array<Record<string, unknown>>,
  view: Pick<EntityView, 'columns'>,
): Array<Record<string, unknown>> {
  const fields = (view.columns || []).map(viewGridField);
  const text = (value: unknown) => (value == null ? '' : String(value));
  return rows.map((row) => {
    // Related records present on the grid row, including fields only a
    // condition, highlight, KPI or detail section reads.
    const related = new Map<string, { id: string; name: string; fieldId: string; fieldName: string }>();
    for (const key of Object.keys(row)) {
      const match = key.match(/^([A-Za-z_][A-Za-z0-9_]*)\.(entity_id|entity_name)$/);
      if (!match) continue;
      const alias = match[1];
      const entry = related.get(alias) || { id: '', name: '', fieldId: key, fieldName: `${alias}.entity_name` };
      if (match[2] === 'entity_id') { entry.id = text(row[key]); entry.fieldId = key; }
      else { entry.name = text(row[key]); entry.fieldName = key; }
      related.set(alias, entry);
    }
    const aliasNames = [...new Set([
      ...fields.map((field) => fieldAlias(field)).filter((alias): alias is string => !!alias),
      ...related.keys(),
    ])].filter((alias) => related.has(alias));
    const next: Record<string, unknown> = {
      entity_id: row.entity_id,
      entity_code: row.entity_code,
      entity_name: row.entity_name,
      [VIEW_ROW_KEY]: [row.entity_id, ...aliasNames.map((alias) => row[`${alias}.entity_id`])].map(text).join('|'),
    };
    // Keep every value the grid returned, hidden condition fields and a
    // related record's name included.
    for (const [key, value] of Object.entries(row)) {
      if (key in next) continue;
      next[key] = value ?? null;
    }
    const records: Record<string, ViewCellRecord> = {};
    for (const field of fields) {
      next[field] = row[field] ?? null;
      const alias = columnAlias(field.split('@')[0]);
      if (alias) {
        const id = text(row[`${alias}.entity_id`]);
        if (id) records[field] = { id, name: text(row[`${alias}.entity_name`]) };
      }
    }
    for (const key of Object.keys(row)) {
      const base = key.split('@')[0];
      const alias = columnAlias(base);
      if (!alias) continue;
      const record = related.get(alias);
      if (record?.id) records[key] = { id: record.id, name: record.name };
    }
    if (Object.keys(records).length) next[VIEW_ROW_RECORDS] = records;
    return next;
  });
}

/** The record a cell's value belongs to: the row's own, or the related one. */
export function viewCellOwner(row: Record<string, unknown>, field: string): string {
  if (!columnAlias(field.split('@')[0])) return String(row.entity_id ?? '');
  return (row[VIEW_ROW_RECORDS] as Record<string, ViewCellRecord> | undefined)?.[field]?.id ?? '';
}

/** The next free lookup alias, such as r1, r2. */
export function nextLookupAlias(lookups: Array<Pick<EntityViewLookup, 'alias'>>): string {
  const used = new Set(lookups.map((lookup) => lookup.alias));
  let index = 1;
  while (used.has(`r${index}`)) index += 1;
  return `r${index}`;
}

/** Remove a lookup, every lookup chained from it, and their columns. */
export function withoutLookup<T extends Pick<EntityView, 'lookups' | 'columns' | 'sort'>>(view: T, alias: string): T {
  const removed = new Set([alias]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const lookup of view.lookups) {
      if (lookup.from && removed.has(lookup.from) && !removed.has(lookup.alias)) {
        removed.add(lookup.alias);
        grew = true;
      }
    }
  }
  const columns = view.columns.filter((column) => !removed.has(columnAlias(column.field) || ''));
  const kept = new Set([RECORD_COUNT, ...columns.map(viewColumnKey)]);
  return {
    ...view,
    lookups: view.lookups.filter((lookup) => !removed.has(lookup.alias)),
    columns,
    sort: view.sort.filter((item) => kept.has(item.field) || item.field === 'entity_code' || item.field === 'entity_name'),
  };
}

export interface ViewRelationshipType {
  relationshipCode: string;
  relationshipName?: string | null;
  parentDomainCode?: string | null;
  childDomainCode?: string | null;
  isActive?: boolean | null;
}

export interface RelatedEntity {
  domainCode: string;
  label: string;
  /** The way the relationship is defined. The grid also walks the other way. */
  direction: 'UP' | 'DOWN';
}

function titleCase(code: string): string {
  return code.toLowerCase().split('_').filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/**
 * The entity types related to one entity type, once each.
 *
 * A view reaches a related entity by its type, not by one relationship code:
 * links can be stored under either of two codes, or the other way round from
 * the definition, and the grid finds them all when the lookup names only the
 * related type and is read both ways (see viewGridRequest).
 */
export function relatedEntities(
  domainCode: string,
  types: ViewRelationshipType[],
  names: Record<string, string> = {},
): RelatedEntity[] {
  const found = new Map<string, RelatedEntity>();
  for (const type of types) {
    if (type.isActive === false) continue;
    if (type.childDomainCode === domainCode && type.parentDomainCode && type.parentDomainCode !== domainCode) {
      found.set(type.parentDomainCode, { domainCode: type.parentDomainCode, label: names[type.parentDomainCode] || titleCase(type.parentDomainCode), direction: 'UP' });
    }
    if (type.parentDomainCode === domainCode && type.childDomainCode && type.childDomainCode !== domainCode && !found.has(type.childDomainCode)) {
      found.set(type.childDomainCode, { domainCode: type.childDomainCode, label: names[type.childDomainCode] || titleCase(type.childDomainCode), direction: 'DOWN' });
    }
  }
  return [...found.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** The lookup that reaches this related entity from `from` (a lookup alias, or the view's own records). */
export function findLookup(
  view: Pick<EntityView, 'lookups'>,
  from: string | null,
  domainCode: string,
): EntityViewLookup | null {
  return view.lookups.find((lookup) => (lookup.from || null) === from && lookup.domainCode === domainCode) || null;
}

/** Add a lookup for a related entity unless the view already has one. */
export function ensureLookup<T extends Pick<EntityView, 'lookups'>>(
  view: T,
  from: string | null,
  entity: RelatedEntity,
): { view: T; alias: string } {
  const existing = findLookup(view, from, entity.domainCode);
  if (existing) return { view, alias: existing.alias };
  const alias = nextLookupAlias(view.lookups);
  const lookup: EntityViewLookup = {
    alias,
    direction: entity.direction,
    domainCode: entity.domainCode,
    label: entity.label,
    ...(from ? { from } : {}),
  };
  return { view: { ...view, lookups: [...view.lookups, lookup] }, alias };
}

/** Drop lookups no column uses, keeping the ones a used lookup starts from. */
export function pruneLookups<T extends Pick<EntityView, 'lookups' | 'columns'>>(view: T): T {
  const keep = new Set<string>();
  for (const column of view.columns) {
    let alias = columnAlias(column.field);
    while (alias && !keep.has(alias)) {
      keep.add(alias);
      alias = view.lookups.find((lookup) => lookup.alias === alias)?.from || null;
    }
  }
  return { ...view, lookups: view.lookups.filter((lookup) => keep.has(lookup.alias)) };
}
