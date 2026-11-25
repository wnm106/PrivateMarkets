'use client';

import { useState, type CSSProperties } from 'react';
import {
  describeFit,
  type FieldType,
  type FileFit,
  type ProposedColumn,
  type ProposedRole,
  type RecordTypeProposal,
} from '@/lib/feeds/record-type-fit';
import { domainLabel } from '@/lib/feeds/suggest';

const TYPE_LABELS: { value: FieldType; label: string }[] = [
  { value: 'STRING', label: 'Text' },
  { value: 'NUMBER', label: 'Number' },
  { value: 'CURRENCY', label: 'Money' },
  { value: 'PERCENTAGE', label: 'Percent' },
  { value: 'DATE', label: 'Date' },
  { value: 'BOOLEAN', label: 'Yes or no' },
];

const ROLE_LABELS: { value: ProposedRole; label: string }[] = [
  { value: 'identity', label: 'Tells one record from another' },
  { value: 'name', label: 'The name of the record' },
  { value: 'attribute', label: 'A field' },
  { value: 'skip', label: 'Do not load' },
];

const box: CSSProperties = { border: '1.5px solid #f0cf8f', background: '#fff6e3', borderRadius: 10, padding: 13, display: 'grid', gap: 10 };
const heading: CSSProperties = { fontSize: 14, fontWeight: 700 };
const text: CSSProperties = { fontSize: 13, lineHeight: 1.5 };
const quiet: CSSProperties = { fontSize: 12, color: 'var(--ink-3)' };
const th: CSSProperties = { textAlign: 'left', fontSize: 12, fontWeight: 700, color: 'var(--ink-3)', padding: '4px 8px', borderBottom: '1px solid var(--line)', whiteSpace: 'nowrap' };
const td: CSSProperties = { padding: '6px 8px', borderBottom: '1px solid var(--line)', fontSize: 13, verticalAlign: 'top' };
/** A plain input has no edge in this app, so one a person is meant to type in is given one. */
const field: CSSProperties = { width: '100%', border: '1px solid var(--line)', borderRadius: 6, padding: '5px 8px', background: '#fff', fontSize: 13 };
const linkButton: CSSProperties = { border: 'none', background: 'none', padding: 0, font: 'inherit', fontWeight: 600, cursor: 'pointer', textAlign: 'left', textDecoration: 'underline dotted', textUnderlineOffset: 3 };

/** What stops the record type from being added, or null when it can be. */
function whatIsMissing(name: string, columns: ProposedColumn[]): string | null {
  if (!name.trim()) return 'Name the record type.';
  const used = columns.filter((item) => item.role !== 'skip');
  if (used.filter((item) => item.role === 'identity').length !== 1) return 'Choose the column that tells one record from another.';
  const names = used.filter((item) => item.role === 'attribute').map((item) => item.fieldName.trim().toLowerCase());
  if (names.some((item) => !item)) return 'Name every field, or set its column to do not load.';
  if (new Set(names).size !== names.length) return 'Two fields have the same name. Give them different names.';
  return null;
}

/**
 * Shown when a file's columns do not fit the record types there are. It says how
 * poorly the file fits and offers a record type made from the file's own columns,
 * which the person can rename, change or turn down before anything is created.
 */
export function NewRecordType({
  fileId,
  fit,
  proposal,
  disabled,
  onAdded,
  onKeep,
  onShowColumn,
  beforeAdd,
}: {
  fileId: string;
  fit: FileFit;
  proposal: RecordTypeProposal;
  disabled?: boolean;
  /** The record type was created and the file's columns point at it. Given the file as it now stands. */
  onAdded: (detail: any, added: { name: string; columns: number }) => void | Promise<void>;
  /** The person chose to go on with the mapping as it is. */
  onKeep?: () => void;
  onShowColumn?: (column: string) => void;
  /** Runs first, so a screen holding unsaved mapping choices can store them before the columns are pointed elsewhere. */
  beforeAdd?: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(proposal.name);
  const [columns, setColumns] = useState<ProposedColumn[]>(proposal.columns);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (column: string, next: Partial<ProposedColumn>) => setColumns((current) => current.map((item) => {
    if (item.column === column) return { ...item, ...next };
    // One column identifies the record and one names it. Choosing another gives the first back to the fields.
    if ((next.role === 'identity' || next.role === 'name') && item.role === next.role) return { ...item, role: 'attribute' };
    return item;
  }));

  async function add() {
    setBusy(true);
    setError(null);
    try {
      if (beforeAdd) await beforeAdd();
      const response = await fetch(`/api/feeds/position-file/${fileId}/record-type`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), columns: columns.map(({ column, role, fieldName, dataType }) => ({ column, role, fieldName: fieldName.trim(), dataType })) }),
      });
      const detail = await response.json();
      if (!response.ok) throw new Error(detail.error || 'The record type could not be added');
      await onAdded(detail, { name: name.trim(), columns: columns.filter((item) => item.role !== 'skip').length });
    } catch (err: any) {
      setError(err?.message || 'The record type could not be added');
    } finally {
      setBusy(false);
    }
  }

  const off = disabled || busy;
  const missing = whatIsMissing(name, columns);
  const loaded = columns.filter((item) => item.role !== 'skip').length;

  return (
    <div style={box} role="region" aria-label="This file does not fit a record type">
      <span style={heading}>This file does not fit the record types you have</span>
      <span style={text}>{describeFit(fit, domainLabel)}</span>

      {!open ? (
        <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="load-btn" disabled={off} onClick={() => setOpen(true)}>Set up a new record type</button>
          {onKeep && <button type="button" className="load-btn sec" disabled={off} onClick={onKeep}>Keep the mapping as it is</button>}
          <span style={quiet}>A new record type holds {proposal.columns.length} of this file’s columns. Nothing is created until you confirm it.</span>
        </span>
      ) : (
        <div style={{ display: 'grid', gap: 10, background: '#fff', border: '1px solid var(--line)', borderRadius: 8, padding: 12 }}>
          <label style={{ display: 'grid', gap: 4, fontSize: 13, maxWidth: 420 }}>
            <span style={{ fontWeight: 600 }}>What one row of this file is</span>
            <input aria-label="Name of the new record type" style={field} value={name} disabled={off} onChange={(event) => setName(event.target.value)} placeholder="Card transaction" />
            <span style={quiet}>The name of the record type, in the singular. Each of the {proposal.rowCount.toLocaleString()} rows becomes one.</span>
          </label>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 760, tableLayout: 'fixed' }}>
              <colgroup>
                <col />
                <col style={{ width: 250 }} />
                <col style={{ width: '28%' }} />
                <col style={{ width: 130 }} />
              </colgroup>
              <thead>
                <tr>
                  <th style={th}>Column in the file</th>
                  <th style={th}>Use it as</th>
                  <th style={th}>Field name</th>
                  <th style={th}>Holds</th>
                </tr>
              </thead>
              <tbody>
                {columns.map((item) => (
                  <tr key={item.column} style={item.role === 'skip' ? { color: 'var(--ink-3)' } : undefined}>
                    <td style={td}>
                      {onShowColumn
                        ? <button type="button" style={linkButton} title="Show where this column is in the file" onClick={() => onShowColumn(item.column)}>{item.column}</button>
                        : <span style={{ fontWeight: 600 }}>{item.column}</span>}
                      {item.samples.length > 0 && <div style={{ ...quiet, overflowWrap: 'anywhere' }}>{item.samples.map((sample) => (sample.length > 48 ? `${sample.slice(0, 48)}…` : sample)).join(' · ')}</div>}
                    </td>
                    <td style={td}>
                      <select aria-label={`Use ${item.column} as`} style={field} value={item.role} disabled={off} onChange={(event) => change(item.column, { role: event.target.value as ProposedRole })}>
                        {ROLE_LABELS.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}
                      </select>
                    </td>
                    <td style={td}>
                      {item.role === 'attribute' && (
                        <input aria-label={`Field name for ${item.column}`} style={field} value={item.fieldName} disabled={off} onChange={(event) => change(item.column, { fieldName: event.target.value })} />
                      )}
                      {item.role === 'identity' && (
                        <span style={quiet}>
                          {item.distinctCount.toLocaleString()} different values in {proposal.rowCount.toLocaleString()} rows.
                          {item.distinctCount < proposal.rowCount ? ' Rows that share a value load as one record.' : ''}
                        </span>
                      )}
                      {item.role === 'name' && <span style={quiet}>Shown as the name of each record.</span>}
                      {item.role === 'skip' && <span style={quiet}>Left out of the load.</span>}
                    </td>
                    <td style={td}>
                      {item.role === 'attribute' && (
                        <select aria-label={`What ${item.column} holds`} style={field} value={item.dataType} disabled={off} onChange={(event) => change(item.column, { dataType: event.target.value as FieldType })}>
                          {TYPE_LABELS.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
                        </select>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {error && <span role="alert" style={{ ...text, color: '#b42318' }}>{error}</span>}
          <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="button" className="load-btn" disabled={off || Boolean(missing)} onClick={() => { void add(); }}>
              {busy ? 'Adding…' : 'Add this record type'}
            </button>
            <button type="button" className="load-btn sec" disabled={off} onClick={() => setOpen(false)}>Not now</button>
            <span style={quiet}>
              {missing || `Adds the record type ${name.trim()} with ${loaded - columns.filter((item) => item.role === 'identity' || item.role === 'name').length} fields, and maps ${loaded} columns to it. No values are loaded yet.`}
            </span>
          </span>
        </div>
      )}
    </div>
  );
}
