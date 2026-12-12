'use client';

import type { ReactNode } from 'react';
import type { Flag } from '../lib/data';
import { countHow } from '../lib/how';
import { Derived } from './common';

/**
 * The page's building blocks, drawn with the Accounting pages' house classes (acct-*), so a
 * security reads like Accounting and Performance: a highlighted heading per section, tiles, lines.
 */

export function Section({ title, aside, children }: { title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="acct-section">
      <h4>{title}{aside ? <span className="acct-aside">{aside}</span> : null}</h4>
      {children}
    </section>
  );
}

/** One column of a section that sets two or three side by side: a small title, not a section of its own. */
export function Col({ title, aside, children }: { title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="acct-col">
      <div className="acct-col-title"><span>{title}</span>{aside ? <span className="acct-aside">{aside}</span> : null}</div>
      {children}
    </div>
  );
}

export function Tiles({ children }: { children: ReactNode }) {
  return <div className="acct-tiles">{children}</div>;
}

export function Tile({ label, sub, children }: { label: ReactNode; sub?: ReactNode; children: ReactNode }) {
  return (
    <div className="acct-tile">
      <span className="acct-tile-label">{label}</span>
      <span className="acct-tile-value">{children}</span>
      {sub ? <span className="acct-tile-sub">{sub}</span> : null}
    </div>
  );
}

export function Line({ label, children, tone }: { label: ReactNode; children: ReactNode; tone?: 'warn' | 'strong' }) {
  return (
    <div className={`acct-line${tone ? ` is-${tone}` : ''}`}>
      <span>{label}</span>
      <span className="acct-line-value">{children}</span>
    </div>
  );
}

export function Badge({ tone, children, title }: { tone?: 'ok' | 'warn' | 'plain'; children: ReactNode; title?: string }) {
  const cls = tone === 'ok' ? ' is-ok' : tone === 'warn' ? ' is-warn' : '';
  return <span className={`acct-badge${cls}`} title={title}>{children}</span>;
}

/** A segmented control that filters or rearranges one view. Not a second row of tabs. */
export function Seg<K extends string>({ label, options, value, onChange }: { label: string; options: Array<{ key: K; label: string }>; value: K; onChange: (key: K) => void }) {
  return (
    <div className="acct-presets" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.key} type="button" className={value === o.key ? 'is-on' : undefined} aria-pressed={value === o.key} onClick={() => onChange(o.key)}>{o.label}</button>
      ))}
    </div>
  );
}

/** A horizontal share bar: its width is the share (0 to 100), in a track as wide as the column. */
export function ShareBar({ pct, warn }: { pct: number | null; warn?: boolean }) {
  const width = Math.max(0, Math.min(100, pct ?? 0));
  return (
    <span className="x-track" aria-hidden="true">
      <span className={`x-fill${warn ? ' is-warn' : ''}`} style={{ width: `${width}%` }} />
    </span>
  );
}

const SEVERITY_WORD: Record<Flag['severity'], string> = { HIGH: 'High', WARN: 'Watch', INFO: 'Note' };

/** What to look at first on this tab, most serious first. */
export function Flags({ flags, title }: { flags: Flag[]; title: string }) {
  if (!flags.length) return null;
  const serious = flags.filter((f) => f.severity !== 'INFO').length;
  return (
    <div className="acct-issues" role="status">
      <strong className="acct-issues-title">
        {title}: <Derived name="Flags on this tab" how={() => countHow('Flags on this tab', 'Each is worked out from the security\'s records at the As Of date; High and Watch count, Notes do not.', String(serious), flags.map((f) => ({ label: SEVERITY_WORD[f.severity], value: f.text })))}>{serious}</Derived> to watch
      </strong>
      <ul>
        {flags.map((f) => (
          <li key={f.text}><span className={`x-flag is-${f.severity}`}>{SEVERITY_WORD[f.severity]}</span>{f.text}</li>
        ))}
      </ul>
    </div>
  );
}
