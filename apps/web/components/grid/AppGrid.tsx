'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AgGridReact } from 'ag-grid-react';
import { AllEnterpriseModule, LicenseManager } from 'ag-grid-enterprise';
import {
  ModuleRegistry,
  themeQuartz,
  type AutoSizeStrategy,
  type CellContextMenuEvent,
  type CellValueChangedEvent,
  type ColDef,
  type GetRowIdParams,
  type GridApi,
  type FilterChangedEvent,
  type GetGroupRowAggParams,
  type GridReadyEvent,
  type IAggFuncs,
  type IRowNode,
  type IsFullWidthRow,
  type PaginationPanel,
  type PostSortRowsParams,
  type RowClassParams,
  type RowClickedEvent,
  type RowDoubleClickedEvent,
  type RowHeightParams,
  type RowSelectionOptions,
  type SortChangedEvent,
} from 'ag-grid-community';
import { ColumnLikeFilter } from '@/components/grid/ColumnLikeFilter';
import { GridDateInput } from '@/components/grid/GridDateInput';

/** Replaces the grid's own date box (agDateInput) in every date filter. */
const gridComponents = { agDateInput: GridDateInput };

/** Columns fit their header and cell contents, then scale up to fill spare width; user resizes stay put. */
const AUTO_FIT_COLUMNS: AutoSizeStrategy = {
  type: 'fitCellContents',
  continuous: true,
  skipHeader: false,
  scaleUpToFitGridWidth: true,
  defaultMinWidth: 100,
  defaultMaxWidth: 420,
};
import { columnSearchFilterParams, isColumnGroup, prepareGridColumns, type GridColumnDef } from '@/lib/grid-filters';

const enterpriseLicense = process.env.NEXT_PUBLIC_AG_GRID_LICENSE_KEY;
if (enterpriseLicense) LicenseManager.setLicenseKey(enterpriseLicense);

if (typeof window !== 'undefined' && !(window as Window & { __agGridTrialConsole?: boolean }).__agGridTrialConsole) {
  (window as Window & { __agGridTrialConsole?: boolean }).__agGridTrialConsole = true;
  const originalError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    const text = args.map((arg) => String(arg)).join('\n');
    const trialBanner = text.includes('License Key Not Found')
      || text.includes('unlocked for trial')
      || text.includes('hide the watermark')
      || text.includes('AG Grid Enterprise License')
      || /^\*+$/.test(text.trim());
    if (trialBanner) return;
    originalError(...args);
  };
  if (!enterpriseLicense) {
    console.info('AG Grid Enterprise is in trial mode. Features are unlocked and a watermark is shown until NEXT_PUBLIC_AG_GRID_LICENSE_KEY is set.');
  }
}

ModuleRegistry.registerModules([AllEnterpriseModule]);

/** Quartz theme tuned to the tapestr.ai palette. Enterprise runs as a trial until a license key is set. */
export const appGridTheme = themeQuartz.withParams({
  fontFamily: 'inherit',
  fontSize: 12.5,
  headerFontSize: 12,
  headerFontWeight: 600,
  backgroundColor: '#ffffff',
  foregroundColor: '#0f172a',
  headerBackgroundColor: '#f8fafc',
  headerTextColor: '#6b7280',
  borderColor: '#e2e8f0',
  rowHoverColor: '#f1f5f9',
  accentColor: '#0e7490',
  selectedRowBackgroundColor: '#e0f2f7',
  spacing: 5,
  wrapperBorderRadius: 4,
});

export interface GridStore<T> {
  get: () => T;
  set: (next: T) => void;
  subscribe: (listener: () => void) => () => void;
}

/** Lets custom headers re-render without AG Grid remounting them (which would drop input focus). */
export function createGridStore<T>(initial: T): GridStore<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next) {
      state = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function useGridStore<T>(store: GridStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch));
}

function interactiveTarget(target: EventTarget | null | undefined) {
  const element = target as HTMLElement | null;
  return !!element?.closest?.('a, button, input, select, textarea, label');
}

/** The contains box stays on the column. The filter menu still lists the values. */
function withColumnSearch<T>(columns: GridColumnDef<T>[]): GridColumnDef<T>[] {
  return columns.map((column) => (
    isColumnGroup(column)
      ? { ...column, children: withColumnSearch(column.children) }
      : column.filter === 'agMultiColumnFilter' && column.floatingFilterComponent == null
        ? { ...column, floatingFilterComponent: ColumnLikeFilter }
        : column
  ));
}

export interface AppGridProps<T> {
  rows: T[];
  columns: GridColumnDef<T>[];
  getRowId?: (row: T) => string;
  /** Grow with the rows. Turn off for large lists so the grid can virtualize. */
  autoHeight?: boolean;
  height?: number | string;
  emptyMessage?: string;
  loading?: boolean;
  context?: unknown;
  onRowClicked?: (row: T) => void;
  onRowDoubleClicked?: (row: T) => void;
  onCellContextMenu?: (event: CellContextMenuEvent<T>) => void;
  /** Turns off the grid's own right-click menu, for cells that answer right-click themselves. */
  suppressContextMenu?: boolean;
  onCellValueChanged?: (event: CellValueChangedEvent<T>) => void;
  /** A click in an editable cell opens the editor instead of the row action. */
  singleClickEdit?: boolean;
  getRowClass?: (params: RowClassParams<T>) => string | string[] | undefined;
  className?: string;
  headerHeight?: number;
  /** Client-side column sort and filter. Off for server-paged and inline-edit grids. */
  enableSortFilter?: boolean;
  /** Show the per-column filter row under the headers. Defaults to enableSortFilter. */
  floatingFilters?: boolean;
  /** Fit columns to their header and cell contents, scaling to fill spare width. */
  autoFitColumns?: boolean;
  autoRowHeight?: boolean;
  onGridReady?: (api: GridApi<T>) => void;
  onFilterChanged?: (event: FilterChangedEvent<T>) => void;
  onSortChanged?: (event: SortChangedEvent<T>) => void;
  /** Enterprise: drop zone for row grouping. */
  rowGroupPanelShow?: 'always' | 'onlyWhenGrouping' | 'never';
  grandTotalRow?: 'top' | 'bottom' | 'pinnedTop' | 'pinnedBottom';
  pagination?: boolean;
  paginationPageSize?: number;
  paginationPageSizeSelector?: number[] | boolean;
  paginationPanels?: PaginationPanel[];
  /** Let group and detail rows count towards a page instead of paginating top-level rows only. */
  paginateChildRows?: boolean;
  /** Called after a page, page size or row count change, with the grid's API. */
  onPaginationChanged?: (api: GridApi<T>) => void;
  /** A change returns the grid to the first page, such as a new search or filter. */
  paginationResetKey?: string;
  autoGroupColumnDef?: ColDef<T>;
  /** Replaces named total functions such as sum. Read once, when the grid is made. */
  aggFuncs?: IAggFuncs<T>;
  pinnedTopRowData?: T[];
  pinnedBottomRowData?: T[];
  /** Rows a person can tick. Pass a constant, not a new object each render. */
  rowSelection?: RowSelectionOptions<T>;
  /** The ticked rows, after each change. */
  onSelectionChanged?: (rows: T[]) => void;
  isFullWidthRow?: IsFullWidthRow<T>;
  fullWidthCellRenderer?: any;
  /** Keep full-width rows at the grid width so they do not stretch with the columns. */
  embedFullWidthRows?: boolean;
  getRowHeight?: (params: RowHeightParams<T>) => number | undefined | null;
  /** Changing this asks the grid to remeasure row heights. */
  layoutKey?: string | number;
  /** Search across every row (the grid's quick filter). */
  quickFilterText?: string;
  includeHiddenColumnsInQuickFilter?: boolean;
  /** Totals for a group row from its rows, as one object, instead of a function per column. */
  getGroupRowAgg?: (params: GetGroupRowAggParams<T>) => any;
  /** Groups keep their order when the rows are sorted by a value column. */
  groupMaintainOrder?: boolean;
  /** -1 opens every group. */
  groupDefaultExpanded?: number;
  /** groupRows: each group is a full-width row, with no group column. */
  groupDisplayType?: 'singleColumn' | 'multipleColumns' | 'groupRows';
  /** For groupRows: what a group row shows, such as its own count. */
  groupRowRendererParams?: Record<string, unknown>;
  /** Enterprise master detail: an expandable record shows a detail row beneath it. */
  masterDetail?: boolean;
  detailCellRenderer?: any;
  /** Rows that have a detail row: return false for rows with no detail. */
  isRowMaster?: (row: T) => boolean;
  /** Grow each detail row to the height of its content. */
  detailRowAutoHeight?: boolean;
  /** Master rows open by default; 0 keeps every record row closed. */
  masterDefaultExpanded?: number;
  /** Reorders the rows of each level after the sort. Reorder `nodes` in place; never add or remove. */
  postSortRows?: (params: PostSortRowsParams<T>) => void;
  /** After sort, filter or new rows. */
  onModelUpdated?: (api: GridApi<T>) => void;
  /** A filter of the page's own, beside the column filters and search. Pass stable functions; call api.onFilterChanged() when it changes. */
  isExternalFilterPresent?: () => boolean;
  doesExternalFilterPass?: (node: IRowNode<T>) => boolean;
}

export function AppGrid<T>({
  rows,
  columns,
  getRowId,
  autoHeight = true,
  height = 480,
  emptyMessage = 'No rows',
  loading = false,
  context,
  onRowClicked,
  onRowDoubleClicked,
  onCellContextMenu,
  suppressContextMenu,
  onCellValueChanged,
  singleClickEdit = false,
  getRowClass,
  className,
  headerHeight,
  enableSortFilter = true,
  floatingFilters,
  autoFitColumns = false,
  autoRowHeight = false,
  onGridReady,
  onFilterChanged,
  onSortChanged,
  rowGroupPanelShow = 'always',
  grandTotalRow,
  pagination,
  paginationPageSize,
  paginationPageSizeSelector,
  paginationPanels,
  paginateChildRows,
  onPaginationChanged,
  paginationResetKey,
  autoGroupColumnDef,
  aggFuncs,
  pinnedTopRowData,
  pinnedBottomRowData,
  rowSelection,
  onSelectionChanged,
  isFullWidthRow,
  fullWidthCellRenderer,
  embedFullWidthRows,
  getRowHeight,
  layoutKey,
  quickFilterText,
  includeHiddenColumnsInQuickFilter,
  getGroupRowAgg,
  groupMaintainOrder,
  postSortRows,
  groupDefaultExpanded,
  groupDisplayType,
  groupRowRendererParams,
  masterDetail,
  detailCellRenderer,
  isRowMaster,
  detailRowAutoHeight,
  masterDefaultExpanded,
  onModelUpdated,
  isExternalFilterPresent,
  doesExternalFilterPass,
}: AppGridProps<T>) {
  const [popupParent, setPopupParent] = useState<HTMLElement | undefined>(undefined);
  const [api, setApi] = useState<GridApi<T> | null>(null);
  const paginationResetRef = useRef(paginationResetKey);

  useEffect(() => {
    setPopupParent(document.body);
  }, []);

  useEffect(() => {
    if (paginationResetRef.current === paginationResetKey) return;
    paginationResetRef.current = paginationResetKey;
    if (pagination) api?.paginationGoToFirstPage();
  }, [api, pagination, paginationResetKey]);

  useEffect(() => {
    api?.resetRowHeights();
    // getRowClass only runs when a row is built, so a class set from layout
    // state (an open row) would otherwise stay on after the state changes.
    api?.redrawRows();
  }, [api, layoutKey]);

  const showFloatingFilters = floatingFilters ?? enableSortFilter;
  const defaultColDef = useMemo<ColDef<T>>(() => ({
    sortable: enableSortFilter,
    floatingFilter: showFloatingFilters,
    resizable: true,
    minWidth: 110,
    autoHeight: autoRowHeight,
    wrapText: autoRowHeight,
    // Keys typed in a control drawn in a cell stay with it; the grid's own cell editor is an
    // input too, and needs Enter, Tab and Escape to save or cancel the edit.
    suppressKeyboardEvent: (params) => !params.editing && interactiveTarget(params.event.target),
  }), [autoRowHeight, enableSortFilter, showFloatingFilters]);

  const columnDefs = useMemo(
    () => withColumnSearch(prepareGridColumns(columns, enableSortFilter)),
    [columns, enableSortFilter],
  );
  // A grid the user groups puts the group column at the left edge, ahead of
  // any columns pinned left (Follow, ID), rather than after them.
  const groupColumn = useMemo<ColDef<T>>(() => ({
    ...(autoGroupColumnDef ?? {
      headerName: 'Group',
      minWidth: 220,
      flex: 1,
      filter: 'agMultiColumnFilter',
      floatingFilter: true,
      floatingFilterComponent: ColumnLikeFilter,
      filterParams: columnSearchFilterParams(),
    }),
    pinned: 'left',
    lockPosition: 'left',
  }), [autoGroupColumnDef]);

  const handleReady = (event: GridReadyEvent<T>) => {
    setApi(event.api);
    onGridReady?.(event.api);
  };

  const handleRowClicked = (event: RowClickedEvent<T>) => {
    if (!onRowClicked || !event.data) return;
    if (interactiveTarget(event.event?.target)) return;
    if (clickedCellIsEditable(event)) return;
    onRowClicked(event.data);
  };

  const handleRowDoubleClicked = (event: RowDoubleClickedEvent<T>) => {
    if (!onRowDoubleClicked || !event.data) return;
    if (interactiveTarget(event.event?.target)) return;
    onRowDoubleClicked(event.data);
  };

  return (
    <div
      className={`app-grid${onRowClicked ? ' is-clickable' : ''}${className ? ` ${className}` : ''}`}
      style={autoHeight ? undefined : { height, width: '100%' }}
      onContextMenu={suppressContextMenu ? (event) => event.preventDefault() : undefined}
    >
      <AgGridReact<T>
        modules={[AllEnterpriseModule]}
        theme={appGridTheme}
        rowData={rows}
        columnDefs={columnDefs}
        defaultColDef={defaultColDef}
        components={gridComponents}
        getRowId={getRowId ? (params: GetRowIdParams<T>) => getRowId(params.data) : undefined}
        domLayout={autoHeight ? 'autoHeight' : 'normal'}
        headerHeight={headerHeight}
        floatingFiltersHeight={showFloatingFilters ? 36 : undefined}
        loading={loading}
        overlayNoRowsTemplate={`<span class="app-grid-empty">${escapeHtml(emptyMessage)}</span>`}
        context={context}
        onGridReady={handleReady}
        onFilterChanged={onFilterChanged}
        onSortChanged={onSortChanged}
        rowGroupPanelShow={rowGroupPanelShow}
        grandTotalRow={grandTotalRow}
        {...(aggFuncs ? { aggFuncs } : {})}
        suppressAggFuncInHeader
        pagination={pagination}
        paginationPageSize={paginationPageSize}
        paginationPageSizeSelector={pagination ? (paginationPageSizeSelector ?? [20, 50, 100]) : undefined}
        paginationPanels={pagination ? paginationPanels : undefined}
        paginateChildRows={pagination ? paginateChildRows : undefined}
        onPaginationChanged={pagination && onPaginationChanged ? (event) => onPaginationChanged(event.api) : undefined}
        autoGroupColumnDef={rowGroupPanelShow === 'never' ? autoGroupColumnDef : groupColumn}
        onRowClicked={onRowClicked ? handleRowClicked : undefined}
        onRowDoubleClicked={onRowDoubleClicked ? handleRowDoubleClicked : undefined}
        onCellContextMenu={onCellContextMenu}
        suppressContextMenu={suppressContextMenu}
        onCellValueChanged={onCellValueChanged}
        singleClickEdit={singleClickEdit}
        getRowClass={getRowClass}
        pinnedTopRowData={pinnedTopRowData}
        pinnedBottomRowData={pinnedBottomRowData}
        {...(rowSelection ? { rowSelection } : {})}
        onSelectionChanged={onSelectionChanged ? (event) => onSelectionChanged(event.api.getSelectedRows()) : undefined}
        autoSizeStrategy={autoFitColumns ? AUTO_FIT_COLUMNS : undefined}
        isFullWidthRow={isFullWidthRow}
        fullWidthCellRenderer={fullWidthCellRenderer}
        embedFullWidthRows={embedFullWidthRows}
        getRowHeight={getRowHeight}
        quickFilterText={quickFilterText}
        includeHiddenColumnsInQuickFilter={includeHiddenColumnsInQuickFilter}
        getGroupRowAgg={getGroupRowAgg}
        groupMaintainOrder={groupMaintainOrder}
        postSortRows={postSortRows}
        groupDefaultExpanded={groupDefaultExpanded}
        {...(groupDisplayType ? { groupDisplayType } : {})}
        {...(groupRowRendererParams ? { groupRowRendererParams } : {})}
        {...(masterDetail ? { masterDetail: true } : {})}
        {...(detailCellRenderer ? { detailCellRenderer } : {})}
        {...(isRowMaster ? { isRowMaster: (dataItem: T) => isRowMaster(dataItem) } : {})}
        {...(detailRowAutoHeight ? { detailRowAutoHeight: true } : {})}
        {...(masterDefaultExpanded != null ? { masterDefaultExpanded } : {})}
        onModelUpdated={onModelUpdated ? (event) => onModelUpdated(event.api) : undefined}
        isExternalFilterPresent={isExternalFilterPresent}
        doesExternalFilterPass={doesExternalFilterPass}
        popupParent={popupParent}
        enableCellTextSelection
        ensureDomOrder
        animateRows={false}
        suppressDragLeaveHidesColumns
        suppressCellFocus={false}
      />
    </div>
  );
}

function clickedCellIsEditable<T>(event: RowClickedEvent<T>): boolean {
  // With singleClickEdit the editor has already replaced the clicked element, which is then
  // detached and has no cell to find: a row being edited is the click on an editable cell.
  const rowIndex = event.node?.rowIndex;
  if (rowIndex != null && event.api.getEditingCells().some((cell) => cell.rowIndex === rowIndex && !cell.rowPinned)) return true;
  const target = event.event?.target;
  const cell = target instanceof Element ? target.closest('.ag-cell') : null;
  const colId = cell?.getAttribute('col-id');
  if (!colId || !event.node) return false;
  return Boolean(event.api.getColumn(colId)?.isCellEditable(event.node));
}

export type { CellContextMenuEvent, CellValueChangedEvent, ColDef, FilterChangedEvent, GridApi, SortChangedEvent };
