'use client';

import { useEffect, useMemo, useState } from 'react';
import type { CellContextMenuEvent, ColDef, ColGroupDef, GridApi, RowSelectionOptions } from 'ag-grid-community';
import { AppGrid } from '@/components/grid/AppGrid';
import { tableCellAlign } from '@/lib/attribute-display';
import { RECORD_COUNT, viewColumnKey, viewGridField, type EntityView, type EntityViewColumn, type ViewHighlightRule } from '@/lib/entity-views';
import { numericValue } from '@/lib/grid-aggregation';
import { columnSearchFilterParams } from '@/lib/grid-filters';
import { columnSectionGroups, highlightFor } from '@/lib/view-experience';
import { SUMMARY_ROW_KEY, SUMMARY_ROW_KEYS, summaryColumnInfo, type SummaryRow } from '@/lib/view-summary';

/** The most rows one opening can name: the grid's limit for a key filter. */
const MAX_CHOSEN = 1000;
const TOTAL_ROW = '__total';
/** The choice that opens the records themselves, not a saved view. */
export const RECORDS_TARGET = '__records';

const SELECTION: RowSelectionOptions<Record<string, unknown>> = {
  mode: 'multiRow',
  checkboxes: true,
  headerCheckbox: true,
  selectAll: 'filtered',
  enableClickSelection: false,
};

export interface SummaryColumnView {
  column: EntityViewColumn;
  heading: string;
  /** The attribute path, for the header's tooltip. */
  path: string;
  attr?: { dataType?: string | null; aggregationType?: string | null; weightAttributeCode?: string | null; referenceListCode?: string | null };
}

/** What a summary cell shows, for the table and for the assistant. */
export function summaryCellText(
  item: SummaryColumnView,
  value: unknown,
  format: (column: EntityViewColumn, value: unknown, dataType?: string) => string,
): string {
  const { aggregate, group } = item.column;
  if (value == null || value === '') return group ? '(blank)' : '';
  if (aggregate === 'count' || aggregate === 'count_distinct') return Number(value).toLocaleString();
  // An average of whole numbers is not a whole number.
  const type = String(item.attr?.dataType || '').toUpperCase();
  const averaged = (aggregate === 'avg' || aggregate === 'weighted_avg') && type === 'INTEGER';
  return format(item.column, value, averaged ? 'DECIMAL' : undefined);
}

export function ViewSummaryTable({
  columns,
  rows,
  totals,
  loading,
  allShown,
  targets,
  format,
  highlights,
  pageSize,
  paginationResetKey,
  onPaginationChanged,
  onOpen,
  onExplain,
}: {
  columns: SummaryColumnView[];
  rows: SummaryRow[];
  /** The totals of every record matched, whether or not every row is shown. */
  totals: Record<string, unknown> | null;
  loading: boolean;
  /** Every row of the summary is loaded. */
  allShown: boolean;
  /** Views of this entity type the chosen rows can open, besides the records themselves. */
  targets: Array<Pick<EntityView, 'id' | 'viewName'>>;
  format: (column: EntityViewColumn, value: unknown, dataType?: string) => string;
  highlights?: ViewHighlightRule[];
  /** Rows shown on one page of the grid. */
  pageSize: number;
  paginationResetKey?: string;
  onPaginationChanged?: (api: GridApi<Record<string, unknown>>) => void;
  /** Open a view narrowed to the chosen rows. Null rows means every row. */
  onOpen: (targetId: string, rows: SummaryRow[] | null) => void;
  /** Right-click on a figure: how it is worked out. A null row is the total; a null column the record count. */
  onExplain: (row: SummaryRow | null, column: EntityViewColumn | null, value: string) => void;
}) {
  const [chosen, setChosen] = useState<SummaryRow[]>([]);
  const [target, setTarget] = useState(RECORDS_TARGET);
  // The grid keeps rows ticked by their group values when it reads again; keep the same ones, with their new figures.
  useEffect(() => {
    setChosen((current) => {
      const keys = new Set(current.map((row) => row[SUMMARY_ROW_KEY]));
      return rows.filter((row) => keys.has(row[SUMMARY_ROW_KEY]));
    });
  }, [rows]);
  const targetId = target === RECORDS_TARGET || targets.some((view) => view.id === target) ? target : RECORDS_TARGET;

  const grouped = columns.filter((item) => item.column.group);
  const every = allShown && rows.length > 0 && chosen.length === rows.length;
  const tooMany = !every && chosen.length > MAX_CHOSEN;

  const columnDefs = useMemo<Array<ColDef<Record<string, unknown>> | ColGroupDef<Record<string, unknown>>>>(() => {
    const pinned = columns.map((item, index) => ({ item, index })).filter((entry) => entry.item.column.pinned);
    const unpinned = columns.map((item, index) => ({ item, index })).filter((entry) => !entry.item.column.pinned);
    const sections = columnSectionGroups(unpinned.map((entry) => entry.item.column));
    const displayOrder = [
      ...pinned.map((entry) => entry.index),
      ...sections.flatMap((section) => section.indices.map((index) => unpinned[index].index)),
    ];
    const firstKey = displayOrder.length ? viewColumnKey(columns[displayOrder[0]].column) : RECORD_COUNT;
    const leaves: ColDef<Record<string, unknown>>[] = columns.map((item) => {
      const key = viewColumnKey(item.column);
      const info = summaryColumnInfo(item.attr);
      const counted = item.column.aggregate === 'count' || item.column.aggregate === 'count_distinct';
      const numeric = counted || info.kind === 'number';
      const date = !counted && info.kind === 'date';
      return {
        colId: key,
        headerName: item.heading,
        headerTooltip: item.path,
        filter: numeric ? 'agNumberColumnFilter' : date ? 'agDateColumnFilter' : 'agMultiColumnFilter',
        filterParams: numeric || date ? { maxNumConditions: 2, buttons: ['reset'] } : columnSearchFilterParams(),
        minWidth: 140,
        flex: 1,
        pinned: item.column.pinned ? 'left' : null,
        cellStyle: { textAlign: numeric ? 'right' : item.attr?.referenceListCode ? 'left' : tableCellAlign(item.attr?.dataType || 'TEXT') },
        cellClass: (params: any) => {
          const classes = ['attr-inspectable'];
          if (params.data && !params.data[TOTAL_ROW]) {
            const rule = highlightFor(highlights, params.data, key)
              || highlightFor(highlights, params.data, viewGridField(item.column));
            if (rule) classes.push(`ev-tone-${rule.tone}`);
          }
          return classes.join(' ');
        },
        // A group value is read from an attribute; a total is worked out. Both answer right-click.
        cellRenderer: (params: any) => {
          if (params.data?.[TOTAL_ROW] && item.column.group) return <span>{params.valueFormatted}</span>;
          const rule = params.data && !params.data[TOTAL_ROW]
            ? (highlightFor(highlights, params.data, key) || highlightFor(highlights, params.data, viewGridField(item.column)))
            : null;
          const content = params.valueFormatted || '';
          const inner = params.data?.[TOTAL_ROW] ? content : rule?.badge
            ? <span className={`ev-badge ev-badge-${rule.tone}`}>{content}</span>
            : content;
          return <span {...(item.column.group ? { 'data-attr': item.column.field } : { 'data-derived': '' })}>{inner}</span>;
        },
        valueGetter: (params) => {
          const value = params.data?.[key];
          if (params.data?.[TOTAL_ROW] && item.column.group) return key === firstKey ? 'All records' : null;
          if (value == null || value === '') return null;
          if (numeric) return numericValue(value);
          return item.attr?.referenceListCode ? format(item.column, value) : String(value);
        },
        valueFormatter: (params) => {
          if (params.data?.[TOTAL_ROW] && item.column.group) return key === firstKey ? 'All records' : '';
          return summaryCellText(item, params.data?.[key], format) || (item.column.group ? '' : '—');
        },
      };
    });
    const defs: Array<ColDef<Record<string, unknown>> | ColGroupDef<Record<string, unknown>>> = pinned.map((entry) => leaves[entry.index]);
    sections.forEach((section, sectionIndex) => {
      const children = section.indices.map((index) => leaves[unpinned[index].index]);
      if (section.title) {
        defs.push({
          groupId: `ev-section-${sectionIndex}`,
          headerName: section.title,
          headerTooltip: section.title,
          headerClass: 'ev-column-section',
          marryChildren: true,
          children,
        } satisfies ColGroupDef<Record<string, unknown>>);
      } else {
        defs.push(...children);
      }
    });
    defs.push({
      colId: RECORD_COUNT,
      headerName: 'Records',
      headerTooltip: 'How many records the row covers',
      filter: 'agNumberColumnFilter',
      minWidth: 110,
      flex: 1,
      cellStyle: { textAlign: 'right' },
      cellClass: 'attr-inspectable',
      valueGetter: (params) => numericValue(params.data?.[RECORD_COUNT]),
      valueFormatter: (params) => (params.value == null ? '' : Number(params.value).toLocaleString()),
      cellRenderer: (params: any) => <span data-derived="">{params.valueFormatted}</span>,
    });
    return defs;
  }, [columns, format, highlights]);

  // With no group by there is one row, which already is the total.
  const totalRow = useMemo(
    () => (grouped.length && totals && rows.length ? [{ ...totals, [TOTAL_ROW]: true, [SUMMARY_ROW_KEY]: TOTAL_ROW }] : []),
    [grouped.length, totals, rows.length],
  );

  const explain = (event: CellContextMenuEvent<Record<string, unknown>>) => {
    const key = event.column?.getColId?.() || '';
    const row = event.data;
    const item = columns.find((entry) => viewColumnKey(entry.column) === key);
    if (!row || (!item && key !== RECORD_COUNT)) return;
    const total = Boolean(row[TOTAL_ROW]);
    if (total && item?.column.group) return;
    (event.event as MouseEvent | undefined)?.preventDefault();
    const text = item ? summaryCellText(item, row[key], format) : Number(row[key] ?? 0).toLocaleString();
    onExplain(total ? null : (row as SummaryRow), item?.column ?? null, text);
  };

  return (
    <>
      <div className="entity-views-open" role="group" aria-label="Open chosen rows">
        {chosen.length === 0 ? (
          <span className="entity-views-hint">Tick rows to open their records in a view. Double-click a row to see its records.</span>
        ) : (
          <>
            <span className="entity-views-chosen">{`${chosen.length.toLocaleString()} ${chosen.length === 1 ? 'row' : 'rows'} chosen`}</span>
            <label className="entity-views-picker">
              <span>Open in</span>
              <select className="xp-input" value={targetId} onChange={(event) => setTarget(event.target.value)}>
                <option value={RECORDS_TARGET}>Records behind these rows</option>
                {targets.map((view) => <option key={view.id} value={view.id}>{view.viewName}</option>)}
              </select>
            </label>
            <button type="button" className="btn btn-sm btn-primary" disabled={tooMany} onClick={() => onOpen(targetId, every ? null : chosen)}>Open</button>
            {tooMany && <span className="entity-views-hint">Choose at most {MAX_CHOSEN.toLocaleString()} rows, or all of them.</span>}
          </>
        )}
      </div>
      <div className="data-table attr-table-wrap entity-views-grid" style={{ opacity: loading && rows.length ? 0.55 : 1 }}>
        <AppGrid<Record<string, unknown>>
          rows={rows}
          columns={columnDefs}
          getRowId={(row) => String(row[SUMMARY_ROW_KEY])}
          autoHeight={false}
          height="100%"
          loading={loading && rows.length === 0}
          emptyMessage={loading ? 'Loading…' : 'No records.'}
          rowGroupPanelShow="never"
          rowSelection={SELECTION}
          onSelectionChanged={(selected) => setChosen(selected.filter((row) => Array.isArray(row[SUMMARY_ROW_KEYS])) as SummaryRow[])}
          pinnedBottomRowData={totalRow}
          pagination
          paginationPageSize={pageSize}
          paginationPageSizeSelector={false}
          paginationPanels={['rowSummary', 'pageSummary']}
          paginationResetKey={paginationResetKey}
          onPaginationChanged={onPaginationChanged}
          onRowDoubleClicked={(row) => { if (!row[TOTAL_ROW]) onOpen(RECORDS_TARGET, [row as SummaryRow]); }}
          onCellContextMenu={explain}
          suppressContextMenu
        />
      </div>
    </>
  );
}
