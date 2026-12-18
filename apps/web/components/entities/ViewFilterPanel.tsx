'use client';

import type { PopulationFilter } from '@/lib/population-filters';

/** The population filter a view opens with, chosen among the saved filters of its entity type. */
export function ViewFilterPanel({
  filters,
  savedId,
  onPickSaved,
  error,
}: {
  filters: PopulationFilter[];
  /** The saved filter in use, or null. */
  savedId: string | null;
  onPickSaved: (id: string | null) => void;
  error?: string | null;
}) {
  return (
    <section className="view-filter" aria-label="Population filter">
      <div className="view-filter-bar">
        <label className="entity-views-picker">
          <span>Filter</span>
          <select
            className="xp-input"
            value={savedId || ''}
            onChange={(event) => onPickSaved(event.target.value || null)}
            aria-label="Choose a saved filter"
          >
            <option value="">No filter</option>
            {filters.map((filter) => <option key={filter.id} value={filter.id}>{filter.filterName}</option>)}
          </select>
        </label>
      </div>
      {error && <div className="attr-table-error">{error}</div>}
    </section>
  );
}
