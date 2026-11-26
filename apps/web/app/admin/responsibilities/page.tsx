'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ResponsibilityDetail } from '@/components/responsibilities/ResponsibilityDetail';
import { ResponsibilityTree } from '@/components/responsibilities/ResponsibilityTree';
import type { DomainNavItem } from '@/lib/domain-nav';
import { usePublishViewContext } from '@/lib/view-context';
import { graphqlQuery } from '@/lib/graphql';
import { supabaseBrowserClient } from '@/lib/supabase-browser';
import {
  assignmentCounts,
  buildResponsibilityTree,
  coverageLabel,
  holderLabel,
  PERSON_RESPONSIBILITIES_QUERY,
  rowTarget,
  TREE_SEARCH_QUERY,
  RESPONSIBILITIES_QUERY,
  type Responsibility,
  type ResponsibilityChoices,
  type SearchedRecord,
  type TreeTarget,
} from '@/lib/responsibilities';

/**
 * Who must act on an entity type or an entity: a tree to drill into, and beside
 * it the assignment details and options for the row chosen. A responsibility
 * grants no access. It decides who a workflow review goes to when its step names
 * nobody, and what "My records" shows on data quality.
 */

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
  const [selected, setSelected] = useState<TreeTarget | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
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
    void load();
  }, [load]);

  useEffect(() => {
    void supabaseBrowserClient().auth.getUser().then(({ data }) => setCurrentUserId(data.user?.id ?? null));
  }, []);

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
  // Every assigned entity of the chosen type, whatever the search box says.
  const below = useMemo(() => {
    if (selected?.subjectType !== 'DOMAIN') return [];
    const all = buildResponsibilityTree({ domains, rows });
    return all.find((node) => node.domain.code.toUpperCase() === selected.domainCode)?.records || [];
  }, [domains, rows, selected]);
  const typeNames = useMemo(() => new Map(domains.map((domain) => [domain.code.toUpperCase(), domain.name])), [domains]);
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
          chosen: selected ? { on: selected.name, entityType: selected.typeName, kind: selected.subjectType === 'DOMAIN' ? 'entity type' : 'entity' } : null,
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

      {message && <div role="alert" className="resp-note resp-error">{message}</div>}

      <div className="resp-split">
        <div className="resp-pane">
          {loading ? (
            <div className="resp-tree-note resp-pane-note">Loading responsibilities…</div>
          ) : (
            <>
              <ResponsibilityTree types={types} assignedOnly={assignedOnly} searching={searching} selected={selected} onSelect={setSelected} />
              {searching && types.length === 0 && <div className="resp-tree-note resp-pane-note">No entity type or entity matches.</div>}
              {!searching && assignedOnly && types.length === 0 && (
                <div className="resp-tree-note resp-pane-note">Nothing is assigned to {personName || 'this person'}.</div>
              )}
            </>
          )}
        </div>

        <div className="resp-pane resp-detail" aria-live="polite">
          {selected ? (
            <ResponsibilityDetail
              key={`${selected.subjectType}:${selected.id}:${person}`}
              target={selected}
              choices={choices}
              currentUserId={currentUserId}
              personId={person === EVERYONE || person === ME ? '' : person}
              below={below}
              onSelect={setSelected}
              onChanged={() => void load()}
            />
          ) : (
            <>
              <h2 className="resp-detail-title">
                {!assignedOnly ? 'All assignments' : person === ME ? 'Your assignments' : `Assignments for ${personName || 'this person'}`}
              </h2>
              <div className="resp-note">
                {loading
                  ? 'Loading…'
                  : rows.length === 0
                    ? 'Nothing is assigned yet. Choose an entity type or an entity in the tree to assign someone.'
                    : `${countText}. Choose one here or in the tree to see its details and options.`}
              </div>
              <ul className="resp-list">
                {rows.map((row) => (
                  <li key={row.id}>
                    <button
                      type="button"
                      className="resp-jump"
                      onClick={() => setSelected(rowTarget(row, typeNames.get((row.domainCode || '').toUpperCase())))}
                    >
                      <span className="resp-holder">
                        {row.subjectType === 'DOMAIN' ? `Every ${typeNames.get((row.domainCode || '').toUpperCase()) || row.domainCode}` : row.entityName || 'An entity'}
                        {row.isBackup && <span className="resp-tag">Backup</span>}
                      </span>
                      <span className="resp-scope">{holderLabel(row)} · {coverageLabel(row)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
