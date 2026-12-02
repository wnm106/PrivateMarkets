'use client';

import { useEffect, useMemo, useState } from 'react';
import { DOMAIN_TYPES_QUERY, ME_QUERY, graphqlQuery } from '@/lib/graphql';
import { usePublishTabs, useWarmTabs } from '@/lib/view-context';
import { PopulationFilters, POPULATION_FILTERS_TAB_INFO, type FilterEntityType } from '@/components/filters/PopulationFilters';
import { ViewScopes, VIEW_SCOPES_TAB_INFO } from '@/components/filters/ViewScopes';

/**
 * Filters: the saved populations that narrow lists, and the view scopes built
 * from certified ones. A business tool in Tools. The open tab (?tab=), the
 * entity type (?type=) and the filter (?filter=) or scope (?scope=) are in the
 * URL, so a link opens them.
 */

type Tab = 'filters' | 'view-scopes';
const TABS: ReadonlyArray<[Tab, string]> = [
  ['filters', POPULATION_FILTERS_TAB_INFO.label],
  ['view-scopes', VIEW_SCOPES_TAB_INFO.label],
];
const TAB_KEYS = TABS.map(([key]) => key);

function readUrl() {
  const params = new URLSearchParams(window.location.search);
  const tab: Tab = params.get('tab') === 'view-scopes' ? 'view-scopes' : 'filters';
  return { tab, type: params.get('type'), filter: params.get('filter') };
}

function writeUrl(patch: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(patch)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  window.history.replaceState(null, '', url.toString());
}

export default function FiltersPage() {
  const [tab, setTabState] = useState<Tab>('filters');
  const [domainCode, setDomainCode] = useState<string | null>(null);
  const [filterId, setFilterId] = useState<string | null>(null);
  const [urlRead, setUrlRead] = useState(false);
  const [types, setTypes] = useState<FilterEntityType[] | null>(null);
  const [isTenantAdmin, setIsTenantAdmin] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const asked = readUrl();
    setTabState(asked.tab);
    setDomainCode(asked.type);
    setFilterId(asked.type ? asked.filter : null);
    setUrlRead(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      graphqlQuery<{ domainTypes: Array<FilterEntityType & { isActive: boolean }> }>(DOMAIN_TYPES_QUERY, {}, 'cache-first'),
      graphqlQuery<{ me: { isTenantAdmin: boolean } | null }>(ME_QUERY, {}, 'cache-first'),
    ]).then(([dom, me]) => {
      if (cancelled) return;
      if (dom.error) setError(dom.error.message || 'Could not read the entity types.');
      setTypes(
        (dom.data?.domainTypes || [])
          .filter((type) => type.isActive)
          .map(({ domainCode: code, domainName }) => ({ domainCode: code, domainName }))
          .sort((a, b) => a.domainName.localeCompare(b.domainName)),
      );
      setIsTenantAdmin(!!me.data?.me?.isTenantAdmin);
    });
    return () => { cancelled = true; };
  }, []);

  const setTab = (next: Tab) => {
    setTabState(next);
    writeUrl({ tab: next });
  };
  const select = (code: string | null, id: string | null) => {
    setDomainCode(code);
    setFilterId(id);
    writeUrl({ tab: 'filters', type: code, filter: id });
  };

  // Every tab is told to the assistant from the start; each tab replaces its entry once it has loaded.
  usePublishTabs(useMemo(() => ({
    filters: { ...POPULATION_FILTERS_TAB_INFO, data: null },
    'view-scopes': { ...VIEW_SCOPES_TAB_INFO, data: null },
  }), []));
  const warmed = useWarmTabs(TAB_KEYS, tab);

  return (
    <div className="screen">
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: 'var(--accent)' }}></div>
          <div>
            <div className="page-title">Filters</div>
            <div className="page-meta">
              Saved populations that narrow a list to the records you work on, and the view scopes that open each role&apos;s lists with them.
            </div>
          </div>
        </div>
      </div>

      {error && <div className="vs-error" role="alert">{error} <button className="vs-link" onClick={() => setError(null)}>Dismiss</button></div>}

      <div className="da-tabs" role="tablist" aria-label="Filters">
        {TABS.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>

      {!urlRead || !types ? (
        <div className="vs-empty">Loading…</div>
      ) : (
        <>
          {warmed.has('filters') && (
            <div hidden={tab !== 'filters'} role="tabpanel" aria-label={POPULATION_FILTERS_TAB_INFO.label}>
              <PopulationFilters
                types={types}
                isTenantAdmin={isTenantAdmin}
                domainCode={domainCode}
                filterId={filterId}
                onSelect={select}
                publishAs="filters"
              />
            </div>
          )}
          {warmed.has('view-scopes') && (
            <div hidden={tab !== 'view-scopes'} role="tabpanel" aria-label={VIEW_SCOPES_TAB_INFO.label}>
              <ViewScopes onError={setError} publishAs="view-scopes" />
            </div>
          )}
        </>
      )}
    </div>
  );
}
