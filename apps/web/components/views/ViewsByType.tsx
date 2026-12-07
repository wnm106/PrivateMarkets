'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { EntityViews } from '@/components/entities/EntityViews';
import { DOMAIN_TYPES_QUERY, graphqlQuery } from '@/lib/graphql';
import { domainHref } from '@/lib/domain-routes';
import { useTemporalStore } from '@/lib/store';
import { usePublishPageData } from '@/lib/view-context';
import { viewTypes } from '@/lib/views-page';
import { useClientDomainCodes } from '@/lib/client-entity-types';

interface DomainType { domainCode: string; domainName: string; isActive: boolean }

/**
 * Tools, Views, Views: a tree of entity types beside the chosen type's views.
 * The panel is the view builder and table (EntityViews), which publishes the
 * open view to the assistant. The type and view are in the URL (?type=, ?view=).
 */
export function ViewsByType() {
  const router = useRouter();
  const pathname = usePathname() || '/views';
  const params = useSearchParams();
  const type = params.get('type') || '';
  const viewId = params.get('view');
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);

  const [allTypes, setTypes] = useState<DomainType[] | null>(null);
  // Only the entity types the client uses (lib/client-entity-types.ts).
  const codes = useClientDomainCodes();
  const types = useMemo(
    () => (allTypes && codes !== undefined ? allTypes.filter((t) => !codes || codes.has(t.domainCode)) : null),
    [allTypes, codes],
  );
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    graphqlQuery<{ domainTypes: DomainType[] }>(DOMAIN_TYPES_QUERY, {}, 'cache-first').then((result) => {
      if (result.error) setError(result.error.message);
      setTypes(result.data?.domainTypes ?? []);
    });
  }, []);

  const go = useCallback((next: { type?: string | null; view?: string | null }) => {
    const url = new URLSearchParams(params.toString());
    const set = (key: string, value: string | null | undefined) => (value ? url.set(key, value) : url.delete(key));
    if ('type' in next) set('type', next.type);
    if ('view' in next) set('view', next.view);
    const query = url.toString();
    if (query === params.toString()) return;
    router.replace(`${pathname}${query ? `?${query}` : ''}`, { scroll: false });
  }, [params, pathname, router]);

  const shown = useMemo(() => viewTypes(types ?? [], search), [types, search]);
  const chosen = (types ?? []).find((t) => t.domainCode === type && t.isActive) ?? null;

  // With no type chosen there is no view to describe: say what the page is for.
  usePublishPageData(types && !chosen ? {
    page: 'Views',
    showing: 'Views',
    note: 'No entity type is chosen. Choose one in the tree to see and build its saved views.',
    entityTypes: shown.map((t) => t.domainName),
  } : null);

  if (types === null) return <div className="vs-empty">Loading entity types…</div>;

  return (
    <div className="vs-layout">
      <nav className="vs-list fl-tree" aria-label="Entity types">
        <input
          className="fl-search"
          type="search"
          value={search}
          placeholder="Search entity types"
          aria-label="Search entity types"
          onChange={(event) => setSearch(event.target.value)}
        />
        <div role="tree" aria-label="Entity types with views">
          {shown.length === 0 && <div className="vs-empty fl-tree__none">{search ? 'No entity type matches.' : 'No entity types.'}</div>}
          {shown.map((t) => (
            <button
              key={t.domainCode}
              type="button"
              role="treeitem"
              aria-selected={t.domainCode === type}
              className={`vs-list__item${t.domainCode === type ? ' is-selected' : ''}`}
              onClick={() => go({ type: t.domainCode, view: null })}
            >
              <span className="fl-tree__name">{t.domainName}</span>
            </button>
          ))}
        </div>
      </nav>

      <section className="vs-panel">
        {error && <div className="attr-table-error">{error}</div>}
        {chosen ? (
          <>
            <div className="vs-panel__head">
              <h2>{chosen.domainName} views</h2>
              <p>Choose a view to open it, or New view to build one. Filter narrows the records a view lists and can save the condition as a population filter.</p>
            </div>
            <EntityViews
              key={chosen.domainCode}
              domainCode={chosen.domainCode}
              domainKey={domainHref(chosen.domainCode).replace(/^\//, '')}
              asOfDate={asOfDate}
              knowledgeDate={knowledgeDate}
              viewId={viewId}
              onViewChange={(id) => go({ view: id })}
            />
          </>
        ) : (
          <div className="vs-panel__head">
            <h2>Views</h2>
            <p>
              {type ? 'That entity type is not in use. ' : ''}
              Choose an entity type on the left to open its saved views or build a new one. A view picks the attributes to show,
              from the record and its related records, and can group and total them.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
