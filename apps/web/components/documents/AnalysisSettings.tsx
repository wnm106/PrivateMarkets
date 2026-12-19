'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { cleanFramework, cleanPlaybook, playbookProblems, TIERS } from '@tapestrai/graphql/src/lib/document-analysis/framework';
import type { Band, FrameworkDefinition, PlaybookDefinition, Tier } from '@tapestrai/graphql/src/lib/document-analysis/types';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { shortDate } from './shared';

/**
 * The analysis settings of a document type on Document types and templates: its Framework (what its
 * documents are read into and scored on) and its Playbook (the house standard they are held to). The
 * shared rows come from supabase/seed; a client's own playbook is laid over the shared one by the
 * database, so this screen saves the whole of it and the server keeps only what it holds.
 */

const FRAMEWORK_FIELDS = 'id clientId typeId typeCode typeName code name version status definition notes problems createdAt publishedAt retiredAt';
const PLAYBOOK_FIELDS = 'id clientId typeId typeCode typeName name version status definition notes problems createdAt publishedAt retiredAt';
const FRAMEWORKS_QUERY = `query($typeId: ID) { documentFrameworks(typeId: $typeId) { ${FRAMEWORK_FIELDS} } }`;
const PLAYBOOK_QUERY = `
  query($typeId: ID!, $knowledgeDate: DateTime) {
    documentPlaybooks(typeId: $typeId) { ${PLAYBOOK_FIELDS} }
    documentAnalysisConfig(typeId: $typeId, knowledgeDate: $knowledgeDate)
  }
`;
const SAVE_FRAMEWORK = `mutation($input: SaveDocumentFrameworkInput!) { saveDocumentFramework(input: $input) { framework { ${FRAMEWORK_FIELDS} } errors { message } } }`;
const PUBLISH_FRAMEWORK = `mutation($id: ID!) { publishDocumentFramework(id: $id) { framework { ${FRAMEWORK_FIELDS} } errors { message } } }`;
const DELETE_FRAMEWORK = 'mutation($id: ID!) { deleteDocumentFramework(id: $id) { success errors { message } } }';
const SAVE_PLAYBOOK = `mutation($input: SaveDocumentPlaybookInput!) { saveDocumentPlaybook(input: $input) { playbook { ${PLAYBOOK_FIELDS} } errors { message } } }`;
const PUBLISH_PLAYBOOK = `mutation($id: ID!) { publishDocumentPlaybook(id: $id) { playbook { ${PLAYBOOK_FIELDS} } errors { message } } }`;
const DELETE_PLAYBOOK = 'mutation($id: ID!) { deleteDocumentPlaybook(id: $id) { success errors { message } } }';

interface ConfigRow {
  id: string;
  clientId: string | null;
  typeId: string;
  name: string;
  version: number;
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  definition: Record<string, unknown>;
  notes: string | null;
  problems: string[];
  createdAt: string;
  publishedAt: string | null;
  retiredAt: string | null;
}

interface FrameworkRow extends ConfigRow {
  code: string;
}

interface AnalysisConfig {
  clientId: string | null;
  framework: { id: string; name: string; version: number; definition: FrameworkDefinition } | null;
  playbook: { id: string; clientId: string | null; name: string; version: number; definition: PlaybookDefinition } | null;
  problems: string[];
}

type Errors = Array<{ message: string }>;

const STATUS_TEXT: Record<ConfigRow['status'], string> = { DRAFT: 'Draft', PUBLISHED: 'Published', RETIRED: 'Replaced' };
const TIER_WORDS: Record<Tier, string> = { STRONG: 'Strong', MARKET: 'Market', WEAK: 'Weak', ABSENT: 'Absent' };
const TARGET_TIERS = ['STRONG', 'MARKET', 'WEAK'] as const;

const whose = (row: { clientId: string | null }) => (row.clientId ? 'Your own' : 'Shared');
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

function useFeedback() {
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const settle = (error: { message?: string } | undefined, errors: Errors | undefined, done: string): boolean => {
    const problems = [error?.message, ...(errors || []).map((item) => item.message)].filter(Boolean) as string[];
    setMessage(problems.join(' '));
    setNotice(problems.length ? '' : done);
    return problems.length === 0;
  };
  return { message, notice, setMessage, settle };
}

function Feedback({ message, notice }: { message: string; notice: string }) {
  return (
    <>
      {message && <div role="alert" className="dw-alert">{message}</div>}
      {notice && <div role="status" className="dw-notice">{notice}</div>}
    </>
  );
}

function Problems({ problems, title }: { problems: string[]; title: string }) {
  if (problems.length === 0) return null;
  return (
    <div role="status" className="dw-warn">
      <strong>{title}</strong>
      <ul className="da-cfg-problems">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
    </div>
  );
}

/** Every version of a framework or playbook, newest first, with a way to open each. */
function VersionTable({ rows, selected, onPick, extra }: { rows: ConfigRow[]; selected: string; onPick: (id: string) => void; extra?: React.ReactNode }) {
  const sorted = [...rows].sort((a, b) => Number(Boolean(a.clientId)) - Number(Boolean(b.clientId)) || b.version - a.version);
  return (
    <section className="dw-sec">
      <h3>Versions</h3>
      {extra}
      {sorted.length === 0 ? <p className="dw-empty">No version yet.</p> : (
        <div className="dw-tablebox">
          <table className="dw-table da-cfg-table">
            <thead>
              <tr><th>Version</th><th>Whose</th><th>Status</th><th>Started</th><th>Published</th><th>Replaced</th><th /></tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr key={row.id} className={row.id === selected ? 'da-cfg-on' : undefined}>
                  <td>{row.name} v{row.version}</td>
                  <td>{whose(row)}</td>
                  <td>{STATUS_TEXT[row.status]}{row.problems.length > 0 && row.status === 'DRAFT' ? <span className="dw-meta"> · {row.problems.length} {row.problems.length === 1 ? 'problem' : 'problems'}</span> : null}</td>
                  <td className="dw-nowrap">{shortDate(row.createdAt)}</td>
                  <td className="dw-nowrap">{row.publishedAt ? shortDate(row.publishedAt) : '—'}</td>
                  <td className="dw-nowrap">{row.retiredAt ? shortDate(row.retiredAt) : '—'}</td>
                  <td className="dw-nowrap">
                    {row.id === selected ? <span className="dw-meta">Open</span> : <button type="button" className="btn btn-sm" onClick={() => onPick(row.id)}>Open</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Framework
// ---------------------------------------------------------------------------

function pillarPointsHow(definition: FrameworkDefinition, pillar: string, label: string): () => Derivation {
  const criteria = definition.criteria.filter((criterion) => criterion.pillar === pillar);
  return () => ({
    title: `Points: ${label}`,
    value: String(criteria.reduce((sum, criterion) => sum + criterion.maxPoints, 0)),
    formula: 'The points of the pillar\'s criteria, added up.',
    rows: criteria.map((criterion) => ({ label: criterion.label, value: String(criterion.maxPoints) })),
  });
}

function FrameworkView({ definition }: { definition: FrameworkDefinition }) {
  const total = definition.criteria.reduce((sum, criterion) => sum + criterion.maxPoints, 0);
  return (
    <>
      <section className="dw-sec">
        <h3>Fields by domain</h3>
        <div className="dw-tablebox">
          <table className="dw-table da-cfg-table">
            <thead><tr><th>Field</th><th>Type</th><th>Options</th></tr></thead>
            <tbody>
              {definition.domains.map((domain) => (
                <DomainRows key={domain.code} label={domain.label} description={domain.description} fields={definition.fields.filter((field) => field.domain === domain.code)} />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="dw-sec">
        <h3>Rubric and hard caps</h3>
        <p className="dw-meta">
          Out of <Derived name="Rubric total" how={() => ({
            title: 'Rubric total',
            value: String(total),
            formula: 'The points of every criterion, added up. Each criterion earns its tier\'s share of its points (set in the playbook).',
            rows: definition.pillars.map((pillar) => ({ label: pillar.label, value: String(definition.criteria.filter((criterion) => criterion.pillar === pillar.code).reduce((sum, criterion) => sum + criterion.maxPoints, 0)) })),
          })}>{total}</Derived> points. Each tier&rsquo;s test is tried in order; the last tier is what is left.
        </p>
        <div className="dw-tablebox">
          <table className="dw-table da-cfg-table">
            <thead><tr><th>Criterion</th><th>Points</th><th>Strong</th><th>Market</th><th>Weak</th></tr></thead>
            <tbody>
              {definition.pillars.map((pillar) => (
                <PillarRows key={pillar.code} definition={definition} pillar={pillar.code} label={pillar.label} />
              ))}
            </tbody>
          </table>
        </div>
        <h4 className="da-cfg-sub">Hard caps</h4>
        {definition.hardCaps.length === 0 ? <p className="dw-empty">No hard caps.</p> : (
          <ul className="da-cfg-list">
            {definition.hardCaps.map((cap) => <li key={cap.code}><strong>{cap.label}</strong>: the score is held at or below {cap.cap}</li>)}
          </ul>
        )}
      </section>

      <section className="dw-sec">
        <h3>Leakage</h3>
        <p className="dw-meta">Day-one capacity of these baskets, added up and divided by EBITDA, is the leakage in turns.</p>
        <ul className="da-cfg-list">
          {definition.leakage.baskets.map((basket) => (
            <li key={basket.field}>{basket.label} <span className="dw-meta">({definition.fields.find((field) => field.code === basket.field)?.label || basket.field})</span></li>
          ))}
          <li>EBITDA stated at closing: {definition.leakage.closingEbitdaField ? (definition.fields.find((field) => field.code === definition.leakage.closingEbitdaField)?.label || definition.leakage.closingEbitdaField) : 'not read'}</li>
          <li>LTM EBITDA from the borrower&rsquo;s financials: {definition.leakage.statementLine || 'not read'}</li>
        </ul>
      </section>
    </>
  );
}

function DomainRows({ label, description, fields }: { label: string; description: string; fields: FrameworkDefinition['fields'] }) {
  return (
    <>
      <tr className="da-cfg-band"><th colSpan={3}>{label}<span className="dw-meta"> · {description}</span></th></tr>
      {fields.map((field) => (
        <tr key={field.code}>
          <td>{field.label}<div className="dw-meta da-cfg-code">{field.code}</div></td>
          <td>{field.type}{field.better ? <div className="dw-meta">{field.better} is better</div> : null}</td>
          <td>{field.options?.length ? field.options.map((option) => option.label).join(', ') : <span className="dw-meta">—</span>}</td>
        </tr>
      ))}
    </>
  );
}

function PillarRows({ definition, pillar, label }: { definition: FrameworkDefinition; pillar: string; label: string }) {
  const criteria = definition.criteria.filter((criterion) => criterion.pillar === pillar);
  const points = criteria.reduce((sum, criterion) => sum + criterion.maxPoints, 0);
  return (
    <>
      <tr className="da-cfg-band">
        <th colSpan={5}>{label} · <Derived name={`Points: ${label}`} how={pillarPointsHow(definition, pillar, label)}>{points}</Derived> points</th>
      </tr>
      {criteria.map((criterion) => (
        <tr key={criterion.code}>
          <td>{criterion.label}</td>
          <td>{criterion.maxPoints}</td>
          {TARGET_TIERS.map((tier) => <td key={tier}>{criterion.tiers.find((item) => item.tier === tier)?.label || <span className="dw-meta">—</span>}</td>)}
        </tr>
      ))}
    </>
  );
}

export function FrameworkSettings({ typeId }: { typeId: string }) {
  const [rows, setRows] = useState<FrameworkRow[] | null>(null);
  const [selected, setSelected] = useState('');
  const [text, setText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [shared, setShared] = useState(false);
  const [working, setWorking] = useState(false);
  const { message, notice, setMessage, settle } = useFeedback();

  const load = useCallback(async (keep?: string) => {
    const response = await graphqlQuery<{ documentFrameworks: FrameworkRow[] }, { typeId: string }>(FRAMEWORKS_QUERY, { typeId }, 'network-only');
    if (response.aborted) return;
    if (response.error) {
      setMessage(response.error.message);
      setRows([]);
      return;
    }
    const list = response.data?.documentFrameworks || [];
    setRows(list);
    const chosen = list.find((row) => row.id === keep)
      || list.find((row) => row.status === 'DRAFT')
      || list.find((row) => row.clientId && row.status === 'PUBLISHED')
      || list.find((row) => row.status === 'PUBLISHED')
      || list[0];
    setSelected(chosen?.id || '');
    setText(chosen ? JSON.stringify(chosen.definition, null, 2) : '');
    setDirty(false);
  }, [typeId, setMessage]);

  useEffect(() => {
    setRows(null);
    load();
  }, [load]);

  const row = rows?.find((item) => item.id === selected) || null;
  const draft = rows?.find((item) => item.status === 'DRAFT') || null;
  const definition = useMemo(() => (row ? cleanFramework(row.definition) : null), [row]);

  let parsed: Record<string, unknown> | null = null;
  let parseError = '';
  if (row?.status === 'DRAFT') {
    try {
      const value = JSON.parse(text);
      if (!value || typeof value !== 'object' || Array.isArray(value)) parseError = 'The definition must be a JSON object.';
      else parsed = value;
    } catch (error) {
      parseError = `Not valid JSON: ${error instanceof Error ? error.message : 'it does not parse'}.`;
    }
  }

  const pick = (id: string) => {
    if (dirty && !window.confirm('Leave this draft without saving your changes?')) return;
    const next = rows?.find((item) => item.id === id);
    setSelected(id);
    setText(next ? JSON.stringify(next.definition, null, 2) : '');
    setDirty(false);
  };

  const startDraft = async () => {
    if (!row) return;
    setWorking(true);
    const { data, error } = await graphqlMutation<{ saveDocumentFramework: { framework: FrameworkRow | null; errors: Errors } }>(SAVE_FRAMEWORK, {
      input: { typeId, shared, name: row.name, definition: row.definition, notes: row.notes },
    });
    setWorking(false);
    const result = data?.saveDocumentFramework;
    if (settle(error, result?.errors, 'A draft was started from this version. Edit its JSON, save it, then publish.') && result?.framework) await load(result.framework.id);
  };

  const save = async (): Promise<boolean> => {
    if (!row || !parsed) {
      setMessage(parseError || 'Nothing to save.');
      return false;
    }
    setWorking(true);
    const { data, error } = await graphqlMutation<{ saveDocumentFramework: { framework: FrameworkRow | null; errors: Errors } }>(SAVE_FRAMEWORK, {
      input: { id: row.id, name: row.name, definition: parsed, notes: row.notes },
    });
    setWorking(false);
    const result = data?.saveDocumentFramework;
    const ok = settle(error, result?.errors, 'Draft saved.');
    if (ok && result?.framework) await load(result.framework.id);
    return ok;
  };

  const publish = async () => {
    if (!row) return;
    if (dirty && !(await save())) return;
    if (!window.confirm('Publish this framework? Documents of this type are read and scored with it from now on; the version it replaces is kept.')) return;
    setWorking(true);
    const { data, error } = await graphqlMutation<{ publishDocumentFramework: { framework: FrameworkRow | null; errors: Errors } }>(PUBLISH_FRAMEWORK, { id: row.id });
    setWorking(false);
    const result = data?.publishDocumentFramework;
    if (settle(error, result?.errors, 'Published.') && result?.framework) await load(result.framework.id);
  };

  const discard = async () => {
    if (!row || !window.confirm('Delete this draft?')) return;
    const { data, error } = await graphqlMutation<{ deleteDocumentFramework: { errors: Errors } }>(DELETE_FRAMEWORK, { id: row.id });
    if (settle(error, data?.deleteDocumentFramework.errors, 'Draft deleted.')) await load();
  };

  if (!rows) return <p className="dw-empty">Loading the framework…</p>;

  return (
    <div className="da-cfg">
      <Feedback message={message} notice={notice} />
      <VersionTable rows={rows} selected={selected} onPick={pick} extra={
        <div className="da-cfg-bar">
          {row && <span className="dw-meta">Open: {row.name} v{row.version}, {whose(row).toLowerCase()}, {STATUS_TEXT[row.status].toLowerCase()}.</span>}
          {row && row.status !== 'DRAFT' && !draft && (
            <span className="da-cfg-actions">
              <label className="da-cfg-check">
                <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} />
                Shared with every client
              </label>
              <button type="button" className="btn" disabled={working} onClick={startDraft}>Start a draft from this</button>
            </span>
          )}
          {row?.status === 'DRAFT' && (
            <span className="da-cfg-actions">
              <button type="button" className="btn" disabled={working || !dirty || !parsed} onClick={save}>Save draft</button>
              <button type="button" className="btn btn-primary" disabled={working || !parsed} onClick={publish}>Publish</button>
              <button type="button" className="btn" disabled={working} onClick={discard}>Delete draft</button>
            </span>
          )}
        </div>
      } />
      {rows.length === 0 && <p className="dw-empty">No framework is published for this type of document, so its documents are not analyzed.</p>}

      {row?.status === 'DRAFT' ? (
        <section className="dw-sec">
          <h3>Definition (JSON)</h3>
          <p className="dw-meta">Domains, fields, pillars, criteria, hard caps and leakage, as JSON. Save the draft to check it; it publishes only once it has no problems.</p>
          {parseError && <div role="alert" className="dw-alert">{parseError}</div>}
          <Problems title="Before it can be published" problems={dirty ? [] : row.problems} />
          <textarea className="text-input da-cfg-json" rows={28} spellCheck={false} aria-label="Framework definition as JSON" value={text}
            onChange={(event) => { setText(event.target.value); setDirty(true); }} />
          {dirty && <p className="dw-meta">You have changes that are not saved.</p>}
        </section>
      ) : definition && <FrameworkView definition={definition} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Playbook
// ---------------------------------------------------------------------------

interface BandDraft {
  max: string;
  code: string;
  label: string;
}

interface PlaybookForm {
  targets: Record<string, Exclude<Tier, 'ABSENT'>>;
  shares: Record<Tier, string>;
  riskBands: BandDraft[];
  leakageBands: BandDraft[];
  materialShortfall: string;
  materialChange: string;
}

const numberText = (value: number | null | undefined) => (value === null || value === undefined || Number.isNaN(value) ? '' : String(value));

function formOf(definition: PlaybookDefinition): PlaybookForm {
  const bands = (list: Band[]) => list.map((band) => ({ max: numberText(band.max), code: band.code, label: band.label }));
  return {
    targets: { ...definition.targets },
    shares: { STRONG: numberText(definition.settings.tierShares.STRONG), MARKET: numberText(definition.settings.tierShares.MARKET), WEAK: numberText(definition.settings.tierShares.WEAK), ABSENT: numberText(definition.settings.tierShares.ABSENT) },
    riskBands: bands(definition.settings.riskBands),
    leakageBands: bands(definition.settings.leakageBands),
    materialShortfall: numberText(definition.settings.materialShortfall),
    materialChange: numberText(definition.settings.materialChange),
  };
}

const toNumber = (text: string) => (text.trim() === '' ? Number.NaN : Number(text));

function definitionOf(form: PlaybookForm): PlaybookDefinition {
  const bands = (list: BandDraft[]) => list.map((band, index) => ({
    max: index === list.length - 1 || band.max.trim() === '' ? null : toNumber(band.max),
    code: band.code,
    label: band.label.trim(),
  }));
  return {
    targets: { ...form.targets },
    settings: {
      tierShares: { STRONG: toNumber(form.shares.STRONG), MARKET: toNumber(form.shares.MARKET), WEAK: toNumber(form.shares.WEAK), ABSENT: toNumber(form.shares.ABSENT) },
      riskBands: bands(form.riskBands),
      leakageBands: bands(form.leakageBands),
      materialShortfall: toNumber(form.materialShortfall),
      materialChange: toNumber(form.materialChange),
    },
  };
}

/** A code for a new band, unique among the others. */
function bandCode(label: string, taken: BandDraft[]): string {
  const base = label.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'BAND';
  let code = base;
  for (let n = 2; taken.some((band) => band.code === code); n += 1) code = `${base}_${n}`;
  return code;
}

/** A client's row sets only what it changes; read it as laid over the shared published one. */
function laidOver(row: ConfigRow, shared: ConfigRow | null): PlaybookDefinition {
  if (!row.clientId || !shared) return cleanPlaybook(row.definition);
  const own = row.definition as { targets?: object; settings?: object };
  const base = shared.definition as { targets?: object; settings?: object };
  return cleanPlaybook({ targets: { ...(base.targets || {}), ...(own.targets || {}) }, settings: { ...(base.settings || {}), ...(own.settings || {}) } });
}

function BandEditor({ title, unit, bands, editable, onChange }: { title: string; unit: string; bands: BandDraft[]; editable: boolean; onChange: (bands: BandDraft[]) => void }) {
  const set = (index: number, patch: Partial<BandDraft>) => onChange(bands.map((band, at) => (at === index ? { ...band, ...patch } : band)));
  return (
    <div className="da-cfg-bands">
      <h4 className="da-cfg-sub">{title}</h4>
      <table className="dw-table da-cfg-table">
        <thead><tr><th>Up to ({unit})</th><th>Label</th><th /></tr></thead>
        <tbody>
          {bands.map((band, index) => {
            const last = index === bands.length - 1;
            return (
              <tr key={`${band.code}-${index}`}>
                <td>
                  {last ? <span className="dw-meta">and above</span> : editable
                    ? <input className="text-input da-cfg-num" inputMode="decimal" value={band.max} aria-label={`${title}: upper limit of ${band.label || 'band'}`} onChange={(event) => set(index, { max: event.target.value })} />
                    : band.max}
                </td>
                <td>
                  {editable
                    ? <input className="text-input da-cfg-label" value={band.label} aria-label={`${title}: label of band ${index + 1}`} onChange={(event) => set(index, { label: event.target.value })} />
                    : band.label}
                </td>
                <td>{editable && bands.length > 1 && <button type="button" className="btn btn-sm" onClick={() => onChange(bands.filter((_, at) => at !== index))}>Remove</button>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {editable && (
        <button type="button" className="btn btn-sm da-cfg-add" onClick={() => {
          const label = 'New band';
          const added = { max: '', code: bandCode(label, bands), label };
          onChange(bands.length ? [...bands.slice(0, -1), added, bands[bands.length - 1]] : [added]);
        }}>Add a band</button>
      )}
    </div>
  );
}

export function PlaybookSettings({ typeId }: { typeId: string }) {
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const [rows, setRows] = useState<ConfigRow[] | null>(null);
  const [config, setConfig] = useState<AnalysisConfig | null>(null);
  /** A playbook row's id, or 'inforce' for the playbook in force. */
  const [selected, setSelected] = useState('inforce');
  const [form, setForm] = useState<PlaybookForm | null>(null);
  const [dirty, setDirty] = useState(false);
  const [working, setWorking] = useState(false);
  const { message, notice, setMessage, settle } = useFeedback();

  const load = useCallback(async (keep?: string) => {
    const response = await graphqlQuery<{ documentPlaybooks: ConfigRow[]; documentAnalysisConfig: AnalysisConfig | null }, { typeId: string; knowledgeDate: string }>(
      PLAYBOOK_QUERY, { typeId, knowledgeDate }, 'network-only',
    );
    if (response.aborted) return;
    if (response.error) {
      setMessage(response.error.message);
      setRows([]);
      return;
    }
    const list = response.data?.documentPlaybooks || [];
    const read = response.data?.documentAnalysisConfig ?? null;
    setRows(list);
    setConfig(read);
    const own = list.find((row) => row.status === 'DRAFT' && row.clientId && row.clientId === read?.clientId);
    const next = list.find((row) => row.id === keep) ? keep! : own ? own.id : 'inforce';
    setSelected(next);
    const shared = list.find((row) => !row.clientId && row.status === 'PUBLISHED') || null;
    const row = list.find((item) => item.id === next);
    const definition = row ? laidOver(row, shared) : read?.playbook ? cleanPlaybook(read.playbook.definition) : null;
    setForm(definition ? formOf(definition) : null);
    setDirty(false);
  }, [typeId, knowledgeDate, setMessage]);

  useEffect(() => {
    setRows(null);
    load();
  }, [load]);

  const framework = useMemo(() => (config?.framework ? cleanFramework(config.framework.definition) : null), [config]);
  const shared = rows?.find((row) => !row.clientId && row.status === 'PUBLISHED') || null;
  const row = rows?.find((item) => item.id === selected) || null;
  const ownDraft = rows?.find((item) => item.status === 'DRAFT' && item.clientId && item.clientId === config?.clientId) || null;
  const editable = row ? row.status === 'DRAFT' : !ownDraft && Boolean(config?.playbook);
  const definition = useMemo(() => (form ? definitionOf(form) : null), [form]);
  const liveProblems = useMemo(() => (definition ? playbookProblems(definition, framework) : []), [definition, framework]);

  const pick = (id: string) => {
    if (dirty && !window.confirm('Leave this draft without saving your changes?')) return;
    const next = rows?.find((item) => item.id === id);
    const read = next ? laidOver(next, shared) : config?.playbook ? cleanPlaybook(config.playbook.definition) : null;
    setSelected(id);
    setForm(read ? formOf(read) : null);
    setDirty(false);
  };

  const change = (patch: Partial<PlaybookForm>) => {
    setForm((current) => (current ? { ...current, ...patch } : current));
    setDirty(true);
  };

  const save = async (): Promise<string | null> => {
    if (!definition) return null;
    setWorking(true);
    const input = row
      ? { id: row.id, name: row.name, definition, notes: row.notes }
      : { typeId, name: config?.playbook?.name ?? null, definition };
    const { data, error } = await graphqlMutation<{ saveDocumentPlaybook: { playbook: ConfigRow | null; errors: Errors } }>(SAVE_PLAYBOOK, { input });
    setWorking(false);
    const result = data?.saveDocumentPlaybook;
    const ok = settle(error, result?.errors, row ? 'Draft saved.' : 'Your draft was started. Publish it to hold documents to it.');
    if (ok && result?.playbook) {
      await load(result.playbook.id);
      return result.playbook.id;
    }
    return null;
  };

  const publish = async () => {
    let id = row?.id ?? null;
    if (dirty || !row) id = await save();
    if (!id) return;
    if (!window.confirm('Publish this playbook? Every document of this type is held to it from now on; the version it replaces is kept.')) return;
    setWorking(true);
    const { data, error } = await graphqlMutation<{ publishDocumentPlaybook: { playbook: ConfigRow | null; errors: Errors } }>(PUBLISH_PLAYBOOK, { id });
    setWorking(false);
    const result = data?.publishDocumentPlaybook;
    if (settle(error, result?.errors, 'Published. Scores read against the new playbook from now on.')) await load(result?.playbook?.id);
  };

  const discard = async () => {
    if (!row || !window.confirm('Delete this draft?')) return;
    const { data, error } = await graphqlMutation<{ deleteDocumentPlaybook: { errors: Errors } }>(DELETE_PLAYBOOK, { id: row.id });
    if (settle(error, data?.deleteDocumentPlaybook.errors, 'Draft deleted.')) await load();
  };

  if (!rows) return <p className="dw-empty">Loading the playbook…</p>;

  const criteria = framework?.criteria ?? [];
  const shares = definition?.settings.tierShares;
  const atTarget = (code: string) => {
    const criterion = criteria.find((item) => item.code === code);
    const target = form?.targets[code];
    if (!criterion || !target || !shares) return null;
    const share = shares[target];
    return Number.isNaN(share) ? null : round(criterion.maxPoints * share);
  };
  const houseScore = criteria.reduce((sum, criterion) => sum + (atTarget(criterion.code) ?? 0), 0);
  const houseHow = (pillar?: { code: string; label: string }): () => Derivation => () => {
    const list = criteria.filter((criterion) => !pillar || criterion.pillar === pillar.code);
    return {
      title: pillar ? `House points: ${pillar.label}` : 'House score',
      value: String(round(list.reduce((sum, criterion) => sum + (atTarget(criterion.code) ?? 0), 0))),
      formula: 'Each criterion\'s points times the share its target tier earns, added up: what a deal that meets the house on every criterion scores.',
      rows: list.map((criterion) => ({
        label: criterion.label,
        sub: `${criterion.maxPoints} points × ${form?.targets[criterion.code] ? TIER_WORDS[form.targets[criterion.code]] : 'no target'} share`,
        value: String(atTarget(criterion.code) ?? '—'),
      })),
    };
  };

  const shown = row ? `${row.name} v${row.version}, ${whose(row).toLowerCase()}, ${STATUS_TEXT[row.status].toLowerCase()}` : config?.playbook ? `In force: ${config.playbook.name} v${config.playbook.version}${config.playbook.clientId ? ' (your own, laid over the shared one)' : ' (shared)'}` : 'No playbook in force';

  return (
    <div className="da-cfg">
      <Feedback message={message} notice={notice} />
      <VersionTable rows={rows} selected={selected} onPick={pick} extra={
        <div className="da-cfg-bar">
          <span className="dw-meta">Open: {shown}.</span>
          {selected !== 'inforce' && config?.playbook && <button type="button" className="dw-linkbtn" onClick={() => pick('inforce')}>Show the playbook in force</button>}
          {editable && (
            <span className="da-cfg-actions">
              <button type="button" className="btn" disabled={working || (!dirty && Boolean(row))} onClick={() => { save(); }}>Save draft</button>
              <button type="button" className="btn btn-primary" disabled={working || liveProblems.length > 0} onClick={publish}>Publish</button>
              {row && <button type="button" className="btn" disabled={working} onClick={discard}>Delete draft</button>}
            </span>
          )}
        </div>
      } />

      {config && config.problems.length > 0 && selected === 'inforce' && <Problems title="Documents of this type cannot be scored until these are settled" problems={config.problems} />}
      {editable && <Problems title="Before it can be published" problems={liveProblems} />}
      {!editable && row && row.status === 'DRAFT' && <Problems title="Before it can be published" problems={row.problems} />}
      {!editable && <p className="dw-meta">{ownDraft && !row ? 'You have a draft open in Versions; change it there.' : 'A published or replaced version is not changed. Edit your draft, or the playbook in force to start one.'}</p>}
      {editable && !row && <p className="dw-meta">Change anything below and choose Save draft to start your own playbook. It is laid over the shared one once published.</p>}

      {form && (
        <>
          <section className="dw-sec">
            <h3>House targets</h3>
            <p className="dw-meta">
              The tier the house expects on each criterion. A deal at these targets scores{' '}
              <Derived name="House score" how={houseHow()}>{round(houseScore)}</Derived> of {criteria.reduce((sum, criterion) => sum + criterion.maxPoints, 0)}.
            </p>
            {!framework ? <p className="dw-empty">No framework is published for this type, so there are no criteria to set.</p> : (
              <div className="dw-tablebox">
                <table className="dw-table da-cfg-table">
                  <thead><tr><th>Criterion</th><th>Points</th><th>House target</th><th>Points at target</th></tr></thead>
                  <tbody>
                    {framework.pillars.map((pillar) => {
                      const list = criteria.filter((criterion) => criterion.pillar === pillar.code);
                      return (
                        <TargetRows key={pillar.code} pillar={pillar} list={list} form={form} editable={editable}
                          pillarHow={houseHow(pillar)} atTarget={atTarget}
                          onTarget={(code, tier) => change({ targets: { ...form.targets, [code]: tier } })} />
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="dw-sec">
            <h3>Scoring settings</h3>
            <div className="da-cfg-grid">
              {TIERS.map((tier) => (
                <label key={tier} className="da-cfg-field">
                  <span>{TIER_WORDS[tier]} share</span>
                  {editable
                    ? <input className="text-input da-cfg-num" inputMode="decimal" value={form.shares[tier]} aria-label={`${TIER_WORDS[tier]} share`} onChange={(event) => change({ shares: { ...form.shares, [tier]: event.target.value } })} />
                    : <strong>{form.shares[tier]}</strong>}
                  <small>Share of a criterion&rsquo;s points, 0 to 1</small>
                </label>
              ))}
              <label className="da-cfg-field">
                <span>Material shortfall</span>
                {editable
                  ? <input className="text-input da-cfg-num" inputMode="decimal" value={form.materialShortfall} aria-label="Material shortfall" onChange={(event) => change({ materialShortfall: event.target.value })} />
                  : <strong>{form.materialShortfall}</strong>}
                <small>Short of the house by this share of a criterion&rsquo;s points is a Material drift</small>
              </label>
              <label className="da-cfg-field">
                <span>Material change</span>
                {editable
                  ? <input className="text-input da-cfg-num" inputMode="decimal" value={form.materialChange} aria-label="Material change" onChange={(event) => change({ materialChange: event.target.value })} />
                  : <strong>{form.materialChange}</strong>}
                <small>A figure the rubric does not score is material when it moves by this share against the lender</small>
              </label>
            </div>
          </section>

          <section className="dw-sec">
            <h3>Bands</h3>
            <div className="da-cfg-bandpair">
              <BandEditor title="Risk bands" unit="points short" bands={form.riskBands} editable={editable} onChange={(bands) => change({ riskBands: bands })} />
              <BandEditor title="Leakage bands" unit="turns of EBITDA" bands={form.leakageBands} editable={editable} onChange={(bands) => change({ leakageBands: bands })} />
            </div>
          </section>
        </>
      )}
      {!form && <p className="dw-empty">No playbook is published for this type of document.</p>}
      {editable && dirty && <p className="dw-meta">You have changes that are not saved.</p>}
    </div>
  );
}

function TargetRows({ pillar, list, form, editable, pillarHow, atTarget, onTarget }: {
  pillar: { code: string; label: string };
  list: FrameworkDefinition['criteria'];
  form: PlaybookForm;
  editable: boolean;
  pillarHow: () => Derivation;
  atTarget: (code: string) => number | null;
  onTarget: (code: string, tier: Exclude<Tier, 'ABSENT'>) => void;
}) {
  const points = list.reduce((sum, criterion) => sum + (atTarget(criterion.code) ?? 0), 0);
  return (
    <>
      <tr className="da-cfg-band">
        <th colSpan={4}>{pillar.label} · house <Derived name={`House points: ${pillar.label}`} how={pillarHow}>{round(points)}</Derived> of {list.reduce((sum, criterion) => sum + criterion.maxPoints, 0)}</th>
      </tr>
      {list.map((criterion) => {
        const target = form.targets[criterion.code];
        const value = atTarget(criterion.code);
        return (
          <tr key={criterion.code}>
            <td>{criterion.label}</td>
            <td>{criterion.maxPoints}</td>
            <td>
              {editable ? (
                <select className="text-input da-cfg-tier" value={target || ''} aria-label={`House target for ${criterion.label}`}
                  onChange={(event) => onTarget(criterion.code, event.target.value as Exclude<Tier, 'ABSENT'>)}>
                  {!target && <option value="">No target</option>}
                  {TARGET_TIERS.map((tier) => <option key={tier} value={tier}>{TIER_WORDS[tier]}: {criterion.tiers.find((item) => item.tier === tier)?.label || ''}</option>)}
                </select>
              ) : target ? `${TIER_WORDS[target]}: ${criterion.tiers.find((item) => item.tier === target)?.label || ''}` : <span className="dw-meta">No target</span>}
            </td>
            <td>
              {value === null ? <span className="dw-meta">—</span> : (
                <Derived name={`Points at target: ${criterion.label}`} how={() => ({
                  title: `Points at target: ${criterion.label}`,
                  value: String(value),
                  formula: 'The criterion\'s points times the share its target tier earns.',
                  rows: [{ label: 'Points', value: String(criterion.maxPoints) }, { label: 'Target tier', value: target ? TIER_WORDS[target] : '—' }, { label: 'Share', value: target ? form.shares[target] : '—' }],
                })}>{value}</Derived>
              )}
            </td>
          </tr>
        );
      })}
    </>
  );
}
