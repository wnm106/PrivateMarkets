'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Pick } from '../lib/adhoc';
import { filterTree, nodeValues, pickOf, tickedOf, treeValues, type PickNode } from '../lib/pick-tree';

/** A tick box that can show some-but-not-all for a heading. */
function Tick({ state, label, onChange }: { state: 'on' | 'off' | 'some'; label: string; onChange: (on: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = state === 'some'; }, [state]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={state === 'on'} onChange={(e) => onChange(e.target.checked)} />;
}

/**
 * A drop-down that opens on the whole tree, every item ticked unless the selection leaves it out.
 * Search narrows the tree; Select all and Unselect all act on what the tree shows.
 */
export function TreePicker({ label, pick, tree, onChange }: { label: string; pick: Pick; tree: PickNode[]; onChange: (pick: Pick) => void }) {
  const noun = label.toLowerCase();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const all = useMemo(() => treeValues(tree), [tree]);
  const ticked = useMemo(() => tickedOf(pick, all), [pick, all]);
  const shown = useMemo(() => filterTree(tree, query), [tree, query]);
  const shownValues = useMemo(() => treeValues(shown), [shown]);
  const names = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (n: PickNode) => { if (n.value) map.set(n.value, n.label); n.children.forEach(walk); };
    tree.forEach(walk);
    return map;
  }, [tree]);
  const searching = query.trim().length > 0;

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  const set = (values: string[], on: boolean) => {
    const next = new Set(ticked);
    for (const v of values) { if (on) next.add(v); else next.delete(v); }
    onChange(pickOf(next, all));
  };
  const stateOf = (values: string[]): 'on' | 'off' | 'some' => {
    const n = values.filter((v) => ticked.has(v)).length;
    return n === 0 ? 'off' : n === values.length ? 'on' : 'some';
  };

  const summary = pick.mode === 'all' ? `All ${noun}`
    : pick.mode === 'only' ? (pick.values.length ? `${pick.values.length} of ${all.length} ${noun}` : `No ${noun}`)
    : `All but ${pick.values.length} of ${all.length} ${noun}`;
  const listed = pick.mode === 'all' ? [] : pick.values.filter((v) => names.has(v));

  const row = (node: PickNode, depth: number) => {
    const values = nodeValues(node);
    const heading = node.children.length > 0;
    const isOpen = searching || !closed.has(node.key);
    return (
      <li key={node.key} role="treeitem" aria-expanded={heading ? isOpen : undefined} aria-level={depth + 1}>
        <div className={`x-tree-row${heading ? ' is-head' : ''}`}>
          {heading
            ? <button type="button" className="x-tree-caret" aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${node.label}`} disabled={searching}
                onClick={() => setClosed((c) => { const n = new Set(c); if (n.has(node.key)) n.delete(node.key); else n.add(node.key); return n; })}>{isOpen ? '▾' : '▸'}</button>
            : <span className="x-tree-caret" aria-hidden="true" />}
          <label>
            <Tick state={stateOf(values)} label={node.label} onChange={(on) => set(values, on)} />
            <span>{node.label}</span>
            {heading && <span className="x-tree-count">{values.filter((v) => ticked.has(v)).length}/{values.length}</span>}
          </label>
        </div>
        {heading && isOpen && <ul role="group">{node.children.map((c) => row(c, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <fieldset className="x-pick">
      <legend>{label}</legend>
      <div className="x-tp" ref={box}>
        <button type="button" className="x-tp-btn" aria-haspopup="tree" aria-expanded={open} aria-label={`${label}: ${summary}`} onClick={() => setOpen(!open)}>
          <span>{summary}</span><span aria-hidden="true">▾</span>
        </button>
        {open && (
          <div className="x-tp-panel" role="dialog" aria-label={`Choose ${noun}`}>
            <input ref={search} type="search" className="x-tp-search" placeholder={`Search ${noun}`} aria-label={`Search ${noun}`} value={query} onChange={(e) => setQuery(e.target.value)} />
            <div className="x-tp-acts">
              <button type="button" className="acct-linkbtn" disabled={!shownValues.length} onClick={() => set(shownValues, true)}>Select all</button>
              <button type="button" className="acct-linkbtn" disabled={!shownValues.length} onClick={() => set(shownValues, false)}>Unselect all</button>
              <span className="acct-muted">{searching ? `${shownValues.length} match${shownValues.length === 1 ? '' : 'es'}` : `${ticked.size} of ${all.length} ticked`}</span>
            </div>
            {shown.length
              ? <ul className="x-tree" role="tree" aria-label={label} aria-multiselectable="true">{shown.map((n) => row(n, 0))}</ul>
              : <p className="acct-muted">No {noun} match “{query.trim()}”.</p>}
          </div>
        )}
      </div>
      {listed.length > 0 && (
        <div className="acct-chips" aria-label={pick.mode === 'only' ? `Only these ${noun}` : `${label} left out`}>
          <span className="acct-muted">{pick.mode === 'only' ? 'Only:' : 'Leaving out:'}</span>
          {listed.slice(0, 6).map((v) => (
            <span key={v} className="acct-chip">{names.get(v)} <button type="button" className="x-chipx" aria-label={`${pick.mode === 'only' ? 'Remove' : 'Put back'} ${names.get(v)}`} onClick={() => set([v], pick.mode !== 'only')}>×</button></span>
          ))}
          {listed.length > 6 && <span className="acct-muted">and {listed.length - 6} more</span>}
        </div>
      )}
    </fieldset>
  );
}
