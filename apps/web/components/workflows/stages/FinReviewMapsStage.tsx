'use client';

import { useCallback, useEffect, useState } from 'react';
import { ConfirmButton } from '@/components/feeds/ConfirmButton';
import { SourcePane, type SourceTarget } from '@/components/feeds/SourcePane';
import type { FinancialReview, ReviewFile } from '@tapestrai/mcp-server/src/feeds/financial-review';
import type { StageScreenProps } from './index';
import { useReportProgress } from './useProgress';

/**
 * The financial review's one check of how every file was read: each file
 * with what it is and the extraction map that read it, the lines without a
 * field, and the lines two files give differently. A map is changed on Import
 * maps; the person then reads the files again here and confirms.
 */

const money = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

async function json<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'That could not be done');
  return data as T;
}

function mapCell(file: ReviewFile) {
  if (!file.map?.mapCode) return <span className="frs-quiet">{file.role === 'STATEMENTS' ? 'No map' : 'Not read as statements'}</span>;
  return (
    <span style={{ display: 'grid', gap: 2 }}>
      <a href={`/maps?map=${encodeURIComponent(file.map.mapCode)}`} target="_blank" rel="noreferrer">{file.map.name || file.map.mapCode}</a>
      <span className="frs-quiet">
        {file.map.created ? 'New, made from this file' : `Existing, ${Math.round(file.map.similarity * 100)}% alike`} · v{file.map.version ?? 1}
        {file.map.overrides ? ` · ${plural(file.map.overrides, 'override')}` : ''}
      </span>
    </span>
  );
}

export function FinReviewMapsStage({ stage, busy, onComplete, onProgress }: StageScreenProps) {
  const reviewId = String(stage.args.reviewId || '');
  const [review, setReview] = useState<FinancialReview | null>(null);
  const [headline, setHeadline] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [looking, setLooking] = useState<{ instanceId: string; fileName: string; target: SourceTarget | null } | null>(null);

  const load = useCallback(async () => {
    if (!reviewId) return setError('This stage was not given a review.');
    try {
      const body = await json<{ review: FinancialReview; headline: string }>(`/api/feeds/financial-reviews/${reviewId}`);
      setReview(body.review);
      setHeadline(body.headline);
    } catch (err: any) {
      setError(err.message);
    }
  }, [reviewId]);

  useEffect(() => {
    void load();
  }, [load]);

  const statements = review?.files.filter((file) => file.role === 'STATEMENTS') || [];
  const unplaced = statements.reduce((total, file) => total + file.counts.unplaced, 0);
  const conflicts = review?.combined.conflicts || [];

  useReportProgress(onProgress, review ? {
    parts: [
      { label: 'Check each file was read with the right extraction map', done: false, note: plural(review.files.length, 'file') },
      { label: 'Look at the lines with no field and the lines files give differently', done: false, note: `${unplaced} without a field, ${conflicts.length} differ` },
      { label: 'Confirm the reading, or stop the run', done: false },
    ],
  } : null);

  async function readAgain() {
    setWorking(true);
    setError(null);
    try {
      const body = await json<{ review: FinancialReview; headline: string }>(`/api/feeds/financial-reviews/${reviewId}`, { action: 'read' });
      setReview(body.review);
      setHeadline(body.headline);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setWorking(false);
    }
  }

  if (error && !review) return <div role="alert" style={{ color: 'var(--red)' }}>{error}</div>;
  if (!review) return <div className="frs-quiet">Reading the review…</div>;

  const names = review.combined.names || {};
  const disabled = busy || working;
  const show = (file: { instanceId: string; fileName: string }, page?: number | null, label?: string, box?: { page: number; x: number; y: number; w: number; h: number } | null) =>
    setLooking({ instanceId: file.instanceId, fileName: file.fileName, target: box ? { box: { ...box, precision: 'cell' }, label } : page && label ? { label: `${label}, page ${page}` } : null });

  return (
    <div className="frs" style={{ display: 'grid', gap: 12 }}>
      <p className="load-sub" style={{ margin: 0 }}>{headline}</p>
      {error && <div role="alert" style={{ color: 'var(--red)' }}>{error}</div>}

      <div className={looking ? 'stage-split' : undefined}>
        <div style={{ display: 'grid', gap: 12, minWidth: 0, alignContent: 'start' }}>
          <section className="frs-band">
            <h4>Each file and the map that read it</h4>
            <div className="frs-scroll">
              <table className="frs-table">
                <thead>
                  <tr><th>#</th><th>File</th><th>What it is</th><th>Extraction map</th><th className="num">Placed</th><th className="num">Left out</th><th className="num">No field</th><th>Quarters</th></tr>
                </thead>
                <tbody>
                  {review.files.map((file) => (
                    <tr key={file.instanceId}>
                      <td>{file.order}</td>
                      <td className="frs-file"><button type="button" className="frs-link" onClick={() => show(file)}>{file.fileName}</button>{file.problem && <span className="frs-warn">{file.problem}</span>}</td>
                      <td>{file.roleWords}{file.certificate ? <span className="frs-quiet">{plural(file.certificate.covenants, 'covenant')}{file.certificate.testDate ? `, tested ${file.certificate.testDate}` : ''}</span> : null}{file.role === 'STATEMENTS' && !file.settled && file.settleNote ? <span className="frs-warn">{file.settleNote}</span> : null}</td>
                      <td>{mapCell(file)}</td>
                      <td className="num">{file.role === 'STATEMENTS' ? file.counts.placed : ''}</td>
                      <td className="num">{file.role === 'STATEMENTS' ? file.counts.leftOut : ''}</td>
                      <td className="num">{file.role === 'STATEMENTS' ? file.counts.unplaced : ''}</td>
                      <td className="frs-date">{file.quarters.length ? file.quarters.map((quarter) => `${quarter.periodEnd}${quarter.basis === 'ACTUAL' ? '' : ` ${quarter.basis.toLowerCase()}`}`).join('\n') : <span className="frs-quiet">None</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="frs-quiet">Open a map to change how its file is read: skip a table, set a column, move a line to another field or leave it out. Then read the files again.</p>
          </section>

          <section className="frs-band">
            <h4>Lines the files give differently</h4>
            {conflicts.length === 0 ? (
              <p className="frs-quiet">{review.combined.agreeing ? `The files agree on all ${plural(review.combined.agreeing, 'line')} they share, to rounding.` : 'No two files give the same line.'}</p>
            ) : (
              <div className="frs-scroll">
                <table className="frs-table">
                  <thead><tr><th>Line</th><th>Quarter</th><th>Figures by file</th><th>Latest received</th></tr></thead>
                  <tbody>
                    {conflicts.slice(0, 40).map((conflict) => (
                      <tr key={`${conflict.periodEnd}|${conflict.basis}|${conflict.code}`}>
                        <td>{names[conflict.code] || conflict.code}</td>
                        <td className="frs-date">{conflict.periodEnd}{conflict.basis === 'ACTUAL' ? '' : ` ${conflict.basis.toLowerCase()}`}</td>
                        <td>
                          {conflict.values.map((one) => (
                            <button key={one.instanceId} type="button" className="frs-link frs-figure" onClick={() => show(one, one.page, names[conflict.code] || conflict.code, one.box)}>
                              {money(one.value)} <span className="frs-quiet">in {one.fileName}{one.page ? `, page ${one.page}` : ''}</span>
                            </button>
                          ))}
                        </td>
                        <td className="frs-file">{conflict.latest.fileName}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {statements.some((file) => file.fieldProposals?.length) && (
            <section className="frs-band">
              <h4>Lines with no field</h4>
              <ul className="frs-plain">
                {statements.flatMap((file) => (file.fieldProposals || []).map((line) => (
                  <li key={`${file.instanceId}|${line.label}`}>
                    <button type="button" className="frs-link" onClick={() => show(file, line.pages.find((page) => page != null) ?? null, line.label)}>{line.label}</button>
                    <span className="frs-quiet"> in {file.fileName}{line.pages.length ? `, page ${line.pages.filter((page) => page != null).join(', ')}` : ''}. Not loaded.</span>
                  </li>
                )))}
              </ul>
            </section>
          )}
        </div>
        {looking && (
          <div className="stage-source">
            <SourcePane instanceId={looking.instanceId} fileName={looking.fileName} target={looking.target} height="min(64vh, 560px)" />
          </div>
        )}
      </div>

      <span style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <ConfirmButton className="load-btn sec" disabled={disabled} confirmLabel="Yes, stop the run" title="Nothing has been loaded, so nothing needs undoing." onConfirm={() => void onComplete('abandoned', { reviewId })}>
          Stop the run
        </ConfirmButton>
        <button type="button" className="load-btn sec" disabled={disabled} onClick={readAgain}>{working ? 'Reading…' : 'Read the files again'}</button>
        <button type="button" className="load-btn" disabled={disabled || statements.length === 0} onClick={() => onComplete('confirmed', { reviewId })}>
          {busy ? 'Working…' : 'Confirm the reading'}
        </button>
      </span>
    </div>
  );
}
