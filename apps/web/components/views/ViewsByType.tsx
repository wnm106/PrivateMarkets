'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { EntityViews } from '@/components/entities/EntityViews';
import { DOMAIN_TYPES_QUERY, graphqlQuery } from '@/lib/graphql';
import { VIEW_TREE_QUERY, type EntityView } from '@/lib/entity-views';
import { domainHref } from '@/lib/domain-routes';
import { useTemporalStore } from '@/lib/store';
import { usePublishPageData } from '@/lib/view-context';
import { viewTreeGroups, type ViewTreeItem } from '@/lib/views-page';
import { useClientDomainCodes } from '@/lib/client-entity-types';

interface DomainType { domainCode: string; domainName: string; isActive: boolean }

/**
 * Tools, Views, Views: a tree of the entity types that have saved views, each
 * listing its views, beside the chosen view's table or editor. The entity type
 * and view are in the URL (?type=, ?view=).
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
  const [treeViews, setTreeViews] = useState<ViewTreeItem[] | null>(null);
  // Only the entity types the client uses (lib/client-entity-types.ts).
  const codes = useClientDomainCodes();
  const types = useMemo(
    () => (allTypes && codes !== undefined ? allTypes.filter((t) => !codes || codes.has(t.domainCode)) : null),
    [allTypes, codes],
  );
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  // Which entity groups are closed in the tree; open unless listed here.
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [newViewKey, setNewViewKey] = useState(0);
  const [editRequest, setEditRequest] = useState<{ viewId: string; token: number } | null>(null);

  useEffect(() => {
    graphqlQuery<{ domainTypes: DomainType[] }>(DOMAIN_TYPES_QUERY, {}, 'cache-first').then((result) => {
      if (result.error) setError(result.error.message);
      setTypes(result.data?.domainTypes ?? []);
    });
    graphqlQuery<{ entityViews: ViewTreeItem[] }>(VIEW_TREE_QUERY, {}, 'network-only').then((result) => {
      if (result.error) setError(result.error.message);
      setTreeViews(result.data?.entityViews ?? []);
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

  const groups = useMemo(() => viewTreeGroups(types ?? [], treeViews ?? [], search), [types, treeViews, search]);
  const viewDomain = useMemo(() => (treeViews ?? []).find((view) => view.id === viewId)?.domainCode || '', [treeViews, viewId]);
  const chosenCode = type || viewDomain;
  const chosen = (types ?? []).find((t) => t.domainCode === chosenCode && t.isActive) ?? null;

  // EntityViews owns each type's full view list; keep the tree list in step after saves and deletes.
  const syncViews = useCallback((domainCode: string, list: EntityView[]) => {
    setTreeViews((current) => [
      ...(current ?? []).filter((view) => view.domainCode !== domainCode),
      ...list.map((view) => ({ id: view.id, domainCode: view.domainCode, viewName: view.viewName, displayOrder: view.displayOrder })),
    ]);
  }, []);

  const selectEntity = (domainCode: string, firstViewId: string | null) => {
    setClosed((current) => ({ ...current, [domainCode]: false }));
    if (domainCode === chosenCode) return;
    go({ type: domainCode, view: firstViewId });
  };

  const startNewView = () => {
    if (!chosen) return;
    go({ type: chosen.domainCode, view: null });
    setNewViewKey((key) => key + 1);
  };

  const startEditView = (domainCode: string, viewId: string) => {
    go({ type: domainCode, view: viewId });
    setEditRequest((current) => ({ viewId, token: (current?.token ?? 0) + 1 }));
  };

  // With no entity chosen there is no view to describe: publish what the tree lists.
  usePublishPageData(types && treeViews && !chosen ? {
    page: 'Views',
    showing: 'Views',
    note: 'No entity type is chosen. Choose an entity with saved views in the tree, then choose a view or New view.',
    entities: groups.map((group) => ({ entity: group.type.domainName, views: group.views.map((view) => view.viewName) })),
  } : null);

  if (types === null || treeViews === null) return <div className="vs-empty">Loading views…</div>;

  const needle = search.trim() !== '';

  return (
    <div className="vs-layout">
      <nav className="vs-list fl-tree" aria-label="Entities with saved views">
        <button
          type="button"
          className="vs-new-view"
          disabled={!chosen}
          title={chosen ? `Design a new view for ${chosen.domainName}` : 'Choose an entity in the tree first, then New view'}
          onClick={startNewView}
        >
          + New view
        </button>
        <input
          className="fl-search"
          type="search"
          value={search}
          placeholder="Search views and entities"
          aria-label="Search views and entities"
          onChange={(event) => setSearch(event.target.value)}
        />
        <div role="tree" aria-label="Entities and their views">
          {groups.length === 0 && (
            <div className="vs-empty fl-tree__none">
              {needle ? 'No view or entity matches.' : 'No entity types have saved views yet.'}
            </div>
          )}
          {groups.map((group) => {
            const domain = group.type.domainCode;
            const open = !closed[domain] || needle;
            return (
              <div className="vs-tree-group" key={domain}>
                <div className="vs-tree-group-head">
                  <button
                    type="button"
                    className="vs-caret"
                    aria-label={`${open ? 'Collapse' : 'Expand'} ${group.type.domainName}`}
                    aria-expanded={open}
                    title={`${open ? 'Collapse' : 'Expand'} ${group.type.domainName}`}
                    onClick={() => setClosed((current) => ({ ...current, [domain]: open }))}
                  >
                    <span aria-hidden="true">{open ? '▾' : '▸'}</span>
                  </button>
                  <button
                    type="button"
                    role="treeitem"
                    aria-expanded={open}
                    className="vs-list__item vs-tree-entity"
                    onClick={() => selectEntity(domain, group.views[0]?.id ?? null)}
                  >
                    <span className="fl-tree__name">{group.type.domainName}</span>
                    <span className="vs-tree-count">{group.views.length}</span>
                  </button>
                </div>
                {open && (
                  <ul className="vs-tree-views" role="group" aria-label={`${group.type.domainName} views`}>
                    {group.views.map((view) => (
                      <li key={view.id} className="vs-tree-view-row">
                        <button
                          type="button"
                          role="treeitem"
                          aria-selected={viewId === view.id}
                          className={`vs-list__item vs-tree-view${viewId === view.id ? ' is-selected' : ''}`}
                          onClick={() => go({ type: domain, view: view.id })}
                        >
                          {view.viewName}
                        </button>
                        <button
                          type="button"
                          className="vs-edit-view"
                          title={`Edit ${view.viewName}`}
                          aria-label={`Edit ${view.viewName}`}
                          onClick={() => startEditView(domain, view.id)}
                        >
                          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                            <path d="M4 20h4l10.5-10.5-4-4L4 16v4Z" />
                            <path d="m13.5 6.5 4 4" />
                          </svg>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </nav>

      <section className="vs-panel">
        {error && <div className="attr-table-error">{error}</div>}
        {chosen ? (
          <EntityViews
            key={chosen.domainCode}
            domainCode={chosen.domainCode}
            domainKey={domainHref(chosen.domainCode).replace(/^\//, '')}
            asOfDate={asOfDate}
            knowledgeDate={knowledgeDate}
            viewId={viewId}
            startNewView={newViewKey}
            startEditView={editRequest}
            hideViewBar
            onViewsChange={syncViews}
            onViewChange={(id) => go({ view: id })}
          />
        ) : (
          <div className="vs-panel__head">
            <h2>Views</h2>
            <p>
              {type ? 'That entity type is not in use. ' : ''}
              The tree lists the entity types that have saved views, with each type&apos;s views. Choose an entity in the tree, then
              New view at the top to design a view for it.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
