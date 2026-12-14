import { useEffect, useState } from 'react';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { storedFilePath, viewStoredFile } from '../lib/data';
import { longDate } from '../lib/format';
import type { StoredFileView } from '../lib/types';
import { RecBit, RecCell } from './RecInspect';

/*
 * The file a review run processed, opened on the page.
 *
 * A PDF (or a picture) is shown as the administrator sent it. Every file also shows what was read from it: each table
 * the loader found, fifty rows at a time. Download gives the original bytes; Load data has the full load review.
 */

const STATUS_WORD: Record<string, string> = { COMPLETED: 'Loaded', LOADED: 'Loaded', FAILED: 'Failed', PENDING: 'Not loaded yet', PROCESSING: 'Loading', STAGED: 'Staged' };

const stamp = (value: string | null | undefined) => {
  if (!value) return '—';
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? '—' : at.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};

export function PackFileViewer({ fileId, fileName, onClose }: { fileId: string; fileName: string; onClose: () => void }) {
  const host = useSurfaceHost();
  const [view, setView] = useState<StoredFileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [table, setTable] = useState<string | null>(null);
  const [from, setFrom] = useState(0);
  const [showing, setShowing] = useState<'file' | 'read'>('file');

  useEffect(() => {
    let live = true;
    setError(null);
    viewStoredFile(host, fileId, { table, from })
      .then((next) => {
        if (!live) return;
        setView(next);
        if (table == null && next.table) setTable(next.table);
        // Only a PDF or a picture can be shown as sent; anything else opens on what was read from it.
        if (next.file.kind === 'other') setShowing('read');
      })
      .catch((caught) => { if (live) setError(caught instanceof Error ? caught.message : 'The file could not be opened.'); });
    return () => { live = false; };
    // The host object changes with the user's dates; the stored file does not depend on them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId, table, from]);

  const href = host.href(storedFilePath(fileId));
  const name = view?.file.fileName || fileName;
  const tableName = view?.file.tables.find((item) => item.id === (view?.table ?? table))?.name ?? 'Main table';
  const rows = view?.rows;
  const summary = view?.file.resultSummary;
  const how = (label: string, value: string, extra: Array<{ label: string; value: string }> = []) => () => ({
    title: `${name}: ${label}`,
    value,
    formula: 'Read from the stored file this review run processed, as Load data keeps it.',
    rows: [{ label: 'File', value: name }, { label: 'Received', value: stamp(view?.file.receivedAt) }, ...extra],
  });
  const status = view ? STATUS_WORD[view.file.status] ?? view.file.status : '';
  const loaded = summary ? `${summary.created ?? 0} records created, ${summary.matched ?? 0} matched, ${(summary.attributesCreated ?? 0) + (summary.attributesUpdated ?? 0)} values written` : 'No load result kept';

  return (
    <div className="rec-file" aria-label={`The pack file ${name}`}>
      <div className="rec-file-head">
        <div className="rec-file-title">
          <strong>{name}</strong>
          {view ? (
            <span className="rec-note">
              <RecBit display={`Received ${stamp(view.file.receivedAt)}`} how={how('Received', stamp(view.file.receivedAt))}>Received {stamp(view.file.receivedAt)}</RecBit>
              {' · '}
              <RecBit display={status} how={how('Load status', status, [{ label: 'Finished', value: stamp(view.file.completedAt) }])}>{status}</RecBit>
              {view.file.asOfDate ? <> · <RecBit display={longDate(view.file.asOfDate)} how={how('Loaded as of', longDate(view.file.asOfDate))}>as of {longDate(view.file.asOfDate)}</RecBit></> : null}
              {' · '}
              <RecBit display={loaded} how={how('What the load wrote', loaded)}>{loaded}</RecBit>
            </span>
          ) : null}
        </div>
        <div className="rec-file-actions">
          {view && view.file.kind !== 'other' ? (
            <div className="rec-seg" role="tablist" aria-label="Show">
              <button type="button" role="tab" aria-selected={showing === 'file'} className={showing === 'file' ? 'on' : ''} onClick={() => setShowing('file')}>The file as sent</button>
              <button type="button" role="tab" aria-selected={showing === 'read'} className={showing === 'read' ? 'on' : ''} onClick={() => setShowing('read')}>What was read</button>
            </div>
          ) : null}
          <a className="btn" href={href} download={name}>Download</a>
          <SurfaceLink className="btn" href={`/imports?file=${encodeURIComponent(fileId)}`}>Open in Load data</SurfaceLink>
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
      {error ? <div className="xp-error" role="alert">{error}</div> : null}
      {!view && !error ? <div className="xp-empty">Opening {name}…</div> : null}
      {view && showing === 'file' && view.file.kind === 'pdf' ? (
        <iframe className="rec-file-frame" title={name} src={href} />
      ) : null}
      {view && showing === 'file' && view.file.kind === 'image' ? (
        <div className="rec-file-picture"><img src={href} alt={name} /></div>
      ) : null}
      {view && showing === 'read' ? (
        <>
          {view.file.tables.length > 1 ? (
            <label className="rec-file-table">
              <span>Table</span>
              <select value={view.table ?? ''} onChange={(event) => { setFrom(0); setTable(event.target.value); }} aria-label="Table read from the file">
                {view.file.tables.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.rowCount} rows)</option>)}
              </select>
            </label>
          ) : null}
          {rows && rows.headers.length ? (
            <>
              <div className="da-gridwrap rec-file-grid">
                <table className="da-grid">
                  <thead><tr><th className="num">Row</th>{rows.headers.map((header) => <th key={header}>{header}</th>)}</tr></thead>
                  <tbody>
                    {rows.rows.map((row, index) => {
                      const at = String(rows.from + index + 1);
                      return (
                        <tr key={at}>
                          <RecCell className="num" display={at} how={how(`row ${at}`, at, [{ label: 'Table', value: tableName }])}>{at}</RecCell>
                          {rows.headers.map((header) => {
                            const value = row[header] ?? '';
                            return (
                              <RecCell key={header} display={value || 'Blank'} how={how(`${header}, row ${at}`, value || 'Blank', [{ label: 'Table', value: tableName }, { label: 'Row', value: at }, { label: 'Column', value: header }])}>
                                {value}
                              </RecCell>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="rec-file-pager">
                <span className="rec-note">Rows {rows.rowCount ? rows.from + 1 : 0} to {rows.from + rows.rows.length} of {rows.rowCount} in {tableName}</span>
                <button type="button" className="btn" disabled={rows.from === 0} onClick={() => setFrom(Math.max(0, rows.from - 50))}>Previous</button>
                <button type="button" className="btn" disabled={rows.from + rows.rows.length >= rows.rowCount} onClick={() => setFrom(rows.from + 50)}>Next</button>
              </div>
            </>
          ) : <div className="xp-empty">Nothing was read into a table from this file. Download it to see it as sent.</div>}
        </>
      ) : null}
    </div>
  );
}
