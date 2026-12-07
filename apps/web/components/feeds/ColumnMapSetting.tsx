'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Derived } from '@/components/detail/DerivedValue';
import { TRANSFORM_CHIPS, TargetSelect, fieldLabel, groupTargets, namesAsIdentity } from '@/components/feeds/column-controls';
import { TRANSFORM_OPTIONS, applyTarget, targetKey, type ColumnAssignment, type MappingTarget } from '@/lib/feeds/suggest';
import { compareColumns } from '@tapestrai/mcp-server/src/feeds/map-compare';
import { changeText } from '@/components/feeds/MapChoice';

/**
 * A proposed load's column map in a workflow review, edited with the same
 * controls as the load screen. What the reviewer approves is what loads, and
 * the load saves it as the map's next version. docs/IMPORT_MAPS.md.
 */

let targetsRead: Promise<MappingTarget[]> | null = null;
function readTargets(): Promise<MappingTarget[]> {
  targetsRead ??= fetch('/api/feeds/import-maps')
    .then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'The fields could not be read.');
      return body.targets as MappingTarget[];
    })
    .catch((error) => { targetsRead = null; throw error; });
  return targetsRead;
}

/** Whether a setting's rows are a file's column map. */
export function isColumnMap(value: unknown): value is ColumnAssignment[] {
  return Array.isArray(value) && value.length > 0 && value.every((row) => row && typeof row === 'object' && typeof (row as ColumnAssignment).sourceColumn === 'string' && typeof (row as ColumnAssignment).role === 'string');
}

export function ColumnMapSetting({ label, proposed, value, onChange }: {
  label: string;
  /** The map the agent proposed. */
  proposed: ColumnAssignment[];
  /** The map as the reviewer has it now. */
  value: ColumnAssignment[];
  /** The reviewer's map, or null to go back to the agent's. */
  onChange: (next: ColumnAssignment[] | null) => void;
}) {
  const [targets, setTargets] = useState<MappingTarget[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    readTargets().then((list) => { if (live) setTargets(list); }).catch((caught) => { if (live) setError(caught instanceof Error ? caught.message : 'The fields could not be read.'); });
    return () => { live = false; };
  }, []);
  const byGroup = useMemo(() => groupTargets(targets || []), [targets]);
  const asName = useMemo(() => namesAsIdentity(value), [value]);
  const changes = useMemo(() => compareColumns(proposed, value), [proposed, value]);

  const set = (index: number, next: ColumnAssignment) => {
    const all = value.map((item, at) => (at === index ? next : item));
    onChange(compareColumns(proposed, all).length ? all : null);
  };

  return (
    <div className="colmap">
      <div className="colmap-head">
        <span>{label}</span>
        {changes.length > 0 && (
          <>
            <Derived
              name="Columns you changed"
              how={() => ({ title: 'Columns changed from the agent\'s map', value: String(changes.length), formula: 'Columns whose field, cleanup or row filter differ from what the agent proposed.', rows: changes.map((change) => ({ label: change.column, value: targets ? changeText(change, targets) : change.column })) })}
            >
              <b>{changes.length} changed</b>
            </Derived>
            <button type="button" className="colmap-undo" onClick={() => onChange(null)}>Use the agent&apos;s map</button>
          </>
        )}
      </div>
      {error && <p role="alert" className="colmap-note">{error}</p>}
      {!targets && !error && <p className="colmap-note">Reading the fields…</p>}
      {targets && (
        <div className="colmap-frame">
          <table className="colmap-table">
            <thead><tr><th>Column in the file</th><th>Goes to</th><th>Clean up</th></tr></thead>
            <tbody>
              {value.map((column, index) => {
                const was = proposed.find((item) => item.sourceColumn === column.sourceColumn);
                const edited = was && targetKey(was) !== targetKey(column);
                return (
                  <tr key={column.sourceColumn} className={edited ? 'edited' : undefined}>
                    <th scope="row">{column.sourceColumn}</th>
                    <td>
                      <Derived
                        name={`${column.sourceColumn}: where it goes`}
                        how={() => ({ title: `${column.sourceColumn}: where it goes`, value: fieldLabel(column, targets, asName), formula: edited && was ? `You changed it from ${fieldLabel(was, targets)}, the agent's choice.` : `The agent's choice: ${column.suggestion?.reason || 'no reason given'}.` })}
                      >
                        <TargetSelect
                          ariaLabel={`Field for ${column.sourceColumn}`}
                          value={targetKey(column)}
                          targets={targets}
                          targetsByGroup={byGroup}
                          nameAsIdentity={asName}
                          onChange={(key) => {
                            const target = targets.find((item) => item.key === key);
                            if (target) set(index, { ...applyTarget(column, target), suggestion: { method: 'manual', confidence: 1, reason: 'Chosen by the reviewer.' } });
                          }}
                        />
                      </Derived>
                    </td>
                    <td>
                      {column.role === 'ignore' ? <span className="colmap-muted">—</span> : (
                        <select aria-label={`Clean up ${column.sourceColumn}`} value={column.transform.kind} onChange={(event) => set(index, { ...column, transform: { ...column.transform, kind: event.target.value as ColumnAssignment['transform']['kind'] } })}>
                          {TRANSFORM_OPTIONS.map((option) => <option key={option.kind} value={option.kind}>{TRANSFORM_CHIPS[option.kind] || option.label}</option>)}
                        </select>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="colmap-note">Approving loads the table with this map and saves it as the map&apos;s next version. <Link href="/maps" target="_blank">Import maps</Link> keeps every version.</p>
    </div>
  );
}
