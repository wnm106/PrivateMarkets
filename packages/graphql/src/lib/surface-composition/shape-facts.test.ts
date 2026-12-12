import { describe, expect, it } from 'vitest';
import { normalizeFacts, resolveHandoffs, withShapeFacts, type CatalogHandoff } from './resolve';

// The fund page's handoffs as supabase/seed/clo_handoff.sql, bdc_handoff.sql and shape_facts.sql write them.
const handoffs: CatalogHandoff[] = [
  { id: 'clo', code: 'CLO', name: 'CLO', targetSurfaceCode: 'clo', priority: 10, rules: { logic: 'AND', conditions: [{ attributeCode: 'FUND_CLO_TRANSACTION', operator: 'relationship_present' }] } },
  { id: 'bdc', code: 'BDC', name: 'BDC', targetSurfaceCode: 'bdc', priority: 20, rules: { logic: 'AND', conditions: [{ attributeCode: 'FUND_STRUCTURE', operator: 'equals', value: 'PUBLIC_BDC' }] } },
  { id: 'home', code: 'FUND_HOME', name: 'Fund home', targetSurfaceCode: 'fund-home', priority: 90, rules: { logic: 'AND', conditions: [{ attributeCode: 'POSITION_COUNT', operator: 'gt', value: 0 }] } },
];

const opens = (attributes: Record<string, unknown>, shape: Record<string, unknown>, relationships: string[] = []) =>
  resolveHandoffs(handoffs, withShapeFacts(normalizeFacts({ attributes, relationships }), shape).map).winner?.targetSurfaceCode ?? null;

describe('shape facts in surface rules', () => {
  it('open a fund that holds positions on the fund home', () => {
    expect(opens({ FUND_STRUCTURE: 'CLOSED_END' }, { POSITION_COUNT: 12, STRATEGY_COUNT: 3 })).toBe('fund-home');
  });

  it('leave a fund with nothing held on its own page', () => {
    expect(opens({ FUND_STRUCTURE: 'CLOSED_END' }, { POSITION_COUNT: 0 })).toBeNull();
    expect(opens({}, {})).toBeNull();
  });

  it('let the CLO and BDC pages win over the fund home', () => {
    expect(opens({ FUND_STRUCTURE: 'PUBLIC_BDC' }, { POSITION_COUNT: 40 })).toBe('bdc');
    expect(opens({}, { POSITION_COUNT: 40 }, ['FUND_CLO_TRANSACTION'])).toBe('clo');
  });

  it('never hide a stored attribute behind a shape fact', () => {
    const facts = withShapeFacts(normalizeFacts({ attributes: { STRATEGY_COUNT: 'stored' } }), { STRATEGY_COUNT: 2, DEAL_COUNT: 4 });
    expect(facts.map.STRATEGY_COUNT).toBe('stored');
    expect(facts.map.DEAL_COUNT).toBe(4);
    expect(facts.labeled.find((fact) => fact.key === 'DEAL_COUNT')?.source).toBe('SHAPE');
  });
});
