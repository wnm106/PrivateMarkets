'use client';

import { useEffect, useMemo, useState } from 'react';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import type { MergeField, MergePreview, MergeRecord, MergeResult } from '@tapestrai/mcp-server/src/feeds/attribute-merge';

/**
 * Merge a client's own field into another field, the way duplicate records are
 * merged on /merge: choose the field to keep, see what moves and what stops it,
 * say whose value stands where both hold one, and merge. Values keep their As Of
 * dates and are known from the merge; the merged field's rows stay as history.
 * docs/NEW_FIELDS.md, "Merging fields".
 */

interface Choices {
  retired: MergeField & { clientOwned: boolean; domainCode: string | null };
  targets: MergeField[];
  preview: MergePreview | null;
  history: MergeRecord[];
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'That could not be done');
  return body as T;
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function FieldMergeDialog({ field, onClose, onMerged }: {
  field: { id: string; attributeName: string; attributeCode: string };
  onClose: () => void;
  onMerged: (summary: string) => void;
}) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const [into, setInto] = useState('');
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [keep, setKeep] = useState<'kept' | 'merged'>('kept');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    json<Choices>(`/api/feeds/attribute-merge?field=${encodeURIComponent(field.id)}`)
      .then((body) => { if (live) setChoices(body); })
      .catch((caught) => { if (live) setError(caught instanceof Error ? caught.message : 'The fields could not be read.'); });
    return () => { live = false; };
  }, [field.id]);

  useEffect(() => {
    if (!into) { setPreview(null); return; }
    let live = true;
    setPreview(null);
    setError(null);
    json<Choices>(`/api/feeds/attribute-merge?field=${encodeURIComponent(field.id)}&into=${encodeURIComponent(into)}`)
      .then((body) => { if (live) setPreview(body.preview); })
      .catch((caught) => { if (live) setError(caught instanceof Error ? caught.message : 'The merge could not be checked.'); });
    return () => { live = false; };
  }, [field.id, into]);

  const targets = useMemo(() => {
    const list = choices?.targets || [];
    return { shared: list.filter((one) => one.shared), own: list.filter((one) => !one.shared) };
  }, [choices]);

  const merge = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const result = await json<MergeResult>('/api/feeds/attribute-merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ survivorId: preview.survivor.id, retiredId: preview.retired.id, keep, reason }),
      });
      onMerged(`${field.attributeName} merged into ${preview.survivor.name}: ${result.values} value${result.values === 1 ? '' : 's'} moved${result.maps + result.extractionMaps ? `, ${result.maps + result.extractionMaps} saved map${result.maps + result.extractionMaps === 1 ? '' : 's'} changed` : ''}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The fields could not be merged.');
    } finally {
      setBusy(false);
    }
  };

  const how = (title: string, value: number, formula: string): (() => Derivation) => () => ({
    title,
    value: value.toLocaleString(),
    formula,
    rows: preview ? [{ label: 'Merged away', value: `${preview.retired.name} (${preview.retired.code})` }, { label: 'Kept', value: `${preview.survivor.name} (${preview.survivor.code})${preview.survivor.shared ? ', shared' : ''}` }] : [],
  });
  const stat = (value: number, label: string, title: string, formula: string) => (
    <div>
      <Derived name={title} how={how(title, value, formula)}><strong>{value.toLocaleString()}</strong></Derived>
      <span>{label}</span>
    </div>
  );

  const blocked = !!preview && preview.blockers.length > 0;
  const shared = choices && !choices.retired.clientOwned;

  return (
    <div className="dup-modal" role="dialog" aria-modal="true" aria-labelledby="field-merge-title">
      <div className="dup-dialog fmerge">
        <h3 id="field-merge-title">Merge {field.attributeName}</h3>
        <p className="fmerge-lead">
          {field.attributeName} ({field.attributeCode}) stops being a field. Its values, words and saved maps move to the field you keep, for this client only.
          Values keep their As Of dates and are known from now; a report as Known before the merge reads both fields as they were.
        </p>
        {!choices && !error && <p className="fmerge-note">Reading the fields…</p>}
        {shared && <p className="fmerge-note">A shared field cannot be merged away. Open this client&apos;s own field and merge it into this one.</p>}
        {choices && !shared && (
          <>
            <label className="fmerge-row">Keep
              <select value={into} onChange={(event) => setInto(event.target.value)} aria-label="Field to keep">
                <option value="">Choose the field to keep…</option>
                {targets.shared.length > 0 && (
                  <optgroup label="Shared fields">
                    {targets.shared.map((one) => <option key={one.id} value={one.id}>{one.name} ({one.code})</option>)}
                  </optgroup>
                )}
                {targets.own.length > 0 && (
                  <optgroup label="This client's fields">
                    {targets.own.map((one) => <option key={one.id} value={one.id}>{one.name} ({one.code})</option>)}
                  </optgroup>
                )}
              </select>
            </label>
            {into && !preview && !error && <p className="fmerge-note">Checking what moves…</p>}
            {preview && (
              <>
                <div className="dup-stats">
                  {stat(preview.values, `value${preview.values === 1 ? '' : 's'} on ${preview.records} record${preview.records === 1 ? '' : 's'}`, 'Values that move', 'Current values of the merged field, for this client.')}
                  {stat(preview.conflicts, 'held by both for the same dates', 'Values held by both', 'Records where the kept field already has a value for overlapping dates. The choice below decides which stands.')}
                  {stat(preview.aliases + preview.maps + preview.extractionMaps, 'aliases and saved maps', 'Words and maps that move', `${preview.aliases} alias(es), ${preview.maps} file map(s) and ${preview.extractionMaps} extraction map(s) of this client name the merged field. Its own name and code also become aliases of the kept field.`)}
                </div>
                {blocked ? (
                  <>
                    <h4>This merge cannot go ahead yet</h4>
                    <ul className="fmerge-blockers">{preview.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>
                  </>
                ) : (
                  <>
                    <h4>Where both fields hold a value, which stands?</h4>
                    <label className={`dup-choice ${keep === 'kept' ? 'is-on' : ''}`}>
                      <input type="radio" name="field-merge-keep" checked={keep === 'kept'} onChange={() => setKeep('kept')} />
                      <span><strong>{preview.survivor.name}&apos;s value</strong><small>Recommended. The merged field&apos;s value stays in its history.</small></span>
                    </label>
                    <label className={`dup-choice ${keep === 'merged' ? 'is-on' : ''}`}>
                      <input type="radio" name="field-merge-keep" checked={keep === 'merged'} onChange={() => setKeep('merged')} />
                      <span><strong>{preview.retired.name}&apos;s value</strong><small>The kept field&apos;s value for those dates stays in its history.</small></span>
                    </label>
                    <label className="fmerge-row">Why<input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Optional" aria-label="Why the fields are merged" /></label>
                  </>
                )}
              </>
            )}
            {choices.history.length > 0 && (
              <p className="fmerge-note">Earlier: {choices.history.map((one) => `${one.retiredCode} into ${one.survivorCode}, ${day(one.mergedAt)}`).join('; ')}.</p>
            )}
          </>
        )}
        {error && <p role="alert" className="fmerge-error">{error}</p>}
        <div className="dup-dialog-actions">
          <button type="button" className="dup-row-btn quiet" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="dup-merge" onClick={() => void merge()} disabled={busy || !preview || blocked}>{busy ? 'Merging…' : 'Merge fields'}</button>
        </div>
      </div>
    </div>
  );
}
