import { describe, expect, it } from 'vitest';
import { valuationWrites } from './security-valuation-save';

const position = (over: Record<string, unknown>) => ({ id: 'p1', name: 'Position 1', par: 1_000_000, fairValue: 990_000, fairValueCode: 'MARKET_VALUE', price: 99, priceCode: 'FAIR_MARKET_PRICE', hypothetical: false, ...over });
const book = (positions: unknown[]) => ({ security: { id: 's1', name: 'Loan' }, positions }) as never;

describe('valuationWrites', () => {
  it('writes the DCF price on the security and the price and fair value on each live position', () => {
    const plan = valuationWrites({ ok: true, model: 'DCF', price: 98.12345 } as never, book([
      position({}),
      position({ id: 'p2', name: 'Position 2', par: 500_000, priceCode: 'POSITION_MARK', fairValueCode: 'CURRENT_VALUE' }),
      position({ id: 'p3', hypothetical: true }),
    ]));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.writes).toEqual([
      { entityId: 's1', entityName: 'Loan', domain: 'SECURITY', attributeCode: 'PRICE', label: 'Price', value: 98.1235 },
      { entityId: 'p1', entityName: 'Position 1', domain: 'POSITION', attributeCode: 'FAIR_MARKET_PRICE', label: 'Price', value: 98.1235 },
      { entityId: 'p1', entityName: 'Position 1', domain: 'POSITION', attributeCode: 'MARKET_VALUE', label: 'Fair value', value: 981234.5 },
      // A position keeps its value under the code it already uses, so the preference compares like with like.
      { entityId: 'p2', entityName: 'Position 2', domain: 'POSITION', attributeCode: 'POSITION_MARK', label: 'Price', value: 98.1235 },
      { entityId: 'p2', entityName: 'Position 2', domain: 'POSITION', attributeCode: 'CURRENT_VALUE', label: 'Fair value', value: 490617.25 },
    ]);
  });

  it('writes a price but no fair value on a position with no par, under the standard codes when it has none', () => {
    const plan = valuationWrites({ ok: true, model: 'DCF', price: 100 } as never, book([position({ par: null, priceCode: null, fairValueCode: null })]));
    expect(plan.ok && plan.writes.map((w) => `${w.domain}:${w.attributeCode}`)).toEqual(['SECURITY:PRICE', 'POSITION:FAIR_MARKET_PRICE']);
  });

  it('shares a fund interest value between positions by fair value on file, adding up to the model value', () => {
    const plan = valuationWrites({ ok: true, model: 'TAKAHASHI_ALEXANDER', value: 1000.01 } as never, book([
      position({ fairValue: 100 }), position({ id: 'p2', fairValue: 100 }), position({ id: 'p3', fairValue: 100 }),
    ]));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.writes.every((w) => w.domain === 'POSITION' && w.attributeCode === 'MARKET_VALUE')).toBe(true);
    expect(plan.writes.map((w) => w.value)).toEqual([333.34, 333.34, 333.33]);
  });

  it('gives a single holder the whole value, and refuses when it cannot be shared or did not run', () => {
    const one = valuationWrites({ ok: true, model: 'TAKAHASHI_ALEXANDER', value: 500 } as never, book([position({ fairValue: null, fairValueCode: null })]));
    expect(one.ok && one.writes[0].value).toBe(500);
    expect(valuationWrites({ ok: true, model: 'TAKAHASHI_ALEXANDER', value: 500 } as never, book([position({ fairValue: null }), position({ id: 'p2', fairValue: null })])).ok).toBe(false);
    expect(valuationWrites({ ok: true, model: 'TAKAHASHI_ALEXANDER', value: 500 } as never, book([])).ok).toBe(false);
    expect(valuationWrites({ ok: false, model: 'DCF', reason: 'No interest contract.' } as never, book([position({})]))).toEqual({ ok: false, reason: 'No interest contract.' });
  });
});
