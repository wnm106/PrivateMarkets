'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { ruleDisplayName } from '@tapestrai/graphql/src/lib/rule-names';
import { usePublishTab } from '@/lib/view-context';
import { Derived } from '@/components/detail/DerivedValue';
import {
  ASK_DQ_REVIEWER,
  DECIDE_DQ_RULE_SUGGESTION,
  KIND_LABEL,
  SET_DQ_AUTO_REVIEW,
  SET_UP_DQ_REVIEWER,
  START_DQ_FULL_REVIEW,
  DQ_FULL_REVIEW_PREVIEW_QUERY,
  DQ_REVIEW_PLAN_QUERY,
  passLeftOut,
  type PassPreview,
  passLine,
  passStateLine,
  defaultPick,
  pickedLine,
  reviewScope,
  type ReviewPlan,
  reviewerTab,
  runStatusLine,
  type Reviewer,
  type ReviewerRun,
  type RuleSuggestion,
} from '@/lib/dq-reviewer';
import { plural, reviewerFigures } from '@/lib/dq-reviewer-derivations';
import { domainLabel } from '@/lib/dq-model';
import { resolveEntityRefs } from '@/lib/entity-reference';
import { finishedDecision, reviewProgress, type OpenReview, type Suggestion } from '@/lib/dq-suggestions';
import { DECIDE_REVIEW } from '@/lib/workflows';

/**
 * The data quality reviewer on the data quality screen. A person asks it to
 * review what is on screen; it reads the records in context and proposes fixes
 * and rule changes through a workflow review. Nothing here changes data: the
 * run's review does, and a tenant admin decides suggestions for shared rules.
 *
 * Every figure answers right-click: a count opens how it is worked out and what
 * is behind it, and a value a fix would set opens that attribute's sources.
 */

interface MutationError {
  field: string | null;
  message: string;
  code: string;
}

interface FailingEntity {
  id: string;
  entityCode?: string;
  entityName?: string;
  domainCode?: string;
  attributeCode?: string | null;
  attributeName?: string | null;
  actualValue?: string | null;
}

interface FailingRule {
  ruleCode: string;
  ruleName: string;
  severity: string;
  failingEntities: FailingEntity[];
}

interface Props {
  domainCode?: string | null;
  entityId?: string | null;
  entityName?: string | null;
  /** The rule whose records are open on screen, if one is. */
  openRule?: FailingRule | null;
  /** Every rule in scope with its failing records. */
  rules?: FailingRule[] | null;
  /** The reviewer as the screen last read it. The screen owns it, so its rows and this card show the same choices. */
  reviewer: Reviewer | null;
  /** Why it could not be read. */
  loadError?: string;
  onReviewer: (reviewer: Reviewer) => void;
  /** Reads the reviewer again. */
  reload: () => Promise<void>;
  /** The client's name for each entity type, so a renamed type reads its name here too. */
  typeNames?: Record<string, string>;
}

/** How often the card checks a run that is still going. */
const POLL_MS = 10_000;

/** Figures for the run rows and suggestion rows, which do not name an entity type. */
const figures = reviewerFigures(resolveEntityRefs);

export function DqReviewerPanel({ domainCode, entityId, entityName, openRule, rules, reviewer, loadError = '', onReviewer: setReviewer, reload: load, typeNames }: Props) {
  const [mutationError, setError] = useState('');
  const error = mutationError || loadError;
  const [notice, setNotice] = useState<{ text: string; runId?: string; existing?: boolean } | null>(null);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [showDecided, setShowDecided] = useState(false);

  const [plan, setPlan] = useState<ReviewPlan | null>(null);
  const [planError, setPlanError] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [allGroups, setAllGroups] = useState(false);
  const [preview, setPreview] = useState<PassPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const figures = useMemo(() => reviewerFigures(resolveEntityRefs, typeNames), [typeNames]);
  const ready = reviewer?.ready === true;
  // The plan is read once the reviewer is set up, for the type or record on screen.
  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    setPlanError('');
    void graphqlQuery<{ dqReviewPlan: ReviewPlan }>(DQ_REVIEW_PLAN_QUERY, { domainCode: domainCode || null, entityId: entityId || null }, 'network-only').then((result) => {
      if (cancelled) return;
      if (result.error || !result.data) setPlanError(result.error?.message || 'The review plan could not be read.');
      else setPlan(result.data.dqReviewPlan);
    });
    return () => {
      cancelled = true;
    };
  }, [ready, domainCode, entityId]);
  const openRuleCode = openRule?.ruleCode ?? null;
  useEffect(() => {
    setPicked(defaultPick(plan, openRuleCode));
  }, [plan, openRuleCode]);
  const chosen = pickedLine(plan, picked);

  const records = reviewScope({ entityId, entityName, domainCode, openRule, rules, question });
  // With a plan, a run covers the groups picked; the records are those on screen only on one record's page.
  const scope = plan
    ? { ...records, filters: entityId ? { entityIds: [entityId] } : {}, label: chosen.label, leftOut: 0, groups: (plan.groups.filter((group) => picked.includes(group.key))).map((group) => group.label) }
    : records;
  usePublishTab('dq-reviewer', reviewerTab(reviewer, scope));

  const pass = reviewer?.fullPass ?? null;
  const going = (reviewer?.runs.some((run) => run.status === 'QUEUED' || run.status === 'RUNNING') ?? false) || (pass !== null && !pass.finished);
  useEffect(() => {
    if (!going) return undefined;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [going, load]);

  async function mutate<T>(document: string, variables: Record<string, unknown> | undefined, pick: (data: T) => { errors: MutationError[] } & Record<string, unknown>) {
    setBusy(true);
    setError('');
    const result = await graphqlMutation<T>(document, variables);
    setBusy(false);
    const payload = result.data ? pick(result.data) : null;
    const problem = payload?.errors?.[0]?.message || result.error?.message;
    if (problem || !payload) {
      setError(problem || 'The request failed.');
      return null;
    }
    return payload;
  }

  async function setUp() {
    const done = await mutate<{ setUpDqReviewer: { reviewer: Reviewer | null; errors: MutationError[] } }>(SET_UP_DQ_REVIEWER, undefined, (data) => data.setUpDqReviewer);
    if (done?.reviewer) setReviewer(done.reviewer as Reviewer);
  }

  async function ask(force = false) {
    const done = await mutate<{ askDqReviewer: { run: { id: string } | null; existing: ReviewerRun | null; errors: MutationError[] } }>(
      ASK_DQ_REVIEWER,
      { filters: scope.filters, groups: plan ? picked : null, focus: scope.focus, force },
      (data) => data.askDqReviewer,
    );
    if (!done) return;
    const existing = done.existing as ReviewerRun | null;
    const run = done.run as { id: string } | null;
    if (existing) {
      setNotice({
        text: `A review of these records is already ${existing.waitingForReview ? 'waiting for you' : 'under way'}, so nothing new was started.`,
        runId: existing.id,
        existing: true,
      });
      return;
    }
    if (run) {
      setNotice({ text: `The reviewer is looking at ${scope.label}. Its proposals will wait for your review.`, runId: run.id });
      setQuestion('');
      setOpen(true);
      await load();
    }
  }

  /** Works out what a full pass would send now, and roughly what it costs, before anything starts. */
  async function loadPreview(fresh: boolean) {
    setPreviewing(true);
    setPreviewError('');
    const result = await graphqlQuery<{ dqFullReviewPreview: PassPreview }>(DQ_FULL_REVIEW_PREVIEW_QUERY, { domainCode: domainCode || null, entityId: entityId || null, fresh }, 'network-only');
    setPreviewing(false);
    if (result.error || !result.data) setPreviewError(result.error?.message || 'What a full pass would send could not be worked out.');
    else setPreview(result.data.dqFullReviewPreview);
  }

  /** Starts a full pass: what the preview showed, in runs the job worker does in the background. */
  async function startPass(fresh: boolean) {
    const done = await mutate<{ startDqFullReview: { pass: { id: string; runs: number; plannedRuns: number; groups: number; records: number; cost: number | null } | null; errors: MutationError[] } }>(
      START_DQ_FULL_REVIEW,
      { domainCode: domainCode || null, entityId: entityId || null, focus: question.trim() || null, fresh },
      (data) => data.startDqFullReview,
    );
    const started = done?.pass as { runs: number; plannedRuns: number; groups: number; records: number } | null | undefined;
    if (!started) return;
    setPreview(null);
    setNotice({
      text:
        started.runs === started.plannedRuns
          ? `The full pass started: ${plural(started.groups, 'group')}, ${plural(started.records, 'record')}, in ${plural(started.runs, 'run')} going on in the background. Each run's proposals will wait for your review here.`
          : `The full pass started ${started.runs} of ${started.plannedRuns} runs; the rest could not start. Press Review everything again to send what is left.`,
    });
    setQuestion('');
    setOpen(true);
    await load();
  }

  async function toggleAuto(on: boolean) {
    const done = await mutate<{ setDqAutoReview: { reviewer: Reviewer | null; errors: MutationError[] } }>(SET_DQ_AUTO_REVIEW, { on }, (data) => data.setDqAutoReview);
    if (done?.reviewer) setReviewer(done.reviewer as Reviewer);
  }

  async function decide(item: RuleSuggestion, outcome: 'ACCEPTED' | 'DECLINED', note: string, forWhom: 'SHARED' | 'CLIENT') {
    const done = await mutate<{ decideDqRuleSuggestion: { suggestion: RuleSuggestion | null; errors: MutationError[] } }>(
      DECIDE_DQ_RULE_SUGGESTION,
      { id: item.id, outcome, note: note || null, scope: forWhom },
      (data) => data.decideDqRuleSuggestion,
    );
    if (done) await load();
  }

  /** Decides a review from the choices saved on it, here or on its run page. */
  async function finish(review: OpenReview) {
    const decision = finishedDecision(reviewer?.openItems ?? [], review.id);
    if (!decision) return;
    const anyApproved = Object.values(decision.items).some((item) => item.decision === 'APPROVE');
    const done = await mutate<{ decideWorkflowReview: { errors: MutationError[] } }>(
      DECIDE_REVIEW,
      { input: { reviewId: review.id, outcome: anyApproved ? 'APPROVED' : 'REJECTED', decision } },
      (data) => data.decideWorkflowReview,
    );
    if (done) {
      setNotice({ text: anyApproved ? 'The review is finished. The approved changes are being applied.' : 'The review is finished. Nothing was approved, so nothing changes.', runId: review.runId });
      await load();
    }
  }

  const waitingRuns = reviewer?.runs.filter((run) => run.waitingForReview) ?? [];
  const openSuggestions = reviewer?.suggestions.filter((item) => item.status === 'OPEN') ?? [];
  const decided = reviewer?.suggestions.filter((item) => item.status !== 'OPEN') ?? [];

  return (
    <section className="dqr-card" aria-label="Data quality reviewer">
      <div className="dqr-head">
        <div className="dqr-title-block">
          <div className="dqr-title">Data quality reviewer</div>
          <div className="dqr-sub">
            An agent that reads records in context (their history, their sources, related and comparable records, and where each value is used),
            derives rules from all of the data, and proposes fixes and better rules. You approve what changes.
          </div>
        </div>
        <div className="dqr-head-side">
          {reviewer?.ready && (
            <span className="dqr-status">
              {waitingRuns.length > 0 ? (
                <Derived name="Reviews waiting" how={figures.waitingReviews(waitingRuns)}>
                  {plural(waitingRuns.length, 'review')} waiting
                </Derived>
              ) : going ? 'Reviewing now' : 'Ready'}
              {openSuggestions.length > 0 && (
                <>
                  {' · '}
                  <Derived name="Suggestions open" how={figures.openSuggestions(openSuggestions)}>
                    {plural(openSuggestions.length, 'suggestion')} open
                  </Derived>
                </>
              )}
            </span>
          )}
          {reviewer?.ready && reviewer.canManage && (
            <button type="button" className="btn" disabled={busy} title="Publish the reviewer's workflow again from its latest template, and give its agent the tools that template uses." onClick={() => void setUp()}>
              Update the reviewer
            </button>
          )}
          {reviewer?.ready && (
            <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Hide reviews' : 'Show reviews'}
            </button>
          )}
        </div>
      </div>

      {error && <div role="alert" className="dqr-error">{error}</div>}

      {!reviewer && !error && <div className="dqr-quiet">Loading the reviewer…</div>}

      {reviewer && !reviewer.ready && (
        <div className="dqr-setup">
          <div>
            The reviewer is not set up for this client yet. Setting it up adds the Data quality reviewer agent and publishes its workflow; it changes no
            data. Each review it does waits for a person.
          </div>
          <div className="dqr-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void setUp()}>
              {busy ? 'Setting up…' : 'Set up the reviewer'}
            </button>
          </div>
          <div className="dqr-quiet">Needs permission to manage workflows and agents in this client.</div>
        </div>
      )}

      {reviewer?.ready && (plan || pass) && (
          <div className="dqr-pass">
            <div className="dqr-plan-head">
              <span className="dqr-label">Full pass</span>
              {plan && plan.fullPass.groups > 0 ? (
                <span className="dqr-quiet">
                  Everything in scope is{' '}
                  <Derived
                    name="What a full pass covers"
                    how={() => ({
                      title: 'What a full pass covers',
                      value: `${plan.fullPass.groups} groups, ${plan.fullPass.records.toLocaleString()} records`,
                      formula: 'Every group in the review plan, most valuable first. A full pass sends only the records the reviewer has not seen with their current value, and leaves out groups a review under way or waiting for you already holds.',
                      rows: plan.groups.slice(0, 20).map((group) => ({ label: group.label, sub: group.why, value: group.records.toLocaleString() })),
                      more: Math.max(0, plan.totalGroups - 20),
                    })}
                  >
                    {plural(plan.fullPass.groups, 'group')}, {plural(plan.fullPass.records, 'record')}
                  </Derived>
                  . A full pass sends what the reviewer has not seen as it is now, in runs of up to {plan.maxGroups} groups that go on in the background, at most{' '}
                  <Derived
                    name="Most a full pass costs"
                    how={() => ({
                      title: 'Most a full pass costs',
                      value: `${plan.fullPass.runs} runs, roughly $${plan.fullPass.cost.toFixed(2)}`,
                      formula: `Every group sent: the groups split into runs of at most ${plan.maxGroups}, so each run's agent decides its groups in one session. Each run costs roughly 15 cents to start and 10 cents a group, summed run by run. A pass that sends fewer groups costs less.`,
                      rows: Array.from({ length: plan.fullPass.runs }, (_, index) => {
                        const size = Math.min(plan.maxGroups, plan.fullPass.groups - index * plan.maxGroups);
                        return { label: `Run ${index + 1}`, sub: plural(size, 'group'), value: `$${(plan.costPerRun[size - 1] ?? 0).toFixed(2)}` };
                      }),
                    })}
                  >
                    roughly ${plan.fullPass.cost.toFixed(2)}
                  </Derived>
                  .
                </span>
              ) : (
                plan && <span className="dqr-quiet">Nothing here to review.</span>
              )}
            </div>
            {plan && plan.fullPass.groups > 0 && !preview && (
              <div className="dqr-actions">
                <button type="button" className="btn" disabled={busy || previewing} onClick={() => void loadPreview(false)}>
                  {previewing ? 'Working out what is new…' : 'Review everything'}
                </button>
              </div>
            )}
            {previewError && <div className="dqr-error" role="alert">{previewError}</div>}
            {preview && (
              <div className="dqr-pass-preview">
                {preview.groups === 0 ? (
                  <span>Nothing new to review. The reviewer has seen every record here as it is now, or it is in a review already open.</span>
                ) : (
                  <span>
                    {preview.fresh ? 'Looking again at everything, it would send ' : 'It would send '}
                    <Derived
                      name="What this pass sends"
                      how={() => ({
                        title: 'What this pass sends',
                        value: `${preview.groups} groups, ${preview.records.toLocaleString()} records`,
                        formula: preview.fresh
                          ? 'Every record of every group no review under way or waiting for you holds, whatever the reviewer saw before.'
                          : 'In each group, the records the reviewer has not seen, or whose failing value changed since it saw them. Whatever came of a review counts as seen: a proposal still open, no proposal, or one you rejected.',
                        rows: preview.top.map((group) => ({ label: group.label, sub: group.records === group.inGroup ? 'all new' : `of ${group.inGroup.toLocaleString()} in the group`, value: group.records.toLocaleString() })),
                        more: Math.max(0, preview.groups - preview.top.length),
                      })}
                    >
                      {plural(preview.groups, 'group')}, {plural(preview.records, 'record')}
                    </Derived>{' '}
                    {preview.patternGroups ? <>({preview.patternGroups} of them data patterns no rule checks yet) </> : null}
                    in {plural(preview.runs, 'run')}, roughly ${preview.cost.toFixed(2)}. {passLeftOut(preview)}
                  </span>
                )}
                {!preview.remembers && <span className="dqr-quiet"> The reviewer&rsquo;s memory is not set up in this database yet, so every record counts as new.</span>}
                <div className="dqr-actions">
                  {preview.groups > 0 && (
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void startPass(preview.fresh)}>
                      Start {plural(preview.runs, 'run')}, roughly ${preview.cost.toFixed(2)}
                    </button>
                  )}
                  {!preview.fresh && preview.remembers && (preview.seenGroups > 0 || preview.seenRecords > 0) && (
                    <button type="button" className="btn" disabled={busy || previewing} onClick={() => void loadPreview(true)}>
                      {previewing ? 'Working out…' : 'Look again at everything'}
                    </button>
                  )}
                  <button type="button" className="btn" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
                </div>
              </div>
            )}
            {pass && (
              <div className="dqr-quiet">
                {pass.finished ? 'Last full pass' : 'Full pass under way'}, started {new Date(pass.startedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}:{' '}
                <Derived
                  name="Full pass progress"
                  how={() => ({
                    title: 'Full pass progress',
                    value: passLine(pass),
                    formula: 'Groups reviewed counts the groups in runs whose agent has finished: those waiting for your review and those done. A run waiting for your review has its proposals under Show reviews and beside their records.',
                    rows: pass.runs.map((run) => ({ label: `Run ${run.run}`, sub: plural(run.groups, 'group'), value: passStateLine(run.state) })),
                  })}
                >
                  {passLine(pass)}
                </Derived>
                .
              </div>
            )}
          </div>
        )}

      {reviewer?.ready && (
        <form
          className="dqr-ask"
          onSubmit={(event) => {
            event.preventDefault();
            void ask();
          }}
        >
          <label className="dqr-field">
            <span className="dqr-label">What should it look at? (optional)</span>
            <input
              className="text-input"
              value={question}
              placeholder="For example: why are NAV dates late, or are these maturity dates right"
              onChange={(event) => setQuestion(event.target.value)}
            />
          </label>
          <div className="dqr-actions">
            <button type="submit" className="btn btn-primary" disabled={busy || (plan !== null && picked.length === 0)}>
              {busy ? 'Starting…' : 'Ask the reviewer'}
            </button>
            {plan ? (
              <span className="dqr-quiet">
                It will review{' '}
                <Derived
                  name="What the next run covers"
                  how={() => ({
                    title: 'What the next run covers',
                    value: chosen.label,
                    formula: 'The groups ticked in the review plan. The reviewer decides each group once, from an evidence pack built for the whole group, and proposes one change for every record it covers.',
                    rows: plan.groups.filter((group) => picked.includes(group.key)).map((group) => ({ label: group.label, sub: group.why, value: group.records.toLocaleString() })),
                  })}
                >
                  {chosen.label}
                </Derived>
                {chosen.cost !== null && <> · roughly ${chosen.cost.toFixed(2)}</>}.
              </span>
            ) : (
            <span className="dqr-quiet">
              It will review{' '}
              {scope.records.length > 0 ? (
                <Derived name="Records it will review" how={figures.scopeRecords(scope, { entityId, ruleName: openRule?.ruleName, domainCode })}>
                  {scope.label}
                </Derived>
              ) : (
                scope.label
              )}
              {scope.leftOut > 0 && (
                <>
                  ; <Derived name="Records left for the next run" how={figures.scopeRecords(scope, { entityId, ruleName: openRule?.ruleName, domainCode })}>{scope.leftOut} more</Derived> wait for the next run
                </>
              )}.
            </span>
            )}
          </div>
          {planError && <div className="dqr-quiet">{planError} The next run takes the records listed instead.</div>}
          {plan && (
            <div className="dqr-plan">
              <div className="dqr-plan-head">
                <span className="dqr-label">Review plan</span>
                <span className="dqr-quiet">
                  <Derived
                    name="Failure groups in scope"
                    how={() => ({
                      title: 'Failure groups in scope',
                      value: `${plan.totalGroups} groups, ${plan.totalRecords.toLocaleString()} records`,
                      formula: 'One group per rule failing on one entity type, and one per required attribute missing on one type. Ranked by records affected, times the rule\u2019s severity (a missing required value counts as MEDIUM), times one plus how many compliance rules, calculations, reports and identifiers read the attribute (up to five).',
                      rows: plan.groups.slice(0, 20).map((group) => ({ label: group.label, sub: group.why, value: group.records.toLocaleString() })),
                      more: Math.max(0, plan.totalGroups - 20),
                    })}
                  >
                    {plan.totalGroups} groups, {plan.totalRecords.toLocaleString()} records
                  </Derived>
                  {' '}in scope, most valuable first. Tick up to {plan.maxGroups}.
                </span>
              </div>
              {plan.groups.length === 0 ? (
                <div className="dqr-quiet">Nothing fails a rule or lacks a required value here.</div>
              ) : (
                <ul className="dqr-plan-list">
                  {(allGroups ? plan.groups : plan.groups.slice(0, plan.maxGroups)).map((group) => {
                    const on = picked.includes(group.key);
                    return (
                      <li key={group.key}>
                        <label className={`dqr-plan-row ${on ? 'is-on' : ''}`}>
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={busy || (!on && picked.length >= plan.maxGroups)}
                            onChange={() => setPicked((current) => (on ? current.filter((key) => key !== group.key) : [...current, group.key]))}
                          />
                          <span className="dqr-plan-name">
                            <strong>{group.label}</strong>
                            <span className="dqr-quiet">{group.domainCode ? domainLabel(group.domainCode, typeNames) : 'every type'}{group.severity ? ` · ${group.severity}` : ''}</span>
                          </span>
                          <Derived
                            name="Records in the group"
                            className="dqr-plan-count"
                            how={() => ({
                              title: group.label,
                              value: group.records.toLocaleString(),
                              formula: group.kind === 'RULE'
                                ? `Records of this type failing the rule, of ${group.checked.toLocaleString()} it checks.`
                                : group.kind === 'PATTERN'
                                  ? `Records the data profile found with this pattern, where no rule checks yet. ${group.patternSummary || ''}`.trim()
                                  : `Records of this type without the attribute, of ${group.checked.toLocaleString()} that require it.`,
                              rows: group.values.map((row) => ({ label: row.value, value: row.count.toLocaleString() })),
                            })}
                          >
                            {group.records.toLocaleString()}
                          </Derived>
                          <span className="dqr-plan-why">{group.why}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
              {plan.groups.length > plan.maxGroups && (
                <button type="button" className="btn btn-sm dqr-inline" onClick={() => setAllGroups(!allGroups)}>
                  {allGroups ? 'Show the top groups' : `Show all ${plan.groups.length} groups`}
                </button>
              )}
            </div>
          )}
          <label className="dqr-check">
            <input type="checkbox" checked={reviewer.autoReview?.isActive === true} disabled={busy} onChange={(event) => void toggleAuto(event.target.checked)} />
            <span>
              Review new failures automatically. After each data quality scan, records that began failing are reviewed in one run, as you
              {reviewer.autoReview?.createdByName ? ` (now ${reviewer.autoReview.createdByName})` : ''}.
            </span>
          </label>
        </form>
      )}

      {notice && (
        <div className="dqr-notice" role="status">
          {notice.text} {notice.runId && <Link href={notice.existing ? `/workflows/runs/${notice.runId}?decision=review` : `/workflows/runs/${notice.runId}`}>{notice.existing ? 'Open it' : 'Follow the run'}</Link>}
          {notice.existing && (
            <>
              {' '}
              <button type="button" className="btn dqr-inline" disabled={busy} onClick={() => void ask(true)}>Ask again anyway</button>
            </>
          )}
        </div>
      )}

      {open && reviewer?.ready && (
        <div className="dqr-body">
          <div className="dqr-section">
            <div className="dqr-section-title">Recent reviews</div>
            {reviewer.runs.length === 0 ? (
              <div className="dqr-quiet">No reviews yet. Ask the reviewer to look at what is on screen.</div>
            ) : (
              <ul className="dqr-runs">
                {reviewer.runs.map((run) => (
                  <RunRow
                    key={run.id}
                    run={run}
                    review={(reviewer.openReviews ?? []).find((review) => review.runId === run.id) ?? null}
                    items={reviewer.openItems ?? []}
                    busy={busy}
                    onFinish={(review) => void finish(review)}
                  />
                ))}
              </ul>
            )}
            <div className="dqr-quiet">
              How often people approve its fixes, and the kinds of fix it may make on its own, are on its <Link href="/admin/agents">track record</Link>.
              The rules it checks against, shared and this client&rsquo;s own, are under <Link href="/quality?tab=rules">Rules</Link>.
            </div>
          </div>

          <div className="dqr-section">
            <div className="dqr-section-title">Suggestions for shared rules</div>
            <div className="dqr-quiet">
              This client&rsquo;s own rules change when a review is approved. Shared rules check every client, so a suggestion approved in a review is
              filed here for a tenant admin, who accepts it for everyone or for this client only, or declines it.
            </div>
            {openSuggestions.length === 0 ? (
              <div className="dqr-quiet">No open suggestions.</div>
            ) : (
              <ul className="dqr-suggestions">
                {openSuggestions.map((item) => <SuggestionRow key={item.id} item={item} busy={busy} onDecide={decide} />)}
              </ul>
            )}
            {decided.length > 0 && (
              <>
                <button type="button" className="btn dqr-inline" aria-expanded={showDecided} onClick={() => setShowDecided(!showDecided)}>
                  {showDecided ? 'Hide decided' : `Show decided (${decided.length})`}
                </button>
                {showDecided && (
                  <ul className="dqr-suggestions">
                    {decided.map((item) => <SuggestionRow key={item.id} item={item} busy={busy} onDecide={decide} />)}
                  </ul>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function RunRow({ run, review, items, busy, onFinish }: { run: ReviewerRun; review: OpenReview | null; items: Suggestion[]; busy: boolean; onFinish: (review: OpenReview) => void }) {
  const progress = review ? reviewProgress(items, review.id) : null;
  return (
    <li className="dqr-run">
      <div className="dqr-run-head">
        <span className={`dqr-chip ${run.waitingForReview ? 'is-attention' : run.status === 'FAILED' ? 'is-bad' : run.status === 'SUCCEEDED' ? 'is-ok' : ''}`}>{runStatusLine(run)}</span>
        <span>
          {run.remediations + run.ruleSuggestions === 0 ? (
            'No changes proposed'
          ) : (
            <>
              <Derived name="Fixes proposed" how={figures.fixes(run)}>
                {plural(run.remediations, 'fix', 'fixes')}
              </Derived>
              {run.remediations > 0 && (
                <>
                  {' ('}
                  <Derived name="Confident fixes" how={figures.confidentFixes(run)}>
                    {run.confident} confident
                  </Derived>
                  {')'}
                </>
              )}
              {run.ruleSuggestions > 0 && (
                <>
                  {' · '}
                  <Derived name="Rule changes proposed" how={figures.ruleChanges(run)}>
                    {plural(run.ruleSuggestions, 'rule change')}
                  </Derived>
                </>
              )}
            </>
          )}
        </span>
        <span className="dqr-quiet">
          {run.createdAt.slice(0, 10)}
          {run.recordCount !== null && (
            <>
              {' · '}
              <Derived name="Records reviewed" how={figures.recordsReviewed(run)}>
                {plural(run.recordCount, 'record')}
              </Derived>
            </>
          )}
        </span>
        <Link className="dqr-link" href={run.waitingForReview ? `/workflows/runs/${run.id}?decision=review` : `/workflows/runs/${run.id}`}>
          {run.waitingForReview ? 'Review the proposals' : 'Open'}
        </Link>
      </div>
      {review && progress && progress.total > 0 && (
        <div className="dqr-progress">
          <Derived
            name="Choices made"
            how={() => ({
              title: 'Choices made on this review',
              value: `${progress.total - progress.open} of ${progress.total}`,
              formula: 'Changes approved or rejected so far, on the data quality screen or the run page. The review is finished once every change has a choice.',
              rows: [
                { label: 'Approved', value: String(progress.approved) },
                { label: 'Rejected', value: String(progress.rejected) },
                { label: 'Still to choose', value: String(progress.open) },
              ],
            })}
          >
            {progress.total - progress.open} of {progress.total} chosen
          </Derived>
          {progress.open === 0 && review.canReview ? (
            <button type="button" className="btn btn-sm btn-primary dq-cta" disabled={busy} onClick={() => onFinish(review)}>Finish review</button>
          ) : progress.open > 0 && review.canReview ? (
            <span className="dqr-quiet">Approve or reject each one beside its record below, or on the run page.</span>
          ) : null}        </div>
      )}
      {run.focus && <div className="dqr-quiet">Asked: {run.focus}</div>}
      {run.summary && <div className="dqr-summary">{run.summary}</div>}
    </li>
  );
}

function SuggestionRow({
  item,
  busy,
  onDecide,
}: {
  item: RuleSuggestion;
  busy: boolean;
  onDecide: (item: RuleSuggestion, outcome: 'ACCEPTED' | 'DECLINED', note: string, forWhom: 'SHARED' | 'CLIENT') => Promise<void>;
}) {
  const [note, setNote] = useState('');
  const name = ruleDisplayName(item.ruleCode, item.ruleName, item.current?.ruleName);
  const severityChanged = item.severity && item.current?.severity && item.severity !== item.current.severity;
  const expressionChanged = item.ruleExpression && item.ruleExpression !== item.current?.ruleExpression;
  return (
    <li className="dqr-suggestion">
      <div className="dqr-run-head">
        <span className="dqr-chip">{KIND_LABEL[item.kind]}</span>
        <strong>{name}</strong>
        {item.clientName && <span className="dqr-quiet">from {item.clientName}</span>}
        {item.status !== 'OPEN' && (
          <span className={`dqr-chip ${item.status === 'ACCEPTED' ? 'is-ok' : ''}`}>
            {item.status === 'ACCEPTED' ? 'Accepted' : 'Declined'}{item.decidedByName ? ` by ${item.decidedByName}` : ''}
          </span>
        )}
      </div>
      <div className="dqr-summary">{item.rationale}</div>
      <dl className="dqr-diff">
        {item.kind === 'RETIRE_RULE' && (
          <>
            <dt>Change</dt>
            <dd>Switch the rule off</dd>
          </>
        )}
        {severityChanged && (
          <>
            <dt>Severity</dt>
            <dd>
              <span>
                <Derived name="Severity today" how={figures.asSaved(item, item.current?.severity || '')}>{item.current?.severity}</Derived> → <Derived name="Severity suggested" how={figures.asSuggested(item, item.severity || '')}>{item.severity}</Derived>
              </span>
            </dd>
          </>
        )}
        {item.kind === 'NEW_RULE' && item.severity && (
          <>
            <dt>Severity</dt>
            <dd><Derived name="Severity suggested" how={figures.asSuggested(item, item.severity)}>{item.severity}</Derived></dd>
          </>
        )}
        {expressionChanged && (
          <>
            <dt>Fails when</dt>
            <dd>
              {item.current?.ruleExpression && <Derived name="Fails when, today" how={figures.asSaved(item, item.current.ruleExpression)}><code className="dqr-was">{item.current.ruleExpression}</code></Derived>}
              <Derived name="Fails when, suggested" how={figures.asSuggested(item, item.ruleExpression || '')}><code>{item.ruleExpression}</code></Derived>
            </dd>
          </>
        )}
        {item.sampled !== null && (
          <>
            <dt>Tried on</dt>
            <dd>
              <span>
                <Derived name="Records tried on" how={figures.trial(item, 'sampled')}>
                  {plural(item.sampled, 'record')}
                </Derived>
                ;{' '}
                <Derived name="Records that would fail" how={figures.trial(item, 'wouldFail')}>
                  {item.wouldFail ?? 0} would fail
                </Derived>
              </span>
            </dd>
          </>
        )}
      </dl>
      {item.evidence.length > 0 && (
        <ul className="dqr-evidence">
          {item.evidence.map((line, index) => <li key={index}>{line}</li>)}
        </ul>
      )}
      {item.status === 'OPEN' && item.canDecide && (
        <div className="dqr-actions">
          <input className="text-input dqr-note" value={note} placeholder="Note (optional)" aria-label={`Note on ${name}`} onChange={(event) => setNote(event.target.value)} />
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void onDecide(item, 'ACCEPTED', note, 'SHARED')}>
            Accept for every client
          </button>
          {item.clientName && (
            <button type="button" className="btn" disabled={busy} onClick={() => void onDecide(item, 'ACCEPTED', note, 'CLIENT')}>
              Accept for {item.clientName} only
            </button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={() => void onDecide(item, 'DECLINED', note, 'SHARED')}>
            Decline
          </button>
        </div>
      )}
      {item.status === 'OPEN' && !item.canDecide && <div className="dqr-quiet">Waiting for a tenant admin.</div>}
      {item.decisionNote && <div className="dqr-quiet">Note: {item.decisionNote}</div>}
    </li>
  );
}
