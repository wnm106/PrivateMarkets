/**
 * Right-click on any figure of the close opens its sources in the platform's drawer
 * (host.inspectAttribute). A figure read from several records opens the same panel listing them
 * (host.inspectDerived), each row opening that record's sources: never a menu of the surface's own.
 */
import { createContext, useCallback, useContext, type MouseEvent, type ReactNode } from 'react';
import type { SurfaceAttributeTarget, SurfaceDerivation } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { RecBind } from '../lib/types';

/** What a value in a worked-out panel opens: one record's sources, or the records it is read from. */
export interface RecLinked { source?: SurfaceAttributeTarget; how?: () => SurfaceDerivation }
export type RecLink = (sources: RecBind[] | undefined, display: string, title?: string) => RecLinked;

interface RecInspectApi {
  open: (event: MouseEvent, sources: RecBind[] | undefined, display: string) => void;
  link: RecLink;
}

const RecInspectContext = createContext<RecInspectApi>({ open: () => undefined, link: () => ({}) });

export function joinSources(...groups: Array<RecBind[] | undefined>): RecBind[] {
  const seen = new Set<string>();
  const out: RecBind[] = [];
  for (const group of groups) {
    for (const source of group || []) {
      if (!source.entityId) continue;
      const key = `${source.entityId}:${source.code}:${source.sourceCode || ''}:${source.asOfDate || ''}:${source.knowledgeDate || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(source);
    }
  }
  return out;
}

function sourceDay(iso: string): string {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return iso;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

function sourceWho(source: RecBind): string {
  return source.sourceCode === 'FUND_ADMIN' ? 'Fund administrator' : source.sourceCode === 'INTERNAL' ? 'Internal' : source.sourceCode === 'MANUAL' ? 'Entered by hand' : source.sourceCode || '';
}

function classNames(...parts: Array<string | undefined | false>): string | undefined {
  const text = parts.filter(Boolean).join(' ');
  return text || undefined;
}

export function RecInspectProvider({ children, onChanged }: { children: ReactNode; onChanged: () => void }) {
  const host = useSurfaceHost();

  const target = useCallback((source: RecBind, display: string): SurfaceAttributeTarget => ({
    entityId: source.entityId,
    entityName: source.entityName,
    attributeCode: source.code,
    attributeName: source.name,
    dataType: source.dataType,
    domainCode: source.domainCode,
    asOfDate: source.asOfDate,
    knowledgeDate: source.knowledgeDate,
    value: display,
    onChanged,
  }), [onChanged]);

  // Several records: the standard panel lists them, each row opening that record's sources.
  const listed = useCallback((list: RecBind[], display: string, title?: string): SurfaceDerivation => {
    const names = [...new Set(list.map((source) => source.name))];
    return {
      title: title || (names.length === 1 ? names[0] : 'Records read'),
      value: display,
      formula: `Read from ${list.length} records. Open a field to see its sources, or a record's name to open the record.`,
      rows: list.map((source) => ({
        label: source.entityName,
        sub: [sourceWho(source), source.asOfDate ? sourceDay(source.asOfDate) : ''].filter(Boolean).join(' · ') || undefined,
        // The record's field, opening its sources; the record's name beside it opens the record.
        value: source.name,
        source: target(source, display),
      })),
    };
  }, [target]);

  // One record: its sources. Several: the list of them.
  const open = useCallback((event: MouseEvent, sources: RecBind[] | undefined, display: string) => {
    const list = joinSources(sources);
    if (!list.length) return;
    event.preventDefault();
    event.stopPropagation();
    if (list.length === 1) host.inspectAttribute(target(list[0], display));
    else host.inspectDerived(listed(list, display));
  }, [host, target, listed]);

  const link = useCallback<RecLink>((sources, display, title) => {
    const list = joinSources(sources);
    if (!list.length) return {};
    if (list.length === 1) return { source: target(list[0], display) };
    return { how: () => listed(list, display, title) };
  }, [target, listed]);

  return <RecInspectContext.Provider value={{ open, link }}>{children}</RecInspectContext.Provider>;
}

/** The attribute codes a bound element names, for data-attr. */
function attrCodes(bound: RecBind[]): string | undefined {
  return bound.length ? [...new Set(bound.map((source) => source.code))].join(' ') : undefined;
}

function useOpen() {
  return useContext(RecInspectContext).open;
}

/** Links a value in a worked-out panel to its sources: for builders of `how`. */
export function useRecLink(): RecLink {
  return useContext(RecInspectContext).link;
}

/**
 * What right-click does on a figure: open its sources, or how it is worked out. A figure read from
 * one record opens that record's sources. A figure worked out from several opens how, with each part's
 * amount, when it says how; otherwise the records it is read from.
 */
function useInspectProps(sources: RecBind[] | undefined, display: string, how?: () => SurfaceDerivation) {
  const open = useOpen();
  const host = useSurfaceHost();
  const bound = joinSources(sources);
  if (bound.length && !(how && bound.length > 1)) {
    return {
      bound: true,
      title: 'Right-click to view sources',
      'data-attr': attrCodes(bound),
      onContextMenu: (event: MouseEvent) => open(event, bound, display),
    };
  }
  if (how) {
    return {
      bound: true,
      title: 'Right-click to see how it is worked out',
      'data-attr': attrCodes(bound),
      'data-derived': display,
      onContextMenu: (event: MouseEvent) => { event.preventDefault(); event.stopPropagation(); host.inspectDerived(how()); },
    };
  }
  return { bound: false, title: undefined, onContextMenu: undefined };
}

export function RecFact({
  sources, display, className, children, how,
}: {
  sources?: RecBind[];
  display: string;
  className?: string;
  children: ReactNode;
  /** How the figure is worked out, for one with no sources of its own. */
  how?: () => SurfaceDerivation;
}) {
  const { bound, ...inspect } = useInspectProps(sources, display, how);
  return (
    <div
      className={classNames(className, bound ? 'attr-inspectable' : undefined)}
      {...inspect}
    >
      {children}
    </div>
  );
}

export function RecCell({
  sources, display, className, children, colSpan, rowSpan, how,
}: {
  sources?: RecBind[];
  display: string;
  className?: string;
  children: ReactNode;
  colSpan?: number;
  rowSpan?: number;
  /** How the figure is worked out, for one with no sources of its own. */
  how?: () => SurfaceDerivation;
}) {
  const { bound, ...inspect } = useInspectProps(sources, display, how);
  return (
    <td
      colSpan={colSpan}
      rowSpan={rowSpan}
      className={classNames(className, bound ? 'attr-inspectable' : undefined)}
      {...inspect}
    >
      {children}
    </td>
  );
}

export function RecBit({
  sources, display, className, children, how,
}: {
  sources?: RecBind[];
  display: string;
  className?: string;
  children: ReactNode;
  /** How the figure is worked out, for one with no sources of its own. */
  how?: () => SurfaceDerivation;
}) {
  const { bound, ...inspect } = useInspectProps(sources, display, how);
  return (
    <span
      className={classNames(className, bound ? 'attr-inspectable' : undefined)}
      {...inspect}
    >
      {children}
    </span>
  );
}

export function RecLabel({
  sources, display, className, children,
}: {
  sources?: RecBind[];
  display: string;
  className?: string;
  children: ReactNode;
}) {
  const open = useOpen();
  const bound = joinSources(sources);
  return (
    <label
      className={classNames(className, bound.length ? 'attr-inspectable' : undefined)}
      title={bound.length ? 'Right-click to view sources' : undefined}
      data-attr={attrCodes(bound)}
      onContextMenu={bound.length ? (event) => open(event, bound, display) : undefined}
    >
      {children}
    </label>
  );
}

export function RecPress({
  sources, display, className, disabled, onClick, children, ariaCurrent,
}: {
  sources?: RecBind[];
  display: string;
  className?: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
  /** Marks the current step of a sequence. */
  ariaCurrent?: 'step';
}) {
  const open = useOpen();
  const bound = joinSources(sources);
  return (
    <button
      type="button"
      className={classNames(className, bound.length ? 'attr-inspectable' : undefined)}
      disabled={disabled}
      aria-current={ariaCurrent}
      title={bound.length ? 'Right-click to view sources' : undefined}
      data-attr={attrCodes(bound)}
      onClick={onClick}
      onContextMenu={bound.length ? (event) => open(event, bound, display) : undefined}
    >
      {children}
    </button>
  );
}

/**
 * A figure worked out from others, with no record of its own: right-click opens how it is worked
 * out in the platform's drawer (host.inspectDerived). `how` is built when asked for.
 */
export function RecDerived({ name, how, className, children }: { name: string; how: () => SurfaceDerivation; className?: string; children: ReactNode }) {
  const host = useSurfaceHost();
  return (
    <span
      className={classNames('cb-derived', className)}
      title={`${name}: right-click to see how it is worked out`}
      data-derived={name}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); host.inspectDerived(how()); }}
    >
      {children}
    </span>
  );
}
