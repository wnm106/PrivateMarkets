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
  /** The figure as shown. */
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

/** A figure worked out from other values. Right-click opens how, and the records behind it, in the sources panel. */
export function Derived({ name, how, children, className }: { name: string; how: () => Derivation; children: ReactNode; className?: string }) {
  const show = useShowDerivation();
  return (
    <span
      className={`x-derived${className ? ` ${className}` : ''}`}
      title={`${name}: right-click to see how it is worked out`}
      data-derived={name}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        show(how());
      }}
    >
      {children}
    </span>
  );
}

/** A worked-out figure, or a quiet dash when it cannot be worked out. */
export function DerivedOr({ name, value, shown, how, className }: { name: string; value: number | null | undefined; shown: string; how: () => Derivation; className?: string }) {
  if (value == null || !Number.isFinite(value)) return <span className="x-nil" title="Not enough on file to work this out">—</span>;
  return <Derived name={name} how={how} className={className}>{shown}</Derived>;
}

// ---------- records and states ----------

/** A record's name, linked to its golden record. */
export function RecordLink({ path, children }: { path: string; children: ReactNode }) {
  const host = useSurfaceHost();
  return <a className="x-rec" href={host.href(path)} onClick={(event) => event.stopPropagation()}>{children}</a>;
}

export function Loading({ text }: { text: string }) {
  return <div className="x-empty" role="status">{text}</div>;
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

const STATUS_TEXT: Record<string, string> = { PASS: 'Pass', NEAR: 'Near limit', FAIL: 'Fail', NO_DATA: 'No data', MATCH: 'Matches terms', DIFFERS: 'Differs', HIGH: 'High', MEDIUM: 'Watch', INFO: 'Note' };
const STATUS_TONE: Record<string, string> = { PASS: 'ok', MATCH: 'ok', NEAR: 'near', MEDIUM: 'near', FAIL: 'breach', DIFFERS: 'breach', HIGH: 'breach', INFO: 'na' };

/** A test result, a fee check or a flag's severity. */
export function StatusPill({ status, text }: { status: string | null | undefined; text?: string }) {
  const s = status || 'NO_DATA';
  return <span className={`x-st ${STATUS_TONE[s] || 'na'}`}>{text ?? STATUS_TEXT[s] ?? s}</span>;
}

/** A headed section: the kit's tinted band with an accent edge, so a reader finds it by its heading. */
export function Section({ title, note, children, aside }: { title: string; note?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="x-section">
      <header className="x-sechead">
        <h3>{title}</h3>
        {aside}
      </header>
      {note && <p className="x-secnote">{note}</p>}
      {children}
    </section>
  );
}
