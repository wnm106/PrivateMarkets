/**
 * How each worked-out figure is worked out, with the records behind it, for right-click. Each row
 * that is a stored value is bound to its attribute, so it opens its own sources.
 */
import type { BindTarget, Derivation } from '../components/common';
import { ATTR, type Deal, type FigureValue, type Home, type Position } from './data';
import { fmtMoney, fmtPct, fmtUnit } from './format';

const MAX_ROWS = 25;

export const onPosition = (p: Pick<Position, 'id' | 'name'>, field: keyof typeof ATTR.position, name: string): BindTarget => ({
  entityId: p.id, entityName: p.name, domainCode: 'POSITION', code: ATTR.position[field], name: `${name}, ${p.name}`,
});

export const onDeal = (d: Pick<Deal, 'id' | 'name'>, code: string, name: string): BindTarget => ({
  entityId: d.id, entityName: d.name, domainCode: 'DEAL', code, name: `${name}, ${d.name}`,
});

export const onFund = (home: Home, field: keyof typeof ATTR.fund, name: string): BindTarget => ({
  entityId: home.fund.id, entityName: home.fund.name, domainCode: 'FUND', code: ATTR.fund[field], name,
});

const top = (positions: readonly Position[], value: (p: Position) => number | null) =>
  [...positions].sort((a, b) => Math.abs(value(b) ?? 0) - Math.abs(value(a) ?? 0)).slice(0, MAX_ROWS);

type MoneyField = 'marketValue' | 'cost' | 'income';
const MONEY_NAMES: Record<MoneyField, string> = { marketValue: 'Market value', cost: 'Cost', income: 'Income' };

/** A sum over the positions under a level. */
export function sumHow(scope: string, field: MoneyField, total: number, positions: readonly Position[]): Derivation {
  const rows = top(positions, (p) => p[field]);
  return {
    title: `${MONEY_NAMES[field]}, ${scope}`,
    value: fmtMoney(total),
    formula: `The sum of each position's ${MONEY_NAMES[field].toLowerCase()} at the As Of date, over the ${positions.length} positions under ${scope}. Hypothetical positions are left out.`,
    rows: rows.map((p) => ({ label: p.name, sub: p.holdingFundName, value: fmtMoney(p[field]), bind: onPosition(p, field, MONEY_NAMES[field]) })),
    more: Math.max(0, positions.length - rows.length),
  };
}

export function unrealizedHow(scope: string, total: number, positions: readonly Position[]): Derivation {
  const rows = top(positions, (p) => p.unrealized);
  return {
    title: `Unrealized, ${scope}`,
    value: fmtMoney(total),
    formula: `Market value less cost, summed over the ${positions.length} positions under ${scope}.`,
    rows: rows.map((p) => ({ label: p.name, sub: `${fmtMoney(p.marketValue)} less ${fmtMoney(p.cost)}`, value: fmtMoney(p.unrealized) })),
    more: Math.max(0, positions.length - rows.length),
  };
}

export function irrHow(scope: string, value: number | null, positions: readonly Position[]): Derivation {
  const having = positions.filter((p) => p.grossIrr != null && (p.marketValue ?? 0) > 0);
  const rows = top(having, (p) => p.marketValue);
  return {
    title: `Gross IRR, ${scope}`,
    value: fmtPct(value),
    formula: `Each position's gross IRR weighted by its market value, over the ${having.length} of ${positions.length} positions that have one.`,
    rows: rows.map((p) => ({ label: p.name, sub: `weight ${fmtMoney(p.marketValue)}`, value: fmtPct(p.grossIrr), bind: onPosition(p, 'grossIrr', 'Gross IRR') })),
    more: Math.max(0, having.length - rows.length),
  };
}

export function navShareHow(home: Home, scope: string, marketValue: number, share: number | null): Derivation {
  return {
    title: `Share of NAV, ${scope}`,
    value: fmtPct(share),
    formula: `Market value under ${scope} over the fund's NAV at the As Of date.`,
    rows: [
      { label: `Market value, ${scope}`, value: fmtMoney(marketValue) },
      { label: 'NAV', value: fmtMoney(home.fund.nav), bind: onFund(home, 'nav', 'NAV') },
    ],
  };
}

export function countHow(scope: string, noun: string, items: Array<{ label: string; sub?: string }>): Derivation {
  return {
    title: `${noun}, ${scope}`,
    value: String(items.length),
    formula: `The ${noun.toLowerCase()} under ${scope} at the As Of date.`,
    rows: items.slice(0, MAX_ROWS).map((item) => ({ label: item.label, sub: item.sub, value: '1' })),
    more: Math.max(0, items.length - MAX_ROWS),
  };
}

/** A strategy's or deal's own figure: each deal's stored value, weighted by market value held or summed. */
export function figureHow(scope: string, figure: FigureValue, deals: readonly Deal[], valueOf: (deal: Deal) => number | null): Derivation {
  const having = deals.filter((d) => valueOf(d) != null);
  const rows = [...having].sort((a, b) => b.rollup.marketValue - a.rollup.marketValue).slice(0, MAX_ROWS);
  return {
    title: `${figure.label}, ${scope}`,
    value: fmtUnit(figure.value, figure.unit),
    formula: figure.how === 'SUM'
      ? `Each deal's ${figure.label.toLowerCase()} added up, over the ${having.length} of ${deals.length} deals that have one.`
      : `Each deal's ${figure.label.toLowerCase()} weighted by the market value the fund holds in it, over the ${having.length} of ${deals.length} deals that have one.`,
    rows: rows.map((d) => ({
      label: d.name,
      sub: figure.how === 'SUM' ? undefined : `weight ${fmtMoney(d.rollup.marketValue)}`,
      value: fmtUnit(valueOf(d), figure.unit),
      bind: onDeal(d, figure.attributeCode, figure.label),
    })),
    more: Math.max(0, having.length - rows.length),
  };
}
