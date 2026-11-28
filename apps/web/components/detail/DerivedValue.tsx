'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { InspectValue, type AttrBind } from './InspectValue';
import { useAttributeInspect, type DerivedInspectTarget } from './AttributeInspect';

/** How a figure with no attribute of its own is worked out, and the records behind it. */
export interface Derivation {
  title: string;
  /** The figure as shown. */
  value?: string;
  /** One or two sentences: what is added up, divided or tested. */
  formula: string;
  rows?: Array<{ label: string; sub?: string; value: string; bind?: AttrBind | null }>;
  /** How many more records count beyond the rows listed. */
  more?: number;
}

type Show = (how: Derivation, x: number, y: number) => void;
const DerivationContext = createContext<Show | null>(null);
const POP_WIDTH = 380;

/**
 * Shows "how this is worked out" in a pop-up by the figure instead of the assistant's sources panel.
 * Only for a modal dialog, which the panel would sit behind. Everywhere else, leave it out.
 */
export function DerivationLayer({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<{ how: Derivation; x: number; y: number } | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const show = useCallback<Show>((how, x, y) => setOpen({ how, x, y }), []);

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
        <div className="cb-pop" role="dialog" aria-label={`How ${open.how.title} is worked out`} ref={ref} style={place}>
          <div className="cb-pophead">
            <div>
              <small>How this is worked out</small>
              <b>{open.how.title}{open.how.value ? <span> {open.how.value}</span> : null}</b>
            </div>
            <button type="button" className="btn btn-sm" aria-label="Close" onClick={() => setOpen(null)}>Close</button>
          </div>
          <p>{open.how.formula}</p>
          {open.how.rows && open.how.rows.length > 0 && (
            <table className="cb-poprows">
              <tbody>
                {open.how.rows.map((row, index) => (
                  <tr key={`${row.label}-${index}`}>
                    <td>{row.label}{row.sub ? <small>{row.sub}</small> : null}</td>
                    <td>{row.bind ? <InspectValue bind={row.bind} value={row.value}>{row.value}</InspectValue> : row.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {open.how.more ? <p className="cb-popmore">and {open.how.more} more</p> : null}
          {open.how.rows?.some((row) => row.bind) && <p className="cb-popmore">Right-click a figure above for its sources.</p>}
        </div>
      )}
    </DerivationContext.Provider>
  );
}

/** The derivation as the sources panel takes it: each bound row opens its attribute's sources. */
function toPanel(how: Derivation): DerivedInspectTarget {
  return {
    title: how.title,
    value: how.value,
    formula: how.formula,
    more: how.more,
    rows: how.rows?.map((row) => ({
      label: row.label,
      sub: row.sub,
      value: row.value,
      source: row.bind ? {
        entityId: row.bind.entityId,
        entityName: row.bind.entityName,
        domainCode: row.bind.domainCode,
        attributeCode: row.bind.code,
        attributeName: row.bind.name,
        value: row.value,
      } : undefined,
    })),
  };
}

/**
 * A figure worked out from other values. Right-click opens how, and the records behind it, in the
 * assistant's sources panel; inside a DerivationLayer it opens in a pop-up instead.
 */
export function Derived({ name, how, children, className }: {
  name: string;
  /** Built when asked for, so a grid does not work out every cell's records up front. */
  how: () => Derivation;
  children: ReactNode;
  className?: string;
}) {
  const show = useContext(DerivationContext);
  const { openDerived } = useAttributeInspect();
  return (
    <span
      className={`cb-derived${className ? ` ${className}` : ''}`}
      title={`${name}: right-click to see how it is worked out`}
      data-derived={name}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (show) show(how(), event.clientX, event.clientY);
        else openDerived(toPanel(how()));
      }}
    >
      {children}
    </span>
  );
}

/** A value bound to its attribute, marked for the page's checks. */
export function Bound({ bind, value, children }: { bind: AttrBind | null; value?: string; children: ReactNode }) {
  if (!bind) return <>{children}</>;
  return <span data-attr={bind.code}><InspectValue bind={bind} value={value}>{children}</InspectValue></span>;
}
