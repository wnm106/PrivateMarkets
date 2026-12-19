'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CellContextMenuEvent, ColDef, ColGroupDef, GridApi } from 'ag-grid-community';
import { useAttributeInspect } from '@/components/detail/AttributeInspect';
import { attrBind, type AttrBind } from '@/components/detail/InspectValue';
import { AppGrid } from '@/components/grid/AppGrid';
import { attributeDisplayKind, formatAttributeDisplay, tableCellAlign, type AttributeDisplay } from '@/lib/attribute-display';
import {
  ATTRIBUTE_REGISTER_QUERY,
  DATA_SOURCES_QUERY,
  DOMAIN_TYPES_QUERY,
  RELATIONSHIP_TYPES_QUERY,
  graphqlMutation,
  graphqlQuery,
} from '@/lib/graphql';
import { columnSearchFilterParams } from '@/lib/grid-filters';
import { domainLabel } from '@/lib/parent-entities';
import { useTemporalStore } from '@/lib/store';
import { GRID_QUERY, type GridResultPayload } from '@/lib/reporting';
import { aggregateNumber, attributeAggregation, gridAggFunc, numericValue, recordAggFuncs, recordRows } from '@/lib/grid-aggregation';
import { listLabel, useListLabels } from '@/lib/list-labels';
import { usePublishTab } from '@/lib/view-context';
import { VIEW_PAGE_SIZE_DEFAULT, pageRange, pageSlice, readStoredPageSize, storePageSize } from '@/lib/view-pagination';
import { relationshipInScope, useClientDomainCodes } from '@/lib/client-entity-types';
import {
  POPULATION_FILTERS_QUERY,
  filterSummary,
  type PopulationConditionInput,
  type PopulationFilter,
} from '@/lib/population-filters';
import { ViewFilterPanel } from './ViewFilterPanel';
import { RECORDS_TARGET, ViewSummaryTable, summaryCellText, type SummaryColumnView } from './ViewSummaryTable';
import { ViewDetailRow, ViewExperienceBar, ViewFilterTree, ViewKpis, ViewPager, filterExperienceRows, type ViewDetailContext } from './ViewExperience';
import type { ViewFieldOption } from './ViewExperienceEditor';
import { ViewEditor } from './ViewEditor';
import {
  columnSectionGroups,
  computeKpis,
  conditionSummary,
  detailSectionsFor,
  facetTreeOptions,
  formatViewValue,
  highlightFor,
  viewColumnChoices,
  visibleColumns,
  type FacetSelection,
} from '@/lib/view-experience';
import {
  AGGREGATE_NAMES,
  aggregatesFor,
  applyDrills,
  defaultSummaryChoice,
  drillField,
  drillSummary,
  figureView,
  recordsBehind,
  summaryColumnInfo,
  summaryHeading,
  summaryRows,
  summaryValues,
  toRecords,
  toSummary,
  type SummaryRow,
  type ViewDrill,
} from '@/lib/view-summary';
import {
  DELETE_ENTITY_VIEW_MUTATION,
  ENTITY_VIEWS_QUERY,
  GOLDEN,
  RECORD_COUNT,
  SAVE_ENTITY_VIEW_MUTATION,
  isSummaryView,
  viewColumnKey,
  columnAlias,
  columnCode,
  ensureLookup,
  findLookup,
  pruneLookups,
  relatedEntities,
  viewCellOwner,
  viewGridField,
  viewGridRequest,
  viewRows,
  VIEW_ROW_KEY,
  VIEW_ROW_RECORDS,
  type EntityView,
  type EntityViewColumn,
  type EntityViewDraft,
  type RelatedEntity,
  type ViewAggregate,
  type ViewCellRecord,
  type ViewRelationshipType,
} from '@/lib/entity-views';

interface Attr {
  attributeCode: string;
  attributeName: string;
  dataType: string;
  /** Set when the attribute stores a code from a reference list. */
  referenceListCode?: string | null;
  /** How the attribute totals when the grid is grouped. */
  aggregationType?: string | null;
  weightAttributeCode?: string | null;
}

interface Source {
  sourceCode: string;
  sourceName: string;
}

/** The record's own name and code: shown, but they have no sources to open. */
function builtinCode(code: string): boolean {
  return code === 'entity_name' || code === 'entity_code';
}

const BUILTIN_FIELDS: Attr[] = [
  { attributeCode: 'entity_name', attributeName: 'Name', dataType: 'TEXT' },
  { attributeCode: 'entity_code', attributeName: 'ID', dataType: 'TEXT' },
];

function errorText(error: any): string {
  if (!error) return '';
  const gql = Array.isArray(error.graphQLErrors)
    ? error.graphQLErrors.map((e: any) => e?.message).filter(Boolean).join(' ')
    : '';
  return gql || error.message || 'Request failed';
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(cellText).filter(Boolean).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function formatValue(value: unknown, dataType?: string): string {
  const text = cellText(value);
  if (!text) return '';
  const kind = attributeDisplayKind({ dataType: dataType || 'TEXT' });
  if (kind === 'date') return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : text;
  if (kind === 'text' || kind === 'boolean') return text;
  return formatAttributeDisplay(text, { dataType }) || text;
}

/** The summary migration, named in the message a database without it gives. */
const SUMMARY_NOT_SET_UP = 'Summary views are not set up on this database yet. Apply migration 20261201130000_grid_summaries.sql.';
/** The most rows read to list the records behind one figure, and the most of them listed. */
const FIGURE_ROWS = 2000;
const FIGURE_LISTED = 100;

/** A view opened from chosen summary rows. */
interface TrailStep {
  /** A saved view's id, or the records themselves. */
  targetId: string;
  records?: EntityViewDraft;
  drill: ViewDrill;
  /** The filter in use where the rows were chosen, restored on the way back. */
  back: { filterId: string | null };
}

/** The rows read for one view. */
interface Loaded {
  viewKey: string;
  rows: Array<Record<string, unknown>>;
  /** A list: how many rows matched. A summary: how many rows it has. */
  matched: number;
  /** A summary: its totals, and how many records they cover. */
  totals: Record<string, unknown> | null;
  /** The summary read from the server, keyed by metric alias (KPI cards included). */
  rawSummary: Record<string, unknown> | null;
  covered: number;
}

/** A record with several related records has several rows; totals count its values once. */
const VIEW_AGG_FUNCS = recordAggFuncs(viewCellOwner, (data, field) => numericValue(data?.[field]));

function emptyDraft(domainCode: string): EntityViewDraft {
  return {
    id: null,
    domainCode,
    viewName: '',
    description: '',
    columns: [{ field: 'entity_name' }],
    lookups: [],
    sort: [],
    filterId: null,
    facets: [],
    kpis: [],
    highlights: [],
    detail: [],
    rowGroup: [],
  };
}

export function EntityViews({
  domainCode,
  domainKey,
  asOfDate,
  knowledgeDate,
  viewId,
  viewName,
  onViewChange,
  publishKey = 'views',
  publishLabel = 'Views',
  publishPurpose,
  publishHowToRead,
  startNewView,
  startEditView,
  hideViewBar = false,
  onViewsChange,
}: {
  domainCode: string;
  domainKey: string;
  asOfDate?: string;
  knowledgeDate?: string;
  /** The view to open first, such as one named in the URL. */
  viewId?: string | null;
  /** Open this view by name when no viewId is given (for a mounted tab that expects an example view). */
  viewName?: string;
  /** Told the open view's id, so the page can keep it in the URL. */
  onViewChange?: (id: string | null) => void;
  /** Assistant tab key; an embedded view publishes under its host tab's key. */
  publishKey?: string;
  /** Label of the assistant tab; defaults to Views. */
  publishLabel?: string;
  /** Assistant purpose and reading notes for an embedded tab; defaults to the view's own. */
  publishPurpose?: string;
  publishHowToRead?: string;
  /** Increment to open the editor on a new view for this entity type. */
  startNewView?: number;
  /** A tree edit-icon request: open this saved view in the editor. */
  startEditView?: { viewId: string; token: number } | null;
  /** Hide the view picker and action bar; the host page supplies its own tree controls. */
  hideViewBar?: boolean;
  /** Called when the view list for this entity type is loaded, saved or deleted. */
  onViewsChange?: (domainCode: string, views: EntityView[]) => void;
}) {
  const [views, setViews] = useState<EntityView[]>([]);
  const [viewsReady, setViewsReady] = useState(false);
  const [viewsError, setViewsError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const viewIdRef = useRef(viewId);
  viewIdRef.current = viewId;
  const onViewChangeRef = useRef(onViewChange);
  onViewChangeRef.current = onViewChange;
  const onViewsChangeRef = useRef(onViewsChange);
  onViewsChangeRef.current = onViewsChange;
  const startNewRef = useRef(startNewView ?? 0);
  const startEditTokenRef = useRef(0);
  const [draft, setDraft] = useState<EntityViewDraft | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [neededEditorDomains, setNeededEditorDomains] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // ---- population filters: saved ones, the one in use, and a temporary change to it ----
  const [filters, setFilters] = useState<PopulationFilter[]>([]);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [activeFilterId, setActiveFilterId] = useState<string | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [relTypes, setRelTypes] = useState<ViewRelationshipType[]>([]);
  const [domainNames, setDomainNames] = useState<Record<string, string>>({});
  // Related records are reached only through the entity types the client uses (lib/client-entity-types.ts).
  const scope = useClientDomainCodes();
  const [attrsByDomain, setAttrsByDomain] = useState<Record<string, Attr[]>>({});

  /** Views opened from summary rows, the latest last. Empty is the chosen view itself. */
  const [trail, setTrail] = useState<TrailStep[]>([]);
  /** Whether the view being edited is a summary, kept while it has no columns. */
  const [summaryMode, setSummaryMode] = useState(false);

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [gridError, setGridError] = useState<string | null>(null);
  // Presentation controls for the view on screen (not saved into the view).
  const [selectedFacets, setSelectedFacets] = useState<FacetSelection>({});
  const [treeOpen, setTreeOpen] = useState(false);
  const [columnSetChoice, setColumnSetChoice] = useState('auto');
  const [hideGroupedColumns, setHideGroupedColumns] = useState(false);
  const [experienceSearch, setExperienceSearch] = useState('');
  const [openDetailKey, setOpenDetailKey] = useState<string | null>(null);
  const [pageSize, setPageSizeState] = useState(VIEW_PAGE_SIZE_DEFAULT);
  const [recordPage, setRecordPage] = useState(1);
  const [gridPagination, setGridPagination] = useState({ page: 1, pages: 1 });
  const gridApiRef = useRef<GridApi<Record<string, unknown>> | null>(null);
  // Bumped after a value is changed from the sources panel, so the table reads again.
  const [refreshKey, setRefreshKey] = useState(0);
  const inspect = useAttributeInspect();

  /** The entity whose attributes the builder lists: a chain of related entity types from this one. Empty is this entity type. */
  const [focus, setFocus] = useState<string[]>([]);
  const [attrSearch, setAttrSearch] = useState('');

  // ---- catalogs: views, sources, relationships, entity type names ----
  const loadViews = useCallback(async (keep?: string | null) => {
    const res = await graphqlQuery<{ entityViews: EntityView[] }, { domainCode: string }>(
      ENTITY_VIEWS_QUERY, { domainCode }, 'network-only',
    );
    if (res.error) {
      setViewsError(/entityViews|entity_views/i.test(errorText(res.error))
        ? 'Views are not set up on this database yet. Apply migration 20261122160000_entity_views.sql.'
        : errorText(res.error));
      setViews([]);
    } else {
      const list = res.data?.entityViews || [];
      setViews(list);
      onViewsChangeRef.current?.(domainCode, list);
      setViewsError(null);
      setSelectedId((current) => {
        const wanted = keep !== undefined ? keep : current;
        if (wanted && list.some((view) => view.id === wanted)) return wanted;
        if (viewName) {
          const named = list.find((view) => view.viewName === viewName);
          if (named) return named.id;
        }
        return list[0]?.id ?? null;
      });
    }
    setViewsReady(true);
  }, [domainCode, viewName]);

  useEffect(() => {
    setPageSizeState(readStoredPageSize(typeof window === 'undefined' ? null : window.localStorage));
  }, []);

  const changePageSize = useCallback((next: number) => {
    setPageSizeState(storePageSize(next, typeof window === 'undefined' ? null : window.localStorage));
    setRecordPage(1);
  }, []);

  const handlePaginationChanged = useCallback((api: GridApi<Record<string, unknown>>) => {
    const next = {
      page: Math.max(1, api.paginationGetCurrentPage() + 1),
      pages: Math.max(1, api.paginationGetTotalPages()),
    };
    setGridPagination((current) => (current.page === next.page && current.pages === next.pages ? current : next));
  }, []);

  useEffect(() => {
    setViewsReady(false);
    setDraft(null);
    setSelectedId(null);
    void loadViews(viewIdRef.current ?? null);
  }, [loadViews]);

  useEffect(() => {
    if (viewsReady) onViewChangeRef.current?.(selectedId);
  }, [selectedId, viewsReady]);

  // The tree can open another view of the same entity type; follow the address.
  useEffect(() => {
    if (!viewId || !viewsReady) return;
    if (viewId !== selectedId && views.some((view) => view.id === viewId)) {
      setSelectedId(viewId);
      setDraft(null);
      setPreviewing(false);
      setSaveError(null);
    }
  }, [viewId, viewsReady, views, selectedId]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      graphqlQuery<{ dataSources: Source[] }, { isActive: boolean }>(DATA_SOURCES_QUERY, { isActive: true }, 'cache-first'),
      graphqlQuery<{ relationshipTypes: ViewRelationshipType[] }, Record<string, never>>(RELATIONSHIP_TYPES_QUERY, {}, 'cache-first'),
      graphqlQuery<{ domainTypes: Array<{ domainCode: string; domainName: string }> }, Record<string, never>>(DOMAIN_TYPES_QUERY, {}, 'cache-first'),
    ]).then(([src, rel, dom]) => {
      if (cancelled) return;
      setSources([...(src.data?.dataSources || [])].sort((a, b) => a.sourceName.localeCompare(b.sourceName)));
      setRelTypes(rel.data?.relationshipTypes || []);
      const names: Record<string, string> = {};
      for (const domain of dom.data?.domainTypes || []) names[domain.domainCode] = domain.domainName;
      setDomainNames(names);
    });
    return () => { cancelled = true; };
  }, []);

  const selected = useMemo(() => views.find((view) => view.id === selectedId) || null, [views, selectedId]);

  const loadFilters = useCallback(async () => {
    const res = await graphqlQuery<{ populationFilters: PopulationFilter[] }, { domainCode: string }>(
      POPULATION_FILTERS_QUERY, { domainCode }, 'network-only',
    );
    if (res.error) {
      setFilterError(/populationFilters|population_filters/i.test(errorText(res.error))
        ? 'Filters are not set up on this database yet. Apply migration 20261125090000_population_filters.sql.'
        : errorText(res.error));
      setFilters([]);
    } else {
      setFilters(res.data?.populationFilters || []);
      setFilterError(null);
    }
  }, [domainCode]);
  useEffect(() => { void loadFilters(); }, [loadFilters]);

  // Opening a view starts from the filter it was saved with, and drops any temporary change.
  useEffect(() => {
    setActiveFilterId(selected?.filterId ?? null);
    setTrail([]);
    setSelectedFacets({});
    setTreeOpen(false);
    setColumnSetChoice('auto');
    setExperienceSearch('');
    setOpenDetailKey(null);
    // Only a different view resets the filter, not a re-read of the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const savedFilter = useMemo(() => filters.find((filter) => filter.id === activeFilterId) || null, [filters, activeFilterId]);
  /** What narrows the records now: the temporary conditions if there are any, else the saved filter. */
  const populationConditions = useMemo<PopulationConditionInput[]>(
    () => savedFilter?.conditions ?? [],
    [savedFilter],
  );
  const step = trail.length ? trail[trail.length - 1] : null;
  /** The view on screen: the chosen one, or the one opened from its rows. */
  const opened: EntityViewDraft | null = step
    ? step.records ?? views.find((view) => view.id === step.targetId) ?? null
    : selected;
  const shown: EntityViewDraft | null = draft || opened;
  const drills = useMemo(() => trail.map((item) => item.drill), [trail]);

  // Attribute lists for this entity type and every related type the shown view reaches.
  const neededDomains = useMemo(() => {
    const set = new Set([domainCode, ...neededEditorDomains]);
    for (const lookup of shown?.lookups || []) if (lookup.domainCode) set.add(lookup.domainCode);
    for (const code of focus) set.add(code);
    return [...set].sort().join('|');
  }, [domainCode, shown, focus, neededEditorDomains]);

  // Each entity type's attributes are fetched once. Editing the view must not
  // restart a fetch that is still running, or a slow list never arrives.
  const requestedDomains = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // A remount (React does one in development) asks again for anything that did not arrive.
      requestedDomains.current.clear();
    };
  }, []);

  useEffect(() => {
    for (const code of neededDomains.split('|')) {
      if (!code || requestedDomains.current.has(code)) continue;
      requestedDomains.current.add(code);
      void graphqlQuery<{ attributeRegister: Attr[] }, { domainCode: string }>(
        ATTRIBUTE_REGISTER_QUERY, { domainCode: code }, 'cache-first',
      ).then((res) => {
        if (!mounted.current) return;
        if (res.error) requestedDomains.current.delete(code);
        const seen = new Set<string>();
        const attrs = (res.data?.attributeRegister || [])
          .filter((attr) => attr.attributeCode && !attr.attributeCode.includes('.') && !seen.has(attr.attributeCode) && seen.add(attr.attributeCode))
          .sort((a, b) => (a.attributeName || a.attributeCode).localeCompare(b.attributeName || b.attributeCode));
        setAttrsByDomain((current) => ({ ...current, [code]: attrs }));
      });
    }
  }, [neededDomains]);

  const sourceName = useCallback((code?: string) => (
    !code || code === GOLDEN ? 'Golden' : sources.find((source) => source.sourceCode === code)?.sourceName || code
  ), [sources]);

  const lookupOf = useCallback((view: EntityViewDraft, alias: string | null) => (
    alias ? view.lookups.find((lookup) => lookup.alias === alias) || null : null
  ), []);

  const attrOf = useCallback((view: EntityViewDraft, field: string): Attr | undefined => {
    const lookup = lookupOf(view, columnAlias(field));
    const code = columnCode(field);
    const builtin = BUILTIN_FIELDS.find((attr) => attr.attributeCode === code);
    if (builtin) return builtin;
    return (attrsByDomain[lookup?.domainCode || domainCode] || []).find((attr) => attr.attributeCode === code);
  }, [attrsByDomain, domainCode, lookupOf]);

  /** A column heading: the attribute's name, plus the source when it is not Golden. */
  const headerOf = useCallback((view: EntityViewDraft, column: EntityViewColumn) => {
    if (column.label) return column.label;
    const name = attrOf(view, column.field)?.attributeName || columnCode(column.field);
    return summaryHeading(column, column.source && column.source !== GOLDEN ? `${name} (${sourceName(column.source)})` : name);
  }, [attrOf, sourceName]);

  /** The column's attribute with the related record it comes from, for the builder and tooltips. */
  const pathOf = useCallback((view: EntityViewDraft, column: EntityViewColumn) => {
    const lookup = lookupOf(view, columnAlias(column.field));
    const name = attrOf(view, column.field)?.attributeName || columnCode(column.field);
    return lookup ? `${lookup.label || domainLabel(lookup.domainCode || lookup.alias)} · ${name}` : name;
  }, [attrOf, lookupOf]);

  // ---- rows ----
  // The table shows the saved view. While a view is edited the editor takes its place;
  // Preview grid shows the draft in the table without saving it.
  const editing = Boolean(draft) && !previewing;
  const gridView: EntityViewDraft | null = editing ? null : (draft || opened);
  const summary = Boolean(gridView && isSummaryView(gridView));
  const detailEnabled = Boolean(!editing && !summary && gridView?.detail?.length);
  // Rows belong to one view; another view never shows them while its own load.
  const viewKey = gridView ? `${selectedId}|${trail.length}|${gridView.id}|${summary}` : '';

  // The rows are read again, in place, when the person picks another view scope.
  const viewScopeVersion = useTemporalStore((state) => state.viewScopeVersion);
  const requestKey = gridView && gridView.columns.length
    ? JSON.stringify(applyDrills(viewGridRequest(gridView, { asOfDate, knowledgeDate }, 10000, populationConditions), drills))
    : '';

  useEffect(() => {
    if (!requestKey || !gridView) {
      setLoaded(null);
      setGridError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const view = gridView;
    const key = viewKey;
    graphqlQuery<{ gridQuery: GridResultPayload }, { input: any }>(GRID_QUERY, { input: JSON.parse(requestKey) }, 'network-only')
      .then((res) => {
        if (cancelled) return;
        const data = res.data?.gridQuery;
        // A database without the summary grid refuses the request, or answers it without totals.
        const notSetUp = isSummaryView(view)
          && (/cannot be grouped or totalled/i.test(errorText(res.error)) || Boolean(data && !data.summary));
        if (res.error || !data || notSetUp) {
          setGridError(notSetUp ? SUMMARY_NOT_SET_UP : errorText(res.error) || 'Could not read the view.');
          setLoaded(null);
        } else {
          setGridError(null);
          setLoaded({
            viewKey: key,
            rows: isSummaryView(view) ? summaryRows(data.rows || [], view) : viewRows(data.rows || [], view),
            matched: data.total || 0,
            totals: isSummaryView(view) ? summaryValues(data.summary || {}, view) : null,
            rawSummary: isSummaryView(view) ? (data.summary || null) : null,
            covered: data.matched || 0,
          });
        }
        setLoading(false);
      });
    return () => { cancelled = true; };
    // gridView is captured through requestKey and viewKey; its columns and lookups are all in the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, viewKey, refreshKey, viewScopeVersion]);

  const current = loaded && loaded.viewKey === viewKey ? loaded : null;
  const rows = useMemo(() => current?.rows ?? [], [current]);
  const matched = current?.matched ?? 0;

  // List attributes store a code; the grid shows the list's label for it.
  const listCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const column of gridView?.columns || []) {
      const code = attrOf(gridView!, column.field)?.referenceListCode;
      if (code) codes.add(code);
    }
    for (const facet of gridView?.facets || []) {
      const attr = attrOf(gridView!, facet.field);
      if (attr?.referenceListCode) codes.add(attr.referenceListCode);
    }
    return [...codes];
  }, [gridView, attrOf]);
  const listLabels = useListLabels(listCodes);

  /** What a cell shows: the list label for a list attribute, else the formatted value. */
  const displayValue = useCallback((view: EntityViewDraft, column: EntityViewColumn, value: unknown) => {
    const attr = attrOf(view, column.field);
    if (attr?.referenceListCode) return listLabel(listLabels[attr.referenceListCode], value);
    return formatValue(value, attr?.dataType);
  }, [attrOf, listLabels]);

  /** A grid field's heading in a view, with the related record it comes from. */
  const fieldLabelOf = useCallback((view: EntityViewDraft, field: string): string => {
    const attr = attrOf(view, field);
    const base = field.split('@')[0];
    const alias = columnAlias(base);
    const lookup = lookupOf(view, alias);
    const name = attr?.attributeName || columnCode(base);
    if (lookup) return `${lookup.label || domainLabel(lookup.domainCode || lookup.alias)} · ${name}`;
    return name;
  }, [attrOf, lookupOf]);

  const bindOf = useCallback((view: EntityViewDraft, row: Record<string, unknown>, field: string): AttrBind | null => {
    const base = field.split('@')[0];
    const alias = columnAlias(base);
    const code = columnCode(base);
    if (builtinCode(code)) return null;
    const records = row[VIEW_ROW_RECORDS] as Record<string, ViewCellRecord> | undefined;
    const record = alias
      ? records?.[field] || records?.[base]
      : { id: cellText(row.entity_id), name: cellText(row.entity_name) || cellText(row.entity_code) };
    if (!record?.id) return null;
    const attr = attrOf(view, field);
    const lookup = lookupOf(view, alias);
    return attrBind(record.id, lookup?.domainCode || domainCode, code, attr?.attributeName || code, record.name);
  }, [attrOf, lookupOf, domainCode]);

  // ---- view experience: filter tree, conditional columns, KPI cards, highlights, row detail ----
  const experienceRows = useMemo(
    () => filterExperienceRows({ facets: gridView?.facets || [] }, rows, selectedFacets, experienceSearch),
    [gridView, rows, selectedFacets, experienceSearch],
  );
  const visibleViewColumns = useMemo(
    () => (gridView ? visibleColumns(gridView, experienceRows, columnSetChoice) : []),
    [gridView, experienceRows, columnSetChoice],
  );
  const visibleColumnKeys = useMemo(
    () => new Set(visibleViewColumns.map((column) => viewColumnKey(column))),
    [visibleViewColumns],
  );
  const shownRecords = useMemo(() => new Set(experienceRows.map((row) => row.entity_id)).size, [experienceRows]);
  const recordPages = Math.max(1, Math.ceil(experienceRows.length / pageSize));
  const currentPage = summary ? gridPagination.page : Math.min(recordPages, Math.max(1, recordPage));
  const pageRows = pageRange(currentPage, pageSize, experienceRows.length);
  const paginationResetKey = `${viewKey}|${activeFilterId || ''}|${experienceSearch}|${JSON.stringify(selectedFacets)}|${JSON.stringify(drills)}`;
  useEffect(() => {
    setRecordPage(1);
  }, [paginationResetKey]);
  // Records are paged here, counting records only, so group headers never consume a page or change the total.
  const pagedExperienceRows = useMemo(
    () => (summary ? experienceRows : pageSlice(experienceRows, currentPage, pageSize)),
    [summary, experienceRows, currentPage, pageSize],
  );

  const fieldOptionsFor = useCallback((view: EntityViewDraft): ViewFieldOption[] => {
    const out = new Map<string, string>();
    for (const column of view.columns) {
      const field = viewGridField(column);
      if (!out.has(field)) out.set(field, headerOf(view, { ...column, aggregate: undefined, group: undefined }));
    }
    const addDomain = (dest: string | undefined, alias: string | null) => {
      if (!dest) return;
      const prefix = alias ? `${alias}.` : '';
      out.set(`${prefix}entity_name`, `${alias ? `${view.lookups.find((item) => item.alias === alias)?.label || alias} · ` : ''}Name`);
      out.set(`${prefix}entity_code`, `${alias ? `${view.lookups.find((item) => item.alias === alias)?.label || alias} · ` : ''}ID`);
      for (const attr of attrsByDomain[dest] || []) {
        const field = `${prefix}${attr.attributeCode}`;
        if (out.has(field)) continue;
        out.set(field, `${alias ? `${view.lookups.find((item) => item.alias === alias)?.label || alias} · ` : ''}${attr.attributeName || attr.attributeCode}`);
      }
    };
    addDomain(domainCode, null);
    for (const lookup of view.lookups) addDomain(lookup.domainCode, lookup.alias);
    return [...out.entries()].map(([field, label]) => ({ field, label }));
  }, [attrsByDomain, domainCode, headerOf]);

  const editorFields = useMemo(() => (draft ? fieldOptionsFor(draft) : []), [draft, fieldOptionsFor]);

  const detailContext = useMemo<ViewDetailContext | null>(() => {
    if (!gridView) return null;
    return {
      view: gridView,
      domainCode,
      domainKey,
      asOfDate,
      knowledgeDate,
      labelOf: (field) => fieldLabelOf(gridView, field),
      attrOf: (field) => attrOf(gridView, field) ?? null,
      attrOfDomain: (dest, field) => {
        const code = columnCode(field.split('@')[0]);
        return (attrsByDomain[dest || domainCode] || []).find((attr) => attr.attributeCode === code) ?? null;
      },
      bindOf: (row, field) => bindOf(gridView, row, field),
      onChanged: () => setRefreshKey((key) => key + 1),
    };
  }, [gridView, domainCode, domainKey, asOfDate, knowledgeDate, attrsByDomain, fieldLabelOf, attrOf, bindOf]);

  const rowHasDetail = useCallback((row: Record<string, unknown> | undefined) => Boolean(
    detailEnabled && gridView?.detail?.length && row && detailSectionsFor(gridView.detail, row).length,
  ), [detailEnabled, gridView]);

  const toggleDetail = useCallback((row: Record<string, unknown>) => {
    if (!rowHasDetail(row)) return;
    const key = String(row[VIEW_ROW_KEY]);
    setOpenDetailKey((current) => (current === key ? null : key));
  }, [rowHasDetail]);

  // The grid keeps the open detail in its row nodes; keep one detail open, under the chosen row.
  useEffect(() => {
    const api = gridApiRef.current;
    if (!api) return;
    api.forEachNode((node) => {
      if (node.detail || !node.master || node.group) return;
      const data = node.data as Record<string, unknown> | undefined;
      const key = data ? String(data[VIEW_ROW_KEY] ?? '') : '';
      const open = Boolean(openDetailKey && key === openDetailKey);
      if (Boolean(node.expanded) !== open) node.setExpanded(open, undefined, true);
    });
  }, [openDetailKey, experienceRows, detailEnabled, gridView]);

  useEffect(() => {
    setSelectedFacets({});
    setExperienceSearch('');
    setColumnSetChoice('auto');
    setOpenDetailKey(null);
  }, [activeFilterId]);

  // ---- summary ----
  const summaryColumns = useMemo<SummaryColumnView[]>(() => (gridView && isSummaryView(gridView)
    ? gridView.columns.filter((column) => visibleColumnKeys.has(viewColumnKey(column))).map((column) => ({
      column,
      heading: headerOf(gridView, column),
      path: `${pathOf(gridView, column)} · ${sourceName(column.source)}`,
      attr: attrOf(gridView, column.field),
    }))
    : []), [gridView, headerOf, pathOf, sourceName, attrOf, visibleColumnKeys]);

  /** A summary value as text. Without a data type of its own it reads as its attribute does. */
  const summaryFormat = useCallback((column: EntityViewColumn, value: unknown, dataType?: string) => {
    if (!gridView) return cellText(value);
    return dataType ? formatValue(value, dataType) : displayValue(gridView, column, value);
  }, [gridView, displayValue]);

  /** A summary row's group values in words. */
  const rowWords = (row: SummaryRow) => summaryColumns
    .filter((item) => item.column.group)
    .map((item) => summaryCellText(item, row[viewColumnKey(item.column)], summaryFormat))
    .join(' · ');

  /** The drill that keeps the records of these rows of the view on screen. */
  const drillOf = (view: EntityViewDraft, chosen: SummaryRow[] | null): ViewDrill => {
    const groups = view.columns.filter((column) => column.group);
    const named = chosen && groups.length ? chosen : [];
    return {
      from: view.viewName,
      fields: named.length ? groups.map((column) => drillField(view, column, headerOf(view, column))) : [],
      keys: named.map((row) => row.__keys),
      rows: named.map(rowWords),
      populationConditions: [],
    };
  };

  /** Open a view narrowed to the chosen rows (null: every row), and to the filter in use here. */
  const openRows = (targetId: string, chosen: SummaryRow[] | null) => {
    if (!gridView) return;
    const target = targetId === RECORDS_TARGET ? recordsBehind(gridView) : views.find((view) => view.id === targetId);
    if (!target) return;
    setTrail((items) => [...items, {
      targetId,
      ...(targetId === RECORDS_TARGET ? { records: target } : {}),
      drill: { ...drillOf(gridView, chosen), populationConditions },
      back: { filterId: activeFilterId },
    }]);
    setActiveFilterId(target.filterId ?? null);
    setSelectedFacets({});
    setColumnSetChoice('auto');
    setExperienceSearch('');
    setOpenDetailKey(null);
  };

  const goBack = () => {
    if (!step) return;
    setTrail((items) => items.slice(0, -1));
    setActiveFilterId(step.back.filterId);
    setSelectedFacets({});
    setColumnSetChoice('auto');
    setExperienceSearch('');
    setOpenDetailKey(null);
  };

  /** Stop narrowing by one opening, staying on the view it led to. */
  const removeDrill = (index: number) => setTrail((items) => items.map((item, i) => (i === index
    ? { ...item, drill: { ...item.drill, fields: [], keys: [], rows: [], populationConditions: [] } }
    : item)));

  /** How a summary figure is worked out: the records behind it, each with the value it brought. */
  const explainFigure = async (row: SummaryRow | null, column: EntityViewColumn | null, value: string) => {
    const view = gridView;
    if (!view) return;
    const weightCode = column?.aggregate === 'weighted_avg' ? attrOf(view, column.field)?.weightAttributeCode : null;
    const alias = column ? columnAlias(column.field) : null;
    const weight = weightCode ? { field: alias ? `${alias}.${weightCode}` : weightCode } : null;
    const base = figureView(view, column);
    const figure = weight && !base.columns.some((item) => item.field === weight.field)
      ? { ...base, columns: [...base.columns, weight] }
      : base;
    const narrowed = row ? [...drills, drillOf(view, [row])] : drills;
    const request = applyDrills(viewGridRequest(figure, { asOfDate, knowledgeDate }, FIGURE_ROWS, populationConditions), narrowed);
    const title = column ? headerOf(view, column) : 'Records';
    const where = row && view.columns.some((item) => item.group) ? `in ${rowWords(row)}` : 'the view matches';
    const res = await graphqlQuery<{ gridQuery: GridResultPayload }, { input: any }>(GRID_QUERY, { input: request }, 'network-only');
    if (res.error || !res.data) {
      inspect.openDerived({ title, value, formula: `The records behind this figure could not be read. ${errorText(res.error)}` });
      return;
    }
    const attr = column ? attrOf(view, column.field) : undefined;
    const field = column ? viewGridField(column) : 'entity_name';
    const behind = new Map<string, Record<string, unknown>>();
    for (const data of viewRows(res.data.gridQuery.rows || [], figure)) {
      const owner = column ? viewCellOwner(data, field) : cellText(data.entity_id);
      if (!owner || behind.has(owner)) continue;
      if (column && !column.group && (data[field] == null || data[field] === '')) continue;
      behind.set(owner, data);
    }
    const listed = [...behind.entries()].slice(0, FIGURE_LISTED).map(([owner, data]) => {
      const related = alias ? (data[VIEW_ROW_RECORDS] as Record<string, ViewCellRecord> | undefined)?.[field] : undefined;
      const name = related?.name || cellText(data.entity_name) || cellText(data.entity_code);
      const text = column ? displayValue(figure, column, data[field]) : cellText(data.entity_code);
      const sub = [
        related ? cellText(data.entity_name) : '',
        weight ? `${attrOf(figure, weight.field)?.attributeName || weightCode}: ${displayValue(figure, weight, data[weight.field]) || 'none'}` : '',
      ].filter(Boolean).join(' · ');
      return {
        label: name,
        ...(sub ? { sub } : {}),
        value: text,
        ...(column && !builtinCode(columnCode(column.field)) ? {
          source: {
            entityId: owner,
            entityName: name,
            attributeCode: columnCode(column.field),
            attributeName: attr?.attributeName || columnCode(column.field),
            dataType: attr?.dataType,
            value: text,
            domainCode: lookupOf(view, alias)?.domainCode || domainCode,
            onChanged: () => setRefreshKey((key) => key + 1),
          },
        } : {}),
      };
    });
    const count = behind.size.toLocaleString();
    const what = !column ? `The number of records ${where}.`
      : column.group ? `${title} shared by the records ${where}.`
        : `${AGGREGATE_NAMES[column.aggregate as ViewAggregate]} of ${pathOf(view, column)} (${sourceName(column.source)}) over the records ${where}: ${count} ${behind.size === 1 ? 'value' : 'values'}, each counted once`
          + `${weight ? `, weighted by ${attrOf(figure, weight.field)?.attributeName || weightCode}` : ''}.`;
    const cut = res.data.gridQuery.total > FIGURE_ROWS ? ` Only the first ${FIGURE_ROWS.toLocaleString()} rows behind it are listed here.` : '';
    inspect.openDerived({ title, value, formula: what + cut, rows: listed, more: Math.max(0, behind.size - listed.length) });
  };

  const columnDefs = useMemo<Array<ColDef<Record<string, unknown>> | ColGroupDef<Record<string, unknown>>>>(() => {
    if (!gridView || isSummaryView(gridView)) return [];
    const rowGroups = gridView.rowGroup || [];
    const leaves = visibleViewColumns.map((column) => {
      const field = viewGridField(column);
      const attr = attrOf(gridView, column.field);
      const listed = Boolean(attr?.referenceListCode);
      const kind = listed ? 'text' : attributeDisplayKind({ dataType: attr?.dataType || 'TEXT' });
      const numeric = kind !== 'text' && kind !== 'date' && kind !== 'boolean';
      const own = !columnAlias(column.field);
      const code = columnCode(column.field);
      // Grouped rows total the column the way its attribute says.
      const weightColumn = attr?.weightAttributeCode
        ? gridView.columns.find((other) => columnAlias(other.field) === columnAlias(column.field)
          && columnCode(other.field) === attr.weightAttributeCode
          && (other.source || GOLDEN) === (column.source || GOLDEN))
        : undefined;
      const weightField = weightColumn ? viewGridField(weightColumn) : null;
      const aggFunc = numeric
        ? gridAggFunc(
          attributeAggregation(attr?.aggregationType, attr?.dataType),
          (data) => numericValue(data?.[field]),
          weightField ? (data) => numericValue(data?.[weightField]) : null,
          (params) => recordRows(params, viewCellOwner),
        )
        : undefined;
      return {
        colId: field,
        headerName: headerOf(gridView, column),
        headerTooltip: `${pathOf(gridView, column)} · ${sourceName(column.source)}`,
        filter: numeric ? 'agNumberColumnFilter' : kind === 'date' ? 'agDateColumnFilter' : 'agMultiColumnFilter',
        filterParams: numeric || kind === 'date' ? { maxNumConditions: 2, buttons: ['reset'] } : columnSearchFilterParams(),
        enableRowGroup: true,
        enableValue: numeric,
        aggFunc,
        allowedAggFuncs: numeric ? ['sum', 'avg', 'min', 'max', 'count'] : undefined,
        rowGroup: rowGroups.includes(field) ? true : undefined,
        rowGroupIndex: rowGroups.includes(field) ? rowGroups.indexOf(field) : undefined,
        hide: hideGroupedColumns && rowGroups.includes(field),
        minWidth: 100,
        // null, not undefined: the grid keeps an earlier pin when the value is left out.
        pinned: column.pinned ? 'left' : null,
        cellStyle: { textAlign: listed ? 'left' : tableCellAlign(attr?.dataType || 'TEXT') },
        cellClass: (params: any) => {
          const classes: string[] = [];
          if (!builtinCode(code)) classes.push('attr-inspectable');
          if (params.data && !params.node?.group && !params.node?.footer) {
            const rule = highlightFor(gridView.highlights, params.data, field);
            if (rule) classes.push(`ev-tone-${rule.tone}`);
          }
          return classes.length ? classes.join(' ') : undefined;
        },
        valueGetter: (params) => {
          if (params.node?.group || params.node?.footer) return params.node.aggData?.[field] ?? null;
          const value = params.data?.[field];
          if (value == null || value === '') return null;
          if (numeric) return numericValue(value);
          // Filters and sorting work on what the cell shows, so a list column filters by label.
          return listed ? displayValue(gridView, column, value) : cellText(value);
        },
        valueFormatter: (params) => displayValue(gridView, column, params.data ? params.data[field] : aggregateNumber(params.value)),
        cellRenderer: own && (code === 'entity_name' || code === 'entity_code')
          ? (params: any) => {
            const rule = params.data && !params.node?.group && !params.node?.footer
              ? highlightFor(gridView.highlights, params.data, field)
              : null;
            const text = params.valueFormatted || params.value;
            const content = params.data?.entity_id
              ? <Link href={`/${domainKey}/${params.data.entity_id}`} className="entity-link">{text}</Link>
              : <span>{text}</span>;
            return rule?.badge ? <span className={`ev-badge ev-badge-${rule.tone}`}>{content}</span> : content;
          }
          : (params: any) => {
            if (!params.data || params.node?.group || params.node?.footer) {
              return <span>{params.valueFormatted ?? (params.value == null ? '' : String(aggregateNumber(params.value)))}</span>;
            }
            const raw = params.data[field];
            if (raw == null || raw === '') return <span className="ev-na">—</span>;
            const text = displayValue(gridView, column, raw);
            const rule = highlightFor(gridView.highlights, params.data, field);
            return rule?.badge ? <span className={`ev-badge ev-badge-${rule.tone}`}>{text}</span> : <>{text}</>;
          },
      } satisfies ColDef<Record<string, unknown>>;
    });
    // Pinned columns stay on the left; the rest sit under their section headings.
    const pinned = visibleViewColumns.map((column, index) => ({ column, index })).filter((entry) => entry.column.pinned);
    const unpinned = visibleViewColumns.map((column, index) => ({ column, index })).filter((entry) => !entry.column.pinned);
    const detailToggle: ColDef<Record<string, unknown>> = {
      colId: '__ev_detail',
      headerName: '',
      width: 42,
      minWidth: 42,
      maxWidth: 42,
      pinned: 'left',
      lockPosition: true,
      suppressMovable: true,
      suppressHeaderMenuButton: true,
      suppressSizeToFit: true,
      sortable: false,
      resizable: false,
      filter: false,
      floatingFilter: false,
      enableRowGroup: false,
      enablePivot: false,
      enableValue: false,
      cellStyle: { padding: 0 },
      cellClass: 'ev-expand-cell',
      valueGetter: () => '',
      cellRenderer: (params: any) => {
        const row = params.data as Record<string, unknown> | undefined;
        if (!row || params.node?.group || params.node?.footer || !rowHasDetail(row)) return null;
        const open = openDetailKey === String(row[VIEW_ROW_KEY]);
        return (
          <span className="ev-expand-wrap">
            <button
              type="button"
              className={`ev-expand-toggle${open ? ' is-open' : ''}`}
              aria-expanded={open}
              aria-label={open ? 'Collapse row detail' : 'Expand row detail'}
              title={open ? 'Collapse row detail' : 'Expand row detail'}
              onClick={(event) => {
                event.stopPropagation();
                toggleDetail(row);
              }}
            >
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="m9 6 6 6-6 6" />
              </svg>
            </button>
          </span>
        );
      },
    };
    const grouped: Array<ColDef<Record<string, unknown>> | ColGroupDef<Record<string, unknown>>> = detailEnabled ? [detailToggle] : [];
    grouped.push(...pinned.map((entry) => leaves[entry.index]));
    columnSectionGroups(unpinned.map((entry) => entry.column)).forEach((group, groupIndex) => {
      const children = group.indices.map((index) => leaves[unpinned[index].index]);
      if (group.title) {
        grouped.push({
          groupId: `ev-section-${groupIndex}`,
          headerName: group.title,
          headerTooltip: group.title,
          headerClass: 'ev-column-section',
          marryChildren: true,
          children,
        } satisfies ColGroupDef<Record<string, unknown>>);
      } else {
        grouped.push(...children);
      }
    });
    return grouped;
  }, [gridView, visibleViewColumns, attrOf, headerOf, pathOf, sourceName, domainKey, displayValue, hideGroupedColumns, detailEnabled, rowHasDetail, toggleDetail, openDetailKey]);

  /** Right-click an attribute cell: open the sources of the record its value came from. */
  const openCellSources = (event: CellContextMenuEvent<Record<string, unknown>>) => {
    (event.event as MouseEvent | undefined)?.preventDefault();
    const field = event.column?.getColId?.() || '';
    const row = event.data;
    if (!gridView || !row || event.node?.group || event.node?.footer) return;
    const column = gridView.columns.find((item) => viewGridField(item) === field);
    if (!column || builtinCode(columnCode(column.field))) return;
    const alias = columnAlias(column.field);
    const records = row[VIEW_ROW_RECORDS] as Record<string, ViewCellRecord> | undefined;
    const record = alias
      ? records?.[field]
      : { id: cellText(row.entity_id), name: cellText(row.entity_name) || cellText(row.entity_code) };
    if (!record?.id) return;
    const attr = attrOf(gridView, column.field);
    inspect.open({
      entityId: record.id,
      entityName: record.name,
      // Own columns know the code; a related record's is read from its id.
      entityCode: alias ? undefined : cellText(row.entity_code) || undefined,
      attributeCode: columnCode(column.field),
      attributeName: attr?.attributeName || columnCode(column.field),
      dataType: attr?.dataType,
      value: displayValue(gridView, column, row[field]),
      domainCode: lookupOf(gridView, alias)?.domainCode || domainCode,
      onChanged: () => setRefreshKey((key) => key + 1),
    });
  };

  /** A view's orderings in words, as its columns are headed. */
  const orderWords = (view: EntityViewDraft) => view.sort.map((item) => {
    const column = view.columns.find((other) => viewColumnKey(other) === item.field);
    const label = column ? headerOf(view, column) : item.field === RECORD_COUNT ? 'Records' : item.field === 'entity_code' ? 'ID' : 'Name';
    return `${label}, ${item.dir === 'desc' ? 'descending' : 'ascending'}`;
  });

  // ---- assistant ----
  usePublishTab(publishKey, {
    label: publishLabel,
    purpose: publishPurpose || `Saved data tables for ${domainNames[domainCode] || domainLabel(domainCode)} records: each view picks attributes of the record and of related records, reads the golden value or a named source, and can add a filter tree, conditional column sets, KPI cards, cell highlights and a row detail panel that changes with the row type. It lists records, or groups them and totals their attributes, in the order it names.`,
    howToRead: publishHowToRead || 'In a summary view each row is one combination of the group by values and "(blank)" is a missing value. A record\'s values count once in a row and once in the totals; a record whose related records fall in two groups is in both rows, so rows can add to more than the total. A view opened from summary rows reads only the records of those rows. The filter tree has one branch per filter field, listing its distinct values and row counts over the rows left by the other filter fields. A field with allSelected true includes every value; otherwise only the values in selected are shown, and rows must match every filtered field. A conditional column shows when every visible row matches its conditions; the Applicable column set follows the rows left by the filter tree and search, while a named set or All columns overrides it. KPI cards summarize every row the server returned for the view and its population filter, each record counted once; the filter tree, search and paging narrow only the grid and the conditional column set, not the KPI cards. In a records view, rowGroups names the columns whose equal values make one group node, with all groups open and every underlying record still a separate expandable row. The grid shows one page at a time: pagination.page is the page on screen (1 based), pagination.pages is how many pages there are, and pagination.pageSize is the rows a page is set to; matched is every row the server returned, shown is the rows left by the filter tree and search across all loaded rows, and rows lists up to 60 of those loaded rows, not only the current page. Row detail sections whose conditions match the clicked row are shown; a dashboard section resolves one dashboard in its dashboardFamily from the row\'s facts at the As Of and Known dates and loads only when that row is expanded. "—" is a missing value, never zero.',
    data: viewsReady && (!gridView || !loading) ? {
      views: views.map((view) => view.viewName),
      open: shown ? (shown.viewName || 'Unsaved view') : null,
      editing: Boolean(draft),
      tableType: shown && isSummaryView(shown) ? 'summary' : 'records',
      openedFrom: drills.filter((drill) => drill.rows.length || drill.populationConditions.length)
        .map((drill) => ({ view: drill.from, groupedBy: drill.fields.map((field) => field.label), rows: drill.rows.length ? drillSummary(drill, 10) : 'every row', filtered: Boolean(drill.populationConditions.length) })),
      orderBy: shown ? orderWords(shown) : [],
      rowGroups: shown ? (shown.rowGroup || []).map((field) => {
        const column = shown.columns.find((other) => viewGridField(other) === field);
        return column ? headerOf(shown, column) : field;
      }) : [],
      columns: shown ? shown.columns.map((column) => ({
        header: headerOf(shown, column),
        attribute: pathOf(shown, column),
        source: sourceName(column.source),
        lockedLeft: Boolean(column.pinned),
        ...(column.group ? { summarize: 'Group by' } : column.aggregate ? { summarize: AGGREGATE_NAMES[column.aggregate] } : {}),
        ...(column.when?.length ? { shownOnlyWhen: conditionSummary(column.when, (field) => fieldLabelOf(shown, field)), columnSet: column.set || null } : {}),
        ...(column.section ? { section: column.section } : {}),
        ...(gridView ? { visible: visibleColumnKeys.has(viewColumnKey(column)) } : {}),
      })) : [],
      filter: {
        saved: savedFilter?.filterName ?? null,
        certified: Boolean(savedFilter?.certifiedAt),
        populationCode: savedFilter?.populationCode ?? null,
        changedForThisVisit: false,
        asks: filterSummary(populationConditions),
        conditions: populationConditions.length,
      },
      filterTree: shown ? (shown.facets || []).map((facet) => {
        const values = facetTreeOptions(shown.facets || [], rows, facet.field, selectedFacets);
        const explicit = selectedFacets[facet.field];
        const chosen = Array.isArray(explicit) ? explicit : values.map((option) => option.value);
        return {
          label: facet.label || fieldLabelOf(shown, facet.field),
          field: fieldLabelOf(shown, facet.field),
          allSelected: !Array.isArray(explicit),
          selected: chosen,
          values: values.map((option) => ({ value: option.value, rows: option.count })),
        };
      }) : [],
      columnSets: shown ? viewColumnChoices(shown).map((choice) => ({ ...choice, selected: choice.id === columnSetChoice })) : [],
      search: experienceSearch || null,
      // Published KPI cards match the cards on screen: all loaded rows, not the filtered or paged rows.
      kpis: gridView ? computeKpis(gridView.kpis, rows, { totals: summary ? current?.rawSummary ?? null : null }).map((item, index) => {
        const kpi = (gridView.kpis || [])[index];
        const attr = kpi?.field ? attrOf(gridView, kpi.field) : undefined;
        return { label: item.label, value: item.value, shown: formatViewValue(item.value, kpi?.format, attr) };
      }) : [],
      highlights: shown ? (shown.highlights || []).map((rule) => ({
        column: headerOf(shown, shown.columns.find((column) => viewGridField(column) === rule.field) || { field: rule.field }),
        tone: rule.tone,
        badge: Boolean(rule.badge),
        when: conditionSummary(rule.when, (field) => fieldLabelOf(shown, field)),
      })) : [],
      rowDetail: shown ? (shown.detail || []).map((section) => ({
        title: section.title,
        kind: section.kind,
        appliesTo: section.when?.length ? conditionSummary(section.when, (field) => fieldLabelOf(shown, field)) : 'every row',
        fields: (section.fields || []).map((field) => field.label || fieldLabelOf(shown, field.field)),
        comparisons: section.rows?.map((row) => row.label) || [],
        relatedTo: section.lookup ? (shown.lookups.find((lookup) => lookup.alias === section.lookup)?.label || section.lookup) : null,
        sharesField: section.matchField ? fieldLabelOf(shown, section.matchField) : null,
        dashboardFamily: section.dashboardFamily || null,
        dashboardCode: section.dashboardCode || null,
        subject: section.subjectLookup
          ? (shown.lookups.find((lookup) => lookup.alias === section.subjectLookup)?.label || section.subjectLookup)
          : 'This row',
      })) : [],
      openRow: openDetailKey ? experienceRows.find((row) => String(row[VIEW_ROW_KEY]) === openDetailKey)?.entity_name ?? openDetailKey : null,
      pagination: {
        page: currentPage,
        pages: summary ? gridPagination.pages : recordPages,
        pageSize,
      },
      matched,
      shown: experienceRows.length,
      records: summary ? current?.covered ?? 0 : shownRecords,
      error:gridError || viewsError || null,
      totals: summary && current?.totals ? Object.fromEntries([
        ...summaryColumns.filter((item) => item.column.aggregate)
          .map((item) => [item.heading, summaryCellText(item, current.totals![viewColumnKey(item.column)], summaryFormat) || null]),
        ['Records', current.totals[RECORD_COUNT]],
      ]) : null,
      rows: !gridView ? [] : summary ? (experienceRows as SummaryRow[]).slice(0, 60).map((row) => Object.fromEntries([
        ...summaryColumns.map((item) => [item.heading, summaryCellText(item, row[viewColumnKey(item.column)], summaryFormat) || null]),
        ['Records', row[RECORD_COUNT]],
      ])) : experienceRows.slice(0, 60).map((row) => Object.fromEntries(
        visibleViewColumns
          .map((column) => [headerOf(gridView, column), displayValue(gridView, column, row[viewGridField(column)]) || null])
          .filter(([, value]) => value !== null),
      )),
    } : null,
  });

  // ---- editing ----
  const update = (patch: Partial<EntityViewDraft>) => setDraft((current) => (current ? { ...current, ...patch } : current));

  const entityName = useCallback((code: string) => domainNames[code] || domainLabel(code), [domainNames]);

  /** Related entity types one step on from a chain, leaving out the one it came from. */
  const childrenOf = useCallback((path: string[]): RelatedEntity[] => {
    const here = path.length ? path[path.length - 1] : domainCode;
    const back = path.length > 1 ? path[path.length - 2] : (path.length === 1 ? domainCode : null);
    return relatedEntities(here, relTypes.filter((rel) => relationshipInScope(rel, scope ?? null)), domainNames)
      .filter((entity) => entity.domainCode !== back)
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [domainCode, relTypes, domainNames, scope]);

  /** The lookup alias that reaches the end of a chain, or null if the view does not reach it yet. */
  const aliasFor = useCallback((view: EntityViewDraft, path: string[]): string | null => {
    let from: string | null = null;
    for (const code of path) {
      const lookup = findLookup(view, from, code);
      if (!lookup) return null;
      from = lookup.alias;
    }
    return from;
  }, []);

  const columnsAt = useCallback((view: EntityViewDraft, path: string[]) => {
    const alias = aliasFor(view, path);
    if (path.length && !alias) return [] as EntityViewColumn[];
    return view.columns.filter((column) => (columnAlias(column.field) || null) === (alias || null));
  }, [aliasFor]);

  const infoOf = useCallback((view: EntityViewDraft, column: Pick<EntityViewColumn, 'field'>) => summaryColumnInfo(attrOf(view, column.field)), [attrOf]);

  const focusDomain = focus.length ? focus[focus.length - 1] : domainCode;
  const focusAttrs = useMemo(() => {
    const needle = attrSearch.trim().toLowerCase();
    return [...BUILTIN_FIELDS, ...(attrsByDomain[focusDomain] || [])]
      .filter((attr) => !needle
        || (attr.attributeName || '').toLowerCase().includes(needle)
        || attr.attributeCode.toLowerCase().includes(needle))
      .sort((a, b) => (a.attributeName || a.attributeCode).localeCompare(b.attributeName || b.attributeCode));
  }, [attrSearch, attrsByDomain, focusDomain]);

  const chosenAtFocus = useMemo(() => new Set(
    draft ? columnsAt(draft, focus).map((column) => columnCode(column.field)) : [],
  ), [draft, focus, columnsAt]);

  const openEntity = (path: string[]) => {
    setFocus(path);
    setAttrSearch('');
  };

  const startEditing = (view: EntityViewDraft) => {
    setDraft({
      ...view,
      facets: view.facets || [],
      kpis: view.kpis || [],
      highlights: view.highlights || [],
      detail: view.detail || [],
      rowGroup: view.rowGroup || [],
    });
    setPreviewing(false);
    setNeededEditorDomains([domainCode, ...(view.lookups || []).map((lookup) => lookup.domainCode || '').filter(Boolean)]);
    setSummaryMode(isSummaryView(view));
    openEntity([]);
    setSaveError(null);
  };

  // The tree's New View control opens this entity type's editor on a blank view.
  useEffect(() => {
    const signal = startNewView ?? 0;
    if (signal === startNewRef.current) return;
    startNewRef.current = signal;
    startEditing(emptyDraft(domainCode));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startNewView, domainCode]);

  // The tree's edit icon opens that saved view in the editor once its list is loaded.
  useEffect(() => {
    if (!startEditView || startEditView.token === startEditTokenRef.current) return;
    const target = views.find((view) => view.id === startEditView.viewId);
    if (!target) return;
    startEditTokenRef.current = startEditView.token;
    startEditing({ ...target });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startEditView, views, domainCode]);

  /** A list of records, or groups of them with totals. */
  const setTableType = (next: boolean) => {
    if (!draft) return;
    setSummaryMode(next);
    setSaveError(null);
    setDraft(next ? toSummary(draft, (column) => infoOf(draft, column)) : toRecords(draft));
  };

  /** The orderings that still name something the view has. */
  const keptSort = (view: EntityViewDraft, columns: EntityViewColumn[]) => {
    const keys = new Set([
      ...columns.map(viewColumnKey),
      ...(summaryMode ? [RECORD_COUNT] : ['entity_name', 'entity_code']),
    ]);
    return view.sort.filter((item) => keys.has(item.field));
  };

  /** Tick an attribute of the focused entity on or off. Off removes it from every source. */
  const toggleAttribute = (code: string) => {
    if (!draft) return;
    if (chosenAtFocus.has(code)) {
      const alias = aliasFor(draft, focus);
      const field = alias ? `${alias}.${code}` : code;
      const columns = draft.columns.filter((column) => column.field !== field);
      setDraft(pruneLookups({ ...draft, columns, sort: keptSort(draft, columns) }));
      return;
    }
    let next = draft;
    let from: string | null = null;
    const walked: string[] = [];
    for (const target of focus) {
      const entity = childrenOf(walked).find((item) => item.domainCode === target)
        || { domainCode: target, label: entityName(target), direction: 'UP' as const };
      const step: { view: EntityViewDraft; alias: string } = ensureLookup(next, from, entity);
      next = step.view;
      from = step.alias;
      walked.push(target);
    }
    const field = from ? `${from}.${code}` : code;
    setSaveError(null);
    const column = summaryMode ? { field, ...defaultSummaryChoice({ field }, infoOf(next, { field })) } : { field };
    setDraft({ ...next, columns: [...next.columns, column] });
  };

  /** Add a field reached through an entity path. Existing columns are returned, not duplicated. */
  const addFieldAt = (path: string[], code: string, inheritFrom?: EntityViewColumn): string | null => {
    if (!draft) return null;
    const existingAlias = aliasFor(draft, path);
    const existingField = existingAlias ? `${existingAlias}.${code}` : code;
    const existing = draft.columns.find((column) => column.field === existingField);
    if (existing) return viewColumnKey(existing);
    let next = draft;
    let from: string | null = null;
    const walked: string[] = [];
    for (const target of path) {
      const entity = childrenOf(walked).find((item) => item.domainCode === target)
        || { domainCode: target, label: entityName(target), direction: 'UP' as const };
      const step: { view: EntityViewDraft; alias: string } = ensureLookup(next, from, entity);
      next = step.view;
      from = step.alias;
      walked.push(target);
    }
    const field = from ? `${from}.${code}` : code;
    const column: EntityViewColumn = summaryMode
      ? { field, ...defaultSummaryChoice({ field }, infoOf(next, { field })) }
      : { field };
    if (path.length && (code === 'entity_name' || code === 'entity_code')) {
      column.label = `${entityName(path[path.length - 1])} ${code === 'entity_name' ? 'name' : 'ID'}`;
    }
    if (inheritFrom?.when?.length) {
      column.when = inheritFrom.when;
      if (inheritFrom.set) column.set = inheritFrom.set;
    }
    setSaveError(null);
    setDraft({ ...next, columns: [...next.columns, column] });
    return viewColumnKey(column);
  };

  /** The same attribute again, from the next source the view does not show yet. */
  const addSource = (index: number) => {
    if (!draft) return;
    const column = draft.columns[index];
    const used = new Set(draft.columns
      .filter((item) => item.field === column.field && item.aggregate === column.aggregate)
      .map((item) => item.source || GOLDEN));
    const next = [GOLDEN, ...sources.map((source) => source.sourceCode)].find((code) => !used.has(code));
    if (!next) return;
    const columns = [...draft.columns];
    columns.splice(index + 1, 0, {
      field: column.field,
      ...(next !== GOLDEN ? { source: next } : {}),
      ...(column.group ? { group: true } : {}),
      ...(column.aggregate ? { aggregate: column.aggregate } : {}),
    });
    update({ columns });
  };

  /** The totals this column could also take. */
  const otherTotals = (view: EntityViewDraft, column: EntityViewColumn): ViewAggregate[] => {
    const taken = new Set(view.columns.filter((item) => viewGridField(item) === viewGridField(column)).map((item) => item.aggregate));
    const offered = builtinCode(columnCode(column.field)) ? ['count', 'count_distinct'] as ViewAggregate[] : aggregatesFor(infoOf(view, column));
    return offered.filter((aggregate) => !taken.has(aggregate));
  };

  /** The same attribute again, totalled another way. */
  const addTotal = (index: number) => {
    if (!draft) return;
    const column = draft.columns[index];
    const aggregate = otherTotals(draft, column)[0];
    if (!aggregate) return;
    const columns = [...draft.columns];
    columns.splice(index + 1, 0, { field: column.field, ...(column.source ? { source: column.source } : {}), aggregate });
    update({ columns });
  };

  const setColumn = (index: number, patch: Partial<EntityViewColumn>) => {
    if (!draft) return;
    const columns = draft.columns.map((column, i) => {
      if (i !== index) return column;
      const next = { ...column, ...patch };
      if (next.source === GOLDEN || next.source === '') delete next.source;
      if (next.label === '') delete next.label;
      if (!next.pinned) delete next.pinned;
      if (!next.group) delete next.group;
      if (!next.aggregate) delete next.aggregate;
      return next;
    });
    // An ordering follows its column when the source or the total changes.
    const before = viewColumnKey(draft.columns[index]);
    const after = viewColumnKey(columns[index]);
    update({ columns, sort: draft.sort.map((item) => (item.field === before ? { ...item, field: after } : item)) });
  };

  /** Move a column so it sits before position `before` (0 to the number of columns). */
  const moveColumnTo = (from: number, before: number) => {
    if (!draft) return;
    const target = before > from ? before - 1 : before;
    if (target === from || target < 0 || target >= draft.columns.length) return;
    const columns = [...draft.columns];
    const [moved] = columns.splice(from, 1);
    columns.splice(target, 0, moved);
    update({ columns });
  };

  // Dragging a column: where it came from, and the gap it would drop into.
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropBefore, setDropBefore] = useState<number | null>(null);
  const endDrag = () => { setDragFrom(null); setDropBefore(null); };

  const removeColumn = (index: number) => {
    if (!draft) return;
    const columns = draft.columns.filter((_, i) => i !== index);
    setDraft(pruneLookups({ ...draft, columns, sort: keptSort(draft, columns) }));
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setSaveError(null);
    const res = await graphqlMutation<
      { saveEntityView: { view: EntityView | null; errors: Array<{ field: string; message: string }> } },
      { id: string | null; input: any }
    >(SAVE_ENTITY_VIEW_MUTATION, {
      id: draft.id || null,
      input: {
        domainCode,
        viewName: draft.viewName,
        description: draft.description || null,
        columns: draft.columns,
        lookups: pruneLookups(draft).lookups,
        sort: keptSort(draft, draft.columns),
        filterId: draft.filterId || null,
        facets: draft.facets || [],
        kpis: draft.kpis || [],
        highlights: draft.highlights || [],
        detail: draft.detail || [],
        rowGroup: draft.rowGroup || [],
        ...(draft.displayOrder != null ? { displayOrder: draft.displayOrder } : {}),
      },
    });
    setSaving(false);
    const message = errorText(res.error) || res.data?.saveEntityView.errors.map((e) => e.message).join(' ');
    const savedView = res.data?.saveEntityView.view;
    if (message || !savedView) {
      setSaveError(message || 'Could not save the view.');
      return;
    }
    // Keep the saved row as the mutation returned it. A list read right after a
    // write can come back from the client cache without the new view.
    const nextViews = [...views.filter((view) => view.id !== savedView.id), savedView]
      .sort((a, b) => (a.displayOrder - b.displayOrder) || a.viewName.localeCompare(b.viewName));
    setViews(nextViews);
    onViewsChangeRef.current?.(domainCode, nextViews);
    setSelectedId(savedView.id);
    setActiveFilterId(savedView.filterId ?? null);
    setViewsError(null);
    setPreviewing(false);
    setDraft(null);
  };

  const remove = async () => {
    if (!selected) return;
    if (!window.confirm(`Delete the view "${selected.viewName}"? This cannot be undone.`)) return;
    const res = await graphqlMutation<{ deleteEntityView: { success: boolean; errors: Array<{ message: string }> } }, { id: string }>(
      DELETE_ENTITY_VIEW_MUTATION, { id: selected.id },
    );
    const message = errorText(res.error) || res.data?.deleteEntityView.errors.map((e) => e.message).join(' ');
    if (message) {
      setViewsError(message);
      return;
    }
    const rest = views.filter((view) => view.id !== selected.id);
    setViews(rest);
    onViewsChangeRef.current?.(domainCode, rest);
    setSelectedId(rest[0]?.id ?? null);
  };

  /** Duplicate the view being edited as a new unsaved view. */
  const copyDraft = () => {
    if (!draft) return;
    const base = draft.viewName.trim() || 'View';
    setPreviewing(false);
    setSaveError(null);
    setDraft({ ...draft, id: null, viewName: `${base} copy` });
  };

  /** Delete the saved view being edited, then return to the saved view list. */
  const deleteDraft = async () => {
    if (!draft?.id) return;
    const name = draft.viewName.trim() || 'this view';
    if (!window.confirm(`Delete the view "${name}"? This cannot be undone.`)) return;
    setSaving(true);
    setSaveError(null);
    const res = await graphqlMutation<{ deleteEntityView: { success: boolean; errors: Array<{ message: string }> } }, { id: string }>(
      DELETE_ENTITY_VIEW_MUTATION, { id: draft.id },
    );
    setSaving(false);
    const message = errorText(res.error) || res.data?.deleteEntityView.errors.map((e) => e.message).join(' ');
    if (message) {
      setSaveError(message);
      return;
    }
    const rest = views.filter((view) => view.id !== draft.id);
    setViews(rest);
    onViewsChangeRef.current?.(domainCode, rest);
    setPreviewing(false);
    setDraft(null);
    setSelectedId(rest[0]?.id ?? null);
    setActiveFilterId(rest[0]?.filterId ?? null);
  };

  /** What an edited view can be ordered by. */
  const orderChoices = (view: EntityViewDraft) => {
    const choices = view.columns.map((column) => ({ field: viewColumnKey(column), label: headerOf(view, column) }))
      .filter((choice, index, all) => all.findIndex((other) => other.field === choice.field) === index);
    if (summaryMode) return [...choices, { field: RECORD_COUNT, label: 'Records' }];
    return choices.some((choice) => choice.field === 'entity_name') ? choices : [{ field: 'entity_name', label: 'Name' }, ...choices];
  };

  const narrowing = drills.map((drill, index) => ({ drill, index }))
    .filter(({ drill }) => drill.rows.length || drill.populationConditions.length);

  const savedRowGroup = gridView?.rowGroup || [];
  const activeTreeCount = Object.values(selectedFacets).filter((values) => Array.isArray(values)).length;
  const facetFilterActive = Boolean(experienceSearch.trim()) || activeTreeCount > 0;
  const rowGroupHeader = savedRowGroup.length && gridView
    ? headerOf(gridView, gridView.columns.find((column) => viewGridField(column) === savedRowGroup[0]) || gridView.columns[0])
    : 'Group';

  return (
    <div className="entity-views">
      {!editing && (!hideViewBar || previewing) && (
        <div className="entity-views-bar">
          {previewing && draft ? (
            <>
              <button type="button" className="btn btn-sm" onClick={() => setPreviewing(false)}>← Back to editor</button>
              <span className="entity-views-preview-name">Previewing <strong>{draft.viewName || 'Unsaved view'}</strong></span>
              {saveError && <span className="ve-error" role="alert">{saveError}</span>}
              <div className="entity-views-editor-actions">
                <button type="button" className="btn btn-sm" onClick={() => { setPreviewing(false); setDraft(null); setSaveError(null); endDrag(); }}>Cancel</button>
                <button type="button" className="btn btn-sm btn-primary" disabled={saving || !draft.viewName.trim() || draft.columns.length === 0} onClick={() => { void save(); }}>
                  {saving ? 'Saving…' : 'Save view'}
                </button>
              </div>
            </>
          ) : (
            <>
              <label className="entity-views-picker">
                <span>View</span>
                <select
                  className="xp-input"
                  value={selectedId || ''}
                  disabled={views.length === 0}
                  onChange={(event) => setSelectedId(event.target.value || null)}
                  aria-label="Choose a view"
                >
                  {views.length === 0 && <option value="">No views yet</option>}
                  {views.map((view) => <option key={view.id} value={view.id}>{view.viewName}</option>)}
                </select>
              </label>
              {!step && (
                <>
                  <button type="button" className="btn btn-sm btn-primary" disabled={Boolean(viewsError) && !views.length && /migration/.test(viewsError || '')} onClick={() => startEditing(emptyDraft(domainCode))}>
                    New view
                  </button>
                  {selected && (
                    <>
                      <button type="button" className="btn btn-sm" onClick={() => startEditing({ ...selected })}>Edit</button>
                      <button type="button" className="btn btn-sm" onClick={() => startEditing({ ...selected, id: null, viewName: selected.viewName + ' copy' })}>Copy</button>
                      <button type="button" className="btn btn-sm" onClick={() => { void remove(); }}>Delete</button>
                    </>
                  )}
                </>
              )}
              <div className="entity-views-count">
                {gridView ? (
                  <>Showing <strong>{loading ? '…' : experienceRows.length ? `${pageRows.start.toLocaleString()}–${pageRows.end.toLocaleString()}` : '0'}</strong> of {loading ? '…' : experienceRows.length.toLocaleString()}{!loading && experienceRows.length < matched ? <> (from {matched.toLocaleString()} matched)</> : null}</>
                ) : null}
                {gridView && summary && !loading && current ? <> rows from {current.covered.toLocaleString()} {current.covered === 1 ? 'record' : 'records'}</> : null}
                {gridView && !summary && !loading && shownRecords < experienceRows.length ? <> rows for <strong>{shownRecords.toLocaleString()}</strong> {shownRecords === 1 ? 'record' : 'records'}</> : null}
              </div>
            </>
          )}
        </div>
      )}

      {!draft && step && (
        <div className="entity-views-trail">
          <button type="button" className="btn btn-sm" onClick={goBack}>Back</button>
          <span className="entity-views-trail-path">
            {[selected?.viewName, ...trail.map((item) => item.records?.viewName ?? views.find((view) => view.id === item.targetId)?.viewName)].filter(Boolean).join(' › ')}
          </span>
          {narrowing.map(({ drill, index }) => (
            <span className="entity-views-chip" key={index}>
              <span title={drill.rows.join('; ')}>
                From {drill.from}: {drill.fields.length ? `${drill.fields.map((field) => field.label).join(' · ')} = ${drillSummary(drill)}` : 'every row'}
                {drill.populationConditions.length ? ', with its filter' : ''}
              </span>
              <button type="button" className="entity-views-col-remove" onClick={() => removeDrill(index)} aria-label={`Stop filtering by the rows chosen in ${drill.from}`} title="Remove this filter">×</button>
            </span>
          ))}
        </div>
      )}

      {viewsError && <div className="attr-table-error">{viewsError}</div>}

      {draft && (
        <div hidden={previewing}>
          <ViewEditor
            draft={draft}
            summaryMode={summaryMode}
            saving={saving}
            saveError={saveError}
            filters={filters}
            sources={sources}
            attrsByDomain={attrsByDomain}
            domainCode={domainCode}
            domainName={entityName(domainCode)}
            entityName={entityName}
            childrenOf={childrenOf}
            columnsAt={columnsAt}
            attrOf={attrOf}
            headerOf={headerOf}
            pathOf={pathOf}
            fieldLabelOf={fieldLabelOf}
            fieldOptions={editorFields}
            orderChoices={orderChoices}
            onAddField={addFieldAt}
            onUpdate={update}
            onSetTableType={setTableType}
            onCancel={() => { setPreviewing(false); setDraft(null); setSaveError(null); endDrag(); }}
            onSave={() => { void save(); }}
            onCopy={copyDraft}
            onDelete={() => { void deleteDraft(); }}
            canDelete={Boolean(draft.id)}
            onPreview={() => setPreviewing(true)}
            onNeedDomain={(code) => setNeededEditorDomains((current) => (current.includes(code) ? current : [...current, code]))}
            onSetColumn={setColumn}
            onMoveColumn={moveColumnTo}
            onRemoveColumn={removeColumn}
            onAddSource={addSource}
            onAddTotal={addTotal}
            otherTotalsFor={(column) => otherTotals(draft, column)}
            infoOf={(column) => infoOf(draft, column)}
            sourceName={sourceName}
          />
        </div>
      )}

      {!editing && gridView ? (
        <div className={`ev-layout${treeOpen ? '' : ' no-tree'}`}>
          {treeOpen ? (
            <ViewFilterTree
              view={gridView}
              rows={rows}
              selected={selectedFacets}
              onSelectedChange={setSelectedFacets}
              labelOf={(field) => fieldLabelOf(gridView, field)}
              valueLabel={(field, value) => {
                const attr = attrOf(gridView, field);
                const labels = attr?.referenceListCode ? listLabels[attr.referenceListCode] : undefined;
                return labels ? (listLabel(labels, value) || value) : value;
              }}
              rowNoun={summary ? ['row', 'rows'] : ['record', 'records']}
              top={!previewing ? (
                <ViewFilterPanel
                  filters={filters}
                  savedId={activeFilterId}
                  onPickSaved={setActiveFilterId}
                  error={filterError}
                />
              ) : undefined}
            />
          ) : null}
          <div className="ev-main">
            {gridView.kpis?.length ? (
              // KPI cards cover every loaded row, not only the filtered and paged rows in the grid.
              <ViewKpis
                view={gridView}
                rows={rows}
                totals={summary ? current?.rawSummary ?? null : null}
                attrOf={(field) => attrOf(gridView, field) ?? null}
                bindOf={(row, field) => bindOf(gridView, row, field)}
                labelOf={(field) => fieldLabelOf(gridView, field)}
              />
            ) : null}
            <ViewExperienceBar
              view={gridView}
              columnSet={columnSetChoice}
              onColumnSetChange={setColumnSetChoice}
              search={experienceSearch}
              onSearchChange={setExperienceSearch}
              searchPlaceholder={summary ? 'Search rows' : 'Search records'}
              pageSize={pageSize}
              onPageSizeChange={changePageSize}
              grouped={savedRowGroup.length > 0}
              hideGrouped={hideGroupedColumns}
              onHideGroupedChange={setHideGroupedColumns}
              filtersToggle={(
                <button
                  type="button"
                  className="ev-filters-toggle"
                  aria-expanded={treeOpen}
                  onClick={() => setTreeOpen((open) => !open)}
                  title={treeOpen ? 'Collapse the filter panel' : activeTreeCount ? `${activeTreeCount} active filter fields · Expand the filter panel` : 'Expand the filter panel'}
                >
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <path d="M4 6h16M7 12h10M10 18h4" />
                  </svg>
                  <span>Filters</span>
                  {(activeTreeCount > 0 || (gridView.facets?.length || 0) > 0) && (
                    <small className={activeTreeCount ? 'on' : undefined}>{activeTreeCount || gridView.facets?.length}</small>
                  )}
                </button>
              )}
            />
            {gridError && <div className="attr-table-error">{gridError}</div>}
            {summary ? (
              <ViewSummaryTable
                key={viewKey}
                columns={summaryColumns}
                rows={experienceRows as SummaryRow[]}
                totals={facetFilterActive ? null : current?.totals ?? null}
                loading={loading}
                allShown={experienceRows.length === matched}
                targets={views.filter((view) => view.id !== gridView.id)}
                format={summaryFormat}
                highlights={gridView.highlights}
                pageSize={pageSize}
                paginationResetKey={paginationResetKey}
                onPaginationChanged={handlePaginationChanged}
                onOpen={openRows}
                onExplain={(row, column, value) => { void explainFigure(row, column, value); }}
              />
            ) : (
              <div className="data-table attr-table-wrap entity-views-grid" style={{ opacity: loading && rows.length ? 0.55 : 1 }}>
                <AppGrid
                  key={viewKey}
                  rows={pagedExperienceRows}
                  columns={columnDefs}
                  getRowId={(row) => String(row[VIEW_ROW_KEY])}
                  aggFuncs={VIEW_AGG_FUNCS}
                  floatingFilters={false}
                  autoFitColumns
                  autoHeight={false}
                  height="100%"
                  loading={loading && rows.length === 0}
                  emptyMessage={loading ? 'Loading…' : 'No records.'}
                  grandTotalRow="bottom"
                  autoGroupColumnDef={{ headerName: rowGroupHeader, minWidth: 220 }}
                  groupDisplayType={savedRowGroup.length ? 'groupRows' : undefined}
                  groupDefaultExpanded={savedRowGroup.length ? -1 : undefined}
                  masterDetail={detailEnabled}
                  detailCellRenderer={detailEnabled ? ViewDetailRow : undefined}
                  isRowMaster={detailEnabled ? rowHasDetail : undefined}
                  detailRowAutoHeight={detailEnabled}
                  masterDefaultExpanded={0}
                  onGridReady={(api) => { gridApiRef.current = api; }}
                  onCellContextMenu={openCellSources}
                  suppressContextMenu
                  context={detailContext ?? undefined}
                  layoutKey={openDetailKey || 'closed'}
                  onRowClicked={detailEnabled ? toggleDetail : undefined}
                  getRowClass={(params) => {
                    if (params.node?.detail) return 'ev-detail-row';
                    if (params.node?.group && !params.node?.footer) return 'ev-group-row';
                    const data = params.data as Record<string, unknown> | undefined;
                    if (!detailEnabled || !data || params.node?.footer) return undefined;
                    if (openDetailKey && String(data[VIEW_ROW_KEY] || '') === openDetailKey) return 'ev-row-open';
                    return rowHasDetail(data) ? 'ev-row-expandable' : undefined;
                  }}
                />
                <ViewPager
                  page={currentPage}
                  pageSize={pageSize}
                  total={experienceRows.length}
                  onPageChange={setRecordPage}
                />
              </div>
            )}
          </div>
        </div>
      ) : !draft && viewsReady && !viewsError ? (
        <div className="entity-home-empty">
          <p>No views yet. A view is a table of the attributes you choose, from these records or related ones, each from Golden or a named source. It can list the records, or group them and total their attributes.</p>
          <button type="button" className="btn" onClick={() => startEditing(emptyDraft(domainCode))}>New view</button>
        </div>
      ) : null}
    </div>
  );
}

function EntityNode({ path, label, focus, count, onOpen }: {
  path: string[];
  label: string;
  focus: string[];
  count: number;
  onOpen: (path: string[]) => void;
}) {
  const active = focus.join('>') === path.join('>');
  return (
    <button type="button" role="treeitem" aria-selected={active} className={`entity-views-node${active ? ' active' : ''}`} onClick={() => onOpen(path)}>
      <span>{label}</span>
      {count > 0 && <span className="entity-views-node-count">{count}</span>}
    </button>
  );
}

/** A related entity type. Its own related types show once it is opened or has columns, up to three steps out. */
function RelatedNode({ path, label, focus, countAt, childrenOf, onOpen }: {
  path: string[];
  label: string;
  focus: string[];
  countAt: (path: string[]) => number;
  childrenOf: (path: string[]) => RelatedEntity[];
  onOpen: (path: string[]) => void;
}) {
  const key = path.join('>');
  const onFocusPath = focus.join('>') === key || focus.join('>').startsWith(`${key}>`);
  const count = countAt(path);
  const deeper = path.length < 3 && (onFocusPath || count > 0) ? childrenOf(path) : [];
  return (
    <li>
      <EntityNode path={path} label={label} focus={focus} count={count} onOpen={onOpen} />
      {deeper.length > 0 && (
        <ul className="entity-views-tree">
          {deeper.map((entity) => (
            <RelatedNode
              key={entity.domainCode}
              path={[...path, entity.domainCode]}
              label={entity.label}
              focus={focus}
              countAt={countAt}
              childrenOf={childrenOf}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
