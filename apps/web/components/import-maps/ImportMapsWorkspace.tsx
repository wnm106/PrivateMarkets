'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { TRANSFORM_CHIPS, TargetSelect, fieldLabel, groupTargets, namesAsIdentity } from '@/components/feeds/column-controls';
import { changeText } from '@/components/feeds/MapChoice';
import { usePublishTabs } from '@/lib/view-context';
import { useSurfaceNav } from '@/lib/surface-nav';
import { TRANSFORM_OPTIONS, applyTarget, suggestListValues, targetKey, type ColumnAssignment, type MappingTarget } from '@/lib/feeds/suggest';
import type { ImportMapDetail, ImportMapSummary } from '@tapestrai/mcp-server/src/feeds/import-maps';
import { columnState, compareColumns } from '@tapestrai/mcp-server/src/feeds/map-compare';
import { IMPORT_MAP_TABS, IMPORT_MAP_TAB_INFO, importMapTabs, listOf, policyWords, valueRows, type ImportMapTab } from '@tapestrai/mcp-server/src/feeds/import-map-tabs';
import type { AbsenceScope } from '@tapestrai/mcp-server/src/feeds/absence';
import type { ExtractionMapSummary } from '@tapestrai/mcp-server/src/feeds/extraction-maps';
import { EXTRACTION_MAP_TABS, type ExtractionMapTab } from '@tapestrai/mcp-server/src/feeds/extraction-map-tabs';
import { ExtractionMapPanel, type StatementField } from './ExtractionMapPanel';
import type { NewFieldSummary } from '@tapestrai/mcp-server/src/feeds/new-fields';
import { NEW_FIELD_TABS, VERDICT_LABEL, type NewFieldTab } from '@tapestrai/mcp-server/src/feeds/new-field-tabs';
import { NewFieldPanel } from './NewFieldPanel';

/**
 * Import maps: the saved maps a client's files are read with. Pick a map in the
 * tree, then a view of it in the tabs: where each column goes, how list values
 * are read, the files loaded with it, and its history. Every change is a new
 * version with who and why. docs/IMPORT_MAPS.md, docs/NAVIGATION.md.
 */

type ListCatalog = { listCode: string; values: { code: string; label: string; synonyms?: string[] | null }[] }[];
interface Catalog { maps: ImportMapSummary[]; targets: MappingTarget[]; lists: ListCatalog }
interface Extraction { maps: ExtractionMapSummary[]; fields: StatementField[] }
interface NewFields { fields: NewFieldSummary[]; canDecide: boolean; canShare: boolean }

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'That could not be done');
  return body as T;
}

const post = (body: unknown, method = 'POST'): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString()} ${count === 1 ? word : many}`;
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

function Figure({ name, how, children }: { name: string; how: () => Derivation; children: React.ReactNode }) {
  return <Derived name={name} how={how}>{children}</Derived>;
}

export function ImportMapsWorkspace() {
  const pathname = usePathname();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mapCode, setMapCode] = useState<string | null>(null);
  const [tab, setOpenTab] = useState<ImportMapTab>('columns');
  const [xtab, setOpenXtab] = useState<ExtractionMapTab>('extraction');
  const [extraction, setExtraction] = useState<Extraction | null>(null);
  const [query, setQuery] = useState('');
  const [newFields, setNewFields] = useState<NewFields | null>(null);
  const [fieldId, setFieldId] = useState<string | null>(null);
  const [ftab, setOpenFtab] = useState<NewFieldTab>('match');

  // The map or new field and the tab are in the URL (?map=…&tab=… or ?field=…&tab=…), so a link or a reload returns to them.
  const writeUrl = useCallback((next: { map?: string | null; field?: string | null; tab?: string }) => {
    const params = new URLSearchParams(window.location.search);
    if (next.map !== undefined) { if (next.map) params.set('map', next.map); else params.delete('map'); }
    if (next.field !== undefined) { if (next.field) params.set('field', next.field); else params.delete('field'); }
    if (next.tab) params.set('tab', next.tab);
    window.history.replaceState(window.history.state, '', `${pathname}?${params.toString()}`);
  }, [pathname]);

  const loadCatalog = useCallback(async () => {
    try {
      const body = await json<Catalog>('/api/feeds/import-maps');
      setCatalog(body);
      setError(null);
      return body;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The import maps could not be read.');
      return null;
    }
  }, []);

  const loadExtraction = useCallback(async () => {
    try {
      const body = await json<Extraction>('/api/feeds/extraction-maps');
      setExtraction(body);
      return body;
    } catch {
      // Without the extraction maps the file maps still show.
      setExtraction({ maps: [], fields: [] });
      return null;
    }
  }, []);

  const loadNewFields = useCallback(async () => {
    try {
      const body = await json<NewFields>('/api/feeds/new-fields');
      setNewFields(body);
      return body;
    } catch {
      // Without the queue the maps still show.
      setNewFields({ fields: [], canDecide: false, canShare: false });
      return null;
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (askedTabIsField(params.get('tab'))) setOpenFtab(params.get('tab') as NewFieldTab);
    const askedField = params.get('field');
    void loadNewFields().then((body) => {
      if (askedField && body?.fields.some((one) => one.id === askedField)) setFieldId(askedField);
    });
    const askedTab = params.get('tab');
    if (askedTab && (IMPORT_MAP_TABS as readonly string[]).includes(askedTab)) setOpenTab(askedTab as ImportMapTab);
    if (askedTab && (EXTRACTION_MAP_TABS as readonly string[]).includes(askedTab)) setOpenXtab(askedTab as ExtractionMapTab);
    void Promise.all([loadCatalog(), loadExtraction()]).then(([body, extracted]) => {
      const asked = params.get('map');
      const first = body?.maps.find((map) => map.mapCode === asked)?.mapCode ?? extracted?.maps.find((map) => map.mapCode === asked)?.mapCode ?? body?.maps[0]?.mapCode ?? extracted?.maps[0]?.mapCode ?? null;
      setMapCode(first);
      if (first && first !== asked && !askedField) writeUrl({ map: first });
    });
  }, [loadCatalog, loadExtraction, loadNewFields, writeUrl]);

  const pick = (code: string) => { setMapCode(code); setFieldId(null); writeUrl({ map: code, field: null }); };
  const pickField = (id: string) => { setFieldId(id); writeUrl({ field: id, map: null }); };
  const setFtab = (next: NewFieldTab) => { setOpenFtab(next); writeUrl({ tab: next }); };
  const setTab = (next: ImportMapTab) => { setOpenTab(next); writeUrl({ tab: next }); };
  const setXtab = (next: ExtractionMapTab) => { setOpenXtab(next); writeUrl({ tab: next }); };

  const selectedExtraction = extraction?.maps.find((map) => map.mapCode === mapCode) || null;
  const selected = catalog?.maps.find((map) => map.mapCode === mapCode) || selectedExtraction || null;
  const selectedField = fieldId ? newFields?.fields.find((one) => one.id === fieldId) || null : null;
  useSurfaceNav(selectedField ? [{ label: 'Import maps', href: '/maps' }, { label: `New field: ${selectedField.wording}` }] : selected ? [{ label: 'Import maps', href: '/maps' }, { label: selected.name }] : [{ label: 'Import maps' }]);

  return (
    <div className="view-fade">
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: '#1b3a4b' }} />
          <div>
            <div className="page-title">Import maps</div>
            <div className="page-meta">Where each column of a file goes, saved from confirmed loads · <Link href="/imports">Load data</Link></div>
          </div>
        </div>
      </div>
      {error && <div className="filter-bar" role="alert" style={{ color: '#b42318', borderColor: '#f0c2bc' }}>{error}</div>}
      <div className="imap-shell">
        <MapTree maps={catalog?.maps || null} extraction={extraction?.maps || null} newFields={newFields?.fields || null} selected={fieldId ? null : mapCode} selectedField={fieldId} query={query} onQuery={setQuery} onPick={pick} onPickField={pickField} />
        {fieldId && newFields ? (
          <NewFieldPanel
            key={fieldId}
            id={fieldId}
            tab={ftab}
            onTab={setFtab}
            canDecide={newFields.canDecide}
            canShare={newFields.canShare}
            onChanged={() => void loadNewFields()}
          />
        ) : selectedExtraction && extraction ? (
          <ExtractionMapPanel
            key={selectedExtraction.mapCode}
            mapCode={selectedExtraction.mapCode}
            fields={extraction.fields}
            tab={xtab}
            onTab={setXtab}
            onChanged={() => void loadExtraction()}
          />
        ) : catalog && mapCode ? (
          <MapPanel
            key={mapCode}
            mapCode={mapCode}
            targets={catalog.targets}
            lists={catalog.lists}
            tab={tab}
            onTab={setTab}
            onChanged={() => void loadCatalog()}
          />
        ) : catalog ? (
          <p className="imap-empty">No saved maps yet. A map is saved when a file is loaded on <Link href="/imports">Load data</Link>.</p>
        ) : (
          <p className="imap-empty">Reading the maps…</p>
        )}
      </div>
    </div>
  );
}

const askedTabIsField = (tab: string | null) => !!tab && (NEW_FIELD_TABS as readonly string[]).includes(tab);

function MapTree({ maps, extraction, newFields, selected, selectedField, query, onQuery, onPick, onPickField }: {
  maps: ImportMapSummary[] | null;
  extraction: ExtractionMapSummary[] | null;
  newFields: NewFieldSummary[] | null;
  selectedField: string | null;
  onPickField: (id: string) => void;
  selected: string | null;
  query: string;
  onQuery: (value: string) => void;
  onPick: (code: string) => void;
}) {
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const needle = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const byGroup = new Map<string, ImportMapSummary[]>();
    for (const map of maps || []) {
      if (needle && !`${map.name} ${map.kindLabel} ${map.sourceName || ''}`.toLowerCase().includes(needle)) continue;
      const group = map.sourceName || 'No source';
      byGroup.set(group, [...(byGroup.get(group) || []), map]);
    }
    return [...byGroup.entries()].sort(([left], [right]) => left.localeCompare(right));
  }, [maps, needle]);
  // Extraction maps of borrower financial files, borrower by borrower.
  const borrowers = useMemo(() => {
    const byBorrower = new Map<string, ExtractionMapSummary[]>();
    for (const map of extraction || []) {
      const group = map.issuer?.name || 'No borrower';
      if (needle && !`${map.name} ${group}`.toLowerCase().includes(needle)) continue;
      byBorrower.set(group, [...(byBorrower.get(group) || []), map]);
    }
    return [...byBorrower.entries()].sort(([left], [right]) => left.localeCompare(right));
  }, [extraction, needle]);
  // Wordings from files that match no field, by record type, open ones first.
  const wordings = useMemo(() => {
    const byType = new Map<string, NewFieldSummary[]>();
    for (const one of newFields || []) {
      if (needle && !`${one.wording} ${one.domainCode}`.toLowerCase().includes(needle)) continue;
      byType.set(one.domainCode, [...(byType.get(one.domainCode) || []), one]);
    }
    const order = (one: NewFieldSummary) => (one.status === 'open' ? 0 : 1);
    return [...byType.entries()]
      .map(([type, rows]) => [type, rows.sort((x, y) => order(x) - order(y) || y.sightings - x.sightings)] as const)
      .sort(([left], [right]) => left.localeCompare(right));
  }, [newFields, needle]);

  return (
    <nav className="imap-tree" aria-label="Saved import maps">
      <div className="imap-tree-head">
        <h2>File maps</h2>
        <input type="search" value={query} placeholder="Find a map" aria-label="Find a map" onChange={(event) => onQuery(event.target.value)} />
      </div>
      {!maps && <p className="imap-tree-note">Reading the maps…</p>}
      {maps && groups.length === 0 && <p className="imap-tree-note">{needle ? 'No map matches.' : 'No saved maps yet.'}</p>}
      <ul role="tree" aria-label="Maps by source">
        {groups.map(([group, rows]) => {
          const open = needle ? true : !closed[group];
          return (
            <li key={group} role="treeitem" aria-expanded={open} aria-selected={false}>
              <button type="button" className="imap-tree-group" onClick={() => setClosed((all) => ({ ...all, [group]: open }))}>
                <span aria-hidden>{open ? '▾' : '▸'}</span>
                <span className="imap-tree-name">{group}</span>
                <Figure
                  name={`${group}: maps`}
                  how={() => ({ title: `${group}: maps`, value: String(rows.length), formula: `Saved maps whose loads are stamped with the source ${group}.`, rows: rows.map((map) => ({ label: map.name, value: plural(map.fileCount, 'file') })) })}
                >
                  <span className="imap-tree-count">{rows.length}</span>
                </Figure>
              </button>
              {open && (
                <ul role="group">
                  {rows.map((map) => {
                    const active = map.mapCode === selected;
                    return (
                      <li key={map.mapCode} role="treeitem" aria-selected={active}>
                        <button type="button" className={`imap-tree-map${active ? ' on' : ''}`} aria-current={active ? 'page' : undefined} onClick={() => onPick(map.mapCode)}>
                          <span className="imap-tree-name">{map.name}</span>
                          {map.shared && <span className="imap-tag">Shared</span>}
                          <small>
                            {map.columnsPreview && <span className="imap-tree-cols">{map.columnsPreview}</span>}
                            {map.kindLabel} · version {map.version} ·{' '}
                            <Figure
                              name={`${map.name}: files`}
                              how={() => ({ title: `${map.name}: files loaded`, value: String(map.fileCount), formula: 'Files of this client read with this map, whatever their status.', rows: [{ label: 'Last loaded', value: day(map.lastLoadedAt) }] })}
                            >
                              {plural(map.fileCount, 'file')}
                            </Figure>
                          </small>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <div className="imap-tree-head xmap-tree-head">
        <h2>Financial extraction maps</h2>
      </div>
      {!extraction && <p className="imap-tree-note">Reading the extraction maps…</p>}
      {extraction && borrowers.length === 0 && <p className="imap-tree-note">{needle ? 'No map matches.' : 'None yet. A borrower\'s financial file gets one when it is read.'}</p>}
      <ul role="tree" aria-label="Extraction maps by borrower">
        {borrowers.map(([group, rows]) => {
          const key = `x:${group}`;
          const open = needle ? true : !closed[key];
          return (
            <li key={key} role="treeitem" aria-expanded={open} aria-selected={false}>
              <button type="button" className="imap-tree-group" onClick={() => setClosed((all) => ({ ...all, [key]: open }))}>
                <span aria-hidden>{open ? '▾' : '▸'}</span>
                <span className="imap-tree-name">{group}</span>
                <Figure name={`${group}: extraction maps`} how={() => ({ title: `${group}: extraction maps`, value: String(rows.length), formula: 'Extraction maps made from this borrower\'s files, one per file layout.', rows: rows.map((map) => ({ label: map.name, value: plural(map.fileCount, 'file') })) })}>
                  <span className="imap-tree-count">{rows.length}</span>
                </Figure>
              </button>
              {open && (
                <ul role="group">
                  {rows.map((map) => {
                    const active = map.mapCode === selected;
                    return (
                      <li key={map.mapCode} role="treeitem" aria-selected={active}>
                        <button type="button" className={`imap-tree-map${active ? ' on' : ''}`} aria-current={active ? 'page' : undefined} onClick={() => onPick(map.mapCode)}>
                          <span className="imap-tree-name">{map.name}</span>
                          <small>
                            {map.counts ? `${map.counts.placed} of ${map.counts.lines} lines placed · ` : ''}version {map.version} ·{' '}
                            <Figure name={`${map.name}: files`} how={() => ({ title: `${map.name}: files read`, value: String(map.fileCount), formula: 'Files of this client whose latest read used this map.', rows: [{ label: 'Last read', value: day(map.lastReadAt) }] })}>
                              {plural(map.fileCount, 'file')}
                            </Figure>
                          </small>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <div className="imap-tree-head xmap-tree-head">
        <h2>New fields</h2>
      </div>
      {!newFields && <p className="imap-tree-note">Reading the new fields…</p>}
      {newFields && wordings.length === 0 && <p className="imap-tree-note">{needle ? 'No wording matches.' : 'None yet. A column or line that matches no field shows here.'}</p>}
      <ul role="tree" aria-label="New fields by record type">
        {wordings.map(([type, rows]) => {
          const key = `f:${type}`;
          const open = needle ? true : !closed[key];
          const waiting = rows.filter((one) => one.status === 'open').length;
          return (
            <li key={key} role="treeitem" aria-expanded={open} aria-selected={false}>
              <button type="button" className="imap-tree-group" onClick={() => setClosed((all) => ({ ...all, [key]: open }))}>
                <span aria-hidden>{open ? '▾' : '▸'}</span>
                <span className="imap-tree-name">{type}</span>
                <Figure name={`${type}: new fields`} how={() => ({ title: `${type}: wordings that match no field`, value: `${waiting} open`, formula: 'Columns and lines from this client\'s files that no field held, open first. Decided ones stay listed with their decision.', rows: rows.slice(0, 12).map((one) => ({ label: one.wording, value: one.statusLabel, sub: plural(one.sightings, 'file') })), more: Math.max(0, rows.length - 12) })}>
                  <span className="imap-tree-count">{waiting ? `${waiting} open` : rows.length}</span>
                </Figure>
              </button>
              {open && (
                <ul role="group">
                  {rows.map((one) => {
                    const active = one.id === selectedField;
                    return (
                      <li key={one.id} role="treeitem" aria-selected={active}>
                        <button type="button" className={`imap-tree-map${active ? ' on' : ''}`} aria-current={active ? 'page' : undefined} onClick={() => onPickField(one.id)}>
                          <span className="imap-tree-name">{one.wording}</span>
                          <small>
                            <Figure name={`${one.wording}: status`} how={() => ({ title: one.wording, value: one.statusLabel, formula: 'Open until a reviewer decides. The suggestion is the duplicate check\'s.', rows: [{ label: 'Files', value: String(one.sightings) }, { label: 'Suggested', value: one.verdict ? `${VERDICT_LABEL[one.verdict] || one.verdict}${one.suggested ? `: ${one.suggested}` : ''}` : 'Not checked' }, { label: 'Last seen', value: day(one.lastSeenAt) }] })}>
                              {one.statusLabel}
                            </Figure>
                            {' · '}{plural(one.sightings, 'file')}
                            {one.status === 'open' && one.suggested ? ` · like ${one.suggested}` : one.decidedField ? ` · ${one.decidedField}` : ''}
                          </small>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function MapPanel({ mapCode, targets, lists, tab, onTab, onChanged }: {
  mapCode: string;
  targets: MappingTarget[];
  lists: ListCatalog;
  tab: ImportMapTab;
  onTab: (tab: ImportMapTab) => void;
  onChanged: () => void;
}) {
  const [map, setMap] = useState<ImportMapDetail | null>(null);
  const [draft, setDraft] = useState<ColumnAssignment[] | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback((next: ImportMapDetail) => { setMap(next); setDraft(next.columns); setReason(''); }, []);
  useEffect(() => {
    let live = true;
    json<ImportMapDetail>(`/api/feeds/import-maps/${encodeURIComponent(mapCode)}`)
      .then((body) => { if (live) open(body); })
      .catch((caught) => { if (live) setError(caught instanceof Error ? caught.message : 'The map could not be read.'); });
    return () => { live = false; };
  }, [mapCode, open]);

  usePublishTabs(useMemo(() => importMapTabs(map, targets, lists), [map, targets, lists]));

  const changes = useMemo(() => (map && draft ? compareColumns(map.columns, draft) : []), [map, draft]);
  const act = async (name: string, work: () => Promise<ImportMapDetail>) => {
    setBusy(name);
    setError(null);
    try {
      open(await work());
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That could not be done.');
    } finally {
      setBusy(null);
    }
  };
  const save = () => act('save', () => json(`/api/feeds/import-maps/${encodeURIComponent(mapCode)}`, post({ columns: draft, reason }, 'PUT')));
  const copy = () => act('copy', () => json(`/api/feeds/import-maps/${encodeURIComponent(mapCode)}/copy`, post({})));
  const restore = (version: number, why: string) => act('restore', () => json(`/api/feeds/import-maps/${encodeURIComponent(mapCode)}/restore`, post({ version, reason: why })));
  const saveScope = (scope: AbsenceScope | null, why: string) => act('scope', () => json(`/api/feeds/import-maps/${encodeURIComponent(mapCode)}/scope`, post({ scope, reason: why }, 'PUT')));
  const change = (index: number, next: ColumnAssignment) => setDraft((current) => (current ? current.map((item, at) => (at === index ? next : item)) : current));

  if (!map || !draft) return <section className="imap-panel">{error ? <p role="alert" className="imap-error">{error}</p> : <p className="imap-empty">Reading the map…</p>}</section>;

  const loaded = map.columns.filter((column) => column.role !== 'ignore').length;
  const earlier = map.files.filter((file) => file.mapVersion !== null && file.mapVersion < map.version).length;
  const editable = !map.shared && (tab === 'columns' || tab === 'values');

  return (
    <section className="imap-panel" aria-label={map.name}>
      <header className="imap-head">
        <h2>{map.name} {map.shared && <span className="imap-tag">Shared</span>}</h2>
        <p>{map.kindLabel}{map.sourceName ? ` · loads as ${map.sourceName}` : ''} · {map.description}</p>
      </header>
      <div className="da-facts">
        <div className="da-fact">
          <span>Columns</span>
          <Figure name="Columns loaded" how={() => ({ title: 'Columns loaded', value: `${loaded} of ${map.columns.length}`, formula: 'Columns this map stores on a field, against every column it knows. The rest are read and not loaded.', rows: map.columns.map((column) => ({ label: column.sourceColumn, value: fieldLabel(column, targets) })) })}>
            <strong>{loaded} of {map.columns.length} loaded</strong>
          </Figure>
          <small>{plural(map.coreHeaders.length, 'core column')}</small>
        </div>
        <div className="da-fact">
          <span>Version</span>
          <Figure name="Map version" how={() => ({ title: 'Map version', value: String(map.version), formula: 'Each change to where a column goes, how it is cleaned up or how its values are read is a new version.', rows: map.versions.slice(0, 8).map((item) => ({ label: `Version ${item.version}`, sub: item.reason || undefined, value: `${day(item.changedAt)} · ${item.changedBy || 'Saved by a load'}` })) })}>
            <strong>{map.version}</strong>
          </Figure>
          <small>{map.changedBy ? `${map.changedBy}, ${day(map.updatedAt)}` : `Saved by a load, ${day(map.updatedAt)}`}</small>
        </div>
        <div className="da-fact">
          <span>Files loaded</span>
          <Figure name="Files loaded with this map" how={() => ({ title: 'Files loaded with this map', value: String(map.fileCount), formula: 'Files of this client read with this map.', rows: map.files.slice(0, 12).map((file) => ({ label: file.fileName, value: file.mapVersion ? `version ${file.mapVersion}` : '—', sub: day(file.receivedAt) })), more: Math.max(0, map.files.length - 12) })}>
            <strong>{map.fileCount}</strong>
          </Figure>
          <small>{earlier ? `${plural(earlier, 'file')} read with an earlier version` : 'All read with this version or before versions were kept'}</small>
        </div>
        <div className="da-fact">
          <span>Last load</span>
          <Figure name="Last load" how={() => ({ title: 'Last load', value: day(map.lastLoadedAt), formula: 'When the latest load of a file read with this map finished.', rows: map.latestFile ? [{ label: map.latestFile.fileName, value: day(map.lastLoadedAt) }] : [] })}>
            <strong>{day(map.lastLoadedAt)}</strong>
          </Figure>
          <small>{map.latestFile?.fileName || 'Nothing loaded yet'}</small>
        </div>
      </div>

      <div className="da-tabs" role="tablist" aria-label="Map views">
        {IMPORT_MAP_TABS.map((key) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => onTab(key)}>
            {IMPORT_MAP_TAB_INFO[key].label}
          </button>
        ))}
      </div>

      {error && <p role="alert" className="imap-error">{error}</p>}
      {map.shared && (tab === 'columns' || tab === 'values' || tab === 'completeness') && (
        <div className="imap-bar">
          <p>This is a shared map that every client reads. To change it for this client, make your own copy: later files read the copy.</p>
          <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={copy}>{busy === 'copy' ? 'Copying…' : 'Make a copy for this client'}</button>
        </div>
      )}
      {editable && changes.length > 0 && (
        <div className="imap-bar">
          <p>
            <Figure name="Columns changed" how={() => ({ title: 'Columns changed and not saved', value: String(changes.length), formula: 'Columns whose place, cleanup, row filter or value translations differ from the saved version.', rows: changes.map((item) => ({ label: item.column, value: changeText(item, targets) })) })}>
              <b>{plural(changes.length, 'column')} changed</b>
            </Figure>
            . Later loads read the new version; files already loaded are not changed.
          </p>
          <input className="imap-reason" value={reason} placeholder="Why the map is changing" aria-label="Why the map is changing" onChange={(event) => setReason(event.target.value)} />
          <button type="button" className="btn" disabled={busy !== null} onClick={() => { setDraft(map.columns); setReason(''); }}>Discard</button>
          <button type="button" className="btn btn-primary" disabled={busy !== null || !reason.trim()} title={reason.trim() ? undefined : 'Say why the map is changing'} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button>
        </div>
      )}

      {tab === 'columns' && <ColumnsTab map={map} draft={draft} targets={targets} lists={lists} readOnly={map.shared} onChange={change} />}
      {tab === 'values' && <ValuesTab map={map} draft={draft} targets={targets} lists={lists} readOnly={map.shared} onChange={change} />}
      {tab === 'completeness' && <CompletenessTab map={map} busy={busy !== null} onSave={saveScope} />}
      {tab === 'files' && <FilesTab map={map} />}
      {tab === 'history' && <HistoryTab map={map} targets={targets} busy={busy !== null} onRestore={restore} />}
    </section>
  );
}

function placedHow(map: ImportMapDetail, column: ColumnAssignment, targets: MappingTarget[]) {
  return (): Derivation => {
    const placed = map.versions.find((item) => item.changes.some((entry) => entry.column.toLowerCase() === column.sourceColumn.toLowerCase()));
    return {
      title: `${column.sourceColumn}: where it goes`,
      value: fieldLabel(column, targets),
      formula: placed
        ? `Placed as it is in version ${placed.version}${placed.changedBy ? ` by ${placed.changedBy}` : ', saved by a load'}${placed.reason ? `: ${placed.reason}` : '.'}`
        : 'Placed this way since the map was first saved.',
      rows: [
        { label: 'Clean up', value: TRANSFORM_CHIPS[column.transform.kind] || column.transform.kind },
        ...(column.filterEquals ? [{ label: 'Keeps rows equal to', value: column.filterEquals }] : []),
        { label: 'Value translations', value: String(column.transform.values?.length || 0) },
        { label: 'Core column', value: map.coreHeaders.some((header) => header.toLowerCase() === column.sourceColumn.toLowerCase()) ? 'Yes: a file must have it' : 'No' },
      ],
    };
  };
}

function ColumnsTab({ map, draft, targets, lists, readOnly, onChange }: {
  map: ImportMapDetail;
  draft: ColumnAssignment[];
  targets: MappingTarget[];
  lists: ListCatalog;
  readOnly: boolean;
  onChange: (index: number, next: ColumnAssignment) => void;
}) {
  const byGroup = useMemo(() => groupTargets(targets), [targets]);
  const asName = useMemo(() => namesAsIdentity(draft), [draft]);
  const core = new Set(map.coreHeaders.map((header) => header.toLowerCase()));
  const saved = new Map(map.columns.map((column) => [column.sourceColumn, column]));
  const place = (column: ColumnAssignment, key: string) => {
    const target = targets.find((item) => item.key === key);
    if (!target) return column;
    const next = applyTarget(column, target);
    const list = lists.find((item) => item.listCode === target.referenceListCode);
    if (list) next.transform = { ...next.transform, kind: 'list', values: suggestListValues(map.latestValues[column.sourceColumn] || [], list.values) };
    return { ...next, suggestion: { method: 'manual' as const, confidence: 1, reason: 'Chosen on the Import maps page.' } };
  };
  return (
    <div className="imap-frame">
      <table className="imap-table cols">
        <colgroup><col className="c-name" /><col className="c-to" /><col className="c-clean" /><col className="c-keep" /></colgroup>
        <thead>
          <tr><th>Column in the file</th><th>Goes to</th><th>Clean up</th><th>Keeps rows</th></tr>
        </thead>
        <tbody>
          {draft.map((column, index) => {
            const was = saved.get(column.sourceColumn);
            const edited = !was || JSON.stringify(columnState(was)) !== JSON.stringify(columnState(column));
            return (
              <tr key={column.sourceColumn} className={edited ? 'edited' : undefined}>
                <th scope="row">
                  {column.sourceColumn}
                  {core.has(column.sourceColumn.toLowerCase()) && <span className="imap-core" title="A file must have this column for the map to be used">core</span>}
                </th>
                <td>
                  <Derived name={`${column.sourceColumn}: where it goes`} how={placedHow(map, saved.get(column.sourceColumn) || column, targets)}>
                    {readOnly
                      ? <span>{fieldLabel(column, targets, asName)}</span>
                      : <TargetSelect ariaLabel={`Field for ${column.sourceColumn}`} value={targetKey(column)} targets={targets} targetsByGroup={byGroup} nameAsIdentity={asName} onChange={(key) => onChange(index, place(column, key))} />}
                  </Derived>
                </td>
                <td>
                  {column.role === 'ignore' ? <span className="imap-muted">—</span> : readOnly ? (
                    <span>{TRANSFORM_CHIPS[column.transform.kind] || column.transform.kind}</span>
                  ) : (
                    <select aria-label={`Clean up ${column.sourceColumn}`} value={column.transform.kind} onChange={(event) => onChange(index, { ...column, transform: { ...column.transform, kind: event.target.value as ColumnAssignment['transform']['kind'] } })}>
                      {TRANSFORM_OPTIONS.map((option) => <option key={option.kind} value={option.kind}>{TRANSFORM_CHIPS[option.kind] || option.label}</option>)}
                    </select>
                  )}
                  {!readOnly && column.transform.kind === 'replace' && (
                    <span className="imap-replace">
                      <input value={column.transform.find || ''} placeholder="Find" aria-label={`Find in ${column.sourceColumn}`} onChange={(event) => onChange(index, { ...column, transform: { ...column.transform, find: event.target.value } })} />
                      <input value={column.transform.replaceWith || ''} placeholder="Replace" aria-label={`Replace in ${column.sourceColumn}`} onChange={(event) => onChange(index, { ...column, transform: { ...column.transform, replaceWith: event.target.value } })} />
                    </span>
                  )}
                </td>
                <td>
                  {column.role !== 'filter' ? <span className="imap-muted">All</span> : readOnly ? (
                    <span>Equal to {column.filterEquals || '—'}</span>
                  ) : (
                    <input className="imap-filter" value={column.filterEquals || ''} placeholder="Keep rows equal to" aria-label={`Rows to keep for ${column.sourceColumn}`} onChange={(event) => onChange(index, { ...column, filterEquals: event.target.value })} />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ValuesTab({ map, draft, targets, lists, readOnly, onChange }: {
  map: ImportMapDetail;
  draft: ColumnAssignment[];
  targets: MappingTarget[];
  lists: ListCatalog;
  readOnly: boolean;
  onChange: (index: number, next: ColumnAssignment) => void;
}) {
  const rows = draft
    .map((column, index) => ({ column, index, list: column.role === 'ignore' ? null : listOf(column, targets, lists) }))
    .filter((entry) => entry.list);
  if (rows.length === 0) {
    return <p className="imap-empty">No column of this map loads a field drawn from a list, so there are no values to translate. Link a field to a list on <Link href="/lists">Lists</Link> to read its values as list values.</p>;
  }
  const translate = (column: ColumnAssignment, from: string, to: string) => {
    const values = (column.transform.values || []).filter((entry) => entry.from !== from);
    if (to) values.push({ from, to });
    return { ...column, transform: { ...column.transform, values } };
  };
  return (
    <div className="imap-frame">
      <table className="imap-table">
        <thead>
          <tr><th>Column</th><th>Value in the file</th><th>Rows in the latest file</th><th>Stored as</th></tr>
        </thead>
        <tbody>
          {rows.flatMap(({ column, index, list }) => {
            const seen = valueRows(map, column, list);
            const translatedOnly = (column.transform.values || []).filter((entry) => !seen.some((row) => row.value === entry.from));
            const lines = [...seen.map((row) => ({ value: row.value, count: row.count as number | null, unmatched: row.unmatched, matched: row.matchedList })), ...translatedOnly.map((entry) => ({ value: entry.from, count: null, unmatched: false, matched: false }))];
            if (lines.length === 0) {
              return [<tr key={column.sourceColumn}><th scope="row">{column.sourceColumn}</th><td colSpan={3} className="imap-muted">No values seen yet. They are listed after the next load with this map.</td></tr>];
            }
            return lines.map((line, at) => {
              const chosen = column.transform.values?.find((entry) => entry.from === line.value)?.to || '';
              return (
                <tr key={`${column.sourceColumn}|${line.value}`} className={line.unmatched ? 'unmatched' : undefined}>
                  <th scope="row">{at === 0 ? <>{column.sourceColumn}<small>{list!.listCode.replace(/_/g, ' ').toLowerCase()}</small></> : null}</th>
                  <td>{line.value}{line.unmatched && <span className="imap-flag">matches nothing</span>}</td>
                  <td>
                    {line.count === null ? <span className="imap-muted">Not in the latest file</span> : (
                      <Figure name={`${line.value}: rows`} how={() => ({ title: `${column.sourceColumn} = ${line.value}`, value: String(line.count), formula: `Rows of ${map.latestFile?.fileName || 'the latest file'} whose ${column.sourceColumn} reads "${line.value}".` })}>
                        {line.count.toLocaleString()}
                      </Figure>
                    )}
                  </td>
                  <td>
                    <Derived
                      name={`${line.value}: stored as`}
                      how={() => ({
                        title: `${line.value}: stored as`,
                        value: chosen ? list!.values.find((item) => item.code === chosen)?.label || chosen : line.matched ? 'Matched to the list' : 'Stored as typed',
                        formula: chosen ? 'This map translates the value before it is stored.' : line.matched ? 'No translation: the value matches a list value by its code, label or another spelling.' : 'No translation, and no list value has this code, label or spelling, so it is stored as typed.',
                      })}
                    >
                      {readOnly ? (
                        <span>{chosen ? list!.values.find((item) => item.code === chosen)?.label || chosen : line.matched ? 'Matches the list' : 'Stored as typed'}</span>
                      ) : (
                        <select aria-label={`Stored value for ${line.value}`} value={chosen} onChange={(event) => onChange(index, translate(column, line.value, event.target.value))}>
                          <option value="">{line.matched ? 'Match the list (no translation)' : 'Not in the list: store as typed'}</option>
                          {list!.values.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
                        </select>
                      )}
                    </Derived>
                  </td>
                </tr>
              );
            });
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * What a file read with this map is complete for (docs/LOAD_ABSENCE.md). A record type can be
 * complete for each parent the file names, such as each fund: a record of that type under one
 * of those parents that the file leaves out is closed as its absence rule says.
 */
function CompletenessTab({ map, busy, onSave }: {
  map: ImportMapDetail;
  busy: boolean;
  onSave: (scope: AbsenceScope | null, reason: string) => void;
}) {
  const { scope, limits, recordTypes, loads } = map.completeness;
  const chosenFor = (domainCode: string) => scope?.domains.find((item) => item.domainCode === domainCode)?.partitionDomain || '';
  const [choice, setChoice] = useState<Record<string, string>>(() => Object.fromEntries(recordTypes.map((type) => [type.domainCode, chosenFor(type.domainCode)])));
  const [share, setShare] = useState(String(Math.round(limits.maxShare * 100)));
  const [count, setCount] = useState(String(limits.maxCount));
  const [drop, setDrop] = useState(String(Math.round(limits.maxRowDrop * 100)));
  const [why, setWhy] = useState('');
  useEffect(() => {
    setChoice(Object.fromEntries(map.completeness.recordTypes.map((type) => [type.domainCode, map.completeness.scope?.domains.find((item) => item.domainCode === type.domainCode)?.partitionDomain || ''])));
    setShare(String(Math.round(map.completeness.limits.maxShare * 100)));
    setCount(String(map.completeness.limits.maxCount));
    setDrop(String(Math.round(map.completeness.limits.maxRowDrop * 100)));
    setWhy('');
  }, [map]);
  const domains = Object.entries(choice).filter(([, parent]) => parent).map(([domainCode, partitionDomain]) => ({ domainCode, partitionDomain }));
  const next: AbsenceScope | null = domains.length ? { domains, maxShare: Number(share) / 100, maxCount: Number(count), maxRowDrop: Number(drop) / 100 } : null;
  const changed = JSON.stringify(next ? { d: next.domains, s: next.maxShare, c: next.maxCount, r: next.maxRowDrop } : null)
    !== JSON.stringify(scope ? { d: scope.domains, s: limits.maxShare, c: limits.maxCount, r: limits.maxRowDrop } : null);
  const readOnly = map.shared;
  if (recordTypes.length === 0) return <p className="imap-empty">This map loads no record type with an identity column, so a file cannot be complete for one.</p>;
  return (
    <div className="imap-frame">
      <table className="imap-table">
        <thead>
          <tr><th>Record type</th><th>A file is complete for</th><th>When a record is left out</th></tr>
        </thead>
        <tbody>
          {recordTypes.map((type) => (
            <tr key={type.domainCode}>
              <th scope="row">{type.domainCode}</th>
              <td>
                {readOnly || type.parentTypes.length === 0 ? (
                  <Figure name={`${type.domainCode}: complete for`} how={() => ({ title: `${type.domainCode}: what a file is complete for`, value: chosenFor(type.domainCode) ? `Each ${chosenFor(type.domainCode)} in the file` : 'Nothing', formula: type.parentTypes.length ? 'A file can be complete for each parent this map names on the record.' : 'The map names no parent for this record type, so a file cannot say which ones it is complete for.' })}>
                    {chosenFor(type.domainCode) ? `Each ${chosenFor(type.domainCode)} in the file` : 'Nothing'}
                  </Figure>
                ) : (
                  <select aria-label={`${type.domainCode}: a file is complete for`} value={choice[type.domainCode] || ''} disabled={busy} onChange={(event) => setChoice((current) => ({ ...current, [type.domainCode]: event.target.value }))}>
                    <option value="">Nothing: leaving a record out changes nothing</option>
                    {type.parentTypes.map((parent) => <option key={parent} value={parent}>Each {parent} in the file</option>)}
                  </select>
                )}
              </td>
              <td>
                <Figure name={`${type.domainCode}: absence rule`} how={() => ({ title: `${type.domainCode}: when a record is left out`, value: policyWords(type.policy), formula: 'Values from this map\'s source only, as of the file\'s As Of and known from the load. Values from other sources keep their place.', rows: type.policy ? [
                  { label: 'Set to zero', value: type.policy.zeroAttributes.join(', ') || '—' },
                  { label: 'Ended', value: type.policy.endAttributes.join(', ') || '—' },
                  { label: 'Links ended', value: type.policy.endLinks.join(', ') || '—' },
                  { label: 'Status', value: type.policy.status ? `${type.policy.status.attributeCode} to ${type.policy.status.closedValue}` : '—' },
                ] : [] })}>
                  {policyWords(type.policy)}
                </Figure>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {(domains.length > 0 || scope) && (
        <div className="imap-limits">
          <span>Hold the closures for a person when</span>
          <label>more than <input type="number" min={1} max={100} value={share} disabled={readOnly || busy} onChange={(event) => setShare(event.target.value)} aria-label="Share of a partition" />% of a partition of 10 or more records would close,</label>
          <label>more than <input type="number" min={1} value={count} disabled={readOnly || busy} onChange={(event) => setCount(event.target.value)} aria-label="Records in a partition" /> records in one partition would close,</label>
          <label>or the file has <input type="number" min={1} max={100} value={drop} disabled={readOnly || busy} onChange={(event) => setDrop(event.target.value)} aria-label="Drop in rows" />% fewer rows than the last load of this map.</label>
          <span>An older file than one already loaded is always held. The rows in the file still load.</span>
        </div>
      )}

      {!readOnly && changed && (
        <div className="imap-bar">
          <p>{next ? `Later loads close records left out, under each ${next.domains.map((item) => item.partitionDomain).join(' or ')} the file names.` : 'Later loads close nothing that a file leaves out.'} Files already loaded are not changed.</p>
          <input className="imap-reason" value={why} placeholder="Why the map is changing" aria-label="Why the map is changing" onChange={(event) => setWhy(event.target.value)} />
          <button type="button" className="btn btn-primary" disabled={busy || !why.trim()} onClick={() => onSave(next, why.trim())}>Save</button>
        </div>
      )}

      <h4 className="imap-subhead">Latest loads</h4>
      {loads.length === 0 ? <p className="imap-empty">No load of this map has checked for records left out yet.</p> : (
        <table className="imap-table">
          <thead>
            <tr><th>File</th><th>As of</th><th>Status</th><th className="num">Left out</th><th className="num">Closed</th><th className="num">Kept open</th><th className="num">Held</th><th className="num">Reverted</th></tr>
          </thead>
          <tbody>
            {loads.map((load) => {
              const cell = (what: 'absent' | 'closed' | 'kept' | 'held' | 'reverted', words: string) => (
                <td className="num">
                  <Figure name={`${load.fileName}: ${words}`} how={() => ({ title: `${load.fileName}: ${words}`, value: String(load[what]), formula: what === 'held' && load.guardrails.length ? `Held because: ${load.guardrails.join(' ')}` : `Records in this map's scope that the file left out, ${words}. Counted from the batch's own list.` })}>
                    {load[what].toLocaleString()}
                  </Figure>
                </td>
              );
              return (
                <tr key={load.batchId}>
                  <th scope="row">{load.fileName}</th>
                  <td>{day(`${load.asOfDate}T12:00:00`)}</td>
                  <td>{load.status.toLowerCase()}</td>
                  {cell('absent', 'left out')}
                  {cell('closed', load.status === 'STAGED' ? 'closing on promote' : 'closed')}
                  {cell('kept', 'kept open')}
                  {cell('held', 'held')}
                  {cell('reverted', 'reverted')}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function FilesTab({ map }: { map: ImportMapDetail }) {
  if (map.files.length === 0) return <p className="imap-empty">No file has been loaded with this map yet.</p>;
  const count = (file: ImportMapDetail['files'][number], what: 'created' | 'matched' | 'failed') => (
    <Figure name={`${file.fileName}: ${what}`} how={() => ({ title: `${file.fileName}: records ${what}`, value: String(file[what]), formula: `Records the latest load of this file ${what === 'failed' ? 'refused' : what}, added up over its record types.` })}>
      {file[what].toLocaleString()}
    </Figure>
  );
  return (
    <div className="imap-frame">
      <table className="imap-table">
        <thead>
          <tr><th>File</th><th>Received</th><th>As of</th><th>Map version</th><th>Status</th><th className="num">Created</th><th className="num">Matched</th><th className="num">Refused</th></tr>
        </thead>
        <tbody>
          {map.files.map((file) => (
            <tr key={file.id}>
              <th scope="row"><Link href={`/imports?file=${encodeURIComponent(file.id)}`}>{file.fileName}</Link></th>
              <td>{day(file.receivedAt)}</td>
              <td>{file.asOfDate ? day(`${file.asOfDate}T12:00:00`) : '—'}</td>
              <td>
                {file.mapVersion === null ? <span className="imap-muted">Before versions</span> : (
                  <Figure name={`${file.fileName}: map version`} how={() => ({ title: `${file.fileName}: map version`, value: String(file.mapVersion), formula: `The map version the latest load of this file was read with. The map is now at version ${map.version}.` })}>
                    {file.mapVersion}
                  </Figure>
                )}
                {file.mapVersion !== null && file.mapVersion < map.version && <span className="imap-flag">earlier</span>}
                {file.mapChoice === 'FILE' && <span className="imap-tag">This file only</span>}
              </td>
              <td>{file.status.toLowerCase().replace(/_/g, ' ')}</td>
              <td className="num">{count(file, 'created')}</td>
              <td className="num">{count(file, 'matched')}</td>
              <td className="num">{count(file, 'failed')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HistoryTab({ map, targets, busy, onRestore }: {
  map: ImportMapDetail;
  targets: MappingTarget[];
  busy: boolean;
  onRestore: (version: number, reason: string) => void;
}) {
  const [restoring, setRestoring] = useState<number | null>(null);
  const [why, setWhy] = useState('');
  if (map.versions.length === 0) return <p className="imap-empty">No versions are kept for this map yet.</p>;
  return (
    <div className="imap-frame">
      <table className="imap-table">
        <thead>
          <tr><th>Version</th><th>When</th><th>By</th><th>Why</th><th>What changed</th><th aria-label="Actions" /></tr>
        </thead>
        <tbody>
          {map.versions.map((item) => (
            <tr key={item.version}>
              <th scope="row">
                <Figure name={`Version ${item.version}`} how={() => ({ title: `Version ${item.version}`, value: String(item.version), formula: item.changes.length ? 'Columns this version changed from the one before.' : 'The first version kept, or one that changed only the map\'s name or file shape.', rows: item.changes.map((change) => ({ label: change.column, value: changeText(change, targets) })) })}>
                  {item.version}
                </Figure>
                {item.version === map.version && <span className="imap-tag">Current</span>}
              </th>
              <td>{day(item.changedAt)}</td>
              <td>{item.changedBy || <span className="imap-muted">Saved by a load</span>}</td>
              <td>{item.reason || <span className="imap-muted">—</span>}</td>
              <td>
                {item.changes.length === 0 ? <span className="imap-muted">{item.version === map.versions[map.versions.length - 1].version ? 'First version kept' : 'Name or file shape only'}</span> : (
                  <ul className="imap-changes">
                    {item.changes.map((change) => <li key={change.column}><b>{change.column}</b>: {changeText(change, targets)}</li>)}
                  </ul>
                )}
              </td>
              <td>
                {!map.shared && item.version !== map.version && (restoring === item.version ? (
                  <span className="imap-restore">
                    <input value={why} placeholder="Why restore it" aria-label={`Why restore version ${item.version}`} onChange={(event) => setWhy(event.target.value)} />
                    <button type="button" className="btn btn-primary" disabled={busy || !why.trim()} onClick={() => { onRestore(item.version, why.trim()); setRestoring(null); setWhy(''); }}>Restore</button>
                    <button type="button" className="btn" onClick={() => { setRestoring(null); setWhy(''); }}>Cancel</button>
                  </span>
                ) : (
                  <button type="button" className="btn" disabled={busy} onClick={() => setRestoring(item.version)}>Restore this version</button>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
