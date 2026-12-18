'use client';

/**
 * A widget drawn from a design the person described to the assistant, or started from a template
 * (docs/HOME_WIDGETS.md, "Widgets you design"). The design is data; this draws it. Every figure answers
 * right-click: a record's attribute opens its sources, and a figure worked out from records opens how
 * it is worked out and the records behind it. A figure read from outside Tapestrai says where and when.
 */
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import type { ColDef } from 'ag-grid-community';
import { ChartFrame } from '@tapestrai/ui';
import { AppGrid } from '@/components/grid/AppGrid';
import { Bound, Derived, useOpenDerivation, type Derivation, type DerivationRow } from '@/components/detail/DerivedValue';
import { attrBind } from '@/components/detail/InspectValue';
import { graphqlQuery } from '@/lib/graphql';
import {
  WIDGET_QUERY,
  checkWidgetSpec,
  formatValue,
  membersQuery,
  noteStory,
  outsideSourceOf,
  outsideStory,
  queryStory,
  sourceAllowed,
  sourceLabel,
  type OutsideRead,
  type StoryRow,
  type WidgetDesign,
  type WidgetSpec,
  type WidgetStory,
} from '@/lib/home-widget-designs';
import type { WidgetSize } from '@/lib/home-widgets';
import { useTemporalStore } from '@/lib/store';
import { domainHref } from '@/lib/domain-routes';

/** A date-only knowledge date means everything known by the end of that day. */
const knowledgeArg = (value: string) => (!value ? null : /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value);

type QueryResult = Parameters<typeof queryStory>[2];

function useWidgetStory(design: WidgetDesign | null, spec: WidgetSpec | null, size: WidgetSize): { story: WidgetStory | null; needsAllow: boolean } {
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const [story, setStory] = useState<WidgetStory | null>(null);
  const source = spec?.data.source;
  const allowed = spec && design ? sourceAllowed(spec, design.allowedSources) : true;
  const key = design ? `${design.id}|${design.updatedAt}|${size}` : '';

  useEffect(() => {
    if (!spec || !design) return undefined;
    let cancelled = false;
    setStory(null);
    if (source === 'note') {
      setStory(noteStory(spec));
    } else if (source === 'tapestrai' && spec.data.source === 'tapestrai') {
      const query = spec.data.query;
      void graphqlQuery<{ runDataQueries: { results: Record<string, QueryResult>; validationErrors: string[]; asOfDate: string | null } }>(
        `# widget ${design.id}\n${WIDGET_QUERY}`,
        { queries: [query], asOfDate: asOfDate || null, knowledgeDate: knowledgeArg(knowledgeDate) },
        'network-only',
      ).then((result) => {
        if (cancelled) return;
        const response = result.data?.runDataQueries;
        const problem = response?.validationErrors?.length ? response.validationErrors.join('; ') : response ? null : result.error?.message || 'The widget could not be read.';
        const dates = { asOf: response?.asOfDate || asOfDate || null, known: knowledgeDate || null };
        setStory(queryStory(spec, size, response?.results?.widget || null, dates, problem));
      });
    } else if (allowed) {
      void fetch('/api/home/widget-source', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: design.id, size }) })
        .then(async (response) => {
          const body = (await response.json().catch(() => ({}))) as OutsideRead & { error?: string };
          if (!cancelled) setStory(outsideStory(spec, response.ok ? body : null, response.ok ? null : body.error || 'The source could not be read.'));
        })
        .catch(() => {
          if (!cancelled) setStory(outsideStory(spec, null, 'The source could not be reached.'));
        });
    }
    return () => {
      cancelled = true;
    };
    // The design's id and save time stand for the design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, source, allowed, asOfDate, knowledgeDate]);

  return { story, needsAllow: !allowed };
}

function datesLine(story: WidgetStory): string {
  if (story.outside) return `Read from ${story.outside.source} at ${new Date(story.outside.readAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. It comes from outside Tapestrai and is not as of your As Of date.`;
  return `As of ${story.asOf || 'today'}, known ${story.known ? story.known.slice(0, 10) : 'now'}.`;
}

/** How one figure is worked out: what the design reads, and the records behind the figure. */
function howOf(spec: WidgetSpec, story: WidgetStory, name: string, text: string, row?: StoryRow): () => Derivation {
  return () => {
    const derivation: Derivation = { title: name, value: text, formula: `${story.reads} ${datesLine(story)}` };
    if (spec.data.source !== 'tapestrai' || !spec.data.query.metrics?.length) return derivation;
    const groupField = spec.data.query.groupBy?.[0];
    const members = membersQuery(spec, row && groupField ? { field: groupField, value: row.group } : undefined);
    if (!members) return derivation;
    const { field, ...query } = members;
    derivation.load = async () => {
      const asOfDate = story.asOf || null;
      const result = await graphqlQuery<{ runDataQueries: { results: Record<string, QueryResult> } }>(WIDGET_QUERY, {
        queries: [query],
        asOfDate,
        knowledgeDate: story.known ? knowledgeArg(story.known) : null,
      }, 'network-only');
      const read = result.data?.runDataQueries?.results?.members;
      if (!read) throw new Error(result.error?.message || 'The records could not be read.');
      const rows: DerivationRow[] = read.rows.map((item) => ({
        label: String(item.entity_name ?? ''),
        value: field ? formatValue(item[field], spec.data.source === 'tapestrai' ? spec.data.format : undefined) : '',
        bind: field && item.entity_id ? attrBind(String(item.entity_id), spec.data.source === 'tapestrai' ? spec.data.query.domainCode || '' : '', field, field, String(item.entity_name ?? '')) : null,
      }));
      return { rows, more: Math.max(0, read.total - rows.length) };
    };
    return derivation;
  };
}

/** A row's figure: bound to its attribute when it is one record's value, else worked out. */
function RowValue({ spec, story, row, className }: { spec: WidgetSpec; story: WidgetStory; row: StoryRow; className?: string }) {
  const data = spec.data;
  if (data.source === 'tapestrai' && row.entityId && data.value && !data.value.includes('.') && !data.query.metrics?.length) {
    return (
      <span className={className}>
        <Bound bind={attrBind(row.entityId, data.query.domainCode || '', data.value, data.value, row.label)} value={row.text}>{row.text}</Bound>
      </span>
    );
  }
  return <Derived name={`${story.title}: ${row.label}`} className={className} how={howOf(spec, story, `${row.label}`, row.text, row)}>{row.text}</Derived>;
}

function RowLabel({ spec, story, row }: { spec: WidgetSpec; story: WidgetStory; row: StoryRow }) {
  if (row.href) {
    return (
      <Derived name={row.label} className="hw-row-name" how={() => ({ title: row.label, value: row.href, formula: `A headline ${datesLine(story)}` })}>
        <a href={row.href} target="_blank" rel="noopener noreferrer nofollow" className="hw-row-name">{row.label}</a>
      </Derived>
    );
  }
  if (row.entityId && spec.data.source === 'tapestrai' && spec.data.query.domainCode) {
    return <Link href={`${domainHref(spec.data.query.domainCode || '')}/${row.entityId}`} className="hw-row-name">{row.label}</Link>;
  }
  return <Derived name={row.label} className="hw-row-name" how={() => ({ title: row.label, value: row.label, formula: `${story.reads} ${datesLine(story)}` })}>{row.label}</Derived>;
}

function Bars({ spec, story, rows }: { spec: WidgetSpec; story: WidgetStory; rows: StoryRow[] }) {
  const open = useOpenDerivation();
  const max = Math.max(0, ...rows.map((row) => row.value ?? 0));
  // Each bar's name is a line of text above it that wraps, so a long name is never cut off; the bar
  // and its figure are drawn in pixels at the width shown.
  return (
    <ul className="hw-bars">
      {rows.map((row, index) => (
        <li key={`${row.label}-${index}`}>
          <RowLabel spec={spec} story={story} row={row} />
          <ChartFrame label={`${row.label}: ${row.text}`} height={18}>
            {({ width }) => {
              const valueWidth = Math.min(90, Math.max(48, row.text.length * 7.5));
              const barWidth = max > 0 && row.value !== null ? Math.max(2, Math.round((Math.max(0, row.value) / max) * Math.max(24, width - valueWidth - 6))) : 0;
              return (
                <g
                  data-derived={`${story.title}: ${row.label}`}
                  style={{ cursor: 'context-menu' }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    open(howOf(spec, story, row.label, row.text, row)(), event.clientX, event.clientY);
                  }}
                >
                  <title>{`${row.label}: ${row.text}. Right-click to see how it is worked out.`}</title>
                  <rect x={0} y={2} width={barWidth} height={14} rx={3} className="hw-bar" />
                  <text x={barWidth + 6} y={14} fontSize={12} fontWeight={600} fill="var(--ink)">{row.text}</text>
                </g>
              );
            }}
          </ChartFrame>
        </li>
      ))}
    </ul>
  );
}

function Table({ spec, story, rows }: { spec: WidgetSpec; story: WidgetStory; rows: StoryRow[] }) {
  const data = spec.data;
  const columns = useMemo<ColDef<StoryRow>[]>(() => (data.source === 'note' ? [] : data.columns || []).map((column, index) => ({
    colId: column.field,
    headerName: column.label,
    flex: index === 0 ? 2 : 1,
    minWidth: 90,
    sortable: false,
    suppressHeaderMenuButton: true,
    // A widget is narrow: cells wrap rather than cut a name off.
    wrapText: true,
    autoHeight: true,
    cellClass: column.format && column.format !== 'text' ? 'ag-right-aligned-cell' : undefined,
    headerClass: column.format && column.format !== 'text' ? 'ag-right-aligned-header' : undefined,
    valueGetter: (params) => params.data?.cells?.[index]?.text ?? '',
    cellRenderer: (params: { data?: StoryRow; value: string }) => {
      const row = params.data;
      if (!row) return null;
      const text = params.value;
      const plainField = !column.field.includes('.') && !column.field.startsWith('entity_');
      if (data.source === 'tapestrai' && row.entityId && plainField) {
        return <Bound bind={attrBind(row.entityId, data.query.domainCode || '', column.field, column.label, row.label)} value={text}>{text}</Bound>;
      }
      return <Derived name={`${column.label}: ${row.label}`} how={() => ({ title: `${column.label} of ${row.label}`, value: text, formula: `${story.reads} ${datesLine(story)}` })}>{text}</Derived>;
    },
  })), [data, story]);
  return (
    <AppGrid<StoryRow>
      rows={rows}
      columns={columns}
      getRowId={(row) => `${row.entityId || row.label}`}
      autoHeight
      enableSortFilter={false}
      rowGroupPanelShow="never"
      suppressContextMenu
      autoRowHeight
      emptyMessage="Nothing to show at these dates."
      className="hw-table"
    />
  );
}

export function DesignedWidget({
  design,
  size,
  onStory,
  onAllow,
  allowHint = 'Use it from Settings > Widgets to make your own copy and allow it there.',
}: {
  design: WidgetDesign | null;
  size: WidgetSize;
  onStory?: (story: WidgetStory | null) => void;
  /** Records the person's say-so for the source the design reads. Absent when they cannot give it here. */
  onAllow?: (design: WidgetDesign) => void;
  /** What to do to allow it, where the person cannot allow it here. */
  allowHint?: string;
}) {
  const checked = useMemo(() => (design ? checkWidgetSpec(design.spec) : null), [design]);
  const spec = checked?.spec || null;
  const { story, needsAllow } = useWidgetStory(design, spec, size);
  useEffect(() => {
    onStory?.(story);
  }, [story, onStory]);

  if (!design) return <p className="home-empty">This widget's design was deleted. Remove it, or ask the assistant for a new one.</p>;
  if (!spec) return <p className="home-empty">This widget's design is not valid: {checked?.problems.join('; ')}</p>;
  if (needsAllow) {
    const source = outsideSourceOf(spec);
    return (
      <div className="hw-body hw-allow">
        <p className="hw-note">
          This widget reads <strong>{source ? sourceLabel(source) : 'an outside source'}</strong> each time your home opens. What it shows comes from outside Tapestrai and is not as of your As Of date.
        </p>
        {onAllow && design.canEdit ? (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onAllow(design)}>Allow it</button>
        ) : (
          <p className="hw-note">{allowHint}</p>
        )}
      </div>
    );
  }
  if (!story) return <p className="hw-note">Reading…</p>;
  if (story.problem) return <p className="home-empty">{story.problem}</p>;

  const rows = story.rows || [];
  return (
    <div className="hw-body">
      {spec.subtitle && <p className="hw-note">{spec.subtitle}</p>}
      {story.display === 'note' && <p className="hw-designed-note">{story.note}</p>}
      {story.display === 'number' && story.figure && (
        <Derived name={story.title} className="hw-kpi-value hw-designed-figure" how={howOf(spec, story, story.title, story.figure.text)}>
          {story.figure.text}
        </Derived>
      )}
      {(story.display === 'list' || story.display === 'links') && (
        rows.length === 0 ? <p className="hw-note">Nothing to show.</p> : (
          <ul className="hw-rows">
            {rows.map((row, index) => (
              <li key={`${row.label}-${index}`}>
                <RowLabel spec={spec} story={story} row={row} />
                {row.text && <RowValue spec={spec} story={story} row={row} className="hw-row-value" />}
              </li>
            ))}
          </ul>
        )
      )}
      {story.display === 'bars' && (rows.length === 0 ? <p className="hw-note">Nothing to show.</p> : <Bars spec={spec} story={story} rows={rows} />)}
      {story.display === 'table' && <Table spec={spec} story={story} rows={rows} />}
      {(story.more ?? 0) > 0 && story.display !== 'number' && <p className="hw-note">{story.more} more not shown.</p>}
      {story.display !== 'note' && <p className="hw-note hw-designed-dates">{datesLine(story)}</p>}
    </div>
  );
}

/** The classes that give a designed widget its accent and style. */
export function designClass(design: WidgetDesign | null): string {
  const spec = design ? checkWidgetSpec(design.spec).spec : null;
  return spec ? `hw-accent-${spec.accent} hw-style-${spec.style}` : '';
}
