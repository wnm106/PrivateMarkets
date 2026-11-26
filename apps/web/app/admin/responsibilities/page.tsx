'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ResponsibilityTree, type TreeTarget } from '@/components/responsibilities/ResponsibilityTree';
import type { DomainNavItem } from '@/lib/domain-nav';
import { usePublishViewContext } from '@/lib/view-context';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import {
  assignmentCounts,
  buildResponsibilityTree,
  DELETE_RESPONSIBILITY,
  draftInput,
  draftProblem,
  emptyDraft,
  holderLabel,
  PERSON_RESPONSIBILITIES_QUERY,
  SAVE_RESPONSIBILITY,
  TREE_SEARCH_QUERY,
  RESPONSIBILITIES_QUERY,
  type Responsibility,
  type ResponsibilityChoices,
  type ResponsibilityDraft,
  type SearchedRecord,
} from '@/lib/responsibilities';

/**
 * Who must act on an entity type or an entity. A responsibility grants no
 * access. It decides who a workflow review goes to when its step names nobody,
 * and what "My records" shows on data quality.
 */

interface MutationError {
  field: string | null;
  message: string;
  code: string;
}

const DOMAINS_QUERY = `query ResponsibilityDomains { domainTypes { domainCode domainName isActive displayOrder parentDomainCode group { groupName displayOrder } } }`;

const NO_CHOICES: ResponsibilityChoices = { clientId: null, canManage: false, people: [], roles: [], activities: [] };

/** The view filter: everyone, the caller, or one person by id. */
const EVERYONE = '';
const ME = 'me';

export default function ResponsibilitiesPage() {
  const [rows, setRows] = useState<Responsibility[]>([]);
  const [choices, setChoices] = useState<ResponsibilityChoices>(NO_CHOICES);
  const [domains, setDomains] = useState<DomainNavItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [person, setPerson] = useState(EVERYONE);
  const [target, setTarget] = useState<TreeTarget | null>(null);
  const [draft, setDraft] = useState<ResponsibilityDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [matches, setMatches] = useState<SearchedRecord[]>([]);
  const latestLoad = useRef(0);

  const personName = person === ME ? 'you' : choices.people.find((entry) => entry.id === person)?.name || '';

  const load = useCallback(async () => {
    const ticket = ++latestLoad.current;
    const everyone = person === EVERYONE;
    const result = await graphqlQuery<{ responsibilities: Responsibility[]; responsibilityChoices: ResponsibilityChoices }, Record<string, unknown>>(
      everyone ? RESPONSIBILITIES_QUERY : PERSON_RESPONSIBILITIES_QUERY,
      everyone ? {} : person === ME ? { mine: true } : { userId: person },
      'network-only',
    );
    // A later choice of person has its own load.
    if (ticket !== latestLoad.current) return;
    if (result.error) {
      setRows([]);
      setMessage(result.error.message || 'Responsibilities could not be loaded.');
    } else {
      setRows(result.data?.responsibilities || []);
      setChoices(result.data?.responsibilityChoices || NO_CHOICES);
    }
    setLoading(false);
  }, [person]);

  useEffect(() => {
    // One person's rows must not show under another's name while the next load runs.
    setRows([]);
    setLoading(true);
    setMessage('');
    setTarget(null);
    setDraft(null);
    void load();
  }, [load]);

  useEffect(() => {
    void graphqlQuery<{
      domainTypes: Array<{
        domainCode: string;
        domainName: string;
        isActive: boolean;
        displayOrder: number | null;
        parentDomainCode?: string | null;
        group?: { groupName: string; displayOrder: number } | null;
      }>;
    }>(DOMAINS_QUERY).then((result) => {
      if (result.error) setMessage(result.error.message || 'Entity types could not be loaded.');
      setDomains(
        (result.data?.domainTypes || [])
          .filter((domain) => domain.isActive)
          .map((domain) => ({
            code: domain.domainCode,
            name: domain.domainName,
            groupName: domain.group?.groupName || 'Other',
            groupOrder: domain.group?.displayOrder ?? 9999,
            displayOrder: domain.displayOrder || 0,
            parentCode: domain.parentDomainCode || null,
          })),
      );
    });
  }, []);

  // Entity search for the tree. A short wait keeps one request per pause in typing.
  useEffect(() => {
    const text = search.trim();
    setMatches([]);
    if (text.length < 2 || person !== EVERYONE) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void graphqlQuery<{ searchEntities: SearchedRecord[] }, { query: string; limit: number }>(
        TREE_SEARCH_QUERY,
        { query: text, limit: 40 },
        'network-only',
        controller.signal,
      ).then((result) => {
        if (!result.aborted) setMatches(result.data?.searchEntities || []);
      });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [search, person]);

  const assignedOnly = person !== EVERYONE;
  const searching = search.trim().length >= 2;
  const types = useMemo(
    () => buildResponsibilityTree({ domains, rows, assignedOnly, query: searching ? search : '', matches }),
    [domains, rows, assignedOnly, searching, search, matches],
  );
  const counts = useMemo(() => assignmentCounts(rows), [rows]);
  const countText = `${counts.types} entity ${counts.types === 1 ? 'type' : 'types'} and ${counts.entities} ${counts.entities === 1 ? 'entity' : 'entities'}`;

  usePublishViewContext({
    activity: 'viewing',
    kind: 'responsibilities',
    label: 'Responsibilities',
    summary: loading
      ? 'Who is responsible for each entity type and entity'
      : assignedOnly
        ? `What ${personName || 'one person'} is assigned to: ${countText}`
        : `Everyone's assignments: ${countText} have someone assigned`,
    snapshot: loading
      ? undefined
      : {
          showing: assignedOnly ? personName : 'everyone',
          assignments: rows.slice(0, 80).map((row) => ({
            on: row.subjectType === 'DOMAIN' ? `every ${row.domainCode}` : row.entityName,
            entityType: row.domainCode,
            who: holderLabel(row),
            activity: row.activityName || 'Every activity',
            includesEntitiesUnderIt: row.subjectType === 'ENTITY' ? row.includeChildren : undefined,
            backup: row.isBackup,
          })),
        },
  });

  function assign(next: TreeTarget) {
    setMessage('');
    setTarget(next);
    setDraft({
      ...emptyDraft(),
      subjectType: next.subjectType,
      entityId: next.subjectType === 'ENTITY' ? next.id : '',
      entityName: next.subjectType === 'ENTITY' ? next.name : '',
      domainCode: next.subjectType === 'DOMAIN' ? next.id : '',
      // In one person's view the form starts on that person.
      userId: person !== EVERYONE && person !== ME ? person : '',
    });
  }

  function closeForm() {
    setTarget(null);
    setDraft(null);
  }

  function patchDraft(patch: Partial<ResponsibilityDraft>) {
    setDraft((current) => (current ? { ...current, ...patch } : current));
  }

  async function save() {
    if (!draft || draftProblem(draft)) return;
    setSaving(true);
    setMessage('');
    const result = await graphqlMutation<{ saveResponsibility: { responsibility: Responsibility | null; errors: MutationError[] } }>(SAVE_RESPONSIBILITY, {
      input: draftInput(draft, choices.clientId),
    });
    setSaving(false);
    const errors = result.data?.saveResponsibility.errors || [];
    if (result.error || errors.length > 0) {
      setMessage(errors[0]?.message || result.error?.message || 'The responsibility could not be saved.');
      return;
    }
    closeForm();
    await load();
  }

  async function remove(row: Responsibility) {
    const subject = row.subjectType === 'DOMAIN' ? `every ${row.domainCode}` : row.entityName || 'this entity';
    if (!window.confirm(`Remove ${holderLabel(row)} from ${subject}? Reviews already assigned stay as they are.`)) return;
    setMessage('');
    const result = await graphqlMutation<{ deleteResponsibility: { success: boolean; errors: MutationError[] } }>(DELETE_RESPONSIBILITY, { id: row.id });
    const errors = result.data?.deleteResponsibility.errors || [];
    if (result.error || errors.length > 0) setMessage(errors[0]?.message || result.error?.message || 'The responsibility could not be removed.');
    await load();
  }

  const problem = draft ? draftProblem(draft) : null;
  const form = draft && target && (
    <form
      className="resp-form resp-tree-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="resp-holder"><strong>Assign someone to {target.name}</strong></div>
      <div className="resp-form-row">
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
              {choices.people.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.name}</option>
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
        <label className="resp-field">
          <span className="resp-label">Note</span>
          <input className="text-input" value={draft.note} onChange={(event) => patchDraft({ note: event.target.value })} />
        </label>
      </div>
      {draft.subjectType === 'ENTITY' && (
        <label className="resp-check">
          <input type="checkbox" checked={draft.includeChildren} onChange={(event) => patchDraft({ includeChildren: event.target.checked })} />
          <span>Also the entities under it, such as a fund&rsquo;s positions or an issuer&rsquo;s securities.</span>
        </label>
      )}
      <label className="resp-check">
        <input type="checkbox" checked={draft.isBackup} onChange={(event) => patchDraft({ isBackup: event.target.checked })} />
        <span>A backup. Asked only when nobody else named here can act.</span>
      </label>
      {(message || problem) && <div className={message ? 'resp-note resp-error' : 'resp-note'} role={message ? 'alert' : undefined}>{message || problem}</div>}
      <div className="resp-actions">
        <button type="submit" className="btn btn-primary" disabled={saving || Boolean(problem)}>{saving ? 'Saving…' : 'Save'}</button>
        <button type="button" className="btn" onClick={closeForm} disabled={saving}>Cancel</button>
      </div>
    </form>
  );

  return (
    <div className="view-fade">
      <div className="crumbs">
        <Link href="/" className="crumb-link">Home</Link>
        <span className="sep">›</span>
        <span className="crumb-current">Responsibilities</span>
      </div>
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: 'var(--accent)' }}></div>
          <div>
            <div className="page-title">Responsibilities</div>
            <div className="page-meta">
              Who must act on an entity type or an entity. The nearest assignment wins: the entity, then the entity above it, then its type. It decides
              who gets a workflow review that names nobody, and what &ldquo;My records&rdquo; shows on <Link href="/quality" className="crumb-link">data quality</Link>.
              It does not change who can see or edit anything.
            </div>
          </div>
        </div>
      </div>

      <div className="resp-toolbar">
        <label className="resp-field">
          <span className="resp-label">Show assignments for</span>
          <select className="text-input" value={person} onChange={(event) => setPerson(event.target.value)}>
            <option value={EVERYONE}>Everyone</option>
            <option value={ME}>Me</option>
            {choices.people.map((entry) => (
              <option key={entry.id} value={entry.id}>{entry.name}</option>
            ))}
          </select>
        </label>
        <label className="resp-field resp-search">
          <span className="resp-label">Find</span>
          <input
            className="text-input"
            type="search"
            placeholder={assignedOnly ? 'An entity type or assigned entity' : 'An entity type or entity, two letters or more'}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      </div>

      {message && !draft && <div role="alert" className="resp-note resp-error">{message}</div>}

      {assignedOnly && !loading && !message && (
        <div className="resp-note">
          {rows.length === 0
            ? `Nothing is assigned to ${personName || 'this person'}.`
            : `Assigned to ${personName}, by name or through a role: ${countText}. An assignment that includes the entities under it reaches them too.`}
        </div>
      )}

      {loading ? (
        <div className="resp-note">Loading responsibilities…</div>
      ) : (
        <>
          <ResponsibilityTree
            types={types}
            assignedOnly={assignedOnly}
            searching={searching}
            canManage={choices.canManage}
            target={target}
            onAssign={assign}
            onRemove={(row) => void remove(row)}
            form={form}
          />
          {searching && types.length === 0 && <div className="resp-note">No entity type or entity matches.</div>}
        </>
      )}
    </div>
  );
}
