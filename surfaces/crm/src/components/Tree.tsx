'use client';

import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import type { TreeNode } from '../lib/view';

/** The firm and the lens headings start open; companies under a lens start closed with the lens. */
const startsOpen = (node: TreeNode) => node.kind === 'firm' || node.kind === 'group';

/**
 * The CRM tree: All relationships, each lens with its companies under it, reference data, our
 * people (Internal coverage) and No owner, open deals and raises. Choosing a lens or one of our
 * people filters the firm's tabs; choosing a company, deal or raise opens it. Rows show names
 * only. A search box filters to matches and opens their parents. The choice is in the URL.
 */
export function ScopeTree({ root, selected, onSelect }: { root: TreeNode; selected: string[]; onSelect: (key: string | null) => void }) {
  const [query, setQuery] = useState('');
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => (q ? filter(root, q) : root), [root, q]);
  const toggle = (node: TreeNode) => setFlipped((s) => { const next = new Set(s); if (!next.delete(node.id)) next.add(node.id); return next; });
  const isOn = (node: TreeNode) => (node.key == null ? node.kind === 'firm' && !selected.length : selected.includes(node.key));

  // The rows above the selection open whenever it changes.
  useEffect(() => {
    const above = selected.flatMap((key) => pathTo(root, key).slice(0, -1));
    if (!above.length) return;
    setFlipped((s) => {
      const next = new Set(s);
      for (const node of above) { if (startsOpen(node)) next.delete(node.id); else next.add(node.id); }
      return next.size === s.size && [...next].every((k) => s.has(k)) ? s : next;
    });
  }, [root, selected.join('|')]);

  const row = (node: TreeNode, depth: number) => {
    const parent = node.children.length > 0;
    const isOpen = Boolean(q) || startsOpen(node) !== flipped.has(node.id);
    const heading = node.kind === 'group';
    const current = !heading && isOn(node);
    const choose = () => (heading ? toggle(node) : onSelect(node.key));
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(); }
      if (event.key === 'ArrowRight' && parent && !isOpen) toggle(node);
      if (event.key === 'ArrowLeft' && parent && isOpen) toggle(node);
    };
    return (
      <li key={node.id} role="treeitem" aria-expanded={parent ? isOpen : undefined} aria-selected={heading ? undefined : current} aria-level={depth + 1}>
        <div className={`x-trow${current ? ' on' : ''}${heading ? ' grp' : ''}${node.kind === 'filter' ? ' flt' : ''}`} style={{ paddingLeft: 6 + depth * 14 }}>
          {parent
            ? <button type="button" className="x-caret" aria-label={`${isOpen ? 'Close' : 'Open'} ${node.label}`} onClick={() => toggle(node)}>{isOpen ? '▾' : '▸'}</button>
            : <span className="x-sp" />}
          <button type="button" className="x-tlabel" onClick={choose} onKeyDown={keys} title={node.label}>
            <span className="x-tname"><b>{node.label}</b></span>
          </button>
        </div>
        {parent && isOpen && <ul role="group">{node.children.map((child) => row(child, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <nav className="x-tree" aria-label="Relationships by lens, our people, deals and campaigns">
      <input className="x-tsearch" type="search" placeholder="Find in the tree" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find in the tree" />
      <ul role="tree" aria-label="Relationships by lens, our people, deals and campaigns">{row(shown, 0)}</ul>
      {q && !shown.children.length && <p className="x-note">Nothing matches “{query}”.</p>}
    </nav>
  );
}

/** Rows that match, with their parents. A heading or lens that matches by name keeps everything under it. */
function filter(node: TreeNode, q: string): TreeNode {
  const children = node.children
    .map((c) => ((c.kind === 'group' || c.kind === 'filter') && c.label.toLowerCase().includes(q) ? c : filter(c, q)))
    .filter((c) => c.children.length || (c.kind !== 'group' && c.label.toLowerCase().includes(q)));
  return { ...node, children };
}

/** The rows from the firm down to the first with this key; empty when it is not in the tree. */
function pathTo(node: TreeNode, key: string, trail: TreeNode[] = []): TreeNode[] {
  const here = [...trail, node];
  if (node.key === key) return here;
  for (const child of node.children) {
    const found = pathTo(child, key, here);
    if (found.length) return found;
  }
  return [];
}
