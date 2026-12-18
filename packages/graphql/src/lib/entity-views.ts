/**
 * Views: saved data tables that belong to an entity type.
 *
 * A view column names an attribute of the view's entity type ("PRICE") or of a
 * related record reached through a lookup ("sec.PRICE"). It reads the golden
 * value unless it names a source, in which case the grid field is
 * "PRICE@BLOOMBERG" and reporting.grid reads the value that source supplied.
 *
 * A column may instead be a group by field or a total, which makes the view a
 * summary: then every column is one or the other, and reporting.grid returns a
 * row for each combination of group values.
 *
 * A view also carries its presentation: conditional columns and column sets,
 * filter facets, KPI cards, highlight rules and row detail sections. All of it
 * is data over fields the view can reach; no attribute code is hard-coded here.
 */

export interface EntityViewLookup {
  alias: string;
  direction: 'UP' | 'DOWN';
  relationshipCode?: string;
  domainCode?: string;
  /** Alias of an earlier lookup to start from. Omit to start from the view's own records. */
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
  /** Omit for a record count. */
  field?: string;
  aggregate: ViewAggregate;
  where?: ViewCondition[];
  /** Weight field for weighted_avg; the attribute's own weight is used when omitted. */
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
  /** A grid field for fields, or an attribute code (or entity_name/entity_code) for a related list. */
  field: string;
  label?: string;
  format?: ViewFormat;
}

export interface ViewCompareRow {
  label: string;
  fromField: string;
  toField: string;
  format?: ViewFormat;
  /** Which direction is good: up (higher is better), down (lower is better) or none (never coloured). */
  better?: 'up' | 'down' | 'none';
}

export interface ViewDetailSection {
  id?: string;
  title: string;
  kind: ViewDetailKind;
  /** Only applies to rows that match. Omitted means every row. */
  when?: ViewCondition[];
  /** fields: the fields shown; related/peers: the list columns. */
  fields?: ViewDetailField[];
  /** compare rows. */
  rows?: ViewCompareRow[];
  /** related: the lookup alias whose records are listed. */
  lookup?: string;
  /** peers: the field whose value another record of the same type must share. */
  matchField?: string;
  /** dashboard: resolve the dashboard in this family from the subject record's facts. */
  dashboardFamily?: string;
  /** dashboard: show this exact dashboard instead of resolving a family. */
  dashboardCode?: string;
  /** dashboard: open the dashboard on a related record reached by this view lookup instead of the row record. */
  subjectLookup?: string;
  fromLabel?: string;
  toLabel?: string;
}

export interface EntityViewColumn {
  /** Attribute code, entity_code or entity_name, optionally prefixed "<alias>." */
  field: string;
  /** Source code to read instead of the golden value. Omit for golden. */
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

export const VIEW_AGGREGATES = ['sum', 'avg', 'weighted_avg', 'min', 'max', 'count', 'count_distinct'] as const;
export type ViewAggregate = (typeof VIEW_AGGREGATES)[number];
/** A summary row's count of records, as a sort field. */
export const RECORD_COUNT = '_count';

export interface EntityViewSort {
  /** A column's key (see viewColumnKey), or in a summary the record count. */
  field: string;
  dir: 'asc' | 'desc';
}

export interface EntityViewInput {
  domainCode: string;
  viewName: string;
  description?: string | null;
  columns: EntityViewColumn[];
  lookups: EntityViewLookup[];
  sort: EntityViewSort[];
  /** The saved population filter the view opens with. */
  filterId?: string | null;
  displayOrder?: number | null;
  facets: ViewFacet[];
  kpis: ViewKpi[];
  highlights: ViewHighlightRule[];
  detail: ViewDetailSection[];
  /** Grid row grouping in a records view: column grid fields, outer group first. */
  rowGroup: string[];
}

export interface ViewValidationError {
  field: string;
  message: string;
  code: string;
}

export const MAX_VIEW_COLUMNS = 80;
export const MAX_VIEW_LOOKUPS = 6;
export const MAX_VIEW_SORTS = 8;
export const MAX_VIEW_FACETS = 8;
export const MAX_VIEW_KPIS = 12;
export const MAX_VIEW_HIGHLIGHTS = 40;
export const MAX_VIEW_DETAIL_SECTIONS = 4;
export const MAX_VIEW_CONDITIONS = 6;
export const MAX_VIEW_DETAIL_FIELDS = 30;
export const MAX_VIEW_COMPARE_ROWS = 20;

const ALIAS = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ATTRIBUTE = /^[A-Za-z0-9_-]+$/;
const SOURCE = /^[A-Za-z0-9_-]+$/;
const BUILTINS = new Set(['entity_code', 'entity_name']);
const OPERATORS = new Set<string>(VIEW_CONDITION_OPERATORS);
const TONES = new Set<string>(VIEW_TONES);
const FORMATS = new Set<string>(VIEW_FORMATS);
const DETAIL_KINDS = new Set<string>(VIEW_DETAIL_KINDS);

/** The field the grid reads for a column: "[alias.]CODE" or "[alias.]CODE@SOURCE". */
export function viewGridField(column: Pick<EntityViewColumn, 'field' | 'source'>): string {
  const source = (column.source || '').trim();
  return source ? `${column.field}@${source}` : column.field;
}

/** What names a column in a view: its grid field, plus the total it takes ("PRICE|max"). */
export function viewColumnKey(column: Pick<EntityViewColumn, 'field' | 'source' | 'aggregate'>): string {
  const field = viewGridField(column);
  return column.aggregate ? `${field}|${column.aggregate}` : field;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function invalid(field: string, message: string): ViewValidationError {
  return { field, message, code: 'VALIDATION_ERROR' };
}

/** A field a condition, facet or card reads: "[alias.]CODE[@SOURCE]". */
function normalizeConditionField(raw: unknown, aliases: Set<string>): { field?: string; error?: string } {
  const value = text(raw);
  if (!value) return { error: 'Choose a field.' };
  const at = value.indexOf('@');
  const base = at >= 0 ? value.slice(0, at) : value;
  const source = at >= 0 ? value.slice(at + 1) : '';
  if (at >= 0 && (!source || !SOURCE.test(source))) return { error: `Field ${value} names a source that is not a source code.` };
  const dot = base.indexOf('.');
  const alias = dot >= 0 ? base.slice(0, dot) : '';
  const code = dot >= 0 ? base.slice(dot + 1) : base;
  if (alias && !aliases.has(alias)) return { error: `Field ${value} uses a related entity the view does not define.` };
  if (!BUILTINS.has(code) && !ATTRIBUTE.test(code)) return { error: `Field ${value} does not name an attribute.` };
  if (source && BUILTINS.has(code)) return { error: `Field ${value} is a record name or code and has no source.` };
  return { field: `${alias ? `${alias}.` : ''}${code}${source ? `@${source}` : ''}` };
}

/** A plain attribute code of a related list, optionally with @SOURCE. */
function normalizePlainField(raw: unknown): { field?: string; error?: string } {
  const value = text(raw);
  if (!value) return { error: 'Choose a field.' };
  const at = value.indexOf('@');
  const code = at >= 0 ? value.slice(0, at) : value;
  const source = at >= 0 ? value.slice(at + 1) : '';
  if (at >= 0 && (!source || !SOURCE.test(source))) return { error: `Field ${value} names a source that is not a source code.` };
  if (code.includes('.') || (!BUILTINS.has(code) && !ATTRIBUTE.test(code))) {
    return { error: `Field ${value} does not name an attribute.` };
  }
  if (source && BUILTINS.has(code)) return { error: `Field ${value} is a record name or code and has no source.` };
  return { field: `${code}${source ? `@${source}` : ''}` };
}

function normalizeConditions(
  raw: unknown,
  aliases: Set<string>,
  where: string,
  errors: ViewValidationError[],
  required = false,
): ViewCondition[] {
  if (raw == null) {
    if (required) errors.push(invalid(where, 'Add at least one condition.'));
    return [];
  }
  if (!Array.isArray(raw)) {
    errors.push(invalid(where, 'Conditions must be a list.'));
    return [];
  }
  if (raw.length > MAX_VIEW_CONDITIONS) {
    errors.push(invalid(where, `A rule can have at most ${MAX_VIEW_CONDITIONS} conditions.`));
  }
  if (required && raw.length === 0) errors.push(invalid(where, 'Add at least one condition.'));
  const conditions: ViewCondition[] = [];
  raw.slice(0, MAX_VIEW_CONDITIONS).forEach((item, index) => {
    const at = `${where}[${index}]`;
    const field = normalizeConditionField(item?.field, aliases);
    if (field.error) { errors.push(invalid(at, field.error)); return; }
    const operator = text(item?.operator) as ViewConditionOperator;
    if (!OPERATORS.has(operator)) {
      errors.push(invalid(at, `Condition ${index + 1} asks for an operator that does not exist: ${operator || '(blank)'}.`));
      return;
    }
    const condition: ViewCondition = { field: field.field!, operator };
    if (operator === 'is_null' || operator === 'is_not_null') {
      conditions.push(condition);
      return;
    }
    const value = item?.value;
    if (operator === 'in' || operator === 'not_in') {
      let list: Array<string | number> = [];
      if (Array.isArray(value)) {
        list = value
          .filter((entry: unknown) => typeof entry === 'string' || typeof entry === 'number')
          .map((entry: string | number) => (typeof entry === 'string' ? entry.trim() : entry))
          .filter((entry: string | number) => entry !== '');
      } else if (typeof value === 'string') {
        list = value.split(',').map((entry) => entry.trim()).filter(Boolean);
      } else if (typeof value === 'number') {
        list = [value];
      }
      if (list.length === 0) { errors.push(invalid(at, `Condition ${index + 1} needs at least one value.`)); return; }
      condition.value = list;
    } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      if (typeof value === 'string' && !value.trim()) {
        errors.push(invalid(at, `Condition ${index + 1} needs a value.`));
        return;
      }
      condition.value = typeof value === 'string' ? value.trim() : value;
    } else {
      errors.push(invalid(at, `Condition ${index + 1} needs a value.`));
      return;
    }
    conditions.push(condition);
  });
  return conditions;
}

function normalizeFormat(raw: unknown): ViewFormat | undefined {
  const value = text(raw).toLowerCase();
  return FORMATS.has(value) ? (value as ViewFormat) : undefined;
}

/** Clean a view definition and list what is wrong with it. */
export function normalizeEntityView(raw: any): { value: EntityViewInput; errors: ViewValidationError[] } {
  const errors: ViewValidationError[] = [];
  const domainCode = text(raw?.domainCode);
  const viewName = text(raw?.viewName);
  if (!domainCode) errors.push(invalid('domainCode', 'Choose the entity type the view belongs to.'));
  if (!viewName) errors.push(invalid('viewName', 'Give the view a name.'));
  if (viewName.length > 200) errors.push(invalid('viewName', 'Keep the name under 200 characters.'));

  const lookups: EntityViewLookup[] = [];
  const aliases = new Set<string>();
  const rawLookups: any[] = Array.isArray(raw?.lookups) ? raw.lookups : [];
  if (rawLookups.length > MAX_VIEW_LOOKUPS) {
    errors.push(invalid('lookups', `A view can reach at most ${MAX_VIEW_LOOKUPS} related entity types.`));
  }
  rawLookups.slice(0, MAX_VIEW_LOOKUPS).forEach((item, index) => {
    const alias = text(item?.alias);
    const direction = text(item?.direction).toUpperCase();
    const from = text(item?.from);
    const where = `lookups[${index}]`;
    if (!ALIAS.test(alias)) {
      errors.push(invalid(where, `Related entity ${index + 1} needs a short name of letters, digits and _.`));
      return;
    }
    if (aliases.has(alias)) {
      errors.push(invalid(where, `Two related entities are both called ${alias}.`));
      return;
    }
    if (direction !== 'UP' && direction !== 'DOWN') {
      errors.push(invalid(where, `Related entity ${alias} needs a direction.`));
      return;
    }
    if (from && !aliases.has(from)) {
      errors.push(invalid(where, `Related entity ${alias} starts from ${from}, which is not listed before it.`));
      return;
    }
    aliases.add(alias);
    lookups.push({
      alias,
      direction,
      ...(text(item?.relationshipCode) ? { relationshipCode: text(item.relationshipCode) } : {}),
      ...(text(item?.domainCode) ? { domainCode: text(item.domainCode) } : {}),
      ...(from ? { from } : {}),
      ...(text(item?.label) ? { label: text(item.label).slice(0, 200) } : {}),
    });
  });

  const columns: EntityViewColumn[] = [];
  const seen = new Set<string>();
  const rawColumns: any[] = Array.isArray(raw?.columns) ? raw.columns : [];
  if (rawColumns.length === 0) errors.push(invalid('columns', 'Add at least one column.'));
  if (rawColumns.length > MAX_VIEW_COLUMNS) {
    errors.push(invalid('columns', `A view can have at most ${MAX_VIEW_COLUMNS} columns.`));
  }
  rawColumns.slice(0, MAX_VIEW_COLUMNS).forEach((item, index) => {
    const field = text(item?.field);
    const source = text(item?.source);
    const where = `columns[${index}]`;
    const dot = field.indexOf('.');
    const alias = dot >= 0 ? field.slice(0, dot) : '';
    const code = dot >= 0 ? field.slice(dot + 1) : field;
    if (alias && !aliases.has(alias)) {
      errors.push(invalid(where, `Column ${field} uses a related entity the view does not define.`));
      return;
    }
    if (!BUILTINS.has(code) && !ATTRIBUTE.test(code)) {
      errors.push(invalid(where, `Column ${index + 1} does not name an attribute.`));
      return;
    }
    if (source && (BUILTINS.has(code) || !SOURCE.test(source))) {
      errors.push(invalid(where, BUILTINS.has(code)
        ? `Column ${field} is the record's own ${code === 'entity_code' ? 'code' : 'name'} and has no source.`
        : `Column ${field} names a source that is not a source code.`));
      return;
    }
    const aggregate = text(item?.aggregate).toLowerCase();
    const group = item?.group === true;
    if (aggregate && !VIEW_AGGREGATES.includes(aggregate as ViewAggregate)) {
      errors.push(invalid(where, `Column ${field} asks for a total that does not exist: ${aggregate}.`));
      return;
    }
    if (aggregate && group) {
      errors.push(invalid(where, `Column ${field} is both a group by and a total. Choose one.`));
      return;
    }
    if (aggregate && BUILTINS.has(code) && aggregate !== 'count' && aggregate !== 'count_distinct') {
      errors.push(invalid(where, `Column ${field} can only be counted.`));
      return;
    }
    const when = item?.when == null ? [] : normalizeConditions(item.when, aliases, `${where}.when`, errors);
    const column: EntityViewColumn = {
      field,
      ...(source ? { source } : {}),
      ...(text(item?.label) ? { label: text(item.label).slice(0, 200) } : {}),
      ...(item?.pinned === true ? { pinned: true } : {}),
      ...(group ? { group: true } : {}),
      ...(aggregate ? { aggregate: aggregate as ViewAggregate } : {}),
      ...(when.length ? { when } : {}),
      ...(text(item?.set) ? { set: text(item.set).slice(0, 80) } : {}),
      ...(text(item?.section) ? { section: text(item.section).slice(0, 80) } : {}),
    };
    const key = viewColumnKey(column);
    if (seen.has(key)) {
      errors.push(invalid(where, `Column ${key} is listed twice.`));
      return;
    }
    seen.add(key);
    columns.push(column);
  });

  const summary = columns.some((column) => column.group || column.aggregate);
  if (summary) {
    const plain = columns.filter((column) => !column.group && !column.aggregate);
    if (plain.length) {
      errors.push(invalid('columns', `In a summary every column is a group by or a total. Choose one for ${plain.map(viewGridField).join(', ')}.`));
    }
  }

  // A summary orders by its own columns and the record count; a list may also order by the record's name or code.
  const sortable = (field: string) => seen.has(field) || (summary ? field === RECORD_COUNT : BUILTINS.has(field));
  const sort: EntityViewSort[] = [];
  const rawSort: any[] = Array.isArray(raw?.sort) ? raw.sort : [];
  for (const item of rawSort) {
    const field = text(item?.field);
    if (!field || !sortable(field) || sort.some((other) => other.field === field)) continue;
    sort.push({ field, dir: text(item?.dir).toLowerCase() === 'desc' ? 'desc' : 'asc' });
    if (sort.length === MAX_VIEW_SORTS) break;
  }

  // ---- filter tree fields (facets) ----
  const facets: ViewFacet[] = [];
  const rawFacets: any[] = Array.isArray(raw?.facets) ? raw.facets : [];
  if (raw?.facets != null && !Array.isArray(raw.facets)) errors.push(invalid('facets', 'Filter tree fields must be a list.'));
  if (rawFacets.length > MAX_VIEW_FACETS) errors.push(invalid('facets', `A view can offer at most ${MAX_VIEW_FACETS} filter tree fields.`));
  const seenFacets = new Set<string>();
  rawFacets.slice(0, MAX_VIEW_FACETS).forEach((item, index) => {
    const where = `facets[${index}]`;
    const field = normalizeConditionField(item?.field, aliases);
    if (field.error) { errors.push(invalid(where, field.error)); return; }
    if (seenFacets.has(field.field!)) { errors.push(invalid(where, `Filter field ${field.field} is listed twice.`)); return; }
    seenFacets.add(field.field!);
    facets.push({
      field: field.field!,
      ...(text(item?.label) ? { label: text(item.label).slice(0, 120) } : {}),
      ...(text(item?.style).toLowerCase() === 'select' ? { style: 'select' as const } : {}),
    });
  });

  // ---- KPI cards ----
  const kpis: ViewKpi[] = [];
  const rawKpis: any[] = Array.isArray(raw?.kpis) ? raw.kpis : [];
  if (raw?.kpis != null && !Array.isArray(raw.kpis)) errors.push(invalid('kpis', 'KPI cards must be a list.'));
  if (rawKpis.length > MAX_VIEW_KPIS) errors.push(invalid('kpis', `A view can show at most ${MAX_VIEW_KPIS} KPI cards.`));
  rawKpis.slice(0, MAX_VIEW_KPIS).forEach((item, index) => {
    const where = `kpis[${index}]`;
    const label = text(item?.label);
    if (!label) { errors.push(invalid(where, `KPI ${index + 1} needs a label.`)); return; }
    const aggregate = text(item?.aggregate).toLowerCase();
    if (!VIEW_AGGREGATES.includes(aggregate as ViewAggregate)) {
      errors.push(invalid(where, `KPI ${label} asks for a total that does not exist: ${aggregate || '(blank)'}.`));
      return;
    }
    let field: string | undefined;
    if (text(item?.field)) {
      const parsed = normalizeConditionField(item.field, aliases);
      if (parsed.error) { errors.push(invalid(where, parsed.error)); return; }
      field = parsed.field;
    }
    if (!field && aggregate !== 'count' && aggregate !== 'count_distinct') {
      errors.push(invalid(where, `KPI ${label} needs a field for ${aggregate}.`));
      return;
    }
    let weightField: string | undefined;
    if (text(item?.weightField)) {
      const parsed = normalizeConditionField(item.weightField, aliases);
      if (parsed.error) { errors.push(invalid(where, parsed.error)); return; }
      weightField = parsed.field;
    }
    const whereConditions = normalizeConditions(item?.where, aliases, `${where}.where`, errors);
    const format = normalizeFormat(item?.format);
    kpis.push({
      label: label.slice(0, 120),
      ...(field ? { field } : {}),
      aggregate: aggregate as ViewAggregate,
      ...(whereConditions.length ? { where: whereConditions } : {}),
      ...(weightField ? { weightField } : {}),
      ...(format ? { format } : {}),
    });
  });

  // ---- cell highlight rules ----
  const highlights: ViewHighlightRule[] = [];
  const rawHighlights: any[] = Array.isArray(raw?.highlights) ? raw.highlights : [];
  if (raw?.highlights != null && !Array.isArray(raw.highlights)) errors.push(invalid('highlights', 'Highlight rules must be a list.'));
  if (rawHighlights.length > MAX_VIEW_HIGHLIGHTS) errors.push(invalid('highlights', `A view can have at most ${MAX_VIEW_HIGHLIGHTS} highlight rules.`));
  rawHighlights.slice(0, MAX_VIEW_HIGHLIGHTS).forEach((item, index) => {
    const where = `highlights[${index}]`;
    const field = normalizeConditionField(item?.field, aliases);
    if (field.error) { errors.push(invalid(where, field.error)); return; }
    const when = normalizeConditions(item?.when, aliases, `${where}.when`, errors, true);
    const tone = text(item?.tone).toLowerCase();
    if (!TONES.has(tone)) {
      errors.push(invalid(where, `Highlight ${index + 1} asks for a tone that does not exist: ${tone || '(blank)'}.`));
      return;
    }
    if (!when.length) return;
    highlights.push({
      ...(text(item?.id) ? { id: text(item.id).slice(0, 80) } : {}),
      field: field.field!,
      when,
      tone: tone as ViewTone,
      ...(item?.badge === true ? { badge: true } : {}),
    });
  });

  // ---- row detail sections ----
  const detail: ViewDetailSection[] = [];
  const rawDetail: any[] = Array.isArray(raw?.detail) ? raw.detail : [];
  if (raw?.detail != null && !Array.isArray(raw.detail)) errors.push(invalid('detail', 'Row detail must be a list of sections.'));
  if (rawDetail.length > MAX_VIEW_DETAIL_SECTIONS) {
    errors.push(invalid('detail', `Row detail can have at most ${MAX_VIEW_DETAIL_SECTIONS} sections.`));
  }
  rawDetail.slice(0, MAX_VIEW_DETAIL_SECTIONS).forEach((item, index) => {
    const where = `detail[${index}]`;
    const title = text(item?.title);
    if (!title) { errors.push(invalid(where, `Detail section ${index + 1} needs a title.`)); return; }
    const kind = text(item?.kind).toLowerCase();
    if (!DETAIL_KINDS.has(kind)) {
      errors.push(invalid(where, `Detail section ${title} asks for a kind that does not exist: ${kind || '(blank)'}.`));
      return;
    }
    const when = normalizeConditions(item?.when, aliases, `${where}.when`, errors);
    const section: ViewDetailSection = {
      ...(text(item?.id) ? { id: text(item.id).slice(0, 80) } : {}),
      title: title.slice(0, 120),
      kind: kind as ViewDetailKind,
      ...(when.length ? { when } : {}),
    };
    if (kind === 'dashboard') {
      const family = text(item?.dashboardFamily).toUpperCase();
      const code = text(item?.dashboardCode).toUpperCase();
      if (!family && !code) {
        errors.push(invalid(where, `Detail section ${title} needs a dashboard family or a dashboard code.`));
        return;
      }
      if (family && !ATTRIBUTE.test(family)) {
        errors.push(invalid(where, `Dashboard family ${family} needs letters, digits and _.`));
        return;
      }
      if (code && !ATTRIBUTE.test(code)) {
        errors.push(invalid(where, `Dashboard code ${code} needs letters, digits and _.`));
        return;
      }
      if (family) section.dashboardFamily = family;
      if (code) section.dashboardCode = code;
      const subjectLookup = text(item?.subjectLookup);
      if (subjectLookup) {
        if (!aliases.has(subjectLookup)) {
          errors.push(invalid(where, `Detail section ${title} names a related entity the view does not define: ${subjectLookup}.`));
          return;
        }
        section.subjectLookup = subjectLookup;
      }
      detail.push(section);
      return;
    }
    if (kind === 'fields' || kind === 'related' || kind === 'peers') {
      const rawFields: any[] = Array.isArray(item?.fields) ? item.fields : [];
      if (rawFields.length === 0) { errors.push(invalid(where, `Detail section ${title} needs at least one field.`)); return; }
      if (rawFields.length > MAX_VIEW_DETAIL_FIELDS) {
        errors.push(invalid(where, `Detail section ${title} can show at most ${MAX_VIEW_DETAIL_FIELDS} fields.`));
      }
      const list: ViewDetailField[] = [];
      const seenList = new Set<string>();
      rawFields.slice(0, MAX_VIEW_DETAIL_FIELDS).forEach((col, colIndex) => {
        const colWhere = `${where}.fields[${colIndex}]`;
        const parsed = kind === 'fields'
          ? normalizeConditionField(col?.field, aliases)
          : normalizePlainField(col?.field);
        if (parsed.error) { errors.push(invalid(colWhere, parsed.error)); return; }
        if (seenList.has(parsed.field!)) { errors.push(invalid(colWhere, `Detail section ${title} lists ${parsed.field} twice.`)); return; }
        seenList.add(parsed.field!);
        const format = normalizeFormat(col?.format);
        list.push({
          field: parsed.field!,
          ...(text(col?.label) ? { label: text(col.label).slice(0, 120) } : {}),
          ...(format ? { format } : {}),
        });
      });
      if (list.length) section.fields = list;
    }
    if (kind === 'compare') {
      const rawRows: any[] = Array.isArray(item?.rows) ? item.rows : [];
      if (rawRows.length === 0) { errors.push(invalid(where, `Detail section ${title} needs at least one comparison row.`)); return; }
      if (rawRows.length > MAX_VIEW_COMPARE_ROWS) {
        errors.push(invalid(where, `Detail section ${title} can have at most ${MAX_VIEW_COMPARE_ROWS} comparisons.`));
      }
      const list: ViewCompareRow[] = [];
      rawRows.slice(0, MAX_VIEW_COMPARE_ROWS).forEach((row, rowIndex) => {
        const rowWhere = `${where}.rows[${rowIndex}]`;
        const label = text(row?.label);
        if (!label) { errors.push(invalid(rowWhere, `Comparison ${rowIndex + 1} needs a label.`)); return; }
        const from = normalizeConditionField(row?.fromField, aliases);
        if (from.error) { errors.push(invalid(rowWhere, from.error)); return; }
        const to = normalizeConditionField(row?.toField, aliases);
        if (to.error) { errors.push(invalid(rowWhere, to.error)); return; }
        const format = normalizeFormat(row?.format);
        const better = text(row?.better).toLowerCase();
        if (better && !['up', 'down', 'none'].includes(better)) {
          errors.push(invalid(rowWhere, `Comparison ${label} asks for a direction that does not exist: ${better}.`));
          return;
        }
        list.push({
          label: label.slice(0, 120),
          fromField: from.field!,
          toField: to.field!,
          ...(format ? { format } : {}),
          ...(better ? { better: better as 'up' | 'down' | 'none' } : {}),
        });
      });
      if (list.length) section.rows = list;
      if (text(item?.fromLabel)) section.fromLabel = text(item.fromLabel).slice(0, 60);
      if (text(item?.toLabel)) section.toLabel = text(item.toLabel).slice(0, 60);
    }
    if (kind === 'related') {
      const lookup = text(item?.lookup);
      if (!lookup || !aliases.has(lookup)) {
        errors.push(invalid(where, `Detail section ${title} needs a related entity the view defines.`));
        return;
      }
      section.lookup = lookup;
    }
    if (kind === 'peers') {
      const match = normalizeConditionField(item?.matchField, aliases);
      if (match.error) { errors.push(invalid(where, match.error)); return; }
      section.matchField = match.field!;
    }
    detail.push(section);
  });

  // ---- records view row grouping ----
  const rowGroup: string[] = [];
  const rawRowGroup: any[] = Array.isArray(raw?.rowGroup) ? raw.rowGroup : [];
  if (raw?.rowGroup != null && !Array.isArray(raw.rowGroup)) errors.push(invalid('rowGroup', 'Row grouping must be a list of columns.'));
  if (rawRowGroup.length > 4) errors.push(invalid('rowGroup', 'A records view can group rows by at most four columns.'));
  const plainColumns = new Map(columns.filter((column) => !column.group && !column.aggregate).map((column) => [viewGridField(column), column]));
  for (const item of rawRowGroup.slice(0, 4)) {
    const field = text(item);
    if (!field) continue;
    if (!plainColumns.has(field)) {
      errors.push(invalid('rowGroup', `Row grouping can only use a column the view lists: ${field}.`));
      continue;
    }
    if (!rowGroup.includes(field)) rowGroup.push(field);
  }

  const order = Number(raw?.displayOrder);
  return {
    value: {
      domainCode,
      viewName,
      description: text(raw?.description) || null,
      columns,
      lookups,
      sort,
      filterId: text(raw?.filterId) || null,
      displayOrder: Number.isFinite(order) ? Math.trunc(order) : null,
      facets,
      kpis,
      highlights,
      detail,
      rowGroup,
    },
    errors,
  };
}
