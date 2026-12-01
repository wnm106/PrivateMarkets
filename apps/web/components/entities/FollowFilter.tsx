'use client';

import { useCallback } from 'react';
import { useGridFilter, type CustomFilterProps, type CustomFloatingFilterProps } from 'ag-grid-react';
import { useFollowStore } from '@/lib/follow-store';

export type FollowChoice = 'following' | 'not-following';

export interface FollowFilterModel {
  filterType: 'follow';
  value: FollowChoice;
}

export const FOLLOW_CHOICE_LABEL: Record<FollowChoice, string> = {
  following: 'Following',
  'not-following': 'Not following',
};

/** The follow choice in a grid filter model, or null when the column shows every record. */
export function followChoice(model: Record<string, any> | null | undefined): FollowChoice | null {
  const value = model?.follow?.value;
  return value === 'following' || value === 'not-following' ? value : null;
}

function FollowSelect({ model, onModelChange }: { model: FollowFilterModel | null; onModelChange: (next: FollowFilterModel | null) => void }) {
  const ready = useFollowStore((state) => state.byEntity !== null);
  return (
    <select
      className="app-grid-like follow-filter"
      aria-label="Filter by follow"
      title={ready ? undefined : 'Follows are not loaded'}
      disabled={!ready}
      value={model?.value || ''}
      onMouseDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onChange={(event) => {
        const value = event.target.value as FollowChoice | '';
        onModelChange(value ? { filterType: 'follow', value } : null);
      }}
    >
      <option value="">All</option>
      {(Object.keys(FOLLOW_CHOICE_LABEL) as FollowChoice[]).map((value) => (
        <option key={value} value={value}>{FOLLOW_CHOICE_LABEL[value]}</option>
      ))}
    </select>
  );
}

/** The box under the Follow heading. */
export function FollowFloatingFilter(props: CustomFloatingFilterProps<any, any, FollowFilterModel>) {
  return <FollowSelect model={props.model} onModelChange={props.onModelChange} />;
}

/** The column's filter. The register query narrows the rows, so every row it returns passes here. */
export function FollowFilter({ model, onModelChange }: CustomFilterProps<any, any, FollowFilterModel>) {
  const doesFilterPass = useCallback(() => true, []);
  useGridFilter({ doesFilterPass });
  return <FollowSelect model={model} onModelChange={onModelChange} />;
}
