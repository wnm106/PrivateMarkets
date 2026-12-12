'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmButton } from '@/components/feeds/ConfirmButton';
import { SourcePane } from '@/components/feeds/SourcePane';
import { aboutList, fileChoices, searchChoices, type StoredFile } from '@/lib/file-choice';
import type { StageScreenProps } from './index';
import { useReportProgress } from './useProgress';

/**
 * The stage that gives a financial review all of a borrower's files for the
 * quarter. The stored files are listed with the ones naming the borrower
 * first; the person ticks each one (or uploads it), puts them in the order
 * they load, and hands them to the run together.
 */

const SHOWN = 40;

function day(value: string) {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function FinReviewFilesStage({ stage, busy, onComplete, onProgress }: StageScreenProps) {
  const expecting = String(stage.args.expecting || '').trim();
  const about = stage.args.about;
  const aboutNames = useMemo(() => aboutList(about), [about]);
  const [files, setFiles] = useState<StoredFile[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [looking, setLooking] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [working, setWorking] = useState<'upload' | 'hand' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const response = await fetch('/api/feeds/position-file');
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'The stored files could not be listed');
    setFiles((body.instances || []) as StoredFile[]);
  }, []);

  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, [load]);

  const choices = useMemo(() => fileChoices(files || [], about), [files, about]);
  const listed = useMemo(() => searchChoices(choices, typed), [choices, typed]);
  const byId = useMemo(() => new Map(choices.map((choice) => [choice.file.id, choice])), [choices]);
  const chosen = picked.map((id) => byId.get(id)).filter((choice): choice is NonNullable<typeof choice> => Boolean(choice));
  const shown = (looking && byId.get(looking)) || chosen[0] || null;

  useReportProgress(onProgress, files ? {
    parts: [
      { label: 'Tick every file the borrower sent, or upload them', done: chosen.length > 0, note: chosen.length ? `${chosen.length} chosen` : undefined },
      { label: 'Put them in the order they load and hand them to the run', done: false },
    ],
  } : null);

  function toggle(id: string) {
    setPicked((current) => (current.includes(id) ? current.filter((one) => one !== id) : [...current, id]));
    setLooking(id);
  }

  function move(id: string, by: number) {
    setPicked((current) => {
      const at = current.indexOf(id);
      const to = at + by;
      if (at < 0 || to < 0 || to >= current.length) return current;
      const next = [...current];
      next.splice(at, 1);
      next.splice(to, 0, id);
      return next;
    });
  }

  async function upload(list: FileList | null) {
    if (!list || list.length === 0) return;
    setWorking('upload');
    setError(null);
    try {
      for (const file of Array.from(list)) {
        const form = new FormData();
        form.append('file', file);
        const response = await fetch('/api/feeds/position-file', { method: 'POST', body: form });
        const body = await response.json();
        if (!response.ok) throw new Error(`${file.name}: ${body.error || 'the file could not be stored'}`);
        const id = String(body.id);
        setPicked((current) => (current.includes(id) ? current : [...current, id]));
        setLooking(id);
      }
      await load();
    } catch (err: any) {
      setError(err.message);
      await load().catch(() => undefined);
    } finally {
      setWorking(null);
      if (picker.current) picker.current.value = '';
    }
  }

  async function hand() {
    if (!chosen.length) return;
    setWorking('hand');
    setError(null);
    try {
      await onComplete('received', { instanceIds: chosen.map((choice) => choice.file.id), fileNames: chosen.map((choice) => choice.file.fileName) });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setWorking(null);
    }
  }

  const disabled = busy || working !== null;
  const processing = chosen.some((choice) => choice.file.status === 'PROCESSING');

  return (
    <div className="frs" style={{ display: 'grid', gap: 12 }}>
      {expecting && (
        <section className="frs-band">
          <h4>What this run expects</h4>
          <p>{expecting}</p>
          {aboutNames.length > 0 && <p className="frs-quiet">The review is of {aboutNames.slice(0, 3).join(', ')}.</p>}
        </section>
      )}
      {error && <div role="alert" style={{ color: 'var(--red)' }}>{error}</div>}

      <div className="stage-split">
        <div style={{ display: 'grid', gap: 10, minWidth: 0, alignContent: 'start' }}>
          <section className="frs-band">
            <h4>Files for this review, in load order</h4>
            {chosen.length === 0 ? (
              <p className="frs-quiet">None chosen yet. Tick the files below, or upload them.</p>
            ) : (
              <ol className="frs-order">
                {chosen.map((choice, index) => (
                  <li key={choice.file.id} className={shown?.file.id === choice.file.id ? 'on' : undefined}>
                    <button type="button" className="frs-name" onClick={() => setLooking(choice.file.id)}>{index + 1}. {choice.file.fileName}</button>
                    <span className="frs-moves">
                      <button type="button" className="load-btn sec" aria-label={`Load ${choice.file.fileName} earlier`} disabled={index === 0} onClick={() => move(choice.file.id, -1)}>Earlier</button>
                      <button type="button" className="load-btn sec" aria-label={`Load ${choice.file.fileName} later`} disabled={index === chosen.length - 1} onClick={() => move(choice.file.id, 1)}>Later</button>
                      <button type="button" className="load-btn sec" aria-label={`Take ${choice.file.fileName} out`} onClick={() => toggle(choice.file.id)}>Take out</button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            <p className="frs-quiet">A file later in the list loads later, so where two files give the same line, its figure is the latest received.</p>
          </section>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input className="text-input" type="search" aria-label="Find a stored file by name" placeholder="Find a stored file by name" value={typed} onChange={(event) => setTyped(event.target.value)} style={{ flex: 1, minWidth: 180, fontSize: 13 }} />
            <label className="btn" style={{ cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1 }}>
              {working === 'upload' ? 'Reading the files…' : 'Upload files'}
              <input ref={picker} type="file" multiple hidden disabled={disabled} onChange={(event) => void upload(event.target.files)} />
            </label>
          </div>
          <ul className="frs-list" aria-label="Stored files">
            {files === null && <li className="frs-quiet">Listing the stored files…</li>}
            {files !== null && listed.length === 0 && <li className="frs-quiet">{choices.length === 0 ? 'No file is stored yet. Upload the borrower\'s files.' : 'No stored file has that in its name.'}</li>}
            {listed.slice(0, SHOWN).map((choice) => {
              const on = picked.includes(choice.file.id);
              return (
                <li key={choice.file.id}>
                  <label className={on ? 'on' : undefined}>
                    <input type="checkbox" checked={on} onChange={() => toggle(choice.file.id)} />
                    <span>
                      <b>{choice.file.fileName}</b>
                      <span className="frs-quiet">
                        {choice.standing} · Received {day(choice.file.receivedAt)}
                        {choice.mentions ? ` · Names ${choice.mentions}` : ''}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
            {listed.length > SHOWN && <li className="frs-quiet">And {listed.length - SHOWN} more. Type part of the name to find one.</li>}
          </ul>
        </div>

        <div className="stage-source" style={{ display: 'grid', gap: 8 }}>
          {shown ? (
            <SourcePane instanceId={shown.file.id} fileName={shown.file.fileName} target={null} height="min(60vh, 520px)" />
          ) : (
            <div className="frs-empty">Tick a file to see it here.</div>
          )}
        </div>
      </div>

      <span style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <ConfirmButton className="load-btn sec" disabled={disabled} confirmLabel="Yes, end the run" title="With no file there is nothing to review, so the run ends." onConfirm={() => void onComplete('none', { reason: 'No files to review' })}>
          There are no files
        </ConfirmButton>
        <button type="button" className="load-btn" disabled={disabled || !chosen.length || processing} onClick={hand}>
          {working === 'hand' || busy ? 'Working…' : chosen.length ? `Use ${chosen.length === 1 ? 'this file' : `these ${chosen.length} files`}` : 'Choose the files first'}
        </button>
      </span>
    </div>
  );
}
