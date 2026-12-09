'use client';

import { useCallback } from 'react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { Home, Position } from '../lib/data';
import type { Selection } from '../lib/tree';
import { positionKey } from '../lib/tree';
import { irrHow, navShareHow, onDeal, onPosition, sumHow, unrealizedHow } from '../lib/how';
import { fmtMoney, fmtPct, fmtSignedMoney } from '../lib/format';
import { BoundOr, Derived, DerivedOr } from './common';

interface Totals { marketValue: number; cost: number; unrealized: number; navShare: number | null; grossIrr: number | null; rows: readonly Position[] }

const sum = (rows: readonly Position[], pick: (p: Position) => number | null) => rows.reduce((total, p) => total + (pick(p) ?? 0), 0);

/** Every position under the selected level, in the platform grid: search, sort, filter, totals over the rows left. */
export function Holdings({ home, at, onSelect }: { home: Home; at: Selection; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const sort = host.useQueryParam('sort');
  const dealName = new Map(home.deals.map((d) => [d.id, d.name]));
  const strategyOf = new Map(home.deals.map((d) => [d.id, d.strategyLabel]));
  const dealById = new Map(home.deals.map((d) => [d.id, d]));
  const nav = home.fund.nav;

  const totals = useCallback((rows: readonly Position[]): Totals => {
    const marketValue = sum(rows, (p) => p.marketValue);
    const weighted = rows.filter((p) => p.grossIrr != null && (p.marketValue ?? 0) > 0);
    const weight = sum(weighted, (p) => p.marketValue);
    return {
      marketValue, cost: sum(rows, (p) => p.cost), unrealized: sum(rows, (p) => p.unrealized), rows,
      navShare: nav && nav > 0 ? (marketValue / nav) * 100 : null,
      grossIrr: weight > 0 ? sum(weighted, (p) => (p.grossIrr as number) * (p.marketValue as number)) / weight : null,
    };
  }, [nav]);

  const label = (rows: readonly Position[]) => `${rows.length === at.positions.length ? at.label : 'Rows shown'}`;
  const columns: SurfaceGridColumn<Position, Totals>[] = [
    {
      id: 'position', header: 'Position', kind: 'text', minWidth: 260,
      value: (p) => p.name,
      cell: (p) => <button type="button" className="x-link" onClick={() => onSelect(positionKey(p.id))}>{p.name}</button>,
    },
    { id: 'deal', header: 'Deal', kind: 'text', minWidth: 200, value: (p) => (p.dealId ? dealName.get(p.dealId) ?? '' : 'Not linked to a deal') },
    ...(home.levels.strategy && at.kind === 'fund'
      ? [{
        id: 'strategy', header: 'Strategy', kind: 'text' as const, minWidth: 160,
        value: (p: Position) => (p.dealId ? strategyOf.get(p.dealId) ?? '' : 'Not linked to a deal'),
        cell: (p: Position) => {
          const deal = p.dealId ? dealById.get(p.dealId) : undefined;
          return deal ? <BoundOr bind={onDeal(deal, 'DEAL_STRATEGY', 'Strategy')} value={deal.strategy} shown={deal.strategyLabel} /> : <span className="x-quiet">Not linked to a deal</span>;
        },
      }]
      : []),
    ...(home.fund.sleeves.length ? [{ id: 'holder', header: 'Held by', kind: 'text' as const, minWidth: 180, value: (p: Position) => p.holdingFundName }] : []),
    {
      id: 'mv', header: 'Market value', kind: 'number', minWidth: 120,
      value: (p) => p.marketValue,
      cell: (p) => <BoundOr bind={onPosition(p, 'marketValue', 'Market value')} value={p.marketValue} shown={fmtMoney(p.marketValue)} />,
      total: (t, rows, name) => <Derived name={`Market value, ${name}`} how={() => sumHow(String(name), 'marketValue', t.marketValue, rows)}>{fmtMoney(t.marketValue)}</Derived>,
    },
    {
      id: 'cost', header: 'Cost', kind: 'number', minWidth: 110,
      value: (p) => p.cost,
      cell: (p) => <BoundOr bind={onPosition(p, 'cost', 'Cost')} value={p.cost} shown={fmtMoney(p.cost)} />,
      total: (t, rows, name) => <Derived name={`Cost, ${name}`} how={() => sumHow(String(name), 'cost', t.cost, rows)}>{fmtMoney(t.cost)}</Derived>,
    },
    {
      id: 'unrealized', header: 'Unrealized', kind: 'number', minWidth: 110,
      value: (p) => p.unrealized,
      cell: (p) => <DerivedOr name={`Unrealized, ${p.name}`} value={p.unrealized} shown={fmtSignedMoney(p.unrealized)} how={() => unrealizedHow(p.name, p.unrealized ?? 0, [p])} />,
      total: (t, rows, name) => <Derived name={`Unrealized, ${name}`} how={() => unrealizedHow(String(name), t.unrealized, rows)}>{fmtSignedMoney(t.unrealized)}</Derived>,
    },
    {
      id: 'nav', header: 'Share of NAV', kind: 'number', minWidth: 110,
      value: (p) => p.navShare,
      cell: (p) => <DerivedOr name={`Share of NAV, ${p.name}`} value={p.navShare} shown={fmtPct(p.navShare)} how={() => navShareHow(home, p.name, p.marketValue ?? 0, p.navShare)} />,
      total: (t, _rows, name) => <DerivedOr name={`Share of NAV, ${name}`} value={t.navShare} shown={fmtPct(t.navShare)} how={() => navShareHow(home, String(name), t.marketValue, t.navShare)} />,
    },
    {
      id: 'irr', header: 'Gross IRR', kind: 'number', minWidth: 100,
      value: (p) => p.grossIrr,
      cell: (p) => <BoundOr bind={onPosition(p, 'grossIrr', 'Gross IRR')} value={p.grossIrr} shown={fmtPct(p.grossIrr)} />,
      total: (t, rows, name) => <DerivedOr name={`Gross IRR, ${name}`} value={t.grossIrr} shown={fmtPct(t.grossIrr)} how={() => irrHow(String(name), t.grossIrr, rows)} />,
    },
  ];

  return (
    <host.Grid<Position, Totals>
      rows={at.positions}
      columns={columns}
      rowId={(p) => p.id}
      totals={totals}
      totalLabel={label}
      search={{ placeholder: 'Search positions, deals and funds', noun: ['position', 'positions'] }}
      sort={sort}
      rowHeight={40}
      height="calc(100vh - 360px)"
      emptyMessage="No position matches the search and filters."
    />
  );
}
