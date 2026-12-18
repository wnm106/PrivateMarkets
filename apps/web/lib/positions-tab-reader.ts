/**
 * The fund page's All positions tab, read on the server for the assistant.
 *
 * The tab is the generic view builder showing the saved POSITION view
 * "All positions by fund". The page publishes the view's own story through
 * EntityViews; this reader runs the same view and grid queries in-process as
 * the caller and derives the story with the same pure view functions
 * (viewGridRequest, viewRows, visibleColumns, computeKpis, facetTreeOptions).
 * It is registered as an added FUND_SURFACE tab by
 * packages/mcp-server/src/tools/surface-tools.ts.
 *
 * Server-safe: no React and no '@/' imports.
 */
import { registerSurfaceTab } from '@tapestrai/graphql/src/lib/surface-reader';
import { FUND_TAB_INFO } from '@tapestrai/graphql/src/lib/fund-surface-tabs';
import {
  RECORD_COUNT,
  columnAlias,
  columnCode,
  isSummaryView,
  viewColumnKey,
  viewGridField,
  viewGridRequest,
  viewRows,
  type EntityView,
  type EntityViewColumn,
  type ViewCondition,
} from './entity-views';
import {
  computeKpis,
  conditionSummary,
  facetTreeOptions,
  formatViewValue,
  viewColumnChoices,
  visibleColumns,
  type FacetSelection,
} from './view-experience';
import type { AttributeDisplay } from './attribute-display';

export const POSITION_VIEW_NAME = 'All positions by fund';

const ENTITY_VIEWS_QUERY = `
  query PositionTabViews($domainCode: String!) {
    entityViews(domainCode: $domainCode) {
      id domainCode viewName description columns lookups sort filterId facets kpis highlights detail rowGroup displayOrder updatedAt
    }
  }
`;

const POPULATION_FILTERS_QUERY = `
  query PositionTabFilters($domainCode: String!) {
    populationFilters(domainCode: $domainCode) { id domainCode filterName populationCode description conditions certifiedAt }
  }
`;

const GRID_QUERY = `
  query PositionTabGrid($input: GridQueryInput!) {
    gridQuery(input: $input) { total matched rows }
  }
`;

const ATTRIBUTE_QUERY = `
  query PositionTabAttributes($domainCode: String) {
    attributeRegister(domainCode: $domainCode) {
      attributeCode attributeName dataType referenceListCode displayFormat numericPrecision unitOfMeasure
    }
  }
`;

type Run = <T>(query: string, variables?: Record<string, unknown>) => Promise<{ data?: T; error?: { message: string } }>;

interface AttrRow extends AttributeDisplay {
  attributeCode: string;
  attributeName?: string | null;
  referenceListCode?: string | null;
}

interface FilterRow {
  id: string;
  filterName: string;
  populationCode?: string | null;
  certifiedAt?: string | null;
  conditions: Array<Record<string, any>>;
}

function note(error: string): { label: string; purpose: string; howToRead?: string; data: Record<string, unknown> } {
  return { ...FUND_TAB_INFO.positions, data: { note: `The All positions tab could not be read: ${error}` } };
}

/** Build the All positions tab story from the saved view and its grid. */
export async function readPositionsTab(
  run: Run,
  dates: { asOfDate?: string | null; knowledgeDate?: string | null },
): Promise<{ label: string; purpose: string; howToRead?: string; data: Record<string, unknown> | null }> {
  const viewsRead = await run<{ entityViews: EntityView[] }>(ENTITY_VIEWS_QUERY, { domainCode: 'POSITION' });
  if (viewsRead.error) return note(viewsRead.error.message);
  const allViews = viewsRead.data?.entityViews || [];
  const view = allViews.find((item) => item.viewName === POSITION_VIEW_NAME);
  if (!view) {
    return {
      ...FUND_TAB_INFO.positions,
      data: { note: `No saved POSITION view named "${POSITION_VIEW_NAME}" is set up for this client.` },
    };
  }

  const filtersRead = await run<{ populationFilters: FilterRow[] }>(POPULATION_FILTERS_QUERY, { domainCode: 'POSITION' });
  const savedFilter = view.filterId
    ? (filtersRead.data?.populationFilters || []).find((item) => item.id === view.filterId) || null
    : null;
  const populationConditions = savedFilter?.conditions || [];

  const request = viewGridRequest(view, { asOfDate: dates.asOfDate, knowledgeDate: dates.knowledgeDate }, 10000, populationConditions);
  const grid = await run<{ gridQuery: { total?: number; matched?: number; rows?: Array<Record<string, unknown>> } }>(GRID_QUERY, { input: request });
  if (grid.error) return note(grid.error.message);
  const gridData = grid.data?.gridQuery;
  if (!gridData) return note('no grid result was returned');

  const domains = new Set<string>(['POSITION']);
  for (const lookup of view.lookups || []) if (lookup.domainCode) domains.add(lookup.domainCode);
  const attrEntries = await Promise.all([...domains].map(async (domainCode) => {
    const res = await run<{ attributeRegister: AttrRow[] }>(ATTRIBUTE_QUERY, { domainCode });
    return [domainCode, res.data?.attributeRegister || []] as const;
  }));
  const attrsByDomain = Object.fromEntries(attrEntries) as Record<string, AttrRow[]>;

  const lookupOf = (alias: string | null) => (alias ? (view.lookups || []).find((item) => item.alias === alias) || null : null);
  const attrOf = (field: string): AttrRow | null => {
    const base = field.split('@')[0];
    const alias = columnAlias(base);
    const code = columnCode(base);
    const domain = alias ? lookupOf(alias)?.domainCode : view.domainCode;
    return (attrsByDomain[domain || view.domainCode || ''] || []).find((item) => item.attributeCode === code)
      || (attrsByDomain[view.domainCode || ''] || []).find((item) => item.attributeCode === code)
      || null;
  };
  const headerOf = (column: EntityViewColumn) => column.label || attrOf(column.field)?.attributeName || columnCode(column.field);
  const fieldLabel = (field: string) => {
    const base = field.split('@')[0];
    const lookup = lookupOf(columnAlias(base));
    const name = attrOf(field)?.attributeName || columnCode(base);
    return lookup ? `${lookup.label || lookup.domainCode || lookup.alias} · ${name}` : name;
  };
  const displayValue = (column: EntityViewColumn, value: unknown) => {
    const shown = formatViewValue(value, undefined, attrOf(column.field));
    return shown === '—' ? '' : shown;
  };

  const summary = isSummaryView(view);
  const rows = summary ? (gridData.rows || []) : viewRows(gridData.rows || [], view);
  const matched = gridData.total || 0;
  const shownRecords = new Set(rows.map((row) => row.entity_id)).size;
  const selectedFacets: FacetSelection = {};
  const columnSetChoice = 'auto';
  const visibleViewColumns = visibleColumns(view, rows, columnSetChoice);
  const visibleColumnKeys = new Set(visibleViewColumns.map((column) => viewColumnKey(column)));

  const orderWords = (view.sort || []).map((item) => {
    const column = view.columns.find((other) => viewColumnKey(other) === item.field);
    const label = column ? headerOf(column) : item.field === RECORD_COUNT ? 'Records' : item.field === 'entity_code' ? 'ID' : 'Name';
    return `${label}, ${item.dir === 'desc' ? 'descending' : 'ascending'}`;
  });

  const filterConditions: ViewCondition[] = populationConditions.map((row) => ({
    field: fieldLabel(String(row.attributeCode || '')),
    operator: String(row.operator || 'equals') as ViewCondition['operator'],
    value: row.value,
  }));

  const data = {
    views: allViews.map((item) => item.viewName),
    open: view.viewName,
    editing: false,
    tableType: summary ? 'summary' : 'records',
    openedFrom: [],
    orderBy: orderWords,
    rowGroups: (view.rowGroup || []).map((field) => {
      const column = view.columns.find((other) => viewGridField(other) === field);
      return column ? headerOf(column) : field;
    }),
    columns: view.columns.map((column) => ({
      header: headerOf(column),
      attribute: fieldLabel(column.field),
      source: column.source || 'Golden',
      lockedLeft: Boolean(column.pinned),
      ...(column.group ? { summarize: 'Group by' } : column.aggregate ? { summarize: column.aggregate } : {}),
      ...(column.when?.length ? { shownOnlyWhen: conditionSummary(column.when, fieldLabel), columnSet: column.set || null } : {}),
      ...(column.section ? { section: column.section } : {}),
      visible: summary ? false : visibleColumnKeys.has(viewColumnKey(column)),
    })),
    filter: {
      saved: savedFilter?.filterName ?? null,
      certified: Boolean(savedFilter?.certifiedAt),
      populationCode: savedFilter?.populationCode ?? null,
      changedForThisVisit: false,
      asks: conditionSummary(filterConditions, (field) => field),
      conditions: populationConditions.length,
    },
    filterTree: (view.facets || []).map((facet) => {
      const values = facetTreeOptions(view.facets || [], rows, facet.field, selectedFacets);
      return {
        label: facet.label || fieldLabel(facet.field),
        field: fieldLabel(facet.field),
        allSelected: true,
        selected: values.map((option) => option.value),
        values: values.map((option) => ({ value: option.value, rows: option.count })),
      };
    }),
    columnSets: viewColumnChoices(view).map((choice) => ({ ...choice, selected: choice.id === columnSetChoice })),
    search: null,
    kpis: computeKpis(view.kpis, rows, {}).map((item, index) => {
      const kpi = (view.kpis || [])[index];
      const attr = kpi?.field ? attrOf(kpi.field) : null;
      return { label: item.label, value: item.value, shown: formatViewValue(item.value, kpi?.format, attr) };
    }),
    highlights: (view.highlights || []).map((rule) => ({
      column: headerOf(view.columns.find((column) => viewGridField(column) === rule.field) || { field: rule.field }),
      tone: rule.tone,
      badge: Boolean(rule.badge),
      when: conditionSummary(rule.when, fieldLabel),
    })),
    rowDetail: (view.detail || []).map((section) => ({
      title: section.title,
      kind: section.kind,
      appliesTo: section.when?.length ? conditionSummary(section.when, fieldLabel) : 'every row',
      fields: (section.fields || []).map((field) => field.label || fieldLabel(field.field)),
      comparisons: section.rows?.map((row) => row.label) || [],
      relatedTo: section.lookup ? (lookupOf(section.lookup)?.label || section.lookup) : null,
      sharesField: section.matchField ? fieldLabel(section.matchField) : null,
      dashboardFamily: section.dashboardFamily || null,
      dashboardCode: section.dashboardCode || null,
      subject: section.subjectLookup ? (lookupOf(section.subjectLookup)?.label || section.subjectLookup) : 'This row',
    })),
    openRow: null,
    matched,
    shown: rows.length,
    records: summary ? (gridData.matched ?? matched) : shownRecords,
    error: null,
    totals: null,
    rows: rows.slice(0, 60).map((row) => Object.fromEntries(
      visibleViewColumns
        .map((column) => [headerOf(column), displayValue(column, row[viewGridField(column)])])
        .filter(([, value]) => value !== ''),
    )),
  };

  return { ...FUND_TAB_INFO.positions, data };
}

registerSurfaceTab('FUND_SURFACE', 'positions', {
  info: FUND_TAB_INFO.positions,
  read: async (_supabase, _entityId, { asOfDate, knowledgeDate, run }) => {
    try {
      return await readPositionsTab(run as unknown as Run, { asOfDate, knowledgeDate }) as Awaited<ReturnType<typeof readPositionsTab>>;
    } catch (error: any) {
      return note(error?.message || 'the read failed');
    }
  },
});
