'use client';

import type { ReactNode } from 'react';
import type { Issue } from '../lib/signals';
import { TAB_INFO, type TabKey } from '../lib/tab-info';
import { countHow } from '../lib/how';
import { Derived } from './common';

/**
 * The page's building blocks, drawn with the Accounting pages' house classes (acct-*), so
 * Performance reads like Accounting: a highlighted heading per section, tiles, issue lists.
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

export function Badge({ tone, children, title }: { tone?: 'ok' | 'warn' | 'plain' | 'bad'; children: ReactNode; title?: string }) {
  const cls = tone === 'ok' ? ' is-ok' : tone === 'warn' ? ' is-warn' : tone === 'bad' ? ' is-marks' : '';
  return <span className={`acct-badge${cls}`} title={title}>{children}</span>;
}

/** What could mislead a reader, each with the tab that shows it. */
export function IssueList({ issues, onTab }: { issues: Issue[]; onTab: (tab: TabKey) => void }) {
  if (!issues.length) return null;
  return (
    <div className="acct-issues" role="status">
      <strong className="acct-issues-title">
        Data confidence: <Derived name="Issues affecting this page" how={() => countHow('Issues affecting this page', 'Each is something in the records that changes how a figure on this page should be read.', String(issues.length), issues.map((i) => ({ label: i.title, value: i.detail })))}>{issues.length}</Derived> {issues.length === 1 ? 'issue affects' : 'issues affect'} this page
      </strong>
      <ul>
        {issues.map((issue) => (
          <li key={issue.key}>
            <strong>{issue.title}.</strong> {issue.detail}{' '}
            <button type="button" className="acct-linkbtn" onClick={() => onTab(issue.tab)}>{TAB_INFO[issue.tab].label}</button>
          </li>
        ))}
      </ul>
    </div>
  );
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

/** A horizontal share bar: its width is the share, in a track as wide as the column. */
export function ShareBar({ share, tone }: { share: number | null; tone?: 'accent' | 'muted' | 'warn' }) {
  const pct = Math.max(0, Math.min(1, share ?? 0)) * 100;
  return (
    <span className="x-track" aria-hidden="true">
      <span className={`x-fill${tone ? ` is-${tone}` : ''}`} style={{ width: `${pct}%` }} />
    </span>
  );
}
