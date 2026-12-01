'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import {
  AGENT_TRACK_RECORD_QUERY,
  GRANT_AGENT_AUTONOMY,
  REVOKE_AGENT_AUTONOMY,
  autonomyDraftFrom,
  autonomyDraftInput,
  autonomyDraftProblem,
  charterLine,
  percent,
  trackRecordLine,
  type AgentAutonomyGrant,
  type AgentTrackRecord,
  type AutonomyDraft,
} from '@/lib/agents';

/**
 * How people decided one agent's changes in this client, and the autonomy it
 * has earned. The counts and whether a kind of change is earned come from the
 * database (agent_track_record); this only shows them and edits the grant.
 */

interface MutationError {
  field: string | null;
  message: string;
  code: string;
}

interface Props {
  clientId: string;
  agentCode: string;
  agentName: string;
  /**
   * Adds a line to the agent's charter, so a correction lasts beyond the runs
   * it is told about. Absent when the caller may not change this agent.
   * Returns a problem to show, or null when it was saved.
   */
  onAddToCharter?: (line: string) => Promise<string | null>;
}

const WINDOWS = [30, 90, 365];

export function AgentTrackRecordPanel({ clientId, agentCode, agentName, onAddToCharter }: Props) {
  const [days, setDays] = useState(90);
  const [record, setRecord] = useState<AgentTrackRecord | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<AutonomyDraft | null>(null);
  const [saving, setSaving] = useState(false);
  /** The reason being typed while a revoke is asked for, or null when it is not. */
  const [revoking, setRevoking] = useState<string | null>(null);
  /** Corrections added to the charter in this visit, by review and summary. */
  const [kept, setKept] = useState<Set<string>>(() => new Set());

  const load = useCallback(async () => {
    setError('');
    const result = await graphqlQuery<{ agentTrackRecord: AgentTrackRecord }>(AGENT_TRACK_RECORD_QUERY, { clientId, agentCode, days }, 'network-only');
    if (result.error || !result.data) setError(result.error?.message || 'The track record could not be loaded.');
    else setRecord(result.data.agentTrackRecord);
  }, [clientId, agentCode, days]);

  useEffect(() => {
    void load();
  }, [load]);

  async function grant() {
    if (!draft || autonomyDraftProblem(draft)) return;
    setSaving(true);
    const result = await graphqlMutation<{ grantAgentAutonomy: { grant: AgentAutonomyGrant | null; errors: MutationError[] } }>(GRANT_AGENT_AUTONOMY, {
      input: autonomyDraftInput(clientId, agentCode, draft),
    });
    setSaving(false);
    const errors = result.data?.grantAgentAutonomy.errors || [];
    if (result.error || errors.length > 0) {
      setError(errors[0]?.message || result.error?.message || 'Autonomy could not be granted.');
      return;
    }
    setDraft(null);
    await load();
  }

  async function revoke() {
    const reason = (revoking || '').trim();
    setRevoking(null);
    const result = await graphqlMutation<{ revokeAgentAutonomy: { errors: MutationError[] } }>(REVOKE_AGENT_AUTONOMY, { clientId, agentCode, reason: reason || null });
    const errors = result.data?.revokeAgentAutonomy.errors || [];
    if (result.error || errors.length > 0) setError(errors[0]?.message || result.error?.message || 'Autonomy could not be revoked.');
    await load();
  }

  if (!record) {
    return <div className="atr-panel">{error ? <div role="alert" className="atr-error">{error}</div> : <div className="atr-hint">Loading the track record…</div>}</div>;
  }

  const standing = record.grant;
  const problem = draft ? autonomyDraftProblem(draft) : null;

  return (
    <div className="atr-panel">
      <div className="atr-head">
        <div>
          <div className="atr-title">Track record in this client</div>
          <div className="atr-line">{trackRecordLine(record)}</div>
        </div>
        <label className="atr-window">
          <span className="atr-hint">Window</span>
          <select className="text-input" value={days} onChange={(event) => setDays(Number(event.target.value))}>
            {WINDOWS.map((value) => (
              <option key={value} value={value}>Last {value} days</option>
            ))}
          </select>
        </label>
      </div>

      {error && <div role="alert" className="atr-error">{error}</div>}

      {record.tools.length === 0 ? (
        <div className="atr-hint">People have not decided any of {agentName}&rsquo;s changes in this window. Autonomy is earned from those decisions, so there is nothing to grant yet.</div>
      ) : (
        <table className="atr-table">
          <thead>
            <tr>
              <th>Kind of change</th>
              <th className="num">Decided</th>
              <th className="num">As proposed</th>
              <th className="num">Edited</th>
              <th className="num">Rejected</th>
              <th className="num">Rate</th>
              <th className="num" title="Approved by the autonomy grant, without a person. Not counted in the rate.">By grant</th>
              <th>Earned</th>
            </tr>
          </thead>
          <tbody>
            {record.tools.map((tool) => (
              <tr key={tool.tool}>
                <td className="mono">{tool.tool}</td>
                <td className="num">{tool.decided}</td>
                <td className="num">{tool.approved}</td>
                <td className="num">{tool.edited}</td>
                <td className="num">{tool.rejected}</td>
                <td className="num">{percent(tool.approvalRate)}</td>
                <td className="num">{tool.byGrant}</td>
                <td>
                  {tool.tool.startsWith('delete_') ? (
                    <span className="atr-hint">Always a person</span>
                  ) : tool.earned ? (
                    <span className="atr-earned" title={tool.earnedReason || undefined}>Earned</span>
                  ) : (
                    <span className="atr-hint">{tool.earnedReason ? `Not yet. ${tool.earnedReason}.` : 'Not yet'}</span>
                  )}
                  {standing?.toolNames.includes(tool.tool) && <span className="atr-granted">Granted</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {record.recentCorrections.length > 0 && (
        <div className="atr-section">
          <div className="atr-subtitle">What people corrected</div>
          <div className="atr-hint">
            {agentName} is told about these at the start of its next runs, for 180 days, so it does not propose them again. A note that should hold for good belongs in its charter.
          </div>
          <ul className="atr-corrections">
            {record.recentCorrections.map((item) => (
              <li key={`${item.reviewId}:${item.summary}`}>
                <span className={item.outcome === 'REJECTED' ? 'atr-rejected' : 'atr-edited'}>{item.outcome === 'REJECTED' ? 'Rejected' : 'Edited'}</span>{' '}
                <Link href={`/workflows/runs/${item.runId}`}>{item.summary || item.target}</Link>
                <span className="atr-hint">
                  {' '}· {item.decidedByName || 'a reviewer'}{item.decidedAt ? `, ${item.decidedAt.slice(0, 10)}` : ''}
                </span>
                {item.note && <div className="atr-note">&ldquo;{item.note}&rdquo;</div>}
                {item.note && onAddToCharter && (
                  kept.has(`${item.reviewId}:${item.summary}`) ? (
                    <div className="atr-hint">Added to the charter.</div>
                  ) : (
                    <button
                      type="button"
                      className="btn atr-inline"
                      onClick={async () => {
                        const problem = await onAddToCharter(charterLine(item.note || '', item.target));
                        if (problem) setError(problem);
                        else setKept((current) => new Set(current).add(`${item.reviewId}:${item.summary}`));
                      }}
                    >
                      Add to charter
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="atr-section">
        <div className="atr-subtitle">Autonomy</div>
        {standing ? (
          <div className="atr-grant">
            <div>
              May make <strong>{standing.toolNames.join(', ')}</strong> changes without waiting, when each is rated confident, asks nothing, and the kind has at least{' '}
              {standing.minDecisions} decided changes and {percent(standing.minApprovalRate)} approved as proposed over {standing.windowDays} days. At most {standing.maxChanges} changes a review.
            </div>
            <div className="atr-hint">
              Granted by {standing.grantedByName || 'a person'} on {standing.grantedAt.slice(0, 10)}. Its approvals are made in their name, and they must still be able to make each change.
              {standing.note ? ` Note: ${standing.note}` : ''}
            </div>
            {standing.blocker && <div role="alert" className="atr-error">Approving nothing right now: {standing.blocker}.</div>}
            <div className="atr-actions">
              {record.canGrant && !draft && <button type="button" className="btn" onClick={() => setDraft(autonomyDraftFrom(record))}>Change</button>}
              {revoking === null && <button type="button" className="btn" onClick={() => setRevoking('')}>Revoke</button>}
            </div>
            {revoking !== null && (
              <form
                className="atr-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void revoke();
                }}
              >
                <label className="atr-field">
                  <span className="atr-label">Why (optional)</span>
                  <input className="text-input" autoFocus value={revoking} onChange={(event) => setRevoking(event.target.value)} />
                </label>
                <div className="atr-hint">{agentName}&rsquo;s next proposals all wait for a person. A grant can be made again later.</div>
                <div className="atr-actions">
                  <button type="submit" className="btn btn-primary">Revoke autonomy</button>
                  <button type="button" className="btn" onClick={() => setRevoking(null)}>Keep it</button>
                </div>
              </form>
            )}
          </div>
        ) : (
          <div className="atr-grant">
            <div className="atr-hint">
              Every change {agentName} proposes waits for a person. A grant lets the kinds of change it has earned go ahead without waiting; anything it is unsure of, any deletion, and any review that needs two people still waits.
            </div>
            {record.canGrant && !draft && (
              <div className="atr-actions">
                <button type="button" className="btn" onClick={() => setDraft(autonomyDraftFrom(record))}>Grant autonomy…</button>
              </div>
            )}
            {!record.canGrant && <div className="atr-hint">Granting needs agent.manage, workflow.review and entity.write in this client.</div>}
          </div>
        )}

        {draft && (
          <form
            className="atr-form"
            onSubmit={(event) => {
              event.preventDefault();
              void grant();
            }}
          >
            <div className="atr-field">
              <span className="atr-label">Kinds of change it may make alone</span>
              <div className="atr-chips">
                {record.tools
                  .filter((tool) => !tool.tool.startsWith('delete_'))
                  .map((tool) => (
                    <label key={tool.tool} className="atr-check">
                      <input
                        type="checkbox"
                        checked={draft.toolNames.includes(tool.tool)}
                        onChange={(event) =>
                          setDraft({ ...draft, toolNames: event.target.checked ? [...draft.toolNames, tool.tool] : draft.toolNames.filter((name) => name !== tool.tool) })
                        }
                      />
                      <span className="mono">{tool.tool}</span>
                      <span className="atr-hint">{tool.earned ? 'earned' : 'not earned yet'}</span>
                    </label>
                  ))}
              </div>
              <span className="atr-hint">A kind that is not earned yet can be granted; it goes ahead alone only once its record meets the thresholds below.</span>
            </div>
            <div className="atr-grid">
              <label className="atr-field">
                <span className="atr-label">Decided changes needed</span>
                <input className="text-input" type="number" min={5} max={1000} value={draft.minDecisions} onChange={(event) => setDraft({ ...draft, minDecisions: Number(event.target.value) })} />
              </label>
              <label className="atr-field">
                <span className="atr-label">Approved as proposed, at least (%)</span>
                <input className="text-input" type="number" min={50} max={100} step={0.5} value={draft.minApprovalRatePercent} onChange={(event) => setDraft({ ...draft, minApprovalRatePercent: Number(event.target.value) })} />
              </label>
              <label className="atr-field">
                <span className="atr-label">Over the last (days)</span>
                <input className="text-input" type="number" min={7} max={730} value={draft.windowDays} onChange={(event) => setDraft({ ...draft, windowDays: Number(event.target.value) })} />
              </label>
              <label className="atr-field">
                <span className="atr-label">Most changes in one review</span>
                <input className="text-input" type="number" min={1} max={500} value={draft.maxChanges} onChange={(event) => setDraft({ ...draft, maxChanges: Number(event.target.value) })} />
              </label>
            </div>
            <label className="atr-field">
              <span className="atr-label">Note</span>
              <input className="text-input" value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
            </label>
            <div className="atr-hint">The reviews this approves are approved in your name. You must still hold workflow.review and entity.write, and runs you start yourself still wait for someone else.</div>
            {problem && <div className="atr-hint">{problem}</div>}
            <div className="atr-actions">
              <button type="submit" className="btn btn-primary" disabled={saving || Boolean(problem)}>{saving ? 'Saving…' : standing ? 'Replace grant' : 'Grant autonomy'}</button>
              <button type="button" className="btn" onClick={() => setDraft(null)} disabled={saving}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
