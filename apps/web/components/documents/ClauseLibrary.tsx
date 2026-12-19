'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { cleanFramework } from '@tapestrai/graphql/src/lib/document-analysis/framework';
import type { FrameworkDefinition } from '@tapestrai/graphql/src/lib/document-analysis/types';
import { Derived } from '@/components/detail/DerivedValue';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { shortDate } from './shared';

/**
 * The clause library of a document type on Document types and templates: reference clauses the
 * Negotiation tab offers as precedents. Public filings are shared with every client (seeded, changed
 * by tenant admins); a client adds its own model clauses. The open clause is in the URL (?clause=).
 */

const LIBRARY_QUERY = `
  query($typeId: ID!, $knowledgeDate: DateTime) {
    clauseLibrary(typeId: $typeId, knowledgeDate: $knowledgeDate)
    documentAnalysisConfig(typeId: $typeId, knowledgeDate: $knowledgeDate)
  }
`;
const SAVE = 'mutation($input: SaveClauseLibraryEntryInput!) { saveClauseLibraryEntry(input: $input) { clause errors { message } } }';
const RETIRE = 'mutation($id: ID!) { retireClauseLibraryEntry(id: $id) { success errors { message } } }';

interface Clause {
  id: string;
  clientId: string | null;
  shared: boolean;
  typeId: string;
  criterion: string;
  tier: string;
  title: string;
  text: string;
  fields: Record<string, unknown>;
  sourceKind: 'PUBLIC_FILING' | 'MODEL_CLAUSE' | string;
  sourceName: string | null;
  sourceUrl: string | null;
  sourceDate: string | null;
  section: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string | null;
  retiredAt: string | null;
}

interface ClauseForm {
  id: string | null;
  criterion: string;
  tier: string;
  title: string;
  text: string;
  fields: string;
  sourceKind: string;
  sourceName: string;
  sourceUrl: string;
  sourceDate: string;
  section: string;
  notes: string;
  shared: boolean;
}

type Errors = Array<{ message: string }>;

const TIERS = ['STRONG', 'MARKET', 'WEAK'] as const;
const TIER_WORDS: Record<string, string> = { STRONG: 'Strong', MARKET: 'Market', WEAK: 'Weak', ABSENT: 'Absent' };
const KIND_WORDS: Record<string, string> = { PUBLIC_FILING: 'Public filing', MODEL_CLAUSE: 'Model clause' };
type SourceFilter = 'ALL' | 'PUBLIC_FILING' | 'MODEL_CLAUSE';

function blankForm(criterion: string): ClauseForm {
  return {
    id: null, criterion, tier: 'STRONG', title: '', text: '', fields: '{}', sourceKind: 'MODEL_CLAUSE',
    sourceName: '', sourceUrl: '', sourceDate: '', section: '', notes: '', shared: false,
  };
}

function formOf(clause: Clause): ClauseForm {
  return {
    id: clause.id, criterion: clause.criterion, tier: clause.tier, title: clause.title, text: clause.text,
    fields: JSON.stringify(clause.fields ?? {}, null, 2), sourceKind: clause.sourceKind, sourceName: clause.sourceName ?? '',
    sourceUrl: clause.sourceUrl ?? '', sourceDate: clause.sourceDate ? clause.sourceDate.slice(0, 10) : '', section: clause.section ?? '',
    notes: clause.notes ?? '', shared: clause.shared,
  };
}

/** The fields JSON as an object, or why it is not one; field codes the framework does not have are named. */
function readFields(text: string, framework: FrameworkDefinition | null, criterion: string): { value: Record<string, unknown> | null; problem: string; warning: string } {
  let value: unknown;
  try {
    value = text.trim() === '' ? {} : JSON.parse(text);
  } catch (error) {
    return { value: null, problem: `Fields are not valid JSON: ${error instanceof Error ? error.message : 'they do not parse'}.`, warning: '' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { value: null, problem: 'Fields must be a JSON object of field codes and values, e.g. { "serta_blocker": "ALL_LENDERS_FULL" }.', warning: '' };
  const object = value as Record<string, unknown>;
  if (!framework) return { value: object, problem: '', warning: '' };
  const known = new Set(framework.fields.map((field) => field.code));
  const unknown = Object.keys(object).filter((code) => !known.has(code));
  if (unknown.length) return { value: null, problem: `The framework has no field ${unknown.join(', ')}.`, warning: '' };
  const reads = framework.criteria.find((item) => item.code === criterion)?.fields ?? [];
  const outside = Object.keys(object).filter((code) => !reads.includes(code));
  return { value: object, problem: '', warning: outside.length ? `The criterion does not read ${outside.join(', ')}, so those are not used when the clause is weighed against an agreement.` : '' };
}

function fieldValueWords(value: unknown): string {
  if (value === null || value === undefined) return '–';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function ClauseFormView({ form, framework, working, onChange, onSave, onCancel }: {
  form: ClauseForm;
  framework: FrameworkDefinition | null;
  working: boolean;
  onChange: (patch: Partial<ClauseForm>) => void;
  onSave: (fields: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const criteria = framework?.criteria ?? [];
  const criterion = criteria.find((item) => item.code === form.criterion);
  const fields = readFields(form.fields, framework, form.criterion);
  const ready = Boolean(form.criterion && form.tier && form.title.trim() && form.text.trim() && fields.value);
  return (
    <form className="da-an-form" onSubmit={(event) => { event.preventDefault(); if (fields.value) onSave(fields.value); }}>
      <b className="da-an-wide">{form.id ? 'Change this clause' : 'Add a model clause'}</b>
      <label>Criterion
        <select className="text-input" value={form.criterion} onChange={(event) => onChange({ criterion: event.target.value })}>
          {!criterion && <option value="">Choose a criterion…</option>}
          {criteria.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
        </select>
      </label>
      <label>Tier
        <select className="text-input" value={form.tier} onChange={(event) => onChange({ tier: event.target.value })}>
          {TIERS.map((tier) => <option key={tier} value={tier}>{TIER_WORDS[tier]}{criterion?.tiers.find((item) => item.tier === tier)?.label ? `: ${criterion.tiers.find((item) => item.tier === tier)!.label}` : ''}</option>)}
        </select>
      </label>
      <label className="da-an-wide">Title<input className="text-input" value={form.title} onChange={(event) => onChange({ title: event.target.value })} /></label>
      <label className="da-an-wide">Text
        <textarea className="text-input da-cl-text" rows={6} value={form.text} onChange={(event) => onChange({ text: event.target.value })} />
      </label>
      <label className="da-an-wide">Fields (JSON object of the framework&apos;s field codes and the values the clause sets)
        <textarea className="text-input da-cfg-json" rows={4} spellCheck={false} value={form.fields} onChange={(event) => onChange({ fields: event.target.value })} />
        {criterion && <span className="dw-meta">{criterion.label} reads: {criterion.fields.join(', ')}</span>}
      </label>
      {fields.problem && <span role="alert" className="dw-danger da-an-wide">{fields.problem}</span>}
      {fields.warning && <span className="dw-meta da-an-wide">{fields.warning}</span>}
      <label>Source kind
        <select className="text-input" value={form.sourceKind} onChange={(event) => onChange({ sourceKind: event.target.value })}>
          <option value="MODEL_CLAUSE">Model clause</option>
          <option value="PUBLIC_FILING">Public filing</option>
        </select>
      </label>
      <label>Source name<input className="text-input" value={form.sourceName} placeholder="e.g. House form, 2026" onChange={(event) => onChange({ sourceName: event.target.value })} /></label>
      <label>Source URL<input className="text-input" type="url" value={form.sourceUrl} onChange={(event) => onChange({ sourceUrl: event.target.value })} /></label>
      <label>Source date<input className="text-input" type="date" value={form.sourceDate} onChange={(event) => onChange({ sourceDate: event.target.value })} /></label>
      <label>Section<input className="text-input" value={form.section} placeholder="e.g. 9.02(b)" onChange={(event) => onChange({ section: event.target.value })} /></label>
      <label className="da-an-wide">Notes<input className="text-input" value={form.notes} onChange={(event) => onChange({ notes: event.target.value })} /></label>
      {!form.id && (
        <label className="da-an-inline da-an-wide">
          <input type="checkbox" checked={form.shared} onChange={(event) => onChange({ shared: event.target.checked })} />
          Shared with every client (tenant admins)
        </label>
      )}
      <span className="da-an-inline da-an-wide">
        <button type="submit" className="btn btn-primary" disabled={working || !ready}>{working ? 'Saving…' : 'Save'}</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </span>
    </form>
  );
}

export function ClauseLibrary({ typeId }: { typeId: string }) {
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const search = useSearchParams();
  const pathname = usePathname();
  const openId = search?.get('clause') || '';
  const setOpenId = useCallback((id: string) => {
    const query = new URLSearchParams(search?.toString() || '');
    if (id) query.set('clause', id);
    else query.delete('clause');
    const text = query.toString();
    window.history.replaceState(null, '', text ? `${pathname}?${text}` : pathname);
  }, [search, pathname]);

  const [clauses, setClauses] = useState<Clause[] | null>(null);
  const [framework, setFramework] = useState<FrameworkDefinition | null>(null);
  const [criterionFilter, setCriterionFilter] = useState('ALL');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('ALL');
  const [adding, setAdding] = useState<ClauseForm | null>(null);
  const [editing, setEditing] = useState<ClauseForm | null>(null);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    const response = await graphqlQuery<{ clauseLibrary: Clause[] | null; documentAnalysisConfig: { framework: { definition: FrameworkDefinition } | null } | null }, { typeId: string; knowledgeDate: string | null }>(
      LIBRARY_QUERY, { typeId, knowledgeDate: knowledgeDate || null }, 'network-only',
    );
    if (response.aborted) return;
    if (response.error) {
      setMessage(response.error.message);
      setClauses([]);
      return;
    }
    setClauses(response.data?.clauseLibrary ?? []);
    const definition = response.data?.documentAnalysisConfig?.framework?.definition;
    setFramework(definition ? cleanFramework(definition) : null);
  }, [typeId, knowledgeDate]);

  useEffect(() => {
    setClauses(null);
    void load();
  }, [load]);

  const labelOf = useMemo(() => new Map((framework?.criteria ?? []).map((item) => [item.code, item.label])), [framework]);
  const fieldLabel = useMemo(() => new Map((framework?.fields ?? []).map((item) => [item.code, item.label])), [framework]);
  const tierLabel = (criterion: string, tier: string) => framework?.criteria.find((item) => item.code === criterion)?.tiers.find((item) => item.tier === tier)?.label ?? '';

  const shown = useMemo(() => (clauses ?? [])
    .filter((clause) => criterionFilter === 'ALL' || clause.criterion === criterionFilter)
    .filter((clause) => sourceFilter === 'ALL' || clause.sourceKind === sourceFilter)
    .sort((a, b) => {
      const order = (code: string) => {
        const at = framework?.criteria.findIndex((item) => item.code === code) ?? -1;
        return at < 0 ? 999 : at;
      };
      return order(a.criterion) - order(b.criterion) || TIERS.indexOf(a.tier as typeof TIERS[number]) - TIERS.indexOf(b.tier as typeof TIERS[number]) || a.title.localeCompare(b.title);
    }), [clauses, criterionFilter, sourceFilter, framework]);

  const settle = (error: { message?: string } | undefined, errors: Errors | undefined, done: string) => {
    const problems = [error?.message, ...(errors ?? []).map((item) => item.message)].filter(Boolean) as string[];
    setMessage(problems.join(' '));
    setNotice(problems.length ? '' : done);
    return problems.length === 0;
  };

  const save = async (form: ClauseForm, fields: Record<string, unknown>) => {
    setWorking(true);
    const { data, error } = await graphqlMutation<{ saveClauseLibraryEntry: { clause: Clause | null; errors: Errors } }>(SAVE, {
      input: {
        id: form.id, typeId, shared: form.shared, criterion: form.criterion, tier: form.tier, title: form.title.trim(), text: form.text.trim(), fields,
        sourceKind: form.sourceKind, sourceName: form.sourceName.trim() || null, sourceUrl: form.sourceUrl.trim() || null, sourceDate: form.sourceDate || null,
        section: form.section.trim() || null, notes: form.notes.trim() || null,
      },
    });
    setWorking(false);
    const result = data?.saveClauseLibraryEntry;
    if (settle(error, result?.errors, form.id ? 'Clause saved.' : 'Added to the clause library.')) {
      setAdding(null);
      setEditing(null);
      if (result?.clause) setOpenId(result.clause.id);
      await load();
    }
  };

  const retire = async (clause: Clause) => {
    if (!window.confirm(`Retire "${clause.title}"? It is no longer offered as a precedent; it stays readable at earlier Known dates.`)) return;
    setWorking(true);
    const { data, error } = await graphqlMutation<{ retireClauseLibraryEntry: { success: boolean; errors: Errors } }>(RETIRE, { id: clause.id });
    setWorking(false);
    if (settle(error, data?.retireClauseLibraryEntry.errors, `"${clause.title}" was retired.`)) {
      if (openId === clause.id) setOpenId('');
      await load();
    }
  };

  if (!clauses) return <p className="dw-empty">Loading the clause library…</p>;

  const counts = {
    public: shown.filter((clause) => clause.sourceKind === 'PUBLIC_FILING').length,
    model: shown.filter((clause) => clause.sourceKind !== 'PUBLIC_FILING').length,
    shared: shown.filter((clause) => clause.shared).length,
  };

  return (
    <div className="da-cfg">
      {message && <div role="alert" className="dw-alert">{message}</div>}
      {notice && <div role="status" className="dw-notice">{notice}</div>}

      <section className="dw-sec">
        <h3>Clause library</h3>
        <p className="dw-meta">
          Reference clauses the Negotiation tab of a document offers as precedents, each with the tier it earns on one criterion and the fields it sets. Public filings are shared with every client; your model clauses are your own.
        </p>
        {!framework && <div className="dw-warn">No framework is published for this type, so there are no criteria to file clauses under.</div>}
        <div className="da-cl-filters">
          <label>Criterion
            <select className="text-input" value={criterionFilter} onChange={(event) => setCriterionFilter(event.target.value)}>
              <option value="ALL">All</option>
              {(framework?.criteria ?? []).map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
            </select>
          </label>
          <label>Source
            <select className="text-input" value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value as SourceFilter)}>
              <option value="ALL">All</option>
              <option value="PUBLIC_FILING">Public filings</option>
              <option value="MODEL_CLAUSE">Your model clauses</option>
            </select>
          </label>
          <span className="dw-meta">
            <Derived name="Clauses shown" how={() => ({
              title: 'Clauses shown', value: String(shown.length),
              formula: 'Clauses in the library for this type at your Known date, not retired, under the filters chosen.',
              rows: [
                { label: 'Public filings', value: String(counts.public) },
                { label: 'Model clauses', value: String(counts.model) },
                { label: 'Shared with every client', value: String(counts.shared) },
                { label: 'Your own', value: String(shown.length - counts.shared) },
                { label: 'In the library', sub: 'before filters', value: String(clauses.length) },
              ],
            })}>{shown.length}</Derived> {shown.length === 1 ? 'clause' : 'clauses'}
          </span>
          <span className="da-cfg-actions">
            {!adding && (
              <button type="button" className="btn btn-primary" disabled={!framework} onClick={() => {
                setEditing(null);
                setAdding(blankForm(criterionFilter !== 'ALL' ? criterionFilter : framework?.criteria[0]?.code ?? ''));
              }}>Add a model clause</button>
            )}
          </span>
        </div>
        {adding && (
          <div className="da-an-forms">
            <ClauseFormView form={adding} framework={framework} working={working}
              onChange={(patch) => setAdding({ ...adding, ...patch })}
              onSave={(fields) => void save(adding, fields)} onCancel={() => setAdding(null)} />
          </div>
        )}

        {shown.length === 0 ? (
          <p className="dw-empty">{clauses.length === 0 ? 'No clause in the library for this type yet. Add a model clause.' : 'No clause matches these filters.'}</p>
        ) : (
          <div className="dw-tablebox">
            <table className="dw-table da-cfg-table da-cl-table">
              <thead><tr><th>Criterion</th><th>Tier</th><th>Title</th><th>Source</th><th>Whose</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {shown.map((clause) => {
                  const open = clause.id === openId;
                  const form = editing?.id === clause.id ? editing : null;
                  const label = labelOf.get(clause.criterion) ?? clause.criterion;
                  return (
                    <Fragment key={clause.id}>
                      <tr className={`da-cl-row${open ? ' da-cfg-on' : ''}`} onClick={() => setOpenId(open ? '' : clause.id)}>
                        <td>{label}</td>
                        <td>{TIER_WORDS[clause.tier] ?? clause.tier}{tierLabel(clause.criterion, clause.tier) && <div className="dw-meta">{tierLabel(clause.criterion, clause.tier)}</div>}</td>
                        <td>{clause.title}</td>
                        <td>
                          {clause.sourceName || KIND_WORDS[clause.sourceKind] || clause.sourceKind}
                          <div className="dw-meta">
                            {[KIND_WORDS[clause.sourceKind], clause.section ? `Section ${clause.section}` : null, clause.sourceDate ? shortDate(clause.sourceDate) : null].filter(Boolean).join(' · ')}
                            {clause.sourceUrl && <>{' · '}<a href={clause.sourceUrl} target="_blank" rel="noopener noreferrer" className="dw-linkbtn" onClick={(event) => event.stopPropagation()}>Open the source</a></>}
                          </div>
                        </td>
                        <td>{clause.shared ? 'Shared' : 'Your own'}</td>
                        <td className="dw-nowrap">
                          <button type="button" className="btn btn-sm" aria-expanded={open} onClick={(event) => { event.stopPropagation(); setOpenId(open ? '' : clause.id); }}>{open ? 'Close' : 'Open'}</button>
                        </td>
                      </tr>
                      {open && (
                        <tr className="da-cl-open">
                          <td colSpan={6}>
                            {form ? (
                              <ClauseFormView form={form} framework={framework} working={working}
                                onChange={(patch) => setEditing({ ...form, ...patch })}
                                onSave={(fields) => void save(form, fields)} onCancel={() => setEditing(null)} />
                            ) : (
                              <div className="da-cl-detail">
                                <blockquote className="dw-quote">
                                  <small>Words from {clause.sourceName || clause.title}{clause.section ? `, section ${clause.section}` : ''}</small>
                                  {clause.text}
                                </blockquote>
                                <div>
                                  <b>Fields it sets</b>
                                  {Object.keys(clause.fields ?? {}).length === 0 ? <span className="dw-meta"> None: it is offered as wording only.</span> : (
                                    <ul className="da-cfg-list">
                                      {Object.entries(clause.fields).map(([code, value]) => (
                                        <li key={code}>{fieldLabel.get(code) ?? code}: {fieldValueWords(value)} <span className="dw-meta da-cfg-code">{code}</span></li>
                                      ))}
                                    </ul>
                                  )}
                                </div>
                                {clause.notes && <div><b>Notes</b> {clause.notes}</div>}
                                <div className="dw-meta">Added {shortDate(clause.createdAt)}{clause.updatedAt ? `, changed ${shortDate(clause.updatedAt)}` : ''}. {clause.shared ? 'Shared with every client: only a tenant admin can change it.' : 'Your own.'}</div>
                                <span className="da-an-inline">
                                  <button type="button" className="btn btn-sm" onClick={() => { setAdding(null); setEditing(formOf(clause)); }}>Edit</button>
                                  <button type="button" className="btn btn-sm" disabled={working} onClick={() => void retire(clause)}>Retire</button>
                                </span>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
