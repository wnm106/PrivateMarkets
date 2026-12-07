'use client';

import { useEffect, useState } from 'react';
import { directionWord, rankLabel, type Target } from '@tapestrai/graphql/src/lib/compliance-tabs';

/** What a group or rank-band limit saves: the entity, the rule, and the group or ranks it is for. */
export type GroupLimitInput = {
  id?: string;
  groupValue?: string;
  rankFrom?: number;
  rankTo?: number | null;
  limitDirection: string;
  softLimitValue: number | null;
  hardLimitValue: number | null;
};

function parse(value: string) {
  return value.trim() === '' ? null : Number(value);
}

function DirectionSelect({ value, disabled, label, onChange }: { value: string; disabled?: boolean; label?: string; onChange: (value: string) => void }) {
  return (
    <div className="field">
      <label>Test</label>
      <select className="select" aria-label={label || 'Minimum or maximum'} value={value === 'MIN' ? 'MIN' : 'MAX'} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        <option value="MAX">Maximum</option>
        <option value="MIN">Minimum</option>
      </select>
    </div>
  );
}

/**
 * The limits a grouped rule sets on one entity, in the shape its rule says: by named group
 * (an issuer, a sector) or by rank band. Each is a target row of its own; the entity's limit
 * for a rule whose limitMode is UNIFORM is edited in the grid, and no editor is shown for it.
 */
export function GroupLimits({ mode, groupWord, groups, ranks, suggestions, direction, disabled, onSave, onDelete }: {
  mode: 'RANK' | 'NAMED';
  groupWord: string;
  groups: Target[];
  ranks: Target[];
  suggestions: string[];
  direction: string;
  disabled: boolean;
  onSave: (input: GroupLimitInput) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="cgl">
      {mode === 'NAMED'
        ? <GroupEditor groupWord={groupWord} rows={groups} suggestions={suggestions} direction={direction} disabled={disabled} onSave={onSave} onDelete={onDelete} />
        : <RankEditor rows={ranks} direction={direction} disabled={disabled} onSave={onSave} onDelete={onDelete} />}
    </div>
  );
}

function GroupEditor({ groupWord, rows, suggestions, direction, disabled, onSave, onDelete }: {
  groupWord: string;
  rows: Target[];
  suggestions: string[];
  direction: string;
  disabled: boolean;
  onSave: (input: GroupLimitInput) => void;
  onDelete: (id: string) => void;
}) {
  const unused = suggestions.filter((item) => !rows.some((row) => row.groupValue === item));
  const [name, setName] = useState(unused[0] || '');
  const [way, setWay] = useState(direction === 'MIN' ? 'MIN' : 'MAX');
  const [soft, setSoft] = useState('');
  const [hard, setHard] = useState('');
  useEffect(() => { setWay(direction === 'MIN' ? 'MIN' : 'MAX'); }, [direction]);
  const listId = `cgl-groups-${groupWord.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="ct-editor">
      <div className="ct-label">Limits by {groupWord.toLowerCase()}</div>
      <div className="ct-hint">A limit for one {groupWord.toLowerCase()} takes the place of the entity&apos;s limit for the rule for that {groupWord.toLowerCase()}.</div>
      {rows.map((row) => (
        <GroupRow key={row.id} row={row} disabled={disabled} onSave={onSave} onDelete={onDelete} />
      ))}
      <div className="ct-fields">
        <div className="field ct-grow">
          <label>{groupWord}</label>
          <input className="text-input" list={listId} value={name} onChange={(event) => setName(event.target.value)} placeholder={`${groupWord} name`} />
          <datalist id={listId}>
            {unused.map((item) => <option key={item} value={item} />)}
          </datalist>
        </div>
        <DirectionSelect value={way} disabled={disabled} onChange={setWay} />
        <div className="field">
          <label>Warning</label>
          <input className="text-input mono" aria-label={`Warning for a new ${groupWord.toLowerCase()} limit`} value={soft} onChange={(event) => setSoft(event.target.value)} />
        </div>
        <div className="field">
          <label>Limit</label>
          <input className="text-input mono" aria-label={`Limit for a new ${groupWord.toLowerCase()} limit`} value={hard} onChange={(event) => setHard(event.target.value)} />
        </div>
        <button
          type="button"
          className="btn"
          disabled={disabled || !name.trim()}
          onClick={() => { onSave({ groupValue: name.trim(), limitDirection: way, softLimitValue: parse(soft), hardLimitValue: parse(hard) }); setSoft(''); setHard(''); }}
        >
          Add
        </button>
      </div>
    </div>
  );
}

function GroupRow({ row, disabled, onSave, onDelete }: {
  row: Target;
  disabled: boolean;
  onSave: (input: GroupLimitInput) => void;
  onDelete: (id: string) => void;
}) {
  const [way, setWay] = useState(row.limitDirection === 'MIN' ? 'MIN' : 'MAX');
  const [soft, setSoft] = useState(row.softLimitValue != null ? String(row.softLimitValue) : '');
  const [hard, setHard] = useState(row.hardLimitValue != null ? String(row.hardLimitValue) : '');
  useEffect(() => {
    setWay(row.limitDirection === 'MIN' ? 'MIN' : 'MAX');
    setSoft(row.softLimitValue != null ? String(row.softLimitValue) : '');
    setHard(row.hardLimitValue != null ? String(row.hardLimitValue) : '');
  }, [row.limitDirection, row.softLimitValue, row.hardLimitValue]);
  return (
    <div className="ct-row">
      <span className="ct-name">{row.groupValue}</span>
      <select className="select" aria-label={`Minimum or maximum for ${row.groupValue}`} value={way} disabled={disabled} onChange={(event) => setWay(event.target.value)}>
        <option value="MAX">Maximum</option>
        <option value="MIN">Minimum</option>
      </select>
      <input className="text-input mono" aria-label={`Warning for ${row.groupValue}`} value={soft} onChange={(event) => setSoft(event.target.value)} />
      <input className="text-input mono" aria-label={`Limit for ${row.groupValue}`} value={hard} onChange={(event) => setHard(event.target.value)} />
      <button type="button" className="btn" disabled={disabled} onClick={() => onSave({ id: row.id, groupValue: row.groupValue || undefined, limitDirection: way, softLimitValue: parse(soft), hardLimitValue: parse(hard) })}>Save</button>
      <button type="button" className="btn" disabled={disabled} onClick={() => onDelete(row.id)}>Remove</button>
    </div>
  );
}

function RankEditor({ rows, direction, disabled, onSave, onDelete }: {
  rows: Target[];
  direction: string;
  disabled: boolean;
  onSave: (input: GroupLimitInput) => void;
  onDelete: (id: string) => void;
}) {
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('1');
  const [way, setWay] = useState(direction === 'MIN' ? 'MIN' : 'MAX');
  const [soft, setSoft] = useState('');
  const [hard, setHard] = useState('');
  useEffect(() => { setWay(direction === 'MIN' ? 'MIN' : 'MAX'); }, [direction]);
  return (
    <div className="ct-editor">
      <div className="ct-label">Limits by rank</div>
      <div className="ct-hint">
        {direction === 'MIN' ? 'Rank 1 is the smallest group.' : 'Rank 1 is the largest group.'} Leave the end rank blank for every rank after the start.
      </div>
      {rows.map((row) => (
        <div key={row.id} className="ct-row">
          <span className="ct-name">{rankLabel(row)}</span>
          <span className="mono">{directionWord(row.limitDirection)} · warning {row.softLimitValue ?? '—'} / limit {row.hardLimitValue ?? '—'}</span>
          <button type="button" className="btn" disabled={disabled} onClick={() => onDelete(row.id)}>Remove</button>
        </div>
      ))}
      <div className="ct-fields">
        <div className="field ct-short">
          <label>From</label>
          <input className="text-input mono" aria-label="First rank of the band" value={from} onChange={(event) => setFrom(event.target.value)} />
        </div>
        <div className="field ct-short">
          <label>To</label>
          <input className="text-input mono" aria-label="Last rank of the band" value={to} onChange={(event) => setTo(event.target.value)} placeholder="open" />
        </div>
        <DirectionSelect value={way} disabled={disabled} onChange={setWay} />
        <div className="field">
          <label>Warning</label>
          <input className="text-input mono" aria-label="Warning for a new rank band" value={soft} onChange={(event) => setSoft(event.target.value)} />
        </div>
        <div className="field">
          <label>Limit</label>
          <input className="text-input mono" aria-label="Limit for a new rank band" value={hard} onChange={(event) => setHard(event.target.value)} />
        </div>
        <button
          type="button"
          className="btn"
          disabled={disabled || !from.trim()}
          onClick={() => { onSave({ rankFrom: Number(from), rankTo: to.trim() === '' ? null : Number(to), limitDirection: way, softLimitValue: parse(soft), hardLimitValue: parse(hard) }); setSoft(''); setHard(''); }}
        >
          Add band
        </button>
      </div>
    </div>
  );
}
