import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EventView, ReviewView, RunDetail } from './workflows';
import { WORKFLOW_TEMPLATES } from '@tapestrai/graphql/src/lib/workflow-templates';
import { checkRecords, runChecklist } from './workflow-checklist';
import { newestFirst, reviewNextStep, runNextStep, runTabs, summaryLead } from './workflow-run-view';

const SUMMARY = `I checked three issuers and found one missing required value. I've proposed one change, but it needs a value from you before it can run.

- **Sample Obligor 56 (CLOS-ISS-56):** Sector is required and empty.
- **Sample Obligor 41:** all filled in.`;

function item(id: string, needsReview: boolean, required = 0) {
  return {
    id,
    action: 'UPDATE' as const,
    target: { kind: 'Issuer', label: `Issuer ${id}` },
    summary: `Set Sector on Issuer ${id}`,
    tool: 'submit_manual_override',
    args: {},
    confidence: needsReview ? ('LOW' as const) : ('HIGH' as const),
    needsReview,
    rationale: '',
    evidence: [],
    missing: Array.from({ length: required }, (_, index) => ({ key: `k${index}`, label: 'Sector', question: 'What is the sector?', required: true, origin: 'FOUNDATION' as const })),
  };
}

function review(overrides: Partial<ReviewView> = {}): ReviewView {
  return {
    id: 'r1',
    runId: 'run1',
    nodeId: 'review',
    workflowName: 'Required values check',
    title: 'Review proposed values',
    instructions: null,
    summary: SUMMARY,
    proposal: { items: [item('c1', true, 1), item('c2', false)] } as never,
    counts: null,
    itemCount: 2,
    status: 'OPEN',
    decision: null,
    decidedAt: null,
    createdAt: '2026-11-20T12:00:00Z',
    canReview: true,
    ...overrides,
  };
}

function run(overrides: Partial<RunDetail> = {}): RunDetail {
  return {
    id: 'run1',
    workflowId: 'w1',
    workflowName: 'Required values check',
    version: 1,
    status: 'WAITING',
    currentNode: 'review',
    errorMessage: null,
    openReviews: 1,
    createdAt: '2026-11-20T12:00:00Z',
    startedAt: '2026-11-20T12:00:00Z',
    finishedAt: null,
    input: {},
    canRun: true,
    canReview: true,
    graph: { nodes: [{ id: 'review', type: 'human_review', label: 'Review proposed values', config: {} }], edges: [] } as never,
    steps: [],
    events: [],
    reviews: [review()],
    ...overrides,
  } as RunDetail;
}

const event = (id: string, at: string): EventView => ({ id, nodeId: null, type: 'note', actorType: 'SYSTEM', actorName: null, summary: id, detail: null, createdAt: at });

describe('the run page', () => {
  it('leads the summary with its first paragraph as plain text', () => {
    assert.equal(summaryLead(SUMMARY), "I checked three issuers and found one missing required value. I've proposed one change, but it needs a value from you before it can run.");
    assert.equal(summaryLead('## Findings\n\n- **A:** one\n- B'), 'A: one');
    assert.equal(summaryLead(null), '');
  });

  it('cuts a long lead at a sentence', () => {
    const long = `${'First sentence here. '.repeat(20)}`;
    const lead = summaryLead(long, 100);
    assert.ok(lead.length <= 100);
    assert.ok(lead.endsWith('.'));
  });

  it('tells a reviewer what to decide, and someone who cannot who it is waiting on', () => {
    const mine = reviewNextStep(review());
    assert.equal(mine.tone, 'act');
    assert.equal(mine.headline, 'Decide 2 proposed changes.');
    assert.match(mine.detail || '', /1 needs a close look, 1 question to answer/);

    const theirs = reviewNextStep(review({ canReview: false, blocker: 'You started this run, so someone else has to review it.' }));
    assert.equal(theirs.tone, 'wait');
    assert.equal(theirs.headline, 'Waiting on anyone who can review to review 2 proposed changes.');
    assert.match(theirs.detail || '', /someone else has to review it/);
  });

  it('says a review whose changes share an id cannot be approved', () => {
    const step = reviewNextStep(review({ proposal: { items: [item('c1', false), item('c1', false)] } as never }));
    assert.equal(step.headline, 'This review cannot be approved.');
    assert.match(step.detail || '', /share an id/);
    // The run's checklist says it too, in place of "Decide 2 proposed changes".
    const graph = { nodes: [{ id: 'start', type: 'start', label: 'Start', config: {} }, { id: 'review', type: 'review', label: 'Review', config: {} }], edges: [{ id: 'e1', from: 'start', to: 'review' }] } as never;
    const records = checkRecords({ reviews: [review({ proposal: { items: [item('c1', false), item('c1', false)] } as never })] as never });
    const list = runChecklist({ graph, status: 'WAITING', currentNode: 'review', steps: [], records });
    assert.match(list.items[0].detail, /cannot be approved/);
  });

  it('says what the run is waiting for', () => {
    assert.equal(runNextStep(run()).headline, 'Your review is needed: Review proposed values.');
    assert.equal(runNextStep(run({ reviews: [review({ canReview: false })] })).tone, 'wait');
    assert.equal(runNextStep(run({ status: 'FAILED', reviews: [], errorMessage: 'boom' })).detail, 'boom');
    assert.equal(runNextStep(run({ status: 'SUCCEEDED', reviews: [] })).tone, 'done');
  });

  it('lists history newest first, keeping same-instant entries in reverse order', () => {
    const events = [event('a', '2026-11-20T12:00:00Z'), event('b', '2026-11-20T12:00:05Z'), event('c', '2026-11-20T12:00:05Z')];
    assert.deepEqual(newestFirst(events).map((entry) => entry.id), ['c', 'b', 'a']);
  });

  it('publishes both tabs, and null data before the run loads', () => {
    const loading = runTabs(null);
    assert.deepEqual(Object.keys(loading), ['overview', 'details']);
    assert.equal(loading.overview.data, null);
    assert.equal(loading.details.data, null);

    const tabs = runTabs(run({ events: [event('a', '2026-11-20T12:00:00Z'), event('b', '2026-11-20T12:01:00Z')] }));
    const overview = tabs.overview.data as { nextStep: { headline: string }; openReviews: Array<{ changes: unknown[] }> };
    assert.equal(overview.nextStep.headline, 'Your review is needed: Review proposed values.');
    assert.equal(overview.openReviews[0].changes.length, 2);
    const details = tabs.details.data as { history: Array<{ summary: string }> };
    assert.deepEqual(details.history.map((entry) => entry.summary), ['b', 'a']);
  });

  it('names the open decision by its place in the checklist, whatever kind of step it is', () => {
    const graph = WORKFLOW_TEMPLATES.find((template) => template.code === 'FILE_INTAKE')!.graph;
    const steps = ['start', 'receive'].map((nodeId) => ({ nodeId, nodeType: '', nodeLabel: null, status: 'SUCCEEDED', outcome: null, attempts: 1, output: null, errorMessage: null, startedAt: '', finishedAt: null }));
    const intake = run({ graph, reviews: [], currentNode: 'understand', steps: [...steps, { ...steps[0], nodeId: 'understand', status: 'WAITING' }] });
    const stages = [{ id: 's1', nodeId: 'understand', status: 'OPEN', title: 'Understand the file', canAct: true, screen: 'intake.understand', instructions: null, blocker: null, returnedReason: null }];
    const checklist = runChecklist({ graph, status: intake.status, currentNode: intake.currentNode, steps: intake.steps, records: checkRecords({ stages }), progress: { s1: { parts: [{ label: 'Say what kind of document this is', done: true }, { label: 'Confirm', done: false }] } } });

    const next = runNextStep(intake, checklist);
    assert.equal(next.tone, 'act');
    assert.equal(next.headline, 'Decision 1 of 3: Understand the file.');
    assert.equal(next.detail, 'Understand a file, 1 of 2 done. The run waits here until you finish it.');

    const overview = runTabs(intake, { checklist, stages, forms: [] }).overview.data as { checklist: { summary: string; items: Array<{ number: number; state: string; parts?: unknown[] }> }; openStages: Array<{ title: string; yours: boolean }> };
    assert.equal(overview.checklist.summary, '0 of 3 decisions done');
    assert.deepEqual(overview.checklist.items.map((entry) => [entry.number, entry.state]), [[1, 'current'], [2, 'ahead'], [3, 'ahead']]);
    assert.equal(overview.checklist.items[0].parts?.length, 2);
    assert.deepEqual(overview.openStages, [{ title: 'Understand the file', screen: 'intake.understand', instructions: null, yours: true, whyNot: null, cameBack: null }]);
    assert.equal((runTabs(intake).overview.data as { checklist: unknown }).checklist, null);

    // The steps are published as the page lists them: the system's with what each did, the decisions by number.
    const told = runTabs(intake, { checklist, stages, forms: [] }).overview.data as { steps: { summary: string; items: Array<{ step: string; by: string; state: string; decision?: number; onlyOnSomeChoices?: boolean }> }; stillOpen: { items: unknown[] } };
    assert.equal(told.steps.summary, '1 of 5 steps done by the system and the agent, 4 still to run');
    assert.deepEqual(told.steps.items.slice(0, 3).map((entry) => [entry.step, entry.by, entry.state, entry.decision ?? null]), [
      ['Index for search', 'system', 'done', null],
      ['Understand the file', 'person', 'waiting', 1],
      ['Map the columns in the file', 'person', 'ahead', 2],
    ]);
    assert.equal(told.steps.items.find((entry) => entry.step === 'Promote to live records')?.onlyOnSomeChoices, true);
    assert.deepEqual(told.stillOpen.items, []);
    assert.equal((runTabs(intake).overview.data as { steps: unknown }).steps, null);

    // Each step carries what opening it on the page shows: what it is, and what it ran with or is set up with.
    const opened = told.steps.items as unknown as Array<Record<string, unknown>>;
    const indexed = opened.find((entry) => entry.step === 'Index for search')!;
    assert.equal(typeof indexed.whatItIs, 'string');
    assert.equal(typeof indexed.tool, 'string');
    // It recorded no call in this run's history, so what it was asked is its design.
    assert.ok(indexed.setUpWith && !indexed.askedWith);
    assert.ok(opened.every((entry) => typeof entry.whatItIs === 'string'));

    const finished = runChecklist({ graph: WORKFLOW_TEMPLATES.find((template) => template.code === 'DATA_QUALITY_BRIEF')!.graph, status: 'SUCCEEDED', currentNode: null, steps: [], records: [] });
    assert.equal(runNextStep(run({ status: 'SUCCEEDED', reviews: [] }), finished).headline, 'Finished. It needed no decisions.');
  });
});
