'use client';

import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ADD_COMPETING_SOURCE_MUTATION,
  DATA_SOURCE_QUERY,
  DELETE_COMPETING_SOURCE_MUTATION,
  graphqlMutation,
  graphqlQuery,
} from '@/lib/graphql';
import { useTemporalStore, type ChatSelection } from '@/lib/store';
import { domainHref } from '@/lib/domain-routes';
import { resolveEntityRef, useEntityRef } from '@/lib/entity-reference';
import { useRouter } from 'next/navigation';
import { useRecordContexts } from '@/lib/record-context';
import { useDomainNames } from '@/lib/domain-names';
import { domainLabel } from '@/lib/dq-model';
import type { SourceKey } from '@/lib/data';
import { AttributeSourcePanel } from './AttributeSourcePanel';
import { CashFlowArray, type CashFlowLine } from './CashFlowArray';
import { CopyTapFormula } from './CopyTapFormula';
import { DerivedTable, type DerivedTableData } from './DerivedTable';
import { fieldFromLineage, type FieldData, type LineageField } from './attribute-source';

/**
 * The page row a right-clicked value sits in. Ask Assistant brings this row to the
 * chat, and the page tags the row with the same key "In chat".
 */
export interface InspectRow {
  key: string;
  label: string;
  facts?: Record<string, unknown>;
}

export interface AttributeInspectTarget {
  entityId: string;
  /** The record's code, for the copied =TAP formula. Read from entityId when left out. */
  entityCode?: string;
  entityName?: string;
  attributeCode: string;
  attributeName: string;
  dataType?: string;
  /** Value from the grid that opened this panel. The panel shows the as-of lineage instead. */
  value?: string;
  domainCode?: string;
  /** Valid date to open, when the figure was read at a date other than the page as-of. */
  asOfDate?: string;
  /** Knowledge cutoff to open, when the figure was read at a cutoff other than the page's. */
  knowledgeDate?: string;
  /** The row the value sits in, for Ask Assistant. Left out, the record and attribute stand for it. */
  row?: InspectRow;
  onChanged?: () => void;
}

/** One record or part behind a worked-out figure. */
export interface DerivedInspectRow {
  label: string;
  sub?: string;
  value: string;
  /** The attribute the value comes from: selecting it opens its sources. */
  source?: AttributeInspectTarget;
  /** How the value is worked out, when it is itself derived: selecting it opens that over this one. */
  how?: () => DerivedInspectTarget;
}

/** A figure worked out from other values: how, and the records behind it. */
export interface DerivedInspectTarget {
  title: string;
  value?: string;
  formula: string;
  rows?: DerivedInspectRow[];
  more?: number;
  /** Every dated amount an IRR is solved from, listed in date order and copyable for Excel. */
  cashFlows?: CashFlowLine[];
  /** What the cash flows are solved for, when it is not an IRR. */
  solve?: 'XIRR' | 'MOIC';
  /** The figure's parts side by side, grouped, with a total that ties to it. Shown above the rows. */
  table?: DerivedTableData;
  /** Reads the records or cash flows behind the figure when they were not loaded with it. */
  load?: () => Promise<{ rows?: DerivedInspectRow[]; more?: number; cashFlows?: CashFlowLine[] }>;
  /** The row the figure sits in, for Ask Assistant. Left out, the figure stands for it. */
  row?: InspectRow;
}

/** What the assistant's sources panel is showing. Add a kind here when another action should fill it. */
export type DetailDrawerView =
  | { kind: 'attribute'; target: AttributeInspectTarget }
  | { kind: 'derived'; derivation: DerivedInspectTarget };

interface DetailDrawerApi {
  /** The view on top: what the panel shows now. */
  view: DetailDrawerView | null;
  /** The view under it, that closing the top one returns to. */
  under: DetailDrawerView | null;
  /** Show a view in place of everything open. */
  open: (view: DetailDrawerView) => void;
  /** Show a view over the current one; closing it returns there. */
  push: (view: DetailDrawerView) => void;
  /** Close the top view: back to the one under it, or close the panel. */
  back: () => void;
  /** Close the panel and everything in it. */
  close: () => void;
  /** Put the views away and leave the conversation open under them. */
  release: () => void;
}

const DetailDrawerContext = createContext<DetailDrawerApi | null>(null);

export function useDetailDrawer(): DetailDrawerApi {
  const api = useContext(DetailDrawerContext);
  if (!api) return { view: null, under: null, open: () => undefined, push: () => undefined, back: () => undefined, close: () => undefined, release: () => undefined };
  return api;
}

export function useAttributeInspect() {
  const drawer = useDetailDrawer();
  const open = useCallback((target: AttributeInspectTarget) => {
    drawer.open({ kind: 'attribute', target });
  }, [drawer]);
  const openDerived = useCallback((derivation: DerivedInspectTarget) => {
    drawer.open({ kind: 'derived', derivation });
  }, [drawer]);
  return { open, openDerived };
}

export function AttributeInspectProvider({ children }: { children: React.ReactNode }) {
  const [stack, setStack] = useState<DetailDrawerView[]>([]);
  const setChatOpen = useTemporalStore((state) => state.setChatOpen);
  const closeTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
  }, []);
  const show = useCallback((next: (current: DetailDrawerView[]) => DetailDrawerView[]) => {
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setStack(next);
    setChatOpen(true);
  }, [setChatOpen]);
  const open = useCallback((next: DetailDrawerView) => show(() => [next]), [show]);
  const push = useCallback((next: DetailDrawerView) => show((current) => [...current, next]), [show]);
  // Closing the details collapses the dock. The view stays until the width
  // animation has finished, so the conversation never shows underneath.
  const close = useCallback(() => {
    setChatOpen(false);
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setStack([]);
    }, 420);
  }, [setChatOpen]);
  const release = useCallback(() => {
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setStack([]);
  }, []);
  const back = useCallback(() => {
    if (stack.length > 1) setStack((current) => current.slice(0, -1));
    else close();
  }, [stack.length, close]);
  const view = stack.length ? stack[stack.length - 1] : null;
  const under = stack.length > 1 ? stack[stack.length - 2] : null;
  const api = useMemo(() => ({ view, under, open, push, back, close, release }), [view, under, open, push, back, close, release]);
  return (
    <DetailDrawerContext.Provider value={api}>
      {children}
    </DetailDrawerContext.Provider>
  );
}

/** A date as the person reads it: 12/12/2026, or the instant for a Known cutoff. */
function shownDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return value;
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? date.toLocaleDateString('en-US') : date.toLocaleString('en-US');
}

/**
 * What Ask Assistant brings to a new conversation for a view: the record, the attribute,
 * the value, the As Of and Known dates it was read at, and its sources as the panel shows them.
 */
export function selectionForView(
  view: DetailDrawerView,
  dates: { asOfDate: string; knowledgeDate: string | null },
  field: FieldData | null = null,
): ChatSelection {
  if (view.kind === 'attribute') {
    const { target } = view;
    const asOfDate = target.asOfDate || dates.asOfDate;
    const knowledgeDate = target.knowledgeDate || dates.knowledgeDate;
    const value = field?.value || target.value || null;
    const competing = field?.competingValues || [];
    const sourceName = field?.source
      ? competing.find((item) => item.source.toLowerCase() === field.source.toLowerCase())?.sourceName || field.source
      : null;
    const sources = {
      prevailingSource: sourceName,
      receivedAt: field?.receivedAt || null,
      resolutionRule: field?.resolutionRule || null,
      pinnedSource: field?.pinnedSource?.sourceCode || null,
      calculated: field?.calculated || undefined,
      formula: field?.formula || undefined,
      competingValues: competing.map((item) => ({
        source: item.sourceName || item.source,
        value: item.value,
        precedenceRank: item.precedenceRank,
        validFrom: item.validFrom,
        receivedAt: item.receivedAt || null,
      })),
    };
    const record = target.entityName || 'this record';
    const summary = [
      `${target.attributeName} on ${record} is ${value ?? 'blank'}`,
      shownDate(asOfDate) ? ` as of ${shownDate(asOfDate)}` : '',
      shownDate(knowledgeDate) ? `, known ${shownDate(knowledgeDate)}` : '',
      field?.calculated ? ', calculated' : sourceName ? `, from ${sourceName}` : '',
      competing.length > 1 ? ` (${competing.length} sources)` : '',
      '.',
    ].join('');
    const suggestions = [
      'Where does this value come from?',
      competing.length > 1 ? 'Why does this source win over the others?' : null,
      field?.calculated ? 'How is this calculated?' : null,
      'How has this value changed over time?',
      'Is anything wrong with this value?',
    ].filter((item): item is string => !!item).slice(0, 4);
    return {
      key: target.row?.key ?? `${target.entityId}:${target.attributeCode}`,
      label: target.row?.label ?? [target.attributeName, target.entityName].filter(Boolean).join(' · '),
      summary,
      suggestions,
      facts: {
        ...(target.row?.facts || {}),
        record: target.entityName,
        recordCode: target.entityCode,
        entityId: target.entityId,
        domainCode: target.domainCode,
        attribute: target.attributeName,
        attributeCode: target.attributeCode,
        value,
        asOfDate,
        knowledgeDate,
        sources,
      },
    };
  }
  const { derivation } = view;
  const summary = `${derivation.title}${derivation.value ? ` is ${derivation.value}` : ''}${shownDate(dates.asOfDate) ? ` as of ${shownDate(dates.asOfDate)}` : ''}. ${derivation.formula}`;
  return {
    key: derivation.row?.key ?? `derived:${derivation.title}`,
    label: derivation.row?.label ?? [derivation.title, derivation.value].filter(Boolean).join(' · '),
    summary,
    suggestions: ['How is this worked out?', 'What drives this figure most?', 'How has it changed over time?'],
    facts: {
      ...(derivation.row?.facts || {}),
      figure: derivation.title,
      value: derivation.value,
      workedOut: derivation.formula,
      parts: (derivation.rows || []).slice(0, 20).map((row) => ({ label: row.label, sub: row.sub, value: row.value })),
      ...(derivation.table ? {
        partsTable: {
          columns: [derivation.table.label, ...derivation.table.columns],
          rows: derivation.table.rows.filter((row) => row.total || (row.level ?? 0) === 0).slice(0, 40).map((row) => [row.total ? `Total: ${row.label}` : row.label, ...row.cells.map((c) => c.value)]),
        },
      } : {}),
      asOfDate: dates.asOfDate,
      knowledgeDate: dates.knowledgeDate,
    },
  };
}

function viewTitle(view: DetailDrawerView | null): string {
  if (!view) return '';
  return view.kind === 'attribute' ? view.target.attributeName : view.derivation.title;
}

/** Details for a right-clicked value. Fills the assistant dock on its own. */
export function AttributeInspectPanel() {
  const { view, under, back, push, release } = useDetailDrawer();
  const askAbout = useTemporalStore((state) => state.askAbout);
  // The sources the panel has loaded for the open attribute, for Ask Assistant.
  const [loadedField, setLoadedField] = useState<FieldData | null>(null);
  const pageAsOf = useTemporalStore((state) => state.asOfDate);
  const pageKnowledge = useTemporalStore((state) => state.knowledgeDate);

  useEffect(() => {
    if (!view) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, back]);

  const title = viewTitle(view);
  const subtitle = view?.kind === 'derived' ? view.derivation.value || '' : '';
  const underTitle = viewTitle(under);

  return (
    <section
      className="chat-inspect"
      aria-hidden={!view}
      inert={!view ? true : undefined}
      aria-label={title ? `${title} ${view?.kind === 'derived' ? 'worked out' : 'sources'}` : 'Sources'}
    >
      <div className="chat-inspect-sheet">
        <div className="chat-inspect-head">
          <div className="chat-inspect-copy">
            {under ? (
              <button type="button" className="chat-inspect-back" onClick={back} title={`Back to ${underTitle}`}>
                ‹ {underTitle}
              </button>
            ) : (
              <div className="chat-inspect-kicker">{view?.kind === 'derived' ? 'How this is worked out' : 'Sources'}</div>
            )}
            <div className="chat-inspect-title">{title || 'Sources'}</div>
            {view?.kind === 'attribute' && (
              <InspectRecordLine
                key={view.target.entityId}
                target={view.target}
                asOf={view.target.asOfDate || pageAsOf}
                knownAt={view.target.knowledgeDate || pageKnowledge || null}
              />
            )}
            {subtitle && <div className="chat-inspect-sub">{subtitle}</div>}
          </div>
          {view?.kind === 'attribute' && (
            <CopyTapFormula
              className="chat-icon-btn"
              entityId={view.target.entityId}
              entityCode={view.target.entityCode}
              attributeCode={view.target.attributeCode}
              asOfDate={view.target.asOfDate || pageAsOf}
              knowledgeDate={view.target.knowledgeDate || pageKnowledge}
            />
          )}
          {view && (
            <button
              type="button"
              className="chat-icon-btn chat-inspect-ask"
              onClick={() => {
                askAbout(selectionForView(view, { asOfDate: pageAsOf, knowledgeDate: pageKnowledge || null }, view.kind === 'attribute' ? loadedField : null));
                release();
              }}
              title="Ask the assistant about this"
            >
              Ask Assistant
            </button>
          )}
          <button type="button" className="chat-icon-btn" onClick={back} aria-label={under ? `Close, back to ${underTitle}` : 'Close sources'}>
            ✕
          </button>
        </div>
        <div className="chat-inspect-body">
          {view?.kind === 'attribute' && (
            <AttributeInspectBody key={`${view.target.entityId}:${view.target.attributeCode}:${view.target.asOfDate || ''}:${view.target.knowledgeDate || ''}`} target={view.target} onLoaded={setLoadedField} />
          )}
          {view?.kind === 'derived' && (
            <DerivedInspectBody
              derivation={view.derivation}
              onOpen={(target) => push({ kind: 'attribute', target })}
              onOpenDerived={(derivation) => push({ kind: 'derived', derivation })}
            />
          )}
        </div>
      </div>
    </section>
  );
}

/** The page of a record, from its type. Null while the type is unknown. */
function recordPageHref(entityId: string, domainCode: string | null | undefined): string | null {
  return entityId && domainCode ? `${domainHref(domainCode)}/${entityId}` : null;
}

/**
 * A record's name as a link to its full page. The name and type come with the target when the
 * page knew them, and are read by id when it did not.
 */
function RecordLink({ entityId, entityName, domainCode, fallback = 'Record', lazy = false }: {
  entityId: string;
  entityName?: string | null;
  domainCode?: string | null;
  fallback?: string;
  /** In a long list, read an unknown type only when the name is selected, not for every row. */
  lazy?: boolean;
}) {
  const router = useRouter();
  const known = Boolean(entityName && domainCode);
  const ref = useEntityRef(entityId, !known && !lazy);
  const name = entityName || ref?.entityName || fallback;
  const href = recordPageHref(entityId, domainCode || ref?.domainCode);
  if (!href && lazy && entityName) {
    return (
      <button
        type="button"
        className="entity-link chat-inspect-record"
        title={`Open ${name}`}
        onClick={(event) => {
          event.stopPropagation();
          void resolveEntityRef(entityId).then((found) => {
            const to = found ? recordPageHref(found.id, found.domainCode) : null;
            if (to) router.push(to);
          });
        }}
      >
        {name}
      </button>
    );
  }
  if (!href) return <>{name}</>;
  return (
    <Link href={href} className="entity-link" title={`Open ${name}`} onClick={(event) => event.stopPropagation()}>
      {name}
    </Link>
  );
}

/**
 * Under the attribute's name: the records above the record (its parent chain), the record's type and
 * the record, and the attribute code. The type says whose attribute this is (a position's, a fund's),
 * which a name alone does not. Each name opens that record's full page.
 */
function InspectRecordLine({ target, asOf, knownAt }: { target: AttributeInspectTarget; asOf: string; knownAt: string | null }) {
  const ids = useMemo(() => [target.entityId], [target.entityId]);
  const context = useRecordContexts(ids, asOf, knownAt).get(target.entityId);
  const path = context?.path ?? [];
  const typeNames = useDomainNames();
  const domainCode = target.domainCode || context?.domainCode;
  return (
    <div className="chat-inspect-sub">
      {path.map((step) => (
        <Fragment key={step.id}>
          <RecordLink entityId={step.id} entityName={step.entityName} domainCode={step.domainCode} />
          {' › '}
        </Fragment>
      ))}
      {domainCode ? `${domainLabel(domainCode, typeNames)}: ` : ''}
      <RecordLink entityId={target.entityId} entityName={target.entityName} domainCode={domainCode} />
      {target.attributeCode ? ` · ${target.attributeCode}` : ''}
    </div>
  );
}

/**
 * How a figure is worked out, and the records behind it. A record's value opens its sources over this
 * summary, and a value that is itself worked out opens how, over it. Records read on demand load here.
 */
function DerivedInspectBody({ derivation, onOpen, onOpenDerived }: {
  derivation: DerivedInspectTarget;
  onOpen: (target: AttributeInspectTarget) => void;
  onOpenDerived: (derivation: DerivedInspectTarget) => void;
}) {
  const [loaded, setLoaded] = useState<{ for: DerivedInspectTarget; rows?: DerivedInspectRow[]; more?: number; cashFlows?: CashFlowLine[]; error?: string } | null>(null);
  useEffect(() => {
    if (!derivation.load) return undefined;
    let cancelled = false;
    derivation.load().then((result) => {
      if (!cancelled) setLoaded({ for: derivation, ...result });
    }).catch((error: unknown) => {
      if (!cancelled) setLoaded({ for: derivation, rows: [], error: error instanceof Error ? error.message : 'Could not read the records.' });
    });
    return () => { cancelled = true; };
  }, [derivation]);
  const read = loaded && loaded.for === derivation ? loaded : null;
  // What loads replaces only what the figure did not come with.
  const rows = read?.rows || derivation.rows || [];
  const more = read?.more ?? derivation.more;
  const cashFlows = read?.cashFlows || derivation.cashFlows || [];
  return (
    <div className="derived-inspect">
      <p className="derived-inspect-formula">{derivation.formula}</p>
      {derivation.table && derivation.table.rows.length > 0 && (
        <DerivedTable
          table={derivation.table}
          onOpen={onOpen}
          onOpenDerived={onOpenDerived}
          name={(row) => (row.entityId
            ? <RecordLink entityId={row.entityId} entityName={row.label} domainCode={row.domainCode} lazy />
            : row.label)}
        />
      )}
      {cashFlows.length > 0 && <CashFlowArray flows={cashFlows} solve={derivation.solve} onOpen={onOpen} onOpenDerived={onOpenDerived} />}
      {derivation.load && !read && <p className="derived-inspect-note">Reading the records…</p>}
      {read?.error && <p className="derived-inspect-note">{read.error}</p>}
      {rows.length > 0 && (
        <table className="derived-inspect-rows">
          <tbody>
            {rows.map((row, i) => {
              const source = row.source;
              const how = row.how;
              const openRow = source
                ? () => onOpen({ ...source, value: source.value ?? row.value })
                : how ? () => onOpenDerived(how()) : undefined;
              return (
                <tr key={`${row.label}-${i}`}>
                  <td>
                    {source?.entityId && source.entityName && row.label === source.entityName
                      ? <RecordLink entityId={source.entityId} entityName={source.entityName} domainCode={source.domainCode} lazy />
                      : row.label}
                    {row.sub ? <small>{row.sub}</small> : null}
                  </td>
                  <td>
                    {openRow ? (
                      <button
                        type="button"
                        className="derived-inspect-link"
                        title={source ? `${source.attributeName}: open its sources` : `${row.label}: see how it is worked out`}
                        onClick={openRow}
                        onContextMenu={(event) => { event.preventDefault(); openRow(); }}
                      >
                        {row.value}
                      </button>
                    ) : row.value}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {more ? <p className="derived-inspect-note">and {more.toLocaleString()} more</p> : null}
      {(derivation.table?.rows.some((row) => row.cells.some((c) => c.source || c.how)) || rows.some((row) => row.source || row.how) || cashFlows.some((flow) => flow.source || flow.dateSource || flow.how)) && <p className="derived-inspect-note">Select a figure to see its sources or how it is worked out. Closing it brings you back here.</p>}
    </div>
  );
}

const INSPECT_QUERY = `
  query InspectAttribute($entityId: ID!, $asOfDate: Date, $knowledgeDate: DateTime, $domainCode: String) {
    fieldLineage(entityId: $entityId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      attributeCode
      attributeName
      currentValue
      competingValues {
        source
        sourceName
        value
        precedenceRank
        validFrom
        validTo
        confidenceScore
        receivedAt
        document { instanceId fileName tableId row column page x y w h precision }
        heldBy { ruleCode ruleName message status heldAt }
      }
      resolutionRule
      lastUpdated
      pinnedSource { sourceCode reason pinnedBy pinnedAt inForce heldBy }
    }
    attributeRegister(domainCode: $domainCode) {
      attributeCode
      dataType
      isDerived
      derivationFormula
    }
  }
`;

function AttributeInspectBody({ target, onLoaded }: { target: AttributeInspectTarget; onLoaded?: (field: FieldData | null) => void }) {
  const pageAsOf = useTemporalStore((state) => state.asOfDate);
  const pageKnowledge = useTemporalStore((state) => state.knowledgeDate);
  const asOfDate = target.asOfDate || pageAsOf;
  const knowledgeDate = target.knowledgeDate || pageKnowledge;
  const [field, setField] = useState<FieldData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    graphqlQuery<{
      fieldLineage: LineageField[];
      attributeRegister: Array<{ attributeCode: string; dataType?: string; isDerived?: boolean; derivationFormula?: string | null }>;
    }>(INSPECT_QUERY, {
      entityId: target.entityId,
      asOfDate,
      knowledgeDate,
      domainCode: target.domainCode || null,
    }, 'network-only').then((result) => {
      if (cancelled) return;
      if (result.error) {
        setError(result.error.message || 'Could not load this attribute.');
        setField(null);
        return;
      }
      const meta = (result.data?.attributeRegister || []).find((row) => row.attributeCode === target.attributeCode);
      const lineage = (result.data?.fieldLineage || []).find((row) => row.attributeCode === target.attributeCode);
      const calculated = Boolean(meta?.isDerived || meta?.derivationFormula);
      setField(fieldFromLineage(lineage, {
        label: target.attributeName,
        attributeCode: target.attributeCode,
        dataType: meta?.dataType || target.dataType,
        calculated,
        formula: calculated ? (meta?.derivationFormula || 'Calculated') : undefined,
      }));
    });
    return () => { cancelled = true; };
  }, [target, asOfDate, knowledgeDate, refreshKey]);

  useEffect(() => {
    onLoaded?.(field);
  }, [field, onLoaded]);

  const reload = () => {
    setRefreshKey((key) => key + 1);
    target.onChanged?.();
  };

  const addSource = async (attributeCode: string, source: SourceKey, value: string) => {
    const sourceCode = source.toUpperCase();
    const sourceResult = await graphqlQuery<{ dataSource: { id: string } }, { code: string }>(
      DATA_SOURCE_QUERY,
      { code: sourceCode },
      'network-only',
    );
    const sourceId = sourceResult.data?.dataSource?.id;
    if (!sourceId) throw new Error(`Source ${sourceCode} is not registered`);
    const result = await graphqlMutation<{ addCompetingSource: { success: boolean; errors: Array<{ message: string }> } }, { input: any }>(
      ADD_COMPETING_SOURCE_MUTATION,
      { input: { entityId: target.entityId, attributeCode, sourceId, value, validFrom: asOfDate } },
    );
    const message = result.error?.message || result.data?.addCompetingSource?.errors?.[0]?.message;
    if (message || !result.data?.addCompetingSource?.success) throw new Error(message || 'Could not save the value');
    reload();
  };

  const deleteSource = async (attributeCode: string, sourceCode: string) => {
    const sourceResult = await graphqlQuery<{ dataSource: { id: string } }, { code: string }>(
      DATA_SOURCE_QUERY,
      { code: sourceCode.toUpperCase() },
      'network-only',
    );
    const sourceId = sourceResult.data?.dataSource?.id;
    if (!sourceId) throw new Error(`Source ${sourceCode} is not registered`);
    const result = await graphqlMutation<{ deleteCompetingSource: { success: boolean; errors: Array<{ message: string }> } }, { input: { entityId: string; attributeCode: string; sourceId: string; asOfDate: string } }>(
      DELETE_COMPETING_SOURCE_MUTATION,
      { input: { entityId: target.entityId, attributeCode, sourceId, asOfDate } },
    );
    const message = result.error?.message || result.data?.deleteCompetingSource?.errors?.[0]?.message;
    if (message || !result.data?.deleteCompetingSource?.success) throw new Error(message || 'Delete failed');
    reload();
  };

  return (
    <>
      {error && <div className="attr-inspect-note">{error}</div>}
      {!error && !field && <div className="attr-inspect-note">Loading sources…</div>}
      {field && (
        <AttributeSourcePanel
          standalone
          field={field}
          entityId={target.entityId}
          asOfDate={asOfDate}
          knowledgeDate={knowledgeDate}
          calcRefreshKey={String(refreshKey)}
          onAddSourceValue={addSource}
          onDeleteSourceValue={deleteSource}
          onPinChanged={reload}
        />
      )}
    </>
  );
}
