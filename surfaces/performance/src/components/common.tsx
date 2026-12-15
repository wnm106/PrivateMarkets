'use client';

import { useCallback, type MouseEvent, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceAttributeTarget, SurfaceCashFlow, SurfaceDerivation, SurfaceHost } from '@tapestrai/surface-sdk';

/** One attribute on one record: what a displayed value points back to. */
export interface BindTarget {
  entityId: string;
  entityName?: string;
  domainCode: string;
  code: string;
  name: string;
  /** Valid date to open, when the figure was read at a date other than the page's As Of. */
  asOfDate?: string;
}

/** A value that points back to its attribute. Right-click opens its sources. */
export function Bound({ entityId, entityName, domainCode, code, name, value, children, className }: BindTarget & { value?: string; children: ReactNode; className?: string }) {
  const host = useSurfaceHost();
  const open = useCallback((event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    host.inspectAttribute({ entityId, entityName, domainCode, attributeCode: code, attributeName: name, value });
  }, [host, entityId, entityName, domainCode, code, name, value]);
  return (
    <span className={`attr-inspectable x-bound${className ? ` ${className}` : ''}`} title={`${name}: right-click for sources`} data-attr={code} onContextMenu={open}>
      {children}
    </span>
  );
}

/** A bound value when the record holds one, else a quiet dash that says nothing is recorded. */
export function BoundOr({ bind, value, shown, className }: { bind: BindTarget | null; value: unknown; shown: string; className?: string }) {
  if (!bind || value == null || value === '') return <span className={`x-nil${className ? ` ${className}` : ''}`} title="Nothing recorded">—</span>;
  return <Bound {...bind} value={shown} className={className}>{shown}</Bound>;
}

// ---------- derived figures ----------

/** How a figure with no attribute of its own is worked out, and the records behind it. */
export interface Derivation {
  title: string;
  value?: string;
  /** One or two sentences: what is pooled or divided, at which dates. */
  formula: string;
  rows?: Array<{ label: string; sub?: string; value: string; bind?: BindTarget; how?: () => Derivation }>;
  more?: number;
  /** Reads every dated amount an IRR or multiple is solved from, when the drill-down opens. */
  load?: (host: SurfaceHost) => Promise<CashFlow[]>;
  /** What the loaded cash flows are solved for, when it is not an IRR. */
  solve?: 'XIRR' | 'MOIC';
  /** The figure's parts side by side, grouped, with a total that ties to it. */
  table?: DerivationTable;
}

/** One value in a worked-out table: shown, unrounded, and where it comes from. */
export interface TableCell { value: string; amount?: number | null; bind?: BindTarget; how?: () => Derivation }

/** A figure's parts as columns: groups (deals), members under them (securities), and a total. */
export interface DerivationTable {
  label: string;
  columns: string[];
  rows: Array<{ label: string; sub?: string; level?: 0 | 1; total?: boolean; entityId?: string; domainCode?: string; cells: TableCell[] }>;
}

export interface CashFlow { date: string; amount: number; label: string; sub?: string; bind?: BindTarget; dateBind?: BindTarget }

const target = (bind: BindTarget, value?: string): SurfaceAttributeTarget => ({
  entityId: bind.entityId,
  entityName: bind.entityName,
  domainCode: bind.domainCode,
  attributeCode: bind.code,
  attributeName: bind.name,
  asOfDate: bind.asOfDate,
  value,
});

const flowLine = (flow: CashFlow): SurfaceCashFlow => ({
  date: flow.date,
  amount: flow.amount,
  label: flow.label,
  sub: flow.sub,
  source: flow.bind ? target(flow.bind) : undefined,
  dateSource: flow.dateBind ? target(flow.dateBind) : undefined,
});

/** A derivation as the host's sources panel takes it. */
function toPanel(d: Derivation, host: SurfaceHost): SurfaceDerivation {
  const load = d.load;
  return {
    title: d.title,
    value: d.value,
    formula: d.formula,
    more: d.more,
    rows: d.rows?.map((row) => {
      const how = row.how;
      return {
        label: row.label,
        sub: row.sub,
        value: row.value,
        source: row.bind ? target(row.bind, row.value) : undefined,
        how: !row.bind && how ? () => toPanel(how(), host) : undefined,
      };
    }),
    load: load ? async () => ({ cashFlows: (await load(host)).map(flowLine) }) : undefined,
    solve: d.solve,
    table: d.table && {
      label: d.table.label,
      columns: d.table.columns,
      rows: d.table.rows.map((row) => ({
        ...row,
        cells: row.cells.map((c) => {
          const how = c.how;
          return { value: c.value, amount: c.amount, source: c.bind ? target(c.bind, c.value) : undefined, how: !c.bind && how ? () => toPanel(how(), host) : undefined };
        }),
      })),
    },
  };
}

/** A figure worked out from other values. Right-click opens how, and the records behind it, in the sources panel. */
export function Derived({ name, how, children, className }: { name: string; how: () => Derivation; children: ReactNode; className?: string }) {
  const host = useSurfaceHost();
  return (
    <span
      className={`x-derived${className ? ` ${className}` : ''}`}
      title={`${name}: right-click to see how it is worked out`}
      data-derived={name}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        host.inspectDerived(toPanel(how(), host));
      }}
    >
      {children}
    </span>
  );
}

// ---------- records and states ----------

/** A record's name, linked to its golden record. */
export function RecordLink({ path, children, className }: { path: string; children: ReactNode; className?: string }) {
  const host = useSurfaceHost();
  return <a className={className ?? 'x-rec'} href={host.href(path)} onClick={(event) => event.stopPropagation()}>{children}</a>;
}

export function Spinner() {
  return <span className="x-spin" aria-hidden="true" />;
}

export function Loading({ text }: { text: string }) {
  return <div className="x-empty x-loading" role="status"><Spinner />{text}</div>;
}

/** A thin bar across the top of the panel while figures are being measured again. */
export function BusyBar({ on }: { on: boolean }) {
  return <div className={`x-busybar${on ? ' on' : ''}`} aria-hidden="true" />;
}

export function ErrorPanel({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="x-error" role="alert">
      {message}
      {onRetry && <> <button className="btn btn-sm" onClick={onRetry}>Try again</button></>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="x-empty">{children}</div>;
}
