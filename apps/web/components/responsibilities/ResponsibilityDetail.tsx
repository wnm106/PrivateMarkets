'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { domainHref } from '@/lib/domain-routes';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import {
  assignmentDraft,
  coverageLabel,
  DELETE_RESPONSIBILITY,
  draftInput,
  draftProblem,
  editDraft,
  ENTITY_DETAIL_QUERY,
  holderLabel,
  SAVE_RESPONSIBILITY,
  standing,
  TYPE_DETAIL_QUERY,
  type Responsibility,
  type ResponsibilityChoices,
  type ResponsibilityDraft,
  type ResponsiblePerson,
  type TreeTarget,
} from '@/lib/responsibilities';

/**
 * The panel beside the tree, for the row chosen there: who is responsible now,
 * what is assigned on it and above it, and the form to add or change an
 * assignment. Remount it (by key) for each row.
 */

interface MutationError {
  field: string | null;
  message: string;
  code: string;
}

interface Detail {
  responsibleForEntity?: ResponsiblePerson[];
  here: Responsibility[];
  onType?: Responsibility[];
}

interface ResponsibilityDetailProps {
  target: TreeTarget;
  choices: ResponsibilityChoices;
  /** The signed-in person, to say where they stand. Null until known. */
  currentUserId: string | null;
  /** The person the tree is narrowed to, so a new assignment starts on them. */
  personId: string;
  /** Entities of the chosen type that have assignments of their own. */
  below: Array<{ entityId: string; entityName: string; rows: Responsibility[] }>;
  onSelect: (target: TreeTarget) => void;
  /** Something was saved or removed, so the tree is out of date. */
  onChanged: () => void;
}

export function ResponsibilityDetail({ target, choices, currentUserId, personId, below, onSelect, onChanged }: ResponsibilityDetailProps) {
  const entity = target.subjectType === 'ENTITY';
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [draft, setDraft] = useState<ResponsibilityDraft>(() => assignmentDraft(target, personId));
  const [editing, setEditing] = useState<Responsibility | null>(null);
  const [saving, setSaving] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++latest.current;
    const result = await graphqlQuery<Detail, Record<string, string>>(
      entity ? ENTITY_DETAIL_QUERY : TYPE_DETAIL_QUERY,
      entity ? { entityId: target.id, domainCode: target.domainCode } : { domainCode: target.domainCode },
      'network-only',
    );
    if (ticket !== latest.current) return;
    if (result.error || !result.data) {
      setLoadError(result.error?.message || 'The assignments could not be loaded.');
      return;
    }
    setLoadError('');
    setDetail(result.data);
  }, [entity, target.id, target.domainCode]);

  useEffect(() => {
    void load();
  }, [load]);

  function patch(next: Partial<ResponsibilityDraft>) {
    setDraft((current) => ({ ...current, ...next }));
  }

  function stopEditing() {
    setEditing(null);
    setMessage('');
    setDraft(assignmentDraft(target, personId));
  }

  const problem = draftProblem(draft);

  async function save() {
    if (problem) return;
    setSaving(true);
    setMessage('');
    const result = await graphqlMutation<{ saveResponsibility: { responsibility: Responsibility | null; errors: MutationError[] } }>(SAVE_RESPONSIBILITY, {
      input: draftInput(draft, editing?.clientId || choices.clientId),
    });
    setSaving(false);
    const errors = result.data?.saveResponsibility.errors || [];
    if (result.error || errors.length > 0) {
      setMessage(errors[0]?.message || result.error?.message || 'The responsibility could not be saved.');
      return;
    }
    stopEditing();
    await load();
    onChanged();
  }

  async function remove(row: Responsibility) {
    if (!window.confirm(`Remove ${holderLabel(row)} from ${entity ? target.name : `every ${target.name}`}? Reviews already assigned stay as they are.`)) return;
    setMessage('');
    const result = await graphqlMutation<{ deleteResponsibility: { success: boolean; errors: MutationError[] } }>(DELETE_RESPONSIBILITY, { id: row.id });
    const errors = result.data?.deleteResponsibility.errors || [];
    if (editing?.id === row.id) stopEditing();
    if (result.error || errors.length > 0) setMessage(errors[0]?.message || result.error?.message || 'The responsibility could not be removed.');
    await load();
    onChanged();
  }

  const here = detail?.here || [];
  const onType = detail?.onType || [];
  const people = detail?.responsibleForEntity || [];
  const you = detail ? standing({ subjectType: target.subjectType, userId: currentUserId, people, here }) : null;

  function assignmentRow(row: Responsibility, actions: boolean) {
    return (
      <li key={row.id} className="resp-row">
        <div className="resp-row-text">
          <span className="resp-holder">
            {holderLabel(row)}
            {row.isMine && <span className="resp-tag resp-tag-mine">You</span>}
            {row.isBackup && <span className="resp-tag">Backup</span>}
          </span>
          <span className="resp-scope">{coverageLabel(row)}</span>
          {row.note && <span className="resp-scope">{row.note}</span>}
        </div>
        {actions && row.canManage && (
          <div className="resp-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setMessage('');
                setEditing(row);
                setDraft(editDraft(target, row));
              }}
              aria-label={`Change ${holderLabel(row)}`}
            >
              Change
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void remove(row)} aria-label={`Remove ${holderLabel(row)}`}>
              Remove
            </button>
          </div>
        )}
      </li>
    );
  }

  return (
    <>
      <div className="resp-detail-head">
        <div>
          <div className="resp-scope">{entity ? `Entity · ${target.typeName}` : 'Entity type'}</div>
          <h2 className="resp-detail-title">{entity ? target.name : `Every ${target.name}`}</h2>
        </div>
        <Link href={entity ? `${domainHref(target.domainCode)}/${target.id}` : domainHref(target.domainCode)} className="btn btn-sm">
          {entity ? 'Open entity' : 'Open list'}
        </Link>
      </div>

      {loadError && <div className="resp-note resp-error" role="alert">{loadError}</div>}
      {!detail && !loadError && <div className="resp-note">Loading…</div>}

      {detail && (
        <>
          {you && <div className={`resp-standing${you.responsible ? ' is-yours' : ''}`}>{you.text}</div>}

          {entity && (
            <section className="resp-section">
              <h3 className="resp-label">Responsible now</h3>
              {people.length > 0 ? (
                <ul className="resp-list">
                  {people.map((person) => (
                    <li key={person.userId} className="resp-person">
                      <span>
                        {person.name}
                        {person.userId === currentUserId && ' (you)'}
                      </span>
                      {person.isBackup && <span className="resp-tag">Backup</span>}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="resp-note">Nobody. A review of this entity goes to anyone who can review.</div>
              )}
              {people.length > 0 && here.length === 0 && (
                <div className="resp-note">Nobody is named on this entity, so this comes from an entity above it or from its type.</div>
              )}
            </section>
          )}

          <section className="resp-section">
            <h3 className="resp-label">{entity ? 'Assigned on this entity' : 'Assigned on this entity type'}</h3>
            {here.length > 0 ? (
              <ul className="resp-list">{here.map((row) => assignmentRow(row, true))}</ul>
            ) : (
              <div className="resp-note">Nothing is assigned here.</div>
            )}
          </section>

          {entity && onType.length > 0 && (
            <section className="resp-section">
              <h3 className="resp-label">Assigned on every {target.typeName}</h3>
              <ul className="resp-list">{onType.map((row) => assignmentRow(row, false))}</ul>
              <div className="resp-note">These apply when nobody is named on the entity or on one above it.</div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onSelect({ subjectType: 'DOMAIN', id: target.domainCode, name: target.typeName, domainCode: target.domainCode, typeName: target.typeName })}
              >
                Go to every {target.typeName}
              </button>
            </section>
          )}

          {!entity && below.length > 0 && (
            <section className="resp-section">
              <h3 className="resp-label">Entities assigned individually</h3>
              <ul className="resp-list">
                {below.map((record) => (
                  <li key={record.entityId}>
                    <button
                      type="button"
                      className="resp-jump"
                      onClick={() => onSelect({ subjectType: 'ENTITY', id: record.entityId, name: record.entityName, domainCode: target.domainCode, typeName: target.typeName })}
                    >
                      <span>{record.entityName}</span>
                      <span className="resp-scope">{record.rows.map(holderLabel).join(', ')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {message && <div className="resp-note resp-error" role="alert">{message}</div>}

          {choices.canManage && (
            <form
              className="resp-form resp-section"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <h3 className="resp-label">{editing ? `Change ${holderLabel(editing)}` : 'Add an assignment'}</h3>
              <div className="resp-form-row">
                <label className="resp-field">
                  <span className="resp-label">Who</span>
                  <select
                    className="text-input"
                    value={draft.holderKind}
                    disabled={Boolean(editing)}
                    onChange={(event) => patch({ holderKind: event.target.value === 'ROLE' ? 'ROLE' : 'PERSON' })}
                  >
                    <option value="PERSON">A person</option>
                    <option value="ROLE">Anyone holding a role</option>
                  </select>
                </label>
                {draft.holderKind === 'PERSON' ? (
                  <label className="resp-field">
                    <span className="resp-label">Person</span>
                    <select className="text-input" value={draft.userId} disabled={Boolean(editing)} onChange={(event) => patch({ userId: event.target.value })}>
                      <option value="">Choose a person</option>
                      {choices.people.map((person) => (
                        <option key={person.id} value={person.id}>{person.id === currentUserId ? `${person.name} (you)` : person.name}</option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="resp-field">
                    <span className="resp-label">Role</span>
                    <select className="text-input" value={draft.roleCode} disabled={Boolean(editing)} onChange={(event) => patch({ roleCode: event.target.value })}>
                      <option value="">Choose a role</option>
                      {choices.roles.map((role) => (
                        <option key={role.code} value={role.code}>{role.name}</option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="resp-field">
                  <span className="resp-label">For</span>
                  <select className="text-input" value={draft.activityCode} disabled={Boolean(editing)} onChange={(event) => patch({ activityCode: event.target.value })}>
                    <option value="">Every activity</option>
                    {choices.activities.map((activity) => (
                      <option key={activity.code} value={activity.code}>{activity.name}</option>
                    ))}
                  </select>
                </label>
              </div>
              {editing && <div className="resp-note">To change who it is or what it is for, remove it and add another.</div>}
              {entity && (
                <label className="resp-check">
                  <input type="checkbox" checked={draft.includeChildren} onChange={(event) => patch({ includeChildren: event.target.checked })} />
                  <span>Also the entities under it, such as a fund&rsquo;s positions or an issuer&rsquo;s securities.</span>
                </label>
              )}
              <label className="resp-check">
                <input type="checkbox" checked={draft.isBackup} onChange={(event) => patch({ isBackup: event.target.checked })} />
                <span>A backup. Asked only when nobody else named here can act.</span>
              </label>
              <label className="resp-field">
                <span className="resp-label">Note</span>
                <input className="text-input" value={draft.note} onChange={(event) => patch({ note: event.target.value })} />
              </label>
              {problem && <div className="resp-note">{problem}</div>}
              <div className="resp-actions">
                <button type="submit" className="btn btn-sm btn-primary" disabled={saving || Boolean(problem)}>
                  {saving ? 'Saving…' : editing ? 'Save changes' : 'Assign'}
                </button>
                {editing && (
                  <button type="button" className="btn btn-sm" onClick={stopEditing} disabled={saving}>Cancel</button>
                )}
              </div>
            </form>
          )}
        </>
      )}
    </>
  );
}
