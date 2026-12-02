import { describe, expect, it } from 'vitest';
import { normalizeViewScopeInput, parseCallerViewScope, scopeGaps, scopeNarrowing, tagHitsByViewScope, type CallerViewScope } from './view-scope';

describe('tagHitsByViewScope', () => {
  const scopeRow = {
    clientId: 'c1', source: 'ROLE', everyRecord: false,
    scopes: [{ id: 's1', scopeCode: 'DL', scopeName: 'Direct Lending', populations: [
      { domainCode: 'DEAL', filterId: 'f1', filterName: 'DL deals', certified: true,
        conditions: [{ attributeCode: 'DEAL_STRATEGY', operator: 'equals', value: 'DIRECT_LENDING', conditionGroup: 1 }] },
    ] }],
  };
  const contextWith = (scope: unknown, inside: string[] | 'fail') => ({
    user: { id: 'u1' },
    supabase: {
      rpc: async (fn: string) => {
        if (fn === 'view_scope_for_caller') return { data: scope, error: null };
        return inside === 'fail' ? { data: null, error: { message: 'down' } } : { data: inside, error: null };
      },
    },
  }) as any;
  const hits = [
    { id: 'abf', domainCode: 'DEAL', name: 'ABF deal' },
    { id: 'fund', domainCode: 'FUND', name: 'A fund' },
    { id: 'dl', domainCode: 'DEAL', name: 'DL deal' },
  ];

  it('tags hits outside the scope and lists them after the rest', async () => {
    const tagged = await tagHitsByViewScope(contextWith(scopeRow, ['dl']), hits);
    expect(tagged.map((h) => [h.id, h.outsideScope])).toEqual([['fund', false], ['dl', false], ['abf', true]]);
  });

  it('tags nothing for every record, or when the check fails', async () => {
    const all = await tagHitsByViewScope(contextWith({ clientId: 'c1', source: 'CHOICE', everyRecord: true, scopes: [] }, []), hits);
    expect(all.every((h) => !h.outsideScope)).toBe(true);
    const failed = await tagHitsByViewScope(contextWith(scopeRow, 'fail'), hits);
    expect(failed.map((h) => h.id)).toEqual(['abf', 'fund', 'dl']);
    expect(failed.every((h) => !h.outsideScope)).toBe(true);
  });
});

const line = (attributeCode: string, value: string, conditionGroup = 1, extra: Record<string, unknown> = {}) =>
  ({ attributeCode, operator: 'equals', value, conditionGroup, conditionOrder: 1, ...extra });

const population = (domainCode: string, conditions: any[], certified = true) =>
  ({ domainCode, filterId: `f-${domainCode}-${conditions[0]?.value}`, filterName: `${domainCode} ${conditions[0]?.value}`, populationCode: null, certified, conditions });

const inForce = (...scopes: Array<{ name: string; populations: any[] }>): CallerViewScope => ({
  clientId: 'c1',
  source: 'ROLE',
  everyRecord: false,
  scopes: scopes.map((s, i) => ({ id: `s${i}`, scopeCode: s.name.toUpperCase(), scopeName: s.name, populations: s.populations })),
});

describe('scopeNarrowing', () => {
  it('narrows a type the scope covers to its population', () => {
    const scope = inForce({ name: 'DL', populations: [population('DEAL', [line('DEAL_STRATEGY', 'DIRECT_LENDING')])] });
    expect(scopeNarrowing(scope, 'DEAL')).toEqual({ conditions: [line('DEAL_STRATEGY', 'DIRECT_LENDING')], gaps: [] });
  });

  it('leaves a type the scope does not cover alone', () => {
    const scope = inForce({ name: 'DL', populations: [population('DEAL', [line('DEAL_STRATEGY', 'DIRECT_LENDING')])] });
    expect(scopeNarrowing(scope, 'INVESTOR').conditions).toBeNull();
  });

  it('narrows nothing for every record, or with no entity type', () => {
    expect(scopeNarrowing({ clientId: 'c1', source: 'CHOICE', everyRecord: true, scopes: [] }, 'DEAL').conditions).toBeNull();
    const scope = inForce({ name: 'DL', populations: [population('DEAL', [line('DEAL_STRATEGY', 'DIRECT_LENDING')])] });
    expect(scopeNarrowing(scope, null).conditions).toBeNull();
  });

  it('keeps a record in any scope: the second population\'s groups follow the first\'s', () => {
    const scope = inForce(
      { name: 'DL', populations: [population('DEAL', [line('DEAL_STRATEGY', 'DIRECT_LENDING', 1), line('DEAL_STRATEGY', 'UNITRANCHE', 2)])] },
      { name: 'ABF', populations: [population('DEAL', [line('DEAL_STRATEGY', 'ASSET_BASED_FINANCE', 1)])] },
    );
    const groups = scopeNarrowing(scope, 'DEAL').conditions!.map((c) => [c.value, c.conditionGroup]);
    expect(groups).toEqual([['DIRECT_LENDING', 1], ['UNITRANCHE', 2], ['ASSET_BASED_FINANCE', 3]]);
  });

  it('keeps each line of a group, and its and/or', () => {
    const scope = inForce({ name: 'DL', populations: [population('DEAL', [
      line('DEAL_STRATEGY', 'DIRECT_LENDING', 1),
      line('DEAL_STAGE', 'CLOSED', 1, { conditionOrder: 2, logicOperator: 'AND', operator: 'not_equals' }),
    ])] });
    const rows = scopeNarrowing(scope, 'DEAL').conditions!;
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ attributeCode: 'DEAL_STAGE', operator: 'not_equals', logicOperator: 'AND', conditionGroup: 1 });
  });

  it('shows every record when one of the scopes in force leaves the type out', () => {
    const scope = inForce(
      { name: 'DL', populations: [population('DEAL', [line('DEAL_STRATEGY', 'DIRECT_LENDING')])] },
      { name: 'Funds only', populations: [population('FUND', [line('FUND_STRATEGY', 'DIRECT_LENDING')])] },
    );
    expect(scopeNarrowing(scope, 'DEAL').conditions).toBeNull();
  });

  it('does not narrow by a population that is no longer certified, and says which', () => {
    const scope = inForce({ name: 'DL', populations: [population('DEAL', [line('DEAL_STRATEGY', 'DIRECT_LENDING')], false)] });
    expect(scopeNarrowing(scope, 'DEAL')).toEqual({
      conditions: null,
      gaps: [{ scopeName: 'DL', domainCode: 'DEAL', filterName: 'DEAL DIRECT_LENDING' }],
    });
    expect(scopeGaps(scope)).toHaveLength(1);
  });
});

describe('parseCallerViewScope', () => {
  it('reads every record when the database sends nothing or no scopes', () => {
    expect(parseCallerViewScope(null).everyRecord).toBe(true);
    expect(parseCallerViewScope({ clientId: 'c1', source: 'ROLE', everyRecord: false, scopes: [] })).toMatchObject({ everyRecord: true, clientId: 'c1' });
  });

  it('keeps the scopes in force', () => {
    const parsed = parseCallerViewScope({
      clientId: 'c1', source: 'CHOICE', everyRecord: false,
      scopes: [{ id: 's1', scopeCode: 'DL', scopeName: 'Direct Lending', populations: [{ domainCode: 'DEAL', filterId: 'f1', filterName: 'DL deals', certified: true, conditions: [line('DEAL_STRATEGY', 'DIRECT_LENDING')] }] }],
    });
    expect(parsed.source).toBe('CHOICE');
    expect(parsed.scopes[0].populations[0]).toMatchObject({ domainCode: 'DEAL', certified: true });
  });
});

describe('normalizeViewScopeInput', () => {
  it('cleans the code and keeps one population per type', () => {
    const { value, errors } = normalizeViewScopeInput({
      clientId: 'c1', scopeCode: 'direct lending', scopeName: ' Direct Lending ',
      populations: [{ domainCode: 'DEAL', filterId: 'f1' }, { domainCode: 'FUND', filterId: 'f2' }, { domainCode: '', filterId: 'x' }],
    });
    expect(errors).toEqual([]);
    expect(value).toMatchObject({ scopeCode: 'DIRECT_LENDING', scopeName: 'Direct Lending', isActive: true });
    expect(value.populations).toHaveLength(2);
  });

  it('refuses two populations for one type, a bad code and no populations', () => {
    expect(normalizeViewScopeInput({ clientId: 'c1', scopeCode: 'DL', scopeName: 'DL',
      populations: [{ domainCode: 'DEAL', filterId: 'f1' }, { domainCode: 'DEAL', filterId: 'f2' }] }).errors.map((e) => e.field)).toEqual(['populations']);
    expect(normalizeViewScopeInput({ clientId: 'c1', scopeCode: '1X', scopeName: 'X', populations: [{ domainCode: 'DEAL', filterId: 'f1' }] }).errors.map((e) => e.field)).toEqual(['scopeCode']);
    expect(normalizeViewScopeInput({ clientId: 'c1', scopeCode: 'X', scopeName: 'X', populations: [] }).errors.map((e) => e.field)).toEqual(['populations']);
  });
});
