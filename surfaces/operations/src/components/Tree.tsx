'use client';

import { useMemo, useState, type KeyboardEvent } from 'react';
import type { TreeNode } from '../lib/view';

/**
 * The scope tree: the firm, its funds with their vehicles, and under each the credit facilities
 * and bank accounts. Choosing a row selects it; the tabs beside it show that selection. A search
 * box filters to matches and opens their parents. The selected row is in the URL (?item=).
 */
export function ScopeTree({ root, selected, onSelect }: { root: TreeNode; selected: string | null; onSelect: (key: string | null) => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Set<string>>(() => new Set(pathTo(root, selected)));
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => (q ? filter(root, q) : root), [root, q]);
  const toggle = (key: string) => setOpen((s) => { const next = new Set(s); if (next.has(key)) next.delete(key); else next.add(key); return next; });

  const row = (node: TreeNode, depth: number) => {
    const key = node.key ?? 'firm';
    const isOpen = Boolean(q) || open.has(key) || node.kind === 'firm';
    const current = (node.key ?? null) === selected;
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(node.key); }
      if (event.key === 'ArrowRight' && node.children.length && !isOpen) toggle(key);
      if (event.key === 'ArrowLeft' && node.children.length && isOpen && node.kind !== 'firm') toggle(key);
    };
    return (
      <li key={key} role="treeitem" aria-expanded={node.children.length ? isOpen : undefined} aria-selected={current} aria-level={depth + 1}>
        <div className={`x-trow${current ? ' on' : ''}${node.kind === 'account' ? ' acct' : ''}`} style={{ paddingLeft: 6 + depth * 12 }}>
          {node.children.length > 0 && node.kind !== 'firm'
            ? <button type="button" className="x-caret" aria-label={`${isOpen ? 'Close' : 'Open'} ${node.label}`} onClick={() => toggle(key)}>{isOpen ? '▾' : '▸'}</button>
            : <span className="x-sp" />}
          <button type="button" className="x-tlabel" tabIndex={0} onClick={() => onSelect(node.key)} onKeyDown={keys} title={node.label}>
            {node.kind === 'account' && <BankIcon />}
            <span className="x-tname">
              <b>{node.label}</b>
              {(node.sub || node.alert) && <small>{node.sub}{node.alert && <span className={`da-st ${node.alert === 'breach' ? 'breach' : 'near'}`}>{node.alert === 'breach' ? 'Breach' : 'Watch'}</span>}</small>}
            </span>
          </button>
        </div>
        {node.children.length > 0 && isOpen && <ul role="group">{node.children.map((child) => row(child, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <nav className="x-tree" aria-label="Funds, facilities and accounts">
      <input className="x-tsearch" type="search" placeholder="Search funds, facilities, accounts" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search the tree" />
      <ul role="tree" aria-label="Funds, facilities and accounts">{row(shown, 0)}</ul>
      {q && !shown.children.length && <p className="x-note">Nothing matches “{query}”.</p>}
    </nav>
  );
}

/** Marks a bank account row, so accounts read apart from the funds and vehicles they sit under. */
function BankIcon() {
  return (
    <svg className="x-tico" viewBox="0 0 16 16" width="14" height="14" role="img" aria-label="Bank account">
      <title>Bank account</title>
      <path d="M8 1.5 1.5 5v1.5h13V5L8 1.5Z M2.5 13h11v1.5h-11z M3.5 7.5h1.5v4.5H3.5z M7.25 7.5h1.5v4.5h-1.5z M11 7.5h1.5v4.5H11z" fill="currentColor" />
    </svg>
  );
}

function filter(node: TreeNode, q: string): TreeNode {
  const children = node.children.map((c) => filter(c, q)).filter((c) => c.children.length || `${c.label} ${c.sub}`.toLowerCase().includes(q));
  return { ...node, children };
}

function pathTo(node: TreeNode, key: string | null, trail: string[] = []): string[] {
  const here = [...trail, node.key ?? 'firm'];
  if ((node.key ?? null) === key) return here;
  for (const child of node.children) {
    const found = pathTo(child, key, here);
    if (found.length) return found;
  }
  return [];
}
