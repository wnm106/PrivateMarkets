'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { usePublishTab } from '@/lib/view-context';
import { Derived } from '@/components/detail/DerivedValue';
import {
  ASK_DQ_REVIEWER,
  DECIDE_DQ_RULE_SUGGESTION,
  DQ_REVIEWER_QUERY,
  KIND_LABEL,
  SET_DQ_AUTO_REVIEW,
  SET_UP_DQ_REVIEWER,
  reviewScope,
  reviewerTab,
  runStatusLine,
  type Reviewer,
  type ReviewerRun,
  type RuleSuggestion,
} from '@/lib/dq-reviewer';
import { plural, reviewerFigures } from '@/lib/dq-reviewer-derivations';
import { resolveEntityRefs } from '@/lib/entity-reference';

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
}

/** How often the card checks a run that is still going. */
const POLL_MS = 10_000;

const figures = reviewerFigures(resolveEntityRefs);

export function DqReviewerPanel({ domainCode, entityId, entityName, openRule, rules }: Props) {
  const [reviewer, setReviewer] = useState<Reviewer | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ text: string; runId?: string; existing?: boolean } | null>(null);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [showDecided, setShowDecided] = useState(false);

  const scope = reviewScope({ entityId, entityName, domainCode, openRule, rules, question });
  usePublishTab('dq-reviewer', reviewerTab(reviewer, scope));

  const load = useCallback(async () => {
    const result = await graphqlQuery<{ dqReviewer: Reviewer }>(DQ_REVIEWER_QUERY, undefined, 'network-only');
    if (result.error || !result.data) setError(result.error?.message || 'The reviewer could not be loaded.');
    else {
      setError('');
      setReviewer(result.data.dqReviewer);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const going = reviewer?.runs.some((run) => run.status === 'QUEUED' || run.status === 'RUNNING') ?? false;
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
      { filters: scope.filters, focus: scope.focus, force },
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
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Starting…' : 'Ask the reviewer'}
            </button>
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
          </div>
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
                {reviewer.runs.map((run) => <RunRow key={run.id} run={run} />)}
              </ul>
            )}
            <div className="dqr-quiet">
              How often people approve its fixes, and the kinds of fix it may make on its own, are on its <Link href="/admin/agents">track record</Link>.
              The rules it checks against, shared and this client&rsquo;s own, are under <Link href="/quality/rules">Rules</Link>.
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

function RunRow({ run }: { run: ReviewerRun }) {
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
  const name = item.ruleName || item.current?.ruleName || item.ruleCode;
  const severityChanged = item.severity && item.current?.severity && item.severity !== item.current.severity;
  const expressionChanged = item.ruleExpression && item.ruleExpression !== item.current?.ruleExpression;
  return (
    <li className="dqr-suggestion">
      <div className="dqr-run-head">
        <span className="dqr-chip">{KIND_LABEL[item.kind]}</span>
        <strong>{name}</strong>
        <span className="dqr-quiet dqr-code">{item.ruleCode}</span>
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
