'use client';

import Link from 'next/link';
import { Fragment, useState } from 'react';
import type { DocumentAnalysisView } from '@tapestrai/graphql/src/lib/document-analysis-store';
import {
  NUMERIC_TYPES, STATUS_WORDS, fieldWords,
  type Basket, type Citation, type ExtractedField, type FieldStatus, type FieldValue, type FrameworkField, type ScheduleStep,
} from '@tapestrai/graphql/src/lib/document-analysis';
import { Derived } from '@/components/detail/DerivedValue';
import { graphqlMutation } from '@/lib/graphql';
import { fieldDerivation, fromOther } from './analysis-shared';

const CORRECT = `mutation($fieldId: ID!, $status: String!, $value: JSON, $note: String) {
  correctDocumentField(fieldId: $fieldId, status: $status, value: $value, note: $note) { success errors { message } }
}`;

const STATUSES: FieldStatus[] = ['FOUND', 'ABSENT', 'NOT_ADDRESSED', 'UNCLEAR'];
const TEST_TYPES: Array<[NonNullable<Basket['testType']>, string]> = [
  ['GREATER_OF', 'Greater of'], ['LESSER_OF', 'Lesser of'], ['FIXED', 'Fixed'], ['GROWER', 'Grower'], ['RATIO', 'Ratio-based'], ['UNLIMITED', 'Unlimited'],
];
const UNITS: Record<string, string> = { usd: 'dollars', bps: 'basis points', pct: 'percent', multiple: 'times', months: 'months', days: 'days', number: '' };

interface BasketDraft { fixedUsd: string; growerPctEbitda: string; testType: string; leverageCondition: string; reclassificationAllowed: string }
type Editor = string | string[] | BasketDraft | Array<{ period: string; value: string }>;

interface Draft {
  fieldCode: string;
  fieldId: string;
  status: FieldStatus;
  value: Editor;
  note: string;
}

/** Where a quote is: "Page 84 · § 7.06(f)". */
const place = (citation: Citation) => [citation.page ? `Page ${citation.page}` : null, citation.section ? `§ ${citation.section}` : null].filter(Boolean).join(' · ');

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));

function toEditor(value: FieldValue, field: FrameworkField): Editor {
  if (field.type === 'list') return Array.isArray(value) ? (value as unknown[]).map(String) : [];
  if (field.type === 'basket') {
    const basket = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Partial<Basket>;
    return {
      fixedUsd: text(basket.fixedUsd), growerPctEbitda: text(basket.growerPctEbitda), testType: text(basket.testType),
      leverageCondition: text(basket.leverageCondition), reclassificationAllowed: basket.reclassificationAllowed === null || basket.reclassificationAllowed === undefined ? '' : String(basket.reclassificationAllowed),
    };
  }
  if (field.type === 'schedule') return Array.isArray(value) ? (value as ScheduleStep[]).map((step) => ({ period: text(step.period), value: text(step.value) })) : [];
  return text(value);
}

/** The editor's value as the field's type stores it, or a sentence on what is wrong. */
function fromEditor(editor: Editor, field: FrameworkField): { value: FieldValue } | { problem: string } {
  const number = (raw: string, label: string): number | null | string => {
    if (raw.trim() === '') return null;
    const value = Number(raw.replace(/[$,%x]/g, ''));
    return Number.isFinite(value) ? value : `Enter a number for ${label}.`;
  };
  if (field.type === 'list') return { value: editor as string[] };
  if (field.type === 'basket') {
    const draft = editor as BasketDraft;
    const fixedUsd = number(draft.fixedUsd, 'the fixed amount');
    const growerPctEbitda = number(draft.growerPctEbitda, 'the share of EBITDA');
    const leverageCondition = number(draft.leverageCondition, 'the leverage condition');
    for (const item of [fixedUsd, growerPctEbitda, leverageCondition]) if (typeof item === 'string') return { problem: item };
    return {
      value: {
        fixedUsd: fixedUsd as number | null, growerPctEbitda: growerPctEbitda as number | null, testType: (draft.testType || null) as Basket['testType'],
        leverageCondition: leverageCondition as number | null, reclassificationAllowed: draft.reclassificationAllowed === '' ? null : draft.reclassificationAllowed === 'true',
      },
    };
  }
  if (field.type === 'schedule') {
    const steps: ScheduleStep[] = [];
    for (const row of editor as Array<{ period: string; value: string }>) {
      if (!row.period.trim() && !row.value.trim()) continue;
      const value = number(row.value, row.period || 'a step');
      if (typeof value === 'string') return { problem: value };
      if (value === null || !row.period.trim()) return { problem: 'Give every step a period and a value.' };
      steps.push({ period: row.period.trim(), value });
    }
    return { value: steps };
  }
  const raw = editor as string;
  if (field.type === 'boolean') return raw === '' ? { problem: 'Choose Yes or No.' } : { value: raw === 'true' };
  if (NUMERIC_TYPES.has(field.type)) {
    const value = number(raw, field.label);
    if (typeof value === 'string') return { problem: value };
    return value === null ? { problem: `Enter ${field.label}.` } : { value };
  }
  return raw.trim() ? { value: raw.trim() } : { problem: `Enter ${field.label}.` };
}

function ValueEditor({ field, value, onChange }: { field: FrameworkField; value: Editor; onChange: (next: Editor) => void }) {
  if (field.type === 'enum') {
    return (
      <select className="text-input" value={value as string} aria-label={`${field.label} value`} onChange={(event) => onChange(event.target.value)}>
        <option value="">Choose…</option>
        {(field.options ?? []).map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}
      </select>
    );
  }
  if (field.type === 'boolean') {
    return (
      <select className="text-input" value={value as string} aria-label={`${field.label} value`} onChange={(event) => onChange(event.target.value)}>
        <option value="">Choose…</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    );
  }
  if (field.type === 'date') {
    return <input className="text-input" type="date" value={value as string} aria-label={`${field.label} value`} onChange={(event) => onChange(event.target.value)} />;
  }
  if (NUMERIC_TYPES.has(field.type)) {
    return (
      <span className="da-an-inline">
        <input className="text-input da-an-num" type="number" step="any" value={value as string} aria-label={`${field.label} value`} onChange={(event) => onChange(event.target.value)} />
        {UNITS[field.type] && <span className="dw-meta">{UNITS[field.type]}</span>}
      </span>
    );
  }
  if (field.type === 'list') {
    const chosen = value as string[];
    return (
      <span className="da-an-checks" role="group" aria-label={`${field.label} value`}>
        {(field.options ?? []).map((option) => (
          <label key={option.code}>
            <input type="checkbox" checked={chosen.includes(option.code)}
              onChange={(event) => onChange(event.target.checked ? [...chosen, option.code] : chosen.filter((code) => code !== option.code))} />
            {option.label}
          </label>
        ))}
      </span>
    );
  }
  if (field.type === 'basket') {
    const basket = value as BasketDraft;
    const set = (patch: Partial<BasketDraft>) => onChange({ ...basket, ...patch });
    return (
      <span className="da-an-basket">
        <label>Fixed amount (dollars)<input className="text-input da-an-num" type="number" step="any" value={basket.fixedUsd} onChange={(event) => set({ fixedUsd: event.target.value })} /></label>
        <label>Share of EBITDA (%)<input className="text-input da-an-num" type="number" step="any" value={basket.growerPctEbitda} onChange={(event) => set({ growerPctEbitda: event.target.value })} /></label>
        <label>How they combine
          <select className="text-input" value={basket.testType} onChange={(event) => set({ testType: event.target.value })}>
            <option value="">Not stated</option>
            {TEST_TYPES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>
        </label>
        <label>At or below leverage (x)<input className="text-input da-an-num" type="number" step="any" value={basket.leverageCondition} onChange={(event) => set({ leverageCondition: event.target.value })} /></label>
        <label>Reclassification
          <select className="text-input" value={basket.reclassificationAllowed} onChange={(event) => set({ reclassificationAllowed: event.target.value })}>
            <option value="">Not stated</option>
            <option value="true">Allowed</option>
            <option value="false">Not allowed</option>
          </select>
        </label>
      </span>
    );
  }
  if (field.type === 'schedule') {
    const steps = value as Array<{ period: string; value: string }>;
    const set = (index: number, patch: Partial<{ period: string; value: string }>) => onChange(steps.map((step, at) => (at === index ? { ...step, ...patch } : step)));
    return (
      <span className="da-an-schedule">
        {steps.length === 0 && <span className="dw-meta">No steps yet.</span>}
        {steps.map((step, index) => (
          <span key={index} className="da-an-inline">
            <input className="text-input" value={step.period} placeholder="Period, e.g. Year 1" aria-label={`Step ${index + 1} period`} onChange={(event) => set(index, { period: event.target.value })} />
            <input className="text-input da-an-num" type="number" step="any" value={step.value} aria-label={`Step ${index + 1} value`} onChange={(event) => set(index, { value: event.target.value })} />
            <button type="button" className="btn btn-sm" onClick={() => onChange(steps.filter((_, at) => at !== index))}>Remove</button>
          </span>
        ))}
        <button type="button" className="btn btn-sm" onClick={() => onChange([...steps, { period: '', value: '' }])}>Add a step</button>
      </span>
    );
  }
  return <textarea className="text-input" rows={2} value={value as string} aria-label={`${field.label} value`} onChange={(event) => onChange(event.target.value)} />;
}

export function TermsTab({ view, loading, error, reload, onOpenPassage }: {
  view: DocumentAnalysisView | null;
  loading: boolean;
  error: string;
  reload: () => unknown;
  /** Opens the passage at this place on the Sections and passages tab. */
  onOpenPassage: (charStart: number) => void;
}) {
  const [domain, setDomain] = useState('ALL');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');

  if (!view) {
    return (
      <div>
        {error && <div role="alert" className="dw-alert">{error}</div>}
        <div className="dw-empty">{loading || !error ? 'Reading the analysis…' : 'The analysis could not be read.'}</div>
      </div>
    );
  }
  const framework = view.framework;
  if (!framework) return <div className="dw-empty">No framework is published for this type of document, so there are no terms to read.</div>;
  const own = new Map(view.own.map((field) => [field.fieldCode, field]));
  const nothingRead = Object.keys(view.fields).length === 0;
  const domains = framework.definition.domains;
  const shownDomains = domain === 'ALL' ? domains : domains.filter((item) => item.code === domain);

  const open = (field: FrameworkField, mine: ExtractedField) => {
    setProblem('');
    setNotice('');
    setDraft({ fieldCode: field.code, fieldId: mine.id as string, status: mine.status, value: toEditor(mine.value, field), note: mine.note || '' });
  };

  const save = async (field: FrameworkField) => {
    if (!draft) return;
    let value: FieldValue = null;
    if (draft.status === 'FOUND') {
      const result = fromEditor(draft.value, field);
      if ('problem' in result) {
        setProblem(result.problem);
        return;
      }
      value = result.value;
    }
    setSaving(true);
    const { data, error: failed } = await graphqlMutation<{ correctDocumentField: { success: boolean; errors: Array<{ message: string }> } }>(CORRECT, {
      fieldId: draft.fieldId, status: draft.status, value, note: draft.note.trim() || null,
    });
    setSaving(false);
    const message = failed?.message || data?.correctDocumentField.errors[0]?.message || '';
    setProblem(message);
    if (message) return;
    setNotice(`${field.label} corrected. The scorecard is worked out again from it.`);
    setDraft(null);
    await reload();
  };

  return (
    <div className="da-an">
      {error && <div role="alert" className="dw-alert">{error}</div>}
      {notice && <div role="status" className="dw-notice">{notice}</div>}

      <div className="dw-toolbar">
        <span className="dw-meta">Domain</span>
        <div className="dw-seg" role="group" aria-label="Domain">
          <button type="button" className={domain === 'ALL' ? 'on' : ''} aria-pressed={domain === 'ALL'} onClick={() => setDomain('ALL')}>All</button>
          {domains.map((item) => (
            <button key={item.code} type="button" className={domain === item.code ? 'on' : ''} aria-pressed={domain === item.code} title={item.description} onClick={() => setDomain(item.code)}>
              {item.label}
            </button>
          ))}
        </div>
        <span className="dw-meta">{view.basis.label}. Right-click a value for its quote, page and section.</span>
      </div>

      {nothingRead ? (
        <div className="dw-empty">Nothing has been read from this document yet. Analyze it on the Scorecard tab.</div>
      ) : (
        <table className="dw-table">
          <thead>
            <tr><th>Field</th><th>Value</th><th>Status</th><th>Where</th><th>Verified</th><th>From</th><th aria-label="Correct" /></tr>
          </thead>
          <tbody>
            {shownDomains.map((group) => {
              const fields = framework.definition.fields.filter((field) => field.domain === group.code);
              return (
                <Fragment key={group.code}>
                  {domain === 'ALL' && (
                    <tr className="da-an-group"><td colSpan={7}>{group.label} <span className="dw-meta">{fields.length} fields</span></td></tr>
                  )}
                  {fields.map((field) => {
                    const read = view.fields[field.code];
                    const mine = own.get(field.code);
                    const other = fromOther(view, read) ? read : null;
                    const citation = read?.citations?.[0];
                    const how = () => fieldDerivation(view, field, read);
                    const editing = draft?.fieldCode === field.code;
                    return (
                      <Fragment key={field.code}>
                        <tr>
                          <td>{field.label}</td>
                          <td>
                            <Derived name={field.label} how={how}>{fieldWords(read, field)}</Derived>
                            {read?.source === 'PERSON' && <> <span className="da-an-badge exact" title="A reviewer corrected the reading">Corrected</span></>}
                          </td>
                          <td className="dw-nowrap"><Derived name={`${field.label} status`} how={how}>{read ? STATUS_WORDS[read.status] ?? read.status : 'Not read'}</Derived></td>
                          <td>
                            {citation && (citation.page || citation.section) ? (
                              <Derived name={`${field.label} source`} how={how}>
                                {citation.charStart === null || citation.charStart === undefined
                                  ? place(citation)
                                  : other ? (
                                    <Link href={`/documents/${other.documentId}?at=${citation.charStart}`} className="dw-linkbtn" title={`Open the passage in ${other.documentTitle}`}>{place(citation)}</Link>
                                  ) : (
                                    <button type="button" className="dw-linkbtn" title="Open the passage" onClick={() => onOpenPassage(citation.charStart as number)}>{place(citation)}</button>
                                  )}
                              </Derived>
                            ) : <span className="dw-meta">–</span>}
                          </td>
                          <td className="dw-nowrap">
                            {citation ? <Derived name={`${field.label} verified`} how={how}>{citation.verified ? 'Verified' : 'Not verified'}</Derived> : <span className="dw-meta">–</span>}
                          </td>
                          <td>
                            {other ? (
                              <Derived name={`${field.label} from`} how={how}>
                                Set by <Link href={`/documents/${other.documentId}?tab=terms`} className="crumb-link">{other.documentTitle}</Link>; correct it there.
                              </Derived>
                            ) : <span className="dw-meta">This document</span>}
                          </td>
                          <td className="dw-nowrap">
                            {mine?.id && !editing && <button type="button" className="btn btn-sm" onClick={() => open(field, mine)}>Correct</button>}
                          </td>
                        </tr>
                        {editing && draft && (
                          <tr className="da-an-edit">
                            <td colSpan={7}>
                              <form className="da-an-form" onSubmit={(event) => { event.preventDefault(); void save(field); }}>
                                <label>Status
                                  <select className="text-input" value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as FieldStatus })}>
                                    {STATUSES.map((status) => <option key={status} value={status}>{STATUS_WORDS[status]}</option>)}
                                  </select>
                                </label>
                                {draft.status === 'FOUND' && (
                                  <label>Value
                                    <ValueEditor field={field} value={draft.value} onChange={(value) => setDraft({ ...draft, value })} />
                                  </label>
                                )}
                                <label className="da-an-wide">Note
                                  <input className="text-input" value={draft.note} placeholder="Why it is corrected, or where the words are" onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
                                </label>
                                <span className="da-an-inline">
                                  <button type="submit" className="btn btn-sm btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save correction'}</button>
                                  <button type="button" className="btn btn-sm" onClick={() => { setDraft(null); setProblem(''); }}>Cancel</button>
                                </span>
                                {problem && <span role="alert" className="dw-danger da-an-wide">{problem}</span>}
                                {other && <span className="dw-meta da-an-wide">This corrects this document&apos;s own reading ({STATUS_WORDS[mine?.status ?? ''] ?? 'not read'}). The value shown is set by {other.documentTitle}.</span>}
                                <span className="dw-meta da-an-wide">{field.guidance}</span>
                              </form>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
