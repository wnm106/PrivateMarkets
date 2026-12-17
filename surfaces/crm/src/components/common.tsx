'use client';

import { useCallback, type MouseEvent, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';

/** One attribute on one record: what a displayed value points back to. */
export interface BindTarget {
  entityId: string;
  entityName?: string;
  domainCode: string;
  code: string;
  name: string;
}

export const bind = (entityId: string | null | undefined, domainCode: string, code: string, name: string, entityName?: string): BindTarget | null =>
  entityId ? { entityId, domainCode, code, name, entityName } : null;

/** A value that points back to its attribute. Right-click opens its sources. */
export function Bound({ target, value, children, className }: { target: BindTarget; value?: string; children: ReactNode; className?: string }) {
  const host = useSurfaceHost();
  const open = useCallback((event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    host.inspectAttribute({ entityId: target.entityId, entityName: target.entityName, domainCode: target.domainCode, attributeCode: target.code, attributeName: target.name, value });
  }, [host, target, value]);
  return (
    <span className={`attr-inspectable x-bound${className ? ` ${className}` : ''}`} title={`${target.name}: right-click for sources`} data-attr={target.code} onContextMenu={open}>
      {children}
    </span>
  );
}

/** A bound value when the record holds one, else a quiet dash that says nothing is recorded. */
export function BoundOr({ target, value, shown, className }: { target: BindTarget | null; value: unknown; shown: string; className?: string }) {
  if (!target || value == null || value === '') return <Nil />;
  return <Bound target={target} value={shown} className={className}>{shown}</Bound>;
}

export function Nil({ why = 'Nothing recorded' }: { why?: string }) {
  return <span className="x-nil" title={why}>—</span>;
}

// ---------- derived figures ----------

/** How a figure with no attribute of its own is worked out, and the records behind it. */
export interface Derivation {
  title: string;
  value?: string;
  /** One or two sentences: what is added up or divided, at which dates. */
  formula: string;
  rows?: Array<{ label: string; sub?: string; value: string; bind?: BindTarget | null }>;
  more?: number;
}

/** Open how a figure is worked out in the platform's sources panel. Each bound row opens its own sources there. */
export function useShowDerivation() {
  const host = useSurfaceHost();
  return useCallback((how: Derivation) => {
    host.inspectDerived({
      title: how.title,
      value: how.value,
      formula: how.formula,
      more: how.more,
      rows: how.rows?.map((row) => ({
        label: row.label,
        sub: row.sub,
        value: row.value,
        source: row.bind ? {
          entityId: row.bind.entityId, entityName: row.bind.entityName, domainCode: row.bind.domainCode,
          attributeCode: row.bind.code, attributeName: row.bind.name, value: row.value,
        } : undefined,
      })),
    });
  }, [host]);
}

/** A figure worked out from other values. Right-click opens how, and the records behind it. */
export function Derived({ name, how, children, className }: { name: string; how: () => Derivation; children: ReactNode; className?: string }) {
  const show = useShowDerivation();
  return (
    <span
      className={`x-derived${className ? ` ${className}` : ''}`}
      title={`${name}: right-click to see how it is worked out`}
      data-derived={name}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); show(how()); }}
    >
      {children}
    </span>
  );
}

/** A status chip. A status read off a record answers right-click with its sources. */
export function Status({ text, tone = 'na', target }: { text: string; tone?: string; target?: BindTarget | null }) {
  const chip = <span className={`da-st ${tone}`}>{text}</span>;
  return target ? <Bound target={target} value={text}>{chip}</Bound> : chip;
}

/** A value from a record, or its list label, bound to its attribute; a dash when nothing is recorded. */
export function Val({ id, domain, code, name, value, shown, entityName }: { id: string | null | undefined; domain: string; code: string; name: string; value: string | null | undefined; shown?: string; entityName?: string }) {
  return <BoundOr target={bind(id, domain, code, name, entityName)} value={value} shown={shown ?? String(value ?? '')} />;
}

/** A headed section that stands apart: a tinted band with an accent edge. */
export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="x-sec">
      <h3 className="x-sechead"><span>{title}</span>{aside && <span className="x-secaside">{aside}</span>}</h3>
      {children}
    </section>
  );
}

/** The figures that answer the tab's question, in one row. */
/** A count that opens what it counts on right-click. */
export function Count({ name, formula, rows }: { name: string; formula: string; rows: Array<{ label: string; value?: string; sub?: string }> }) {
  const value = rows.length.toLocaleString('en-US');
  return <Derived name={name} how={() => ({ title: name, value, formula, rows: rows.slice(0, 60).map((r) => ({ label: r.label, value: r.value ?? '', sub: r.sub })) })}>{value}</Derived>;
}

export function Facts({ items }: { items: Array<{ label: string; value: ReactNode; note?: ReactNode; tone?: 'up' | 'dn' | null }> }) {
  return (
    <div className="da-ribbon x-facts">
      {items.map((item) => (
        <div key={item.label} className="da-fact">
          <span>{item.label}</span>
          <strong className={item.tone ?? undefined}>{item.value}</strong>
          {item.note && <small>{item.note}</small>}
        </div>
      ))}
    </div>
  );
}

/** A small table that scrolls in its own frame with its header in view. */
export function Table({ head, rows, empty, numeric = [] }: { head: string[]; rows: ReactNode[][]; empty: string; numeric?: number[] }) {
  if (!rows.length) return <p className="x-empty">{empty}</p>;
  return (
    <div className="x-frame">
      <table className="da-grid fit x-table">
        <thead><tr>{head.map((h, i) => <th key={h} className={numeric.includes(i) ? 'num' : undefined}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((cells, r) => <tr key={r}>{cells.map((cell, i) => <td key={i} className={numeric.includes(i) ? 'num' : undefined}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** Days since a touch as a chip: green to 30 days, amber to 90, red past 90, grey never. */
export function Since({ days, how }: { days: number | null; how: () => Derivation }) {
  const tone = days == null ? 'never' : days > 90 ? 'bad' : days > 30 ? 'warn' : 'ok';
  return <Derived name="Days since the last touch" how={how}><span className={`x-since ${tone}`}>{days == null ? 'never' : days === 0 ? 'today' : `${days.toLocaleString('en-US')}d`}</span></Derived>;
}

/** A thin bar for a share, 0 to 1. */
export function Bar({ share, tone = 'ok' }: { share: number | null; tone?: 'ok' | 'warn' | 'bad' }) {
  const w = share == null || !Number.isFinite(share) ? 0 : Math.max(0, Math.min(1, share));
  return <span className="x-bar" aria-hidden="true"><span className={tone} style={{ width: `${Math.round(w * 100)}%` }} /></span>;
}

/** Figure tiles that answer the tab's question; a tile with onPick filters what is under it. */
export function Tiles({ items }: { items: Array<{ key: string; label: string; value: ReactNode; note?: ReactNode; tone?: 'bad' | 'warn' | null; on?: boolean; onPick?: () => void }> }) {
  return (
    <div className="x-tiles">
      {items.map((t) => (
        <div key={t.key} className={`x-tile${t.tone ? ` ${t.tone}` : ''}${t.on ? ' on' : ''}`}>
          <span className="x-tilelabel">{t.onPick ? <button type="button" className="x-linkbtn" aria-pressed={Boolean(t.on)} onClick={t.onPick}>{t.label}</button> : t.label}</span>
          <strong>{t.value}</strong>
          {t.note && <small>{t.note}</small>}
        </div>
      ))}
    </div>
  );
}

/** A height for a host grid that fits its rows, up to a cap. */
/** Header and filter row (about 96px) plus the rows, up to max. */
export const gridHeight = (rows: number, row = 40, max = 560) => `${Math.min(max, 100 + Math.max(rows, 1) * row)}px`;

export function Spinner() { return <span className="x-spin" aria-hidden="true" />; }
