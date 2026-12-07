'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ConditionGroup, type ComplianceCondition, type Domain, type RelationshipTypeOpt } from '@/components/forms/ComplianceRuleForm';
import { PREVIEW_QUERY, conditionInput, type PreviewResult } from '@/components/forms/CompliancePopulationPreview';
import { attributeValueKey } from '@/components/forms/ComplianceAttributeSelect';
import { Derived } from '@/components/detail/DerivedValue';
import { InspectValue, attrBind } from '@/components/detail/InspectValue';
import { DOMAIN_TYPES_QUERY, RELATIONSHIP_TYPES_QUERY, graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { domainHref } from '@/lib/domain-routes';
import { scopeHref, viewHref } from '@/lib/views-page';
import { relationshipInScope, useClientDomainCodes } from '@/lib/client-entity-types';
import { useTemporalStore } from '@/lib/store';
import { usePublishPageData, usePublishTabs, type TabPayload } from '@/lib/view-context';
import {
  ALL_POPULATION_FILTERS_QUERY,
  CERTIFY_POPULATION_FILTER_MUTATION,
  DELETE_POPULATION_FILTER_MUTATION,
  POPULATION_FILTER_USES_QUERY,
  SAVE_POPULATION_FILTER_MUTATION,
  WITHDRAW_POPULATION_CERTIFICATION_MUTATION,
  conditionsFromInput,
  conditionsToInput,
  filterSummary,
  sameConditions,
  suggestPopulationCode,
  type PopulationFilter,
  type PopulationFilterUses,
} from '@/lib/population-filters';

/**
 * Tools, Views, Population filters: every saved population filter of the
 * client, across entity types. The tree picks one (entity type, then filter);
 * its tabs show what it selects (Definition), the records it selects now
 * (Records) and what reads it (Used by). A view's Filter control builds and
 * picks the same filters.
 *
 * Matching is never done here: Records runs the filter through the evaluator's
 * preview (compliance.preview_population), as of the person's dates.
 */

type Tab = 'definition' | 'records' | 'uses';
const TABS: Tab[] = ['definition', 'records', 'uses'];
const NEW = 'new';

export const FILTER_TAB_INFO: Record<Tab, { label: string; purpose: string; howToRead?: string }> = {
  definition: {
    label: 'Definition',
    purpose: 'What the filter selects: its name, its code for the assistant, what it means, and the conditions a record must meet; and whether it is certified.',
    howToRead: 'A record is selected when it meets every condition of any one group (groups are joined by OR). Only a certified filter can join a view scope; changing the conditions withdraws the certification.',
  },
  records: {
    label: 'Records',
    purpose: 'Which records the saved filter selects now, as of the As Of and Known dates.',
    howToRead: 'Matched by the same evaluator rules and view scopes use. Values read through a related record are that record\'s.',
  },
  uses: {
    label: 'Used by',
    purpose: 'What reads the filter: the saved views that open with it and the view scopes that narrow lists by it, so a person knows what changes when it is edited or deleted.',
    howToRead: 'Deleting a filter leaves its views unfiltered. A filter a view scope uses cannot be deleted until it is taken out of the scope.',
  },
};

const ATTRIBUTE_NAMES_QUERY = `query FilterAttributeNames { attributeRegister { attributeCode attributeName domainCode } }`;

interface DomainType { domainCode: string; domainName: string; isActive: boolean }
interface Draft { filterName: string; populationCode: string; description: string; conditions: ComplianceCondition[] }

const draftOf = (filter: PopulationFilter | null): Draft => ({
  filterName: filter?.filterName ?? '',
  populationCode: filter?.populationCode ?? '',
  description: filter?.description ?? '',
  conditions: filter ? conditionsFromInput(filter.conditions) : [],
});

const errorOf = (result: { error?: any; data?: any }, key: string): string | null =>
  result.error?.message || result.data?.[key]?.errors?.map((e: { message: string }) => e.message).join(' ') || null;

const dateLabel = (value?: string | null) => (value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export function PopulationFilters() {
  const router = useRouter();
  const pathname = usePathname() || '/views';
  const params = useSearchParams();
  const item = params.get('filter');
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'definition';
  const newType = params.get('type') || '';

  const [allFilters, setFilters] = useState<PopulationFilter[] | null>(null);
  const [allDomains, setDomains] = useState<DomainType[]>([]);
  const [allRelationshipTypes, setRelationshipTypes] = useState<RelationshipTypeOpt[]>([]);
  const [allBuilderDomains, setBuilderDomains] = useState<Domain[]>([]);
  // Only the entity types the client uses, and their filters and links (lib/client-entity-types.ts).
  const scope = useClientDomainCodes();
  const inScope = useCallback((code: string) => !scope || scope.has(code), [scope]);
  const filters = useMemo(
    () => (allFilters && scope !== undefined ? allFilters.filter((f) => inScope(f.domainCode)) : null),
    [allFilters, scope, inScope],
  );
  const domains = useMemo(() => allDomains.filter((d) => inScope(d.domainCode)), [allDomains, inScope]);
  const builderDomains = useMemo(() => allBuilderDomains.filter((d) => inScope(d.domainCode)), [allBuilderDomains, inScope]);
  const relationshipTypes = useMemo(
    () => allRelationshipTypes.filter((r) => relationshipInScope(r, scope ?? null)),
    [allRelationshipTypes, scope],
  );
  const [names, setNames] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  const go = useCallback((next: { filter?: string | null; tab?: Tab; type?: string | null }) => {
    const url = new URLSearchParams(params.toString());
    const set = (key: string, value: string | null | undefined) => (value ? url.set(key, value) : url.delete(key));
    if ('filter' in next) set('filter', next.filter);
    if ('tab' in next) set('tab', next.tab === 'definition' ? null : next.tab);
    if ('type' in next) set('type', next.type);
    router.replace(`${pathname}${url.toString() ? `?${url}` : ''}`, { scroll: false });
  }, [params, pathname, router]);

  const load = useCallback(async () => {
    const result = await graphqlQuery<{ populationFilters: PopulationFilter[] }>(ALL_POPULATION_FILTERS_QUERY, {}, 'network-only');
    if (result.error) setError(result.error.message);
    setFilters(result.data?.populationFilters ?? []);
  }, []);

  useEffect(() => {
    void load();
    Promise.all([
      graphqlQuery<{ domainTypes: Array<DomainType & Domain> }>(DOMAIN_TYPES_QUERY, {}, 'cache-first'),
      graphqlQuery<{ relationshipTypes: RelationshipTypeOpt[] }>(RELATIONSHIP_TYPES_QUERY, {}, 'cache-first'),
      graphqlQuery<{ attributeRegister: Array<{ attributeCode: string; attributeName: string }> }>(ATTRIBUTE_NAMES_QUERY, {}, 'cache-first'),
    ]).then(([dom, rel, attrs]) => {
      const active = (dom.data?.domainTypes ?? []).filter((d) => d.isActive);
      setBuilderDomains(dom.data?.domainTypes ?? []);
      setDomains([...active].sort((a, b) => a.domainName.localeCompare(b.domainName)));
      setRelationshipTypes(rel.data?.relationshipTypes ?? []);
      setNames(Object.fromEntries((attrs.data?.attributeRegister ?? []).map((a) => [a.attributeCode, a.attributeName])));
    });
  }, [load]);

  const domainName = useCallback((code: string) => domains.find((d) => d.domainCode === code)?.domainName ?? code, [domains]);
  const nameOf = useCallback((code: string) => names[code] ?? code, [names]);

  // The tree: entity types that have filters, each with its filters, narrowed by the search.
  const groups = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const byType = new Map<string, PopulationFilter[]>();
    for (const filter of filters ?? []) {
      const hit = !needle
        || filter.filterName.toLowerCase().includes(needle)
        || (filter.populationCode ?? '').toLowerCase().includes(needle)
        || domainName(filter.domainCode).toLowerCase().includes(needle);
      if (hit) byType.set(filter.domainCode, [...(byType.get(filter.domainCode) ?? []), filter]);
    }
    return [...byType.entries()]
      .map(([code, list]) => ({ code, name: domainName(code), filters: list }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [filters, search, domainName]);

  const selected = (filters ?? []).find((f) => f.id === item) ?? null;
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggle = (code: string) => setClosed((current) => {
    const next = new Set(current);
    if (next.has(code)) next.delete(code); else next.add(code);
    return next;
  });

  // The assistant reads the list of every filter, whatever is open.
  usePublishPageData(filters ? {
    page: 'Filters',
    filtersByEntityType: groups.map((g) => ({
      entityType: g.name,
      filters: g.filters.map((f) => ({ name: f.filterName, code: f.populationCode ?? null, certified: !!f.certifiedAt })),
    })),
    selectedFilter: selected?.filterName ?? null,
  } : null);

  if (filters === null) return <div className="vs-empty">Loading filters…</div>;

  return (
    <div className="vs-layout fl-layout">
      <nav className="vs-list fl-tree" aria-label="Filters">
        <input
          className="fl-search"
          type="search"
          value={search}
          placeholder="Search filters"
          aria-label="Search filters"
          onChange={(event) => setSearch(event.target.value)}
        />
        <div role="tree" aria-label="Filters by entity type">
          {groups.length === 0 && <div className="vs-empty fl-tree__none">{search ? 'No filter matches.' : 'No filters yet.'}</div>}
          {groups.map((group) => {
            const open = !closed.has(group.code) || !!search;
            return (
              <div key={group.code} role="treeitem" aria-expanded={open} aria-selected={false}>
                <button type="button" className="vs-list__item fl-tree__type" onClick={() => toggle(group.code)}>
                  <span className="fl-tree__caret" aria-hidden>{open ? '▾' : '▸'}</span>
                  <span className="fl-tree__name">{group.name}</span>
                  <Derived
                    name={`${group.name} filters`}
                    how={() => ({
                      title: `${group.name} filters`,
                      value: String(group.filters.length),
                      formula: `The saved population filters of the ${group.name} entity type${search ? ' that match the search' : ''}.`,
                      rows: group.filters.map((f) => ({ label: f.filterName, value: f.certifiedAt ? 'Certified' : 'Not certified' })),
                    })}
                  >
                    <span className="vs-list__count">{group.filters.length}</span>
                  </Derived>
                </button>
                {open && (
                  <div role="group">
                    {group.filters.map((filter) => (
                      <button
                        key={filter.id}
                        type="button"
                        role="treeitem"
                        aria-selected={filter.id === item}
                        className={`vs-list__item fl-tree__filter${filter.id === item ? ' is-selected' : ''}`}
                        onClick={() => go({ filter: filter.id, type: null })}
                      >
                        <span className="fl-tree__name">{filter.filterName}</span>
                        {filter.certifiedAt ? <span className="vs-tag fl-tag--ok">Certified</span> : <span className="vs-tag">Not certified</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <button type="button" className={`vs-list__item vs-list__new${item === NEW ? ' is-selected' : ''}`} onClick={() => go({ filter: NEW, tab: 'definition' })}>
          + New filter
        </button>
      </nav>

      <section className="vs-panel">
        {error && <div className="attr-table-error">{error}</div>}
        {item === NEW ? (
          <FilterPanel
            key={`new-${newType}`}
            filter={null}
            newType={newType}
            tab="definition"
            domains={domains}
            builderDomains={builderDomains}
            relationshipTypes={relationshipTypes}
            domainName={domainName}
            nameOf={nameOf}
            onTab={() => undefined}
            onType={(code) => go({ type: code })}
            onSaved={async (saved) => { await load(); go({ filter: saved.id, type: null, tab: 'definition' }); }}
            onDeleted={async () => { await load(); go({ filter: null }); }}
          />
        ) : selected ? (
          <FilterPanel
            key={selected.id}
            filter={selected}
            newType=""
            tab={tab}
            domains={domains}
            builderDomains={builderDomains}
            relationshipTypes={relationshipTypes}
            domainName={domainName}
            nameOf={nameOf}
            onTab={(next) => go({ tab: next })}
            onType={() => undefined}
            onSaved={async () => { await load(); }}
            onDeleted={async () => { await load(); go({ filter: null, tab: 'definition' }); }}
          />
        ) : (
          <div className="vs-panel__head">
            <h2>Filters</h2>
            <p>
              {item ? 'That filter no longer exists. ' : ''}
              Choose a filter on the left to see what it selects, the records it selects now and what uses it, or choose + New filter.
              A view&apos;s Filter control, under Views, builds and picks the same filters.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function FilterPanel({
  filter, newType, tab, domains, builderDomains, relationshipTypes, domainName, nameOf, onTab, onType, onSaved, onDeleted,
}: {
  filter: PopulationFilter | null;
  newType: string;
  tab: Tab;
  domains: DomainType[];
  builderDomains: Domain[];
  relationshipTypes: RelationshipTypeOpt[];
  domainName: (code: string) => string;
  nameOf: (code: string) => string;
  onTab: (tab: Tab) => void;
  onType: (code: string) => void;
  onSaved: (saved: PopulationFilter) => Promise<void>;
  onDeleted: () => Promise<void>;
}) {
  const domainCode = filter?.domainCode ?? newType;
  const [uses, setUses] = useState<PopulationFilterUses | null>(null);
  const [records, setRecords] = useState<PreviewResult | null>(null);
  const [recordsError, setRecordsError] = useState<string | null>(null);
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);

  // What reads the filter: read with the filter, since Definition warns before a delete.
  useEffect(() => {
    if (!filter) return;
    let live = true;
    graphqlQuery<{ populationFilterUses: PopulationFilterUses }>(POPULATION_FILTER_USES_QUERY, { id: filter.id }, 'network-only')
      .then((result) => { if (live) setUses(result.data?.populationFilterUses ?? { views: [], scopes: [] }); });
    return () => { live = false; };
  }, [filter]);

  // The records it selects: read when Records is first opened, and again when the dates or the saved conditions change.
  const conditionsKey = filter ? JSON.stringify(filter.conditions) : '';
  const [recordsWanted, setRecordsWanted] = useState(tab === 'records');
  useEffect(() => { if (tab === 'records') setRecordsWanted(true); }, [tab]);
  const [limit, setLimit] = useState(50);
  useEffect(() => {
    if (!filter || !recordsWanted) return;
    let live = true;
    setRecordsError(null);
    const rows = conditionsFromInput(filter.conditions).filter((c) => c.attributeCode);
    if (!rows.length) { setRecords({ total: 0, scanned: 0, truncated: false, rows: [] }); return; }
    graphqlQuery<{ compliancePopulationPreview: PreviewResult }>(PREVIEW_QUERY, {
      input: {
        domainCode: filter.domainCode,
        conditions: rows.map((c, i) => conditionInput(c, i + 1)),
        offset: 0,
        limit,
        asOfDate: asOfDate || null,
        knowledgeDate: knowledgeDate || null,
      },
    }, 'network-only').then((result) => {
      if (!live) return;
      if (result.error || !result.data?.compliancePopulationPreview) {
        setRecordsError(result.error?.message || 'Could not read the records this filter selects.');
        setRecords(null);
      } else setRecords(result.data.compliancePopulationPreview);
    });
    return () => { live = false; };
  }, [filter, conditionsKey, recordsWanted, limit, asOfDate, knowledgeDate]);

  const columns = useMemo(() => {
    const seen = new Map<string, { key: string; code: string; related: boolean; label: string }>();
    for (const c of filter ? conditionsFromInput(filter.conditions) : []) {
      if (!c.attributeCode) continue;
      const key = attributeValueKey(c.attributePath, c.attributeCode);
      const related = (c.attributePath ?? []).length > 0;
      if (!seen.has(key)) seen.set(key, { key, code: c.attributeCode, related, label: `${nameOf(c.attributeCode)}${related ? ' (related)' : ''}` });
    }
    return [...seen.values()];
  }, [filter, nameOf]);

  const summary = filter ? filterSummary(filter.conditions, nameOf) : '';
  const usedByCount = uses ? uses.views.length + uses.scopes.length : null;

  // Every tab is published, open or not, from the same variables each tab draws (docs/SURFACE_TABS.md).
  const published: Record<string, TabPayload | null> = filter ? {
    definition: {
      ...FILTER_TAB_INFO.definition,
      data: {
        filter: filter.filterName,
        entityType: domainName(filter.domainCode),
        code: filter.populationCode ?? null,
        description: filter.description ?? null,
        conditions: summary,
        certified: filter.certifiedAt ? `Certified ${dateLabel(filter.certifiedAt)}${filter.certificationNote ? `: ${filter.certificationNote}` : ''}` : 'Not certified',
      },
    },
    records: {
      ...FILTER_TAB_INFO.records,
      data: records ? {
        asOf: asOfDate,
        known: knowledgeDate,
        recordsSelected: records.total,
        firstRecords: records.rows.slice(0, 20).map((r) => r.entityName || r.entityCode),
      } : null,
    },
    uses: {
      ...FILTER_TAB_INFO.uses,
      data: uses ? {
        views: uses.views.map((v) => `${v.viewName} (${domainName(v.domainCode)})`),
        viewScopes: uses.scopes.map((s) => `${s.scopeName}${s.isActive ? '' : ' (off)'}`),
      } : null,
    },
  } : {};
  usePublishTabs(published);

  return (
    <>
      <div className="vs-panel__head fl-head">
        <h2>{filter ? filter.filterName : 'New filter'}</h2>
        {filter && (
          <p>
            {domainName(filter.domainCode)} · {filter.certifiedAt
              ? <span className="vs-tag fl-tag--ok">Certified {dateLabel(filter.certifiedAt)}</span>
              : <span className="vs-tag">Not certified</span>}
          </p>
        )}
      </div>

      {filter && (
        <div className="da-tabs" role="tablist" aria-label="Filter">
          {TABS.map((key) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => onTab(key)}>
              {FILTER_TAB_INFO[key].label}
              {key === 'uses' && usedByCount !== null && (
                <>
                  {' '}
                  <Derived
                    name="Uses"
                    how={() => ({
                      title: 'What uses this filter',
                      value: String(usedByCount),
                      formula: 'The saved views that open with this filter, plus the view scopes that narrow lists by it.',
                      rows: [
                        ...(uses?.views ?? []).map((v) => ({ label: v.viewName, sub: `View · ${domainName(v.domainCode)}`, value: 'Opens with it' })),
                        ...(uses?.scopes ?? []).map((s) => ({ label: s.scopeName, sub: 'View scope', value: s.isActive ? 'Narrows by it' : 'Off' })),
                      ],
                    })}
                  >
                    <span className="vs-list__count">({usedByCount})</span>
                  </Derived>
                </>
              )}
            </button>
          ))}
        </div>
      )}

      {(!filter || tab === 'definition') && (
        <Definition
          filter={filter}
          domainCode={domainCode}
          domains={domains}
          builderDomains={builderDomains}
          relationshipTypes={relationshipTypes}
          domainName={domainName}
          uses={uses}
          onType={onType}
          onSaved={onSaved}
          onDeleted={onDeleted}
        />
      )}

      {filter && tab === 'records' && (
        <div className="fl-records">
          {recordsError && <div className="attr-table-error">{recordsError}</div>}
          {!records && !recordsError && <div className="vs-empty">Reading the records this filter selects…</div>}
          {records && (
            <>
              <p className="fl-lead">
                <Derived
                  name="Records selected"
                  how={() => ({
                    title: 'Records selected',
                    value: String(records.total),
                    formula: `The ${domainName(filter.domainCode)} records that meet every condition of at least one group of "${filter.filterName}", as of ${asOfDate}${knowledgeDate && knowledgeDate !== asOfDate ? `, known at ${knowledgeDate}` : ''}.`,
                    rows: records.rows.slice(0, 50).map((r) => ({ label: r.entityName || r.entityCode, sub: r.entityCode, value: 'Selected' })),
                    more: Math.max(0, records.total - Math.min(50, records.rows.length)),
                  })}
                >
                  <strong>{records.total}</strong>
                </Derived>
                {' '}{domainName(filter.domainCode).toLowerCase()} records selected, as of {asOfDate}. Conditions: {summary}.
              </p>
              {records.rows.length === 0 ? (
                <div className="vs-empty">No record meets these conditions as of these dates.</div>
              ) : (
                <div className="fl-table-frame">
                  <table className="vs-table fl-table">
                    <thead>
                      <tr>
                        <th>Record</th>
                        {columns.map((col) => <th key={col.key}>{col.label}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {records.rows.map((row) => (
                        <tr key={row.entityId}>
                          <td>
                            <Link href={`${domainHref(filter.domainCode)}/${row.entityId}`}>{row.entityName || row.entityCode}</Link>
                            {row.entityName && <div className="fl-sub">{row.entityCode}</div>}
                          </td>
                          {columns.map((col) => {
                            const value = row.values?.[col.key];
                            const text = value == null || value === '' ? '—' : String(value);
                            return (
                              <td key={col.key}>
                                {col.related ? (
                                  <Derived
                                    name={col.label}
                                    how={() => ({
                                      title: `${col.label} of ${row.entityName || row.entityCode}`,
                                      value: text,
                                      formula: `Read from the record related to ${row.entityName || row.entityCode} along the filter's relationship path, as the evaluator reads it for this condition.`,
                                    })}
                                  >
                                    {text}
                                  </Derived>
                                ) : (
                                  <InspectValue bind={attrBind(row.entityId, filter.domainCode, col.code, nameOf(col.code), row.entityName)} value={text}>
                                    {text}
                                  </InspectValue>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {records.total > records.rows.length && (
                <button type="button" className="vs-link fl-more" onClick={() => setLimit((n) => n + 50)}>
                  Show more ({records.total - records.rows.length} not shown)
                </button>
              )}
            </>
          )}
        </div>
      )}

      {filter && tab === 'uses' && (
        <div className="fl-uses">
          {!uses && <div className="vs-empty">Reading what uses this filter…</div>}
          {uses && (
            <>
              <section className="fl-section">
                <h3>Views that open with it</h3>
                {uses.views.length === 0 ? (
                  <p className="vs-note">No saved view opens with this filter.</p>
                ) : (
                  <ul className="fl-list">
                    {uses.views.map((v) => (
                      <li key={v.id}>
                        <Link href={viewHref(v.domainCode, v.id)}>{v.viewName}</Link>
                        <span className="fl-sub"> on {domainName(v.domainCode)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="fl-section">
                <h3>View scopes that narrow by it</h3>
                {uses.scopes.length === 0 ? (
                  <p className="vs-note">No view scope narrows by this filter.</p>
                ) : (
                  <ul className="fl-list">
                    {uses.scopes.map((s) => (
                      <li key={s.id}>
                        <Link href={scopeHref(s.id)}>{s.scopeName}</Link>
                        {!s.isActive && <span className="vs-tag">Off</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      )}
    </>
  );
}

function Definition({
  filter, domainCode, domains, builderDomains, relationshipTypes, domainName, uses, onType, onSaved, onDeleted,
}: {
  filter: PopulationFilter | null;
  domainCode: string;
  domains: DomainType[];
  builderDomains: Domain[];
  relationshipTypes: RelationshipTypeOpt[];
  domainName: (code: string) => string;
  uses: PopulationFilterUses | null;
  onType: (code: string) => void;
  onSaved: (saved: PopulationFilter) => Promise<void>;
  onDeleted: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(filter));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const rows = conditionsToInput(draft.conditions);
  // The saved conditions as the builder would send them, so an untouched filter is not "changed".
  const savedRows = useMemo(() => (filter ? conditionsToInput(conditionsFromInput(filter.conditions)) : []), [filter]);
  const conditionsChanged = !sameConditions(rows, savedRows);
  const changed = !filter
    || draft.filterName.trim() !== filter.filterName
    || draft.populationCode.trim() !== (filter.populationCode ?? '')
    || draft.description.trim() !== (filter.description ?? '')
    || conditionsChanged;

  const save = async (): Promise<PopulationFilter | null> => {
    setFailed(null);
    setMessage(null);
    if (!domainCode) { setFailed('Choose the entity type the filter selects from.'); return null; }
    if (!draft.filterName.trim()) { setFailed('Give the filter a name.'); return null; }
    const result = await graphqlMutation<{ savePopulationFilter: { filter: PopulationFilter | null; errors: Array<{ message: string }> } }>(
      SAVE_POPULATION_FILTER_MUTATION,
      {
        id: filter?.id ?? null,
        input: {
          domainCode,
          filterName: draft.filterName.trim(),
          populationCode: draft.populationCode.trim() || null,
          description: draft.description.trim() || null,
          conditions: rows,
        },
      },
    );
    const problem = errorOf(result, 'savePopulationFilter');
    const saved = result.data?.savePopulationFilter?.filter ?? null;
    if (problem || !saved) { setFailed(problem || 'The filter was not saved.'); return null; }
    return saved;
  };

  const onSave = async () => {
    setBusy(true);
    const saved = await save();
    setBusy(false);
    if (saved) {
      setMessage(filter?.certifiedAt && conditionsChanged ? 'Saved. Changing the conditions withdrew the certification.' : 'Saved.');
      await onSaved(saved);
    }
  };

  const certify = async () => {
    if (!filter) return;
    if (!draft.populationCode.trim() || !draft.description.trim()) {
      setFailed('A certified filter needs a code and a description: the assistant asks for it by its code and reads what it means.');
      return;
    }
    setBusy(true);
    const saved = changed ? await save() : filter;
    if (!saved) { setBusy(false); return; }
    const result = await graphqlMutation<{ certifyPopulationFilter: { filter: PopulationFilter | null; errors: Array<{ message: string }> } }>(
      CERTIFY_POPULATION_FILTER_MUTATION, { id: saved.id, note: note.trim() || null },
    );
    setBusy(false);
    const problem = errorOf(result, 'certifyPopulationFilter');
    if (problem) { setFailed(problem); return; }
    setNote('');
    setMessage('Certified.');
    await onSaved(result.data?.certifyPopulationFilter?.filter ?? saved);
  };

  const withdraw = async () => {
    if (!filter) return;
    setBusy(true);
    const result = await graphqlMutation<{ withdrawPopulationCertification: { filter: PopulationFilter | null; errors: Array<{ message: string }> } }>(
      WITHDRAW_POPULATION_CERTIFICATION_MUTATION, { id: filter.id },
    );
    setBusy(false);
    const problem = errorOf(result, 'withdrawPopulationCertification');
    if (problem) { setFailed(problem); return; }
    setMessage('Certification withdrawn.');
    await onSaved(result.data?.withdrawPopulationCertification?.filter ?? filter);
  };

  const remove = async () => {
    if (!filter) return;
    const views = uses?.views.length ?? 0;
    const warning = views ? ` ${views} saved view${views === 1 ? '' : 's'} that open with it will show every record.` : '';
    if (!window.confirm(`Delete the filter "${filter.filterName}"?${warning}`)) return;
    setBusy(true);
    const result = await graphqlMutation<{ deletePopulationFilter: { success: boolean; errors: Array<{ message: string }> } }>(
      DELETE_POPULATION_FILTER_MUTATION, { id: filter.id },
    );
    setBusy(false);
    const problem = errorOf(result, 'deletePopulationFilter');
    if (problem) { setFailed(problem); return; }
    await onDeleted();
  };

  return (
    <div className="fl-definition">
      <div className="vs-form">
        {!filter && (
          <label className="vs-form__wide">
            Entity type
            <select className="fl-select" value={domainCode} onChange={(event) => onType(event.target.value)}>
              <option value="">Choose the entity type it selects from</option>
              {domains.map((d) => <option key={d.domainCode} value={d.domainCode}>{d.domainName}</option>)}
            </select>
          </label>
        )}
        <label>
          Name
          <input
            value={draft.filterName}
            placeholder="e.g. Active EU funds"
            onChange={(event) => {
              const name = event.target.value;
              setDraft((d) => ({ ...d, filterName: name, populationCode: !d.populationCode || d.populationCode === suggestPopulationCode(d.filterName) ? suggestPopulationCode(name) : d.populationCode }));
            }}
          />
        </label>
        <label>
          Code
          <input value={draft.populationCode} placeholder="Code for the assistant" onChange={(event) => setDraft((d) => ({ ...d, populationCode: event.target.value.toUpperCase() }))} />
        </label>
        <label className="vs-form__wide">
          Description
          <input value={draft.description} placeholder="What this population means (the assistant reads this)" onChange={(event) => setDraft((d) => ({ ...d, description: event.target.value }))} />
        </label>
      </div>

      <section className="fl-section">
        <h3>Conditions</h3>
        {domainCode ? (
          <ConditionGroup
            appliesTo="BASE"
            conditions={draft.conditions}
            rootDomainCode={domainCode}
            domainLabel={domainName(domainCode)}
            relationshipTypes={relationshipTypes}
            domains={builderDomains}
            onCommit={(next) => setDraft((d) => ({ ...d, conditions: next }))}
          />
        ) : (
          <p className="vs-note">Choose the entity type first; the conditions are built over its attributes and related records.</p>
        )}
      </section>

      {filter && (
        <section className="fl-section">
          <h3>Certification</h3>
          {filter.certifiedAt ? (
            <p className="vs-note">
              Certified {dateLabel(filter.certifiedAt)}{filter.certificationNote ? `: ${filter.certificationNote.trim().replace(/[.\s]+$/, '')}` : ''}. Changing the conditions withdraws it.
            </p>
          ) : (
            <div className="fl-certify">
              <input value={note} placeholder="Note (optional)" aria-label="Certification note" onChange={(event) => setNote(event.target.value)} />
              <span className="vs-note">Only a certified filter can join a view scope. Certifying is for an administrator.</span>
            </div>
          )}
        </section>
      )}

      {failed && <div className="attr-table-error">{failed}</div>}
      {message && <div className="vs-note" role="status">{message}</div>}

      <div className="vs-actions">
        <button type="button" className="vs-button" disabled={busy || !changed} onClick={() => { void onSave(); }}>
          {busy ? 'Saving…' : filter ? 'Save changes' : 'Save filter'}
        </button>
        {filter && (filter.certifiedAt
          ? <button type="button" className="vs-link" disabled={busy} onClick={() => { void withdraw(); }}>Withdraw certification</button>
          : <button type="button" className="vs-link" disabled={busy} onClick={() => { void certify(); }}>Certify</button>)}
        <span className="vs-actions__spacer" />
        {filter && <button type="button" className="vs-button vs-button--danger" disabled={busy} onClick={() => { void remove(); }}>Delete filter</button>}
      </div>
    </div>
  );
}
