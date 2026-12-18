'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { GetGroupRowAggParams, ICellRendererParams, IRowNode, PostSortRowsParams, RowClassParams, RowHeightParams } from 'ag-grid-community';
import type { SurfaceGridColumn, SurfaceGridProps } from '@tapestrai/surface-sdk';
import { AppGrid, type ColDef, type GridApi, type SortChangedEvent } from '@/components/grid/AppGrid';
import { familyOrder } from '@/lib/family-order';
import { textContainsFilterParams } from '@/lib/grid-filters';

/** The grid's own id for the column that holds the groups. */
const AUTO_GROUP = 'ag-Grid-AutoColumn';
const GROUP = '__group';
const SEARCH = '__search';

interface Agg<T, TTotal> { rows: T[]; total: TTotal | undefined }

interface CellParams<T, TTotal> extends ICellRendererParams<T> {
  surfaceColumn: SurfaceGridColumn<T, TTotal>;
  first: boolean;
  groupLabel?: (key: string, rows: readonly T[]) => ReactNode;
  totalLabel?: (rows: readonly T[]) => ReactNode;
  /** How deep a nested row is drawn: 0 at the top level. */
  depthOf?: (row: T) => number;
  /** With collapsible nesting: how a row's children are drawn now. */
  nestOf?: (row: T) => Nest;
  /** Opens or closes one row's children. */
  toggleNest?: (id: string) => void;
  rowIdOf?: (row: T) => string;
}

/**
 * A row's place in collapsible nesting. `kids` counts the rows directly under it. `open` is null
 * when there is no toggle to draw (no children, or a search or filter is showing every match).
 */
interface Nest { kids: number; open: boolean | null; toggles: boolean }

function aggOf<T, TTotal>(node: IRowNode<T>): Agg<T, TTotal> | null {
  const own = node.aggData as Agg<T, TTotal> | undefined;
  const sibling = (node as IRowNode<T> & { sibling?: IRowNode<T> }).sibling?.aggData as Agg<T, TTotal> | undefined;
  return own?.rows ? own : sibling?.rows ? sibling : null;
}

function GroupToggle({ node }: { node: IRowNode }) {
  const [open, setOpen] = useState(node.expanded);
  useEffect(() => {
    const sync = () => setOpen(node.expanded);
    node.addEventListener('expandedChanged', sync);
    return () => node.removeEventListener('expandedChanged', sync);
  }, [node]);
  return (
    <button type="button" className="sg-toggle" aria-expanded={open} aria-label={open ? 'Collapse group' : 'Expand group'} onClick={() => node.setExpanded(!open)}>
      {open ? '▾' : '▸'}
    </button>
  );
}

/** Opens or closes the rows nested under one row. A fixed width, so names line up with or without it. */
function NestToggle({ nest, id, toggle }: { nest: Nest; id: string; toggle?: (id: string) => void }) {
  if (!nest.toggles) return null;
  if (nest.open == null || !toggle) return <span className="sg-nest-toggle" aria-hidden="true" />;
  const what = `${nest.kids} nested ${nest.kids === 1 ? 'row' : 'rows'}`;
  return (
    <button
      type="button"
      className="sg-nest-toggle"
      aria-expanded={nest.open}
      aria-label={nest.open ? `Hide ${what}` : `Show ${what}`}
      title={nest.open ? `Hide ${what}` : `Show ${what}`}
      onClick={() => toggle(id)}
    >
      <span aria-hidden="true">{nest.open ? '▾' : '▸'}</span>
      {/* The count is drawn by CSS: it is a label, not a figure that opens sources. */}
      <small data-kids={nest.kids} aria-hidden="true" />
    </button>
  );
}

function SurfaceCell<T, TTotal>(params: CellParams<T, TTotal>) {
  const { node, surfaceColumn: column, first } = params;
  const summary = node.group || node.footer || node.rowPinned;
  if (!summary) {
    if (!params.data) return null;
    const value = column.value(params.data);
    const content = column.cell ? column.cell(params.data) : value == null ? '' : String(value);
    const depth = first ? params.depthOf?.(params.data) ?? 0 : 0;
    const nest = first ? params.nestOf?.(params.data) : undefined;
    const toggle = nest && params.rowIdOf ? <NestToggle nest={nest} id={params.rowIdOf(params.data)} toggle={params.toggleNest} /> : null;
    if (!depth && !toggle) return <>{content}</>;
    if (!depth) return <span className="sg-nest">{toggle}<span className="sg-nest-body">{content}</span></span>;
    return (
      <span className={`sg-nest${nest?.toggles ? ' sg-nest-collapsible' : ''}`} style={{ paddingLeft: nest?.toggles ? (depth - 1) * 34 + 16 : (depth - 1) * 20 }}>
        <span className="sg-elbow" aria-hidden="true">└</span>
        {nest?.open != null && toggle}
        <span className="sg-nest-body">{content}</span>
      </span>
    );
  }
  const agg = aggOf<T, TTotal>(node);
  if (!agg) return null;
  const isTotal = !node.group || node.footer;
  if (first) {
    if (isTotal) return <span className="sg-label">{params.totalLabel?.(agg.rows) ?? 'Total'}</span>;
    return (
      <span className="sg-label">
        <GroupToggle node={node} />
        {params.groupLabel?.(String(node.key ?? ''), agg.rows) ?? String(node.key ?? '')}
      </span>
    );
  }
  if (!column.total || agg.total === undefined) return null;
  const label = isTotal ? 'Total' : String(node.key ?? '');
  return <>{column.total(agg.total, agg.rows, label)}</>;
}

function leavesOf<T>(nodes: readonly IRowNode<T>[]): T[] {
  const out: T[] = [];
  for (const node of nodes) {
    if (node.group) out.push(...leavesOf(node.childrenAfterFilter ?? []));
    else if (node.data) out.push(node.data);
  }
  return out;
}

/** The rows shown, with every row folded away under them. Each row once. */
function withFolded<T>(shown: readonly T[], kidsOf: ReadonlyMap<string, readonly T[]>, rowId: (row: T) => string): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  const add = (row: T) => {
    const id = rowId(row);
    if (seen.has(id)) return;
    seen.add(id);
    out.push(row);
    for (const kid of kidsOf.get(id) ?? []) add(kid);
  };
  shown.forEach(add);
  return out;
}

const compareValues = (a: unknown, b: unknown) => {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
};

/**
 * The grid a surface gets as host.Grid. Columns sort and filter on their value and draw their
 * cell, so a surface keeps its right-click bindings. Group and total rows draw totals over the
 * rows left after search and filters, never over rows the user cannot see.
 */
export function SurfaceGrid<T, TTotal = never>({
  rows,
  columns,
  rowId,
  totals,
  groupBy,
  parentId,
  collapseChildren = false,
  totalLabel,
  search,
  sort,
  onShownChange,
  rowHeight = 40,
  height = 'calc(100vh - 300px)',
  emptyMessage = 'No rows.',
}: SurfaceGridProps<T, TTotal>) {
  const [text, setText] = useState('');
  const [shown, setShown] = useState<number | null>(null);
  const [filtered, setFiltered] = useState(false);
  const apiRef = useRef<GridApi<T> | null>(null);
  const lastShown = useRef('');
  const [sortValue, setSort] = sort ?? [null, undefined];
  const grouped = Boolean(groupBy);
  const firstColumn = columns[0];

  // Nesting: each row's parent among the rows, and the group of the row at the top of its family.
  const family = useMemo(() => {
    if (!parentId) return null;
    const byId = new Map(rows.map((row) => [rowId(row), row]));
    const parentOf = new Map<string, string>();
    for (const row of rows) {
      const id = rowId(row);
      const parent = parentId(row);
      if (parent != null && parent !== id && byId.has(parent)) parentOf.set(id, parent);
    }
    const topOf = (row: T) => {
      const seen = new Set([rowId(row)]);
      let top = row;
      for (let up = parentOf.get(rowId(top)); up != null && !seen.has(up); up = parentOf.get(up)) {
        seen.add(up);
        top = byId.get(up)!;
      }
      return top;
    };
    const kidsOf = new Map<string, T[]>();
    for (const [id, parent] of parentOf) kidsOf.set(parent, [...(kidsOf.get(parent) ?? []), byId.get(id)!]);
    return { parentOf, topOf, kidsOf };
  }, [rows, rowId, parentId]);
  const groupKeyOf = useCallback((row: T) => (groupBy ? groupBy.key(family ? family.topOf(row) : row) : ''), [groupBy, family]);
  const depths = useRef(new Map<string, number>());
  const depthOf = useCallback((row: T) => depths.current.get(rowId(row)) ?? 0, [rowId]);

  // Collapsible nesting: children start hidden. Only the rows a person opened are kept.
  const collapsible = Boolean(collapseChildren && family && family.parentOf.size);
  const kidCount = useMemo(() => {
    const out = new Map<string, number>();
    for (const parent of family?.parentOf.values() ?? []) out.set(parent, (out.get(parent) ?? 0) + 1);
    return out;
  }, [family]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const openedRef = useRef(opened);
  openedRef.current = opened;
  // A search or a column filter shows every match, nested or not, whatever is collapsed.
  const textRef = useRef(text);
  textRef.current = text;
  const searching = useCallback(() => Boolean(textRef.current) || Boolean(apiRef.current?.isColumnFilterPresent()), []);
  // Folding starts once the grid has its rows: a filter on an empty grid announces "no matching rows".
  const readyRef = useRef(false);
  const collapsing = useCallback(() => collapsible && readyRef.current && !searching(), [collapsible, searching]);
  const nestOf = useCallback((row: T): Nest => {
    const kids = kidCount.get(rowId(row)) ?? 0;
    return { kids, toggles: true, open: kids && !searching() ? openedRef.current.has(rowId(row)) : null };
  }, [kidCount, rowId, searching]);
  const toggleNest = useCallback((id: string) => {
    setOpened((now) => {
      const next = new Set(now);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const parents = useMemo(() => [...kidCount.keys()], [kidCount]);
  const allOpen = parents.length > 0 && parents.every((id) => opened.has(id));
  // A row is hidden while any row above it is closed.
  const doesExternalFilterPass = useCallback((node: IRowNode<T>) => {
    if (!node.data || !family) return true;
    const seen = new Set<string>();
    for (let up = family.parentOf.get(rowId(node.data)); up != null && !seen.has(up); up = family.parentOf.get(up)) {
      seen.add(up);
      if (!openedRef.current.has(up)) return false;
    }
    return true;
  }, [family, rowId]);
  useEffect(() => { apiRef.current?.onFilterChanged(); }, [opened]);

  const orderOf = useMemo(() => {
    const order = new Map((groupBy?.order ?? []).map((key, index) => [key, index]));
    return (key: string) => order.get(key) ?? order.size;
  }, [groupBy?.order]);

  const sortedRows = useMemo(() => {
    // The grid makes groups in the order it first meets them.
    const byGroup = groupBy ? [...rows].sort((a, b) => orderOf(groupKeyOf(a)) - orderOf(groupKeyOf(b))) : [...rows];
    return family ? familyOrder(byGroup, rowId, family.parentOf).map((entry) => entry.item) : byGroup;
  }, [rows, groupBy, groupKeyOf, orderOf, family, rowId]);

  // After each sort, a child follows its parent. Reorders only: the rows' totals are untouched.
  const postSortRows = useCallback(({ nodes }: PostSortRowsParams<T>) => {
    if (!family) return;
    const ordered = familyOrder(nodes, (node) => (node.data && !node.group ? rowId(node.data) : null), family.parentOf);
    ordered.forEach((entry, index) => {
      nodes[index] = entry.item;
      if (entry.item.data && !entry.item.group) depths.current.set(rowId(entry.item.data), entry.depth);
    });
  }, [family, rowId]);

  const sortFor = useCallback((id: string) => {
    if (!sortValue) return null;
    const desc = sortValue.startsWith('-');
    return sortValue.replace(/^-/, '') === id ? (desc ? 'desc' : 'asc') : null;
  }, [sortValue]);

  const columnDef = useCallback((column: SurfaceGridColumn<T, TTotal>, first: boolean): ColDef<T> => {
    const number = column.kind === 'number';
    return {
      colId: first && grouped ? AUTO_GROUP : column.id,
      headerName: column.header,
      valueGetter: (p) => (p.data ? column.value(p.data) : null),
      cellRenderer: SurfaceCell,
      cellRendererParams: {
        surfaceColumn: column,
        first,
        groupLabel: groupBy?.label,
        totalLabel,
        depthOf: family ? depthOf : undefined,
        ...(collapsible ? { nestOf, toggleNest, rowIdOf: rowId } : {}),
      },
      cellClass: number ? 'sg-num' : first ? 'sg-first' : undefined,
      headerClass: number ? 'ag-right-aligned-header' : undefined,
      filter: number ? 'agNumberColumnFilter' : 'agTextColumnFilter',
      filterParams: number ? { buttons: ['reset'], maxNumConditions: 1 } : textContainsFilterParams(),
      floatingFilter: true,
      // The filter row has its own button; a header click sorts. The menu button only cost width.
      suppressHeaderMenuButton: true,
      // The first column wraps and the row grows to fit, so a long name or description is never cut.
      autoHeight: first,
      wrapText: first,
      getQuickFilterText: () => '',
      enableRowGroup: false,
      sort: sortFor(column.id),
      minWidth: column.minWidth ?? (number ? 100 : 220),
      flex: column.flex ?? (first ? 2 : 1),
      comparator: first && grouped
        ? (a, b, nodeA, nodeB, desc) => (nodeA.group && nodeB.group
          // Groups keep their order, whichever way the column sorts.
          ? (orderOf(String(nodeA.key)) - orderOf(String(nodeB.key))) * (desc ? -1 : 1)
          : compareValues(a, b))
        : compareValues,
    };
  }, [grouped, groupBy?.label, totalLabel, sortFor, orderOf, family, depthOf, collapsible, nestOf, toggleNest, rowId]);

  const columnDefs = useMemo<ColDef<T>[]>(() => {
    const hidden: ColDef<T>[] = [{
      colId: SEARCH,
      hide: true,
      filter: false,
      enableRowGroup: false,
      suppressColumnsToolPanel: true,
      valueGetter: () => null,
      getQuickFilterText: (p) => (!p.data ? '' : [
        ...columns.map((c) => (c.kind === 'number' ? '' : String(c.value(p.data!) ?? ''))),
        ...columns.map((c) => c.searchText?.(p.data!) ?? ''),
        groupBy ? groupKeyOf(p.data) : '',
      ].join(' ')),
    }];
    if (groupBy) {
      hidden.push({ colId: GROUP, hide: true, rowGroup: true, filter: false, suppressColumnsToolPanel: true, valueGetter: (p) => (p.data ? groupKeyOf(p.data) : null) });
    }
    const shownColumns = grouped ? columns.slice(1).map((c) => columnDef(c, false)) : columns.map((c, i) => columnDef(c, i === 0));
    return [...hidden, ...shownColumns];
  }, [columns, groupBy, groupKeyOf, grouped, columnDef]);

  const autoGroupColumnDef = useMemo(() => (grouped && firstColumn ? columnDef(firstColumn, true) : undefined), [grouped, firstColumn, columnDef]);

  const getGroupRowAgg = useCallback((params: GetGroupRowAggParams<T>): Agg<T, TTotal> => {
    // Collapsed rows are only folded away, not filtered out: totals still count them.
    const shownLeaves = leavesOf(params.nodes);
    const leaves = collapsing() && family ? withFolded(shownLeaves, family.kidsOf, rowId) : shownLeaves;
    return { rows: leaves, total: totals ? totals(leaves) : undefined };
  }, [totals, collapsing, family, rowId]);

  const report = useCallback((api: GridApi<T>) => {
    const out: T[] = [];
    const summaries: IRowNode<T>[] = [];
    api.forEachNodeAfterFilterAndSort((node) => {
      if (node.group) summaries.push(node);
      else if (node.data) out.push(node.data);
    });
    for (let i = 0; i < api.getPinnedBottomRowCount(); i += 1) {
      const pinned = api.getPinnedBottomRow(i);
      if (pinned) summaries.push(pinned);
    }
    // The grid redraws a cell only when its value changes, and a group row's totals are not its value.
    if (summaries.length) api.refreshCells({ rowNodes: summaries, force: true });
    // A row's depth changes when the search or filters hide its parent.
    if (family && firstColumn) api.refreshCells({ columns: [grouped ? AUTO_GROUP : firstColumn.id], force: true });
    const active = Boolean(text) || api.isColumnFilterPresent();
    setShown(out.length);
    setFiltered(active);
    const key = `${active}|${text}|${out.map(rowId).join(',')}`;
    if (key === lastShown.current) return;
    lastShown.current = key;
    onShownChange?.(out, { search: text, active });
  }, [text, rowId, onShownChange, family, firstColumn, grouped]);

  const onSortChanged = useCallback((event: SortChangedEvent<T>) => {
    const api = apiRef.current;
    // Only a sort the user made goes in the URL. The grid also reports sorts it re-applies from new columns.
    if (!api || !setSort || event.source !== 'uiColumnSorted') return;
    const state = api.getColumnState().find((c) => c.sort);
    if (!state) { setSort(null); return; }
    const id = state.colId === AUTO_GROUP ? firstColumn?.id : state.colId;
    setSort(id ? `${state.sort === 'desc' ? '-' : ''}${id}` : null);
  }, [setSort, firstColumn]);

  const clear = () => {
    setText('');
    apiRef.current?.setFilterModel(null);
  };

  const getRowClass = useCallback((p: RowClassParams<T>) => (
    p.node.footer || (p.node.rowPinned && !p.node.data) ? 'sg-total' : p.node.group ? 'sg-group' : undefined
  ), []);
  const getRowHeight = useCallback((p: RowHeightParams<T>) => (p.node.group || p.node.footer ? 40 : rowHeight), [rowHeight]);

  const [one, many] = search?.noun ?? ['row', 'rows'];
  const nestButton = collapsible && (
    <button
      type="button"
      className="btn btn-sm sg-nest-all"
      disabled={filtered}
      title={filtered ? 'Every match shows while you search or filter.' : undefined}
      onClick={() => setOpened(allOpen ? new Set() : new Set(parents))}
    >
      {allOpen ? 'Collapse all' : 'Expand all'}
    </button>
  );
  return (
    <div className="sg">
      {!search && nestButton && <div className="sg-bar">{nestButton}</div>}
      {search && (
        <div className="sg-bar">
          <input
            type="search"
            className="sg-search"
            placeholder={search.placeholder}
            aria-label={search.placeholder}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <span className="sg-count" role="status">
            {shown == null ? '' : filtered ? `${shown.toLocaleString('en-US')} of ${rows.length.toLocaleString('en-US')} ${rows.length === 1 ? one : many}` : `${rows.length.toLocaleString('en-US')} ${rows.length === 1 ? one : many}`}
          </span>
          {filtered && <button type="button" className="btn btn-sm" onClick={clear}>Clear search and filters</button>}
          {nestButton}
        </div>
      )}
      <AppGrid<T>
        className={family ? 'sg-grid sg-nested' : 'sg-grid'}
        rows={sortedRows}
        columns={columnDefs}
        getRowId={rowId}
        autoHeight={false}
        height={height}
        emptyMessage={emptyMessage}
        rowGroupPanelShow="never"
        autoGroupColumnDef={autoGroupColumnDef}
        groupDefaultExpanded={-1}
        groupMaintainOrder
        postSortRows={family ? postSortRows : undefined}
        getGroupRowAgg={groupBy || totals || totalLabel ? getGroupRowAgg : undefined}
        grandTotalRow={totalLabel ? 'pinnedBottom' : undefined}
        quickFilterText={text}
        includeHiddenColumnsInQuickFilter
        suppressContextMenu
        getRowClass={getRowClass}
        getRowHeight={getRowHeight}
        onGridReady={(api) => {
          apiRef.current = api;
          readyRef.current = true;
          if (collapsible) api.onFilterChanged();
        }}
        onModelUpdated={report}
        isExternalFilterPresent={collapsible ? collapsing : undefined}
        doesExternalFilterPass={collapsible ? doesExternalFilterPass : undefined}
        onSortChanged={onSortChanged}
      />
    </div>
  );
}
