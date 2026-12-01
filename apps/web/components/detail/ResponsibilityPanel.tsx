'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import {
  coverageLabel,
  DELETE_RESPONSIBILITY,
  draftInput,
  draftProblem,
  holderLabel,
  RECORD_RESPONSIBILITY_QUERY,
  recordDraft,
  responsibleSource,
  SAVE_RESPONSIBILITY,
  type Responsibility,
  type ResponsibilityChoices,
  type ResponsibilityDraft,
  type ResponsiblePerson,
} from '@/lib/responsibilities';

/**
 * Who is accountable for one record, on the record page. "Responsible now" is
 * who a review of this record goes to: the people named on it, or else on the
 * nearest record above it, or else on its domain. Anyone allowed to manage
 * responsibilities can name someone on this record here.
 */

interface ResponsibilityPanelProps {
  entityId: string;
  entityName: string;
}

interface MutationError {
  field: string | null;
  message: string;
  code: string;
}

interface PanelData {
  responsibleForEntity: ResponsiblePerson[];
  responsibilities: Responsibility[];
  responsibilityChoices: ResponsibilityChoices;
}

// Named on the record itself needs no note: the list below says so.
const SOURCE_NOTE: Record<'NONE' | 'HERE' | 'ABOVE', string | null> = {
  NONE: 'Nobody yet. A review of this record goes to anyone who can review.',
  HERE: null,
  ABOVE: 'From a record above this one, such as its fund or issuer, or from its domain.',
};

export function ResponsibilityPanel({ entityId, entityName }: ResponsibilityPanelProps) {
  const [data, setData] = useState<PanelData | null>(null);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [draft, setDraft] = useState<ResponsibilityDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const result = await graphqlQuery<PanelData, { entityId: string }>(RECORD_RESPONSIBILITY_QUERY, { entityId }, 'network-only');
    if (result.error || !result.data) {
      setLoadError(result.error?.message || 'Responsibility could not be loaded.');
      return;
    }
    setLoadError('');
    setData(result.data);
  }, [entityId]);

  useEffect(() => {
    setDraft(null);
    setMessage('');
    void load();
  }, [load]);

  const choices = data?.responsibilityChoices;
  const people = data?.responsibleForEntity || [];
  const here = data?.responsibilities || [];
  const source = responsibleSource(people, here);
  const problem = draft ? draftProblem(draft) : null;

  function patchDraft(patch: Partial<ResponsibilityDraft>) {
    setDraft((current) => (current ? { ...current, ...patch } : current));
  }

  async function save() {
    if (!draft || problem) return;
    setSaving(true);
    setMessage('');
    const result = await graphqlMutation<{ saveResponsibility: { responsibility: Responsibility | null; errors: MutationError[] } }>(SAVE_RESPONSIBILITY, {
      input: draftInput(draft, choices?.clientId || null),
    });
    setSaving(false);
    const errors = result.data?.saveResponsibility.errors || [];
    if (result.error || errors.length > 0) {
      setMessage(errors[0]?.message || result.error?.message || 'The responsibility could not be saved.');
      return;
    }
    setDraft(null);
    await load();
  }

  async function remove(row: Responsibility) {
    if (!window.confirm(`Remove ${holderLabel(row)} from ${entityName || 'this record'}? Reviews already assigned stay as they are.`)) return;
    setMessage('');
    const result = await graphqlMutation<{ deleteResponsibility: { success: boolean; errors: MutationError[] } }>(DELETE_RESPONSIBILITY, { id: row.id });
    const errors = result.data?.deleteResponsibility.errors || [];
    if (result.error || errors.length > 0) setMessage(errors[0]?.message || result.error?.message || 'The responsibility could not be removed.');
    await load();
  }

  return (
    <div className="rail-card resp-card">
      <div className="rail-head">
        Responsible
        {people.length > 0 && <span className="resp-count">{people.length}</span>}
      </div>

      {loadError && <div className="resp-note resp-error" role="alert">{loadError}</div>}
      {!data && !loadError && <div className="resp-note">Loading…</div>}

      {data && (
        <>
          <div className="resp-label">Responsible now</div>
          {people.length > 0 ? (
            <ul className="resp-list">
              {people.map((person) => (
                <li key={person.userId} className="resp-person">
                  <span>{person.name}</span>
                  {person.isBackup && <span className="resp-tag">Backup</span>}
                </li>
              ))}
            </ul>
          ) : null}
          {SOURCE_NOTE[source] && <div className="resp-note">{SOURCE_NOTE[source]}</div>}

          {here.length > 0 && (
            <>
              <div className="resp-label">Named on this record</div>
              <ul className="resp-list">
                {here.map((row) => (
                  <li key={row.id} className="resp-row">
                    <div className="resp-row-text">
                      <span className="resp-holder">
                        {holderLabel(row)}
                        {row.isBackup && <span className="resp-tag">Backup</span>}
                      </span>
                      <span className="resp-scope">{coverageLabel(row)}</span>
                      {row.note && <span className="resp-scope">{row.note}</span>}
                    </div>
                    {row.canManage && (
                      <button type="button" className="btn btn-sm" onClick={() => void remove(row)} aria-label={`Remove ${holderLabel(row)}`}>
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}

          {message && <div className="resp-note resp-error" role="alert">{message}</div>}

          {choices?.canManage && !draft && (
            <button type="button" className="btn btn-sm resp-wide" onClick={() => { setMessage(''); setDraft(recordDraft(entityId, entityName)); }}>
              Assign someone
            </button>
          )}

          {choices?.canManage && draft && (
            <form
              className="resp-form"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <label className="resp-field">
                <span className="resp-label">Who</span>
                <select className="text-input" value={draft.holderKind} onChange={(event) => patchDraft({ holderKind: event.target.value === 'ROLE' ? 'ROLE' : 'PERSON' })}>
                  <option value="PERSON">A person</option>
                  <option value="ROLE">Anyone holding a role</option>
                </select>
              </label>
              {draft.holderKind === 'PERSON' ? (
                <label className="resp-field">
                  <span className="resp-label">Person</span>
                  <select className="text-input" value={draft.userId} onChange={(event) => patchDraft({ userId: event.target.value })}>
                    <option value="">Choose a person</option>
                    {choices.people.map((person) => (
                      <option key={person.id} value={person.id}>{person.name}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <label className="resp-field">
                  <span className="resp-label">Role</span>
                  <select className="text-input" value={draft.roleCode} onChange={(event) => patchDraft({ roleCode: event.target.value })}>
                    <option value="">Choose a role</option>
                    {choices.roles.map((role) => (
                      <option key={role.code} value={role.code}>{role.name}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="resp-field">
                <span className="resp-label">For</span>
                <select className="text-input" value={draft.activityCode} onChange={(event) => patchDraft({ activityCode: event.target.value })}>
                  <option value="">Every activity</option>
                  {choices.activities.map((activity) => (
                    <option key={activity.code} value={activity.code}>{activity.name}</option>
                  ))}
                </select>
              </label>
              <label className="resp-check">
                <input type="checkbox" checked={draft.includeChildren} onChange={(event) => patchDraft({ includeChildren: event.target.checked })} />
                <span>Also the records under it, such as a fund&rsquo;s positions or an issuer&rsquo;s securities.</span>
              </label>
              <label className="resp-check">
                <input type="checkbox" checked={draft.isBackup} onChange={(event) => patchDraft({ isBackup: event.target.checked })} />
                <span>A backup. Asked only when nobody else named here can act.</span>
              </label>
              {problem && <div className="resp-note">{problem}</div>}
              <div className="resp-actions">
                <button type="submit" className="btn btn-sm btn-primary" disabled={saving || Boolean(problem)}>{saving ? 'Saving…' : 'Save'}</button>
                <button type="button" className="btn btn-sm" onClick={() => setDraft(null)} disabled={saving}>Cancel</button>
              </div>
            </form>
          )}

          <Link href="/admin/responsibilities" className="resp-link">All responsibilities</Link>
        </>
      )}
    </div>
  );
}
