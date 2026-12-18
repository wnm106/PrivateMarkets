'use client';

import { MAX_VIEW_SORTS, type EntityViewSort } from '@/lib/entity-views';

export interface OrderChoice {
  field: string;
  label: string;
}

/** The saved row grouping of a records view: columns whose equal values make one group. */
export function ViewRowGroupEditor({
  rowGroup,
  choices,
  onChange,
}: {
  rowGroup: string[];
  choices: OrderChoice[];
  onChange: (next: string[]) => void;
}) {
  const used = new Set(rowGroup);
  const free = choices.filter((choice) => !used.has(choice.field));
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= rowGroup.length) return;
    const next = [...rowGroup];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };
  return (
    <div className="entity-views-order" role="group" aria-label="Group rows by">
      <span className="entity-views-order-title">Group rows by</span>
      {rowGroup.length === 0 && <span className="entity-views-hint">No grouping; every record is its own row.</span>}
      {rowGroup.map((field, index) => (
        <span className="entity-views-order-item" key={field}>
          {index > 0 && <span className="entity-views-hint">then</span>}
          <select
            className="xp-input"
            value={field}
            aria-label={`Grouping ${index + 1}: column`}
            onChange={(event) => onChange(rowGroup.map((item, i) => (i === index ? event.target.value : item)))}
          >
            {choices
              .filter((choice) => choice.field === field || !used.has(choice.field))
              .map((choice) => <option key={choice.field} value={choice.field}>{choice.label}</option>)}
          </select>
          {index > 0 && (
            <button type="button" className="entity-views-col-remove" onClick={() => move(index, -1)} aria-label={`Move grouping ${index + 1} earlier`} title="Move earlier">↑</button>
          )}
          <button type="button" className="entity-views-col-remove" onClick={() => onChange(rowGroup.filter((_, i) => i !== index))} aria-label={`Remove grouping ${index + 1}`} title="Remove">×</button>
        </span>
      ))}
      <button
        type="button"
        className="btn btn-sm"
        disabled={!free.length || rowGroup.length >= 4}
        onClick={() => onChange([...rowGroup, free[0].field])}
      >
        Add grouping
      </button>
    </div>
  );
}

/**
 * The orderings of a view, the first one first: each a column and a direction.
 * Records or rows that tie on one are ordered by the next.
 */
export function ViewOrderEditor({
  sort,
  choices,
  otherwise,
  onChange,
}: {
  sort: EntityViewSort[];
  choices: OrderChoice[];
  /** How the view is ordered when no ordering is chosen. */
  otherwise: string;
  onChange: (next: EntityViewSort[]) => void;
}) {
  const used = new Set(sort.map((item) => item.field));
  const free = choices.filter((choice) => !used.has(choice.field));
  const set = (index: number, patch: Partial<EntityViewSort>) => onChange(sort.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const raise = (index: number) => {
    const next = [...sort];
    [next[index - 1], next[index]] = [next[index], next[index - 1]];
    onChange(next);
  };

  return (
    <div className="entity-views-order" role="group" aria-label="Order by">
      <span className="entity-views-order-title">Order by</span>
      {sort.length === 0 && <span className="entity-views-hint">{otherwise}</span>}
      {sort.map((item, index) => (
        <span className="entity-views-order-item" key={item.field}>
          {index > 0 && <span className="entity-views-hint">then</span>}
          <select className="xp-input" value={item.field} aria-label={`Ordering ${index + 1}: column`} onChange={(event) => set(index, { field: event.target.value })}>
            {choices
              .filter((choice) => choice.field === item.field || !used.has(choice.field))
              .map((choice) => <option key={choice.field} value={choice.field}>{choice.label}</option>)}
          </select>
          <select className="xp-input" value={item.dir} aria-label={`Ordering ${index + 1}: direction`} onChange={(event) => set(index, { dir: event.target.value === 'desc' ? 'desc' : 'asc' })}>
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
          {index > 0 && (
            <button type="button" className="entity-views-col-remove" onClick={() => raise(index)} aria-label={`Move ordering ${index + 1} earlier`} title="Move earlier">↑</button>
          )}
          <button type="button" className="entity-views-col-remove" onClick={() => onChange(sort.filter((_, i) => i !== index))} aria-label={`Remove ordering ${index + 1}`} title="Remove">×</button>
        </span>
      ))}
      <button
        type="button"
        className="btn btn-sm"
        disabled={!free.length || sort.length >= MAX_VIEW_SORTS}
        onClick={() => onChange([...sort, { field: free[0].field, dir: 'asc' }])}
      >
        Add ordering
      </button>
    </div>
  );
}
