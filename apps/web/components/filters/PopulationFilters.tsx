'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConditionGroup, type ComplianceCondition, type Domain, type RelationshipTypeOpt } from '@/components/forms/ComplianceRuleForm';
import { RELATIONSHIP_TYPES_QUERY, graphqlMutation, graphqlQuery } from '@/lib/graphql';
import {
  CERTIFY_POPULATION_FILTER_MUTATION,
  DELETE_POPULATION_FILTER_MUTATION,
  SAVE_POPULATION_FILTER_MUTATION,
  WITHDRAW_POPULATION_CERTIFICATION_MUTATION,
  allPopulationFiltersQuery,
  conditionsFromInput,
  conditionsToInput,
  filterSummary,
  filtersByDomain,
  populationFiltersStory,
  sameConditions,
  suggestPopulationCode,
  type PopulationFilter,
} from '@/lib/population-filters';
import { usePublishTab, type TabPayload } from '@/lib/view-context';

/**
 * Filters, Population filters. Saved conditions that narrow which records a
 * list shows, one entity type each, built with the same condition builder as
 * rules. The tree picks an entity type, then one of its filters; the panel
 * shows that one subject. Anyone in the client may build, change or delete a
 * filter (row security); only a tenant admin may certify or withdraw one, which
 * the database enforces. A certified filter can join a view scope.
 */

export interface FilterEntityType {
  domainCode: string;
  domainName: string;
}

export const POPULATION_FILTERS_TAB_INFO = {
  label: 'Population filters',
  purpose: 'Which saved filters narrow each entity type\'s lists, what each one asks, and which are certified for view scopes.',
  howToRead: 'A filter selects the records of one entity type whose values meet its conditions, as of the date the list is read. Certified means a tenant admin vouched for the definition; only a certified filter can join a view scope, and changing a certified filter withdraws its certification.',
} as const;

export const NEW_FILTER = 'new';

function errorText(error: any): string {
  if (!error) return '';
  const gql = Array.isArray(error.graphQLErrors)
    ? error.graphQLErrors.map((e: any) => e?.message).filter(Boolean).join(' ')
    : '';
  return gql || error.message || 'Request failed';
}

function shortDate(value?: string | null): string {
  if (!value) return '';
  const day = new Date(value);
  return Number.isNaN(day.getTime()) ? value : day.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function PopulationFilters({
  types,
  isTenantAdmin,
  domainCode,
  filterId,
  onSelect,
  publishAs,
}: {
  types: FilterEntityType[];
  isTenantAdmin: boolean;
  domainCode: string | null;
  filterId: string | null;
  onSelect: (domainCode: string | null, filterId: string | null) => void;
  publishAs?: string;
}) {
  const [byDomain, setByDomain] = useState<Record<string, PopulationFilter[]> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(domainCode ? [domainCode] : []));

  const codes = useMemo(() => types.map((type) => type.domainCode), [types]);
  const load = useCallback(async () => {
    if (!codes.length) { setByDomain({}); return; }
    const { query, variables } = allPopulationFiltersQuery(codes);
    const res = await graphqlQuery<Record<string, PopulationFilter[]>>(query, variables, 'network-only');
    if (res.error) {
      setLoadError(errorText(res.error));
      setByDomain({});
      return;
    }
    setLoadError(null);
    setByDomain(filtersByDomain(codes, res.data));
  }, [codes]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (domainCode) setExpanded((current) => (current.has(domainCode) ? current : new Set([...current, domainCode])));
  }, [domainCode]);

  const story: TabPayload | null = publishAs
    ? { ...POPULATION_FILTERS_TAB_INFO, data: byDomain ? populationFiltersStory(types, byDomain, { domainCode, filterId }) : null }
    : null;
  usePublishTab(publishAs ?? 'filters', story);

  const words = search.trim().toLowerCase();
  const shownTypes = useMemo(() => types.filter((type) => {
    if (!words) return true;
    if (type.domainName.toLowerCase().includes(words)) return true;
    return (byDomain?.[type.domainCode] || []).some((filter) => filter.filterName.toLowerCase().includes(words));
  }), [types, byDomain, words]);

  const toggle = (code: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(code)) next.delete(code); else next.add(code);
    return next;
  });

  const typeName = (code: string) => types.find((type) => type.domainCode === code)?.domainName ?? code;
  const filters = domainCode ? byDomain?.[domainCode] ?? [] : [];
  const selected = filterId && filterId !== NEW_FILTER ? filters.find((filter) => filter.id === filterId) ?? null : null;

  const replaceRow = (row: PopulationFilter) => setByDomain((current) => {
    const list = (current?.[row.domainCode] || []).filter((item) => item.id !== row.id);
    return { ...(current || {}), [row.domainCode]: [...list, row].sort((a, b) => a.filterName.localeCompare(b.filterName)) };
  });
  const dropRow = (row: PopulationFilter) => setByDomain((current) => ({
    ...(current || {}),
    [row.domainCode]: (current?.[row.domainCode] || []).filter((item) => item.id !== row.id),
  }));

  if (!byDomain) return <div className="vs-empty">Loading filters…</div>;

  return (
    <div className="vs-layout">
      <nav className="vs-list" aria-label="Entity types and their filters">
        <input
          className="vs-search"
          type="search"
          value={search}
          placeholder="Search types or filters"
          aria-label="Search types or filters"
          onChange={(event) => setSearch(event.target.value)}
        />
        <div role="tree" aria-label="Population filters">
          <button
            role="treeitem"
            aria-selected={!domainCode}
            className={`vs-list__item${!domainCode ? ' is-selected' : ''}`}
            onClick={() => onSelect(null, null)}
          >
            Every filter
          </button>
          <div className="vs-list__heading">Entity types <span className="vs-list__count">{shownTypes.length}</span></div>
          {shownTypes.length === 0 && <div className="vs-empty vs-empty--tight">No type or filter matches.</div>}
          {shownTypes.map((type) => {
            const list = byDomain[type.domainCode] || [];
            const open = expanded.has(type.domainCode) || (!!words && list.some((filter) => filter.filterName.toLowerCase().includes(words)));
            const isType = domainCode === type.domainCode && !filterId;
            const children = words && !type.domainName.toLowerCase().includes(words)
              ? list.filter((filter) => filter.filterName.toLowerCase().includes(words))
              : list;
            return (
              <div key={type.domainCode} role="group">
                <div className="vs-tree__row">
                  <button
                    type="button"
                    className="vs-tree__toggle"
                    aria-label={`${open ? 'Close' : 'Open'} ${type.domainName}`}
                    aria-expanded={open}
                    onClick={() => toggle(type.domainCode)}
                  >
                    {open ? '▾' : '▸'}
                  </button>
                  <button
                    role="treeitem"
                    aria-selected={isType}
                    aria-expanded={open}
                    className={`vs-list__item${isType ? ' is-selected' : ''}`}
                    onClick={() => { onSelect(type.domainCode, null); setExpanded((current) => new Set([...current, type.domainCode])); }}
                  >
                    <span className="vs-tree__name">{type.domainName}</span>
                    <span className="vs-list__count">{list.length}</span>
                  </button>
                </div>
                {open && (
                  <div className="vs-tree__children">
                    {children.map((filter) => (
                      <button
                        key={filter.id}
                        role="treeitem"
                        aria-selected={filterId === filter.id}
                        className={`vs-list__item${filterId === filter.id ? ' is-selected' : ''}`}
                        onClick={() => onSelect(type.domainCode, filter.id)}
                      >
                        <span className="vs-tree__name">{filter.filterName}</span>
                        {filter.certifiedAt ? <span className="vs-tag">Certified</span> : <span className="vs-tag vs-tag--warn">Not certified</span>}
                      </button>
                    ))}
                    <button
                      className={`vs-list__item vs-list__new${domainCode === type.domainCode && filterId === NEW_FILTER ? ' is-selected' : ''}`}
                      onClick={() => onSelect(type.domainCode, NEW_FILTER)}
                    >
                      + New filter
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </nav>

      <section className="vs-panel">
        {loadError && <div className="vs-error" role="alert">{loadError}</div>}
        {!domainCode ? (
          <FilterOverview types={types} byDomain={byDomain} onSelect={onSelect} />
        ) : filterId === NEW_FILTER || selected ? (
          <FilterEditor
            key={selected?.id ?? `${domainCode}-new`}
            domainCode={domainCode}
            typeName={typeName(domainCode)}
            filter={selected}
            isTenantAdmin={isTenantAdmin}
            onSaved={(row) => { replaceRow(row); onSelect(row.domainCode, row.id); }}
            onChanged={replaceRow}
            onDeleted={(row) => { dropRow(row); onSelect(row.domainCode, null); }}
          />
        ) : filterId ? (
          <div className="vs-empty">That filter no longer exists. Pick one on the left.</div>
        ) : (
          <TypeFilters typeName={typeName(domainCode)} domainCode={domainCode} filters={filters} onSelect={onSelect} />
        )}
      </section>
    </div>
  );
}

function FilterTable({ rows, showType, typeName, onOpen }: {
  rows: PopulationFilter[];
  showType: boolean;
  typeName: (code: string) => string;
  onOpen: (filter: PopulationFilter) => void;
}) {
  return (
    <table className="vs-table vs-table--filters">
      <thead>
        <tr>
          {showType && <th>Entity type</th>}
          <th>Filter</th>
          <th>Asks</th>
          <th>Certified</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((filter) => (
          <tr key={filter.id}>
            {showType && <td>{typeName(filter.domainCode)}</td>}
            <td><button className="vs-link" onClick={() => onOpen(filter)}>{filter.filterName}</button></td>
            <td className="vs-table__wrap">{filterSummary(filter.conditions)}</td>
            <td>{filter.certifiedAt ? shortDate(filter.certifiedAt) : <span className="vs-tag vs-tag--warn">Not certified</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function FilterOverview({ types, byDomain, onSelect }: {
  types: FilterEntityType[];
  byDomain: Record<string, PopulationFilter[]>;
  onSelect: (domainCode: string | null, filterId: string | null) => void;
}) {
  const rows = types.flatMap((type) => byDomain[type.domainCode] || []);
  const certified = rows.filter((filter) => filter.certifiedAt).length;
  const typeName = (code: string) => types.find((type) => type.domainCode === code)?.domainName ?? code;
  return (
    <>
      <div className="vs-panel__head">
        <h2>Every filter</h2>
        <p>
          {rows.length === 0
            ? 'No filters are saved yet. Open an entity type on the left and choose + New filter.'
            : `${rows.length} saved ${rows.length === 1 ? 'filter' : 'filters'}, ${certified} certified. A list of an entity type can open with one of its filters, and a certified filter can join a view scope.`}
        </p>
      </div>
      {rows.length > 0 && <FilterTable rows={rows} showType typeName={typeName} onOpen={(filter) => onSelect(filter.domainCode, filter.id)} />}
    </>
  );
}

function TypeFilters({ typeName, domainCode, filters, onSelect }: {
  typeName: string;
  domainCode: string;
  filters: PopulationFilter[];
  onSelect: (domainCode: string | null, filterId: string | null) => void;
}) {
  return (
    <>
      <div className="vs-panel__head">
        <h2>{typeName}</h2>
        <p>Saved filters over {typeName.toLowerCase()} records. Choose one to see or change what it asks.</p>
      </div>
      {filters.length === 0 ? (
        <div className="vs-empty vs-empty--tight">
          No filters for this type yet. <button className="vs-link" onClick={() => onSelect(domainCode, NEW_FILTER)}>+ New filter</button>
        </div>
      ) : (
        <>
          <FilterTable rows={filters} showType={false} typeName={() => typeName} onOpen={(filter) => onSelect(domainCode, filter.id)} />
          <div className="vs-actions">
            <button className="vs-link" onClick={() => onSelect(domainCode, NEW_FILTER)}>+ New filter</button>
          </div>
        </>
      )}
    </>
  );
}

function FilterEditor({ domainCode, typeName, filter, isTenantAdmin, onSaved, onChanged, onDeleted }: {
  domainCode: string;
  typeName: string;
  filter: PopulationFilter | null;
  isTenantAdmin: boolean;
  onSaved: (row: PopulationFilter) => void;
  onChanged: (row: PopulationFilter) => void;
  onDeleted: (row: PopulationFilter) => void;
}) {
  const [name, setName] = useState(filter?.filterName ?? '');
  const [code, setCode] = useState(filter?.populationCode ?? '');
  const [description, setDescription] = useState(filter?.description ?? '');
  const [conditions, setConditions] = useState<ComplianceCondition[]>(() => (filter ? conditionsFromInput(filter.conditions) : []));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [domains, setDomains] = useState<Domain[]>([]);
  const [relationshipTypes, setRelationshipTypes] = useState<RelationshipTypeOpt[]>([]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      graphqlQuery<{ domainTypes: Domain[] }>(`query FilterDomainNames { domainTypes { domainCode domainName } }`, {}, 'cache-first'),
      graphqlQuery<{ relationshipTypes: RelationshipTypeOpt[] }>(RELATIONSHIP_TYPES_QUERY, {}, 'cache-first'),
    ]).then(([dom, rel]) => {
      if (cancelled) return;
      setDomains(dom.data?.domainTypes || []);
      setRelationshipTypes(rel.data?.relationshipTypes || []);
    });
    return () => { cancelled = true; };
  }, []);

  const input = useMemo(() => conditionsToInput(conditions), [conditions]);
  const changed = !filter
    || name.trim() !== filter.filterName
    || (code.trim() || null) !== (filter.populationCode || null)
    || (description.trim() || null) !== (filter.description || null)
    || !sameConditions(input, filter.conditions);
  const certified = !!filter?.certifiedAt;

  const save = async () => {
    setBusy(true);
    setError(null);
    const res = await graphqlMutation<{ savePopulationFilter: { filter: PopulationFilter | null; errors: Array<{ message: string }> } }>(
      SAVE_POPULATION_FILTER_MUTATION,
      { id: filter?.id ?? null, input: { domainCode, filterName: name.trim(), populationCode: code.trim() || null, description: description.trim() || null, conditions: input } },
    );
    setBusy(false);
    const message = errorText(res.error) || res.data?.savePopulationFilter.errors.map((e) => e.message).join(' ');
    const row = res.data?.savePopulationFilter.filter;
    if (message || !row) { setError(message || 'Could not save the filter.'); return; }
    onSaved(row);
  };

  const certify = async () => {
    if (!filter) return;
    setBusy(true);
    setError(null);
    const res = await graphqlMutation<{ certifyPopulationFilter: { filter: PopulationFilter | null; errors: Array<{ message: string }> } }>(
      CERTIFY_POPULATION_FILTER_MUTATION, { id: filter.id, note: note.trim() || null },
    );
    setBusy(false);
    const message = errorText(res.error) || res.data?.certifyPopulationFilter.errors.map((e) => e.message).join(' ');
    const row = res.data?.certifyPopulationFilter.filter;
    if (message || !row) { setError(message || 'Could not certify the filter.'); return; }
    setNote('');
    onChanged(row);
  };

  const withdraw = async () => {
    if (!filter) return;
    setBusy(true);
    setError(null);
    const res = await graphqlMutation<{ withdrawPopulationCertification: { filter: PopulationFilter | null; errors: Array<{ message: string }> } }>(
      WITHDRAW_POPULATION_CERTIFICATION_MUTATION, { id: filter.id },
    );
    setBusy(false);
    const message = errorText(res.error) || res.data?.withdrawPopulationCertification.errors.map((e) => e.message).join(' ');
    const row = res.data?.withdrawPopulationCertification.filter;
    if (message || !row) { setError(message || 'Could not withdraw the certification.'); return; }
    onChanged(row);
  };

  const remove = async () => {
    if (!filter || !window.confirm(`Delete the filter "${filter.filterName}"? Views that use it will show every record.`)) return;
    setBusy(true);
    setError(null);
    const res = await graphqlMutation<{ deletePopulationFilter: { success: boolean; errors: Array<{ message: string }> } }>(
      DELETE_POPULATION_FILTER_MUTATION, { id: filter.id },
    );
    setBusy(false);
    const message = errorText(res.error) || res.data?.deletePopulationFilter.errors.map((e) => e.message).join(' ');
    if (message) { setError(message); return; }
    onDeleted(filter);
  };

  // Why Certify cannot be pressed, in the order a person would fix it.
  const certifyBlocked = !isTenantAdmin
    ? 'Only a tenant administrator can certify or withdraw a population. Ask one to certify this filter.'
    : changed
      ? 'Save the change to the filter first, then certify it.'
      : !filter?.populationCode || !filter?.description
        ? 'Give the filter a Code and a Description, and save, before certifying. The assistant reads both.'
        : null;

  return (
    <>
      <div className="vs-panel__head">
        <h2>{filter ? filter.filterName : `New ${typeName.toLowerCase()} filter`}</h2>
        <p>Records of {typeName.toLowerCase()} that meet these conditions. A list opened with this filter shows only them.</p>
      </div>

      <section className="vs-section" aria-label="Definition">
        <h3>Definition</h3>
        <div className="vs-form">
          <label>Name<input value={name} onChange={(event) => { setName(event.target.value); if (!filter && (!code || code === suggestPopulationCode(name))) setCode(suggestPopulationCode(event.target.value)); }} placeholder="Active EU funds" /></label>
          <label>Code<input value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder="ACTIVE_EU_FUNDS" /></label>
          <label className="vs-form__wide">Description<input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What this population means (the assistant reads this)" /></label>
        </div>
      </section>

      <section className="vs-section" aria-label="Conditions">
        <h3>Conditions</h3>
        <p className="vs-note vs-note--top">{filterSummary(input)}</p>
        <ConditionGroup
          appliesTo="BASE"
          conditions={conditions}
          rootDomainCode={domainCode}
          domainLabel={typeName}
          relationshipTypes={relationshipTypes}
          domains={domains}
          onCommit={setConditions}
        />
      </section>

      {filter && (
        <section className="vs-section" aria-label="Certification">
          <h3>Certification</h3>
          <p className="vs-status" role="status">
            {certified
              ? `Certified ${shortDate(filter.certifiedAt)}${filter.certificationNote ? `: ${filter.certificationNote}` : ''}. It can join a view scope.`
              : 'Not certified. It narrows a list that opens with it, but cannot join a view scope until a tenant administrator certifies it.'}
          </p>
          {certified && changed && <p className="vs-note">Saving this change withdraws the certification.</p>}
          <div className="vs-actions">
            {certified ? (
              <button className="vs-button vs-button--quiet" disabled={busy || !isTenantAdmin} onClick={withdraw}>Withdraw certification</button>
            ) : (
              <>
                <input className="vs-input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Note (optional)" aria-label="Certification note" disabled={!!certifyBlocked} />
                <button className="vs-button vs-button--quiet" disabled={busy || !!certifyBlocked} onClick={certify}>Certify</button>
              </>
            )}
          </div>
          {(certified ? !isTenantAdmin : !!certifyBlocked) && (
            <p className="vs-note">{certified ? 'Only a tenant administrator can certify or withdraw a population.' : certifyBlocked}</p>
          )}
        </section>
      )}

      {error && <div className="vs-error" role="alert">{error}</div>}
      <div className="vs-actions">
        <span className="vs-actions__spacer" />
        {filter && <button className="vs-button vs-button--danger" disabled={busy} onClick={remove}>Delete filter</button>}
        <button className="vs-button" disabled={busy || !changed || !name.trim()} onClick={save}>{busy ? 'Saving…' : 'Save filter'}</button>
      </div>
    </>
  );
}
