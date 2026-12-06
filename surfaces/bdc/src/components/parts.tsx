'use client';

import type { ReactNode } from 'react';
import type { Flag } from '../lib/data';
import { flagHow } from '../lib/how';
import { TAB_INFO, type TabKey } from '../lib/publish';
import { Derived, StatusPill, type Derivation } from './common';

/** Flags worked out from the book, worst first. Each says why on right-click, and opens its tab. */
export function Flags({ flags, onTab }: { flags: Flag[]; onTab?: (tab: TabKey) => void }) {
  const order = { HIGH: 0, MEDIUM: 1, INFO: 2 } as const;
  const list = [...flags].sort((a, b) => order[a.severity] - order[b.severity]);
  if (!list.length) return <p className="x-note">Nothing stands out this quarter.</p>;
  return (
    <ul className="x-flags">
      {list.map((f) => (
        <li key={`${f.key}-${f.text}`}>
          <StatusPill status={f.severity} />
          <Derived name="Flag" how={() => flagHow(f.text, TAB_INFO[f.tab].label)} className="x-flagtext">{f.text}</Derived>
          {onTab ? <button className="btn btn-sm" onClick={() => onTab(f.tab)}>{TAB_INFO[f.tab].label}</button> : <span />}
        </li>
      ))}
    </ul>
  );
}

/** One step of a bridge: an opening or closing total, or a move between them. */
export interface Step { key: string; label: string; value: number | null; shown: string; kind: 'total' | 'move'; how: () => Derivation }

/** A walk from an opening figure to a closing one, each step with its size drawn beside it. */
export function Steps({ steps, oneScale = false }: { steps: Step[]; oneScale?: boolean }) {
  // With oneScale every bar is drawn against the largest figure. Otherwise totals fill the track and
  // moves are drawn against the largest move, so a small step still shows.
  const widest = Math.max(1e-9, ...steps.filter((s) => oneScale || s.kind === 'move').map((s) => Math.abs(s.value ?? 0)));
  let running = 0;
  return (
    <div className="x-steps">
      {steps.map((s) => {
        const w = s.kind === 'total' && !oneScale ? 100 : (Math.abs(s.value ?? 0) / widest) * 100;
        const tone = s.kind === 'total' ? 'total' : (s.value ?? 0) < 0 ? 'neg' : 'pos';
        // On one scale each move starts where the running total stands, so the bars walk like a waterfall.
        let left = tone === 'neg' ? 100 - w : 0;
        if (oneScale) {
          if (s.kind === 'total') { running = s.value ?? 0; left = 0; }
          else { const from = tone === 'neg' ? running + (s.value ?? 0) : running; left = (from / widest) * 100; running += s.value ?? 0; }
        }
        return (
          <Row key={s.key} label={s.label} bold={s.kind === 'total'}>
            <span className="x-track"><i className={tone} style={{ left: `${left}%`, width: `${Math.max(w, s.value ? 0.8 : 0)}%` }} /></span>
            <span className="x-amt">{s.value == null ? <span className="x-nil">—</span> : <Derived name={s.label} how={s.how}>{s.shown}</Derived>}</span>
          </Row>
        );
      })}
    </div>
  );
}

function Row({ label, bold, children }: { label: string; bold?: boolean; children: ReactNode }) {
  return (
    <>
      <span className={`x-label${bold ? ' b' : ''}`}>{label}</span>
      {children}
    </>
  );
}
