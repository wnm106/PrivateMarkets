'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Ctx, searchAll } from '../lib/view';

interface Hit { key: string; group: string; label: string; sub: string; go: () => void }

/**
 * Global search in the page head (spec 6.9). "/" focuses it. Every word must match. A company
 * opens its Overview, a person their company's Contacts tab (or their profile with no company),
 * a staged address the Inbox. Empty, it lists companies needing attention.
 */
export function GlobalSearch({ ctx, onOpen }: { ctx: Ctx; onOpen: (item: string | null, tab: string | null) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === '/' && !(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable))) { e.preventDefault(); ref.current?.focus(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const hits = useMemo<Hit[]>(() => {
    const r = searchAll(ctx, q);
    return [
      ...r.companies.map((c) => ({ key: `c${c.company.id}`, group: q.trim() ? 'Companies' : 'Needs attention', label: c.company.name, sub: [c.lenses.map((l) => ctx.listLabel('CRM_LENS', l)).join(', '), c.primary?.name].filter(Boolean).join(' · '), go: () => onOpen(`company:${c.company.id}`, null) })),
      ...r.people.map((p) => ({ key: `p${p.contact.id}`, group: 'People', label: p.contact.name, sub: [p.aff?.values.CRM_AFF_TITLE, ctx.nameOf(p.companyId)].filter(Boolean).join(', '), go: () => (p.companyId ? onOpen(`company:${p.companyId}`, 'companyContacts') : onOpen(`contact:${p.contact.id}`, null)) })),
      ...r.staged.map((s) => ({ key: `s${s.id}`, group: 'Inbox', label: s.name || s.address, sub: s.name ? s.address : `seen ${s.seen}×`, go: () => onOpen(null, 'inbox') })),
    ];
  }, [ctx, q, onOpen]);
  const pick = (h: Hit) => { h.go(); setOpen(false); setQ(''); ref.current?.blur(); };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((n) => Math.min(hits.length - 1, n + 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => Math.max(0, n - 1)); }
    if (e.key === 'Enter' && hits[at]) { e.preventDefault(); pick(hits[at]); }
    if (e.key === 'Escape') { setOpen(false); ref.current?.blur(); }
  };
  let group = '';
  return (
    <div className="x-search">
      <input
        ref={ref} type="search" role="combobox" aria-expanded={open} aria-controls="crm-search-list" aria-label="Search companies, people and the inbox"
        placeholder="Search companies, people, inbox  ( / )" value={q}
        onChange={(e) => { setQ(e.target.value); setAt(0); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} onKeyDown={keys}
      />
      {open && (
        <ul id="crm-search-list" role="listbox" className="x-searchlist">
          {hits.length ? hits.map((h, n) => {
            const head = h.group !== group ? (group = h.group) : null;
            return [
              head && <li key={`g${head}`} className="x-searchgroup" role="presentation">{head}</li>,
              <li key={h.key} role="option" aria-selected={n === at} className={n === at ? 'on' : undefined} onMouseDown={(e) => { e.preventDefault(); pick(h); }} onMouseEnter={() => setAt(n)}>
                <b>{h.label}</b>{h.sub && <small>{h.sub}</small>}
              </li>,
            ];
          }) : <li className="x-searchgroup">Nothing matches.</li>}
        </ul>
      )}
    </div>
  );
}
