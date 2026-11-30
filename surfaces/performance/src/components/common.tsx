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
  rows?: Array<{ label: string; sub?: string; value: string; bind?: BindTarget }>;
  more?: number;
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
        const d = how();
        host.inspectDerived({
          title: d.title,
          value: d.value,
          formula: d.formula,
          more: d.more,
          rows: d.rows?.map((row) => ({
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
        });
      }}
    >
      {children}
    </span>
  );
}

// ---------- records and states ----------

/** A record's name, linked to its golden record. */
export function RecordLink({ path, children }: { path: string; children: ReactNode }) {
  const host = useSurfaceHost();
  return <a className="x-rec" href={host.href(path)} onClick={(event) => event.stopPropagation()}>{children}</a>;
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
