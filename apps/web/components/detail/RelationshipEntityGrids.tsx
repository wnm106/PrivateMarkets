'use client';

import { useEffect, useMemo, useState } from 'react';
import { EntityAttributeTable } from '@/components/entities/EntityAttributeTable';
import { domainHref } from '@/lib/domain-routes';
import { DOMAIN_TYPES_QUERY, graphqlQuery } from '@/lib/graphql';
import { domainLabel } from '@/lib/parent-entities';
import { orderRelationshipGrids, relationshipGrids, type RelatedEntityRef } from '@/lib/relationship-grids';

export function RelationshipEntityGrids({
  entityId,
  parents,
  children,
  asOfDate,
}: {
  entityId: string;
  parents: RelatedEntityRef[];
  children: RelatedEntityRef[];
  asOfDate?: string;
}) {
  const [names, setNames] = useState<Record<string, string> | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const pending = useMemo(
    () => relationshipGrids(parents, children, entityId),
    [parents, children, entityId],
  );

  useEffect(() => {
    let cancelled = false;
    graphqlQuery<{ domainTypes: Array<{ domainCode: string; domainName: string }> }, Record<string, never>>(
      DOMAIN_TYPES_QUERY,
      {},
      'network-only',
    ).then((result) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      for (const domain of result.data?.domainTypes || []) {
        if (domain.domainCode && domain.domainName) next[domain.domainCode.toUpperCase()] = domain.domainName;
      }
      setNames(next);
    }).catch(() => {
      if (!cancelled) setNames({});
    });
    return () => { cancelled = true; };
  }, []);

  if (!names) {
    return (
      <div className="field-section" aria-busy="true">
        <div style={{ padding: '16px 20px', color: 'var(--ink-3)', fontSize: '13px' }}>Loading…</div>
      </div>
    );
  }

  const grids = orderRelationshipGrids(pending, names);
  if (grids.length === 0) {
    return (
      <div className="field-section">
        <div style={{ padding: '16px 20px', color: 'var(--ink-3)', fontSize: '13px' }}>No relationships.</div>
      </div>
    );
  }

  const keyOf = (grid: { side: string; domainCode: string }) => `${grid.side}:${grid.domainCode}`;
  const nameOf = (code: string) => names[code] || domainLabel(code);
  const active = grids.find((grid) => keyOf(grid) === selected) || grids[0];
  const sides = [
    { side: 'parent' as const, title: 'Parents', hint: 'Records this one belongs to' },
    { side: 'child' as const, title: 'Children', hint: 'Records that belong to this one' },
  ].map((group) => {
    const items = grids.filter((grid) => grid.side === group.side);
    return { ...group, items, total: items.reduce((sum, grid) => sum + grid.entityIds.length, 0) };
  }).filter((group) => group.items.length > 0);

  return (
    <div className="relationship-split">
      <nav className="relationship-tree" aria-label="Relationships">
        {sides.map((group) => (
          <div key={group.side} className="relationship-tree-group" role="group" aria-label={group.title}>
            <div className="relationship-tree-head" title={group.hint}>
              <span>{group.title}</span>
              <span
                className="relationship-tree-count"
                data-derived={`Number of ${group.title.toLowerCase()} records: the linked records of every type listed under ${group.title}, added together.`}
                title={`${group.total} linked records across ${group.items.length} types`}
              >{group.total}</span>
            </div>
            {group.items.map((grid) => {
              const isActive = active && keyOf(grid) === keyOf(active);
              return (
                <button
                  key={keyOf(grid)}
                  type="button"
                  className={`relationship-tree-item${isActive ? ' active' : ''}`}
                  aria-current={isActive ? 'true' : undefined}
                  onClick={() => setSelected(keyOf(grid))}
                >
                  <span className="relationship-tree-name">{nameOf(grid.domainCode)}</span>
                  <span
                    className="relationship-tree-count"
                    data-derived={`Number of ${nameOf(grid.domainCode)} records linked to this record as ${group.side === 'parent' ? 'parents' : 'children'}.`}
                    title={`${grid.entityIds.length} ${nameOf(grid.domainCode)} records`}
                  >{grid.entityIds.length}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="relationship-grids">
        {active && (
          <section key={keyOf(active)} className="field-section" aria-label={nameOf(active.domainCode)}>
            <div className="field-section-head">
              <div className="field-section-name">
                {nameOf(active.domainCode)}
                <span className="relationship-grid-side">{active.side === 'parent' ? 'Parent' : 'Child'}</span>
              </div>
              <div className="field-section-count">{active.entityIds.length}</div>
            </div>
            <EntityAttributeTable
              domainCode={active.domainCode}
              domainKey={domainHref(active.domainCode).replace(/^\//, '')}
              asOfDate={asOfDate}
              entityIds={active.entityIds}
              embedded
              fillHeight
              emptyMessage={`No ${nameOf(active.domainCode)} records.`}
            />
          </section>
        )}
      </div>
    </div>
  );
}
