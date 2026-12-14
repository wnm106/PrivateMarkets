'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import type { CellContextMenuEvent, GridApi, IRowNode, PostSortRowsParams } from 'ag-grid-community';
import { InChatTag } from '@/components/layout/InChatTag';
import { useShowRow } from '@/lib/chat-selection';
import { useTemporalStore, type ChatSelection } from '@/lib/store';
import { AppGrid, type ColDef } from '@/components/grid/AppGrid';
import { ResultDrill } from '@/components/compliance/ResultDrill';
import { GroupLimits, type GroupLimitInput } from '@/components/compliance/ComplianceGroupLimits';
import { formatValue, statusTone } from '@/lib/compliance-dashboard';
import { capGroupRows, GROUP_CAP, plainCode, testLines, testRows, testStatusLabel, type TargetBoard, type TestLine, type TestResult, type TestRow } from '@tapestrai/graphql/src/lib/compliance-tabs';

type Mode = 'active' | 'all';

/** A test line (a test, a grouped rule, or one of its groups), or the row under an open line that shows its working. */
type GridRow = TestLine & { working?: boolean };
const WORKING = ':working';

/** What the working row reads from the grid: the actions, and the groups a rule has scored. */
type WorkingActions = {
  close: () => void;
  busy: boolean;
  groupsOf: (row: TestRow) => string[];
  onSaveGroupLimit: (row: TestRow, input: GroupLimitInput) => void;
  onDeleteLimit: (id: string) => void;
  onRecalculate: (row: TestRow) => void;
  /** Whether a grouped rule's groups are listed under it, and the toggle. */
  isOpen: (key: string) => boolean;
  /** While a filter or search is on, every rule lists its groups and the arrows rest. */
  filtering: boolean;
  toggleRule: (key: string) => void;
  /** Group lines whose rule line a filter has hidden: they name their rule. */
  orphans: Set<string>;
};

/** Where the rule's definition opens. */
function ruleHref(row: Pick<TestRow, 'ruleCode'>) {
  return `/compliance/${encodeURIComponent(row.ruleCode)}`;
}

/** What Ask Assistant brings to the chat for one test: its key, a short name and the figures the row shows. */
function testSelection(row: TestRow): ChatSelection {
  const short = row.ruleName.split(/\s+of\s+/i)[0];
  const shown = (value: number | null | undefined) => (value == null ? 'blank' : formatValue(value, row.resultUnit));
  return {
    key: row.key,
    label: [short, row.group ? groupName(row.group) : row.entityName].join(' · '),
    summary: `${row.ruleName} for ${row.entityName}${row.group ? ` (${groupName(row.group)})` : ''} is ${shown(row.value)}: ${testStatusLabel(row)}, against a warning of ${shown(row.scoredSoft ?? row.soft)} and a limit of ${shown(row.scoredHard ?? row.hard)}.`,
    suggestions: ['Why is this test where it is?', 'What makes up the result?', 'How much room is left before the limit?', 'How has it moved since the last run?'],
    facts: {
      entity: row.entityName,
      rule: row.ruleName,
      ruleHref: ruleHref(row),
      group: row.group ? groupName(row.group) : null,
      status: testStatusLabel(row),
      numerator: row.numerator,
      denominator: row.denominator,
      result: row.value,
      warning: row.scoredSoft ?? row.soft,
      limit: row.scoredHard ?? row.hard,
      capacity: row.capacity,
      unit: row.resultUnit,
      asOfDate: row.asOfDate,
    },
  };
}

/**
 * The working of an open test, the width of the grid. The row takes the height of what it
 * shows, and grows as record lists open in it.
 */
function TestWorkingRow(props: {
  data?: GridRow;
  node?: { rowHeight: number; setRowHeight: (height: number) => void };
  api?: { onRowHeightChanged: () => void };
  context?: { get: () => WorkingActions };
}) {
  const box = useRef<HTMLDivElement>(null);
  const { node, api } = props;
  useLayoutEffect(() => {
    const content = box.current;
    if (!content || !node || !api) return;
    const apply = () => {
      const height = Math.ceil(content.offsetHeight);
      if (height > 0 && Math.abs((node.rowHeight || 0) - height) > 2) {
        node.setRowHeight(height);
        api.onRowHeightChanged();
      }
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(content);
    return () => observer.disconnect();
  }, [node, api]);
  const row = props.data;
  const actions = props.context?.get();
  const askAbout = useTemporalStore((state) => state.askAbout);
  if (!row || !actions) return null;
  return (
    <div ref={box} className="ctst-working">
      <div className="ctst-wbar">
        <span><b>{row.ruleName}</b> for {row.entityName}{row.group ? ` · ${groupName(row.group)}` : ''}{row.limitMode === 'RANK' && row.rank != null ? ` · rank ${row.rank}` : ''}</span>
        <Link className="btn" href={ruleHref(row)}>Open rule</Link>
        <button
          type="button"
          className="btn"
          title="Bring this test to the assistant"
          onClick={() => {
            askAbout(testSelection({ ...row, key: row.key.replace(WORKING, '') }));
            actions.close();
          }}
        >
          Ask Assistant
        </button>
        <button type="button" className="btn" disabled={actions.busy} onClick={() => actions.onRecalculate(row)}>
          {actions.busy ? 'Working…' : `Recalculate ${row.entityName}`}
        </button>
        {!row.resultId && <button type="button" className="btn" onClick={() => actions.close()}>Collapse</button>}
      </div>
      {(row.limitMode === 'RANK' || row.limitMode === 'NAMED') && (
        <section className="ctst-wsec">
          <h4>{row.limitMode === 'RANK' ? 'Limits by rank' : `Limits by ${(row.groupLabel || 'group').toLowerCase()}`}</h4>
          <GroupLimits
            mode={row.limitMode}
            groupWord={row.groupLabel || 'Group'}
            groups={row.groupTargets}
            ranks={row.rankTargets}
            suggestions={actions.groupsOf(row)}
            direction={row.direction}
            disabled={actions.busy}
            onSave={(input) => actions.onSaveGroupLimit(row, input)}
            onDelete={actions.onDeleteLimit}
          />
        </section>
      )}
      {row.resultId
        ? <ResultDrill inline resultId={row.resultId} onClose={() => actions.close()} />
        : <p className="da-note ctst-wnote">{row.applied
          ? 'No result at the As Of and Knowledge dates. Recalculate to score it.'
          : `${row.entityName} is not scored on this rule. ${row.limitMode === 'RANK' ? 'Set a limit by rank' : row.limitMode === 'NAMED' ? `Set a limit by ${(row.groupLabel || 'group').toLowerCase()}` : 'Set a limit in the grid'} to score it.`}</p>}
    </div>
  );
}

/** An amount on the numerator or denominator side, in its own unit: shortened, no currency sign. */
function amount(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '—';
  const size = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (size >= 1e9) return `${sign}${(size / 1e9).toFixed(2)}B`;
  if (size >= 1e6) return `${sign}${(size / 1e6).toFixed(1)}M`;
  if (size >= 1e4) return `${sign}${(size / 1e3).toFixed(0)}K`;
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** A group value stored as a code (DELAYED_DRAW_TERM_LOAN) reads as words; names stay as they are. */
function groupName(value: string) {
  return /^[A-Z0-9_]+$/.test(value) ? plainCode(value) : value;
}

/**
 * A warning or limit cell. Every limit is set on the entity. Its limit for the rule shows as typed.
 * With that blank, a grouped rule's binding group or rank-band limit shows underlined dotted, and
 * says so. Typing sets the entity's limit for the rule.
 */
function LimitCell({ row, side }: { row?: GridRow; side: 'soft' | 'hard' }) {
  if (!row) return null;
  // A rule line whose groups each have their own limit says so; the limits are on the group lines.
  if (row.tier === 'rule' && row.limitMode !== 'UNIFORM') return <span className="ctst-none">{row.limitMode === 'RANK' ? 'By rank' : 'By group'}</span>;
  // A rule whose limits are set by group or by rank shows the limit that group or rank is scored
  // against; a UNIFORM rule (or an ungrouped one) shows and edits the entity's own limit.
  if (row.limitMode !== 'UNIFORM') {
    const scored = side === 'soft' ? row.scoredSoft : row.scoredHard;
    if (scored == null) return <span className="ctst-none">—</span>;
    return <span className="ctst-derived" title={row.limitSourceText || undefined}>{formatValue(scored, row.resultUnit)}</span>;
  }
  const own = row[side];
  if (own != null) return <span title={row.limitSourceText || undefined}>{formatValue(own, row.resultUnit)}</span>;
  const scored = row.limitSource === 'TARGET' ? null : side === 'soft' ? row.scoredSoft : row.scoredHard;
  if (scored == null) return <span className="ctst-none">—</span>;
  return <span className="ctst-derived" title={row.limitSourceText || undefined}>{formatValue(scored, row.resultUnit)}</span>;
}

/** A limit cell's value, as it filters and sorts: a rule line with limits by group or rank has none of its own. */
function limitValue(row: GridRow | undefined, side: 'soft' | 'hard') {
  if (!row) return null;
  if (row.limitMode !== 'UNIFORM') return row.tier === 'rule' ? null : side === 'soft' ? row.scoredSoft : row.scoredHard;
  return row[side];
}

/** A limit typed on the rule line is the one its groups share, so on a group line it is shown, not edited. */
function limitCellClass(params: { data?: GridRow }) {
  const row = params.data;
  if (!row) return '';
  if (row.tier === 'group') return row.limitMode === 'UNIFORM' ? 'ctst-inherit' : '';
  return row.limitMode === 'UNIFORM' ? 'ctst-edit' : '';
}

/** What a rule line's Group cell filters on: its summary and the name of every group under it. */
function ruleGroupsText(row: GridRow, lines: GridRow[]) {
  const names = lines.filter((line) => line.parentKey === row.key && line.group).map((line) => groupName(line.group as string));
  return [`${row.rollup?.groups ?? names.length} groups`, ...names].join(' · ');
}

function parseLimit(value: unknown): number | null | undefined {
  if (value == null) return null;
  const text = String(value).replace(/[%,$\s]/g, '');
  if (text === '') return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : undefined;
}

/**
 * The Results tab: every rule each entity of one type is scored for, grouped by entity, with
 * its numerator, denominator, limits, result and capacity. Test (Max or Min), Warning and Limit
 * are edited in the grid. Selecting a test opens its working in a row under it (a grouped rule's
 * group and rank-band limits, Recalculate, and how the result is made up), and selecting it
 * again closes it; right-click on any value opens it too.
 */
export function ComplianceTests({ board, results, loading, error, busy, notice, onSaveTarget, onSaveGroupLimit, onDeleteLimit, onRecalculate }: {
  board: TargetBoard | null;
  results: TestResult[] | null;
  loading: boolean;
  error: string | null;
  busy: boolean;
  notice?: string;
  onSaveTarget: (row: TestRow, change: { soft?: number | null; hard?: number | null; applies?: boolean; direction?: 'MAX' | 'MIN' }) => void;
  onSaveGroupLimit: (row: TestRow, input: GroupLimitInput) => void;
  onDeleteLimit: (id: string) => void;
  onRecalculate: (row: TestRow) => void;
}) {
  const [mode, setMode] = useState<Mode>('active');
  // A grouped rule shows its top groups by default; the toggle opens to every group.
  const [limitGroups, setLimitGroups] = useState(true);
  const gridBox = useRef<HTMLDivElement>(null);
  const [gridHeight, setGridHeight] = useState(640);

  // The grid runs to the bottom of the window, so a tall screen shows more tests before it scrolls.
  useEffect(() => {
    const fit = () => {
      const top = gridBox.current?.getBoundingClientRect().top;
      if (top == null) return;
      setGridHeight(Math.max(420, Math.floor(window.innerHeight - top - 16)));
    };
    fit();
    window.addEventListener('resize', fit);
    // On a surface the grid can start in a hidden tab: fit again when it is shown.
    const box = gridBox.current;
    const shown = box && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(fit) : null;
    if (box && shown) shown.observe(box);
    return () => {
      window.removeEventListener('resize', fit);
      shown?.disconnect();
    };
  }, [error]);
  const [search, setSearch] = useState('');
  // The test whose working is open under it, by its row key.
  const [openKey, setOpenKey] = useState<string | null>(null);
  // A grouped rule lists its groups when one breaches or warns; a click on its arrow flips that.
  const [ruleToggles, setRuleToggles] = useState<Map<string, boolean>>(() => new Map());
  // A column filter is on: every grouped rule lists its groups, so a matching group is not hidden.
  const [columnFiltered, setColumnFiltered] = useState(false);
  const [orphans, setOrphans] = useState<Set<string>>(() => new Set());
  const filtering = columnFiltered || search.trim() !== '';
  const actions = useRef<WorkingActions | null>(null);
  actions.current = {
    close: () => setOpenKey(null),
    busy,
    groupsOf: (row) => [...new Set((results || [])
      .filter((item) => item.ruleId === row.ruleId && item.anchorEntityId === row.entityId && item.groupByValue)
      .map((item) => item.groupByValue as string))],
    onSaveGroupLimit,
    onDeleteLimit,
    onRecalculate,
    isOpen: (key) => filtering || ruleOpen(key),
    filtering,
    toggleRule: (key) => {
      const open = ruleOpen(key);
      setRuleToggles((current) => new Map(current).set(key, !open));
      if (openKey && lineByKey.get(openKey)?.parentKey === key) setOpenKey(null);
    },
    orphans,
  };
  const context = useMemo(() => ({ get: () => actions.current as WorkingActions }), []);

  // "Show in grid" from the assistant: scroll to the test and flash it.
  const gridApi = useRef<GridApi<GridRow> | null>(null);
  const allRows = useMemo(() => (board && results ? testRows(board, results, mode) : []), [board, results, mode]);
  const rows = useMemo(() => capGroupRows(allRows, limitGroups ? GROUP_CAP : null), [allRows, limitGroups]);
  const hasGroupedRows = useMemo(() => allRows.some((row) => row.expanded), [allRows]);
  // A rule scored for several groups is one line with its groups under it.
  const lines = useMemo(() => testLines(rows), [rows]);
  const lineByKey = useMemo(() => new Map(lines.map((line) => [line.key, line])), [lines]);
  const lineList = useRef<GridRow[]>([]);
  lineList.current = lines;
  const ruleOpen = (key: string) => {
    const toggled = ruleToggles.get(key);
    if (toggled != null) return toggled;
    const rollup = lineByKey.get(key)?.rollup;
    return !!rollup && rollup.hardBreaches + rollup.warnings > 0;
  };
  // The open line's working sits right under it, in the same entity; a closed rule's groups are left out.
  const gridRows = useMemo<GridRow[]>(() => {
    const out: GridRow[] = [];
    for (const line of lines) {
      if (line.tier === 'group' && line.parentKey && !filtering && !ruleOpen(line.parentKey)) continue;
      out.push(line);
      if (line.key === openKey) out.push({ ...line, key: line.key + WORKING, working: true });
    }
    return out;
    // ruleOpen reads ruleToggles and lineByKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, lineByKey, ruleToggles, filtering, openKey]);

  useShowRow((key) => {
    const api = gridApi.current;
    if (!api) return;
    const reveal = () => {
      const node = api.getRowNode(key);
      if (!node) return false;
      api.ensureNodeVisible(node, 'middle');
      api.flashCells({ rowNodes: [node] });
      return true;
    };
    if (reveal()) return;
    // A group under a closed rule: open the rule, then show the group.
    const parent = lineByKey.get(key)?.parentKey;
    if (!parent) return;
    setRuleToggles((current) => new Map(current).set(parent, true));
    window.setTimeout(reveal, 60);
  });

  // Sorting a column sorts rules among rules and groups among their rule's groups: each group
  // line, and each open working row, stays under the line it belongs to.
  const keepUnderRule = useCallback((params: PostSortRowsParams<GridRow>) => {
    const nodes = params.nodes;
    const present = new Set(nodes.map((node) => node.data?.key).filter(Boolean) as string[]);
    const under = new Map<string, IRowNode<GridRow>[]>();
    const top: IRowNode<GridRow>[] = [];
    for (const node of nodes) {
      const data = node.data;
      const owner = data?.working ? data.key.slice(0, -WORKING.length) : data?.parentKey || null;
      if (owner && present.has(owner)) {
        const list = under.get(owner) || [];
        if (data?.working) list.unshift(node); else list.push(node);
        under.set(owner, list);
      } else top.push(node);
    }
    if (!under.size) return;
    const ordered: IRowNode<GridRow>[] = [];
    const emit = (node: IRowNode<GridRow>) => {
      ordered.push(node);
      for (const child of under.get(node.data?.key || '') || []) emit(child);
    };
    top.forEach(emit);
    nodes.splice(0, nodes.length, ...ordered);
  }, []);

  // Group lines whose rule line a filter has hidden name their rule.
  const findOrphans = useCallback((api: GridApi<GridRow>) => {
    const shown = new Set<string>();
    api.forEachNodeAfterFilter((node) => { if (node.data) shown.add(node.data.key); });
    const next = new Set<string>();
    api.forEachNodeAfterFilter((node) => {
      const data = node.data;
      if (data?.tier === 'group' && data.parentKey && !shown.has(data.parentKey)) next.add(data.key);
    });
    setOrphans((current) => (current.size === next.size && [...next].every((key) => current.has(key)) ? current : next));
  }, []);
  useEffect(() => {
    gridApi.current?.refreshCells({ columns: ['rule', 'group'], force: true });
  }, [orphans, ruleToggles, filtering]);
  const isOpen = (row: TestRow | undefined) => !!row && row.key === openKey;
  const toggle = (row: GridRow | undefined) => {
    if (!row || row.working) return;
    setOpenKey((current) => (current === row.key ? null : row.key));
  };

  // A group row counts its entity's tests; the open working row is not a test.
  const groupRowParams = useMemo(() => {
    const tests = new Map<string, number>();
    for (const row of rows) tests.set(row.entityName, (tests.get(row.entityName) || 0) + 1);
    return {
      suppressCount: true,
      innerRenderer: (params: { value?: string }) => {
        const count = params.value != null ? tests.get(params.value) : undefined;
        return `${params.value ?? ''}${count != null ? ` (${count})` : ''}`;
      },
    };
  }, [rows]);

  const counts = useMemo(() => ({
    entities: new Set(rows.map((row) => row.entityId)).size,
    hard: rows.filter((row) => row.status === 'HARD_BREACH').length,
    soft: rows.filter((row) => row.status === 'SOFT_BREACH').length,
  }), [rows]);

  const columns = useMemo<ColDef<GridRow>[]>(() => {
    const save = (row: TestRow | undefined, side: 'soft' | 'hard', typed: unknown) => {
      const value = parseLimit(typed);
      if (!row || value === undefined || value === row[side]) return false;
      onSaveTarget(row, { [side]: value });
      return false;
    };
    const cols: ColDef<GridRow>[] = [
    { colId: 'entity', field: 'entityName', headerName: 'Entity', rowGroup: true, hide: true },
    {
      colId: 'rule',
      headerName: 'Rule',
      minWidth: 220,
      flex: 1,
      // The row is as tall as the rule's name and binding group need at this width.
      autoHeight: true,
      valueGetter: (params) => params.data?.ruleName || '',
      cellClass: 'ctst-mid',
      cellRenderer: (params: { data?: GridRow; context?: { get: () => WorkingActions } }) => {
        const row = params.data;
        if (!row) return null;
        const actions = params.context?.get();
        if (row.tier === 'group') {
          // A group line sits under its rule; it names the rule only when a filter has hidden the rule line.
          return (
            <div className="ctst-rule" title={row.ruleName}>
              {actions?.orphans.has(row.key) && <small>{row.ruleName}</small>}
            </div>
          );
        }
        // Every rule name starts at the same edge; a grouped rule's open arrow sits in the Group column.
        return (
          <div className="ctst-rule">
            <span className="ctst-rulehead">
              <b>{row.ruleName}</b>
              {(row.group == null || row.tier === 'rule') && <InChatTag rowKey={row.key} />}
              <Link
                className="ctst-rulelink"
                href={ruleHref(row)}
                title={`Open the definition of ${row.ruleName}`}
                onClick={(event) => event.stopPropagation()}
              >
                Edit ↗
              </Link>
            </span>
          </div>
        );
      },
    },
    {
      colId: 'group',
      headerName: 'Group',
      minWidth: 150,
      flex: 1,
      // A rule line's summary wraps on a narrow screen, and the row grows to hold it.
      autoHeight: true,
      // A rule line filters and searches on the names of its groups, so a group that matches keeps its rule.
      valueGetter: (params) => {
        const row = params.data as GridRow | undefined;
        if (!row) return '';
        if (row.tier === 'rule') return ruleGroupsText(row, lineList.current);
        if (row.group == null) return '';
        return row.limitMode === 'RANK' && row.rank != null ? `${row.rank} - ${groupName(row.group)}` : groupName(row.group);
      },
      cellClass: 'ctst-mid',
      cellRenderer: (params: { data?: GridRow; context?: { get: () => WorkingActions } }) => {
        const row = params.data;
        if (!row) return null;
        if (row.tier === 'rule') {
          const actions = params.context?.get();
          const open = !!actions?.isOpen(row.key);
          const sum = row.rollup;
          return (
            <span className="ctst-grouphead">
              <button
                type="button"
                className="ctst-caret"
                aria-expanded={open}
                disabled={actions?.filtering}
                aria-label={`${open ? 'Hide' : 'Show'} the groups of ${row.ruleName}`}
                title={open ? 'Hide the groups' : 'Show the groups'}
                onClick={(event) => { event.stopPropagation(); actions?.toggleRule(row.key); }}
              >
                {open ? '▾' : '▸'}
              </button>
              {sum && (
                <span className="ctst-groupsum">
                  <span>{sum.shown < sum.groups ? `Top ${sum.shown} of ${sum.groups} groups` : `${sum.groups} groups`}</span>
                  {sum.hardBreaches > 0 && <span className="ctst-sumbad">{sum.hardBreaches} breach{sum.hardBreaches === 1 ? '' : 'es'}</span>}
                  {sum.warnings > 0 && <span className="ctst-sumwarn">{sum.warnings} warning{sum.warnings === 1 ? '' : 's'}</span>}
                  {sum.tightestGroup && <span>Tightest: {groupName(sum.tightestGroup)}</span>}
                </span>
              )}
            </span>
          );
        }
        if (row.group == null) return null;
        const label = row.limitMode === 'RANK' && row.rank != null ? `${row.rank} - ${groupName(row.group)}` : groupName(row.group);
        // A group of a grouped rule hangs off the rule's arrow on a tree line.
        return (
          <span className={row.tier === 'group' ? 'ctst-group ctst-branch' : 'ctst-group'}>
            <span>{label}</span>
            <InChatTag rowKey={row.key} />
          </span>
        );
      },
    },
    { colId: 'numerator', headerName: 'Numerator', width: 104, type: 'numericColumn', valueGetter: (params) => params.data?.numerator ?? null, valueFormatter: (params: any) => amount(params.value) },
    { colId: 'denominator', headerName: 'Denominator', width: 122, type: 'numericColumn', valueGetter: (params) => params.data?.denominator ?? null, valueFormatter: (params: any) => amount(params.value) },
    {
      colId: 'test',
      headerName: 'Test',
      width: 80,
      editable: (params) => !!params.data && !busy && (params.data as GridRow).tier !== 'group',
      cellClass: (params) => ((params.data as GridRow | undefined)?.tier === 'group' ? 'ctst-inherit' : 'ctst-edit'),
      cellEditor: 'agSelectCellEditor',
      cellEditorParams: { values: ['Max', 'Min'] },
      valueGetter: (params) => (params.data ? (params.data.direction === 'MIN' ? 'Min' : 'Max') : ''),
      valueSetter: (params) => {
        const row = params.data as TestRow | undefined;
        const direction = params.newValue === 'Min' ? 'MIN' : 'MAX';
        if (row && direction !== row.direction) onSaveTarget(row, { direction });
        return false;
      },
      headerTooltip: 'Max: the result must stay at or under the limit. Min: at or over it. Choose to change it.',
    },
    {
      colId: 'soft',
      headerName: 'Warning',
      width: 100,
      type: 'numericColumn',
      editable: (params) => !!params.data && !busy && params.data.limitMode === 'UNIFORM' && (params.data as GridRow).tier !== 'group',
      cellClass: limitCellClass,
      valueGetter: (params) => limitValue(params.data as GridRow | undefined, 'soft'),
      // Saved as typed; the grid redraws from the reloaded targets.
      valueSetter: (params) => save(params.data, 'soft', params.newValue),
      cellRenderer: (params: { data?: GridRow }) => <LimitCell row={params.data} side="soft" />,
    },
    {
      colId: 'hard',
      headerName: 'Limit',
      width: 108,
      type: 'numericColumn',
      editable: (params) => !!params.data && !busy && params.data.limitMode === 'UNIFORM' && (params.data as GridRow).tier !== 'group',
      cellClass: limitCellClass,
      valueGetter: (params) => limitValue(params.data as GridRow | undefined, 'hard'),
      valueSetter: (params) => save(params.data, 'hard', params.newValue),
      cellRenderer: (params: { data?: GridRow }) => <LimitCell row={params.data} side="hard" />,
    },
    {
      colId: 'result',
      headerName: 'Result',
      width: 92,
      type: 'numericColumn',
      valueGetter: (params) => params.data?.value ?? null,
      valueFormatter: (params: any) => formatValue(params.value, params.data?.resultUnit),
      cellClass: 'ctst-strong',
    },
    {
      colId: 'capacity',
      headerName: 'Capacity',
      width: 100,
      type: 'numericColumn',
      valueGetter: (params) => params.data?.capacity ?? null,
      valueFormatter: (params: any) => {
        const row: TestRow | undefined = params.data;
        if (!row || params.value == null) return '—';
        return row.denominator != null ? amount(params.value) : formatValue(params.value, row.resultUnit);
      },
    },
    {
      colId: 'status',
      headerName: 'Status',
      width: 142,
      valueGetter: (params) => (params.data ? testStatusLabel(params.data) : ''),
      cellRenderer: (params: { data?: TestRow }) => (
        params.data ? <span className={`da-st ${params.data.status === 'NOT_USED' ? 'na' : statusTone(params.data.status)}`}>{testStatusLabel(params.data)}</span> : null
      ),
    },
    {
      colId: 'applies',
      headerName: 'Applies',
      width: 84,
      valueGetter: (params) => (params.data ? (params.data.applied ? 'Yes' : 'No') : ''),
      cellRenderer: (params: { data?: GridRow }) => {
        const row = params.data;
        // A group is scored while its rule applies; the rule line holds the box.
        if (!row || row.tier === 'group') return null;
        return (
          <input
            type="checkbox"
            aria-label={`${row.entityName} uses ${row.ruleName}`}
            checked={row.applied}
            disabled={busy}
            onChange={(event) => onSaveTarget(row, { applies: event.target.checked })}
          />
        );
      },
    },
    ];
    // The grid's default minimum is wider than these columns; each keeps its own width. The filter row
    // and a click on the header still filter and sort, so the header menu button is left off.
    return cols.map((col) => ({ ...col, suppressHeaderMenuButton: true, ...(col.width ? { minWidth: col.width } : {}) }));
  }, [busy, onSaveTarget]);

  const rightClick = (event: CellContextMenuEvent<GridRow>) => {
    const row = event.data as GridRow | undefined;
    if (!row || row.working) return;
    (event.event as MouseEvent | undefined)?.preventDefault();
    setOpenKey(row.key);
  };

  if (error) return <div className="xp-error">{error}</div>;

  return (
    <section className="da-sec">
      <div className="da-sechead">
        <div>
          <h2>Results</h2>
          <p>Each entity&apos;s rules with the numerator, denominator, limits, result and capacity. A rule measured by group shows once, read from its tightest group, with its groups under it (open on their own when one breaches or warns; the arrow shows or hides them); a rule that sets limits by rank also shows each group&apos;s rank. Edit Test, Warning or Limit in the grid for a rule with one limit; a rule that sets limits by group or by rank is edited under the row. Select a test, or right-click any value, to open it under the row: its limits, Recalculate, and what makes up the result. Edit ↗ opens the rule&apos;s definition.</p>
        </div>
      </div>
      {notice && <p className="da-note">{notice}</p>}
      <div className="cp-toolbar">
        <div className="cp-seg" role="group" aria-label="Rules shown">
          <button type="button" className={mode === 'active' ? 'on' : ''} aria-pressed={mode === 'active'} onClick={() => { setMode('active'); setOpenKey(null); }}>Active rules</button>
          <button type="button" className={mode === 'all' ? 'on' : ''} aria-pressed={mode === 'all'} onClick={() => { setMode('all'); setOpenKey(null); }}>All rules</button>
        </div>
        {hasGroupedRows && (
          <div className="cp-seg" role="group" aria-label="Groups shown">
            <button type="button" className={limitGroups ? 'on' : ''} aria-pressed={limitGroups} onClick={() => { setLimitGroups(true); setOpenKey(null); }}>Top {GROUP_CAP}</button>
            <button type="button" className={!limitGroups ? 'on' : ''} aria-pressed={!limitGroups} onClick={() => { setLimitGroups(false); setOpenKey(null); }}>All</button>
          </div>
        )}
        <input className="text-input ctst-search" type="search" placeholder="Search entities and rules" aria-label="Search tests" value={search} onChange={(event) => { setSearch(event.target.value); setOpenKey(null); }} />
        <span className="ctst-count">
          {loading || !board || !results ? 'Loading…' : <>{counts.entities} entit{counts.entities === 1 ? 'y' : 'ies'} · {rows.length} test{rows.length === 1 ? '' : 's'}
          {counts.hard ? ` · ${counts.hard} breach${counts.hard === 1 ? '' : 'es'}` : ''}
          {counts.soft ? ` · ${counts.soft} warning${counts.soft === 1 ? '' : 's'}` : ''}</>}
        </span>
      </div>
      <div ref={gridBox}>
      <AppGrid
        className="ctst-grid"
        rows={gridRows}
        columns={columns}
        getRowId={(row) => row.key}
        loading={loading || !board || !results}
        autoHeight={false}
        height={gridHeight}
        rowGroupPanelShow="never"
        groupDefaultExpanded={-1}
        groupMaintainOrder
        groupDisplayType="groupRows"
        groupRowRendererParams={groupRowParams}
        quickFilterText={search}
        singleClickEdit
        suppressContextMenu
        onCellContextMenu={rightClick}
        onGridReady={(api) => { gridApi.current = api; }}
        onFilterChanged={(event) => setColumnFiltered(event.api.isColumnFilterPresent())}
        postSortRows={keepUnderRule}
        onModelUpdated={findOrphans}
        onRowClicked={toggle}
        context={context}
        layoutKey={openKey || 'closed'}
        isFullWidthRow={(params) => !!(params.rowNode.data as GridRow | undefined)?.working}
        fullWidthCellRenderer={TestWorkingRow}
        embedFullWidthRows={false}
        getRowHeight={(params) => ((params.data as GridRow | undefined)?.working ? 420 : undefined)}
        getRowClass={(params) => {
          const row = params.data as GridRow | undefined;
          const tier = row?.tier === 'rule' ? 'ctst-rulerow' : row?.tier === 'group' ? 'ctst-grouprow' : '';
          return [tier, isOpen(row) ? 'ctst-open' : ''].filter(Boolean).join(' ') || undefined;
        }}
        onSortChanged={() => setOpenKey(null)}
        emptyMessage={mode === 'active' ? 'No entity of this type is scored for a rule. Show all rules to set a limit.' : 'No entity of this type has a limit or a result.'}
      />
      </div>
    </section>
  );
}
