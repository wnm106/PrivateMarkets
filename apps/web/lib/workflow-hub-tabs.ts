import { nodeKind } from '@tapestrai/graphql/src/lib/workflow-graph';
import type { TabPayload } from '@/lib/view-context';
import { statusOf, type ReviewView, type RunSummary, type WorkflowSummary, type WorkflowTemplateOption } from '@/lib/workflows';

/**
 * The workflows page's tabs: what each shows and the story it tells the
 * assistant. The page draws each tab from the same helpers, so the screen and
 * the assistant never disagree (docs/SURFACE_TABS.md).
 */

export const WORKFLOW_HUB_TABS = ['inbox', 'runs', 'workflows', 'templates'] as const;
export type WorkflowHubTab = (typeof WORKFLOW_HUB_TABS)[number];

export const WORKFLOW_HUB_TAB_INFO: Record<WorkflowHubTab | 'analytics', { label: string; purpose: string; howToRead?: string }> = {
  inbox: {
    label: 'Inbox',
    purpose: 'What workflows are waiting on people: reviews of proposed changes and forms to fill in, yours first.',
    howToRead: 'A review holds changes an agent proposed; nothing is applied until a person approves it. "Yours" means you can decide it now; the others wait for someone else, and blocker says why you cannot. Overdue reviews are past their due time.',
  },
  runs: {
    label: 'Runs',
    purpose: 'Every run of every workflow, newest first, with its status, the step it is on and how long it took.',
    howToRead: 'Waiting for review means the run has stopped at a human step. Duration is from start to finish, or to now for a run still going. The list holds the newest 500 runs.',
  },
  workflows: {
    label: 'Workflows',
    purpose: 'The workflows set up for this client: whether each is published, how often it has run and when it last ran.',
    howToRead: 'Only a published version runs. Draft means no version has been published; "newer draft" means a later version is saved but not published, and runs still use the published one. Shared workflows come from the catalog for every client.',
  },
  templates: {
    label: 'Templates',
    purpose: 'Starting points for a new workflow, with the mix of fixed, agent and human steps in each.',
    howToRead: 'Fixed steps do the same thing every run, agent steps investigate and propose changes, and human steps wait for a person.',
  },
  analytics: {
    label: 'Analytics',
    purpose: 'How each workflow has done over a period: runs, durations, review times and where runs slow down or fail.',
  },
};

export interface WorkflowHubData {
  workflows: WorkflowSummary[];
  workflowRuns: RunSummary[];
  workflowReviews: ReviewView[];
  workflowTemplates: WorkflowTemplateOption[];
}

/** An open form on the inbox, in the fields the tab draws. */
export interface HubForm {
  title: string;
  workflowName: string | null;
  canAnswer: boolean;
  externalEmail: string | null;
  dueAt: string | null;
}

const ACTIVE = new Set(['QUEUED', 'RUNNING', 'WAITING']);

/** A workflow's version state, as the Status column shows it. */
export function workflowState(workflow: WorkflowSummary): { label: string; tone: 'ok' | 'near' | 'na' } {
  if (!workflow.publishedVersion) return { label: 'Draft', tone: 'na' };
  if (workflow.latestVersion > workflow.publishedVersion) return { label: `v${workflow.publishedVersion} · newer draft`, tone: 'near' };
  return { label: `Published v${workflow.publishedVersion}`, tone: 'ok' };
}

/** Seconds from a run's start to its finish, or to now while it is still going. */
export function runSeconds(run: RunSummary, now = Date.now()): number | null {
  const start = Date.parse(run.startedAt || run.createdAt);
  if (Number.isNaN(start)) return null;
  const end = run.finishedAt ? Date.parse(run.finishedAt) : ACTIVE.has(run.status) ? now : NaN;
  return Number.isNaN(end) ? null : Math.max(0, (end - start) / 1000);
}

/** Fixed, agent and human step counts for a template. */
export function stepMix(template: WorkflowTemplateOption): Record<'fixed' | 'agent' | 'human', number> {
  const mix = { fixed: 0, agent: 0, human: 0 };
  for (const node of template.graph.nodes) mix[nodeKind(node.type)] += 1;
  return mix;
}

/** The ribbon's figures, shared by the header and every tab's story. */
export function hubFigures(hub: WorkflowHubData, forms: HubForm[] | null, now = Date.now()) {
  const weekAgo = now - 7 * 86_400_000;
  return {
    reviewsForYou: hub.workflowReviews.filter((review) => review.canReview).length,
    formsForYou: (forms || []).filter((form) => form.canAnswer).length,
    overdue: hub.workflowReviews.filter((review) => review.overdue).length,
    running: hub.workflowRuns.filter((run) => run.status === 'QUEUED' || run.status === 'RUNNING').length,
    waiting: hub.workflowRuns.filter((run) => run.status === 'WAITING').length,
    failedThisWeek: hub.workflowRuns.filter((run) => run.status === 'FAILED' && Date.parse(run.createdAt) >= weekAgo).length,
    published: hub.workflows.filter((workflow) => workflow.publishedVersion).length,
    workflows: hub.workflows.length,
  };
}

/** Every tab's story for the assistant. Null data while the hub has not loaded. */
export function workflowHubTabs(hub: WorkflowHubData | null, forms: HubForm[] | null, now = Date.now()): Record<string, TabPayload> {
  const info = WORKFLOW_HUB_TAB_INFO;
  if (!hub) {
    return Object.fromEntries(Object.entries(info).map(([key, tab]) => [key, { ...tab, data: null }]));
  }
  const figures = hubFigures(hub, forms, now);
  const reviews = [...hub.workflowReviews].sort((a, b) => Number(b.canReview) - Number(a.canReview));
  const statusCounts: Record<string, number> = {};
  for (const run of hub.workflowRuns) {
    const label = statusOf(run.status).label;
    statusCounts[label] = (statusCounts[label] || 0) + 1;
  }
  return {
    inbox: {
      ...info.inbox,
      data: {
        reviewsForYou: figures.reviewsForYou,
        reviewsForOthers: reviews.length - figures.reviewsForYou,
        overdue: figures.overdue,
        formsWaiting: forms ? forms.length : null,
        reviews: reviews.slice(0, 60).map((review) => ({
          review: review.title,
          workflow: review.workflowName,
          changes: review.itemCount,
          yours: review.canReview,
          for: review.assignedToMe ? 'you' : review.assignees?.length ? review.assignees.map((entry) => entry.name).join(', ') : 'anyone who can review',
          asked: review.createdAt,
          due: review.dueAt,
          overdue: review.overdue,
          blocker: review.canReview ? undefined : review.blocker || undefined,
        })),
        forms: (forms || []).slice(0, 40).map((form) => ({
          form: form.title,
          workflow: form.workflowName,
          yours: form.canAnswer,
          sentTo: form.externalEmail || undefined,
          due: form.dueAt,
        })),
      },
    },
    runs: {
      ...info.runs,
      data: {
        runCount: hub.workflowRuns.length,
        running: figures.running,
        waitingForReview: figures.waiting,
        failedLast7Days: figures.failedThisWeek,
        byStatus: statusCounts,
        runs: hub.workflowRuns.slice(0, 80).map((run) => ({
          workflow: run.workflowName,
          version: run.version,
          status: statusOf(run.status).label,
          step: run.currentNode,
          openReviews: run.openReviews || undefined,
          started: run.startedAt || run.createdAt,
          finished: run.finishedAt,
          seconds: runSeconds(run, now),
          error: run.errorMessage || undefined,
        })),
      },
    },
    workflows: {
      ...info.workflows,
      data: {
        workflowCount: figures.workflows,
        published: figures.published,
        workflows: hub.workflows.slice(0, 120).map((workflow) => ({
          workflow: workflow.name,
          code: workflow.code,
          status: workflowState(workflow).label,
          shared: !workflow.clientId,
          runs: workflow.runCount,
          lastRun: workflow.lastRunAt,
        })),
      },
    },
    templates: {
      ...info.templates,
      data: {
        templates: hub.workflowTemplates.map((template) => ({ template: template.name, steps: template.graph.nodes.length, ...stepMix(template) })),
      },
    },
    analytics: {
      ...info.analytics,
      data: { note: 'This tab opens its own page. Its figures are read when that page is open.' },
    },
  };
}
