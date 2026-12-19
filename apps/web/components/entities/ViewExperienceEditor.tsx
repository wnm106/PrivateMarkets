'use client';

import { useState } from 'react';
import {
  VIEW_CONDITION_OPERATORS,
  VIEW_DETAIL_KINDS,
  VIEW_FORMATS,
  VIEW_TONES,
  type EntityViewColumn,
  type EntityViewDraft,
  type ViewCompareRow,
  type ViewCondition,
  type ViewConditionOperator,
  type ViewDetailField,
  type ViewDetailKind,
  type ViewDetailSection,
  type ViewFacet,
  type ViewHighlightRule,
  type ViewKpi,
} from '@/lib/entity-views';
import { conditionSummary } from '@/lib/view-experience';

export interface ViewFieldOption {
  field: string;
  label: string;
}

interface AttrOption {
  attributeCode: string;
  attributeName?: string | null;
}

const OPERATOR_LABELS: Record<ViewConditionOperator, string> = {
  equals: 'equals',
  not_equals: 'is not',
  gt: 'is greater than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  in: 'is any of',
  not_in: 'is none of',
  contains: 'contains',
  starts_with: 'starts with',
  is_null: 'is blank',
  is_not_null: 'is present',
};

export const TONE_LABELS: Record<string, string> = {
  positive: 'Positive (green)',
  negative: 'Negative (red)',
  warning: 'Warning (amber)',
  info: 'Information (teal)',
  muted: 'Muted (grey)',
};

export const FORMAT_LABELS: Record<string, string> = {
  auto: 'As the attribute',
  money: 'Money',
  number: 'Number',
  percent: 'Percent',
  multiple: 'Multiple (x)',
  text: 'Text',
  date: 'Date',
};

export const KIND_LABELS: Record<ViewDetailKind, string> = {
  dashboard: 'Dashboard (chosen by the row’s values)',
  fields: 'Fields of the row',
  compare: 'Comparison (before / after)',
  related: 'Related records',
  peers: 'Other records sharing a field',
};

function conditionValueText(condition: ViewCondition): string {
  if (condition.value == null) return '';
  return Array.isArray(condition.value) ? condition.value.join(', ') : String(condition.value);
}

/** A compact builder for ANDed conditions over the view's fields. */
export function ConditionEditor({
  conditions,
  fields,
  onChange,
  ariaLabel,
}: {
  conditions: ViewCondition[];
  fields: ViewFieldOption[];
  onChange: (next: ViewCondition[]) => void;
  ariaLabel?: string;
}) {
  const options = fields.length ? fields : [{ field: 'entity_name', label: 'Name' }];
  const set = (index: number, patch: Partial<ViewCondition>) => onChange(conditions.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const remove = (index: number) => onChange(conditions.filter((_, i) => i !== index));
  const add = () => onChange([...conditions, { field: options[0].field, operator: 'equals', value: '' }]);
  return (
    <div className="ev-cond" role="group" aria-label={ariaLabel || 'Conditions'}>
      {conditions.length === 0 && <span className="entity-views-hint">Always</span>}
      {conditions.map((condition, index) => (
        <div className="ev-cond-row" key={index}>
          {index > 0 && <span className="ev-cond-join">and</span>}
          <select
            className="xp-input"
            value={condition.field}
            aria-label={`Condition ${index + 1} field`}
            onChange={(event) => set(index, { field: event.target.value })}
          >
            {!options.some((option) => option.field === condition.field) && <option value={condition.field}>{condition.field}</option>}
            {options.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
          </select>
          <select
            className="xp-input"
            value={condition.operator}
            aria-label={`Condition ${index + 1} operator`}
            onChange={(event) => set(index, { operator: event.target.value as ViewConditionOperator, ...(event.target.value === 'is_null' || event.target.value === 'is_not_null' ? { value: undefined } : {}) })}
          >
            {VIEW_CONDITION_OPERATORS.map((operator) => <option key={operator} value={operator}>{OPERATOR_LABELS[operator]}</option>)}
          </select>
          {condition.operator !== 'is_null' && condition.operator !== 'is_not_null' && (
            <input
              className="xp-input"
              value={conditionValueText(condition)}
              placeholder={condition.operator === 'in' || condition.operator === 'not_in' ? 'Value, value' : 'Value'}
              aria-label={`Condition ${index + 1} value`}
              onChange={(event) => set(index, { value: event.target.value })}
            />
          )}
          <button type="button" className="entity-views-col-remove" onClick={() => remove(index)} aria-label={`Remove condition ${index + 1}`} title="Remove condition">×</button>
        </div>
      ))}
      <button type="button" className="btn btn-sm" onClick={add}>+ condition</button>
    </div>
  );
}

/**
 * The editor for a view's presentation: conditional columns, filter tree
 * fields, KPI cards, cell highlights and row detail sections.
 */
export function ViewExperienceEditor({
  view,
  fields,
  onChange,
  attrsOfDomain,
}: {
  view: EntityViewDraft;
  fields: ViewFieldOption[];
  onChange: (patch: Partial<EntityViewDraft>) => void;
  attrsOfDomain: (domainCode: string | null | undefined) => AttrOption[];
}) {
  const facets = view.facets || [];
  const kpis = view.kpis || [];
  const highlights = view.highlights || [];
  const detail = view.detail || [];
  const lookups = view.lookups || [];
  const [openColumn, setOpenColumn] = useState<number | null>(null);
  const fieldLabel = (field: string) => fields.find((option) => option.field === field)?.label || field;

  // ---- conditional columns ----
  const setColumn = (index: number, patch: Partial<EntityViewColumn>) => onChange({
    columns: view.columns.map((column, i) => (i === index ? { ...column, ...patch } : column)),
  });

  // ---- filter tree fields ----
  const setFacet = (index: number, patch: Partial<ViewFacet>) => onChange({
    facets: facets.map((facet, i) => (i === index ? { ...facet, ...patch } : facet)),
  });

  // ---- KPI cards ----
  const setKpi = (index: number, patch: Partial<ViewKpi>) => onChange({
    kpis: kpis.map((kpi, i) => (i === index ? { ...kpi, ...patch } : kpi)),
  });

  // ---- highlights ----
  const setHighlight = (index: number, patch: Partial<ViewHighlightRule>) => onChange({
    highlights: highlights.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)),
  });

  // ---- row detail ----
  const setDetail = (index: number, patch: Partial<ViewDetailSection>) => onChange({
    detail: detail.map((section, i) => (i === index ? { ...section, ...patch } : section)),
  });
  const changeDetailKind = (index: number, kind: ViewDetailKind) => {
    const previous = detail[index];
    const next: ViewDetailSection = {
      ...(previous.id ? { id: previous.id } : {}),
      title: previous.title || 'Details',
      kind,
      ...(previous.when?.length ? { when: previous.when } : {}),
    };
    if (kind === 'dashboard') next.dashboardFamily = 'POSITION_DETAIL';
    if (kind === 'fields') next.fields = [{ field: fields[0]?.field || 'entity_name' }];
    if (kind === 'compare') next.rows = [{ label: 'Metric', fromField: fields[0]?.field || '', toField: fields[0]?.field || '', format: 'auto', better: 'up' }];
    if (kind === 'related') {
      next.lookup = lookups[0]?.alias || '';
      next.fields = [{ field: 'entity_name' }];
    }
    if (kind === 'peers') {
      next.matchField = fields[0]?.field || '';
      next.fields = [{ field: 'entity_name' }];
    }
    onChange({ detail: detail.map((section, i) => (i === index ? next : section)) });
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

  const columnOptions = fields.length ? fields : [{ field: 'entity_name', label: 'Name' }];
  const plainFieldOptions = (domainCode: string | null | undefined): ViewFieldOption[] => {
    const attrs = attrsOfDomain(domainCode);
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

  return (
    <div className="ev-editor" aria-label="View experience">
      <section className="ev-editor-section">
        <div className="ev-editor-head">
          <h4>Conditional columns</h4>
          <span className="entity-views-hint">A column with conditions shows only when a visible row matches one. Core columns always show.</span>
        </div>
        {view.columns.length === 0 && <p className="entity-views-hint">Add columns first.</p>}
        <div className="ev-editor-list">
          {view.columns.map((column, index) => {
            const label = column.label || fieldLabel(column.field);
            const open = openColumn === index;
            return (
              <div className="ev-editor-card" key={`${column.field}-${column.aggregate || ''}-${index}`}>
                <div className="ev-editor-row">
                  <strong>{label}</strong>
                  <span className="entity-views-hint">{column.when?.length ? `Only when ${conditionSummary(column.when, fieldLabel)}` : 'Always shown'}</span>
                  {column.when?.length ? (
                    <label className="ev-inline-field">
                      <span>Column set</span>
                      <input
                        className="xp-input"
                        value={column.set || ''}
                        placeholder="Derived from condition"
                        aria-label={`Column set for ${label}`}
                        onChange={(event) => setColumn(index, { set: event.target.value.trim() || undefined })}
                      />
                    </label>
                  ) : null}
                  <button type="button" className="btn btn-sm" onClick={() => setOpenColumn(open ? null : index)} aria-expanded={open}>
                    {open ? 'Done' : column.when?.length ? 'Edit conditions' : 'Show only when…'}
                  </button>
                </div>
                {open && (
                  <>
                    <ConditionEditor
                      conditions={column.when || []}
                      fields={columnOptions}
                      ariaLabel={`Conditions for ${label}`}
                      onChange={(next) => setColumn(index, { when: next.length ? next : undefined, ...(next.length ? {} : { set: undefined }) })}
                    />
                    {column.when?.length ? (
                      <button type="button" className="btn btn-sm" onClick={() => { setColumn(index, { when: undefined, set: undefined }); setOpenColumn(null); }}>
                        Always show this column
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="ev-editor-section">
        <div className="ev-editor-head">
          <h4>Filter tree</h4>
          <span className="entity-views-hint">Fields shown in the filter tree beside the view. The tree lists each field’s distinct values and record counts; values can be searched and ticked as a subset. The field action clears every value when all are selected, and resets them all when any is deselected. Filters narrow the visible records and conditional columns; KPI cards stay over every row the view returns for its population filter, across all pages.</span>
        </div>
        {facets.map((facet, index) => (
          <div className="ev-editor-row" key={index}>
            <label className="ev-inline-field">
              <span>Field</span>
              <select className="xp-input" value={facet.field} aria-label={`Filter field ${index + 1}`} onChange={(event) => setFacet(index, { field: event.target.value })}>
                {!columnOptions.some((option) => option.field === facet.field) && <option value={facet.field}>{facet.field}</option>}
                {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
              </select>
            </label>
            <label className="ev-inline-field">
              <span>Label</span>
              <input className="xp-input" value={facet.label || ''} placeholder={fieldLabel(facet.field)} aria-label={`Filter field ${index + 1} label`} onChange={(event) => setFacet(index, { label: event.target.value.trim() || undefined })} />
            </label>
            <button type="button" className="entity-views-col-remove" onClick={() => onChange({ facets: facets.filter((_, i) => i !== index) })} aria-label={`Remove filter field ${index + 1}`} title="Remove">×</button>
          </div>
        ))}
        <button type="button" className="btn btn-sm" disabled={facets.length >= 8} onClick={() => onChange({ facets: [...facets, { field: columnOptions[0].field }] })}>
          + filter field
        </button>
      </section>

      <section className="ev-editor-section">
        <div className="ev-editor-head">
          <h4>KPI cards</h4>
          <span className="entity-views-hint">Figures above the grid, worked out over every row the view returns for its population filter, across all pages. Each card answers right-click.</span>
        </div>
        {kpis.map((kpi, index) => (
          <div className="ev-editor-card" key={index}>
            <div className="ev-editor-row">
              <label className="ev-inline-field">
                <span>Label</span>
                <input className="xp-input" value={kpi.label} placeholder="e.g. Fair value" aria-label={`KPI ${index + 1} label`} onChange={(event) => setKpi(index, { label: event.target.value })} />
              </label>
              <label className="ev-inline-field">
                <span>Field</span>
                <select className="xp-input" value={kpi.field || ''} aria-label={`KPI ${index + 1} field`} onChange={(event) => setKpi(index, { field: event.target.value || undefined, ...(event.target.value ? {} : { weightField: undefined }) })}>
                  <option value="">Records (count)</option>
                  {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                </select>
              </label>
              <label className="ev-inline-field">
                <span>Total</span>
                <select className="xp-input" value={kpi.aggregate} aria-label={`KPI ${index + 1} total`} onChange={(event) => setKpi(index, { aggregate: event.target.value as ViewKpi['aggregate'] })}>
                  {['count', 'count_distinct', 'sum', 'avg', 'weighted_avg', 'min', 'max'].map((aggregate) => <option key={aggregate} value={aggregate}>{aggregate === 'count_distinct' ? 'distinct count' : aggregate.replace('_', ' ')}</option>)}
                </select>
              </label>
              <label className="ev-inline-field">
                <span>Format</span>
                <select className="xp-input" value={kpi.format || 'auto'} aria-label={`KPI ${index + 1} format`} onChange={(event) => setKpi(index, { format: event.target.value === 'auto' ? undefined : event.target.value as ViewKpi['format'] })}>
                  {VIEW_FORMATS.map((format) => <option key={format} value={format}>{FORMAT_LABELS[format]}</option>)}
                </select>
              </label>
              <button type="button" className="entity-views-col-remove" onClick={() => onChange({ kpis: kpis.filter((_, i) => i !== index) })} aria-label={`Remove KPI ${index + 1}`} title="Remove">×</button>
            </div>
            <div className="ev-editor-sub">
              <span className="ev-editor-subtitle">Count only rows where</span>
              <ConditionEditor
                conditions={kpi.where || []}
                fields={columnOptions}
                ariaLabel={`KPI ${index + 1} conditions`}
                onChange={(next) => setKpi(index, { where: next.length ? next : undefined })}
              />
            </div>
          </div>
        ))}
        <button type="button" className="btn btn-sm" disabled={kpis.length >= 12} onClick={() => onChange({ kpis: [...kpis, { label: 'Records', aggregate: 'count' }] })}>
          + KPI card
        </button>
      </section>

      <section className="ev-editor-section">
        <div className="ev-editor-head">
          <h4>Cell highlights</h4>
          <span className="entity-views-hint">Colour a cell, or draw its value as a badge, when its row meets conditions.</span>
        </div>
        {highlights.map((rule, index) => (
          <div className="ev-editor-card" key={index}>
            <div className="ev-editor-row">
              <label className="ev-inline-field">
                <span>Column</span>
                <select className="xp-input" value={rule.field} aria-label={`Highlight ${index + 1} column`} onChange={(event) => setHighlight(index, { field: event.target.value })}>
                  {!columnOptions.some((option) => option.field === rule.field) && <option value={rule.field}>{rule.field}</option>}
                  {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                </select>
              </label>
              <label className="ev-inline-field">
                <span>Tone</span>
                <select className="xp-input" value={rule.tone} aria-label={`Highlight ${index + 1} tone`} onChange={(event) => setHighlight(index, { tone: event.target.value as ViewHighlightRule['tone'] })}>
                  {VIEW_TONES.map((tone) => <option key={tone} value={tone}>{TONE_LABELS[tone]}</option>)}
                </select>
              </label>
              <label className="ev-check">
                <input type="checkbox" checked={Boolean(rule.badge)} onChange={(event) => setHighlight(index, { badge: event.target.checked })} />
                <span>Badge</span>
              </label>
              <button type="button" className="entity-views-col-remove" onClick={() => onChange({ highlights: highlights.filter((_, i) => i !== index) })} aria-label={`Remove highlight ${index + 1}`} title="Remove">×</button>
            </div>
            <div className="ev-editor-sub">
              <span className="ev-editor-subtitle">When</span>
              <ConditionEditor
                conditions={rule.when}
                fields={columnOptions}
                ariaLabel={`Highlight ${index + 1} conditions`}
                onChange={(next) => setHighlight(index, { when: next })}
              />
            </div>
          </div>
        ))}
        <button
          type="button"
          className="btn btn-sm"
          disabled={highlights.length >= 40}
          onClick={() => {
            const field = columnOptions[0]?.field || 'entity_name';
            onChange({ highlights: [...highlights, { field, tone: 'warning', badge: true, when: [{ field, operator: 'equals', value: '' }] }] });
          }}
        >
          + highlight rule
        </button>
      </section>

      <section className="ev-editor-section">
        <div className="ev-editor-head">
          <h4>Row detail</h4>
          <span className="entity-views-hint">Clicking a row opens these sections beside the row. Sections whose conditions match the row are shown, so each record type can have its own drill-down.</span>
        </div>
        {detail.map((section, index) => {
          const lookup = lookups.find((item) => item.alias === section.lookup);
          const relatedOptions = plainFieldOptions(lookup?.domainCode);
          const baseOptions = plainFieldOptions(view.domainCode);
          return (
            <div className="ev-editor-card" key={index}>
              <div className="ev-editor-row">
                <label className="ev-inline-field">
                  <span>Title</span>
                  <input className="xp-input" value={section.title} placeholder="e.g. Terms" aria-label={`Detail section ${index + 1} title`} onChange={(event) => setDetail(index, { title: event.target.value })} />
                </label>
                <label className="ev-inline-field">
                  <span>Kind</span>
                  <select className="xp-input" value={section.kind} aria-label={`Detail section ${index + 1} kind`} onChange={(event) => changeDetailKind(index, event.target.value as ViewDetailKind)}>
                    {VIEW_DETAIL_KINDS.map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
                  </select>
                </label>
                <button type="button" className="entity-views-col-remove" onClick={() => onChange({ detail: detail.filter((_, i) => i !== index) })} aria-label={`Remove detail section ${index + 1}`} title="Remove">×</button>
              </div>
              <div className="ev-editor-sub">
                <span className="ev-editor-subtitle">Applies to rows where</span>
                <ConditionEditor
                  conditions={section.when || []}
                  fields={columnOptions}
                  ariaLabel={`Detail section ${index + 1} conditions`}
                  onChange={(next) => setDetail(index, { when: next.length ? next : undefined })}
                />
              </div>

              {section.kind === 'dashboard' && (
                <div className="ev-editor-sub">
                  <div className="ev-editor-row">
                    <label className="ev-inline-field">
                      <span>Dashboard family</span>
                      <input
                        className="xp-input"
                        value={section.dashboardFamily || ''}
                        placeholder="e.g. POSITION_DETAIL"
                        aria-label={`Detail section ${index + 1} dashboard family`}
                        onChange={(event) => setDetail(index, { dashboardFamily: event.target.value.trim().toUpperCase() || undefined })}
                      />
                    </label>
                    <label className="ev-inline-field">
                      <span>Or dashboard code</span>
                      <input
                        className="xp-input"
                        value={section.dashboardCode || ''}
                        placeholder="Exact dashboard code"
                        aria-label={`Detail section ${index + 1} dashboard code`}
                        onChange={(event) => setDetail(index, { dashboardCode: event.target.value.trim().toUpperCase() || undefined })}
                      />
                    </label>
                    <label className="ev-inline-field">
                      <span>Subject record</span>
                      <select
                        className="xp-input"
                        value={section.subjectLookup || ''}
                        aria-label={`Detail section ${index + 1} subject record`}
                        onChange={(event) => setDetail(index, { subjectLookup: event.target.value || undefined })}
                      >
                        <option value="">This row’s record</option>
                        {lookups.map((item) => <option key={item.alias} value={item.alias}>{item.label || item.alias}</option>)}
                      </select>
                    </label>
                  </div>
                  <span className="entity-views-hint">Dashboards in the family qualify from the subject record’s facts at your dates; the lowest priority wins, with an unconditional dashboard as the fallback.</span>
                </div>
              )}

              {(section.kind === 'fields' || section.kind === 'related' || section.kind === 'peers') && (
                <div className="ev-editor-sub">
                  <span className="ev-editor-subtitle">
                    {section.kind === 'fields' ? 'Fields' : section.kind === 'related' ? 'Columns of the related records' : 'Columns of the other records'}
                  </span>
                  {(section.fields || []).map((field, fieldIndex) => {
                    const options = section.kind === 'fields' ? columnOptions : section.kind === 'related' ? relatedOptions : baseOptions;
                    return (
                      <div className="ev-editor-row" key={fieldIndex}>
                        <label className="ev-inline-field">
                          <span>Field</span>
                          <select
                            className="xp-input"
                            value={field.field}
                            aria-label={`Detail section ${index + 1} field ${fieldIndex + 1}`}
                            onChange={(event) => setDetailField(index, fieldIndex, { field: event.target.value })}
                          >
                            {!options.some((option) => option.field === field.field) && <option value={field.field}>{field.field}</option>}
                            {options.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                          </select>
                        </label>
                        <label className="ev-inline-field">
                          <span>Label</span>
                          <input className="xp-input" value={field.label || ''} placeholder="Optional" aria-label={`Detail section ${index + 1} field ${fieldIndex + 1} label`} onChange={(event) => setDetailField(index, fieldIndex, { label: event.target.value.trim() || undefined })} />
                        </label>
                        <label className="ev-inline-field">
                          <span>Format</span>
                          <select className="xp-input" value={field.format || 'auto'} aria-label={`Detail section ${index + 1} field ${fieldIndex + 1} format`} onChange={(event) => setDetailField(index, fieldIndex, { format: event.target.value === 'auto' ? undefined : event.target.value as ViewDetailField['format'] })}>
                            {VIEW_FORMATS.map((format) => <option key={format} value={format}>{FORMAT_LABELS[format]}</option>)}
                          </select>
                        </label>
                        <button type="button" className="entity-views-col-remove" onClick={() => setDetail(index, { fields: (section.fields || []).filter((_, i) => i !== fieldIndex) })} aria-label={`Remove field ${fieldIndex + 1}`} title="Remove">×</button>
                      </div>
                    );
                  })}
                  <button type="button" className="btn btn-sm" onClick={() => setDetail(index, { fields: [...(section.fields || []), { field: section.kind === 'fields' ? columnOptions[0].field : 'entity_name' }] })}>
                    + field
                  </button>
                </div>
              )}

              {section.kind === 'compare' && (
                <div className="ev-editor-sub">
                  <span className="ev-editor-subtitle">Comparisons</span>
                  {(section.rows || []).map((row, rowIndex) => (
                    <div className="ev-editor-card" key={rowIndex}>
                      <div className="ev-editor-row">
                        <label className="ev-inline-field">
                          <span>Metric</span>
                          <input className="xp-input" value={row.label} aria-label={`Comparison ${rowIndex + 1} label`} onChange={(event) => setCompareRow(index, rowIndex, { label: event.target.value })} />
                        </label>
                        <label className="ev-inline-field">
                          <span>From</span>
                          <select className="xp-input" value={row.fromField} aria-label={`Comparison ${rowIndex + 1} from field`} onChange={(event) => setCompareRow(index, rowIndex, { fromField: event.target.value })}>
                            {!columnOptions.some((option) => option.field === row.fromField) && row.fromField && <option value={row.fromField}>{row.fromField}</option>}
                            {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                          </select>
                        </label>
                        <label className="ev-inline-field">
                          <span>To</span>
                          <select className="xp-input" value={row.toField} aria-label={`Comparison ${rowIndex + 1} to field`} onChange={(event) => setCompareRow(index, rowIndex, { toField: event.target.value })}>
                            {!columnOptions.some((option) => option.field === row.toField) && row.toField && <option value={row.toField}>{row.toField}</option>}
                            {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                          </select>
                        </label>
                        <label className="ev-inline-field">
                          <span>Format</span>
                          <select className="xp-input" value={row.format || 'auto'} aria-label={`Comparison ${rowIndex + 1} format`} onChange={(event) => setCompareRow(index, rowIndex, { format: event.target.value === 'auto' ? undefined : event.target.value as ViewCompareRow['format'] })}>
                            {VIEW_FORMATS.map((format) => <option key={format} value={format}>{FORMAT_LABELS[format]}</option>)}
                          </select>
                        </label>
                        <label className="ev-inline-field">
                          <span>Good when</span>
                          <select className="xp-input" value={row.better || 'up'} aria-label={`Comparison ${rowIndex + 1} good direction`} onChange={(event) => setCompareRow(index, rowIndex, { better: event.target.value as ViewCompareRow['better'] })}>
                            <option value="up">Higher</option>
                            <option value="down">Lower</option>
                            <option value="none">Not coloured</option>
                          </select>
                        </label>
                        <button type="button" className="entity-views-col-remove" onClick={() => setDetail(index, { rows: (section.rows || []).filter((_, i) => i !== rowIndex) })} aria-label={`Remove comparison ${rowIndex + 1}`} title="Remove">×</button>
                      </div>
                    </div>
                  ))}
                  <button type="button" className="btn btn-sm" onClick={() => setDetail(index, { rows: [...(section.rows || []), { label: 'Metric', fromField: columnOptions[0].field, toField: columnOptions[0].field, format: 'auto', better: 'up' }] })}>
                    + comparison
                  </button>
                </div>
              )}

              {section.kind === 'related' && (
                <div className="ev-editor-sub">
                  <label className="ev-inline-field">
                    <span>Related entity (lookup)</span>
                    <select className="xp-input" value={section.lookup || ''} aria-label={`Detail section ${index + 1} related entity`} onChange={(event) => setDetail(index, { lookup: event.target.value })}>
                      {lookups.length === 0 && <option value="">Add a related entity in the columns first</option>}
                      {lookups.map((item) => <option key={item.alias} value={item.alias}>{item.label || item.alias} ({item.alias})</option>)}
                    </select>
                  </label>
                </div>
              )}

              {section.kind === 'peers' && (
                <div className="ev-editor-sub">
                  <label className="ev-inline-field">
                    <span>Shares the value of</span>
                    <select className="xp-input" value={section.matchField || ''} aria-label={`Detail section ${index + 1} shared field`} onChange={(event) => setDetail(index, { matchField: event.target.value })}>
                      {!columnOptions.some((option) => option.field === section.matchField) && section.matchField && <option value={section.matchField}>{section.matchField}</option>}
                      {columnOptions.map((option) => <option key={option.field} value={option.field}>{option.label}</option>)}
                    </select>
                  </label>
                </div>
              )}

              {section.kind === 'compare' && (
                <div className="ev-editor-row">
                  <label className="ev-inline-field">
                    <span>From heading</span>
                    <input className="xp-input" value={section.fromLabel || ''} placeholder="Before" aria-label={`Detail section ${index + 1} from heading`} onChange={(event) => setDetail(index, { fromLabel: event.target.value.trim() || undefined })} />
                  </label>
                  <label className="ev-inline-field">
                    <span>To heading</span>
                    <input className="xp-input" value={section.toLabel || ''} placeholder="After" aria-label={`Detail section ${index + 1} to heading`} onChange={(event) => setDetail(index, { toLabel: event.target.value.trim() || undefined })} />
                  </label>
                </div>
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="btn btn-sm"
          disabled={detail.length >= 4}
          onClick={() => onChange({ detail: [...detail, { title: 'Details', kind: 'fields', fields: [{ field: columnOptions[0].field }] }] })}
        >
          + detail section
        </button>
      </section>
    </div>
  );
}
