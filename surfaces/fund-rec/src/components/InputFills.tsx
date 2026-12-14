import { useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { fillRecInput, withdrawRecFill } from '../lib/data';
import { longDate } from '../lib/format';
import type { FundRec, RecBind, RecFill, RecGap, RecReadiness } from '../lib/types';
import { RecCell } from './RecInspect';

/*
 * Entering by hand what the administrator's pack left out, on the input it is missing from.
 *
 * Each value is saved on its own record as a Manual Entry value: a source of its own, so nothing a file loaded is
 * changed. It is dated at the period end (As Of) and known from when it is saved (Known), with who saved it and why.
 * The close uses the file's own value whenever there is one, so an entry fills the gap only until the file supplies it.
 */

const stamp = (value: string | null | undefined) => {
  if (!value) return '—';
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? '—' : at.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};

const numericType = (dataType: string) => ['DECIMAL', 'CURRENCY', 'NUMBER', 'INTEGER', 'PERCENT'].includes(dataType.toUpperCase());
const gapKey = (gap: { entityId: string; code: string }) => `${gap.entityId}:${gap.code}`;

/** The domain each fillable value lives on, for its right-click sources. */
const domainOf = (code: string) => (code.startsWith('FUND_') ? 'FUND' : 'POSITION');

function bindOf(item: { entityId: string; entityName: string; code: string; label: string }, dataType: string, sourceCode?: string, asOfDate?: string): RecBind {
  return { entityId: item.entityId, entityName: item.entityName, domainCode: domainOf(item.code), code: item.code, name: item.label, dataType, ...(sourceCode ? { sourceCode } : {}), ...(asOfDate ? { asOfDate } : {}) };
}

function shownValue(value: number | string): string {
  return typeof value === 'number' ? value.toLocaleString('en-US', { maximumFractionDigits: 4 }) : String(value);
}

/** Whether a Known date is before today: what is saved now is known from now, so it would not show at that date. */
function knownBeforeToday(knowledgeDate: string): boolean {
  if (!knowledgeDate) return false;
  const known = new Date(knowledgeDate.length <= 10 ? `${knowledgeDate}T23:59:59` : knowledgeDate).getTime();
  return Number.isFinite(known) && known < Date.now() - 60_000;
}

export function InputFillPanel({
  rec, item, knowledgeDate, locked, onSaved,
}: {
  rec: FundRec;
  item: RecReadiness;
  knowledgeDate: string;
  /** The close is certified: values are not entered against it until it is reopened. */
  locked: boolean;
  onSaved: () => Promise<void> | void;
}) {
  const host = useSurfaceHost();
  const gaps: RecGap[] = item.gaps ?? [];
  const fills: RecFill[] = item.fills ?? [];
  const [values, setValues] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'breach'; text: string } | null>(null);

  const typed = gaps.filter((gap) => (values[gapKey(gap)] ?? '').trim());
  const invalid = typed.filter((gap) => numericType(gap.dataType) && !Number.isFinite(Number(values[gapKey(gap)].replace(/,/g, ''))));
  const ready = typed.length > 0 && !invalid.length && reason.trim().length > 0 && !busy && !locked;
  const stale = knownBeforeToday(knowledgeDate);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    let saved = 0;
    try {
      for (const gap of typed) {
        const raw = values[gapKey(gap)].trim();
        await fillRecInput(host, {
          fundId: rec.fundId, periodEnd: rec.periodEnd, inputKey: item.key, entityId: gap.entityId, attributeCode: gap.code,
          value: numericType(gap.dataType) ? raw.replace(/,/g, '') : raw, reason: reason.trim(),
        });
        saved += 1;
      }
      setValues({});
      setReason('');
      setMessage({ tone: 'ok', text: `${saved} ${saved === 1 ? 'value' : 'values'} saved as entered by hand.` });
      await onSaved();
    } catch (caught) {
      setMessage({ tone: 'breach', text: `${saved ? `${saved} saved, then: ` : ''}${caught instanceof Error ? caught.message : 'The value could not be saved.'}` });
      if (saved) await onSaved();
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async (fill: RecFill) => {
    if (!fill.valueId) return;
    setBusy(true);
    setMessage(null);
    try {
      await withdrawRecFill(host, fill.valueId);
      setMessage({ tone: 'ok', text: `${fill.label} on ${fill.entityName} withdrawn. It stays in the history at earlier Known dates.` });
      await onSaved();
    } catch (caught) {
      setMessage({ tone: 'breach', text: caught instanceof Error ? caught.message : 'The entry could not be withdrawn.' });
    } finally {
      setBusy(false);
    }
  };

  const fillHow = (fill: RecFill) => () => ({
    title: `${fill.entityName}: ${fill.label} entered by hand`,
    value: shownValue(fill.value),
    formula: 'A Manual Entry value: kept as its own source beside what the files loaded, dated at the period end and known from when it was saved.',
    rows: [
      { label: 'Entered by', value: fill.enteredBy ?? 'Not recorded' },
      { label: 'Saved (Known from)', value: stamp(fill.enteredAt) },
      { label: 'Dated (As Of)', value: longDate(fill.validFrom) },
      { label: 'Reason', value: fill.reason ?? '—' },
      { label: 'In the close', value: fill.replacedBy == null ? 'Used: the file has no value' : `Not used: the file now has ${shownValue(fill.replacedBy)}` },
    ],
  });

  return (
    <div className="rec-fill">
      {gaps.length ? (
        <>
          <p className="rec-note">
            Enter what the pack left out. Each value is saved on its record as <b>entered by hand</b>, a source of its own, dated {longDate(rec.periodEnd)} (As Of) and known from when you save (Known), with your name and reason.
            Nothing the files loaded is changed, and when a file later sends the value, the close uses the file&apos;s.
          </p>
          {stale ? <div className="rec-intake-note near" role="status">Your Known date is {longDate(knowledgeDate)}. Values saved now are known from today, so the close will show them once Known is today.</div> : null}
          {locked ? <div className="rec-intake-note near" role="status">This close is certified. Reopen it to enter values against it.</div> : null}
          <div className="da-gridwrap">
            <table className="da-grid rec-fill-grid">
              <thead><tr><th>Record</th><th>Missing value</th><th>Enter</th><th>How to enter it</th></tr></thead>
              <tbody>
                {gaps.map((gap) => {
                  const key = gapKey(gap);
                  const bad = invalid.some((other) => gapKey(other) === key);
                  const sources = [bindOf(gap, gap.dataType, undefined, rec.periodEnd)];
                  return (
                    <tr key={key}>
                      <RecCell sources={sources} display={gap.entityName}>{gap.entityName}</RecCell>
                      <RecCell sources={sources} display={gap.label}>{gap.label}</RecCell>
                      <RecCell sources={sources} display={values[key] || 'Not entered'}>
                        <input
                          className={`rec-fill-input${bad ? ' bad' : ''}`} inputMode={numericType(gap.dataType) ? 'decimal' : 'text'}
                          aria-label={`${gap.label} for ${gap.entityName}`} aria-invalid={bad} disabled={busy || locked}
                          value={values[key] ?? ''} placeholder="Value"
                          onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
                        />
                      </RecCell>
                      <RecCell sources={sources} display={gap.hint}>{bad ? <span className="rec-fill-bad">Enter a number. </span> : null}{gap.hint}</RecCell>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <label className="rec-fill-reason">
            <span>Reason and where the figure comes from (required)</span>
            <textarea
              rows={2} value={reason} disabled={busy || locked} aria-label="Reason"
              placeholder="e.g. Agent price from Lincoln's email of Oct 3; the administrator left this position out of the marks file"
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="rec-signoff">
            <button type="button" className="btn primary" disabled={!ready} onClick={() => { void save(); }}>
              {busy ? 'Saving…' : typed.length ? `Save ${typed.length} ${typed.length === 1 ? 'value' : 'values'}` : 'Save values'}
            </button>
            {!reason.trim() && typed.length ? <span className="da-note">Give a reason to save.</span> : null}
          </div>
        </>
      ) : <p className="rec-note">Nothing is missing from this input.</p>}
      {message ? <div className={`rec-intake-note ${message.tone}`} role={message.tone === 'breach' ? 'alert' : 'status'}>{message.text}</div> : null}

      {fills.length ? (
        <>
          <h3 className="rec-subhead">Entered by hand</h3>
          <div className="da-gridwrap">
            <table className="da-grid rec-fill-grid">
              <thead><tr><th>Record</th><th>Value</th><th className="num">Entered</th><th>By</th><th>Saved</th><th>Reason</th><th>In the close</th><th /></tr></thead>
              <tbody>
                {fills.map((fill) => {
                  const hand = [bindOf(fill, 'DECIMAL', 'MANUAL', fill.validFrom ?? rec.periodEnd)];
                  const both = fill.replacedBy == null ? hand : [...hand, bindOf(fill, 'DECIMAL', fill.code === 'POSITION_MARK' ? 'FUND_ADMIN' : fill.code === 'POSITION_AGENT_MARK' ? 'INTERNAL' : undefined, rec.periodEnd)];
                  const used = fill.replacedBy == null ? 'Used' : `Replaced by the file's ${shownValue(fill.replacedBy)}`;
                  return (
                    <tr key={fill.valueId ?? gapKey(fill)} className={fill.replacedBy != null && Number(fill.value) !== fill.replacedBy ? 'flag' : ''}>
                      <RecCell sources={hand} display={fill.entityName}>{fill.entityName}</RecCell>
                      <RecCell sources={hand} display={fill.label}>{fill.label}</RecCell>
                      <RecCell className="num" sources={hand} display={shownValue(fill.value)}>{shownValue(fill.value)}</RecCell>
                      <RecCell display={fill.enteredBy ?? 'Not recorded'} how={fillHow(fill)}>{fill.enteredBy ?? 'Not recorded'}</RecCell>
                      <RecCell display={stamp(fill.enteredAt)} how={fillHow(fill)}>{stamp(fill.enteredAt)}</RecCell>
                      <RecCell display={fill.reason ?? '—'} how={fillHow(fill)}>{fill.reason ?? '—'}</RecCell>
                      <RecCell sources={both} display={used}><span className={`da-st ${fill.replacedBy == null ? 'ok' : 'na'}`}>{used}</span></RecCell>
                      <td>{fill.valueId && !locked ? <button type="button" className="btn" disabled={busy} onClick={() => { void withdraw(fill); }}>Withdraw</button> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
