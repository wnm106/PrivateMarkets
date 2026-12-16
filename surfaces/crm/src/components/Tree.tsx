'use client';

import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import type { TreeNode } from '../lib/view';
import { Derived, type Derivation } from './common';

const idOf = (node: TreeNode) => node.id;
/** The firm starts open, so the tree opens to the roles with their counts; a role and a company start closed. */
const startsOpen = (node: TreeNode) => node.kind === 'firm';

/**
 * The CRM tree: all companies, the companies under each of their roles, and the people now at
 * each company. A company with two roles is listed under both. Every level opens and closes.
 * Choosing a row selects it and the tabs beside it show that selection; a role group is a heading,
 * so choosing it opens or closes it. A search box filters to matches and opens their parents. The
 * selected row is in the URL (?item=).
 */
export function ScopeTree({ root, selected, onSelect }: { root: TreeNode; selected: string | null; onSelect: (key: string | null) => void }) {
  const [query, setQuery] = useState('');
  // Rows switched away from how they start: a closed category, an opened fund.
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => (q ? filter(root, q) : root), [root, q]);
  const toggle = (node: TreeNode) => setFlipped((s) => { const next = new Set(s); if (!next.delete(idOf(node))) next.add(idOf(node)); return next; });

  // The rows above the selection are open whenever the selection changes (a link, the Financing tab opening a facility).
  useEffect(() => {
    const above = pathTo(root, selected).slice(0, -1);
    if (!above.length) return;
    setFlipped((s) => {
      const next = new Set(s);
      for (const node of above) { if (startsOpen(node)) next.delete(idOf(node)); else next.add(idOf(node)); }
      return next.size === s.size && [...next].every((k) => s.has(k)) ? s : next;
    });
  }, [root, selected]);

  const row = (node: TreeNode, depth: number) => {
    const key = idOf(node);
    const parent = node.children.length > 0;
    const isOpen = Boolean(q) || startsOpen(node) !== flipped.has(key);
    const heading = node.kind === 'group';
    const current = !heading && (node.key ?? null) === selected;
    const choose = () => (heading ? toggle(node) : onSelect(node.key));
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(); }
      if (event.key === 'ArrowRight' && parent && !isOpen) toggle(node);
      if (event.key === 'ArrowLeft' && parent && isOpen) toggle(node);
    };
    return (
      <li key={key} role="treeitem" aria-expanded={parent ? isOpen : undefined} aria-selected={heading ? undefined : current} aria-level={depth + 1}>
        <div className={`x-trow${current ? ' on' : ''}${node.kind === 'contact' ? ' person' : ''}${heading ? ' grp' : ''}`} style={{ paddingLeft: 6 + depth * 12 }}>
          {parent
            ? <button type="button" className="x-caret" aria-label={`${isOpen ? 'Close' : 'Open'} ${node.label}`} onClick={() => toggle(node)}>{isOpen ? '▾' : '▸'}</button>
            : <span className="x-sp" />}
          <button type="button" className="x-tlabel" tabIndex={0} onClick={choose} onKeyDown={keys} title={node.label}>
            <span className="x-tname">
              <b>{node.label}</b>
              {(node.sub || node.alert) && <small>{heading && node.sub ? <Derived name={`${node.label}: companies`} how={() => groupHow(node)}>{node.sub}</Derived> : node.sub}{node.alert && <span className={`da-st ${node.alert === 'breach' ? 'breach' : 'near'}`}>{node.alert === 'breach' ? 'Stale' : 'Due'}</span>}</small>}
            </span>
          </button>
        </div>
        {parent && isOpen && <ul role="group">{node.children.map((child) => row(child, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <nav className="x-tree" aria-label="Companies by role, and their people">
      <input className="x-tsearch" type="search" placeholder="Search companies and people" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search the tree" />
      <ul role="tree" aria-label="Companies by role, and their people">{row(shown, 0)}</ul>
      {q && !shown.children.length && <p className="x-note">Nothing matches “{query}”.</p>}
    </nav>
  );
}

/** How a role group's count is worked out: the companies under it. */
function groupHow(node: TreeNode): Derivation {
  return {
    title: node.label,
    value: node.sub || String(node.children.length),
    formula: node.kind === 'group' && node.label === 'People with no company'
      ? 'People with no current affiliation to a company.'
      : 'Companies with this role: from a role record (an Issuer, a Sponsor...) linked to the company, or the Roles value set on it. A company with two roles is counted under each.',
    rows: node.children.map((child) => ({ label: child.label, value: child.sub || '' })),
  };
}

/** Rows that match, with their parents. A role group that matches by name keeps every company in it. */
function filter(node: TreeNode, q: string): TreeNode {
  const children = node.children
    .map((c) => (c.kind === 'group' && c.label.toLowerCase().includes(q) ? c : filter(c, q)))
    .filter((c) => c.children.length || (c.kind !== 'group' && `${c.label} ${c.sub}`.toLowerCase().includes(q)));
  return { ...node, children };
}

/** The rows from the firm down to the one with this key; empty when it is not in the tree. */
function pathTo(node: TreeNode, key: string | null, trail: TreeNode[] = []): TreeNode[] {
  const here = [...trail, node];
  if (node.kind !== 'group' && (node.key ?? null) === key) return here;
  for (const child of node.children) {
    const found = pathTo(child, key, here);
    if (found.length) return found;
  }
  return [];
}
