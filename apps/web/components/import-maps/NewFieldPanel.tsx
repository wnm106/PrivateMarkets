'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { usePublishTabs } from '@/lib/view-context';
import type { NewFieldDetail, NewFieldSighting } from '@tapestrai/mcp-server/src/feeds/new-fields';
import type { FillResult } from '@tapestrai/mcp-server/src/feeds/new-field-fill';
import { NEW_FIELD_TABS, NEW_FIELD_TAB_INFO, VERDICT_LABEL, actionLabel, howLabel, newFieldTabs, type NewFieldTab } from '@tapestrai/mcp-server/src/feeds/new-field-tabs';
import type { Neighbour, Recommendation } from '@tapestrai/graphql/src/lib/new-fields/check';

/**
 * One wording from the client's files that matched no field, on the Import
 * maps page: what the duplicate check found, the files it was seen in, and
 * what happened to it. The reviewer keeps it as an alias of a field, makes a
 * new field, marks it worked out, keeps it to the file, or ignores it.
 * docs/NEW_FIELDS.md.
 */

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'That could not be done');
  return body as T;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const pct = (value: number | null | undefined) => (value == null ? '—' : `${Math.round(value * 100)}%`);
const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString()} ${count === 1 ? word : many}`;
const codeFor = (wording: string) => wording.toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);

type Action = 'alias' | 'new_field' | 'calculated' | 'map_only' | 'ignore';
const ACTION_CHOICES: Array<{ key: Action; label: string; hint: string }> = [
  { key: 'alias', label: 'Alias of a field', hint: 'The same figure under another name. Later files load it into that field.' },
  { key: 'new_field', label: 'New field', hint: 'A figure the catalog does not hold. A field is made and the wording kept as its alias.' },
  { key: 'calculated', label: 'Worked out', hint: 'Worked out from other fields. Nothing is stored; the formula is kept.' },
  { key: 'map_only', label: 'This file only', hint: 'Left out of the catalog. Asked again if it shows up in another file.' },
  { key: 'ignore', label: 'Ignore always', hint: 'Never asked again for this client.' },
];
const WORD_HOW: Record<string, string> = { name: 'Same name', alias: 'A stored alias', synonym: 'Another name for it', similar: 'Nearly the same words', qualified: 'The field plus a qualifier' };
const DATA_TYPES = ['DECIMAL', 'NUMBER', 'PERCENTAGE', 'CURRENCY', 'STRING', 'DATE', 'BOOLEAN'];

function Figure({ name, how, children }: { name: string; how: () => Derivation; children: React.ReactNode }) {
  return <Derived name={name} how={how}>{children}</Derived>;
}

function recHow(field: NewFieldDetail): () => Derivation {
  const rec = field.recommendation;
  return () => ({
    title: `Duplicate check for "${field.wording}"`,
    value: rec ? VERDICT_LABEL[rec.verdict] || rec.verdict : 'Not checked yet',
    formula: rec ? rec.reason : 'The four tests have not run on this wording yet. Check again runs them.',
    rows: (rec?.tests || []).map((test) => ({ label: test.test[0].toUpperCase() + test.test.slice(1), value: test.ran ? 'Ran' : 'Did not run', sub: test.finding })),
  });
}

function neighbourHow(field: NewFieldDetail, n: Neighbour): () => Derivation {
  return () => ({
    title: `"${field.wording}" against ${n.attributeName}`,
    value: n.figures === 'equal' ? 'Figures equal' : n.how ? WORD_HOW[n.how] || n.how : pct(n.meaning),
    formula: 'Words compare names, aliases and the names finance packages use. Meaning compares the field\'s card (name, description, unit, aliases) with the wording. Figures compare the values the file printed beside each other.',
    rows: [
      { label: 'Field', value: `${n.attributeName} (${n.attributeCode})` },
      { label: 'Words', value: `${pct(n.words)}${n.how ? ` · ${WORD_HOW[n.how] || n.how}` : ''}`, sub: n.matched || undefined },
      { label: 'Meaning', value: pct(n.meaning) },
      { label: 'Figures', value: n.figures === 'equal' ? `Equal in ${plural(n.periodsCompared || 0, 'period')}` : n.figures === 'differs' ? 'Differ' : 'Not compared' },
      { label: 'Qualifiers', value: n.qualifiers.length ? n.qualifiers.join(', ') : 'None' },
    ],
  });
}

function sightingHow(field: NewFieldDetail, one: NewFieldSighting): () => Derivation {
  return () => ({
    title: `"${field.wording}" in ${one.fileName || 'a file'}`,
    value: howLabel(one.how),
    formula: 'Each file the wording was seen in is kept once. As Of is the date the file reports; Seen is when it was read, its Known date.',
    rows: [
      { label: 'Map', value: one.mapCode || '—' },
      { label: 'As Of', value: one.fileAsOf || '—' },
      { label: 'Seen', value: day(one.seenAt) },
      { label: 'Loaded into', value: one.mappedField || 'Not loaded' },
      ...one.samples.slice(0, 5).map((sample, index) => ({ label: `Sample ${index + 1}`, value: sample })),
    ],
  });
}

/** The decision the suggestion points to, so the form starts there. */
function startingAction(rec: Recommendation | null): Action {
  if (!rec) return 'alias';
  if (rec.verdict === 'alias') return 'alias';
  if (rec.verdict === 'calculated') return 'calculated';
  return 'new_field';
}

export function NewFieldPanel({ id, tab, onTab, canDecide, canShare, onChanged }: {
  id: string;
  tab: NewFieldTab;
  onTab: (tab: NewFieldTab) => void;
  canDecide: boolean;
  canShare: boolean;
  onChanged: () => void;
}) {
  const [field, setField] = useState<NewFieldDetail | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    json<NewFieldDetail>(`/api/feeds/new-fields/${encodeURIComponent(id)}`)
      .then((body) => { if (live) setField(body); })
      .catch((caught) => { if (live) setError(caught instanceof Error ? caught.message : 'The new field could not be read.'); });
    return () => { live = false; };
  }, [id]);

  usePublishTabs(useMemo(() => newFieldTabs(field), [field]));

  const act = useCallback(async (name: string, body: Record<string, unknown>) => {
    setBusy(name);
    setError(null);
    setNotice(null);
    try {
      if (name === 'fill') {
        const filled = await json<{ results: FillResult[]; field: NewFieldDetail | null }>(`/api/feeds/new-fields/${encodeURIComponent(id)}`, post({ op: name, ...body }));
        const results = filled.results || [];
        const done = results.filter((one) => one.status === 'filled').length;
        const failed = results.filter((one) => one.status === 'failed');
        setNotice(results.length
          ? `Filled from ${plural(done, 'file')} of ${results.length}. Each loads at its own As Of, known from now.${failed.length ? ` Not filled: ${failed.map((one) => `${one.file} (${one.note})`).join('; ')}.` : ''}`
          : 'No past file holds this wording.');
        if (filled.field) setField(filled.field);
      } else {
        setField(await json<NewFieldDetail>(`/api/feeds/new-fields/${encodeURIComponent(id)}`, post({ op: name, ...body })));
      }
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That could not be done.');
    } finally {
      setBusy(null);
    }
  }, [id, onChanged]);

  if (!field) return <section className="imap-panel">{error ? <p role="alert" className="imap-error">{error}</p> : <p className="imap-empty">Reading the wording…</p>}</section>;

  const rec = field.recommendation;
  const decided = field.status !== 'open';
  const holdsField = (field.status === 'alias' || field.status === 'new_field' || field.status === 'added') && !!field.decidedFieldId;

  return (
    <section className="imap-panel" aria-label={field.wording}>
      <header className="imap-head">
        <h2>{field.wording}</h2>
        <p>New field · {field.kind === 'statement_line' ? 'line of a financial file' : 'column of a file'} · {field.domainCode}{field.dataType ? ` · ${field.dataType.toLowerCase()}` : ''}</p>
      </header>
      <div className="da-facts">
        <div className="da-fact">
          <span>Status</span>
          <Figure name="Status" how={() => ({ title: 'Status', value: field.statusLabel, formula: 'Open until a reviewer decides. "Added from a load" means a person mapped the wording on a load and it was kept as this client\'s alias at once.', rows: field.decidedAt ? [{ label: 'Decided', value: day(field.decidedAt) }, { label: 'Scope', value: field.scope === 'shared' ? 'Shared' : 'This client' }] : [] })}>
            <strong>{field.statusLabel}</strong>
          </Figure>
          <small>{field.decidedField ? `Into ${field.decidedField}` : decided ? day(field.decidedAt) : 'Waiting for a reviewer'}</small>
        </div>
        <div className="da-fact">
          <span>Files</span>
          <Figure name="Files seen in" how={() => ({ title: 'Files the wording was seen in', value: String(field.sightings), formula: 'Each file counts once, however often it was read.', rows: [{ label: 'First seen', value: day(field.firstSeenAt) }, { label: 'Last seen', value: day(field.lastSeenAt) }] })}>
            <strong>{field.sightings}</strong>
          </Figure>
          <small>Last seen {day(field.lastSeenAt)}</small>
        </div>
        <div className="da-fact">
          <span>Suggested</span>
          <Figure name="Suggested" how={recHow(field)}>
            <strong>{rec ? VERDICT_LABEL[rec.verdict] || rec.verdict : 'Not checked'}</strong>
          </Figure>
          <small>{rec?.attributeName || (rec?.formula ? rec.formula : rec ? 'No field matches' : 'Check again to run the tests')}</small>
        </div>
        <div className="da-fact">
          <span>Sure</span>
          <Figure name="How sure" how={recHow(field)}>
            <strong>{rec ? pct(rec.confidence) : '—'}</strong>
          </Figure>
          <small>{rec ? `Checked ${day(rec.checkedAt)}` : ''}</small>
        </div>
      </div>

      <div className="da-tabs" role="tablist" aria-label="New field views">
        {NEW_FIELD_TABS.map((key) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => onTab(key)}>
            {NEW_FIELD_TAB_INFO[key].label}
          </button>
        ))}
      </div>

      {error && <p role="alert" className="imap-error">{error}</p>}
      {notice && <p role="status" className="nf-notice">{notice}</p>}

      {tab === 'match' && (
        <MatchTab
          field={field}
          busy={busy}
          canDecide={canDecide}
          canShare={canShare}
          holdsField={holdsField}
          onAct={(name, body) => void act(name, body)}
        />
      )}
      {tab === 'files' && <FilesTab field={field} />}
      {tab === 'history' && <HistoryTab field={field} />}
    </section>
  );
}

/* ------------------------------------------------------------ Match */

function MatchTab({ field, busy, canDecide, canShare, holdsField, onAct }: {
  field: NewFieldDetail;
  busy: string | null;
  canDecide: boolean;
  canShare: boolean;
  holdsField: boolean;
  onAct: (name: string, body: Record<string, unknown>) => void;
}) {
  const rec = field.recommendation;
  const neighbours = (rec?.neighbours || []).slice(0, 8);
  const decided = field.status !== 'open';

  return (
    <>
      <section className="xmap-section" aria-label="Suggestion">
        <h4>Suggestion</h4>
        {rec ? (
          <div className="nf-rec">
            <p>
              <Figure name="Suggestion" how={recHow(field)}><b>{VERDICT_LABEL[rec.verdict] || rec.verdict}</b></Figure>
              {rec.attributeName ? <> · <Figure name="Suggested field" how={recHow(field)}>{rec.attributeName}</Figure></> : null}
              {rec.formula ? <> · <Figure name="Formula" how={recHow(field)}>{rec.formula}</Figure></> : null}
            </p>
            <p className="imap-muted">{rec.reason}</p>
            <ul className="nf-tests">
              {rec.tests.map((test) => (
                <li key={test.test} className={test.ran ? '' : 'off'}>
                  <Figure name={`${test.test} test`} how={recHow(field)}><b>{test.test[0].toUpperCase() + test.test.slice(1)}</b></Figure>{' '}
                  <Figure name={`${test.test} finding`} how={recHow(field)}>{test.finding}</Figure>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="imap-empty">Not checked yet.</p>
        )}
        {canDecide && (
          <div className="nf-buttons">
            <button type="button" className="btn" disabled={busy !== null} onClick={() => onAct('check', {})}>{busy === 'check' ? 'Checking…' : 'Check again'}</button>
          </div>
        )}
      </section>

      <section className="xmap-section" aria-label="Closest fields">
        <h4>Closest fields</h4>
        {neighbours.length ? (
          <div className="imap-frame">
            <table className="imap-table nf-near">
              <colgroup><col className="c-field" /><col className="c-words" /><col className="c-meaning" /><col className="c-figures" /></colgroup>
              <thead><tr><th>Field</th><th>Words</th><th className="num">Meaning</th><th>Figures</th></tr></thead>
              <tbody>
                {neighbours.map((n) => (
                  <tr key={n.attributeId}>
                    <th scope="row"><Figure name={n.attributeName} how={neighbourHow(field, n)}>{n.attributeName}</Figure><small>{n.attributeCode}</small></th>
                    <td><Figure name={`${n.attributeName}: words`} how={neighbourHow(field, n)}>{pct(n.words)}{n.how ? ` · ${WORD_HOW[n.how] || n.how}` : ''}</Figure></td>
                    <td className="num"><Figure name={`${n.attributeName}: meaning`} how={neighbourHow(field, n)}>{pct(n.meaning)}</Figure></td>
                    <td><Figure name={`${n.attributeName}: figures`} how={neighbourHow(field, n)}>{n.figures === 'equal' ? 'Equal' : n.figures === 'differs' ? 'Differ' : 'Not compared'}</Figure></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="imap-empty">{rec ? 'No field comes close.' : 'Shown once the wording is checked.'}</p>
        )}
      </section>

      <section className="xmap-section" aria-label="Decision">
        <h4>Decision</h4>
        {decided ? (
          <div className="nf-decided">
            <p>
              <Figure name="Decision" how={() => ({ title: 'Decision', value: field.statusLabel, formula: 'What the reviewer decided, kept with who and when. Undo retires the alias it added; the alias stays on record with the date it stopped.', rows: [{ label: 'Field', value: field.decidedField || '—' }, { label: 'Scope', value: field.scope === 'shared' ? 'Shared' : 'This client' }, { label: 'Why', value: field.decidedReason || '—' }, { label: 'Formula', value: field.decidedFormula || '—' }, { label: 'When', value: day(field.decidedAt) }] })}>
                <b>{field.statusLabel}</b>
              </Figure>
              {field.decidedField ? <> · {field.decidedField}</> : null}
              {' · '}{field.scope === 'shared' ? 'Shared' : 'This client'}
              {' · '}{day(field.decidedAt)}
            </p>
            {field.decidedReason && <p className="imap-muted">{field.decidedReason}</p>}
            {field.decidedFormula && <p className="imap-muted">Formula: {field.decidedFormula}</p>}
            {canDecide && (
              <div className="nf-buttons">
                <button type="button" className="btn" disabled={busy !== null} onClick={() => onAct('undo', { reason: 'Undone on Import maps' })}>{busy === 'undo' ? 'Undoing…' : 'Undo'}</button>
                {holdsField && <button type="button" className="btn" disabled={busy !== null} onClick={() => onAct('fill', {})}>{busy === 'fill' ? 'Filling…' : 'Fill from past files'}</button>}
                {holdsField && canShare && field.scope !== 'shared' && <button type="button" className="btn" disabled={busy !== null} onClick={() => onAct('share', {})}>{busy === 'share' ? 'Sharing…' : 'Make shared'}</button>}
              </div>
            )}
          </div>
        ) : canDecide ? (
          <DecisionForm field={field} busy={busy} canShare={canShare} onDecide={(body) => onAct('decide', body)} />
        ) : (
          <p className="imap-empty">Waiting for a reviewer who can change this client&apos;s fields.</p>
        )}
      </section>
    </>
  );
}

function DecisionForm({ field, busy, canShare, onDecide }: {
  field: NewFieldDetail;
  busy: string | null;
  canShare: boolean;
  onDecide: (body: Record<string, unknown>) => void;
}) {
  const rec = field.recommendation;
  const [action, setAction] = useState<Action>(startingAction(rec));
  const [attributeId, setAttributeId] = useState<string>(rec?.verdict === 'alias' ? rec.attributeId || '' : '');
  const [code, setCode] = useState(codeFor(field.wording));
  const [name, setName] = useState(field.wording);
  const [dataType, setDataType] = useState(field.dataType || 'DECIMAL');
  const [description, setDescription] = useState('');
  const [related, setRelated] = useState<string>(rec?.verdict === 'qualified' ? rec.attributeId || '' : '');
  const [notSame, setNotSame] = useState('');
  const [formula, setFormula] = useState(rec?.formula || '');
  const [reason, setReason] = useState('');
  const [scope, setScope] = useState<'client' | 'shared'>('client');
  const looksSame = rec?.verdict === 'alias';
  const fields = field.fields;

  const missing = action === 'alias' ? (!attributeId ? 'Choose the field it is an alias of' : null)
    : action === 'new_field' ? (!code.trim() || !name.trim() ? 'Give the field a code and a name' : looksSame && !notSame.trim() ? 'Say how it differs from the suggested field' : null)
      : action === 'calculated' ? (!formula.trim() ? 'Give the formula' : null)
        : null;

  const submit = () => onDecide({
    action,
    scope,
    reason: reason || null,
    attributeId: action === 'alias' ? attributeId : null,
    attributeCode: action === 'new_field' ? code.trim().toUpperCase() : null,
    attributeName: action === 'new_field' ? name.trim() : null,
    dataType: action === 'new_field' ? dataType : null,
    description: action === 'new_field' ? description : null,
    relatedAttributeId: action === 'new_field' ? related || null : null,
    notSameReason: action === 'new_field' ? notSame || null : null,
    formula: action === 'calculated' ? formula : null,
  });

  return (
    <div className="nf-form">
      <fieldset className="nf-actions">
        <legend>This wording is</legend>
        {ACTION_CHOICES.map((choice) => (
          <label key={choice.key} className={action === choice.key ? 'on' : ''}>
            <input type="radio" name="nf-action" value={choice.key} checked={action === choice.key} onChange={() => setAction(choice.key)} />
            <span><b>{choice.label}</b><small>{choice.hint}</small></span>
          </label>
        ))}
      </fieldset>

      {action === 'alias' && (
        <label className="nf-row">Field
          <select value={attributeId} onChange={(event) => setAttributeId(event.target.value)} aria-label="Field it is an alias of">
            <option value="">Choose a field…</option>
            {fields.map((one) => <option key={one.id} value={one.id}>{one.name} ({one.code}){one.shared ? '' : ' · this client'}</option>)}
          </select>
        </label>
      )}
      {action === 'new_field' && (
        <>
          <div className="nf-grid">
            <label className="nf-row">Code<input value={code} onChange={(event) => setCode(event.target.value)} aria-label="Field code" /></label>
            <label className="nf-row">Name<input value={name} onChange={(event) => setName(event.target.value)} aria-label="Field name" /></label>
            <label className="nf-row">Type
              <select value={dataType} onChange={(event) => setDataType(event.target.value)} aria-label="Field type">
                {DATA_TYPES.map((type) => <option key={type} value={type}>{type.toLowerCase()}</option>)}
              </select>
            </label>
            <label className="nf-row">Related to
              <select value={related} onChange={(event) => setRelated(event.target.value)} aria-label="Related field">
                <option value="">None</option>
                {fields.map((one) => <option key={one.id} value={one.id}>{one.name} ({one.code})</option>)}
              </select>
            </label>
          </div>
          <label className="nf-row">Description<input value={description} onChange={(event) => setDescription(event.target.value)} aria-label="Field description" placeholder="What the figure is, so later wordings can be matched to it" /></label>
          {looksSame && (
            <label className="nf-row">How it differs from {rec?.attributeName}<input value={notSame} onChange={(event) => setNotSame(event.target.value)} aria-label="How it differs from the suggested field" /></label>
          )}
        </>
      )}
      {action === 'calculated' && (
        <label className="nf-row">Formula<input value={formula} onChange={(event) => setFormula(event.target.value)} aria-label="Formula" placeholder="REVENUE - COST_OF_SALES" /></label>
      )}
      <div className="nf-grid">
        <label className="nf-row">Scope
          <select value={scope} onChange={(event) => setScope(event.target.value as 'client' | 'shared')} aria-label="Scope">
            <option value="client">This client</option>
            <option value="shared" disabled={!canShare}>Shared{canShare ? '' : ' (platform staff)'}</option>
          </select>
        </label>
        <label className="nf-row">Why<input value={reason} onChange={(event) => setReason(event.target.value)} aria-label="Why" placeholder="Optional" /></label>
      </div>
      <div className="nf-buttons">
        <button type="button" className="btn btn-primary" disabled={busy !== null || !!missing} title={missing || undefined} onClick={submit}>{busy === 'decide' ? 'Saving…' : 'Save decision'}</button>
        {missing && <span className="imap-muted">{missing}</span>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ Files */

function FilesTab({ field }: { field: NewFieldDetail }) {
  if (!field.sightingsList.length) return <p className="imap-empty">No file holds this wording yet.</p>;
  return (
    <div className="imap-frame">
      <table className="imap-table nf-files">
        <colgroup><col className="c-file" /><col className="c-asof" /><col className="c-seen" /><col className="c-how" /><col className="c-samples" /></colgroup>
        <thead><tr><th>File</th><th>As Of</th><th>Seen</th><th>How</th><th>Samples</th></tr></thead>
        <tbody>
          {field.sightingsList.map((one) => {
            const how = sightingHow(field, one);
            return (
              <tr key={one.id}>
                <th scope="row"><Figure name="File" how={how}>{one.fileName || 'A file'}</Figure>{one.mapCode && <small>{one.mapCode}</small>}</th>
                <td><Figure name="As Of" how={how}>{one.fileAsOf || '—'}</Figure></td>
                <td><Figure name="Seen" how={how}>{day(one.seenAt)}</Figure></td>
                <td><Figure name="How" how={how}>{howLabel(one.how)}</Figure>{one.mappedField && <small>into {one.mappedField}</small>}</td>
                <td><Figure name="Samples" how={how}>{one.samples.length ? one.samples.slice(0, 3).join(' · ') : 'None kept'}</Figure></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------ History */

function HistoryTab({ field }: { field: NewFieldDetail }) {
  if (!field.events.length) return <p className="imap-empty">Nothing has happened to this wording yet.</p>;
  return (
    <div className="imap-frame">
      <table className="imap-table nf-history">
        <colgroup><col className="c-what" /><col className="c-when" /><col className="c-detail" /></colgroup>
        <thead><tr><th>What</th><th>When</th><th>Detail</th></tr></thead>
        <tbody>
          {field.events.map((event, index) => {
            const detail = Object.entries(event.detail || {}).filter(([, value]) => value != null && value !== '').slice(0, 6);
            const how = () => ({ title: actionLabel(event.action), value: day(event.at), formula: 'One step on this wording, kept with when it happened.', rows: detail.map(([key, value]) => ({ label: key, value: typeof value === 'object' ? JSON.stringify(value) : String(value) })) });
            return (
              <tr key={`${event.at}-${index}`}>
                <th scope="row"><Figure name="Step" how={how}>{actionLabel(event.action)}</Figure></th>
                <td><Figure name="When" how={how}>{day(event.at)}</Figure></td>
                <td><Figure name="Detail" how={how}>{detail.length ? detail.map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`).join(' · ') : '—'}</Figure></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
