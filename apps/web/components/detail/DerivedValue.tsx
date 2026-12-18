'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { InspectValue, type AttrBind } from './InspectValue';
import { useAttributeInspect, type DerivedInspectRow, type DerivedInspectTarget } from './AttributeInspect';
import type { CashFlowLine } from './CashFlowArray';

/** How a figure with no attribute of its own is worked out, and the records behind it. */
export interface Derivation {
  title: string;
  /** The figure as shown. */
  value?: string;
  /** One or two sentences: what is added up, divided or tested. */
  formula: string;
  rows?: DerivationRow[];
  /** How many more records count beyond the rows listed. */
  more?: number;
  /** Reads the records or cash flows behind the figure when they were not loaded with it. */
  load?: () => Promise<{ rows: DerivationRow[]; more?: number; cashFlows?: CashFlowLine[] }>;
  /** What the cash flows are solved for, when it is not an IRR. The sources panel lists them. */
  solve?: 'XIRR' | 'MOIC';
}

export interface DerivationRow {
  label: string;
  sub?: string;
  value: string;
  /** The attribute the row's value comes from. */
  bind?: AttrBind | null;
  /** How the row's value is worked out, when it is itself derived. */
  how?: () => Derivation;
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
  const [loaded, setLoaded] = useState<{ how: Derivation; rows: DerivationRow[]; more?: number; error?: string } | null>(null);
  const how = open?.how;

  useEffect(() => {
    if (!how?.load) return undefined;
    let cancelled = false;
    how.load().then((result) => {
      if (!cancelled) setLoaded({ how, ...result });
    }).catch((error: unknown) => {
      if (!cancelled) setLoaded({ how, rows: [], error: error instanceof Error ? error.message : 'Could not read the records.' });
    });
    return () => { cancelled = true; };
  }, [how]);

  const read = loaded && loaded.how === how ? loaded : null;
  const rows = how?.load ? read?.rows : how?.rows;
  const more = how?.load ? read?.more : how?.more;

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
          {open.how.load && !read && <p className="cb-popmore">Reading the records…</p>}
          {read?.error && <p className="cb-popmore">{read.error}</p>}
          {rows && rows.length > 0 && (
            <table className="cb-poprows">
              <tbody>
                {rows.map((row, index) => (
                  <tr key={`${row.label}-${index}`}>
                    <td>{row.label}{row.sub ? <small>{row.sub}</small> : null}</td>
                    {/* The source panel opens beside the page, so this one gets out of its way. */}
                    <td onContextMenuCapture={row.bind ? () => setOpen(null) : undefined}>
                      {row.bind
                        ? <InspectValue bind={row.bind} value={row.value}>{row.value}</InspectValue>
                        : row.how ? <Derived name={row.label} how={row.how}>{row.value}</Derived> : row.value}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {more ? <p className="cb-popmore">and {more.toLocaleString()} more</p> : null}
          {rows?.some((row) => row.bind) && <p className="cb-popmore">Right-click a value above for its sources.</p>}
          {rows?.some((row) => !row.bind && row.how) && <p className="cb-popmore">Right-click a figure above for how it is worked out.</p>}
        </div>
      )}
    </DerivationContext.Provider>
  );
}

/** A row as the sources panel takes it: a bound row opens its attribute's sources, a derived one how it is worked out. */
function toPanelRow(row: DerivationRow): DerivedInspectRow {
  const how = row.how;
  return {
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
    how: !row.bind && how ? () => toPanel(how()) : undefined,
  };
}

/** The derivation as the sources panel takes it, with records read on demand read there. */
function toPanel(how: Derivation): DerivedInspectTarget {
  const load = how.load;
  return {
    title: how.title,
    value: how.value,
    formula: how.formula,
    more: how.more,
    rows: how.rows?.map(toPanelRow),
    solve: how.solve,
    load: load ? async () => {
      const result = await load();
      return { rows: result.rows.map(toPanelRow), more: result.more, cashFlows: result.cashFlows };
    } : undefined,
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

/**
 * Opens how a figure is worked out, for a figure that is not a span of text, such as a bar in a chart.
 * The same panel Derived opens.
 */
export function useOpenDerivation(): (how: Derivation, x: number, y: number) => void {
  const show = useContext(DerivationContext);
  const { openDerived } = useAttributeInspect();
  return useCallback((how: Derivation, x: number, y: number) => {
    if (show) show(how, x, y);
    else openDerived(toPanel(how));
  }, [show, openDerived]);
}

/** A value bound to its attribute, marked for the page's checks. */
export function Bound({ bind, value, children }: { bind: AttrBind | null; value?: string; children: ReactNode }) {
  if (!bind) return <>{children}</>;
  return <span data-attr={bind.code}><InspectValue bind={bind} value={value}>{children}</InspectValue></span>;
}
