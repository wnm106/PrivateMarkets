'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { InspectValue, type AttrBind } from './InspectValue';

/** How a figure with no attribute of its own is worked out, and the records behind it. */
export interface Derivation {
  title: string;
  /** The figure as shown. */
  value?: string;
  /** One or two sentences: what is added up or divided, at which dates. */
  formula: string;
  rows?: Array<{ label: string; sub?: string; value: string; bind?: AttrBind | null }>;
  /** How many more records count beyond the rows listed. */
  more?: number;
}

interface Open { how: Derivation; x: number; y: number }
const DerivationContext = createContext<((how: Derivation, x: number, y: number) => void) | null>(null);
const WIDTH = 380;

/** Holds the one "how this is worked out" panel for a page. */
export function DerivationLayer({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<Open | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const show = useCallback((how: Derivation, x: number, y: number) => setOpen({ how, x, y }), []);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(null); };
    const onDown = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(null); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open]);

  const place = useMemo(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const left = Math.max(8, Math.min(open.x, window.innerWidth - WIDTH - 12));
    const below = open.y < window.innerHeight * 0.55;
    return below
      ? { left, top: open.y + 6, maxHeight: window.innerHeight - open.y - 18 }
      : { left, bottom: window.innerHeight - open.y + 6, maxHeight: open.y - 18 };
  }, [open]);

  return (
    <DerivationContext.Provider value={show}>
      {children}
      {open && (
        <div className="derived-pop" role="dialog" aria-label={`How ${open.how.title} is worked out`} ref={ref} style={place}>
          <div className="derived-pophead">
            <div>
              <small>How this is worked out</small>
              <b>{open.how.title}{open.how.value ? <span> {open.how.value}</span> : null}</b>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setOpen(null)}>Close</button>
          </div>
          <p>{open.how.formula}</p>
          {open.how.rows && open.how.rows.length > 0 && (
            <table>
              <tbody>
                {open.how.rows.map((row, index) => (
                  <tr key={`${row.label}-${index}`}>
                    <td>{row.label}{row.sub ? <small>{row.sub}</small> : null}</td>
                    <td>{row.bind ? <InspectValue bind={row.bind} value={row.value}><span data-attr={row.bind.code}>{row.value}</span></InspectValue> : row.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {open.how.more ? <p className="derived-more">and {open.how.more} more</p> : null}
          {open.how.rows?.some((row) => row.bind) && <p className="derived-more">Right-click a figure above for its sources.</p>}
        </div>
      )}
    </DerivationContext.Provider>
  );
}

/** A figure worked out from other values. Right-click shows how, and the records behind it. */
export function Derived({ name, how, children, className }: {
  name: string;
  /** Built when asked for, so a grid does not work out every cell's records up front. */
  how: () => Derivation;
  children: ReactNode;
  className?: string;
}) {
  const show = useContext(DerivationContext);
  return (
    <span
      className={`derived-value${className ? ` ${className}` : ''}`}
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

/** A value from one attribute. Right-click opens its sources. Unbound values render plain. */
export function Bound({ bind, value, children }: { bind: AttrBind | null; value?: string | number | null; children: ReactNode }) {
  if (!bind) return <>{children}</>;
  return (
    <InspectValue bind={bind} value={value}>
      <span className="bound-value" data-attr={bind.code}>{children}</span>
    </InspectValue>
  );
}
