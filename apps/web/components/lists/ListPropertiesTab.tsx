'use client';

/**
 * The Properties tab of a value list: what each value of the list carries besides its code and
 * label (a rating's Moody's rating factor, its ordinal, whether it is in the CCC bucket), dated so
 * that As Of and Known read the value that applied. Calculations read these through the
 * LIST_PROPERTY and RATING calc kinds (docs/CLO_RATINGS.md), so a change here works its way into
 * every record that reads the list.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';

export interface ListPropertyDef { id: string; code: string; name: string; dataType: 'NUMBER' | 'BOOLEAN' | 'STRING'; description: string | null; displayOrder: number }
export interface PropertyCell { value: string; validFrom: string; validTo: string | null; knownSince: string; reason: string | null }
export interface ListProperties { listCode: string; asOfDate: string; knowledgeDate: string; properties: ListPropertyDef[]; values: Record<string, Record<string, PropertyCell>> }
interface HistoryRow { property: string; value: string; validFrom: string; validTo: string | null; knownFrom: string; knownTo: string | null; reason: string | null }

export const LIST_PROPERTIES_QUERY = `query ListProperties($listCode: String!, $asOfDate: Date, $knowledgeDate: DateTime) {
  referenceListProperties(listCode: $listCode, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;
const HISTORY_QUERY = `query ListValuePropertyHistory($valueId: ID!) { listValuePropertyHistory(valueId: $valueId) }`;
const SET_VALUE = `mutation SetListValueProperty($valueId: ID!, $propertyCode: String!, $value: String, $validFrom: Date, $reason: String!) {
  setListValueProperty(valueId: $valueId, propertyCode: $propertyCode, value: $value, validFrom: $validFrom, reason: $reason)
}`;
const SAVE_PROPERTY = `mutation SaveListProperty($listId: ID!, $propertyCode: String!, $propertyName: String!, $dataType: String!, $description: String) {
  saveListProperty(listId: $listId, propertyCode: $propertyCode, propertyName: $propertyName, dataType: $dataType, description: $description)
}`;

/** Loads the list's properties at the dates given. */
export async function loadListProperties(listCode: string, asOfDate: string | null, knowledgeDate: string | null): Promise<{ data: ListProperties | null; error: string | null }> {
  const r = await graphqlQuery<{ referenceListProperties: ListProperties }>(LIST_PROPERTIES_QUERY, { listCode, asOfDate, knowledgeDate }, 'network-only');
  if (r.error) return { data: null, error: r.error.message || 'Could not read the properties' };
  return { data: r.data?.referenceListProperties ?? null, error: null };
}

const shown = (p: ListPropertyDef, cell: PropertyCell | undefined) => {
  if (!cell) return '';
  if (p.dataType === 'BOOLEAN') return cell.value === 'true' ? 'Yes' : 'No';
  if (p.dataType === 'NUMBER') return Number(cell.value).toLocaleString('en-US', { maximumFractionDigits: 6 });
  return cell.value;
};
const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '');

interface Props {
  listId: string;
  values: Array<{ id: string; valueCode: string; valueLabel: string; displayOrder: number; isActive: boolean }>;
  props: ListProperties | null;
  loading: boolean;
  error: string | null;
  onChanged: () => void;
}

export function ListPropertiesTab({ listId, values, props, loading, error, onChanged }: Props) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [dataType, setDataType] = useState<'NUMBER' | 'BOOLEAN' | 'STRING'>('NUMBER');
  const [description, setDescription] = useState('');
  const [editing, setEditing] = useState<{ valueId: string; property: string } | null>(null);
  const [draft, setDraft] = useState({ value: '', from: '', reason: '' });
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const rows = useMemo(() => [...values].sort((a, b) => a.displayOrder - b.displayOrder || a.valueCode.localeCompare(b.valueCode)), [values]);
  const properties = props?.properties ?? [];

  const loadHistory = useCallback(async (valueId: string) => {
    setHistory(null);
    const r = await graphqlQuery<{ listValuePropertyHistory: HistoryRow[] }>(HISTORY_QUERY, { valueId }, 'network-only');
    setHistory(r.data?.listValuePropertyHistory ?? []);
  }, []);
  useEffect(() => { if (historyFor) void loadHistory(historyFor); }, [historyFor, loadHistory]);

  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    const err = await work().catch((e: any) => e?.message || 'Something went wrong');
    setBusy(false);
    if (err) { setMessage(err); return false; }
    onChanged();
    if (historyFor) void loadHistory(historyFor);
    return true;
  };

  const addProperty = () => run(async () => {
    const r = await graphqlMutation(SAVE_PROPERTY, { listId, propertyCode: code.trim(), propertyName: name.trim(), dataType, description: description.trim() || null });
    if (r.error) return r.error.message || 'Could not save the property';
    setCode(''); setName(''); setDescription('');
    return null;
  });

  const startEdit = (valueId: string, p: ListPropertyDef) => {
    const cell = props?.values[valueId]?.[p.code];
    setEditing({ valueId, property: p.code });
    setDraft({ value: cell?.value ?? '', from: props?.asOfDate ?? '', reason: '' });
  };

  const saveValue = () => run(async () => {
    if (!editing) return null;
    const r = await graphqlMutation(SET_VALUE, { valueId: editing.valueId, propertyCode: editing.property, value: draft.value.trim() === '' ? null : draft.value.trim(), validFrom: draft.from || null, reason: draft.reason.trim() });
    if (r.error) return r.error.message || 'Could not save the value';
    setEditing(null);
    return null;
  });

  const editingProperty = editing ? properties.find((p) => p.code === editing.property) : null;
  const editingValue = editing ? rows.find((r) => r.id === editing.valueId) : null;
  const historyValue = historyFor ? rows.find((r) => r.id === historyFor) : null;

  return (
    <>
      <section className="list-prop-section">
        <h3>Properties</h3>
        <p className="list-prop-note">What each value of this list carries besides its code and label. Calculations read them, so a rating’s factor or CCC flag here is the one every security with that rating uses.</p>
        {properties.length ? (
          <table className="list-prop-table">
            <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Description</th></tr></thead>
            <tbody>
              {properties.map((p) => (
                <tr key={p.id}><td className="mono">{p.code}</td><td>{p.name}</td><td>{p.dataType.toLowerCase()}</td><td>{p.description || <span className="list-prop-nil">—</span>}</td></tr>
              ))}
            </tbody>
          </table>
        ) : <p className="list-prop-note">{loading ? 'Reading the properties…' : 'This list carries no properties yet. Add one below.'}</p>}
        <div className="list-prop-form">
          <label>Code <input className="text-input" value={code} placeholder="rating_factor" onChange={(e) => setCode(e.target.value.toLowerCase())} /></label>
          <label>Name <input className="text-input" value={name} placeholder="Moody's rating factor" onChange={(e) => setName(e.target.value)} /></label>
          <label>Type <select className="text-input" value={dataType} onChange={(e) => setDataType(e.target.value as typeof dataType)}><option value="NUMBER">Number</option><option value="BOOLEAN">Yes / no</option><option value="STRING">Text</option></select></label>
          <label>Description <input className="text-input" value={description} onChange={(e) => setDescription(e.target.value)} /></label>
          <button className="btn btn-primary" disabled={busy || !code.trim() || !name.trim()} onClick={() => void addProperty()}>Add property</button>
        </div>
      </section>

      {error && <div className="list-prop-error" role="alert">{error}</div>}
      {message && <div className="list-prop-error" role="alert">{message}</div>}

      {properties.length > 0 && (
        <section className="list-prop-section">
          <h3>Values{props ? ` as of ${day(props.asOfDate)}` : ''}</h3>
          <p className="list-prop-note">Each cell is the value in force on the As Of date, as on file at the Knowledge date. Choose a cell to change it from a date; what was on file before is kept. Choose a value’s History to see every dated version.</p>
          {editing && editingProperty && editingValue && (
            <div className="list-prop-form" role="group" aria-label="Change a property value">
              <strong>{editingValue.valueLabel} · {editingProperty.name}</strong>
              <label>Value {editingProperty.dataType === 'BOOLEAN'
                ? <select className="text-input" value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })}><option value="">None</option><option value="true">Yes</option><option value="false">No</option></select>
                : <input className="text-input" value={draft.value} inputMode={editingProperty.dataType === 'NUMBER' ? 'decimal' : undefined} onChange={(e) => setDraft({ ...draft, value: e.target.value })} />}</label>
              <label>From <input className="text-input" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} /></label>
              <label>Reason <input className="text-input" value={draft.reason} placeholder="Why it changes" onChange={(e) => setDraft({ ...draft, reason: e.target.value })} /></label>
              <button className="btn btn-primary" disabled={busy || !draft.reason.trim()} onClick={() => void saveValue()}>Save value</button>
              <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
            </div>
          )}
          <div className="list-prop-frame">
            <table className="list-prop-table">
              <thead>
                <tr>
                  <th>Value</th>
                  {properties.map((p) => <th key={p.id} className={p.dataType === 'NUMBER' ? 'num' : undefined} title={p.description || undefined}>{p.name}</th>)}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className={historyFor === r.id ? 'on' : undefined}>
                    <td><span className="mono">{r.valueCode}</span>{r.valueLabel !== r.valueCode ? <small> {r.valueLabel}</small> : null}</td>
                    {properties.map((p) => {
                      const cell = props?.values[r.id]?.[p.code];
                      const on = editing?.valueId === r.id && editing.property === p.code;
                      return (
                        <td key={p.id} className={p.dataType === 'NUMBER' ? 'num' : undefined}>
                          <button type="button" className={`list-prop-cell${on ? ' on' : ''}`} title={cell ? `From ${day(cell.validFrom)}${cell.validTo ? ` to ${day(cell.validTo)}` : ''}${cell.reason ? `. ${cell.reason}` : ''}. Choose to change.` : 'Nothing recorded. Choose to set it.'} onClick={() => startEdit(r.id, p)}>
                            {cell ? shown(p, cell) : <span className="list-prop-nil">—</span>}
                          </button>
                        </td>
                      );
                    })}
                    <td><button type="button" className="btn btn-sm" onClick={() => setHistoryFor(historyFor === r.id ? null : r.id)}>{historyFor === r.id ? 'Hide history' : 'History'}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {historyValue && (
        <section className="list-prop-section">
          <h3>History of {historyValue.valueLabel}</h3>
          {!history ? <p className="list-prop-note">Reading…</p> : !history.length ? <p className="list-prop-note">Nothing has been recorded for this value.</p> : (
            <table className="list-prop-table">
              <thead><tr><th>Property</th><th>Value</th><th>Applies from</th><th>Applies to</th><th>On file from</th><th>On file to</th><th>Reason</th></tr></thead>
              <tbody>
                {history.map((h, i) => (
                  <tr key={i} className={h.knownTo ? 'list-prop-old' : undefined}>
                    <td className="mono">{h.property}</td><td>{h.value}</td><td>{day(h.validFrom)}</td><td>{day(h.validTo) || 'open'}</td>
                    <td>{h.knownFrom ? new Date(h.knownFrom).toLocaleString() : ''}</td><td>{h.knownTo ? new Date(h.knownTo).toLocaleString() : 'now'}</td><td>{h.reason || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </>
  );
}
