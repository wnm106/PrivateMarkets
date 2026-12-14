'use client';

import { useState } from 'react';
import { countOf } from '@/components/feeds/BatchChecks';
import { describeChanges } from '@tapestrai/mcp-server/src/feeds/absence';
import type { BatchDetail } from '@tapestrai/mcp-server/src/feeds/load-batches';

const STATE_LABEL: Record<string, string> = {
  PLANNED: 'closes on promote',
  APPLIED: 'closed',
  HELD: 'held',
  KEPT: 'kept open',
  REVERTED: 'reverted',
};

/**
 * Records the map's scope holds that the file leaves out (docs/LOAD_ABSENCE.md).
 * On a staged batch each one can be kept open with a reason. When a guardrail
 * holds the closures, a person can close them anyway with a reason: on promote
 * for a staged batch, or afterwards for one already promoted.
 */
export function AbsentRecords({
  batch,
  busy,
  canPromote,
  closeAnyway,
  onCloseAnyway,
  onKeep,
  onApplyHeld,
}: {
  batch: BatchDetail;
  busy: boolean;
  canPromote: boolean;
  /** The reason typed to close held records when the batch is promoted. */
  closeAnyway?: string;
  onCloseAnyway?: (reason: string) => void;
  onKeep?: (absenceId: string, keep: boolean, reason: string) => Promise<void>;
  onApplyHeld?: (reason: string) => Promise<void>;
}) {
  const [keeping, setKeeping] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [applyReason, setApplyReason] = useState('');
  const absence = batch.absence;
  if (!absence || (absence.records.length === 0 && absence.warnings.length === 0)) return null;
  const staged = batch.status === 'STAGED';
  const records = absence.records;
  const closing = records.filter((row) => row.state === 'PLANNED' || row.state === 'APPLIED').length;
  const kept = records.filter((row) => row.state === 'KEPT').length;
  const heldRows = records.filter((row) => row.state === 'HELD').length;
  const partitions = absence.partitions.filter((count) => count.absent > 0);

  async function keep(absenceId: string, value: boolean) {
    if (!onKeep) return;
    try {
      await onKeep(absenceId, value, reason);
      setKeeping(null);
      setReason('');
    } catch {
      // The caller shows why; the box stays open.
    }
  }

  return (
    <section className="load-absent">
      <h4>Not in this file</h4>
      <p className="load-sub" style={{ margin: 0 }}>
        {records.length === 0
          ? 'Every record this map is complete for is in the file.'
          : <>
              <b>{countOf(records.length, 'record')}</b> this map is complete for {records.length === 1 ? 'is' : 'are'} not in the file
              {partitions.length > 0 && <> ({partitions.map((count) => `${count.absent} of ${count.inScope} under ${count.partitionCode}`).join('; ')})</>}.{' '}
              {staged
                ? <>On promote, {countOf(closing, 'record')} {closing === 1 ? 'closes' : 'close'} as of {batch.asOfDate}{kept > 0 && <>, {kept} kept open</>}.</>
                : <>{countOf(closing, 'record')} closed as of {batch.asOfDate}{kept > 0 && <>, {kept} kept open</>}{heldRows > 0 && <>, {heldRows} held</>}.</>}
            </>}
      </p>
      {absence.held.length > 0 && records.length > 0 && (
        <div className="load-absent-held" role="status">
          <b>{staged ? 'These will not close on promote:' : 'These were not closed:'}</b>
          <ul>{absence.held.map((line) => <li key={line}>{line}</li>)}</ul>
          {staged && canPromote && onCloseAnyway && (
            <label className="load-sub" style={{ display: 'grid', gap: 4, margin: 0 }}>
              <span>The rows in the file still load. To close the missing records too, say why.</span>
              <input aria-label="Reason to close them anyway" value={closeAnyway || ''} onChange={(event) => onCloseAnyway(event.target.value)} placeholder="Reason to close them anyway" />
            </label>
          )}
          {!staged && heldRows > 0 && canPromote && onApplyHeld && (
            <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input aria-label="Reason to close the held records" value={applyReason} onChange={(event) => setApplyReason(event.target.value)} placeholder="Reason to close them now" />
              <button type="button" className="btn" disabled={busy || !applyReason.trim()} onClick={() => void onApplyHeld(applyReason)}>
                Close {countOf(heldRows, 'held record')} as of {batch.asOfDate}
              </button>
            </span>
          )}
        </div>
      )}
      {absence.warnings.map((line) => <p key={line} className="load-sub" style={{ margin: 0, color: '#b54708' }}>{line}</p>)}
      {records.length > 0 && (
        <details>
          <summary>The records ({records.length})</summary>
          <ul style={{ margin: '4px 0 8px 18px' }}>
            {records.slice(0, 200).map((row) => (
              <li key={row.id} style={{ marginBottom: 6 }}>
                <b>{row.entityName || row.entityCode}</b>{row.partitionCode ? ` · ${row.partitionCode}` : ''}
                {' · '}{describeChanges(row.changes)}
                {' · '}<span className="load-absent-state">{STATE_LABEL[row.state] || row.state.toLowerCase()}</span>
                {row.reason && <> · {row.reason}</>}
                {staged && onKeep && row.state === 'PLANNED' && keeping !== row.id && (
                  <>{' '}<button type="button" className="btn" disabled={busy} onClick={() => { setKeeping(row.id); setReason(''); }}>Keep open</button></>
                )}
                {staged && onKeep && row.state === 'KEPT' && (
                  <>{' '}<button type="button" className="btn" disabled={busy} onClick={() => void keep(row.id, false)}>Close it after all</button></>
                )}
                {keeping === row.id && (
                  <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                    <input aria-label="Why it is still held" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why it is still held" />
                    <button type="button" className="btn" disabled={busy || !reason.trim()} onClick={() => void keep(row.id, true)}>Keep open</button>
                    <button type="button" className="btn" onClick={() => setKeeping(null)}>Cancel</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {records.length > 200 && <p className="load-sub">and {records.length - 200} more</p>}
        </details>
      )}
    </section>
  );
}
