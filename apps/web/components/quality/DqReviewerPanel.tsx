'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { usePublishTab } from '@/lib/view-context';
import {
  DECIDE_DQ_RULE_SUGGESTION,
  DQ_REVIEWER_QUERY,
  KIND_LABEL,
  SET_DQ_AUTO_REVIEW,
  SET_UP_DQ_REVIEWER,
  START_REVIEW_RUN,
  proposalLine,
  reviewScope,
  reviewerTab,
  runStatusLine,
  type Reviewer,
  type RuleSuggestion,
} from '@/lib/dq-reviewer';

/**
 * The data quality reviewer on the data quality screen. A person asks it to
 * review what is on screen; it reads the records in context and proposes fixes
 * and rule suggestions through a workflow review. Nothing here changes data:
 * the run's review does, and a tenant admin decides rule suggestions.
 */

interface MutationError {
  field: string | null;
  message: string;
  code: string;
}

interface FailingRule {
  ruleCode: string;
  ruleName: string;
  severity: string;
  failingEntities: Array<{ id: string }>;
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

export function DqReviewerPanel({ domainCode, entityId, entityName, openRule, rules }: Props) {
  const [reviewer, setReviewer] = useState<Reviewer | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ text: string; runId?: string } | null>(null);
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

  async function ask() {
    if (!reviewer?.workflowId) return;
    const done = await mutate<{ startWorkflowRun: { run: { id: string } | null; errors: MutationError[] } }>(
      START_REVIEW_RUN,
      { workflowId: reviewer.workflowId, input: { filters: scope.filters, focus: scope.focus } },
      (data) => data.startWorkflowRun,
    );
    const run = done?.run as { id: string } | null | undefined;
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

  async function decide(item: RuleSuggestion, outcome: 'ACCEPTED' | 'DECLINED', note: string) {
    const done = await mutate<{ decideDqRuleSuggestion: { suggestion: RuleSuggestion | null; errors: MutationError[] } }>(
      DECIDE_DQ_RULE_SUGGESTION,
      { id: item.id, outcome, note: note || null },
      (data) => data.decideDqRuleSuggestion,
    );
    if (done) await load();
  }

  const waiting = reviewer?.runs.filter((run) => run.waitingForReview).length ?? 0;
  const openSuggestions = reviewer?.suggestions.filter((item) => item.status === 'OPEN') ?? [];
  const decided = reviewer?.suggestions.filter((item) => item.status !== 'OPEN') ?? [];

  return (
    <section className="dqr-card" aria-label="Data quality reviewer">
      <div className="dqr-head">
        <div className="dqr-title-block">
          <div className="dqr-title">Data quality reviewer</div>
          <div className="dqr-sub">
            An agent that reads records in context (their history, their sources, related and comparable records, and where each value is used) and
            proposes fixes and better rules. You approve what changes.
          </div>
        </div>
        <div className="dqr-head-side">
          {reviewer?.ready && (
            <span className="dqr-status">
              {waiting > 0 ? `${waiting} review${waiting === 1 ? '' : 's'} waiting` : going ? 'Reviewing now' : 'Ready'}
              {openSuggestions.length > 0 ? ` · ${openSuggestions.length} rule suggestion${openSuggestions.length === 1 ? '' : 's'} open` : ''}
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
              It will review {scope.label}
              {scope.leftOut > 0 ? `; ${scope.leftOut} more wait for the next run` : ''}.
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
          {notice.text} {notice.runId && <Link href={`/workflows/runs/${notice.runId}`}>Follow the run</Link>}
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
                  <li key={run.id} className="dqr-run">
                    <div className="dqr-run-head">
                      <span className={`dqr-chip ${run.waitingForReview ? 'is-attention' : run.status === 'FAILED' ? 'is-bad' : run.status === 'SUCCEEDED' ? 'is-ok' : ''}`}>{runStatusLine(run)}</span>
                      <span>{proposalLine(run)}</span>
                      <span className="dqr-quiet">
                        {run.createdAt.slice(0, 10)}
                        {run.recordCount !== null ? ` · ${run.recordCount} record${run.recordCount === 1 ? '' : 's'}` : ''}
                      </span>
                      <Link className="dqr-link" href={run.waitingForReview ? `/workflows/runs/${run.id}?decision=review` : `/workflows/runs/${run.id}`}>
                        {run.waitingForReview ? 'Review the proposals' : 'Open'}
                      </Link>
                    </div>
                    {run.focus && <div className="dqr-quiet">Asked: {run.focus}</div>}
                    {run.summary && <div className="dqr-summary">{run.summary}</div>}
                  </li>
                ))}
              </ul>
            )}
            <div className="dqr-quiet">
              How often people approve its fixes, and the kinds of fix it may make on its own, are on its <Link href="/admin/agents">track record</Link>.
            </div>
          </div>

          <div className="dqr-section">
            <div className="dqr-section-title">Rule suggestions</div>
            <div className="dqr-quiet">
              Rules are shared by every client, so a suggestion you approve in a review is filed here for a tenant admin, who accepts (and so makes) or
              declines it.
            </div>
            {openSuggestions.length === 0 ? (
              <div className="dqr-quiet">No open suggestions.</div>
            ) : (
              <ul className="dqr-suggestions">
                {openSuggestions.map((item) => (
                  <SuggestionRow key={item.id} item={item} busy={busy} onDecide={decide} />
                ))}
              </ul>
            )}
            {decided.length > 0 && (
              <>
                <button type="button" className="btn dqr-inline" aria-expanded={showDecided} onClick={() => setShowDecided(!showDecided)}>
                  {showDecided ? 'Hide decided' : `Show decided (${decided.length})`}
                </button>
                {showDecided && (
                  <ul className="dqr-suggestions">
                    {decided.map((item) => (
                      <SuggestionRow key={item.id} item={item} busy={busy} onDecide={decide} />
                    ))}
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

function SuggestionRow({ item, busy, onDecide }: { item: RuleSuggestion; busy: boolean; onDecide: (item: RuleSuggestion, outcome: 'ACCEPTED' | 'DECLINED', note: string) => Promise<void> }) {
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
            <dd>{item.current?.severity} → {item.severity}</dd>
          </>
        )}
        {item.kind === 'NEW_RULE' && item.severity && (
          <>
            <dt>Severity</dt>
            <dd>{item.severity}</dd>
          </>
        )}
        {expressionChanged && (
          <>
            <dt>Fails when</dt>
            <dd>
              {item.current?.ruleExpression && <code className="dqr-was">{item.current.ruleExpression}</code>}
              <code>{item.ruleExpression}</code>
            </dd>
          </>
        )}
        {item.sampled !== null && (
          <>
            <dt>Tried on</dt>
            <dd>{item.sampled} records; {item.wouldFail ?? 0} would fail</dd>
          </>
        )}
      </dl>
      {item.evidence.length > 0 && (
        <ul className="dqr-evidence">
          {item.evidence.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      )}
      {item.status === 'OPEN' && item.canDecide && (
        <div className="dqr-actions">
          <input className="text-input dqr-note" value={note} placeholder="Note (optional)" aria-label={`Note on ${name}`} onChange={(event) => setNote(event.target.value)} />
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void onDecide(item, 'ACCEPTED', note)}>
            Accept and {item.kind === 'NEW_RULE' ? 'add the rule' : item.kind === 'RETIRE_RULE' ? 'switch it off' : 'change the rule'}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void onDecide(item, 'DECLINED', note)}>
            Decline
          </button>
        </div>
      )}
      {item.status === 'OPEN' && !item.canDecide && <div className="dqr-quiet">Waiting for a tenant admin.</div>}
      {item.decisionNote && <div className="dqr-quiet">Note: {item.decisionNote}</div>}
    </li>
  );
}
