'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { ListValue } from '../lib/types';

/** One attribute on one record: what a displayed value points back to. */
export interface BindTarget {
  entityId: string;
  entityName?: string;
  domainCode: string;
  code: string;
  name: string;
}

/** Open the platform's source panel for a bound value. Returns the handler for onContextMenu. */
export function useInspect() {
  const host = useSurfaceHost();
  return useCallback((target: BindTarget, value?: string) => (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    host.inspectAttribute({ entityId: target.entityId, entityName: target.entityName, domainCode: target.domainCode, attributeCode: target.code, attributeName: target.name, value });
  }, [host]);
}

/** A value that points back to its attribute. Right-click opens its sources. */
export function Bound({ entityId, entityName, domainCode, code, name, value, children, className }: BindTarget & {
  value?: string;
  children: ReactNode;
  className?: string;
}) {
  const inspect = useInspect();
  return (
    <span
      className={`attr-inspectable x-bound${className ? ` ${className}` : ''}`}
      title={`${name}: right-click for sources`}
      data-attr={code}
      onContextMenu={inspect({ entityId, entityName, domainCode, code, name }, value)}
    >
      {children}
    </span>
  );
}

// ---------- derived figures ----------

/** How a figure with no attribute of its own is worked out, and the records behind it. */
export interface Derivation {
  title: string;
  /** The figure as shown. */
  value?: string;
  /** One or two sentences: what is added up or divided, at which dates. */
  formula: string;
  rows?: Array<{ label: string; sub?: string; value: string; bind?: BindTarget }>;
  /** How many more records count beyond the rows listed. */
  more?: number;
}

interface OpenDerivation { how: Derivation; x: number; y: number }
const DerivationContext = createContext<((how: Derivation, x: number, y: number) => void) | null>(null);

const POP_WIDTH = 380;

/** Holds the one "how this is worked out" panel for the surface. */
export function DerivationLayer({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<OpenDerivation | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const show = useCallback((how: Derivation, x: number, y: number) => setOpen({ how, x, y }), []);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') setOpen(null); };
    const onDown = (event: globalThis.MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(null); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open]);

  const place = useMemo(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const left = Math.max(8, Math.min(open.x, window.innerWidth - POP_WIDTH - 12));
    const below = open.y < window.innerHeight * 0.55;
    return below
      ? { left, top: open.y + 6, maxHeight: window.innerHeight - open.y - 18 }
      : { left, bottom: window.innerHeight - open.y + 6, maxHeight: open.y - 18 };
  }, [open]);

  return (
    <DerivationContext.Provider value={show}>
      {children}
      {open && (
        <div className="x-pop" role="dialog" aria-label={`How ${open.how.title} is worked out`} ref={ref} style={place}>
          <div className="x-pophead">
            <div>
              <small>How this is worked out</small>
              <b>{open.how.title}{open.how.value ? <span> {open.how.value}</span> : null}</b>
            </div>
            <button className="btn btn-sm" aria-label="Close" onClick={() => setOpen(null)}>Close</button>
          </div>
          <p>{open.how.formula}</p>
          {open.how.rows && open.how.rows.length > 0 && (
            <table className="x-poprows">
              <tbody>
                {open.how.rows.map((row, i) => (
                  <tr key={`${row.label}-${i}`}>
                    <td>{row.label}{row.sub ? <small>{row.sub}</small> : null}</td>
                    <td>{row.bind ? <Bound {...row.bind} value={row.value}>{row.value}</Bound> : row.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {open.how.more ? <p className="x-popmore">and {open.how.more} more</p> : null}
          {open.how.rows?.some((row) => row.bind) && <p className="x-popmore">Right-click a figure above for its sources.</p>}
        </div>
      )}
    </DerivationContext.Provider>
  );
}

/** A figure worked out from other values. Right-click shows how, and the records behind it. */
export function Derived({ name, how, children, className }: {
  /** What the figure is, for the tooltip and the page's own checks. */
  name: string;
  /** Built when asked for, so a grid does not work out every cell's records up front. */
  how: () => Derivation;
  children: ReactNode;
  className?: string;
}) {
  const show = useContext(DerivationContext);
  return (
    <span
      className={`x-derived${className ? ` ${className}` : ''}`}
      title={`${name}: right-click to see how it is worked out`}
      data-derived={name}
      onContextMenu={(event) => {
        if (!show) return;
        event.preventDefault();
        event.stopPropagation();
        show(how(), event.clientX, event.clientY);
      }}
    >
      {children}
    </span>
  );
}

/** A value that is bound when a record holds it, and worked out otherwise. */
export function Figure({ bind, how, name, value, className }: {
  bind?: BindTarget | null;
  how?: () => Derivation;
  name: string;
  value: string;
  className?: string;
}) {
  if (bind) return <Bound {...bind} value={value} className={className}>{value}</Bound>;
  if (how) return <Derived name={name} how={how} className={className}>{value}</Derived>;
  return <span className={className}>{value}</span>;
}

// ---------- editing ----------

export type EditKind = 'text' | 'money' | 'percent' | 'date' | 'list';

/**
 * A bound value a person can change where it stands. Click to edit; Enter or leaving saves,
 * Escape cancels. Right-click opens its sources, unless the box is already being typed in,
 * when the browser's own copy and paste menu is the useful one.
 */
export function Editable({ bind, shown, raw, editable, kind, options, parse, onCommit, placeholder }: {
  bind: BindTarget;
  /** The value as displayed; empty when none is recorded. */
  shown: string;
  /** The value as stored, which is what the box starts with. */
  raw: string;
  editable: boolean;
  kind: EditKind;
  options?: ListValue[];
  /** The typed text as the value to store, or null when it cannot be read. */
  parse: (text: string) => string | null;
  onCommit: (value: string, label: string) => void;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const inspect = useInspect();
  const typing = useRef(false);
  const close = () => { setDraft(null); setBad(false); };
  const commit = (text: string) => {
    if (text.trim() === '' || text === raw) { close(); return; }
    const value = parse(text);
    if (value == null) { setBad(true); return; }
    close();
    onCommit(value, kind === 'list' ? options?.find((option) => option.code === value)?.label || value : text.trim());
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (event.key === 'Enter') { event.preventDefault(); commit(event.currentTarget.value); }
    else if (event.key === 'Escape') close();
  };
  const guard = {
    onMouseDown: (event: MouseEvent<HTMLElement>) => { if (event.button === 2) typing.current = document.activeElement === event.currentTarget; },
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      if (typing.current && kind !== 'list') { typing.current = false; return; }
      inspect(bind, shown)(event);
      close();
    },
  };
  if (draft != null && kind === 'list') {
    return (
      <select className="x-inedit x-insel" autoFocus value={draft} aria-label={bind.name} data-attr={bind.code} data-editable="true"
        onChange={(event) => commit(event.target.value)} onBlur={close} onKeyDown={onKey} {...guard}>
        {!raw && <option value="">Choose…</option>}
        {(options || []).map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}
      </select>
    );
  }
  if (draft != null) {
    return (
      <input
        className={`x-inedit x-in-${kind}`}
        autoFocus
        type={kind === 'date' ? 'date' : 'text'}
        value={draft}
        aria-label={bind.name}
        aria-invalid={bad || undefined}
        data-attr={bind.code}
        data-editable="true"
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => { if (kind !== 'date') event.target.select(); }}
        onBlur={(event) => commit(event.target.value)}
        onKeyDown={onKey}
        {...guard}
      />
    );
  }
  if (!editable) return <Bound {...bind} value={shown}>{shown || '—'}</Bound>;
  return (
    <button
      type="button"
      className={`attr-inspectable x-bound x-editable${shown ? '' : ' x-unset'}`}
      title={`${bind.name}: click to change, right-click for sources`}
      data-attr={bind.code}
      data-editable="true"
      onClick={(event) => { event.stopPropagation(); setDraft(raw); }}
      onContextMenu={inspect(bind, shown)}
    >
      {shown || 'Add'}
    </button>
  );
}

// ---------- small pieces ----------

/** A share of a whole as a thin bar. The figure beside it carries the number. */
export function ShareBar({ pct, tone }: { pct: number | null | undefined; tone?: 'est' }) {
  const width = pct == null || !Number.isFinite(pct) ? 0 : Math.max(0, Math.min(100, pct));
  return <span className={`x-bar${tone ? ` ${tone}` : ''}`} aria-hidden="true"><i style={{ width: `${width.toFixed(1)}%` }} /></span>;
}

export function Loading({ text }: { text: string }) {
  return <div className="xp-empty" role="status">{text}</div>;
}

export function ErrorPanel({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="xp-error" role="alert">
      {message}
      {onRetry && <> <button className="btn btn-sm" onClick={onRetry}>Try again</button></>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="xp-empty">{children}</div>;
}
