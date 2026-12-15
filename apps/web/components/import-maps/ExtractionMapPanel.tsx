'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { SourcePane, type SourceTarget } from '@/components/feeds/SourcePane';
import { usePublishTabs } from '@/lib/view-context';
import { withRule, type ExtractionRules, type FigurePath, type LineRule, type ColumnRule, type TableRule } from '@tapestrai/graphql/src/lib/financial-package/extraction-map';
import type { ExtractionMapDetail } from '@tapestrai/mcp-server/src/feeds/extraction-maps';
import { EXTRACTION_MAP_TABS, EXTRACTION_MAP_TAB_INFO, extractionMapTabs, type ExtractionMapTab } from '@tapestrai/mcp-server/src/feeds/extraction-map-tabs';

/**
 * One extraction map on the Import maps page: how a borrower's financial file
 * of one layout is read, from its pages to the fields of the borrower's
 * statements. A person's change to a line, column or table is kept on the map
 * as a new version and read by every later file of the layout.
 * docs/FINANCIAL_PACKAGES.md, "Extraction maps".
 */

export interface StatementField { code: string; name: string; section: string; derived: boolean }

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'That could not be done');
  return body as T;
}

const put = (body: unknown): RequestInit => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString()} ${count === 1 ? word : many}`;
const quarter = (end: string) => `Q${Math.ceil(Number(end.slice(5, 7)) / 3)} ${end.slice(0, 4)}`;
const BASIS_WORDS: Record<string, string> = { ACTUAL: 'actual', BUDGET: 'budget', FORECAST: 'forecast', UNDERWRITTEN: 'underwritten' };
const KIND_WORDS: Record<string, string> = { INCOME: 'Income statement', BALANCE: 'Balance sheet', CASH_FLOW: 'Cash flow', OTHER: 'Other' };
const HOW_WORDS: Record<string, string> = { name: 'its name', alias: 'a stored alias', synonym: 'another name for it', similar: 'nearly the same words', map: 'the extraction map' };
const USE_WORDS: Record<string, string> = { statement: 'Loaded', check: 'Check only', skip: 'Skipped' };

function amount(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e6) return `${(value / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 })}m`;
  if (abs >= 1e3) return `${(value / 1e3).toLocaleString(undefined, { maximumFractionDigits: 1 })}k`;
  return value.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function Figure({ name, how, children }: { name: string; how: () => Derivation; children: React.ReactNode }) {
  return <Derived name={name} how={how}>{children}</Derived>;
}

const sameRules = (a: ExtractionRules, b: ExtractionRules) => JSON.stringify(a) === JSON.stringify(b);

export function ExtractionMapPanel({ mapCode, fields, tab, onTab, onChanged }: {
  mapCode: string;
  fields: StatementField[];
  tab: ExtractionMapTab;
  onTab: (tab: ExtractionMapTab) => void;
  onChanged: () => void;
}) {
  const [map, setMap] = useState<ExtractionMapDetail | null>(null);
  const [draft, setDraft] = useState<ExtractionRules | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback((next: ExtractionMapDetail) => { setMap(next); setDraft(next.rules); setReason(''); }, []);
  useEffect(() => {
    let live = true;
    json<ExtractionMapDetail>(`/api/feeds/extraction-maps/${encodeURIComponent(mapCode)}`)
      .then((body) => { if (live) open(body); })
      .catch((caught) => { if (live) setError(caught instanceof Error ? caught.message : 'The map could not be read.'); });
    return () => { live = false; };
  }, [mapCode, open]);

  usePublishTabs(useMemo(() => extractionMapTabs(map), [map]));

  const act = async (name: string, body: unknown) => {
    setBusy(name);
    setError(null);
    try {
      open(await json<ExtractionMapDetail>(`/api/feeds/extraction-maps/${encodeURIComponent(mapCode)}`, put(body)));
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That could not be done.');
    } finally {
      setBusy(null);
    }
  };

  if (!map || !draft) return <section className="imap-panel">{error ? <p role="alert" className="imap-error">{error}</p> : <p className="imap-empty">Reading the map…</p>}</section>;

  const changed = !sameRules(map.rules, draft);
  const change = (next: Parameters<typeof withRule>[1]) => setDraft((current) => withRule(current, next));
  const counts = map.reading?.counts || null;
  const editable = tab === 'lines' || tab === 'periods';

  return (
    <section className="imap-panel" aria-label={map.name}>
      <header className="imap-head">
        <h2>{map.name}</h2>
        <p>Extraction map · {map.fileKind === 'DATA_WORKBOOK' ? 'data workbook' : map.fileKind === 'CERTIFICATE' ? 'compliance certificate' : 'financial package'}{map.issuer ? ` · ${map.issuer.name}` : ''}{map.reading?.fileName ? ` · last read over ${map.reading.fileName}` : ''}</p>
      </header>
      <div className="da-facts">
        <div className="da-fact">
          <span>Lines placed</span>
          <Figure name="Lines placed" how={() => ({ title: 'Lines placed', value: counts ? `${counts.placed} of ${counts.lines}` : '—', formula: 'Lines of the last file read that go to a field, against every line it prints. Left out: a person said the line is not needed. No field: a question for a person.', rows: counts ? [{ label: 'Go to a field', value: String(counts.placed) }, { label: 'Left out on purpose', value: String(counts.leftOut) }, { label: 'No field', value: String(counts.unplaced) }] : [] })}>
            <strong>{counts ? `${counts.placed} of ${counts.lines}` : '—'}</strong>
          </Figure>
          <small>{counts ? `${plural(counts.unplaced, 'line')} with no field` : 'Not read over a file yet'}</small>
        </div>
        <div className="da-fact">
          <span>Overrides</span>
          <Figure name="Overrides" how={() => ({ title: 'A person\'s overrides', value: String(map.overrides), formula: 'Tables, columns and lines a person set on the map. The reader decides everything else, the same way for every file.', rows: [{ label: 'Tables', value: String(map.rules.tables?.length || 0) }, { label: 'Columns', value: String(map.rules.columns?.length || 0) }, { label: 'Lines', value: String(map.rules.lines?.length || 0) }] })}>
            <strong>{map.overrides}</strong>
          </Figure>
          <small>{map.overrides ? 'Win over the reader\'s own choices' : 'The reader decides everything'}</small>
        </div>
        <div className="da-fact">
          <span>Version</span>
          <Figure name="Map version" how={() => ({ title: 'Map version', value: String(map.version), formula: 'Each change to the overrides, the name or the layout is a new version.', rows: map.versions.slice(0, 8).map((item) => ({ label: `Version ${item.version}`, sub: item.reason || undefined, value: `${day(item.changedAt)} · ${item.changedBy || 'Made by a read'}` })) })}>
            <strong>{map.version}</strong>
          </Figure>
          <small>{map.versions[0] ? `${map.versions[0].changedBy || 'Made by a read'}, ${day(map.versions[0].changedAt)}` : ''}</small>
        </div>
        <div className="da-fact">
          <span>Files read</span>
          <Figure name="Files read with this map" how={() => ({ title: 'Files read with this map', value: String(map.fileCount), formula: 'Files of this client whose latest read used this map.', rows: map.files.slice(0, 12).map((file) => ({ label: file.fileName, value: file.version ? `version ${file.version}` : '—', sub: day(file.receivedAt) })), more: Math.max(0, map.files.length - 12) })}>
            <strong>{map.fileCount}</strong>
          </Figure>
          <small>{map.lastReadAt ? `Last read ${day(map.lastReadAt)}` : 'Not read yet'}</small>
        </div>
      </div>

      <div className="da-tabs" role="tablist" aria-label="Map views">
        {EXTRACTION_MAP_TABS.map((key) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => onTab(key)}>
            {EXTRACTION_MAP_TAB_INFO[key].label}
          </button>
        ))}
      </div>

      {error && <p role="alert" className="imap-error">{error}</p>}
      {editable && changed && (
        <div className="imap-bar">
          <p><b>The overrides changed.</b> The next file of this layout is read the new way; files already loaded keep their figures.</p>
          <input className="imap-reason" value={reason} placeholder="Why the map is changing" aria-label="Why the map is changing" onChange={(event) => setReason(event.target.value)} />
          <button type="button" className="btn" disabled={busy !== null} onClick={() => { setDraft(map.rules); setReason(''); }}>Discard</button>
          <button type="button" className="btn btn-primary" disabled={busy !== null || !reason.trim()} title={reason.trim() ? undefined : 'Say why the map is changing'} onClick={() => void act('save', { rules: draft, reason })}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button>
        </div>
      )}

      {tab === 'extraction' && <ExtractionTab map={map} />}
      {tab === 'lines' && <LinesTab map={map} draft={draft} fields={fields} onChange={change} />}
      {tab === 'periods' && <PeriodsTab map={map} draft={draft} onChange={change} />}
      {tab === 'files' && <FilesTab map={map} />}
      {tab === 'history' && <HistoryTab map={map} busy={busy !== null} onRestore={(version, why) => void act('restore', { restore: version, reason: why })} />}
    </section>
  );
}

/* ------------------------------------------------------------ Extraction */

function pathHow(path: FigurePath): () => Derivation {
  return () => ({
    title: `${path.name}, ${quarter(path.statementEnd)} ${BASIS_WORDS[path.basis] || ''}`,
    value: amount(path.value),
    formula: `Read from "${path.line}" in the column "${path.column}" of ${path.tableTitle || 'a table'}${path.page != null ? ` on page ${path.page}` : ''}, and stored as ${path.name} on the borrower's ${BASIS_WORDS[path.basis] || ''} statement for the quarter to ${path.statementEnd}.${path.calculated ? ' The platform calculates this field: the figure is kept as reported beside its calculation, which is the value in use.' : ''}`,
    rows: [
      { label: 'Page', value: path.page == null ? 'Not paged' : String(path.page) },
      { label: 'Table', value: path.tableTitle || '—' },
      { label: 'Column', value: path.column || '—' },
      { label: 'Line', value: path.line },
      { label: 'Matched by', value: HOW_WORDS[path.how] || path.how },
      { label: 'Field', value: `${path.name} (${path.code})` },
    ],
  });
}

function ExtractionTab({ map }: { map: ExtractionMapDetail }) {
  const reading = map.reading;
  const paths = useMemo(() => reading?.paths || [], [reading]);
  const ends = useMemo(() => [...new Set(paths.map((path) => `${path.statementEnd}|${path.basis}`))].sort().reverse(), [paths]);
  const [period, setPeriod] = useState<string>('');
  const [picked, setPicked] = useState<number | null>(null);
  const chosen = period || ends[0] || '';
  const shown = paths.map((path, index) => ({ path, index })).filter(({ path }) => `${path.statementEnd}|${path.basis}` === chosen);
  // Figures grouped by the page and table they are printed in, in the file's order.
  const groups = useMemo(() => {
    const by = new Map<string, Array<{ path: FigurePath; index: number }>>();
    for (const item of shown) {
      const key = `${item.path.page ?? ''}|${item.path.tableTitle}`;
      by.set(key, [...(by.get(key) || []), item]);
    }
    return [...by.entries()];
  }, [shown]);
  const pickedPath = picked != null ? paths[picked] : shown[0]?.path || null;
  const target: SourceTarget | null = pickedPath?.box ? { box: { ...pickedPath.box, precision: 'cell' }, label: `${pickedPath.line} → ${pickedPath.name}` } : null;

  if (!reading) return <p className="imap-empty">This map has not read a file yet. It draws each figure's path once a file is read with it.</p>;
  return (
    <div className="xmap-extract">
      <div className="xmap-paths">
        <div className="xmap-paths-head">
          <label>
            Statement{' '}
            <select value={chosen} onChange={(event) => { setPeriod(event.target.value); setPicked(null); }} aria-label="Statement">
              {ends.map((key) => {
                const [end, basis] = key.split('|');
                return <option key={key} value={key}>{quarter(end)} {BASIS_WORDS[basis] || basis}</option>;
              })}
            </select>
          </label>
          <span className="imap-muted">{plural(shown.length, 'figure')}</span>
        </div>
        <div className="xmap-path-cols" aria-hidden>
          <span>Column</span><span>Line in the file</span><span>Field on the statement</span><span className="num">Value</span>
        </div>
        <div className="xmap-path-list">
          {groups.map(([key, items]) => (
            <section key={key} className="xmap-path-group" aria-label={items[0].path.tableTitle}>
              <h5>{items[0].path.page != null ? `Page ${items[0].path.page} · ` : ''}{items[0].path.tableTitle || 'Table'}</h5>
              <ol>
                {items.map(({ path, index }) => (
                  <li key={index}>
                    <button type="button" className={`xmap-path${pickedPath === path ? ' on' : ''}`} onClick={() => setPicked(index)}>
                      <span className="xmap-step">{path.column || '—'}</span>
                      <span className="xmap-step xmap-step-line">{path.line}</span>
                      <span className="xmap-step xmap-step-field">
                        <Figure name={path.name} how={pathHow(path)}>{path.name}</Figure>
                        {path.how !== 'name' && <small>by {HOW_WORDS[path.how] || path.how}</small>}
                      </span>
                      <span className="xmap-value num">
                        <Figure name={`${path.name} ${quarter(path.statementEnd)}`} how={pathHow(path)}>{amount(path.value)}</Figure>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          ))}
          {!shown.length && <p className="imap-empty">No figure loads onto this statement.</p>}
        </div>
      </div>
      <div className="xmap-source">
        {reading.instanceId && reading.fileName
          ? <SourcePane instanceId={reading.instanceId} fileName={reading.fileName} target={target} height={560} />
          : <p className="imap-empty">The file this map last read is not stored.</p>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ Lines */

function LinesTab({ map, draft, fields, onChange }: {
  map: ExtractionMapDetail;
  draft: ExtractionRules;
  fields: StatementField[];
  onChange: (change: Parameters<typeof withRule>[1]) => void;
}) {
  const lines = map.reading?.lines || [];
  const [query, setQuery] = useState('');
  const sections = useMemo(() => {
    const by = new Map<string, StatementField[]>();
    for (const field of fields) by.set(field.section, [...(by.get(field.section) || []), field]);
    return [...by.entries()];
  }, [fields]);
  if (!map.reading) return <p className="imap-empty">This map has not read a file yet.</p>;
  const ruleOf = (table: string, key: string): LineRule | undefined => (draft.lines || []).find((rule) => rule.label === key && ((rule.table ?? null) === table || rule.table == null));
  const needle = query.trim().toLowerCase();
  const ordered = [...lines]
    .filter((line) => !needle || `${line.clean} ${line.name || ''}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(Boolean(a.code) || a.leftOut) - Number(Boolean(b.code) || b.leftOut) || (a.page ?? 0) - (b.page ?? 0));
  return (
    <>
      <div className="xmap-toolbar">
        <input type="search" className="imap-reason" value={query} placeholder="Find a line or field" aria-label="Find a line or field" onChange={(event) => setQuery(event.target.value)} />
        <span className="imap-muted">Lines with no field first. A change applies to the next file of this layout.</span>
      </div>
      <div className="imap-frame">
        <table className="imap-table xmap-lines">
          <colgroup><col className="c-line" /><col className="c-page" /><col className="c-field" /><col className="c-how" /><col className="c-flip" /></colgroup>
          <thead><tr><th scope="col">Line as printed</th><th scope="col" className="num">Page</th><th scope="col">Goes to</th><th scope="col">How</th><th scope="col">Sign</th></tr></thead>
          <tbody>
            {ordered.map((line, index) => {
              const rule = ruleOf(line.table, line.key);
              const value = rule ? (rule.code ?? '__left') : (line.leftOut ? '__left' : line.code || '');
              const edited = JSON.stringify(rule || null) !== JSON.stringify((map.rules.lines || []).find((one) => one.label === line.key && ((one.table ?? null) === line.table || one.table == null)) || null);
              const set = (next: string) => {
                if (next === '__reader') onChange({ kind: 'clear-line', table: line.table, label: line.key });
                else onChange({ kind: 'line', rule: { table: line.table, label: line.key, code: next === '__left' ? null : next, ...(rule?.flip ? { flip: true } : {}) } });
              };
              const how = (): Derivation => ({
                title: `"${line.clean}"`,
                value: line.name || (line.leftOut ? 'Left out' : 'No field'),
                formula: line.overridden ? 'Set by a person on this map.' : line.code ? `The reader matched it by ${HOW_WORDS[line.how || ''] || line.how}${line.confidence != null ? `, ${Math.round(line.confidence * 100)}% sure` : ''}.` : 'No statement field holds it, so it is not loaded.',
                rows: [{ label: 'Table', value: line.table }, { label: 'Figures loaded', value: String(line.loads) }],
              });
              return (
                <tr key={`${line.table}|${line.key}|${index}`} className={`${edited ? 'edited' : ''} ${!line.code && !line.leftOut ? 'unmatched' : ''}`}>
                  <th scope="row">{line.clean}{line.label !== line.clean && <small>{line.label}</small>}</th>
                  <td className="num">{line.page ?? '—'}</td>
                  <td>
                    <select value={value} aria-label={`Field for ${line.clean}`} onChange={(event) => set(event.target.value)}>
                      {!line.code && !line.leftOut && !rule && <option value="">No field</option>}
                      {rule && <option value="__reader">Back to the reader's choice</option>}
                      <option value="__left">Left out on purpose</option>
                      {sections.map(([section, group]) => (
                        <optgroup key={section} label={section}>
                          {group.map((field) => <option key={field.code} value={field.code}>{field.name}{field.derived ? ' (calculated)' : ''}</option>)}
                        </optgroup>
                      ))}
                    </select>
                  </td>
                  <td>
                    <Figure name={`How "${line.clean}" was placed`} how={how}>
                      {line.overridden ? 'The map' : line.code ? `${HOW_WORDS[line.how || ''] || line.how}${line.confidence != null && line.confidence < 1 ? ` · ${Math.round(line.confidence * 100)}%` : ''}` : line.leftOut ? 'Left out' : 'No field'}
                    </Figure>
                  </td>
                  <td>
                    <label className="xmap-check">
                      <input type="checkbox" checked={Boolean(rule?.flip)} disabled={!rule?.code && !line.code} onChange={(event) => onChange({ kind: 'line', rule: { table: line.table, label: line.key, code: rule ? rule.code : line.code, ...(event.target.checked ? { flip: true } : {}) } })} />
                      Flip
                    </label>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ------------------------------------------------------------ Periods */

function PeriodsTab({ map, draft, onChange }: { map: ExtractionMapDetail; draft: ExtractionRules; onChange: (change: Parameters<typeof withRule>[1]) => void }) {
  if (!map.reading) return <p className="imap-empty">This map has not read a file yet.</p>;
  const tableRule = (key: string): TableRule | undefined => (draft.tables || []).find((rule) => rule.key === key);
  const columnRule = (table: string, index: number): ColumnRule | undefined => (draft.columns || []).find((rule) => rule.table === table && rule.index === index);
  return (
    <>
      <section className="xmap-section">
        <h4>Tables</h4>
        <div className="imap-frame">
          <table className="imap-table xmap-tables">
            <colgroup><col className="c-title" /><col className="c-page" /><col className="c-kind" /><col className="c-scale" /><col className="c-skip" /></colgroup>
            <thead><tr><th scope="col">Table</th><th scope="col" className="num">Page</th><th scope="col">Statement</th><th scope="col">Scale</th><th scope="col">Read</th></tr></thead>
            <tbody>
              {map.reading.tables.map((table, index) => {
                const rule = tableRule(table.key);
                const setRule = (patch: Partial<TableRule>) => {
                  const next = { ...(rule || { key: table.key }), ...patch };
                  if (!next.skip && !next.kind && !next.scaleText) onChange({ kind: 'clear-table', key: table.key });
                  else onChange({ kind: 'table', rule: next });
                };
                return (
                  <tr key={`${table.key}|${index}`} className={rule ? 'edited' : ''}>
                    <th scope="row">{table.title || table.key}</th>
                    <td className="num">{table.page ?? '—'}</td>
                    <td>
                      <select value={rule?.kind || ''} aria-label={`Statement for ${table.title}`} onChange={(event) => setRule({ kind: (event.target.value || undefined) as TableRule['kind'] })}>
                        <option value="">{KIND_WORDS[table.kind] || table.kind} (as read)</option>
                        {Object.entries(KIND_WORDS).map(([code, words]) => <option key={code} value={code}>{words}</option>)}
                      </select>
                    </td>
                    <td>
                      <select value={rule?.scaleText || ''} aria-label={`Scale for ${table.title}`} onChange={(event) => setRule({ scaleText: event.target.value || undefined })}>
                        <option value="">{table.scale === 1 ? 'As printed' : table.scale === 1000 ? 'Thousands' : table.scale === 1e6 ? 'Millions' : `× ${table.scale}`} (as read)</option>
                        <option value="as printed in units">As printed</option>
                        <option value="$ in thousands">Thousands</option>
                        <option value="$ in millions">Millions</option>
                      </select>
                    </td>
                    <td>
                      <label className="xmap-check">
                        <input type="checkbox" checked={!rule?.skip} onChange={(event) => setRule({ skip: event.target.checked ? undefined : true })} />
                        {rule?.skip ? 'Skipped' : `${plural(table.lines, 'line')}`}
                      </label>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section className="xmap-section">
        <h4>Columns</h4>
        <div className="imap-frame">
          <table className="imap-table xmap-columns">
            <colgroup><col className="c-col" /><col className="c-period" /><col className="c-basis" /><col className="c-use" /><col className="c-why" /></colgroup>
            <thead><tr><th scope="col">Column</th><th scope="col">Period</th><th scope="col">Basis</th><th scope="col">Used as</th><th scope="col">Why</th></tr></thead>
            <tbody>
              {map.reading.columns.map((column, index) => {
                const rule = columnRule(column.table, column.index);
                const setRule = (patch: Partial<ColumnRule>) => {
                  const next = { ...(rule || { table: column.table, index: column.index, heading: column.heading }), ...patch };
                  if (!next.use && !next.basis) onChange({ kind: 'clear-column', table: column.table, index: column.index });
                  else onChange({ kind: 'column', rule: next });
                };
                return (
                  <tr key={`${column.table}|${column.index}|${index}`} className={rule ? 'edited' : ''}>
                    <th scope="row">{column.label || `Column ${column.index + 1}`}<small>{column.table}</small></th>
                    <td>{column.end ? `${column.measure === 'POINT' ? 'At' : column.measure === 'QUARTER' ? 'Quarter to' : column.measure} ${column.end}` : '—'}</td>
                    <td>
                      <select value={rule?.basis || ''} aria-label={`Basis of ${column.label}`} onChange={(event) => setRule({ basis: (event.target.value || undefined) as ColumnRule['basis'] })}>
                        <option value="">{(BASIS_WORDS[column.basis] || column.basis).replace(/^./, (first) => first.toUpperCase())} (as read)</option>
                        <option value="ACTUAL">Actual</option>
                        <option value="BUDGET">Budget</option>
                        <option value="FORECAST">Forecast</option>
                        <option value="UNDERWRITTEN">Underwritten</option>
                      </select>
                    </td>
                    <td>
                      <select value={rule?.use || ''} aria-label={`Use of ${column.label}`} onChange={(event) => setRule({ use: (event.target.value || undefined) as ColumnRule['use'] })}>
                        <option value="">{USE_WORDS[column.use]} (as read)</option>
                        <option value="statement">Loaded</option>
                        <option value="check">Check only</option>
                        <option value="skip">Skipped</option>
                      </select>
                    </td>
                    <td className="imap-muted">{column.why}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/* ------------------------------------------------------------ Files and History */

function FilesTab({ map }: { map: ExtractionMapDetail }) {
  if (!map.files.length) return <p className="imap-empty">No file has been read with this map yet.</p>;
  return (
    <div className="imap-frame">
      <table className="imap-table">
        <thead><tr><th scope="col">File</th><th scope="col">Received</th><th scope="col" className="num">Version</th><th scope="col">Status</th></tr></thead>
        <tbody>
          {map.files.map((file) => (
            <tr key={file.instanceId}>
              <th scope="row"><a href={`/imports?file=${encodeURIComponent(file.instanceId)}`}>{file.fileName}</a></th>
              <td>{day(file.receivedAt)}</td>
              <td className="num">
                <Figure name={`${file.fileName}: map version`} how={() => ({ title: `${file.fileName}: map version`, value: file.version ? String(file.version) : '—', formula: file.version && file.version < map.version ? 'Read with an earlier version, before the latest change. Its figures stay as they were loaded.' : 'Read with the current version.', rows: [] })}>
                  {file.version ?? '—'}
                </Figure>
              </td>
              <td>{file.status || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HistoryTab({ map, busy, onRestore }: { map: ExtractionMapDetail; busy: boolean; onRestore: (version: number, why: string) => void }) {
  const [why, setWhy] = useState<Record<number, string>>({});
  return (
    <div className="imap-frame">
      <table className="imap-table">
        <thead><tr><th scope="col" className="num">Version</th><th scope="col">When and who</th><th scope="col">What changed</th><th scope="col">Restore</th></tr></thead>
        <tbody>
          {map.versions.map((version) => (
            <tr key={version.version}>
              <td className="num">{version.version}</td>
              <td>{day(version.changedAt)}<span className="imap-muted"> · {version.changedBy || 'Made by a read'}</span>{version.reason && <div className="imap-muted">{version.reason}</div>}</td>
              <td><ul className="imap-changes">{version.changes.map((line, index) => <li key={index}>{line}</li>)}</ul></td>
              <td>
                {version.version !== map.version && (
                  <span className="imap-restore">
                    <input value={why[version.version] || ''} placeholder="Why" aria-label={`Why restore version ${version.version}`} onChange={(event) => setWhy((all) => ({ ...all, [version.version]: event.target.value }))} />
                    <button type="button" className="btn" disabled={busy} onClick={() => onRestore(version.version, why[version.version] || '')}>Restore</button>
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
