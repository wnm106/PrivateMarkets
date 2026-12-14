import { useCallback, useEffect, useRef, useState } from 'react';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { PACK_LIMIT_BYTES, loadPackIntake, storePack, storedFilePath, submitPack } from '../lib/data';
import { longDate } from '../lib/format';
import type { FundRec, PackIntake, PackRun } from '../lib/types';
import { RecCell } from './RecInspect';
import { PackFileViewer } from './PackFile';

/*
 * Submitting the administrator's pack on the reconciliation page.
 *
 * The file is stored in Load data through the standard loader, and the client's own workflow that takes a stored
 * report is started on it, pinned to this fund: it reads the pack, loads it, reconciles, and hands it to the
 * reconciling agent. The fund's review runs are listed below, and the page reads the reconciliation again when one ends.
 */

const POLL_MS = 6000;
const RUN_TONE: Record<string, 'ok' | 'near' | 'breach' | 'na'> = { QUEUED: 'na', RUNNING: 'near', WAITING: 'breach', SUCCEEDED: 'ok', FAILED: 'breach', CANCELLED: 'na' };
const RUN_WORD: Record<string, string> = { QUEUED: 'Queued', RUNNING: 'Running', WAITING: 'Needs a person', SUCCEEDED: 'Finished', FAILED: 'Failed', CANCELLED: 'Cancelled' };

const stamp = (value: string | null) => {
  if (!value) return '—';
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? '—' : at.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

/**
 * The fund's pack intake: what a submitted pack starts and how its review runs stand. Read when `enabled` first
 * turns true, and again every few seconds while a run is under way. `onFinished` fires when a run that was open ends.
 */
export function usePackIntake(fundId: string, enabled: boolean, onFinished: () => void) {
  const host = useSurfaceHost();
  const [intake, setIntake] = useState<PackIntake | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Packs submitted here in this visit, so a run a trigger starts on one of them is found.
  const files = useRef<string[]>([]);
  const wasRunning = useRef(false);
  // The host object changes with the user's dates; the runs do not depend on them.
  const hostRef = useRef(host);
  hostRef.current = host;
  const finished = useRef(onFinished);
  finished.current = onFinished;

  const take = useCallback((next: PackIntake) => {
    setIntake(next);
    setError(null);
    if (wasRunning.current && !next.running) finished.current();
    wasRunning.current = next.running;
  }, []);

  const refresh = useCallback(async () => {
    try { take(await loadPackIntake(hostRef.current, fundId, files.current)); } catch (caught) { setError(caught instanceof Error ? caught.message : 'The review runs could not be read.'); }
  }, [fundId, take]);

  useEffect(() => { if (enabled && !intake && !error) void refresh(); }, [enabled, intake, error, refresh]);

  // While a run is under way, or a submitted pack waits on a trigger, look again every few seconds.
  const [awaiting, setAwaiting] = useState(false);
  const watching = enabled && (Boolean(intake?.running) || awaiting);
  useEffect(() => {
    if (!watching) return undefined;
    const timer = setInterval(() => { void refresh(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [watching, refresh]);
  useEffect(() => { if (intake?.running) setAwaiting(false); }, [intake?.running]);

  return {
    intake, error, refresh,
    /** After a submission: remember the file, take the answer, and keep looking when a trigger is to start the run. */
    submitted(fileId: string, next: PackIntake, awaitTrigger: boolean) {
      if (!files.current.includes(fileId)) files.current = [...files.current, fileId];
      take(next);
      setAwaiting(awaitTrigger && !next.running);
    },
  };
}

export type PackIntakeState = ReturnType<typeof usePackIntake>;

export function PackIntakeSection({ rec, state }: { rec: FundRec; state: PackIntakeState }) {
  const host = useSurfaceHost();
  const { intake, error: loadError } = state;
  const [file, setFile] = useState<File | null>(null);
  const [periodEnd, setPeriodEnd] = useState(rec.periodEnd);
  const [working, setWorking] = useState<'store' | 'start' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'near' | 'breach'; text: string } | null>(null);
  // A pack stored and left to a trigger: it can still be started by hand.
  const [held, setHeld] = useState<{ fileId: string; fileName: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  // The file a run processed, opened under the runs.
  const [viewing, setViewing] = useState<{ fileId: string; fileName: string } | null>(null);

  const start = async (stored: { id: string; fileName: string }, startNow: boolean) => {
    setWorking('start');
    const result = await submitPack(host, { fundId: rec.fundId, fileId: stored.id, periodEnd: periodEnd || null, fileName: stored.fileName, startNow });
    state.submitted(stored.id, result.intake, result.outcome === 'trigger');
    setHeld(result.outcome === 'trigger' ? { fileId: stored.id, fileName: stored.fileName } : null);
    setMessage({ tone: result.outcome === 'started' ? 'ok' : 'near', text: result.message });
  };

  const submit = async () => {
    if (!file) return;
    setMessage(null);
    try {
      setWorking('store');
      const stored = await storePack(host, file);
      await start(stored, false);
      setFile(null);
      if (picker.current) picker.current.value = '';
    } catch (caught) {
      setMessage({ tone: 'breach', text: caught instanceof Error ? caught.message : 'The pack could not be submitted.' });
    } finally {
      setWorking(null);
    }
  };

  const startHeld = async () => {
    if (!held) return;
    setMessage(null);
    try { await start({ id: held.fileId, fileName: held.fileName }, true); } catch (caught) {
      setMessage({ tone: 'breach', text: caught instanceof Error ? caught.message : 'The review could not be started.' });
    } finally { setWorking(null); }
  };

  const tooBig = Boolean(file && file.size > PACK_LIMIT_BYTES);
  const ready = Boolean(intake?.workflow) && Boolean(file) && !tooBig && working === null;
  const runs: PackRun[] = intake?.runs ?? [];

  return (
    <section className="da-sec">
      <div className="da-sechead">
        <h2>Submit the administrator&apos;s pack</h2>
        <p>Upload the pack for {rec.fundName}. It is stored in Load data, loaded, reconciled and handed to the reconciling agent for review.</p>
      </div>
      {loadError ? <div className="xp-error" role="alert">{loadError}</div> : null}
      {!intake && !loadError ? <div className="xp-empty">Reading what a pack starts…</div> : null}
      {intake?.problem ? <div className="rec-intake-note breach" role="alert">{intake.problem} <SurfaceLink href="/workflows">Open Workflows</SurfaceLink></div> : null}
      {intake?.workflow ? (
        <>
          <div className="rec-intake">
            <label className="rec-intake-field">
              <span>Pack file</span>
              <input
                ref={picker} type="file" aria-label="Pack file" disabled={working !== null}
                accept=".pdf,.xlsx,.xls,.csv,.htm,.html,.txt,.docx"
                onChange={(event) => { setFile(event.target.files?.[0] ?? null); setMessage(null); }}
              />
            </label>
            <label className="rec-intake-field">
              <span>Period end</span>
              <input type="date" aria-label="Period end" value={periodEnd} disabled={working !== null} onChange={(event) => setPeriodEnd(event.target.value)} />
            </label>
            <button type="button" className="btn primary" disabled={!ready} onClick={() => { void submit(); }}>
              {working === 'store' ? 'Reading the file…' : working === 'start' ? 'Starting the review…' : 'Submit pack and start the review'}
            </button>
          </div>
          <p className="rec-note">
            Starts <SurfaceLink href={`/workflows/${intake.workflow.id}`}>{intake.workflow.name}</SurfaceLink> on this fund{periodEnd ? ` for ${longDate(periodEnd)}` : ', for the period the pack gives'}. Files up to 20 MB. Clear the period end to take the pack&apos;s own latest balance sheet date.
            {intake.triggers.length ? ` It also starts on its own when a report arrives ("${intake.triggers.map((trigger) => trigger.name).join('", "')}").` : ''}
            {intake.alsoTakeReports.length ? ` Other workflows that take a report are not started here: ${intake.alsoTakeReports.join(', ')}.` : ''}
          </p>
          {tooBig ? <div className="rec-intake-note breach" role="alert">{file!.name} is over 20 MB. Split it, or load it through a feed.</div> : null}
          {message ? (
            <div className={`rec-intake-note ${message.tone}`} role={message.tone === 'breach' ? 'alert' : 'status'}>
              {message.text}
              {held && message.tone !== 'breach' ? <button type="button" className="btn" disabled={working !== null} onClick={() => { void startHeld(); }}>Start the review now</button> : null}
            </div>
          ) : null}

          <h3 className="rec-subhead">Review runs on this fund</h3>
          {runs.length ? (
            <div className="da-gridwrap">
              <table className="da-grid rec-runs">
                <thead><tr><th>Started</th><th>Pack</th><th>Period end</th><th>Status</th><th>Where it stands</th><th>Started by</th><th /></tr></thead>
                <tbody>
                  {runs.map((run) => {
                    const how = () => ({
                      title: `Review run started ${stamp(run.startedAt)}`,
                      value: RUN_WORD[run.status] ?? run.status,
                      formula: 'Read from the workflow run this pack started. Open the run for each step, what it read and what it wrote.',
                      rows: [
                        { label: 'Pack', value: run.fileName ?? 'Stored file' },
                        { label: 'Started', value: stamp(run.startedAt) },
                        { label: 'Finished', value: stamp(run.finishedAt) },
                        { label: 'Where it stands', value: run.standing },
                      ],
                    });
                    return (
                      <tr key={run.id} className={run.status === 'FAILED' ? 'flag' : ''}>
                        <RecCell display={stamp(run.startedAt)} how={how}>{stamp(run.startedAt)}</RecCell>
                        <RecCell display={run.fileName ?? 'Stored file'} how={how}>
                          {run.fileId ? (
                            <span className="rec-file-cell">
                              <button
                                type="button" className="rec-linkbtn" aria-pressed={viewing?.fileId === run.fileId}
                                onClick={() => setViewing(viewing?.fileId === run.fileId ? null : { fileId: run.fileId!, fileName: run.fileName ?? 'Stored file' })}
                              >{run.fileName ?? 'Stored file'}</button>
                              <a href={host.href(storedFilePath(run.fileId))} download={run.fileName ?? undefined}>Download</a>
                            </span>
                          ) : (run.fileName ?? 'No file')}
                        </RecCell>
                        <RecCell display={run.periodEnd ? longDate(run.periodEnd) : 'From the pack'} how={how}>{run.periodEnd ? longDate(run.periodEnd) : 'From the pack'}</RecCell>
                        <RecCell display={RUN_WORD[run.status] ?? run.status} how={how}><span className={`da-st ${RUN_TONE[run.status] ?? 'na'}`}>{RUN_WORD[run.status] ?? run.status}</span></RecCell>
                        <RecCell display={run.standing} how={how}>{run.standing}</RecCell>
                        <RecCell display={run.startedBy === 'trigger' ? 'A report trigger' : 'A person, here'} how={how}>{run.startedBy === 'trigger' ? 'A report trigger' : 'A person, here'}</RecCell>
                        <td><SurfaceLink href={`/workflows/runs/${run.id}`}>{run.status === 'WAITING' ? 'Open the run to act' : 'Open the run'}</SurfaceLink></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <div className="xp-empty">No pack has been submitted for this fund here yet.</div>}
          {viewing ? (
            <>
              <h3 className="rec-subhead">The pack file</h3>
              <PackFileViewer key={viewing.fileId} fileId={viewing.fileId} fileName={viewing.fileName} onClose={() => setViewing(null)} />
            </>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
