'use client';

import { useEffect, useMemo, useState } from 'react';
import type { ScopeNode } from '../lib/scope';
import { Counted } from './cells';

/**
 * What the Overview is measured over, picked from a tree beside it (docs/NAVIGATION.md): All funds
 * (the firm aggregate), each fund family, and each family's vehicles. The pick is in the URL.
 */
export function ScopeTree({ tree, selected, onSelect }: { tree: ScopeNode[]; selected: string | null; onSelect: (key: string | null) => void }) {
  const familyOfSelected = selected ? selected.split('/')[0] : null;
  const [open, setOpen] = useState<Set<string>>(() => new Set(familyOfSelected ? [familyOfSelected] : []));
  const [query, setQuery] = useState('');
  useEffect(() => { if (familyOfSelected) setOpen((s) => (s.has(familyOfSelected) ? s : new Set(s).add(familyOfSelected))); }, [familyOfSelected]);
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => {
    if (!q) return tree;
    return tree
      .map((f) => (f.label.toLowerCase().includes(q) ? f : { ...f, vehicles: f.vehicles.filter((v) => v.label.toLowerCase().includes(q)) }))
      .filter((f) => f.label.toLowerCase().includes(q) || f.vehicles.length);
  }, [tree, q]);
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });

  return (
    <nav className="x-scope" aria-label="Measure over">
      <div className="x-scope-title">Measure over</div>
      <input type="search" className="x-scope-find" placeholder="Find a fund" aria-label="Find a fund" value={query} onChange={(e) => setQuery(e.target.value)} />
      <ul className="x-scope-tree" role="tree" aria-label="Funds">
        <li role="treeitem" aria-selected={!selected} className="x-scope-item">
          <button type="button" className={`x-scope-row is-firm${!selected ? ' is-on' : ''}`} onClick={() => onSelect(null)}>
            <span className="x-scope-label">All funds</span>
            <span className="x-scope-tag">Firm aggregate</span>
          </button>
        </li>
        {shown.map((f) => {
          const expanded = Boolean(q) || open.has(f.key);
          return (
            <li key={f.key} role="treeitem" aria-selected={selected === f.key} aria-expanded={f.vehicles.length ? expanded : undefined} className="x-scope-item">
              <div className="x-scope-line">
                {f.vehicles.length
                  ? <button type="button" className="x-tree-caret" aria-label={`${expanded ? 'Hide' : 'Show'} vehicles of ${f.label}`} onClick={() => toggle(f.key)}>{expanded ? '▾' : '▸'}</button>
                  : <span className="x-scope-pad" aria-hidden="true" />}
                <button type="button" className={`x-scope-row${selected === f.key ? ' is-on' : ''}`} onClick={() => onSelect(f.key)}>
                  <span className="x-scope-label">{f.label}</span>
                  {f.vehicles.length > 0 && <span className="x-tree-count"><Counted name={`Vehicles of ${f.label}`} value={String(f.vehicles.length)} formula="The family's vehicles the book measures: its feeders, sleeves and SMAs, each pooled on its own and together as the family." rows={f.vehicles.map((v) => ({ label: v.label, value: 'Vehicle' }))} /></span>}
                </button>
              </div>
              {f.vehicles.length > 0 && expanded && (
                <ul role="group">
                  {f.vehicles.map((v) => (
                    <li key={v.key} role="treeitem" aria-selected={selected === v.key} className="x-scope-item">
                      <button type="button" className={`x-scope-row is-vehicle${selected === v.key ? ' is-on' : ''}`} onClick={() => onSelect(v.key)}>
                        <span className="x-scope-label">{v.label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {!shown.length && <li className="x-scope-none">No fund matches “{query}”.</li>}
      </ul>
    </nav>
  );
}
