'use client';

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { TRANSFORM_CHIPS, TargetSelect } from '@/components/feeds/column-controls';
import { TRANSFORM_OPTIONS, previewTransform, targetKey, type ColumnAssignment, type MappingTarget } from '@/lib/feeds/suggest';
import { loadMapTabs, recordsFromRows, type LoadMap as LoadMapModel, type LoadMapColumn, type LoadMapRecord, type LoadMapReview, type LoadMapType } from '@/lib/feeds/load-map';
import { usePublishTabs } from '@/lib/view-context';

type MapTab = 'columns' | 'records';

const SECTION_HEADS: Record<string, { title: string; note: string }> = {
  identity: { title: 'Identity', note: 'How each row finds its record' },
  link: { title: 'Links to other records', note: 'Each row points to its parent' },
  field: { title: 'Fields', note: 'The values each record gets' },
  file: { title: 'For the whole load', note: 'Read once for every record' },
  skip: { title: 'Kept out', note: 'These columns are not stored' },
};

/** Rows read for the Records tab: enough to show every record of a usual file without reading a huge one whole. */
const RECORD_ROWS = 1000;
const ROWS_PER_CALL = 200;

function readUrl(): { type: string | null; tab: MapTab } {
  if (typeof window === 'undefined') return { type: null, tab: 'columns' };
  const params = new URLSearchParams(window.location.search);
  return { type: params.get('loadType'), tab: params.get('loadTab') === 'records' ? 'records' : 'columns' };
}

/** The chosen record type and tab are in the URL (?loadType=…&loadTab=…), so a reload returns to them. */
function writeUrl(type: string, tab: MapTab) {
  const params = new URLSearchParams(window.location.search);
  params.set('loadType', type);
  params.set('loadTab', tab);
  window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params.toString()}`);
}

export function LoadMap({
  map,
  fileId,
  tableId,
  rowCount,
  targets,
  targetsByGroup,
  nameAsIdentity,
  review,
  confirmed,
  intro,
  typeNote,
  onChange,
  onAssign,
  onUndo,
  onShow,
  renderDecision,
  renderValues,
}: {
  map: LoadMapModel;
  fileId: string;
  tableId?: string | null;
  rowCount: number;
  targets: MappingTarget[];
  targetsByGroup: [string, MappingTarget[]][];
  nameAsIdentity: Set<string>;
  /** The review's counts per record type, once it has run for this map. */
  review: LoadMapReview | null;
  /** Columns decided on this screen, which can be undone. */
  confirmed: Set<string>;
  intro: ReactNode;
  /** A note for one record type, such as positions with no fund column. */
  typeNote?: (type: LoadMapType) => ReactNode;
  onChange: (index: number, next: ColumnAssignment) => void;
  onAssign: (assignment: ColumnAssignment, target: MappingTarget) => ColumnAssignment;
  onUndo: (column: LoadMapColumn) => void;
  onShow?: (column: LoadMapColumn) => void;
  /** The question for a column the match is unsure of. */
  renderDecision: (column: LoadMapColumn) => ReactNode;
  /** The column's values, checked against its list when it has one. */
  renderValues: (column: LoadMapColumn) => ReactNode;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [tab, setTab] = useState<MapTab>('columns');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [editKey, setEditKey] = useState('');
  const [rows, setRows] = useState<{ key: string; rows: Record<string, string>[]; total: number } | null>(null);
  const [rowsError, setRowsError] = useState<string | null>(null);

  useEffect(() => {
    const fromUrl = readUrl();
    if (fromUrl.type) setSelectedKey(fromUrl.type);
    setTab(fromUrl.tab);
  }, []);

  const firstPending = map.types.find((type) => type.pending > 0);
  const selected = map.types.find((type) => type.key === selectedKey) || firstPending || map.types[0] || null;

  function choose(type: string, nextTab: MapTab = tab) {
    setSelectedKey(type);
    setTab(nextTab);
    setEditing(null);
    writeUrl(type, nextTab);
  }

  // The Records tab reads the file's rows once, when it is first opened.
  const rowsKey = `${fileId}|${tableId || ''}`;
  useEffect(() => {
    if (tab !== 'records' || rows?.key === rowsKey) return;
    let cancelled = false;
    setRowsError(null);
    (async () => {
      const read: Record<string, string>[] = [];
      let total = 0;
      const table = tableId ? `&table=${encodeURIComponent(tableId)}` : '';
      try {
        for (let from = 0; from < RECORD_ROWS; from += ROWS_PER_CALL) {
          const response = await fetch(`/api/feeds/position-file/${fileId}/rows?from=${from}&count=${ROWS_PER_CALL}${table}`);
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || 'The rows could not be read');
          total = body.rowCount || 0;
          read.push(...(body.rows || []));
          if (read.length >= total || (body.rows || []).length < ROWS_PER_CALL) break;
        }
        if (!cancelled) setRows({ key: rowsKey, rows: read, total });
      } catch (err: any) {
        if (!cancelled) setRowsError(err?.message || 'The rows could not be read');
      }
    })();
    return () => { cancelled = true; };
  }, [tab, rowsKey, fileId, tableId, rows?.key]);

  const records: LoadMapRecord[] | null = useMemo(
    () => (selected && rows?.key === rowsKey ? recordsFromRows(selected, rows.rows) : null),
    [selected, rows, rowsKey],
  );

  usePublishTabs(loadMapTabs(map, selected, records, review));

  if (!selected) return <>{intro}</>;
  const reviewed = review?.domains.find((domain) => domain.domainCode === selected.key);
  const isType = selected.key !== 'file' && selected.key !== 'skip';
  const sections = (['identity', 'link', 'field', 'file', 'skip'] as const)
    .map((section) => ({ section, columns: selected.columns.filter((column) => column.section === section) }))
    .filter((group) => group.columns.length > 0);
  const mapped = selected.columns.filter((column) => !column.pending).length;
  const nextPending = selected.columns.find((column) => column.pending);

  function toggle(column: string) {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(column)) next.delete(column); else next.add(column);
      return next;
    });
  }

  return (
    <>
      {intro}
      <div className="lm">
        <nav className="lm-tree" aria-label="Record types in this file">
          <h4>Records in this file</h4>
          <ul role="tree">
            {map.types.filter((type) => type.key !== 'file' && type.key !== 'skip').map((type) => (
              <TreeRow key={type.key} type={type} selected={type.key === selected.key} onChoose={() => choose(type.key)} />
            ))}
          </ul>
          {map.types.some((type) => type.key === 'file' || type.key === 'skip') && (
            <>
              <h4>Rest of the file</h4>
              <ul role="tree">
                {map.types.filter((type) => type.key === 'file' || type.key === 'skip').map((type) => (
                  <TreeRow key={type.key} type={type} selected={type.key === selected.key} onChoose={() => choose(type.key)} />
                ))}
              </ul>
            </>
          )}
          <p className="lm-tree-foot">Numbers are load order: a parent loads before the records that point to it.</p>
        </nav>

        <section className="lm-panel" aria-label={selected.title}>
          <header className="lm-ph">
            <div className="lm-who">
              <h3>{selected.title}</h3>
              <p>
                {selected.key === 'file'
                  ? 'Columns read once for the whole load, such as the as-of date or a row filter.'
                  : selected.key === 'skip'
                    ? 'Columns that are left out of this load. Use Change to store one.'
                    : selected.identifiedBy
                      ? <>Each record is found by <b>{selected.identifiedBy}</b>.</>
                      : <>No column identifies these records yet. Use Change on a column to make it the code or the name.</>}
              </p>
            </div>
            <div className="lm-facts">
              {isType && <Fact label="Records" value={selected.records.toLocaleString()} />}
              {isType && reviewed && <Fact label="New" value={reviewed.created.toLocaleString()} />}
              {isType && reviewed && <Fact label="On file" value={reviewed.matched.toLocaleString()} />}
              <Fact label="Columns" value={`${mapped} of ${selected.columns.length}`} />
              {selected.pending > 0 && <Fact label="To decide" value={String(selected.pending)} warn />}
            </div>
          </header>
          {(selected.parents.length > 0 || selected.children.length > 0) && (
            <div className="lm-links">
              <span className="lm-links-label">Links</span>
              {selected.parents.map((parent) => (
                <span key={parent.code} className="lm-chip">
                  Points to{' '}
                  {parent.inFile
                    ? <button type="button" onClick={() => choose(parent.code)}>{parent.title}</button>
                    : <b>{parent.title}</b>}
                  {' '}by {parent.via.join(', ')}{parent.inFile ? '' : ' · already on file'}
                </span>
              ))}
              {selected.children.map((child) => (
                <span key={child.code} className="lm-chip">
                  <button type="button" onClick={() => choose(child.code)}>{child.title}</button> point here by {child.via.join(', ')}
                </span>
              ))}
            </div>
          )}
          {typeNote?.(selected)}
          <div className="lm-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'columns'} className={tab === 'columns' ? 'on' : ''} onClick={() => choose(selected.key, 'columns')}>Columns</button>
            {isType && (
              <button type="button" role="tab" aria-selected={tab === 'records'} className={tab === 'records' ? 'on' : ''} onClick={() => choose(selected.key, 'records')}>Records</button>
            )}
          </div>

          <div className="lm-body">
            {(tab === 'columns' || !isType) ? (
              <>
                {nextPending && (
                  <div className="lm-decide">
                    <span><b>{selected.pending} to decide.</b> {nextPending.assignment.sourceColumn} was matched with low confidence.</span>
                    <button type="button" className="load-link" onClick={() => {
                      setOpen((current) => new Set(current).add(nextPending.assignment.sourceColumn));
                      document.getElementById(`lm-row-${nextPending.index}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }}>Go to it</button>
                  </div>
                )}
                {sections.map(({ section, columns }) => (
                  <div key={section} className="lm-sec">
                    <header>
                      <b>{SECTION_HEADS[section].title}</b>
                      <span>{SECTION_HEADS[section].note}</span>
                    </header>
                    <div className="lm-map" role="table" aria-label={`${SECTION_HEADS[section].title} of ${selected.title}`}>
                      <div className="lm-hd" role="row">
                        <span role="columnheader">Column in the file</span>
                        <span role="columnheader">Sample values</span>
                        <span aria-hidden="true" />
                        <span role="columnheader">{isType ? `${selected.singular} field` : 'Goes to'}</span>
                        <span role="columnheader">Clean up</span>
                        <span />
                      </div>
                      {columns.map((column) => (
                        <ColumnLine
                          key={column.assignment.sourceColumn}
                          column={column}
                          targets={targets}
                          targetsByGroup={targetsByGroup}
                          nameAsIdentity={nameAsIdentity}
                          confirmed={confirmed.has(column.assignment.sourceColumn) && !column.pending}
                          open={open.has(column.assignment.sourceColumn) || (column.pending && nextPending === column && open.size === 0)}
                          editing={editing === column.assignment.sourceColumn}
                          editKey={editKey}
                          onToggle={() => toggle(column.assignment.sourceColumn)}
                          onEdit={() => { setEditing(column.assignment.sourceColumn); setEditKey(targetKey(column.assignment)); }}
                          onEditKey={setEditKey}
                          onDone={() => {
                            const target = targets.find((item) => item.key === editKey);
                            if (target) onChange(column.index, onAssign(column.assignment, target));
                            setEditing(null);
                          }}
                          onChange={(next) => onChange(column.index, next)}
                          onUndo={() => onUndo(column)}
                          onShow={onShow ? () => onShow(column) : undefined}
                          decision={renderDecision}
                          values={renderValues(column)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </>
            ) : (
              <RecordsTab type={selected} records={records} error={rowsError} total={rows?.key === rowsKey ? rows.total : rowCount} read={rows?.key === rowsKey ? rows.rows.length : 0} />
            )}
          </div>
        </section>
      </div>
    </>
  );
}

function TreeRow({ type, selected, onChoose }: { type: LoadMapType; selected: boolean; onChoose: () => void }) {
  const detail = type.key === 'file' || type.key === 'skip'
    ? `${type.columns.length} column${type.columns.length === 1 ? '' : 's'}`
    : `${type.records.toLocaleString()} record${type.records === 1 ? '' : 's'} · ${type.columns.length} column${type.columns.length === 1 ? '' : 's'}`;
  return (
    <li role="treeitem" aria-selected={selected} aria-level={type.depth + 1}>
      <button type="button" className={`lm-ti${selected ? ' is-sel' : ''}`} style={{ paddingLeft: 12 + type.depth * 18 }} onClick={onChoose}>
        <span className="lm-pr" aria-label={type.order ? `Loads ${type.order}` : undefined}>{type.order ?? '·'}</span>
        <span className="lm-ti-text">
          <b>{type.title}</b>
          <small>{detail}</small>
        </span>
        {type.pending > 0
          ? <span className="lm-badge warn">{type.pending} to decide</span>
          : type.key !== 'file' && type.key !== 'skip' && type.order === null
            ? <span className="lm-badge warn">No identity</span>
            : null}
      </button>
    </li>
  );
}

function Fact({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className={`lm-fact${warn ? ' warn' : ''}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

function ColumnLine({
  column,
  targets,
  targetsByGroup,
  nameAsIdentity,
  confirmed,
  open,
  editing,
  editKey,
  onToggle,
  onEdit,
  onEditKey,
  onDone,
  onChange,
  onUndo,
  onShow,
  decision,
  values,
}: {
  column: LoadMapColumn;
  targets: MappingTarget[];
  targetsByGroup: [string, MappingTarget[]][];
  nameAsIdentity: Set<string>;
  confirmed: boolean;
  open: boolean;
  editing: boolean;
  editKey: string;
  onToggle: () => void;
  onEdit: () => void;
  onEditKey: (value: string) => void;
  onDone: () => void;
  onChange: (next: ColumnAssignment) => void;
  onUndo: () => void;
  onShow?: () => void;
  /** Called only for an open row that is waiting on a decision, so a closed row costs nothing. */
  decision: (column: LoadMapColumn) => ReactNode;
  values: ReactNode;
}) {
  const { assignment, pending } = column;
  const quiet = assignment.role === 'ignore';
  const sample = assignment.samples.slice(0, 3).join(', ');
  const transformed = assignment.samples[0] ? previewTransform(assignment.samples[0], assignment.transform) : '';
  // Inputs the clean-up or the row filter needs stay in view, so a half-set find and replace is not hidden.
  const needsInputs = assignment.transform.kind === 'replace' || assignment.role === 'filter';
  const expanded = open || needsInputs;
  const label = `${assignment.sourceColumn}`;
  return (
    <Fragment>
      <div id={`lm-row-${column.index}`} role="row" className={`lm-row${pending ? ' is-pending' : ''}${quiet ? ' is-quiet' : ''}${expanded ? ' is-open' : ''}`}>
        <span role="cell" className="lm-src">
          <button type="button" className="lm-twist" aria-expanded={expanded} aria-label={`${expanded ? 'Hide' : 'Show'} why for ${label}`} onClick={onToggle}>{expanded ? '▾' : '▸'}</button>
          {onShow ? (
            <button type="button" className="lm-colname" title="Show where this column is in the file" onClick={onShow}>{assignment.sourceColumn}</button>
          ) : <b>{assignment.sourceColumn}</b>}
        </span>
        <span role="cell" className="lm-smp" title={sample}>
          {sample || '—'}
          {assignment.samples[0] && transformed && transformed !== assignment.samples[0] ? ` → ${transformed}` : ''}
        </span>
        <span role="cell" aria-hidden="true" className={`lm-wire${pending ? ' is-pending' : ''}${quiet ? ' is-quiet' : ''}`} />
        <span role="cell" className="lm-tgt">
          {editing ? (
            <TargetSelect ariaLabel={`Field for ${label}`} value={editKey} targets={targets} targetsByGroup={targetsByGroup} nameAsIdentity={nameAsIdentity} onChange={onEditKey} />
          ) : (
            <>
              <span className={pending ? 'lm-suggested' : 'lm-field'}>{pending ? `${column.field}?` : column.field}</span>
              {assignment.role === 'identity' && <span className="lm-key">Key</span>}
              {column.linkTo && <span className="lm-lk">{column.linkTo.existing ? `${column.linkTo.title} on file` : `→ ${column.linkTo.title}`}</span>}
              {confirmed && <span className="lm-done">Confirmed</span>}
            </>
          )}
        </span>
        <span role="cell" className="lm-clean">
          {!quiet && (
            <select
              aria-label={`Clean up ${label}`}
              value={assignment.transform.kind}
              onChange={(event) => onChange({ ...assignment, transform: { ...assignment.transform, kind: event.target.value as ColumnAssignment['transform']['kind'] } })}
            >
              {TRANSFORM_OPTIONS.map((option) => (
                <option key={option.kind} value={option.kind}>{TRANSFORM_CHIPS[option.kind] || option.label}</option>
              ))}
            </select>
          )}
        </span>
        <span role="cell" className="lm-act">
          {pending ? (
            <button type="button" className="load-link" onClick={onToggle}>{expanded ? 'Hide' : 'Decide'}</button>
          ) : confirmed ? (
            <button type="button" className="load-link" onClick={onUndo}>Undo</button>
          ) : (
            <button type="button" className="load-link" onClick={editing ? onDone : onEdit}>{editing ? 'Done' : 'Change'}</button>
          )}
        </span>
      </div>
      {expanded && (
        <div role="row" className="lm-detail">
          <div role="cell">
            {pending ? decision(column) : (
              <>
                <p className="lm-why">{assignment.suggestion.reason || 'Placed by you.'}</p>
                {assignment.role === 'filter' && (
                  <label className="lm-inline">
                    Keep rows where {assignment.sourceColumn} equals
                    <input
                      className="load-filter"
                      value={assignment.filterEquals || ''}
                      placeholder="Keep rows equal to"
                      aria-label={`Rows to keep for ${label}`}
                      onChange={(event) => onChange({ ...assignment, filterEquals: event.target.value })}
                    />
                  </label>
                )}
                {assignment.transform.kind === 'replace' && (
                  <span className="lm-inline">
                    Replace
                    <input value={assignment.transform.find || ''} placeholder="Find" aria-label={`Find in ${label}`} onChange={(event) => onChange({ ...assignment, transform: { ...assignment.transform, find: event.target.value } })} />
                    with
                    <input value={assignment.transform.replaceWith || ''} placeholder="Replace" aria-label={`Replace in ${label}`} onChange={(event) => onChange({ ...assignment, transform: { ...assignment.transform, replaceWith: event.target.value } })} />
                  </span>
                )}
                {values}
              </>
            )}
          </div>
        </div>
      )}
    </Fragment>
  );
}

function RecordsTab({ type, records, error, total, read }: { type: LoadMapType; records: LoadMapRecord[] | null; error: string | null; total: number; read: number }) {
  if (error) return <p className="lm-note" role="alert">{error}</p>;
  if (!records) return <p className="lm-note">Reading the rows…</p>;
  const identity = type.columns.find((column) => column.assignment.role === 'identity');
  if (!identity) return <p className="lm-note">No column identifies these records yet, so the rows cannot be grouped into records. Map a column to the code or the name first.</p>;
  const shown = type.columns.filter((column) => column !== identity && column.section !== 'file' && column.section !== 'skip');
  const multi = records.some((record) => record.rows > 1);
  return (
    <>
      <p className="lm-note">
        {records.length.toLocaleString()} {records.length === 1 ? type.singular.toLowerCase() : type.title.toLowerCase()} from {read < total ? `the first ${read.toLocaleString()} of ${total.toLocaleString()} rows` : `${total.toLocaleString()} rows`}, one line each, with the values the load will store after clean up.
        {multi ? ' Rows shows how many rows of the file fill each record; the first value found is kept.' : ''}
      </p>
      {records.length === 0 ? (
        <p className="lm-note">No row has a value in {identity.assignment.sourceColumn}.</p>
      ) : (
        <div className="lm-recs">
          <table>
            <thead>
              <tr>
                <th title={identity.assignment.sourceColumn}>{identity.field}</th>
                {multi && <th className="num">Rows</th>}
                {shown.map((column) => (
                  <th key={column.assignment.sourceColumn} title={`From ${column.assignment.sourceColumn}`} className={column.assignment.transform.kind === 'number' || column.assignment.transform.kind === 'percent' ? 'num' : undefined}>
                    {column.field}{shown.filter((other) => other.field === column.field).length > 1 ? ` (${column.assignment.sourceColumn})` : ''}{column.pending ? '?' : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr key={record.key}>
                  <td><b>{record.key}</b></td>
                  {multi && <td className="num">{record.rows.toLocaleString()}</td>}
                  {shown.map((column) => {
                    const value = record.values[column.assignment.sourceColumn];
                    return (
                      <td key={column.assignment.sourceColumn} className={column.assignment.transform.kind === 'number' || column.assignment.transform.kind === 'percent' ? 'num' : undefined}>
                        {value || <span className="lm-blank">—</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
