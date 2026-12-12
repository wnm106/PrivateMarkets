'use client';

import { useCallback, useEffect, useState } from 'react';
import { BatchChecks, countOf } from '@/components/feeds/BatchChecks';
import { ConfirmButton } from '@/components/feeds/ConfirmButton';
import { SourcePane, type SourceTarget } from '@/components/feeds/SourcePane';
import type { BatchDetail } from '@tapestrai/mcp-server/src/feeds/load-batches';
import type { FinancialReview } from '@tapestrai/mcp-server/src/feeds/financial-review';
import type { StageScreenProps } from './index';
import { useReportProgress } from './useProgress';

async function json<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'That could not be done');
  return data as T;
}

/**
 * The quality stage of a financial review: one staged batch per statement
 * file, each with its checks. The person picks a file, corrects what is
 * wrong in it, and approves every file together, or discards them.
 */
export function FinReviewQualityStage({ stage, busy, onComplete, onProgress }: StageScreenProps) {
  const reviewId = String(stage.args.reviewId || '');
  const [review, setReview] = useState<FinancialReview | null>(null);
  const [fileId, setFileId] = useState<string | null>(null);
  const [batch, setBatch] = useState<BatchDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [override, setOverride] = useState('');
  const [pointing, setPointing] = useState<SourceTarget | null>(null);
  const mayApprove = stage.allowedOutcomes.includes('approved');

  const loadReview = useCallback(async () => {
    if (!reviewId) return setError('This stage was not given a review.');
    try {
      const body = await json<{ review: FinancialReview }>(`/api/feeds/financial-reviews/${reviewId}`);
      setReview(body.review);
      setFileId((current) => current || body.review.files.find((file) => file.role === 'STATEMENTS')?.instanceId || null);
    } catch (err: any) {
      setError(err.message);
    }
  }, [reviewId]);

  useEffect(() => {
    void loadReview();
  }, [loadReview]);

  const files = review?.files.filter((file) => file.role === 'STATEMENTS') || [];
  const file = files.find((one) => one.instanceId === fileId) || null;
  const batchId = file?.batch?.id || null;

  useEffect(() => {
    setBatch(null);
    setPointing(null);
    if (!batchId) return;
    json<{ batch: BatchDetail }>(`/api/feeds/batches/${batchId}`).then((body) => setBatch(body.batch)).catch((err) => setError(err.message));
  }, [batchId]);

  async function correct(valueId: string, value: string, reason: string) {
    if (!batchId) return;
    setError(null);
    try {
      setBatch((await json<{ batch: BatchDetail }>(`/api/feeds/batches/${batchId}`, { action: 'edit', valueId, value, reason })).batch);
      await loadReview();
    } catch (err: any) {
      setError(err?.message || 'The correction could not be saved');
      throw err;
    }
  }

  const blocking = files.reduce((total, one) => total + (one.batch?.blocking ?? 0), 0);
  const unstaged = files.filter((one) => !one.batch);
  useReportProgress(onProgress, review ? {
    parts: [
      { label: 'Correct the values that fail a critical check in each file', done: blocking === 0 || Boolean(override.trim()), note: blocking === 0 ? 'None fail' : `${countOf(blocking, 'critical check')} fail` },
      { label: 'Approve every file to make it live, or discard them', done: false },
    ],
  } : null);

  if (error && !review) return <div role="alert" style={{ color: 'var(--red)' }}>{error}</div>;
  if (!review) return <div className="frs-quiet">Reading the staged files…</div>;

  return (
    <div className="frs" style={{ display: 'grid', gap: 12 }}>
      <p className="load-sub" style={{ margin: 0 }}>
        {files.length - unstaged.length} of {files.length} statement {files.length === 1 ? 'file is' : 'files are'} staged, each as its own batch so every value keeps its file. Nothing is live yet.
      </p>
      {error && <div role="alert" style={{ color: 'var(--red)' }}>{error}</div>}

      <div role="tablist" aria-label="Staged files" className="frs-tabs">
        {files.map((one) => (
          <button key={one.instanceId} type="button" role="tab" aria-selected={one.instanceId === fileId} className={one.instanceId === fileId ? 'on' : undefined} onClick={() => setFileId(one.instanceId)}>
            {one.order}. {one.fileName}
            <span className={one.batch?.blocking ? 'frs-warn' : 'frs-quiet'}>
              {one.batch ? (one.batch.blocking ? countOf(one.batch.blocking, 'critical check') : `${one.batch.added + one.batch.changed} values to write`) : 'Not staged'}
            </span>
          </button>
        ))}
      </div>

      {file && !file.batch && <p className="frs-warn" role="alert">{file.problem || 'This file did not stage.'} Open it in Load data to fix it, or discard the review and start again without it.</p>}

      {file?.batch && (
        <div className={file.instanceId ? 'stage-split' : undefined}>
          <section className="load-section" style={{ display: 'grid', gap: 10, minWidth: 0 }}>
            {!batch ? (
              <p className="frs-quiet">Reading the staged values…</p>
            ) : (
              <div className="load-card" style={{ display: 'grid', gap: 8 }}>
                <BatchChecks
                  batch={batch}
                  busy={busy}
                  onCorrect={correct}
                  onShowSource={(failure) => setPointing({ row: failure.originRow ?? undefined, column: failure.originColumn ?? undefined, label: [failure.entityName, failure.attributeName || failure.attributeCode].filter(Boolean).join(' · ') })}
                />
              </div>
            )}
          </section>
          <div className="stage-source">
            <SourcePane instanceId={file.instanceId} fileName={file.fileName} target={pointing} height="min(64vh, 560px)" />
          </div>
        </div>
      )}

      {blocking > 0 && mayApprove && (
        <label className="load-sub" style={{ display: 'grid', gap: 4, margin: 0 }}>
          <span>{countOf(blocking, 'critical check')} would fail across the files. Correct the values, or say why they should be made live anyway.</span>
          <input aria-label="Reason to approve anyway" value={override} onChange={(event) => setOverride(event.target.value)} placeholder="Reason to approve anyway" />
        </label>
      )}

      <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end' }}>
        {!mayApprove && <span className="load-sub">Approving needs the load.promote permission. Ask a client admin.</span>}
        <ConfirmButton className="load-btn sec" disabled={busy} confirmLabel="Yes, discard them" title="Nothing has been made live, so there is nothing to undo." onConfirm={() => void onComplete('discarded', {})}>
          Discard
        </ConfirmButton>
        <button
          type="button"
          className="load-btn"
          disabled={busy || !mayApprove || unstaged.length > 0 || files.length === 0 || (blocking > 0 && !override.trim())}
          onClick={() => onComplete('approved', override.trim() ? { overrideReason: override.trim() } : {})}
        >
          {busy ? 'Working…' : `Approve ${files.length === 1 ? 'the file' : `all ${files.length} files`} and make live`}
        </button>
      </span>
    </div>
  );
}
