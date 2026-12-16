'use client';

import { useCallback, type MouseEvent, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceAttributeTarget, SurfaceCashFlow, SurfaceDerivation, SurfaceHost } from '@tapestrai/surface-sdk';
import type { BindTarget, CashFlow, Derivation } from '../lib/binds';

export type { BindTarget, Derivation };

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
export function toPanel(d: Derivation, host: SurfaceHost): SurfaceDerivation {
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

/** A worked-out figure, or a quiet dash when there is not enough on file to work it out. */
export function DerivedOr({ name, value, shown, how, className }: { name: string; value: number | null | undefined; shown: string; how: () => Derivation; className?: string }) {
  if (value == null || !Number.isFinite(value)) return <span className={`x-nil${className ? ` ${className}` : ''}`} title="Not enough on file to work this out">—</span>;
  return <Derived name={name} how={how} className={className}>{shown}</Derived>;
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
