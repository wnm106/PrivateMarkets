'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Derived } from '@/components/detail/DerivedValue';
import { InspectValue, attrBind, type AttrBind } from '@/components/detail/InspectValue';
import { graphqlQuery } from '@/lib/graphql';
import { GRID_QUERY, resolveDashboardForEntity, type DashboardResolution, type GridResultPayload } from '@/lib/reporting';
import { VIEW_PAGE_SIZE_OPTIONS, pageRange, pageSizeLabel } from '@/lib/view-pagination';
import { DashboardRunner } from '@/components/reporting/DashboardRunner';
import type { AttributeDisplay } from '@/lib/attribute-display';
import {
  applyFacetFilter,
  compareRowValues,
  computeKpis,
  detailSectionsFor,
  facetTreeOptions,
  formatViewValue,
  highlightFor,
  kpiFormula,
  peersDetailRequest,
  relatedDetailRequest,
  viewColumnChoices,
  type ComputedKpi,
  type FacetSelection,
} from '@/lib/view-experience';
import type {
  EntityViewDraft,
  ViewCompareRow,
  ViewDetailSection,
  ViewFacet,
  ViewFormat,
  ViewHighlightRule,
  ViewKpi,
} from '@/lib/entity-views';

/** Attribute metadata as the view carries it: display fields plus the register's name and weight. */
export interface ViewAttributeMeta extends AttributeDisplay {
  attributeName?: string | null;
  weightAttributeCode?: string | null;
}

/** Rows shown after the filter tree and search box have narrowed them. */
export function filterExperienceRows(
  view: Pick<EntityViewDraft, 'facets'>,
  rows: ReadonlyArray<Record<string, unknown>>,
  selectedFacets: FacetSelection,
  search: string,
  searchFields?: string[],
): Array<Record<string, unknown>> {
  const byFacet = applyFacetFilter(rows, view.facets, selectedFacets);
  const needle = search.trim().toLowerCase();
  if (!needle) return byFacet;
  return byFacet.filter((row) => {
    const keys = searchFields || Object.keys(row).filter((key) => !key.startsWith('__'));
    return keys.some((key) => {
      const value = row[key];
      if (value == null || typeof value === 'object') return false;
      return String(value).toLowerCase().includes(needle);
    });
  });
}

/**
 * The tree filter beside the view. Each saved filter field is a branch with
 * its distinct values and record counts. Values can be searched and ticked as
 * a subset; the field action clears every value when all are selected, and
 * resets them all when any is deselected.
 */
export function ViewFilterTree({
  view,
  rows,
  selected,
  onSelectedChange,
  labelOf,
  valueLabel,
  rowNoun = 'records',
  top,
}: {
  view: Pick<EntityViewDraft, 'facets'>;
  rows: ReadonlyArray<Record<string, unknown>>;
  selected: FacetSelection;
  onSelectedChange: (next: FacetSelection) => void;
  labelOf: (field: string) => string;
  valueLabel?: (field: string, value: string) => string;
  rowNoun?: [string, string] | string;
  /** Content in the filter panel beneath its heading, such as the population filter in use. */
  top?: ReactNode;
}) {
  const facets = view.facets || [];
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [valueSearch, setValueSearch] = useState<Record<string, string>>({});
  if (!facets.length && !top) return null;
  const [one, many] = typeof rowNoun === 'string' ? [rowNoun, rowNoun] : rowNoun;
  const activeCount = facets.filter((facet) => Array.isArray(selected[facet.field])).length;
  const selectionFor = (facet: ViewFacet) => selected[facet.field];
  const setSelection = (field: string, values: string[] | null) => {
    const copy: FacetSelection = { ...selected };
    if (values === null) delete copy[field];
    else copy[field] = values;
    onSelectedChange(copy);
  };
  return (
    <aside className="ev-tree" aria-label="Filters">
      {facets.length > 0 && (
        <>
          <div className="ev-tree-head">
            <strong>Filters</strong>
            {activeCount > 0 && <span className="ev-tree-active">{activeCount} active</span>}
            <button type="button" className="ev-tree-link" disabled={activeCount === 0} onClick={() => onSelectedChange({})} title="Clear every filter value and show every record">
              Clear all
            </button>
          </div>
          <div className="ev-tree-tools">
            <button type="button" className="ev-tree-link" onClick={() => setCollapsed({})}>Expand all</button>
            <button type="button" className="ev-tree-link" onClick={() => setCollapsed(Object.fromEntries(facets.map((facet) => [facet.field, true])))}>Collapse all</button>
          </div>
        </>
      )}
      {top}
      {!facets.length && <p className="ev-tree-empty">This view has no filter fields.</p>}
      <div role="tree" aria-label="Filter fields">
        {facets.map((facet) => {
          const label = facet.label || labelOf(facet.field);
          const allOptions = facetTreeOptions(facets, rows, facet.field, selected);
          const allValues = allOptions.map((option) => option.value);
          const selection = selectionFor(facet);
          const chosen = Array.isArray(selection) ? selection : null;
          const explicit = chosen !== null;
          const shownSelection = chosen ?? allValues;
          const query = (valueSearch[facet.field] || '').trim().toLowerCase();
          const shownOptions = allOptions.filter((option) => {
            if (!query) return true;
            const text = valueLabel ? valueLabel(facet.field, option.value) : option.value;
            return text.toLowerCase().includes(query) || option.value.toLowerCase().includes(query);
          });
          const open = !collapsed[facet.field] || Boolean(query);
          const labelFor = (value: string) => (valueLabel ? valueLabel(facet.field, value) : value);
          const toggleValue = (value: string, nextChecked: boolean) => {
            const current = chosen ?? allValues;
            const next = nextChecked ? [...new Set([...current, value])] : current.filter((entry) => entry !== value);
            const allSelected = allValues.length > 0
              && allValues.every((entry) => next.includes(entry))
              && next.every((entry) => allValues.includes(entry));
            setSelection(facet.field, allSelected ? null : next);
          };
          const allChecked = chosen === null || (allValues.length > 0 && allValues.every((value) => chosen.includes(value)));
          const totalCount = allOptions.reduce((total, option) => total + option.count, 0);
          return (
            <section key={facet.field} className="ev-tree-node" role="treeitem" aria-expanded={open}>
              <div className="ev-tree-node-head">
                <button
                  type="button"
                  className="ev-tree-toggle"
                  aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`}
                  aria-expanded={open}
                  onClick={() => setCollapsed((current) => ({ ...current, [facet.field]: !current[facet.field] }))}
                >
                  <span aria-hidden="true">{open ? '▾' : '▸'}</span>
                </button>
                <button type="button" className="ev-tree-name" onClick={() => setCollapsed((current) => ({ ...current, [facet.field]: !current[facet.field] }))}>
                  {label}
                </button>
                <span className="ev-tree-count" title={`${shownSelection.length} of ${allValues.length} values selected · ${totalCount} ${totalCount === 1 ? one : many}`}>
                  {explicit ? `${shownSelection.length}/${allValues.length}` : allValues.length}
                </span>
              </div>
              {open && (
                <div className="ev-tree-body">
                  <input
                    type="search"
                    className="ev-tree-search"
                    value={valueSearch[facet.field] || ''}
                    placeholder={`Search ${label.toLowerCase()} values`}
                    aria-label={`Search ${label} values`}
                    onChange={(event) => setValueSearch((current) => ({ ...current, [facet.field]: event.target.value }))}
                  />
                  <div className="ev-tree-values" role="group" aria-label={`${label} values`}>
                    {shownOptions.length === 0 && <span className="ev-tree-empty">{query ? 'No value matches.' : 'No values.'}</span>}
                    {shownOptions.map((option) => {
                      const checked = chosen === null || chosen.includes(option.value);
                      return (
                        <div className="ev-tree-row" key={option.value}>
                          <label className="ev-tree-check">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(event) => toggleValue(option.value, event.target.checked)}
                            />
                            <span className="ev-tree-value">{labelFor(option.value)}</span>
                            <span className="ev-tree-row-count">{option.count}</span>
                          </label>
                        </div>
                      );
                    })}
                  </div>
                  <div className="ev-tree-actions">
                    <button
                      type="button"
                      className="ev-tree-link"
                      onClick={() => setSelection(facet.field, allChecked ? [] : null)}
                      title={allChecked ? 'Deselect every value in this field' : 'Select every value in this field'}
                    >
                      {allChecked ? 'Clear Values' : 'All Values'}
                    </button>
                  </div>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </aside>
  );
}

/** The bar above the grid: search and the column selector. */
export function ViewExperienceBar({
  view,
  columnSet,
  onColumnSetChange,
  search,
  onSearchChange,
  searchPlaceholder,
  filtersToggle,
  pageSize,
  onPageSizeChange,
  grouped = false,
  hideGrouped = false,
  onHideGroupedChange,
}: {
  view: Pick<EntityViewDraft, 'columns'>;
  columnSet: string;
  onColumnSetChange: (next: string) => void;
  search: string;
  onSearchChange: (next: string) => void;
  searchPlaceholder?: string;
  filtersToggle?: ReactNode;
  pageSize?: number;
  onPageSizeChange?: (next: number) => void;
  /** True when the view groups records into group nodes. */
  grouped?: boolean;
  hideGrouped?: boolean;
  onHideGroupedChange?: (next: boolean) => void;
}) {
  const choices = viewColumnChoices(view);
  return (
    <div className="ev-bar" aria-label="View search, page size and columns">
      {filtersToggle}
      <label className="ev-search">
        <span>Search</span>
        <input
          type="search"
          value={search}
          placeholder={searchPlaceholder || 'Search rows'}
          aria-label="Search rows"
          onChange={(event) => onSearchChange(event.target.value)}
        />
      </label>
      {pageSize != null && onPageSizeChange && (
        <label className="ev-field ev-page-size">
          <span>Rows per page</span>
          <select
            value={pageSize}
            aria-label="Rows per page"
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
          >
            {VIEW_PAGE_SIZE_OPTIONS.map((size) => (
              <option key={size} value={size}>{pageSizeLabel(size)}</option>
            ))}
          </select>
        </label>
      )}
      {choices.length > 0 && (
        <div className="ev-field">
          <span>Columns</span>
          <div className="ev-seg" role="group" aria-label="Columns">
            {choices.map((choice) => (
              <button
                type="button"
                key={choice.id}
                aria-pressed={columnSet === choice.id}
                onClick={() => onColumnSetChange(choice.id)}
              >
                {choice.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {grouped && onHideGroupedChange && (
        <label className="ev-hide-grouped" title="Hide the columns used to group rows; group rows still show their values">
          <input type="checkbox" checked={hideGrouped} onChange={(event) => onHideGroupedChange(event.target.checked)} />
          <span>Hide grouped columns</span>
        </label>
      )}
    </div>
  );
}

/** Pager under a records grid. It counts records, not row group headers. */
export function ViewPager({
  page,
  pageSize,
  total,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (next: number) => void;
}) {
  const range = pageRange(page, pageSize, total);
  const current = Math.min(range.pages, Math.max(1, page));
  const noun = total === 1 ? 'record' : 'records';
  return (
    <div className="ev-pager" role="navigation" aria-label="Grid pages">
      <span className="ev-pager-range">
        Showing <strong>{total ? `${range.start.toLocaleString()}–${range.end.toLocaleString()}` : '0'}</strong> of {total.toLocaleString()} {noun}
      </span>
      <div className="ev-pager-nav">
        <button type="button" className="ev-pager-btn" aria-label="First page" disabled={current <= 1} onClick={() => onPageChange(1)}>«</button>
        <button type="button" className="ev-pager-btn" aria-label="Previous page" disabled={current <= 1} onClick={() => onPageChange(current - 1)}>‹</button>
        <span className="ev-pager-page">Page <strong>{current}</strong> of {range.pages}</span>
        <button type="button" className="ev-pager-btn" aria-label="Next page" disabled={current >= range.pages} onClick={() => onPageChange(current + 1)}>›</button>
        <button type="button" className="ev-pager-btn" aria-label="Last page" disabled={current >= range.pages} onClick={() => onPageChange(range.pages)}>»</button>
      </div>
    </div>
  );
}

/** The KPI cards above the grid. Each card answers right-click with how it is worked out. */
export function ViewKpis({
  view,
  rows,
  totals,
  attrOf,
  bindOf,
  labelOf,
  formatAttrOf,
}: {
  view: Pick<EntityViewDraft, 'kpis'>;
  rows: ReadonlyArray<Record<string, unknown>>;
  totals?: Record<string, unknown> | null;
  attrOf: (field: string) => ViewAttributeMeta | null;
  bindOf: (row: Record<string, unknown>, field: string) => AttrBind | null;
  labelOf: (field: string) => string;
  formatAttrOf?: (field: string) => ViewAttributeMeta | null;
}) {
  const kpis = view.kpis || [];
  const effective = useMemo<ViewKpi[]>(() => kpis.map((kpi) => {
    if (kpi.aggregate !== 'weighted_avg' || kpi.weightField || !kpi.field) return kpi;
    const weight = attrOf(kpi.field)?.weightAttributeCode;
    return { ...kpi, ...(weight ? { weightField: weight } : {}) };
  }), [kpis, attrOf]);
  const computed = useMemo(() => computeKpis(effective, rows, { totals }), [effective, rows, totals]);
  if (!computed.length) return null;
  return (
    <div className="ev-kpis" aria-label="Key figures">
      {computed.map((item, index) => {
        const kpi = effective[index];
        const attr = kpi.field ? (formatAttrOf || attrOf)(kpi.field) : null;
        const text = formatViewValue(item.value, kpi.format, attr);
        return (
          <div className="ev-kpi" key={`${kpi.label}-${index}`}>
            <Derived
              name={kpi.label}
              how={() => kpiHow(kpi, item, text, attr, bindOf, labelOf)}
            >
              <b>{text}</b>
            </Derived>
            <span>{kpi.label}</span>
          </div>
        );
      })}
    </div>
  );
}

function kpiHow(
  kpi: ViewKpi,
  item: ComputedKpi,
  text: string,
  attr: ViewAttributeMeta | null,
  bindOf: (row: Record<string, unknown>, field: string) => AttrBind | null,
  labelOf: (field: string) => string,
) {
  return {
    title: kpi.label,
    value: text,
    formula: kpiFormula(kpi, labelOf),
    rows: item.records.map((record) => ({
      label: record.label,
      ...(record.sub ? { sub: record.sub } : {}),
      value: kpi.field ? formatViewValue(record.value, kpi.format, attr) : 'Counted',
      bind: kpi.field ? bindOf(record.row, kpi.field) : null,
    })),
    more: Math.max(0, item.matched - item.records.length),
  };
}

// ---- row detail ----

export interface ViewDetailContext {
  view: EntityViewDraft;
  domainCode: string;
  domainKey: string;
  asOfDate?: string;
  knowledgeDate?: string;
  labelOf: (field: string) => string;
  attrOf: (field: string) => ViewAttributeMeta | null;
  attrOfDomain: (domainCode: string | null | undefined, field: string) => ViewAttributeMeta | null;
  bindOf: (row: Record<string, unknown>, field: string) => AttrBind | null;
  onChanged?: () => void;
}

/** One expanded row's detail, shown in the grid directly under the record row. */
export function ViewDetailRow(params: any) {
  const context = params.context as ViewDetailContext | undefined;
  const row = params.data as Record<string, unknown> | undefined;
  if (!context || !row) return null;
  const sections = detailSectionsFor(context.view.detail, row);
  return (
    <div className="ev-detail">
      <div className="ev-detail-head">
        <div>
          <strong>{String(row.entity_name || row.entity_code || 'Record')}</strong>
          {Boolean(row.entity_code && row.entity_name) && <span className="ev-detail-code">{String(row.entity_code)}</span>}
        </div>
        <div className="ev-detail-actions">
          {Boolean(row.entity_id) && (
            <Link className="entity-link" href={`/${context.domainKey}/${String(row.entity_id)}`}>Open record</Link>
          )}
        </div>
      </div>
      {sections.length === 0 ? (
        <p className="ev-detail-empty">No detail section applies to this row.</p>
      ) : (
        <div className="ev-detail-grid">
          {sections.map((section, index) => (
            <DetailSection key={`${section.id || section.title}-${index}`} section={section} row={row} context={context} />
          ))}
        </div>
      )}
    </div>
  );
}

function DetailSection({ section, row, context }: {
  section: ViewDetailSection;
  row: Record<string, unknown>;
  context: ViewDetailContext;
}) {
  if (section.kind === 'dashboard') return <DetailDashboard section={section} row={row} context={context} />;
  if (section.kind === 'fields') return <DetailFields section={section} row={row} context={context} />;
  if (section.kind === 'compare') return <DetailCompare section={section} row={row} context={context} />;
  if (section.kind === 'related') return <DetailLiveTable section={section} row={row} context={context} mode="related" />;
  return <DetailLiveTable section={section} row={row} context={context} mode="peers" />;
}

/** A row's dashboard: resolved for this record's values and loaded only when the row opens. */
function DetailDashboard({ section, row, context }: {
  section: ViewDetailSection;
  row: Record<string, unknown>;
  context: ViewDetailContext;
}) {
  const lookupAlias = section.subjectLookup || null;
  const lookup = lookupAlias ? context.view.lookups?.find((item) => item.alias === lookupAlias) : null;
  const subjectId = lookupAlias ? String(row[`${lookupAlias}.entity_id`] || '') : String(row.entity_id || '');
  const subjectDomain = lookupAlias ? (lookup?.domainCode || context.domainCode) : context.domainCode;
  const requestKey = `${subjectId}|${subjectDomain}|${section.dashboardFamily || ''}|${section.dashboardCode || ''}|${context.asOfDate || ''}|${context.knowledgeDate || ''}`;
  const [state, setState] = useState<{ key: string; resolution: DashboardResolution | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!subjectId) return undefined;
    let cancelled = false;
    resolveDashboardForEntity({
      domainCode: subjectDomain,
      entityId: subjectId,
      family: section.dashboardFamily || null,
      dashboardCode: section.dashboardCode || null,
      asOfDate: context.asOfDate || null,
      knowledgeDate: context.knowledgeDate || null,
    }).then((result) => {
      if (cancelled) return;
      if (result.error || !result.data?.dashboardForEntity) {
        setState({ key: requestKey, resolution: null, error: result.error?.message || 'Could not resolve the dashboard for this row.' });
        return;
      }
      setState({ key: requestKey, resolution: result.data.dashboardForEntity, error: null });
    });
    return () => { cancelled = true; };
  }, [requestKey, subjectId, subjectDomain, section.dashboardFamily, section.dashboardCode, context.asOfDate, context.knowledgeDate]);
  const current = state?.key === requestKey ? state : null;
  const dashboard = current?.resolution?.dashboard ?? null;
  const heading = dashboard?.dashboardName || section.title || 'Detail';
  return (
    <section className="ev-detail-section ev-detail-dashboard">
      <h4>
        {heading}
        {dashboard?.dashboardCode && <span className="ev-detail-count">{dashboard.dashboardCode}</span>}
      </h4>
      {!subjectId && <p className="ev-detail-empty">This row has no related {subjectDomain.toLowerCase()} record to open.</p>}
      {subjectId && !current && <p className="ev-detail-empty">Resolving the dashboard for this row…</p>}
      {current?.error && <p className="ev-detail-error">{current.error}</p>}
      {current && !current.error && !dashboard && (
        <p className="ev-detail-empty">
          No dashboard applies to this record. {current.resolution?.ruleTrace || ''}
        </p>
      )}
      {dashboard && (
        <>
          <p className="ev-detail-dashboard-trace">{current?.resolution?.ruleTrace}</p>
          <DashboardRunner
            key={`${dashboard.dashboardCode}-${subjectId}-${context.asOfDate || ''}-${context.knowledgeDate || ''}`}
            htmlTemplate={dashboard.htmlTemplate}
            dataQueries={dashboard.dataQueries as any[]}
            parameters={Array.isArray(dashboard.parameters) ? dashboard.parameters : []}
            entityId={subjectId}
            asOfDate={context.asOfDate}
            knowledgeDate={context.knowledgeDate}
          />
        </>
      )}
    </section>
  );
}

function DetailFields({ section, row, context }: {
  section: ViewDetailSection;
  row: Record<string, unknown>;
  context: ViewDetailContext;
}) {
  const fields = section.fields || [];
  return (
    <section className="ev-detail-section">
      <h4>{section.title}</h4>
      <dl className="ev-detail-kv">
        {fields.map((field) => {
          const raw = row[field.field];
          const attr = context.attrOf(field.field);
          const text = formatViewValue(raw, field.format, attr);
          return (
            <div key={field.field} className="ev-detail-pair">
              <dt>{field.label || context.labelOf(field.field)}</dt>
              <dd>
                <InspectValue
                  bind={context.bindOf(row, field.field)}
                  value={text}
                  onChanged={context.onChanged}
                >
                  {text}
                </InspectValue>
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function DetailCompare({ section, row, context }: {
  section: ViewDetailSection;
  row: Record<string, unknown>;
  context: ViewDetailContext;
}) {
  const rows = section.rows || [];
  const fromLabel = section.fromLabel || 'Before';
  const toLabel = section.toLabel || 'After';
  return (
    <section className="ev-detail-section">
      <h4>{section.title}</h4>
      <div className="ev-detail-table-wrap">
        <table className="ev-detail-table">
          <thead>
            <tr>
              <th className="ev-detail-t">Metric</th>
              <th>{fromLabel}</th>
              <th>{toLabel}</th>
              <th>Variance</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((item, index) => (
              <CompareRow key={`${item.label}-${index}`} item={item} row={row} context={context} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CompareRow({ item, row, context }: {
  item: ViewCompareRow;
  row: Record<string, unknown>;
  context: ViewDetailContext;
}) {
  const result = compareRowValues(row, item);
  const fromAttr = context.attrOf(item.fromField);
  const toAttr = context.attrOf(item.toField);
  const fromText = formatViewValue(result.from, item.format, fromAttr);
  const toText = formatViewValue(result.to, item.format, toAttr);
  const variance = varianceText(result.delta, result.pct, item.format, toAttr);
  const tone = result.tone ? `ev-tone-${result.tone}` : '';
  return (
    <tr>
      <td className="ev-detail-t">{item.label}</td>
      <td>
        <InspectValue bind={context.bindOf(row, item.fromField)} value={fromText} onChanged={context.onChanged}>
          {fromText}
        </InspectValue>
      </td>
      <td>
        <InspectValue bind={context.bindOf(row, item.toField)} value={toText} onChanged={context.onChanged}>
          <b>{toText}</b>
        </InspectValue>
      </td>
      <td className={tone}>
        {result.delta == null ? '—' : (
          <Derived
            name={`${item.label} variance`}
            how={() => ({
              title: `${item.label} variance`,
              value: variance,
              formula: `Change from ${item.fromField} to ${item.toField}${item.better && item.better !== 'none' ? `, where ${item.better === 'down' ? 'a lower value' : 'a higher value'} is good` : ''}.`,
              rows: [
                { label: context.labelOf(item.fromField), value: fromText, bind: context.bindOf(row, item.fromField) },
                { label: context.labelOf(item.toField), value: toText, bind: context.bindOf(row, item.toField) },
              ],
            })}
          >
            {variance}
          </Derived>
        )}
      </td>
    </tr>
  );
}

function varianceText(delta: number | null, pct: number | null, format: ViewFormat | undefined, attr: ViewAttributeMeta | null): string {
  if (delta == null) return '—';
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
  const size = Math.abs(delta);
  if (format === 'percent') return `${sign}${size.toLocaleString('en-US', { maximumFractionDigits: 1 })} pts`;
  if (format === 'multiple') return `${sign}${size.toLocaleString('en-US', { maximumFractionDigits: 2 })}x`;
  if (format === 'money') return `${sign}${formatViewValue(size, 'money', attr)}`;
  if (pct != null) return `${sign}${Math.abs(pct).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
  return `${sign}${size.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function detailFieldCode(field: string): string {
  return field.split('@')[0].split('.').pop() || field;
}

function DetailLiveTable({ section, row, context, mode }: {
  section: ViewDetailSection;
  row: Record<string, unknown>;
  context: ViewDetailContext;
  mode: 'related' | 'peers';
}) {
  const request = useMemo(() => (
    mode === 'related'
      ? relatedDetailRequest(context.view, row, section, { asOfDate: context.asOfDate, knowledgeDate: context.knowledgeDate })
      : peersDetailRequest(context.view, row, section, { asOfDate: context.asOfDate, knowledgeDate: context.knowledgeDate })
  ), [mode, context.view, context.asOfDate, context.knowledgeDate, row, section]);
  const requestKey = JSON.stringify(request);
  const [state, setState] = useState<{ key: string; rows: Array<Record<string, unknown>>; error: string | null } | null>(null);
  useEffect(() => {
    if (!request) return undefined;
    let cancelled = false;
    graphqlQuery<{ gridQuery: GridResultPayload }, { input: Record<string, unknown> }>(GRID_QUERY, { input: request }, 'network-only')
      .then((result) => {
        if (cancelled) return;
        if (result.error || !result.data?.gridQuery) {
          setState({ key: requestKey, rows: [], error: result.error?.message || 'Could not read the related records.' });
          return;
        }
        const rows = (result.data.gridQuery.rows || []) as Array<Record<string, unknown>>;
        setState({ key: requestKey, rows, error: null });
      });
    return () => { cancelled = true; };
    // request is captured through its stable JSON key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);
  const current = state?.key === requestKey ? state : null;
  const lookup = mode === 'related' ? context.view.lookups?.find((item) => item.alias === section.lookup) : null;
  const domainCode = mode === 'related' ? (lookup?.domainCode || context.view.domainCode) : context.view.domainCode;
  const fields = section.fields || [];
  const shownRows = useMemo(() => {
    const rows = current?.rows || [];
    return mode === 'peers' ? rows.filter((entry) => String(entry.entity_id) !== String(row.entity_id)) : rows;
  }, [current, mode, row.entity_id]);

  return (
    <section className="ev-detail-section">
      <h4>
        {section.title}
        {current && !current.error && <span className="ev-detail-count">{shownRows.length} {shownRows.length === 1 ? 'record' : 'records'}</span>}
      </h4>
      {!request && <p className="ev-detail-empty">This row has no value for {context.labelOf(section.matchField || '')}, so there are no matching records.</p>}
      {request && !current && <p className="ev-detail-empty">Reading {section.title.toLowerCase()}…</p>}
      {current?.error && <p className="ev-detail-error">{current.error}</p>}
      {current && !current.error && shownRows.length === 0 && (
        <p className="ev-detail-empty">No {mode === 'related' ? 'related records' : 'other records'} match.</p>
      )}
      {current && !current.error && shownRows.length > 0 && (
        <div className="ev-detail-table-wrap">
          <table className="ev-detail-table">
            <thead>
              <tr>
                {fields.map((field) => (
                  <th key={field.field} className={field.field === 'entity_name' || field.field === 'entity_code' || field.field.includes('NAME') || field.field.includes('TITLE') ? 'ev-detail-t' : ''}>
                    {field.label || fieldLabelForColumn(context, domainCode, field.field)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shownRows.map((entry, index) => (
                <tr key={`${String(entry.entity_id || '')}-${index}`}>
                  {fields.map((field) => {
                    const raw = entry[field.field];
                    const attr = context.attrOfDomain(domainCode, field.field);
                    const text = formatViewValue(raw, field.format, attr);
                    const code = detailFieldCode(field.field);
                    const alias = field.field.split('@')[0].includes('.') ? field.field.split('.')[0] : null;
                    const ownerId = alias ? String(entry[`${alias}.entity_id`] || '') : String(entry.entity_id || '');
                    const ownerName = alias ? String(entry[`${alias}.entity_name`] || '') : String(entry.entity_name || entry.entity_code || '');
                    const ownerDomain = alias ? (context.view.lookups?.find((item) => item.alias === alias)?.domainCode || domainCode) : domainCode;
                    const bind = code === 'entity_name' || code === 'entity_code'
                      ? null
                      : attrBind(ownerId, ownerDomain, code, field.label || attr?.attributeName || code, ownerName);
                    return (
                      <td key={field.field} className={field.field === 'entity_name' || field.field === 'entity_code' ? 'ev-detail-t' : ''}>
                        {code === 'entity_name' && field.field === 'entity_name' ? (
                          ownerId ? <Link className="entity-link" href={`/${context.domainKey}/${ownerId}`}>{text}</Link> : text
                        ) : (
                          <InspectValue bind={bind} value={text} onChanged={context.onChanged}>{text}</InspectValue>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function fieldLabelForColumn(context: ViewDetailContext, domainCode: string, field: string): string {
  const attr = context.attrOfDomain(domainCode, field);
  if (attr?.attributeName) return attr.attributeName;
  if (field === 'entity_name') return 'Name';
  if (field === 'entity_code') return 'ID';
  return detailFieldCode(field);
}

/** The columns shown for a row, with each matching highlight rule applied. */
export { highlightFor };
