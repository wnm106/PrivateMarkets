'use client';

import { useEffect, useState } from 'react';
import {
  ConditionEditor,
  FORMAT_LABELS,
  KIND_LABELS,
  TONE_LABELS,
  type ViewFieldOption,
} from './ViewExperienceEditor';
import { columnSetId, conditionSummary, kpiFormula, viewColumnSets } from '@/lib/view-experience';
import { aggregatesFor, defaultSummaryChoice, type SummaryColumnInfo } from '@/lib/view-summary';
import {
  GOLDEN,
  MAX_VIEW_SORTS,
  RECORD_COUNT,
  columnCode,
  viewColumnKey,
  viewGridField,
  type EntityViewColumn,
  type EntityViewDraft,
  type RelatedEntity,
  type ViewAggregate,
  type ViewCompareRow,
  type ViewDetailField,
  type ViewDetailKind,
  type ViewDetailSection,
  type ViewFacet,
  type ViewHighlightRule,
  type ViewKpi,
} from '@/lib/entity-views';

export interface ViewEditorAttr {
  attributeCode: string;
  attributeName?: string | null;
  dataType?: string | null;
  referenceListCode?: string | null;
  aggregationType?: string | null;
  weightAttributeCode?: string | null;
}

export interface ViewEditorSource {
  sourceCode: string;
  sourceName: string;
}

export interface ViewEditorFilter {
  id: string;
  filterName: string;
  description?: string | null;
  populationCode?: string | null;
  certifiedAt?: string | null;
}

type EditorTab = 'columns' | 'whole' | 'order' | 'filters' | 'kpis' | 'detail';

interface ViewEditorProps {
  draft: EntityViewDraft;
  summaryMode: boolean;
  saving: boolean;
  saveError: string | null;
  filters: ViewEditorFilter[];
  sources: ViewEditorSource[];
  attrsByDomain: Record<string, ViewEditorAttr[]>;
  domainCode: string;
  domainName: string;
  entityName: (code: string) => string;
  childrenOf: (path: string[]) => RelatedEntity[];
  columnsAt: (view: EntityViewDraft, path: string[]) => EntityViewColumn[];
  attrOf: (view: EntityViewDraft, field: string) => ViewEditorAttr | undefined;
  headerOf: (view: EntityViewDraft, column: EntityViewColumn) => string;
  pathOf: (view: EntityViewDraft, column: EntityViewColumn) => string;
  fieldLabelOf: (view: EntityViewDraft, field: string) => string;
  fieldOptions: ViewFieldOption[];
  orderChoices: (view: EntityViewDraft) => Array<{ field: string; label: string }>;
  onAddField: (path: string[], code: string, inheritFrom?: EntityViewColumn) => string | null;
  onUpdate: (patch: Partial<EntityViewDraft>) => void;
  onSetTableType: (summary: boolean) => void;
  onCancel: () => void;
  onSave: () => void;
  onCopy: () => void;
  onDelete: () => void;
  canDelete: boolean;
  onPreview: () => void;
  onNeedDomain: (code: string) => void;
  onSetColumn: (index: number, patch: Partial<EntityViewColumn>) => void;
  onMoveColumn: (from: number, before: number) => void;
  onRemoveColumn: (index: number) => void;
  onAddSource: (index: number) => void;
  onAddTotal: (index: number) => void;
  otherTotalsFor: (column: EntityViewColumn) => ViewAggregate[];
  infoOf: (column: EntityViewColumn) => SummaryColumnInfo;
  sourceName: (code?: string) => string;
}

const AGGREGATE_LABELS: Record<ViewAggregate, string> = {
  sum: 'Sum',
  avg: 'Average',
  weighted_avg: 'Weighted average',
  min: 'Minimum',
  max: 'Maximum',
  count: 'Count',
  count_distinct: 'Distinct count',
};

const TYPE_LABELS: Record<string, string> = {
  STRING: 'Text',
  TEXT: 'Text',
  NUMBER: 'Number',
  INTEGER: 'Integer',
  DECIMAL: 'Decimal',
  CURRENCY: 'Money',
  PERCENTAGE: 'Percent',
  BOOLEAN: 'Yes / no',
  DATE: 'Date',
  TIMESTAMP: 'Date and time',
  REFERENCE: 'Record link',
  REFERENCE_LIST: 'List',
};

const BUILTIN_ATTRS: ViewEditorAttr[] = [
  { attributeCode: 'entity_name', attributeName: 'Name', dataType: 'TEXT' },
  { attributeCode: 'entity_code', attributeName: 'ID', dataType: 'TEXT' },
];

function typeLabel(attr?: ViewEditorAttr | null): string {
  if (!attr?.dataType) return 'Text';
  return TYPE_LABELS[String(attr.dataType).toUpperCase()] || String(attr.dataType);
}

function setLabelOf(id: string): string {
  if (id === 'core') return 'Core';
  return id.replace(/[_-]+/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

function segmented<T extends string>(options: Array<{ value: T; label: string }>, value: T, onChange: (next: T) => void, ariaLabel: string) {
  return (
    <div className="ve-seg" role="group" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={option.value === value ? 'on' : ''}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** The redesigned view editor: fields beside a spacious column canvas, with a settings panel. */
export function ViewEditor({
  draft,
  summaryMode,
  saving,
  saveError,
  filters,
  sources,
  attrsByDomain,
  domainCode,
  domainName,
  entityName,
  childrenOf,
  columnsAt,
  attrOf,
  headerOf,
  pathOf,
  fieldLabelOf,
  fieldOptions,
  orderChoices,
  onAddField,
  onUpdate,
  onSetTableType,
  onCancel,
  onSave,
  onCopy,
  onDelete,
  canDelete,
  onPreview,
  onNeedDomain,
  onSetColumn,
  onMoveColumn,
  onRemoveColumn,
  onAddSource,
  onAddTotal,
  otherTotalsFor,
  infoOf,
  sourceName,
}: ViewEditorProps) {
  const [tab, setTab] = useState<EditorTab>('columns');
  const [selectedKey, setSelectedKey] = useState<string | null>(() => (draft.columns[0] ? viewColumnKey(draft.columns[0]) : null));
  const [fieldSearch, setFieldSearch] = useState('');
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<string | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropBefore, setDropBefore] = useState<number | null>(null);
  const [selectedKpi, setSelectedKpi] = useState(0);
  const [selectedDetail, setSelectedDetail] = useState(0);

  const facets = draft.facets || [];
  const kpis = draft.kpis || [];
  const highlights = draft.highlights || [];
  const detail = draft.detail || [];
  const lookups = draft.lookups || [];
  const columns = draft.columns || [];
  const sort = draft.sort || [];
  const rowGroup = draft.rowGroup || [];
  const columnOptions = fieldOptions.length ? fieldOptions : [{ field: 'entity_name', label: 'Name' }];
  const selectedIndex = columns.findIndex((column) => viewColumnKey(column) === selectedKey);
  const activeIndex = selectedIndex >= 0 ? selectedIndex : (columns.length ? 0 : -1);
  const selectedColumn = activeIndex >= 0 ? columns[activeIndex] : null;
  const selectedGridField = selectedColumn ? viewGridField(selectedColumn) : null;
  const kpiIndex = kpis.length ? Math.min(selectedKpi, kpis.length - 1) : -1;
  const detailIndex = detail.length ? Math.min(selectedDetail, detail.length - 1) : -1;

  const selectedFilter = filters.find((filter) => filter.id === draft.filterId) || null;
  const sets = viewColumnSets(draft);
  const columnSetCount = Math.max(1, sets.length);

  const columnSetName = (column: EntityViewColumn) => {
    const id = columnSetId(column);
    if (id === 'core') return 'Core';
    return column.set?.trim() || setLabelOf(id);
  };

  const updateSelected = (patch: Partial<EntityViewColumn>) => {
    if (!selectedColumn || activeIndex < 0) return;
    onSetColumn(activeIndex, patch);
    const predicted: EntityViewColumn = { ...selectedColumn, ...patch };
    if (predicted.source === GOLDEN || predicted.source === '') delete predicted.source;
    if (!predicted.aggregate) delete predicted.aggregate;
    if (!predicted.group) delete predicted.group;
    const key = viewColumnKey(predicted);
    if (key !== selectedKey) setSelectedKey(key);
  };

  const chooseColumn = (key: string | null) => {
    setSelectedKey(key);
    setTab('columns');
  };

  const addField = (path: string[], code: string) => {
    const existing = columnsAt(draft, path).find((column) => columnCode(column.field) === code);
    if (existing) {
      setSelectedKey(viewColumnKey(existing));
      return;
    }
    const inherit = selectedColumn?.when?.length ? selectedColumn : undefined;
    const key = onAddField(path, code, inherit);
    if (key) setSelectedKey(key);
  };

  const endDrag = () => {
    setDragFrom(null);
    setDropBefore(null);
  };

  const facetFor = (field: string) => facets.some((facet) => facet.field === field);
  const toggleFacet = (field: string, on: boolean) => {
    if (on) {
      if (facetFor(field) || facets.length >= 8) return;
      onUpdate({ facets: [...facets, { field }] });
    } else {
      onUpdate({ facets: facets.filter((facet) => facet.field !== field) });
    }
  };

  const toggleSort = (column: EntityViewColumn) => {
    const field = viewColumnKey(column);
    if (sort.some((item) => item.field === field)) {
      onUpdate({ sort: sort.filter((item) => item.field !== field) });
      return;
    }
    if (sort.length >= MAX_VIEW_SORTS) return;
    onUpdate({ sort: [...sort, { field, dir: 'asc' }] });
  };

  const toggleRowGroup = (column: EntityViewColumn) => {
    if (summaryMode) return;
    const field = viewGridField(column);
    if (rowGroup.includes(field)) onUpdate({ rowGroup: rowGroup.filter((item) => item !== field) });
    else if (rowGroup.length < 4) onUpdate({ rowGroup: [...rowGroup, field] });
  };

  const addKpiFromColumn = (column: EntityViewColumn) => {
    if (kpis.length >= 12) return;
    const info = infoOf(column);
    const def = defaultSummaryChoice(column, info);
    const aggregate: ViewAggregate = def.aggregate || 'count_distinct';
    const field = viewGridField(column);
    const label = headerOf(draft, { ...column, aggregate: undefined, group: undefined, label: undefined });
    onUpdate({ kpis: [...kpis, { label, field, aggregate }] });
    setSelectedKpi(kpis.length);
    setTab('kpis');
  };

  const setFacetField = (index: number, patch: Partial<ViewFacet>) => {
    onUpdate({ facets: facets.map((facet, i) => (i === index ? { ...facet, ...patch } : facet)) });
  };
  const setKpi = (index: number, patch: Partial<ViewKpi>) => {
    onUpdate({ kpis: kpis.map((kpi, i) => (i === index ? { ...kpi, ...patch } : kpi)) });
  };
  const setHighlight = (index: number, patch: Partial<ViewHighlightRule>) => {
    onUpdate({ highlights: highlights.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)) });
  };
  const setDetail = (index: number, patch: Partial<ViewDetailSection>) => {
    onUpdate({ detail: detail.map((section, i) => (i === index ? { ...section, ...patch } : section)) });
  };
  const changeDetailKind = (index: number, kind: ViewDetailKind) => {
    const previous = detail[index];
    const next: ViewDetailSection = {
      ...(previous.id ? { id: previous.id } : {}),
      title: previous.title || 'Details',
      kind,
      ...(previous.when?.length ? { when: previous.when } : {}),
    };
    if (kind === 'dashboard') next.dashboardFamily = 'POSITION_DETAIL';
    if (kind === 'fields') next.fields = [{ field: fieldOptions[0]?.field || 'entity_name' }];
    if (kind === 'compare') next.rows = [{ label: 'Metric', fromField: fieldOptions[0]?.field || '', toField: fieldOptions[0]?.field || '', format: 'auto', better: 'up' }];
    if (kind === 'related') {
      next.lookup = lookups[0]?.alias || '';
      next.fields = [{ field: 'entity_name' }];
    }
    if (kind === 'peers') {
      next.matchField = fieldOptions[0]?.field || '';
      next.fields = [{ field: 'entity_name' }];
    }
    onUpdate({ detail: detail.map((section, i) => (i === index ? next : section)) });
  };
  const setDetailField = (sectionIndex: number, fieldIndex: number, patch: Partial<ViewDetailField>) => {
    const section = detail[sectionIndex];
    const list = (section.fields || []).map((field, i) => (i === fieldIndex ? { ...field, ...patch } : field));
    setDetail(sectionIndex, { fields: list });
  };
  const setCompareRow = (sectionIndex: number, rowIndex: number, patch: Partial<ViewCompareRow>) => {
    const section = detail[sectionIndex];
    const rows = (section.rows || []).map((row, i) => (i === rowIndex ? { ...row, ...patch } : row));
    setDetail(sectionIndex, { rows });
  };

  const plainFieldOptions = (code: string | null | undefined): ViewFieldOption[] => {
    const attrs = attrsByDomain[code || ''] || [];
    const seen = new Set<string>();
    const out: ViewFieldOption[] = [];
    for (const builtin of [{ field: 'entity_name', label: 'Name' }, { field: 'entity_code', label: 'ID' }]) {
      seen.add(builtin.field);
      out.push(builtin);
    }
    for (const attr of attrs) {
      if (!attr.attributeCode || seen.has(attr.attributeCode)) continue;
      seen.add(attr.attributeCode);
      out.push({ field: attr.attributeCode, label: attr.attributeName || attr.attributeCode });
    }
    return out;
  };

  const columnSort = (column: EntityViewColumn) => sort.findIndex((item) => item.field === viewColumnKey(column));
  const columnGroupLevel = (column: EntityViewColumn) => {
    if (!summaryMode) {
      const field = viewGridField(column);
      const index = rowGroup.indexOf(field);
      return index >= 0 ? index + 1 : 0;
    }
    const grouped = columns.filter((item) => item.group);
    const index = grouped.indexOf(column);
    return index >= 0 ? index + 1 : 0;
  };
  const columnRules = selectedGridField
    ? highlights.map((rule, index) => ({ rule, index })).filter(({ rule }) => rule.field === selectedGridField)
    : [];
  const orphanRules = highlights.map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => !columns.some((column) => viewGridField(column) === rule.field));
  const columnKpis = selectedColumn
    ? kpis.map((kpi, index) => ({ kpi, index })).filter(({ kpi }) => kpi.field === selectedGridField || kpi.field === selectedColumn.field)
    : [];

  const sortChoices = orderChoices(draft);
  const sortAvailable = sortChoices.filter((choice) => !sort.some((item) => item.field === choice.field));
  const groupChoices = columns
    .filter((column) => !column.group && !column.aggregate)
    .map((column) => ({ field: viewGridField(column), label: headerOf(draft, column) }))
    .filter((choice, index, all) => all.findIndex((other) => other.field === choice.field) === index);
  const groupAvailable = groupChoices.filter((choice) => !rowGroup.includes(choice.field));
  const facetAvailable = columns
    .filter((column) => !facetFor(viewGridField(column)))
    .map((column) => ({ field: viewGridField(column), label: headerOf(draft, { ...column, aggregate: undefined, group: undefined }) }))
    .filter((choice, index, all) => all.findIndex((other) => other.field === choice.field) === index);

  const activeKpi = kpiIndex >= 0 ? kpis[kpiIndex] : null;

  return (
    <div className="view-editor" aria-label="View editor">
      <header className="ve-head">
        <div className="ve-head-main">
          <div className="ve-breadcrumb">
            <span>Views</span>
            <span aria-hidden="true">/</span>
            <span>Entity type: <b>{domainName}</b></span>
          </div>
          <div className="ve-title-line">
            <input
              className="ve-title-input"
              value={draft.viewName}
              placeholder="Name this view"
              aria-label="View name"
              onChange={(event) => onUpdate({ viewName: event.target.value })}
            />
            <span className="ve-chip ve-chip-neutral">{summaryMode ? 'Summary' : 'Records'} table</span>
            {selectedFilter && <span className="ve-chip ve-chip-accent">Opens with filter: {selectedFilter.filterName}</span>}
          </div>
        </div>
        <div className="ve-head-actions">
          {saveError && <span className="ve-error" role="alert">{saveError}</span>}
          <button type="button" className="ve-btn" onClick={onCopy}>Copy</button>
          {canDelete && <button type="button" className="ve-btn ve-btn-danger" disabled={saving} onClick={onDelete}>Delete</button>}
          <button type="button" className="ve-btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="ve-btn ve-btn-outline" disabled={!draft.columns.length} onClick={onPreview}>Preview grid</button>
          <button type="button" className="ve-btn ve-btn-primary" disabled={saving || !draft.viewName.trim() || draft.columns.length === 0} onClick={onSave}>
            {saving ? 'Saving…' : 'Save view'}
          </button>
        </div>
      </header>

      <nav className="ve-tabs" role="tablist" aria-label="Editor sections">
        <button type="button" role="tab" aria-selected={tab === 'columns'} className={tab === 'columns' ? 'on' : ''} onClick={() => setTab('columns')}>
          Columns <span>{columns.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'whole'} className={tab === 'whole' ? 'on' : ''} onClick={() => setTab('whole')}>
          Whole view
        </button>
        <button type="button" role="tab" aria-selected={tab === 'order'} className={tab === 'order' ? 'on' : ''} onClick={() => setTab('order')}>
          Grouping and order
        </button>
        <button type="button" role="tab" aria-selected={tab === 'filters'} className={tab === 'filters' ? 'on' : ''} onClick={() => setTab('filters')}>
          Filters <span>{facets.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'kpis'} className={tab === 'kpis' ? 'on' : ''} onClick={() => setTab('kpis')}>
          KPI cards <span>{kpis.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'detail'} className={tab === 'detail' ? 'on' : ''} onClick={() => setTab('detail')}>
          Row detail <span>{detail.length}</span>
        </button>
      </nav>

      {tab === 'columns' && (
        <div className="ve-cols-layout">
          <aside className="ve-side ve-fields" aria-label="Fields">
            <h2 className="ve-h">Add fields</h2>
            <p className="ve-hint">
              {domainName} and every record linked to it. Click a field to add it as a column; click an added one to edit it.
            </p>
            <div className="ve-search">
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
              </svg>
              <input
                type="search"
                value={fieldSearch}
                placeholder="Search fields"
                aria-label="Search fields"
                onChange={(event) => setFieldSearch(event.target.value)}
              />
            </div>
            <div className="ve-field-groups">
              <FieldBranch
                path={[]}
                label={domainName}
                chain={[]}
                depth={0}
                domainCode={domainCode}
                draft={draft}
                attrsByDomain={attrsByDomain}
                childrenOf={childrenOf}
                columnsAt={columnsAt}
                entityName={entityName}
                pathOf={pathOf}
                search={fieldSearch}
                openGroups={openGroups}
                setOpenGroups={setOpenGroups}
                onNeedDomain={onNeedDomain}
                onPick={addField}
              />
            </div>
          </aside>

          <section className="ve-canvas" aria-label="Columns">
            <div className="ve-canvas-head">
              <div>
                <h2 className="ve-h">Columns <span className="ve-sub">{columns.length} columns in {columnSetCount} column sets</span></h2>
                <p className="ve-hint">Drag to reorder. Core columns always show; a conditional set shows when a visible row matches its condition. Select a column to edit everything about it.</p>
              </div>
            </div>
            {sets.length === 0 && <p className="ve-empty">No columns yet. Select a field on the left to add it.</p>}
            {sets.map((set) => {
              const setColumns = columns.map((column, index) => ({ column, index })).filter(({ column }) => columnSetId(column) === set.id);
              const first = setColumns[0]?.column;
              const condition = first?.when?.length
                ? conditionSummary(first.when, (field) => fieldLabelOf(draft, field))
                : set.id === 'core' ? 'Always shown' : 'Conditional';
              const conditional = set.id !== 'core';
              return (
                <div className={`ve-set${conditional ? ' conditional' : ''}`} key={set.id}>
                  <div className="ve-set-head">
                    <h3>{set.label}</h3>
                    <span className={`ve-chip ${conditional ? 've-chip-accent' : 've-chip-neutral'}`}>{condition}</span>
                    <span className="ve-sub">{set.count} {set.count === 1 ? 'column' : 'columns'}</span>
                    {conditional && first && (
                      <button type="button" className="ve-link" onClick={() => chooseColumn(viewColumnKey(first))}>Edit condition</button>
                    )}
                  </div>
                  <div className="ve-col-list">
                    {setColumns.map(({ column, index }) => {
                      const key = viewColumnKey(column);
                      const heading = headerOf(draft, { ...column, aggregate: undefined, group: undefined });
                      const selected = selectedColumn === column;
                      const classes = ['ve-col'];
                      if (selected) classes.push('on');
                      const sortAt = columnSort(column);
                      const groupLevel = columnGroupLevel(column);
                      const field = viewGridField(column);
                      const filterOn = facetFor(field);
                      const ruleCount = highlights.filter((rule) => rule.field === field).length;
                      if (dragFrom === index) classes.push('dragging');
                      if (dragFrom !== null && dropBefore === index) classes.push('drop-before');
                      if (dragFrom !== null && dropBefore === columns.length && index === columns.length - 1) classes.push('drop-after');
                      return (
                        <div
                          key={`${key}-${index}`}
                          className={classes.join(' ')}
                          role="button"
                          tabIndex={0}
                          aria-pressed={selected}
                          onClick={() => setSelectedKey(key)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedKey(key); }
                          }}
                          onDragOver={(event) => {
                            if (dragFrom === null) return;
                            event.preventDefault();
                            event.dataTransfer.dropEffect = 'move';
                            const box = event.currentTarget.getBoundingClientRect();
                            setDropBefore(event.clientY < box.top + box.height / 2 ? index : index + 1);
                          }}
                          onDrop={(event) => {
                            event.preventDefault();
                            if (dragFrom !== null && dropBefore !== null) onMoveColumn(dragFrom, dropBefore);
                            endDrag();
                          }}
                        >
                          <button
                            type="button"
                            className="ve-grip"
                            draggable
                            title="Drag to move. Arrow keys move it too."
                            aria-label={`Move ${heading}. Use the up and down arrow keys.`}
                            onClick={(event) => event.stopPropagation()}
                            onDragStart={(event) => {
                              const row = event.currentTarget.closest('.ve-col') as HTMLElement | null;
                              if (row) event.dataTransfer.setDragImage(row, 12, 12);
                              event.dataTransfer.effectAllowed = 'move';
                              event.dataTransfer.setData('text/plain', String(index));
                              setDragFrom(index);
                            }}
                            onDragEnd={endDrag}
                            onKeyDown={(event) => {
                              if (event.key === 'ArrowUp' && index > 0) { event.preventDefault(); onMoveColumn(index, index - 1); }
                              if (event.key === 'ArrowDown' && index < columns.length - 1) { event.preventDefault(); onMoveColumn(index, index + 2); }
                            }}
                          >
                            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                              <circle cx="9" cy="6" r="1.4" /><circle cx="15" cy="6" r="1.4" />
                              <circle cx="9" cy="12" r="1.4" /><circle cx="15" cy="12" r="1.4" />
                              <circle cx="9" cy="18" r="1.4" /><circle cx="15" cy="18" r="1.4" />
                            </svg>
                          </button>
                          <span className="ve-col-name">
                            <b>{heading}</b>
                            <small>{pathOf(draft, column)}</small>
                          </span>
                          <span className="ve-col-chips">
                            {column.source && column.source !== GOLDEN && <span className="ve-chip ve-chip-neutral">{sourceName(column.source)}</span>}
                            {summaryMode && column.group && <span className="ve-chip ve-chip-neutral">Group by</span>}
                            {summaryMode && column.aggregate && <span className="ve-chip ve-chip-neutral">{AGGREGATE_LABELS[column.aggregate]}</span>}
                            {column.pinned && <span className="ve-chip ve-chip-neutral">Pinned</span>}
                            {filterOn && <span className="ve-chip ve-chip-accent">Filter tree</span>}
                            {sortAt >= 0 && <span className="ve-chip ve-chip-accent">Order {sortAt + 1}, {sort[sortAt].dir === 'desc' ? 'desc' : 'asc'}</span>}
                            {groupLevel > 0 && <span className="ve-chip ve-chip-accent">Group level {groupLevel}</span>}
                            {column.section && <span className="ve-chip ve-chip-neutral">{column.section}</span>}
                            {ruleCount > 0 && <span className="ve-chip ve-chip-warn">{ruleCount} {ruleCount === 1 ? 'highlight' : 'highlights'}</span>}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </section>

          <aside className="ve-side ve-settings" aria-label="Column settings">
            {!selectedColumn ? (
              <>
                <p className="ve-kicker">Column settings</p>
                <h2 className="ve-settings-title">Pick a column</h2>
                <p className="ve-hint">Select a column in the middle to set its header, source, conditions, filters and highlights.</p>
              </>
            ) : (
              <>
                <p className="ve-kicker">Column settings</p>
                <h2 className="ve-settings-title">{headerOf(draft, { ...selectedColumn, aggregate: undefined, group: undefined })}</h2>
                <p className="ve-sub">{pathOf(draft, selectedColumn)} · {typeLabel(attrOf(draft, selectedColumn.field))}</p>

                <div className="ve-sec">
                  <h3 className="ve-h-sm">Display</h3>
                  <label className="ve-label">
                    <span>Column header</span>
                    <input
                      className="ve-input"
                      value={selectedColumn.label || ''}
                      placeholder={headerOf(draft, { ...selectedColumn, label: undefined, aggregate: undefined, group: undefined })}
                      aria-label={`Alias for ${pathOf(draft, selectedColumn)}`}
                      onChange={(event) => updateSelected({ label: event.target.value || undefined })}
                    />
                  </label>
                  <label className="ve-label">
                    <span>Section heading</span>
                    <input
                      className="ve-input"
                      value={selectedColumn.section || ''}
                      placeholder="e.g. Security Details"
                      aria-label={`Section for ${pathOf(draft, selectedColumn)}`}
                      onChange={(event) => updateSelected({ section: event.target.value.trim() || undefined })}
                    />
                  </label>
                  <div className="ve-label">
                    <span>Source</span>
                    <select
                      className="ve-input"
                      value={selectedColumn.source || GOLDEN}
                      disabled={columnCode(selectedColumn.field) === 'entity_name' || columnCode(selectedColumn.field) === 'entity_code'}
                      aria-label={`Source for ${headerOf(draft, selectedColumn)}`}
                      onChange={(event) => updateSelected({ source: event.target.value })}
                    >
                      <option value={GOLDEN}>Golden</option>
                      {sources.map((source) => <option key={source.sourceCode} value={source.sourceCode}>{source.sourceName}</option>)}
                    </select>
                  </div>
                  <div className="ve-label">
                    <span>Pin</span>
                    {segmented([
                      { value: 'none', label: 'None' },
                      { value: 'left', label: 'Left' },
                    ], selectedColumn.pinned ? 'left' : 'none', (value) => updateSelected({ pinned: value === 'left' }), 'Pin column')}
                  </div>
                </div>

                <div className="ve-sec">
                  <h3 className="ve-h-sm">Shown in</h3>
                  <div className="ve-seg">
                    <button type="button" className={!selectedColumn.when?.length ? 'on' : ''} aria-pressed={!selectedColumn.when?.length} onClick={() => updateSelected({ when: undefined, set: undefined })}>
                      Core
                    </button>
                    <button
                      type="button"
                      className={selectedColumn.when?.length ? 'on' : ''}
                      aria-pressed={Boolean(selectedColumn.when?.length)}
                      onClick={() => {
                        if (selectedColumn.when?.length) return;
                        const field = columnOptions[0]?.field || 'entity_name';
                        updateSelected({ when: [{ field, operator: 'equals', value: '' }] });
                      }}
                    >
                      Only when…
                    </button>
                  </div>
                  <p className="ve-hint">
                    {selectedColumn.when?.length
                      ? `Shown only when a visible row matches its condition.`
                      : 'Always shown, whatever rows are visible.'}
                  </p>
                  {selectedColumn.when?.length ? (
                    <div className="ve-inset">
                      <span className="ve-label-text">Condition</span>
                      <ConditionEditor
                        conditions={selectedColumn.when}
                        fields={columnOptions}
                        ariaLabel={`Conditions for ${headerOf(draft, selectedColumn)}`}
                        onChange={(next) => updateSelected({ when: next.length ? next : undefined, ...(next.length ? {} : { set: undefined }) })}
                      />
                      <label className="ve-label">
                        <span>Column set</span>
                        <input
                          className="ve-input"
                          value={selectedColumn.set || ''}
                          placeholder="Derived from condition"
                          aria-label={`Column set for ${headerOf(draft, selectedColumn)}`}
                          onChange={(event) => updateSelected({ set: event.target.value.trim() || undefined })}
                        />
                      </label>
                    </div>
                  ) : null}
                </div>

                {summaryMode && (
                  <div className="ve-sec">
                    <h3 className="ve-h-sm">Summarize</h3>
                    <p className="ve-hint">Used on group rows and offered to KPI cards.</p>
                    <select
                      className="ve-input"
                      value={selectedColumn.group ? 'group' : selectedColumn.aggregate || ''}
                      aria-label={`Summarize ${pathOf(draft, selectedColumn)}`}
                      onChange={(event) => {
                        if (event.target.value === 'group') updateSelected({ group: true, aggregate: undefined });
                        else updateSelected({ group: undefined, aggregate: event.target.value as ViewAggregate });
                      }}
                    >
                      <option value="group">Group by</option>
                      {[...new Set([...aggregatesFor(infoOf(selectedColumn)), ...(selectedColumn.aggregate ? [selectedColumn.aggregate] : [])])]
                        .map((aggregate) => <option key={aggregate} value={aggregate}>{AGGREGATE_LABELS[aggregate]}</option>)}
                    </select>
                    <div className="ve-action-row">
                      <button type="button" className="ve-link" disabled={!selectedColumn.aggregate || !otherTotalsFor(selectedColumn).length} onClick={() => onAddTotal(activeIndex)}>
                        + another total
                      </button>
                    </div>
                  </div>
                )}

                <div className="ve-sec">
                  <h3 className="ve-h-sm">Order and grouping</h3>
                  <div className="ve-action-row">
                    <span>{columnSort(selectedColumn) >= 0 ? `Ordering level ${columnSort(selectedColumn) + 1}, ${sort[columnSort(selectedColumn)].dir === 'desc' ? 'descending' : 'ascending'}` : 'Not used for ordering'}</span>
                    <button type="button" className="ve-link" onClick={() => toggleSort(selectedColumn)}>
                      {columnSort(selectedColumn) >= 0 ? 'Remove' : 'Add to ordering'}
                    </button>
                  </div>
                  <div className="ve-action-row">
                    <span>{columnGroupLevel(selectedColumn) > 0 ? `Grouping level ${columnGroupLevel(selectedColumn)}` : 'Not used for grouping'}</span>
                    {summaryMode ? (
                      <span className="ve-hint">Set Group by under Summarize.</span>
                    ) : (
                      <button type="button" className="ve-link" disabled={columnGroupLevel(selectedColumn) === 0 && rowGroup.length >= 4} onClick={() => toggleRowGroup(selectedColumn)}>
                        {columnGroupLevel(selectedColumn) > 0 ? 'Remove' : 'Group rows by this'}
                      </button>
                    )}
                  </div>
                </div>

                <div className="ve-sec">
                  <h3 className="ve-h-sm">Filter tree</h3>
                  <label className="ve-switch">
                    <input
                      type="checkbox"
                      checked={Boolean(selectedGridField && facetFor(selectedGridField))}
                      onChange={(event) => selectedGridField && toggleFacet(selectedGridField, event.target.checked)}
                    />
                    <span>List this column’s values in the filter tree beside the grid</span>
                  </label>
                </div>

                <div className="ve-sec">
                  <h3 className="ve-h-sm">Highlights</h3>
                  {columnRules.length === 0 && <p className="ve-hint">No highlights for this column. Colour a cell, or draw it as a badge, when its row meets conditions.</p>}
                  {columnRules.map(({ rule, index }) => (
                    <div className="ve-rule" key={index}>
                      <div className="ve-rule-head">
                        <span className={`ve-dot ve-dot-${rule.tone}`} />
                        <select
                          className="ve-input ve-input-sm"
                          value={rule.tone}
                          aria-label={`Highlight ${index + 1} tone`}
                          onChange={(event) => setHighlight(index, { tone: event.target.value as ViewHighlightRule['tone'] })}
                        >
                          {Object.entries(TONE_LABELS).map(([tone, label]) => <option key={tone} value={tone}>{label}</option>)}
                        </select>
                        <label className="ve-inline-check">
                          <input type="checkbox" checked={Boolean(rule.badge)} onChange={(event) => setHighlight(index, { badge: event.target.checked })} />
                          <span>Badge</span>
                        </label>
                        <button type="button" className="ve-x" onClick={() => onUpdate({ highlights: highlights.filter((_, i) => i !== index) })} aria-label={`Remove highlight ${index + 1}`} title="Remove">×</button>
                      </div>
                      <ConditionEditor
                        conditions={rule.when}
                        fields={columnOptions}
                        ariaLabel={`Highlight ${index + 1} conditions`}
                        onChange={(next) => setHighlight(index, { when: next })}
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    className="ve-add"
                    disabled={highlights.length >= 40 || !selectedGridField}
                    onClick={() => {
                      if (!selectedGridField) return;
                      onUpdate({ highlights: [...highlights, { field: selectedGridField, tone: 'warning', badge: true, when: [{ field: selectedGridField, operator: 'equals', value: '' }] }] });
                    }}
                  >
                    + Highlight rule
                  </button>
                </div>

                <div className="ve-sec">
                  <h3 className="ve-h-sm">KPI cards</h3>
                  <div className="ve-chip-row">
                    {columnKpis.map(({ kpi, index }) => (
                      <button type="button" key={index} className="ve-chip ve-chip-accent ve-chip-btn" onClick={() => { setSelectedKpi(index); setTab('kpis'); }}>
                        {kpi.label}
                      </button>
                    ))}
                    {columnKpis.length === 0 && <p className="ve-hint">Not used by any KPI card.</p>}
                  </div>
                  <button type="button" className="ve-add" disabled={kpis.length >= 12 || !selectedColumn} onClick={() => selectedColumn && addKpiFromColumn(selectedColumn)}>
                    + KPI card from this column
                  </button>
                </div>

                {orphanRules.length > 0 && (
                  <div className="ve-sec">
                    <h3 className="ve-h-sm">Other highlights</h3>
                    {orphanRules.map(({ rule, index }) => (
                      <div className="ve-rule-row" key={index}>
                        <span className={`ve-dot ve-dot-${rule.tone}`} />
                        <span>{fieldLabelOf(draft, rule.field)}: {conditionSummary(rule.when, (field) => fieldLabelOf(draft, field))}</span>
                        <button type="button" className="ve-x" onClick={() => onUpdate({ highlights: highlights.filter((_, i) => i !== index) })} aria-label={`Remove highlight ${index + 1}`} title="Remove">×</button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="ve-sec">
                  <div className="ve-action-row">
                    <button type="button" className="ve-add" disabled={columnCode(selectedColumn.field) === 'entity_name' || columnCode(selectedColumn.field) === 'entity_code'} onClick={() => onAddSource(activeIndex)}>
                      + another source
                    </button>
                  </div>
                  <button type="button" className="ve-danger" onClick={() => { onRemoveColumn(activeIndex); setSelectedKey(null); }}>
                    Remove column
                  </button>
                </div>
              </>
            )}
          </aside>
        </div>
      )}

      {tab === 'whole' && (
        <div className="ve-tab-page">
          <div className="ve-grid-2">
            <section className="ve-card">
              <h2 className="ve-h">What this view is</h2>
              <p className="ve-hint">The view name sits at the top. Use this description for the people who share the view.</p>
              <label className="ve-label">
                <span>Description</span>
                <textarea
                  className="ve-input ve-textarea"
                  rows={4}
                  value={draft.description || ''}
                  placeholder="What this view shows and why it matters"
                  aria-label="View description"
                  onChange={(event) => onUpdate({ description: event.target.value })}
                />
              </label>
            </section>
            <section className="ve-card">
              <h2 className="ve-h">Opens as</h2>
              <span className="ve-label-text">Table type</span>
              {segmented([
                { value: 'records', label: 'Records' },
                { value: 'summary', label: 'Summary' },
              ], summaryMode ? 'summary' : 'records', (value) => onSetTableType(value === 'summary'), 'Table type')}
              <p className="ve-hint">
                {summaryMode
                  ? 'Each row is one combination of Group by values; the other columns total the records.'
                  : 'One row for each record, or one row for each related record where a field reaches several.'}
              </p>
              <span className="ve-label-text">Population filter it opens with</span>
              <div className="ve-chip-row">
                <button type="button" className={`ve-chip ve-chip-btn ${!draft.filterId ? 've-chip-accent' : 've-chip-neutral'}`} aria-pressed={!draft.filterId} onClick={() => onUpdate({ filterId: null })}>
                  No filter
                </button>
                {filters.map((filter) => (
                  <button
                    type="button"
                    key={filter.id}
                    className={`ve-chip ve-chip-btn ${draft.filterId === filter.id ? 've-chip-accent' : 've-chip-neutral'}`}
                    aria-pressed={draft.filterId === filter.id}
                    onClick={() => onUpdate({ filterId: filter.id })}
                  >
                    {filter.filterName}
                  </button>
                ))}
              </div>
              <p className="ve-hint">Population filters are saved conditions shared across views. People can still change the filter once the view is open.</p>
            </section>
          </div>
        </div>
      )}

      {tab === 'order' && (
        <div className="ve-tab-page">
          <div className="ve-grid-3">
            <section className="ve-card">
              <h2 className="ve-h">Order rows by</h2>
              <p className="ve-hint">Ties fall through to the next level.</p>
              {sort.map((item, index) => {
                const choice = sortChoices.find((entry) => entry.field === item.field);
                return (
                  <div className="ve-order-row" key={`${item.field}-${index}`}>
                    <b className="ve-rank">{index + 1}</b>
                    <span className="ve-order-name">
                      <b>{choice?.label || (item.field === RECORD_COUNT ? 'Records' : item.field)}</b>
                      <small>{item.field === RECORD_COUNT ? 'Record count' : choice ? 'Column' : item.field}</small>
                    </span>
                    <button
                      type="button"
                      className="ve-btn ve-btn-sm"
                      onClick={() => onUpdate({ sort: sort.map((entry, i) => (i === index ? { ...entry, dir: entry.dir === 'desc' ? 'asc' : 'desc' } : entry)) })}
                    >
                      {item.dir === 'desc' ? 'Descending' : 'Ascending'}
                    </button>
                    {index > 0 && (
                      <button
                        type="button"
                        className="ve-x"
                        title="Move earlier"
                        aria-label={`Move ordering ${index + 1} earlier`}
                        onClick={() => {
                          const next = [...sort];
                          [next[index - 1], next[index]] = [next[index], next[index - 1]];
                          onUpdate({ sort: next });
                        }}
                      >
                        ↑
                      </button>
                    )}
                    <button type="button" className="ve-x" title="Remove from ordering" aria-label={`Remove ordering ${index + 1}`} onClick={() => onUpdate({ sort: sort.filter((_, i) => i !== index) })}>×</button>
                  </div>
                );
              })}
              {sort.length === 0 && <p className="ve-empty-sm">{summaryMode ? 'By the group by values.' : 'By name.'}</p>}
              <button type="button" className="ve-add" disabled={!sortAvailable.length || sort.length >= MAX_VIEW_SORTS} onClick={() => setMenu(menu === 'sort' ? null : 'sort')}>
                + Add ordering
              </button>
              {menu === 'sort' && (
                <div className="ve-menu">
                  {sortAvailable.map((choice) => (
                    <button type="button" key={choice.field} className="ve-menu-btn" onClick={() => { onUpdate({ sort: [...sort, { field: choice.field, dir: 'asc' }] }); setMenu(null); }}>
                      {choice.label}
                    </button>
                  ))}
                  {!sortAvailable.length && <span className="ve-hint">Every column is already in the ordering.</span>}
                </div>
              )}
            </section>

            <section className="ve-card">
              <h2 className="ve-h">Group rows by</h2>
              <p className="ve-hint">Records stay expandable under their group rows, and all groups open.</p>
              {summaryMode ? (
                <p className="ve-empty-sm">In a summary view, set Group by or a total on each column under Columns. Use the Order rows by card here.</p>
              ) : (
                <>
                  {rowGroup.map((field, index) => {
                    const choice = groupChoices.find((entry) => entry.field === field);
                    return (
                      <div className="ve-order-row" key={field}>
                        <b className="ve-rank">{index + 1}</b>
                        <span className="ve-order-name"><b>{choice?.label || field}</b><small>Column</small></span>
                        {index > 0 && (
                          <button
                            type="button"
                            className="ve-x"
                            title="Move earlier"
                            aria-label={`Move grouping ${index + 1} earlier`}
                            onClick={() => {
                              const next = [...rowGroup];
                              [next[index - 1], next[index]] = [next[index], next[index - 1]];
                              onUpdate({ rowGroup: next });
                            }}
                          >
                            ↑
                          </button>
                        )}
                        <button type="button" className="ve-x" title="Remove grouping" aria-label={`Remove grouping ${index + 1}`} onClick={() => onUpdate({ rowGroup: rowGroup.filter((_, i) => i !== index) })}>×</button>
                      </div>
                    );
                  })}
                  {rowGroup.length === 0 && <p className="ve-empty-sm">Rows are not grouped.</p>}
                  <button type="button" className="ve-add" disabled={!groupAvailable.length || rowGroup.length >= 4} onClick={() => setMenu(menu === 'group' ? null : 'group')}>
                    + Add grouping
                  </button>
                  {menu === 'group' && (
                    <div className="ve-menu">
                      {groupAvailable.map((choice) => (
                        <button type="button" key={choice.field} className="ve-menu-btn" onClick={() => { onUpdate({ rowGroup: [...rowGroup, choice.field] }); setMenu(null); }}>
                          {choice.label}
                        </button>
                      ))}
                      {!groupAvailable.length && <span className="ve-hint">Add a plain column first, or every column is already a grouping.</span>}
                    </div>
                  )}
                </>
              )}
            </section>

            <section className="ve-card">
              <h2 className="ve-h">Opens with</h2>
              <span className="ve-label-text">Table type</span>
              {segmented([
                { value: 'records', label: 'Records' },
                { value: 'summary', label: 'Summary' },
              ], summaryMode ? 'summary' : 'records', (value) => onSetTableType(value === 'summary'), 'Table type')}
              <span className="ve-label-text">Population filter it opens with</span>
              <div className="ve-chip-row">
                <button type="button" className={`ve-chip ve-chip-btn ${!draft.filterId ? 've-chip-accent' : 've-chip-neutral'}`} aria-pressed={!draft.filterId} onClick={() => onUpdate({ filterId: null })}>No filter</button>
                {filters.map((filter) => (
                  <button type="button" key={filter.id} className={`ve-chip ve-chip-btn ${draft.filterId === filter.id ? 've-chip-accent' : 've-chip-neutral'}`} aria-pressed={draft.filterId === filter.id} onClick={() => onUpdate({ filterId: filter.id })}>
                    {filter.filterName}
                  </button>
                ))}
              </div>
              <p className="ve-hint">People can still change the filter once the view is open.</p>
            </section>
          </div>
        </div>
      )}

      {tab === 'filters' && (
        <div className="ve-tab-page">
          <div className="ve-grid-2">
            <section className="ve-card">
              <h2 className="ve-h">Filter tree</h2>
              <p className="ve-hint">Shown beside the grid when Filters above the grid is expanded; it starts collapsed. Each field lists its distinct values with record counts; people tick a subset, clear them all, or reset them all to selected. Conditional columns follow the filters; KPI cards stay over every row the view returns for its population filter, across all pages.</p>
              {facets.map((facet, index) => {
                const column = columns.find((item) => viewGridField(item) === facet.field);
                return (
                  <div className="ve-order-row" key={`${facet.field}-${index}`}>
                    <span className="ve-order-name">
                      <b>{facet.label || fieldLabelOf(draft, facet.field)}</b>
                      <small>{column ? pathOf(draft, column) : facet.field}</small>
                    </span>
                    {column && <button type="button" className="ve-btn ve-btn-sm" onClick={() => chooseColumn(viewColumnKey(column))}>Edit column</button>}
                    <button type="button" className="ve-x" title="Remove from filter tree" aria-label={`Remove filter field ${index + 1}`} onClick={() => onUpdate({ facets: facets.filter((_, i) => i !== index) })}>×</button>
                  </div>
                );
              })}
              {facets.length === 0 && <p className="ve-empty-sm">No fields in the filter tree yet.</p>}
              <button type="button" className="ve-add" disabled={!facetAvailable.length || facets.length >= 8} onClick={() => setMenu(menu === 'facet' ? null : 'facet')}>
                + Add field
              </button>
              {menu === 'facet' && (
                <div className="ve-menu">
                  {facetAvailable.map((choice) => (
                    <button type="button" key={choice.field} className="ve-menu-btn" onClick={() => { onUpdate({ facets: [...facets, { field: choice.field }] }); setMenu(null); }}>
                      {choice.label}
                    </button>
                  ))}
                  {!facetAvailable.length && <span className="ve-hint">Every column is already in the filter tree.</span>}
                </div>
              )}
            </section>
            <section className="ve-card ve-card-alt">
              <h2 className="ve-h">Population filters</h2>
              <p className="ve-hint">Saved conditions the view can open with. They narrow the records before the filter tree applies.</p>
              {filters.map((filter) => (
                <div className="ve-order-row" key={filter.id}>
                  <span className="ve-order-name">
                    <b>{filter.filterName}</b>
                    <small>{filter.populationCode ? filter.populationCode : 'Saved population filter'}</small>
                  </span>
                  {draft.filterId === filter.id
                    ? <span className="ve-chip ve-chip-accent">Opens with</span>
                    : <button type="button" className="ve-btn ve-btn-sm" onClick={() => onUpdate({ filterId: filter.id })}>Open with</button>}
                </div>
              ))}
              {filters.length === 0 && <p className="ve-empty-sm">No population filters exist for this entity type yet.</p>}
              {draft.filterId && (
                <button type="button" className="ve-add" onClick={() => onUpdate({ filterId: null })}>Do not open with a filter</button>
              )}
            </section>
          </div>
        </div>
      )}

      {tab === 'kpis' && (
        <div className="ve-tab-page">
          <div className="ve-kpi-editor">
            <div className="ve-kpi-head">
              <h2 className="ve-h">KPI cards</h2>
              <p className="ve-hint">Figures above the grid, worked out over every row the view returns for its population filter, across all pages. Each card answers right-click.</p>
            </div>
            <div className="ve-kpi-grid">
              {kpis.map((kpi, index) => {
                const info = kpi.field ? attrOf(draft, kpi.field) : null;
                const active = index === kpiIndex;
                return (
                  <button
                    type="button"
                    key={`${kpi.label}-${index}`}
                    className={`ve-kpi-card${active ? ' on' : ''}`}
                    aria-pressed={active}
                    onClick={() => setSelectedKpi(index)}
                  >
                    <span className="ve-kpi-label">{kpi.label || 'KPI card'}</span>
                    <strong className="ve-kpi-value">{kpi.field ? AGGREGATE_LABELS[kpi.aggregate] : 'Count'}</strong>
                    <span className="ve-kpi-how">{kpi.field ? fieldLabelOf(draft, kpi.field) : 'Count of records'}{kpi.format ? ` · ${FORMAT_LABELS[kpi.format] || kpi.format}` : info ? ` · ${typeLabel(info)}` : ''}</span>
                  </button>
                );
              })}
              <button type="button" className="ve-kpi-card ve-kpi-add" disabled={kpis.length >= 12} onClick={() => { onUpdate({ kpis: [...kpis, { label: 'Records', aggregate: 'count' }] }); setSelectedKpi(kpis.length); }}>
                <span className="ve-kpi-plus">+</span>
                <span>KPI card</span>
              </button>
            </div>
            {activeKpi && kpiIndex >= 0 && (
              <section className="ve-card ve-kpi-settings">
                <div className="ve-card-head">
                  <div>
                    <h3 className="ve-h-sm">{activeKpi.label || 'KPI card'}</h3>
                    <p className="ve-hint">{kpiFormula(activeKpi, (field) => fieldLabelOf(draft, field))}</p>
                  </div>
                  <button type="button" className="ve-danger ve-danger-link" onClick={() => { onUpdate({ kpis: kpis.filter((_, i) => i !== kpiIndex) }); setSelectedKpi(Math.max(0, kpiIndex - 1)); }}>
                    Remove card
                  </button>
                </div>
                <label className="ve-label">
                  <span>Label</span>
                  <input className="ve-input" value={activeKpi.label} aria-label={`KPI ${kpiIndex + 1} label`} onChange={(event) => setKpi(kpiIndex, { label: event.target.value })} />
                </label>
                <div className="ve-form-grid">
                  <label className="ve-label">
                    <span>Field</span>
                    <select
                      className="ve-input"
                      value={activeKpi.field || ''}
                      aria-label={`KPI ${kpiIndex + 1} field`}
                      onChange={(event) => setKpi(kpiIndex, { field: event.target.value || undefined, ...(event.target.value ? {} : { weightField: undefined }) })}
                    >
                      <option value="">Records (count)</option>
                      {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                    </select>
                  </label>
                  <label className="ve-label">
                    <span>Total</span>
                    <select className="ve-input" value={activeKpi.aggregate} aria-label={`KPI ${kpiIndex + 1} total`} onChange={(event) => setKpi(kpiIndex, { aggregate: event.target.value as ViewKpi['aggregate'] })}>
                      {(['count', 'count_distinct', 'sum', 'avg', 'weighted_avg', 'min', 'max'] as ViewAggregate[]).map((aggregate) => (
                        <option key={aggregate} value={aggregate}>{AGGREGATE_LABELS[aggregate]}</option>
                      ))}
                    </select>
                  </label>
                  <label className="ve-label">
                    <span>Format</span>
                    <select className="ve-input" value={activeKpi.format || 'auto'} aria-label={`KPI ${kpiIndex + 1} format`} onChange={(event) => setKpi(kpiIndex, { format: event.target.value === 'auto' ? undefined : event.target.value as ViewKpi['format'] })}>
                      {(['auto', 'money', 'number', 'percent', 'multiple', 'text', 'date'] as const).map((format) => (
                        <option key={format} value={format}>{FORMAT_LABELS[format] || format}</option>
                      ))}
                    </select>
                  </label>
                  {activeKpi.aggregate === 'weighted_avg' && (
                    <label className="ve-label">
                      <span>Weighted by</span>
                      <select className="ve-input" value={activeKpi.weightField || ''} aria-label={`KPI ${kpiIndex + 1} weight field`} onChange={(event) => setKpi(kpiIndex, { weightField: event.target.value || undefined })}>
                        <option value="">Choose a weight field</option>
                        {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                      </select>
                    </label>
                  )}
                </div>
                <div className="ve-inset">
                  <span className="ve-label-text">Count only rows where</span>
                  <ConditionEditor
                    conditions={activeKpi.where || []}
                    fields={columnOptions}
                    ariaLabel={`KPI ${kpiIndex + 1} conditions`}
                    onChange={(next) => setKpi(kpiIndex, { where: next.length ? next : undefined })}
                  />
                </div>
              </section>
            )}
            {kpis.length === 0 && <p className="ve-empty">No KPI cards yet. Add one above, or add one from a column’s settings.</p>}
          </div>
        </div>
      )}

      {tab === 'detail' && (
        <div className="ve-tab-page">
          <div className="ve-detail-head">
            <div>
              <h2 className="ve-h">Row detail</h2>
              <p className="ve-hint">Clicking a row opens the sections whose conditions match the row. A dashboard section resolves one dashboard from the row’s facts and loads only when the row is expanded.</p>
            </div>
            <button type="button" className="ve-add" disabled={detail.length >= 4} onClick={() => { onUpdate({ detail: [...detail, { title: 'Details', kind: 'fields', fields: [{ field: columnOptions[0]?.field || 'entity_name' }] }] }); setSelectedDetail(detail.length); }}>
              + Detail section
            </button>
          </div>
          {detail.length === 0 && <p className="ve-empty">No detail sections yet. Add one to show a dashboard or fields when a row is clicked.</p>}
          <div className="ve-detail-list">
            {detail.map((section, index) => {
              const lookup = lookups.find((item) => item.alias === section.lookup);
              const relatedOptions = plainFieldOptions(lookup?.domainCode);
              const baseOptions = plainFieldOptions(draft.domainCode);
              const active = index === detailIndex;
              return (
                <section className={`ve-card ve-detail-card${active ? ' on' : ''}`} key={index} onClick={() => setSelectedDetail(index)}>
                  <div className="ve-card-head">
                    <button type="button" className="ve-card-title-btn" onClick={() => setSelectedDetail(index)}>
                      <span className="ve-kicker">Section {index + 1}</span>
                      <b>{section.title || 'Untitled section'}</b>
                    </button>
                    <button type="button" className="ve-x" onClick={(event) => { event.stopPropagation(); onUpdate({ detail: detail.filter((_, i) => i !== index) }); setSelectedDetail(Math.max(0, index - 1)); }} aria-label={`Remove detail section ${index + 1}`} title="Remove">×</button>
                  </div>
                  <div className="ve-form-grid">
                    <label className="ve-label">
                      <span>Title</span>
                      <input className="ve-input" value={section.title} placeholder="e.g. Position detail" aria-label={`Detail section ${index + 1} title`} onChange={(event) => setDetail(index, { title: event.target.value })} />
                    </label>
                    <label className="ve-label">
                      <span>Kind</span>
                      <select className="ve-input" value={section.kind} aria-label={`Detail section ${index + 1} kind`} onChange={(event) => changeDetailKind(index, event.target.value as ViewDetailKind)}>
                        {(['dashboard', 'fields', 'compare', 'related', 'peers'] as ViewDetailKind[]).map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="ve-inset">
                    <span className="ve-label-text">Applies to rows where</span>
                    <ConditionEditor
                      conditions={section.when || []}
                      fields={columnOptions}
                      ariaLabel={`Detail section ${index + 1} conditions`}
                      onChange={(next) => setDetail(index, { when: next.length ? next : undefined })}
                    />
                  </div>

                  {section.kind === 'dashboard' && (
                    <div className="ve-inset">
                      <div className="ve-form-grid">
                        <label className="ve-label">
                          <span>Dashboard family</span>
                          <input
                            className="ve-input ve-mono"
                            value={section.dashboardFamily || ''}
                            placeholder="e.g. POSITION_DETAIL"
                            aria-label={`Detail section ${index + 1} dashboard family`}
                            onChange={(event) => setDetail(index, { dashboardFamily: event.target.value.trim().toUpperCase() || undefined })}
                          />
                        </label>
                        <label className="ve-label">
                          <span>Or dashboard code</span>
                          <input
                            className="ve-input ve-mono"
                            value={section.dashboardCode || ''}
                            placeholder="Exact dashboard code"
                            aria-label={`Detail section ${index + 1} dashboard code`}
                            onChange={(event) => setDetail(index, { dashboardCode: event.target.value.trim().toUpperCase() || undefined })}
                          />
                        </label>
                      </div>
                      <label className="ve-label">
                        <span>Subject record</span>
                        <select
                          className="ve-input"
                          value={section.subjectLookup || ''}
                          aria-label={`Detail section ${index + 1} subject record`}
                          onChange={(event) => setDetail(index, { subjectLookup: event.target.value || undefined })}
                        >
                          <option value="">This row’s record</option>
                          {lookups.map((item) => <option key={item.alias} value={item.alias}>{item.label || item.alias}</option>)}
                        </select>
                      </label>
                      <p className="ve-hint">Dashboards in the family qualify from the subject record’s facts at your As Of and Known dates; the lowest priority wins, with an unconditional dashboard as the fallback. Only the expanded row’s dashboard loads.</p>
                    </div>
                  )}

                  {(section.kind === 'fields' || section.kind === 'related' || section.kind === 'peers') && (
                    <div className="ve-inset">
                      <span className="ve-label-text">
                        {section.kind === 'fields' ? 'Fields' : section.kind === 'related' ? 'Columns of the related records' : 'Columns of the other records'}
                      </span>
                      {(section.fields || []).map((field, fieldIndex) => {
                        const options = section.kind === 'fields' ? columnOptions : section.kind === 'related' ? relatedOptions : baseOptions;
                        return (
                          <div className="ve-field-row" key={fieldIndex}>
                            <select
                              className="ve-input"
                              value={field.field}
                              aria-label={`Detail section ${index + 1} field ${fieldIndex + 1}`}
                              onChange={(event) => setDetailField(index, fieldIndex, { field: event.target.value })}
                            >
                              {!options.some((option) => option.field === field.field) && <option value={field.field}>{field.field}</option>}
                              {options.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                            </select>
                            <input className="ve-input" value={field.label || ''} placeholder="Label (optional)" aria-label={`Detail section ${index + 1} field ${fieldIndex + 1} label`} onChange={(event) => setDetailField(index, fieldIndex, { label: event.target.value.trim() || undefined })} />
                            <select className="ve-input" value={field.format || 'auto'} aria-label={`Detail section ${index + 1} field ${fieldIndex + 1} format`} onChange={(event) => setDetailField(index, fieldIndex, { format: event.target.value === 'auto' ? undefined : event.target.value as ViewDetailField['format'] })}>
                              {(['auto', 'money', 'number', 'percent', 'multiple', 'text', 'date'] as const).map((format) => <option key={format} value={format}>{FORMAT_LABELS[format] || format}</option>)}
                            </select>
                            <button type="button" className="ve-x" onClick={() => setDetail(index, { fields: (section.fields || []).filter((_, i) => i !== fieldIndex) })} aria-label={`Remove field ${fieldIndex + 1}`} title="Remove">×</button>
                          </div>
                        );
                      })}
                      <button type="button" className="ve-add" onClick={() => setDetail(index, { fields: [...(section.fields || []), { field: section.kind === 'fields' ? (columnOptions[0]?.field || 'entity_name') : 'entity_name' }] })}>
                        + field
                      </button>
                    </div>
                  )}

                  {section.kind === 'compare' && (
                    <div className="ve-inset">
                      <span className="ve-label-text">Comparisons</span>
                      {(section.rows || []).map((row, rowIndex) => (
                        <div className="ve-field-row" key={rowIndex}>
                          <input className="ve-input" value={row.label} aria-label={`Comparison ${rowIndex + 1} label`} onChange={(event) => setCompareRow(index, rowIndex, { label: event.target.value })} />
                          <select className="ve-input" value={row.fromField} aria-label={`Comparison ${rowIndex + 1} from field`} onChange={(event) => setCompareRow(index, rowIndex, { fromField: event.target.value })}>
                            {!columnOptions.some((option) => option.field === row.fromField) && row.fromField && <option value={row.fromField}>{row.fromField}</option>}
                            {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                          </select>
                          <select className="ve-input" value={row.toField} aria-label={`Comparison ${rowIndex + 1} to field`} onChange={(event) => setCompareRow(index, rowIndex, { toField: event.target.value })}>
                            {!columnOptions.some((option) => option.field === row.toField) && row.toField && <option value={row.toField}>{row.toField}</option>}
                            {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                          </select>
                          <select className="ve-input" value={row.better || 'up'} aria-label={`Comparison ${rowIndex + 1} good direction`} onChange={(event) => setCompareRow(index, rowIndex, { better: event.target.value as ViewCompareRow['better'] })}>
                            <option value="up">Higher is better</option>
                            <option value="down">Lower is better</option>
                            <option value="none">Not coloured</option>
                          </select>
                          <button type="button" className="ve-x" onClick={() => setDetail(index, { rows: (section.rows || []).filter((_, i) => i !== rowIndex) })} aria-label={`Remove comparison ${rowIndex + 1}`} title="Remove">×</button>
                        </div>
                      ))}
                      <button type="button" className="ve-add" onClick={() => setDetail(index, { rows: [...(section.rows || []), { label: 'Metric', fromField: columnOptions[0]?.field || '', toField: columnOptions[0]?.field || '', format: 'auto', better: 'up' }] })}>
                        + comparison
                      </button>
                      <div className="ve-form-grid">
                        <label className="ve-label">
                          <span>From heading</span>
                          <input className="ve-input" value={section.fromLabel || ''} placeholder="Before" aria-label={`Detail section ${index + 1} from heading`} onChange={(event) => setDetail(index, { fromLabel: event.target.value.trim() || undefined })} />
                        </label>
                        <label className="ve-label">
                          <span>To heading</span>
                          <input className="ve-input" value={section.toLabel || ''} placeholder="After" aria-label={`Detail section ${index + 1} to heading`} onChange={(event) => setDetail(index, { toLabel: event.target.value.trim() || undefined })} />
                        </label>
                      </div>
                    </div>
                  )}

                  {section.kind === 'related' && (
                    <div className="ve-inset">
                      <label className="ve-label">
                        <span>Related entity (lookup)</span>
                        <select className="ve-input" value={section.lookup || ''} aria-label={`Detail section ${index + 1} related entity`} onChange={(event) => setDetail(index, { lookup: event.target.value })}>
                          {lookups.length === 0 && <option value="">Add a related entity in the columns first</option>}
                          {lookups.map((item) => <option key={item.alias} value={item.alias}>{item.label || item.alias} ({item.alias})</option>)}
                        </select>
                      </label>
                    </div>
                  )}

                  {section.kind === 'peers' && (
                    <div className="ve-inset">
                      <label className="ve-label">
                        <span>Shares the value of</span>
                        <select className="ve-input" value={section.matchField || ''} aria-label={`Detail section ${index + 1} shared field`} onChange={(event) => setDetail(index, { matchField: event.target.value })}>
                          {!columnOptions.some((option) => option.field === section.matchField) && section.matchField && <option value={section.matchField}>{section.matchField}</option>}
                          {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                        </select>
                      </label>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function FieldBranch({
  path, label, chain, depth, domainCode, draft, attrsByDomain, childrenOf, columnsAt, entityName, pathOf, search, openGroups, setOpenGroups, onNeedDomain, onPick,
}: {
  path: string[];
  label: string;
  chain: string[];
  depth: number;
  domainCode: string;
  draft: EntityViewDraft;
  attrsByDomain: Record<string, ViewEditorAttr[]>;
  childrenOf: (path: string[]) => RelatedEntity[];
  columnsAt: (view: EntityViewDraft, path: string[]) => EntityViewColumn[];
  entityName: (code: string) => string;
  pathOf: (view: EntityViewDraft, column: EntityViewColumn) => string;
  search: string;
  openGroups: Record<string, boolean>;
  setOpenGroups: (next: Record<string, boolean>) => void;
  onNeedDomain: (code: string) => void;
  onPick: (path: string[], code: string) => void;
}) {
  const key = path.length ? path.join('>') : '__root';
  const domain = path.length ? path[path.length - 1] : domainCode;
  const sublabel = chain.length ? [...chain, label].join(' › ') : 'This record';
  const children = depth < 2 ? childrenOf(path) : [];
  const cols = columnsAt(draft, path);
  const hasColumns = cols.length > 0;
  const query = search.trim().toLowerCase();
  const loaded = Object.prototype.hasOwnProperty.call(attrsByDomain, domain);
  const attrs = [...BUILTIN_ATTRS, ...(attrsByDomain[domain] || [])];
  const fields = attrs.filter((attr) => {
    if (!query) return true;
    return (attr.attributeName || '').toLowerCase().includes(query)
      || attr.attributeCode.toLowerCase().includes(query)
      || label.toLowerCase().includes(query);
  });
  const branchMatches = (childPath: string[], childLabel: string): boolean => {
    if (childPath.length > 2) return false;
    const childDomain = childPath[childPath.length - 1];
    if (childLabel.toLowerCase().includes(query) || entityName(childDomain).toLowerCase().includes(query)) return true;
    const childAttrs = [...BUILTIN_ATTRS, ...(attrsByDomain[childDomain] || [])];
    if (childAttrs.some((attr) => (attr.attributeName || '').toLowerCase().includes(query) || attr.attributeCode.toLowerCase().includes(query))) return true;
    return childrenOf(childPath).some((child) => branchMatches([...childPath, child.domainCode], child.label));
  };
  const matchingChildren = query ? children.filter((entity) => branchMatches([...path, entity.domainCode], entity.label)) : children;
  const open = query ? fields.length > 0 || matchingChildren.length > 0 : (openGroups[key] ?? (depth === 0 || hasColumns));
  useEffect(() => {
    if (open && !loaded) onNeedDomain(domain);
  }, [open, loaded, domain, onNeedDomain]);
  const toggle = () => {
    const next = !open;
    setOpenGroups({ ...openGroups, [key]: next });
    if (next) onNeedDomain(domain);
  };
  const card = path.length === 0 ? 'Primary' : hasColumns ? `${cols.length} col` : 'Related';
  return (
    <div className={`ve-group${depth === 0 ? ' root' : ''}`}>
      <button type="button" className="ve-group-head" aria-expanded={open} onClick={toggle}>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ transform: open ? 'rotate(90deg)' : 'none' }}>
          <path d="m9 6 6 6-6 6" />
        </svg>
        <span className="ve-group-name">
          <b>{label}</b>
          <small>{sublabel}</small>
        </span>
        <span className={`ve-chip ${path.length === 0 ? 've-chip-primary' : hasColumns ? 've-chip-accent' : 've-chip-neutral'}`}>{card}</span>
      </button>
      {open && (
        <div className="ve-group-fields">
          {!loaded && <p className="ve-hint ve-field-loading">Loading fields…</p>}
          {loaded && fields.length === 0 && !query && <p className="ve-hint ve-field-loading">No fields for this entity type.</p>}
          {fields.map((attr) => {
            const existing = cols.find((column) => columnCode(column.field) === attr.attributeCode);
            return (
              <button
                type="button"
                key={attr.attributeCode}
                className={`ve-field${existing ? ' on' : ''}`}
                onClick={() => onPick(path, attr.attributeCode)}
                title={existing ? pathOf(draft, existing) : `Add ${attr.attributeName || attr.attributeCode}`}
              >
                <span className="ve-field-tick" aria-hidden="true">
                  {existing ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m5 12 5 5 9-10" /></svg> : null}
                </span>
                <span className="ve-field-label">
                  {path.length && attr.attributeCode === 'entity_name'
                    ? `${label} name`
                    : path.length && attr.attributeCode === 'entity_code'
                      ? `${label} ID`
                      : (attr.attributeName || attr.attributeCode)}
                </span>
                <span className={`ve-field-tag${existing ? ' on' : ''}`}>{existing ? 'Added' : 'Add'}</span>
              </button>
            );
          })}
          {matchingChildren.map((entity) => (
            <FieldBranch
              key={entity.domainCode}
              path={[...path, entity.domainCode]}
              label={entity.label}
              chain={[...chain, label]}
              depth={depth + 1}
              domainCode={domainCode}
              draft={draft}
              attrsByDomain={attrsByDomain}
              childrenOf={childrenOf}
              columnsAt={columnsAt}
              entityName={entityName}
              pathOf={pathOf}
              search={search}
              openGroups={openGroups}
              setOpenGroups={setOpenGroups}
              onNeedDomain={onNeedDomain}
              onPick={onPick}
            />
          ))}
        </div>
      )}
    </div>
  );
}
