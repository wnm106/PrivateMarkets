import { Suspense } from 'react';
import { PopulationFilters } from '@/components/admin/PopulationFilters';

/** Admin, Filters: every saved population filter of the client, across entity types. */
export default function FiltersAdminPage() {
  return (
    <div className="fl-page">
      <div className="fl-page__head">
        <h1>Filters</h1>
        <p>Every saved population filter of this client, by entity type: what each selects, the records it selects now, and what uses it.</p>
      </div>
      <Suspense fallback={<div className="vs-empty">Loading filters…</div>}>
        <PopulationFilters />
      </Suspense>
    </div>
  );
}
