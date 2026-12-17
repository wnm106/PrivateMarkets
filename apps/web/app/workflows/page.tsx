'use client';

import type { ICellRendererParams, RowClassParams } from 'ag-grid-community';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Derived, type Derivation, type DerivationRow } from '@/components/detail/DerivedValue';
import { AppGrid, type ColDef, type GridApi } from '@/components/grid/AppGrid';
import { NotificationSettings } from '@/components/workflows/NotificationSettings';
import { RunForms, type FormView } from '@/components/workflows/RunForms';
import { StartRunDialog } from '@/components/workflows/StartRunDialog';
import { duration, freeCode, readExport } from '@/lib/workflow-versions';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { usePublishTabs, usePublishViewContext } from '@/lib/view-context';
import {
  CANCEL_RUN,
  KIND_STYLE,
  SAVE_WORKFLOW,
  WORKFLOW_HUB_QUERY,
  assigneeText,
  dueText,
  statusOf,
  when,
  type MutationErrors,
  type ReviewView,
  type RunSummary,
  type WorkflowSummary,
  type WorkflowTemplateOption,
} from '@/lib/workflows';
import {
  WORKFLOW_HUB_TABS,
  WORKFLOW_HUB_TAB_INFO,
  hubFigures,
  runSeconds,
  stepMix,
  workflowHubTabs,
  workflowState,
  type WorkflowHubData,
  type WorkflowHubTab,
} from '@/lib/workflow-hub-tabs';
import { useVisiblePolling } from '@/lib/use-visible-polling';

/** Run status buckets for the Runs tab's filter. */
const RUN_FILTERS = [
  { key: 'all', label: 'All', match: () => true },
  { key: 'active', label: 'Running', match: (run: RunSummary) => run.status === 'QUEUED' || run.status === 'RUNNING' },
  { key: 'waiting', label: 'Waiting', match: (run: RunSummary) => run.status === 'WAITING' },
  { key: 'failed', label: 'Failed', match: (run: RunSummary) => run.status === 'FAILED' },
  { key: 'done', label: 'Finished', match: (run: RunSummary) => run.status === 'SUCCEEDED' || run.status === 'CANCELLED' || run.status === 'SKIPPED' },
] as const;
type RunFilter = (typeof RUN_FILTERS)[number]['key'];

function isTab(value: string | null): value is WorkflowHubTab {
  return Boolean(value) && (WORKFLOW_HUB_TABS as readonly string[]).includes(value as string);
}

/** Sorts on the timestamp, shows it as a date and time, and searches what is shown. */
function dateColumn<T>(colId: string, headerName: string, read: (row: T) => string | null | undefined, extra: Partial<ColDef<T>> = {}): ColDef<T> {
  return {
    colId,
    headerName,
    minWidth: 160,
    flex: 1,
    filter: 'agDateColumnFilter',
    valueGetter: (params) => {
      const value = params.data ? read(params.data) : null;
      return value ? new Date(value) : null;
    },
    valueFormatter: (params) => (params.value ? when((params.value as Date).toISOString()) : '—'),
    getQuickFilterText: (params) => (params.value ? when((params.value as Date).toISOString()) : ''),
    ...extra,
  };
}

function RunStatus({ status }: { status: string }) {
  const tone = statusOf(status);
  return <span className="wf-status" style={{ color: tone.color, background: tone.tint }}>{tone.label}</span>;
}

// How each count on the page is worked out, and the records behind it, for right-click.
const LISTED = 25;
const reviewRow = (review: ReviewView): DerivationRow => ({ label: review.title, sub: review.workflowName || undefined, value: review.canReview ? 'Yours' : 'Someone else' });
const formRow = (form: FormView): DerivationRow => ({ label: form.title, sub: form.workflowName || undefined, value: 'Form' });
const runRow = (run: RunSummary): DerivationRow => ({ label: run.workflowName || 'Workflow', sub: when(run.startedAt || run.createdAt), value: statusOf(run.status).label });
const workflowRow = (workflow: WorkflowSummary): DerivationRow => ({ label: workflow.name, sub: workflow.code, value: workflowState(workflow).label });

function counted(title: string, value: string | number, formula: string, rows: DerivationRow[]): Derivation {
  return { title, value: String(value), formula, rows: rows.slice(0, LISTED), more: Math.max(0, rows.length - LISTED) || undefined };
}

export default function WorkflowsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const [hub, setHub] = useState<WorkflowHubData | null>(null);
  const [forms, setForms] = useState<FormView[] | null>(null);
  const [message, setMessage] = useState('');
  const [starting, setStarting] = useState<WorkflowSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setOpenTab] = useState<WorkflowHubTab>('inbox');
  const [everyone, setEveryone] = useState(false);
  const [runFilter, setRunFilter] = useState<RunFilter>('all');
  const [runSearch, setRunSearch] = useState('');
  const [workflowSearch, setWorkflowSearch] = useState('');
  const [shownRuns, setShownRuns] = useState<number | null>(null);
  const [shownWorkflows, setShownWorkflows] = useState<number | null>(null);
  // The runs grid takes the rest of the window below its search bar.
  const runsGridBox = useRef<HTMLDivElement | null>(null);
  const [runsGridHeight, setRunsGridHeight] = useState(600);
  useEffect(() => {
    if (tab !== 'runs') return;
    const fit = () => {
      const box = runsGridBox.current;
      if (!box) return;
      const top = box.getBoundingClientRect().top;
      setRunsGridHeight(Math.max(360, Math.floor(window.innerHeight - top - 16)));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [tab, message]);

  // The open tab is in the URL (?tab=runs), so a link, a reload and the back button return to it.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get('tab');
    if (isTab(asked)) setOpenTab(asked);
  }, []);
  const setTab = useCallback((next: WorkflowHubTab) => {
    setOpenTab(next);
    const params = new URLSearchParams(window.location.search);
    if (next === 'inbox') params.delete('tab'); else params.set('tab', next);
    const text = params.toString();
    window.history.replaceState(window.history.state, '', text ? `${pathname}?${text}` : pathname);
  }, [pathname]);

  const load = useCallback(async () => {
    const result = await graphqlQuery<WorkflowHubData>(WORKFLOW_HUB_QUERY, {}, 'network-only');
    if (result.aborted) return;
    if (result.error) setMessage(result.error.message);
    else if (result.data) {
      setHub(result.data);
      setMessage('');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep the lists moving while a run is in flight.
  const active = Boolean(hub?.workflowRuns.some((run) => run.status === 'QUEUED' || run.status === 'RUNNING'));
  useVisiblePolling(load, 5000, active);

  const figures = hub ? hubFigures(hub, forms) : null;
  usePublishViewContext({ activity: 'viewing', kind: 'workflows', label: 'Workflows', summary: figures ? `${figures.reviewsForYou + figures.formsForYou} waiting for you · ${figures.running} running · ${figures.published} of ${figures.workflows} workflows published` : 'Workflows' });
  usePublishTabs(workflowHubTabs(hub, forms));

  const saveNew = async (input: Record<string, unknown>, fallback: string) => {
    setBusy(true);
    const { data, error } = await graphqlMutation<{ saveWorkflow: { workflow: { id: string } | null; errors: MutationErrors } }>(SAVE_WORKFLOW, { input });
    setBusy(false);
    const problem = error?.message || data?.saveWorkflow.errors[0]?.message;
    if (problem || !data?.saveWorkflow.workflow) {
      setMessage(problem || fallback);
      return;
    }
    router.push(`/workflows/${data.saveWorkflow.workflow.id}`);
  };

  // Stops a queued, running or waiting run from the list; changes already applied stay.
  const cancelRun = useCallback(async (run: RunSummary) => {
    if (!window.confirm('Cancel this run? Changes already applied stay. Nothing further will run.')) return;
    const { data, error } = await graphqlMutation<{ cancelWorkflowRun: { run: { id: string } | null; errors: MutationErrors } }>(CANCEL_RUN, { id: run.id });
    const problem = error?.message || data?.cancelWorkflowRun.errors[0]?.message;
    if (problem) setMessage(problem);
    else await load();
  }, [load]);

  const createFrom = (template: WorkflowTemplateOption) => {
    const blank = template.code === 'BLANK';
    const base = blank ? 'NEW_WORKFLOW' : template.code;
    const code = freeCode(base, new Set((hub?.workflows || []).map((workflow) => workflow.code)));
    void saveNew(
      { name: blank ? 'New workflow' : template.name, code, description: blank ? null : template.description, graph: template.graph, changeNote: `Started from the ${template.name} template` },
      'The workflow could not be created.',
    );
  };

  // A workflow exported from another environment becomes a new workflow here, unpublished.
  const importFile = (text: string) => {
    const read = readExport(text);
    if (!read.ok) {
      setMessage(read.message);
      return;
    }
    const code = freeCode(read.value.code, new Set((hub?.workflows || []).map((workflow) => workflow.code)));
    void saveNew(
      {
        name: read.value.name,
        code,
        description: read.value.description,
        graph: read.value.graph,
        changeNote: `Imported from a file${read.value.exportedFromVersion ? ` (version ${read.value.exportedFromVersion} there)` : ''}`,
      },
      'The workflow could not be imported.',
    );
  };

  // Yours to decide come first; the server already orders by due date within each group.
  const reviews = useMemo(() => {
    const all = hub?.workflowReviews || [];
    const yours = all.filter((review) => review.canReview);
    return everyone ? [...yours, ...all.filter((review) => !review.canReview)] : yours;
  }, [hub, everyone]);
  const othersCount = (hub?.workflowReviews.length || 0) - (figures?.reviewsForYou || 0);

  const runs = useMemo(() => {
    const match = RUN_FILTERS.find((entry) => entry.key === runFilter)?.match || (() => true);
    return (hub?.workflowRuns || []).filter(match);
  }, [hub, runFilter]);
  const runCounts = useMemo(() => {
    const counts = {} as Record<RunFilter, number>;
    for (const entry of RUN_FILTERS) counts[entry.key] = (hub?.workflowRuns || []).filter(entry.match).length;
    return counts;
  }, [hub]);

  const reviewColumns = useMemo<ColDef<ReviewView>[]>(() => [
    {
      colId: 'title',
      headerName: 'Review',
      minWidth: 260,
      flex: 2,
      valueGetter: (params) => params.data?.title || '',
      cellRenderer: (params: ICellRendererParams<ReviewView>) => params.data ? (
        <Link href={`/workflows/runs/${params.data.runId}`} className="wf-name">{params.data.title}</Link>
      ) : null,
    },
    { colId: 'workflow', headerName: 'Workflow', minWidth: 160, flex: 1, valueGetter: (params) => params.data?.workflowName || '' },
    { colId: 'changes', headerName: 'Changes', width: 100, minWidth: 100, maxWidth: 120, type: 'numericColumn', filter: 'agNumberColumnFilter', valueGetter: (params) => params.data?.itemCount ?? null,
      cellRenderer: (params: ICellRendererParams<ReviewView>) => params.data ? (
        <Derived name="Changes" how={() => counted('Changes in this review', params.data!.itemCount, 'The changes the agent proposed in this review. Each is approved or rejected on its own; nothing is applied until a person approves it.', [])}>
          {params.data.itemCount}
        </Derived>
      ) : null },
    { colId: 'for', headerName: 'For', minWidth: 140, flex: 1, valueGetter: (params) => params.data ? (params.data.assignedToMe ? 'You' : assigneeText(params.data.assignees)) : '' },
    {
      colId: 'due',
      headerName: 'Due',
      minWidth: 130,
      flex: 1,
      valueGetter: (params) => params.data?.dueAt || null,
      valueFormatter: (params) => (params.data ? dueText(params.data.dueAt) || '—' : ''),
      getQuickFilterText: (params) => (params.data ? dueText(params.data.dueAt) || '' : ''),
      cellClassRules: { 'wf-overdue': (params) => Boolean(params.data?.overdue) },
    },
    dateColumn<ReviewView>('asked', 'Asked', (row) => row.createdAt),
    {
      colId: 'open',
      headerName: '',
      width: 100,
      minWidth: 100,
      pinned: 'right',
      sortable: false,
      filter: false,
      floatingFilter: false,
      cellRenderer: (params: ICellRendererParams<ReviewView>) => params.data ? (
        <Link
          href={`/workflows/runs/${params.data.runId}`}
          className={`btn btn-sm${params.data.canReview ? ' btn-primary' : ''}`}
          title={!params.data.canReview && params.data.blocker ? params.data.blocker : undefined}
        >
          {params.data.canReview ? 'Review' : 'View'}
        </Link>
      ) : null,
    },
  ], []);

  const runColumns = useMemo<ColDef<RunSummary>[]>(() => [
    {
      colId: 'workflow',
      headerName: 'Workflow',
      minWidth: 200,
      flex: 2,
      valueGetter: (params) => params.data?.workflowName || '',
      cellRenderer: (params: ICellRendererParams<RunSummary>) => params.data ? (
        <Link href={`/workflows/runs/${params.data.id}`} className="wf-name">{params.data.workflowName || 'Workflow'}</Link>
      ) : null,
    },
    { colId: 'version', headerName: 'Version', width: 90, minWidth: 90, maxWidth: 100, valueGetter: (params) => (params.data ? `v${params.data.version}` : '') },
    {
      colId: 'status',
      headerName: 'Status',
      width: 160,
      minWidth: 150,
      valueGetter: (params) => (params.data ? statusOf(params.data.status).label : ''),
      cellRenderer: (params: ICellRendererParams<RunSummary>) => (params.data ? <RunStatus status={params.data.status} /> : null),
    },
    { colId: 'step', headerName: 'Step', minWidth: 130, flex: 1, valueGetter: (params) => params.data?.currentNode || '', valueFormatter: (params) => params.value || '—' },
    { colId: 'reviews', headerName: 'Reviews', headerTooltip: 'Open reviews', width: 100, minWidth: 100, maxWidth: 120, type: 'numericColumn', filter: 'agNumberColumnFilter', valueGetter: (params) => params.data?.openReviews ?? 0,
      cellRenderer: (params: ICellRendererParams<RunSummary>) => {
        const run = params.data;
        if (!run) return null;
        if (!run.openReviews) return '—';
        const rows = ((params.context?.hub as WorkflowHubData | null)?.workflowReviews || []).filter((review) => review.runId === run.id).map(reviewRow);
        return (
          <Derived name="Open reviews" how={() => counted('Open reviews on this run', run.openReviews, 'Reviews on this run still waiting for a decision. The run waits at that step until each is decided.', rows)}>
            {run.openReviews}
          </Derived>
        );
      } },
    dateColumn<RunSummary>('started', 'Started', (row) => row.startedAt || row.createdAt, { sort: 'desc' }),
    {
      colId: 'duration',
      headerName: 'Duration',
      width: 110,
      minWidth: 110,
      maxWidth: 130,
      type: 'numericColumn',
      filter: 'agNumberColumnFilter',
      valueGetter: (params) => (params.data ? runSeconds(params.data) : null),
      valueFormatter: (params) => duration(params.value as number | null),
      cellRenderer: (params: ICellRendererParams<RunSummary>) => {
        const run = params.data;
        if (!run) return null;
        const shown = duration(params.value as number | null);
        return (
          <Derived
            name="Duration"
            how={() => counted('Run duration', shown, run.finishedAt ? 'From when the run started to when it finished.' : 'From when the run started to now; the run has not finished.', [
              { label: 'Started', value: when(run.startedAt || run.createdAt) },
              { label: 'Finished', value: run.finishedAt ? when(run.finishedAt) : 'Not yet' },
            ])}
          >
            {shown}
          </Derived>
        );
      },
    },
    {
      colId: 'error',
      headerName: 'Error',
      minWidth: 160,
      flex: 1.5,
      valueGetter: (params) => params.data?.errorMessage || '',
      wrapText: true,
      autoHeight: true,
      cellClass: 'wf-error',
    },
    {
      colId: 'cancel',
      headerName: '',
      width: 100,
      minWidth: 100,
      pinned: 'right',
      sortable: false,
      filter: false,
      floatingFilter: false,
      cellRenderer: (params: ICellRendererParams<RunSummary>) => {
        const run = params.data;
        if (!run || !['QUEUED', 'RUNNING', 'WAITING'].includes(run.status)) return null;
        return (
          <button
            type="button"
            className="btn btn-sm"
            aria-label={`Cancel the ${run.workflowName || 'workflow'} run`}
            onClick={(event) => {
              event.stopPropagation();
              cancelRun(run);
            }}
          >
            Cancel
          </button>
        );
      },
    },
  ], [cancelRun]);

  const workflowColumns = useMemo<ColDef<WorkflowSummary>[]>(() => [
    {
      colId: 'name',
      headerName: 'Workflow',
      minWidth: 240,
      flex: 2,
      sort: 'asc',
      valueGetter: (params) => params.data?.name || '',
      comparator: (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }),
      tooltipValueGetter: (params) => params.data?.description || undefined,
      cellRenderer: (params: ICellRendererParams<WorkflowSummary>) => params.data ? (
        <Link href={`/workflows/${params.data.id}`} className="wf-name">{params.data.name}</Link>
      ) : null,
    },
    { colId: 'code', headerName: 'Code', minWidth: 210, flex: 1, cellClass: 'mono', valueGetter: (params) => params.data?.code || '' },
    // Hidden, so a search finds a workflow by what it does without the text on every row.
    { colId: 'description', headerName: 'Description', hide: true, valueGetter: (params) => params.data?.description || '' },
    {
      colId: 'status',
      headerName: 'Status',
      width: 170,
      minWidth: 150,
      valueGetter: (params) => (params.data ? workflowState(params.data).label : ''),
      cellRenderer: (params: ICellRendererParams<WorkflowSummary>) => {
        if (!params.data) return null;
        const state = workflowState(params.data);
        return <span className={`da-st ${state.tone}`}>{state.label}</span>;
      },
    },
    { colId: 'scope', headerName: 'Scope', width: 110, minWidth: 110, maxWidth: 130, valueGetter: (params) => (params.data ? (params.data.clientId ? 'This client' : 'Shared') : '') },
    { colId: 'runs', headerName: 'Runs', width: 90, minWidth: 90, maxWidth: 110, type: 'numericColumn', filter: 'agNumberColumnFilter', valueGetter: (params) => params.data?.runCount ?? 0,
      cellRenderer: (params: ICellRendererParams<WorkflowSummary>) => {
        const workflow = params.data;
        if (!workflow) return null;
        const rows = ((params.context?.hub as WorkflowHubData | null)?.workflowRuns || []).filter((run) => run.workflowId === workflow.id).map(runRow);
        return (
          <Derived name="Runs" how={() => counted('Runs of this workflow', workflow.runCount, 'Every run of this workflow, of any version and status. The newest are listed.', rows)}>
            {workflow.runCount}
          </Derived>
        );
      } },
    dateColumn<WorkflowSummary>('lastRun', 'Last run', (row) => row.lastRunAt),
    {
      colId: 'actions',
      headerName: '',
      width: 172,
      minWidth: 172,
      pinned: 'right',
      sortable: false,
      filter: false,
      floatingFilter: false,
      cellRenderer: (params: ICellRendererParams<WorkflowSummary>) => {
        const row = params.data;
        if (!row) return null;
        return (
          <span className="wf-actions">
            <Link href={`/workflows/${row.id}`} className="btn btn-sm">{row.canManage ? 'Edit' : 'View'}</Link>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!row.publishedVersion}
              title={row.publishedVersion ? undefined : 'Publish a version first'}
              onClick={(event) => {
                event.stopPropagation();
                params.context?.start(row);
              }}
            >
              Start run
            </button>
          </span>
        );
      },
    },
  ], []);

  const yourItems = useMemo(() => [
    ...(hub?.workflowReviews || []).filter((review) => review.canReview).map(reviewRow),
    ...(forms || []).filter((form) => form.canAnswer).map(formRow),
  ], [hub, forms]);
  const runsWhere = (match: (run: RunSummary) => boolean) => (hub?.workflowRuns || []).filter(match).map(runRow);
  const weekAgo = Date.now() - 7 * 86_400_000;

  const reviewRowClass = useCallback((params: RowClassParams<ReviewView>) => (params.data?.canReview ? 'wf-row-mine' : undefined), []);
  const waitingCount = figures ? figures.reviewsForYou + figures.formsForYou : 0;
  const runTotal = hub?.workflowRuns.length || 0;

  return (
    <div className="view-fade da wf-hub">
      <div className="da-stick">
        <header className="da-ribbon">
          <div className="da-title">
            <span className="da-chip">Automation</span>
            <h1>Workflows</h1>
            <p>Agents propose, people approve, fixed steps apply.</p>
          </div>
          <div className="da-facts">
            <div className="da-fact big">
              <span>Waiting for you</span>
              <strong className={figures?.overdue ? 'dn' : ''}>
                {figures ? (
                  <Derived name="Waiting for you" how={() => counted('Waiting for you', waitingCount, 'Open reviews you can decide now, added to open forms you can fill in.', yourItems)}>{waitingCount}</Derived>
                ) : '—'}
              </strong>
              <small>{figures ? (figures.overdue ? `${figures.overdue} overdue` : 'None overdue') : ''}</small>
            </div>
            <div className="da-fact">
              <span>Running</span>
              <strong>
                {figures ? (
                  <Derived name="Running" how={() => counted('Runs running now', figures.running, 'Runs queued or running now, among the newest 500 runs.', runsWhere((run) => run.status === 'QUEUED' || run.status === 'RUNNING'))}>{figures.running}</Derived>
                ) : '—'}
              </strong>
              <small>{figures ? `${figures.waiting} waiting for review` : ''}</small>
            </div>
            <div className="da-fact">
              <span>Failed · last 7 days</span>
              <strong className={figures?.failedThisWeek ? 'dn' : ''}>
                {figures ? (
                  <Derived name="Failed in the last 7 days" how={() => counted('Runs failed in the last 7 days', figures.failedThisWeek, 'Runs started in the last 7 days that stopped with an error.', runsWhere((run) => run.status === 'FAILED' && Date.parse(run.createdAt) >= weekAgo))}>{figures.failedThisWeek}</Derived>
                ) : '—'}
              </strong>
            </div>
            <div className="da-fact">
              <span>Published</span>
              <strong>
                {figures ? (
                  <Derived name="Published" how={() => counted('Published workflows', `${figures.published} of ${figures.workflows}`, 'Workflows with a published version, out of every workflow set up. Only a published version runs.', (hub?.workflows || []).map(workflowRow))}>
                    {figures.published} of {figures.workflows}
                  </Derived>
                ) : '—'}
              </strong>
              <small>workflows</small>
            </div>
          </div>
        </header>
        <div className="da-tabs" role="tablist">
          {WORKFLOW_HUB_TABS.map((key) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>
              {WORKFLOW_HUB_TAB_INFO[key].label}
              {key === 'inbox' && waitingCount > 0 && <i className="da-count">{waitingCount}</i>}
            </button>
          ))}
          <button type="button" role="tab" aria-selected={false} onClick={() => router.push('/workflows/analytics')}>
            {WORKFLOW_HUB_TAB_INFO.analytics.label}
          </button>
        </div>
      </div>
      {message && <p role="alert" className="wf-alert">{message}</p>}

      {/* Every panel stays mounted, so its grid keeps its sort and filters and the forms count is known. */}
      <div hidden={tab !== 'inbox'} role="tabpanel">
        <section className="da-sec wf-sec">
          <div className="wf-sechead">
            <h2>Reviews</h2>
            <div className="wf-filter" role="group" aria-label="Whose reviews">
              <button type="button" aria-pressed={!everyone} onClick={() => setEveryone(false)}>
                For you <Derived name="Reviews for you" how={() => counted('Reviews for you', figures?.reviewsForYou ?? 0, 'Open reviews you can decide now.', (hub?.workflowReviews || []).filter((review) => review.canReview).map(reviewRow))}><em>{figures?.reviewsForYou ?? 0}</em></Derived>
              </button>
              <button type="button" aria-pressed={everyone} onClick={() => setEveryone(true)}>
                Everyone <Derived name="Open reviews" how={() => counted('Open reviews', hub?.workflowReviews.length ?? 0, 'Every open review you can see, yours and those waiting for someone else.', (hub?.workflowReviews || []).map(reviewRow))}><em>{hub?.workflowReviews.length ?? 0}</em></Derived>
              </button>
            </div>
            <span className="wf-spacer" />
            <NotificationSettings />
          </div>
          <AppGrid
            className="wf-grid"
          rowGroupPanelShow="never"
            rows={reviews}
            columns={reviewColumns}
            getRowId={(row) => row.id}
            loading={!hub}
            autoHeight
            emptyMessage={everyone || othersCount === 0 ? 'No reviews are open.' : `Nothing is waiting for you. ${othersCount} ${othersCount === 1 ? 'review waits' : 'reviews wait'} for someone else; choose Everyone to see ${othersCount === 1 ? 'it' : 'them'}.`}
            getRowClass={reviewRowClass}
            onRowClicked={(row) => router.push(`/workflows/runs/${row.runId}`)}
          />
        </section>
        <section className="da-sec wf-sec" hidden={!forms?.length}>
          <div className="wf-sechead">
            <h2>Forms</h2>
            <span className="wf-sub">{forms?.length ?? 0} waiting</span>
          </div>
          <RunForms hideTitle onLoaded={setForms} onAnswered={() => void load()} />
        </section>
      </div>

      <div hidden={tab !== 'runs'} role="tabpanel">
        <div className="sg-bar wf-bar">
          <input
            type="search"
            className="sg-search"
            placeholder="Search runs by workflow, step, status or error"
            aria-label="Search runs"
            value={runSearch}
            onChange={(event) => setRunSearch(event.target.value)}
          />
          <div className="wf-filter" role="group" aria-label="Run status">
            {RUN_FILTERS.map((entry) => (
              <button key={entry.key} type="button" aria-pressed={runFilter === entry.key} onClick={() => setRunFilter(entry.key)}>
                {entry.label}{' '}
                <Derived name={`${entry.label} runs`} how={() => counted(`${entry.label} runs`, runCounts[entry.key] ?? 0, entry.key === 'all' ? 'The newest 500 runs of every workflow.' : `Runs among the newest 500 whose status is ${entry.label.toLowerCase()}.`, runsWhere(entry.match))}>
                  <em>{runCounts[entry.key] ?? 0}</em>
                </Derived>
              </button>
            ))}
          </div>
          <span className="sg-count" role="status">
            {hub ? (shownRuns !== null && shownRuns !== runTotal ? `${shownRuns.toLocaleString()} of ${runTotal.toLocaleString()} runs` : `${runTotal.toLocaleString()} runs`) : ''}
          </span>
        </div>
        <div ref={runsGridBox}>
        <AppGrid
          className="wf-grid"
          rowGroupPanelShow="never"
          rows={runs}
          columns={runColumns}
          getRowId={(row) => row.id}
          loading={!hub}
          autoHeight={false}
          height={runsGridHeight}
          quickFilterText={runSearch}
          emptyMessage={runFilter === 'all' ? 'No runs yet. Start one from the Workflows tab.' : 'No runs with this status.'}
          context={{ hub }}
          onRowClicked={(row) => router.push(`/workflows/runs/${row.id}`)}
          onModelUpdated={(api: GridApi<RunSummary>) => setShownRuns(api.getDisplayedRowCount())}
        />
        </div>
      </div>

      <div hidden={tab !== 'workflows'} role="tabpanel">
        <div className="sg-bar wf-bar">
          <input
            type="search"
            className="sg-search"
            placeholder="Search workflows by name, code or purpose"
            aria-label="Search workflows"
            value={workflowSearch}
            onChange={(event) => setWorkflowSearch(event.target.value)}
          />
          <span className="sg-count" role="status">
            {hub ? (shownWorkflows !== null && shownWorkflows !== hub.workflows.length ? `${shownWorkflows} of ${hub.workflows.length} workflows` : `${hub.workflows.length} workflows`) : ''}
          </span>
          <span className="wf-spacer" />
          <button type="button" className="btn btn-primary" disabled={!hub} onClick={() => setTab('templates')}>New workflow</button>
        </div>
        <AppGrid
          className="wf-grid"
          rowGroupPanelShow="never"
          rows={hub?.workflows || []}
          columns={workflowColumns}
          getRowId={(row) => row.id}
          loading={!hub}
          autoHeight
          quickFilterText={workflowSearch}
          includeHiddenColumnsInQuickFilter
          emptyMessage="No workflows yet. Choose New workflow to start from a template."
          context={{ start: setStarting, hub }}
          onModelUpdated={(api: GridApi<WorkflowSummary>) => setShownWorkflows(api.getDisplayedRowCount())}
        />
      </div>

      <div hidden={tab !== 'templates'} role="tabpanel">
        <div className="sg-bar wf-bar">
          <span className="sg-count">Choose a template to start a new workflow. It opens as a draft.</span>
          <span className="wf-spacer" />
          <label className={`btn${hub && !busy ? '' : ' disabled'}`} title="Import a workflow exported from another environment">
            Import from file
            <input type="file" accept="application/json,.json" style={{ display: 'none' }} disabled={!hub || busy} onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void file.text().then(importFile);
            }} />
          </label>
        </div>
        {!hub ? (
          <p className="wf-empty">Loading templates…</p>
        ) : (
          <div className="wf-templates">
            {hub.workflowTemplates.map((template) => {
              const mix = stepMix(template);
              return (
                <button key={template.code} type="button" className="wf-template" disabled={busy} onClick={() => createFrom(template)} title={template.description}>
                  <strong>{template.name}</strong>
                  <span className="wf-template-desc">{template.description}</span>
                  <span className="wf-template-mix">
                    {template.graph.nodes.length === 0 && <span className="wf-kind">Empty canvas</span>}
                    {(['fixed', 'agent', 'human'] as const).filter((kind) => mix[kind] > 0).map((kind) => (
                      <span key={kind} className="wf-kind" style={{ color: KIND_STYLE[kind].color, background: KIND_STYLE[kind].tint }} title={KIND_STYLE[kind].hint}>
                        {mix[kind]} {KIND_STYLE[kind].label.toLowerCase()}
                      </span>
                    ))}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {starting && (
        <StartRunDialog workflow={starting} onClose={() => setStarting(null)} onStarted={(runId) => router.push(`/workflows/runs/${runId}`)} />
      )}
    </div>
  );
}
