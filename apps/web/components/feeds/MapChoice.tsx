'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Derived } from '@/components/detail/DerivedValue';
import type { ColumnChange } from '@tapestrai/mcp-server/src/feeds/map-compare';
import { placeLabel } from '@tapestrai/mcp-server/src/feeds/import-map-tabs';
import type { ColumnAssignment, MappingTarget } from '@/lib/feeds/suggest';

export interface SavedMapInfo {
  mapCode: string;
  version: number;
  shared: boolean;
  columns: ColumnAssignment[];
}

/** What changed in one column, in the screen's words. */
export function changeText(change: ColumnChange, targets: MappingTarget[]): string {
  const before = placeLabel(change.before, targets);
  const after = placeLabel(change.after, targets);
  if (before !== after) return `${before} → ${after}`;
  return `${after}: cleanup, row filter or value translations changed`;
}

/**
 * Shown on a load whose column choices differ from the saved map the file is
 * read with: the person says whether the saved map changes too (a new version,
 * with their reason) or the choices stay on this file only. docs/IMPORT_MAPS.md.
 */
export function MapChoice({
  savedMap,
  changes,
  targets,
  choice,
  reason,
  disabled,
  onChoose,
}: {
  savedMap: SavedMapInfo;
  changes: ColumnChange[];
  targets: MappingTarget[];
  choice: 'MAP' | 'FILE' | null;
  reason: string | null;
  disabled?: boolean;
  onChoose: (choice: 'MAP' | 'FILE', reason: string | null) => Promise<void>;
}) {
  const [draft, setDraft] = useState<'MAP' | 'FILE' | null>(choice);
  const [text, setText] = useState(reason || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setDraft(choice); setText(reason || ''); }, [choice, reason]);

  const changed = draft !== choice || (draft === 'MAP' && text.trim() !== (reason || ''));
  const save = async () => {
    if (!draft) return;
    if (draft === 'MAP' && !text.trim()) { setError('Say why the saved map is changing.'); return; }
    setSaving(true);
    setError(null);
    try {
      await onChoose(draft, draft === 'MAP' ? text.trim() : null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The choice could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="load-attn map-choice">
      <span className="load-tag">Saved map</span>
      <h2 className="load-ask">
        <Derived
          name="Columns that differ from the saved map"
          how={() => ({
            title: 'Columns that differ from the saved map',
            value: String(changes.length),
            formula: `This file's choices set against version ${savedMap.version} of the saved map, column by column: where each goes, how it is cleaned up, which rows it keeps and how its values are translated.`,
            rows: changes.map((change) => ({ label: change.column, value: changeText(change, targets) })),
          })}
        >
          {changes.length} {changes.length === 1 ? 'column is' : 'columns are'}
        </Derived>{' '}
        placed differently from the saved map
      </h2>
      <ul className="map-choice-list">
        {changes.map((change) => (
          <li key={change.column}><b>{change.column}</b>: {changeText(change, targets)}</li>
        ))}
      </ul>
      <div className="load-opts" role="radiogroup" aria-label="Where these choices are kept">
        <label className="load-opt">
          <input type="radio" name="map-choice" checked={draft === 'MAP'} disabled={disabled || saving} onChange={() => setDraft('MAP')} />
          <span>
            <b>Update the saved map</b>
            <small>
              Later files of this shape are read this way too. The map keeps its earlier version.
              {savedMap.shared ? ' This is a shared map, so this client gets its own copy.' : ''}
            </small>
            {draft === 'MAP' && (
              <input
                className="map-choice-reason"
                value={text}
                placeholder="Why the map is changing"
                aria-label="Why the saved map is changing"
                disabled={disabled || saving}
                onChange={(event) => setText(event.target.value)}
              />
            )}
          </span>
        </label>
        <label className="load-opt">
          <input type="radio" name="map-choice" checked={draft === 'FILE'} disabled={disabled || saving} onChange={() => setDraft('FILE')} />
          <span>
            <b>This file only</b>
            <small>The saved map stays as it is. Later files of this shape are read the saved way.</small>
          </span>
        </label>
      </div>
      {error && <p role="alert" className="map-choice-error">{error}</p>}
      <p className="map-choice-actions">
        <button type="button" className="load-btn" disabled={disabled || saving || !draft || !changed} onClick={save}>
          {saving ? 'Saving…' : choice && !changed ? 'Choice saved' : 'Save choice'}
        </button>
        <Link href={`/maps?map=${encodeURIComponent(savedMap.mapCode)}&tab=columns`} target="_blank">Open map</Link>
      </p>
    </div>
  );
}
