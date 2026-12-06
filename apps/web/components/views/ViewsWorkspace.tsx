'use client';

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { usePublishPageData } from '@/lib/view-context';
import { VIEWS_KINDS, kindHref, viewsKind } from '@/lib/views-page';
import { PopulationFilters } from './PopulationFilters';
import { ViewScopes } from './ViewScopes';
import { ViewsByType } from './ViewsByType';

/**
 * Tools, Views: one place to build views, population filters and scope filters
 * (view scopes). The switch in the header picks the kind, kept in the URL
 * (?kind=); each kind is a tree beside one subject. Choosing a kind starts it
 * with nothing chosen, so one kind's selection never leaks into another's.
 */
export function ViewsWorkspace() {
  const router = useRouter();
  const params = useSearchParams();
  const kind = viewsKind(params.get('kind'));
  const [scopeError, setScopeError] = useState<string | null>(null);
  const current = VIEWS_KINDS.find((item) => item.kind === kind)!;

  // The page's own story: the three kinds and which is shown. A kind's panel replaces it with its own while open.
  usePublishPageData({
    page: 'Views',
    showing: current.label,
    kinds: VIEWS_KINDS.map((item) => ({ kind: item.label, purpose: item.purpose })),
  });

  return (
    <div className="fl-page vw-page">
      <div className="vw-head">
        <div className="fl-page__head">
          <h1>Views</h1>
          <p>{current.purpose}</p>
        </div>
        <div className="vw-kinds" role="group" aria-label="What to build">
          {VIEWS_KINDS.map((item) => (
            <button
              key={item.kind}
              type="button"
              aria-pressed={item.kind === kind}
              onClick={() => { if (item.kind !== kind) { setScopeError(null); router.replace(kindHref(item.kind), { scroll: false }); } }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {kind === 'views' && <ViewsByType />}
      {kind === 'filters' && <PopulationFilters />}
      {kind === 'scopes' && (
        <>
          {scopeError && (
            <div className="vw-error" role="alert">
              <span>{scopeError}</span>
              <button type="button" className="vs-link" onClick={() => setScopeError(null)} aria-label="Dismiss">×</button>
            </div>
          )}
          <ViewScopes onError={setScopeError} />
        </>
      )}
    </div>
  );
}
