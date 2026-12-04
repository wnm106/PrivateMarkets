import { describe, expect, it } from 'vitest';
import { callerViewScope, cleanViewScopePick, gridScopeNarrowing, GRID_KEY_LIMIT, normalizeViewScopeInput, parseCallerViewScope, scopeGaps, scopeNarrowing, tagHitsByViewScope, type CallerViewScope } from './view-scope';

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
    const all = await tagHitsByViewScope(contextWith({ clientId: 'c1', source: 'PICK', everyRecord: true, scopes: [] }, []), hits);
    expect(all.every((h) => !h.outsideScope)).toBe(true);
    const failed = await tagHitsByViewScope(contextWith(scopeRow, 'fail'), hits);
    expect(failed.map((h) => h.id)).toEqual(['abf', 'fund', 'dl']);
    expect(failed.every((h) => !h.outsideScope)).toBe(true);
  });
});

const line = (attributeCode: string, value: string, conditionGroup = 1, extra: Record<string, unknown> = {}) =>
  ({ attributeCode, operator: 'equals', value, conditionGroup, conditionOrder: 1, ...extra });

const population = (domainCode: string, conditions: any[], certified = true) =>
  ({ domainCode, filterId: `f-${domainCode}-${conditions[0]?.value}`, filterName: `${domainCode} ${conditions[0]?.value}`, populationCode: null, certified, conditions, entityIds: null });

const inForce = (...scopes: Array<{ name: string; populations: any[] }>): CallerViewScope => ({
  clientId: 'c1',
  source: 'ROLE',
  everyRecord: false,
  favorite: null,
  scopes: scopes.map((s, i) => ({ id: `s${i}`, scopeCode: s.name.toUpperCase(), scopeName: s.name, system: false, populations: s.populations })),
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
    expect(scopeNarrowing({ clientId: 'c1', source: 'PICK', everyRecord: true, favorite: null, scopes: [] }, 'DEAL').conditions).toBeNull();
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

  it('keeps the scopes in force and the favorite', () => {
    const parsed = parseCallerViewScope({
      clientId: 'c1', source: 'PICK', everyRecord: false, favorite: { scopeId: 's2', everyRecord: false },
      scopes: [{ id: 's1', scopeCode: 'DL', scopeName: 'Direct Lending', populations: [{ domainCode: 'DEAL', filterId: 'f1', filterName: 'DL deals', certified: true, conditions: [line('DEAL_STRATEGY', 'DIRECT_LENDING')] }] }],
    });
    expect(parsed.source).toBe('PICK');
    expect(parsed.favorite).toEqual({ scopeId: 's2', systemScope: null, everyRecord: false });
    expect(parsed.scopes[0].populations[0]).toMatchObject({ domainCode: 'DEAL', certified: true });
  });

  it('reads a favorite of every record, no favorite, and the saved pick of an older database as the favorite', () => {
    expect(parseCallerViewScope({ clientId: 'c1', source: 'FAVORITE', everyRecord: true, favorite: { scopeId: null, everyRecord: true }, scopes: [] }).favorite)
      .toEqual({ scopeId: null, systemScope: null, everyRecord: true });
    expect(parseCallerViewScope({ clientId: 'c1', source: 'ROLE', everyRecord: true, favorite: null, scopes: [] }).favorite).toBeNull();
    expect(parseCallerViewScope({ clientId: 'c1', source: 'CHOICE', everyRecord: true, scopes: [] }).source).toBe('FAVORITE');
  });
});

describe('cleanViewScopePick', () => {
  it('takes ALL or a scope id, and nothing else', () => {
    expect(cleanViewScopePick('all')).toBe('ALL');
    expect(cleanViewScopePick('my_follows')).toBe('MY_FOLLOWS');
    expect(cleanViewScopePick(' 6C82CF7A-6CCA-4843-AD88-02E31B2B92A4 ')).toBe('6c82cf7a-6cca-4843-ad88-02e31b2b92a4');
    expect(cleanViewScopePick("'; drop table x")).toBeNull();
    expect(cleanViewScopePick('')).toBeNull();
    expect(cleanViewScopePick(null)).toBeNull();
  });
});

describe('callerViewScope', () => {
  it('sends the pick of this request, and asks without it when the database is older', async () => {
    const calls: unknown[] = [];
    const context = {
      user: { id: 'u1' },
      viewScopePick: 'ALL',
      supabase: {
        rpc: async (fn: string, args?: unknown) => {
          calls.push(args ?? null);
          return args ? { data: null, error: { message: 'no function with p_pick' } } : { data: { clientId: 'c1', source: 'CHOICE', everyRecord: true, scopes: [] }, error: null };
        },
      },
    } as any;
    const scope = await callerViewScope(context);
    expect(calls).toEqual([{ p_pick: 'ALL' }, null]);
    expect(scope.source).toBe('FAVORITE');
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

describe('My Follows', () => {
  const follows = {
    clientId: 'c1', source: 'FAVORITE', everyRecord: false,
    favorite: { scopeId: null, systemScope: 'MY_FOLLOWS', everyRecord: false },
    scopes: [{ id: 'MY_FOLLOWS', scopeCode: 'MY_FOLLOWS', scopeName: 'My Follows', system: true, populations: [
      { domainCode: 'FUND', filterId: '', filterName: 'Records you follow', certified: true, conditions: [], entityIds: ['f1', 'f2'] },
      { domainCode: 'POSITION', filterId: '', filterName: 'Records you follow', certified: true, conditions: [], entityIds: ['p1'] },
    ] }],
  };

  it('reads the favorite and the records of each type', () => {
    const parsed = parseCallerViewScope(follows);
    expect(parsed.favorite).toEqual({ scopeId: null, systemScope: 'MY_FOLLOWS', everyRecord: false });
    expect(parsed.scopes[0]).toMatchObject({ id: 'MY_FOLLOWS', system: true });
    expect(parsed.scopes[0].populations[0].entityIds).toEqual(['f1', 'f2']);
  });

  it('keeps the followed records of a type, and leaves a type followed nothing of alone', () => {
    const parsed = parseCallerViewScope(follows);
    expect(scopeNarrowing(parsed, 'FUND')).toEqual({ conditions: null, entityIds: ['f1', 'f2'], gaps: [] });
    expect(scopeNarrowing(parsed, 'DEAL').conditions).toBeNull();
    expect(scopeNarrowing(parsed, 'DEAL').entityIds ?? null).toBeNull();
  });

  it('narrows a grid by a key filter on entity_id, up to what one key filter holds', () => {
    expect(gridScopeNarrowing({ rows: null, entityIds: ['f1', 'f2'] })).toEqual({
      alsoPopulation: null,
      keyFilter: { fields: ['entity_id'], keys: [['f1'], ['f2']] },
    });
    const many = Array.from({ length: GRID_KEY_LIMIT + 1 }, (_, i) => `id${i}`);
    expect(gridScopeNarrowing({ rows: null, entityIds: many })).toEqual({ alsoPopulation: null, keyFilter: null });
    expect(gridScopeNarrowing({ rows: [{ attribute_code: 'X' }], entityIds: null }).alsoPopulation).toEqual([{ attribute_code: 'X' }]);
    expect(gridScopeNarrowing(null)).toEqual({ alsoPopulation: null, keyFilter: null });
  });

  it('tags search hits that are not followed, without asking the database', async () => {
    const rpcs: string[] = [];
    const context = {
      user: { id: 'u1' },
      supabase: { rpc: async (fn: string) => { rpcs.push(fn); return { data: follows, error: null }; } },
    } as any;
    const tagged = await tagHitsByViewScope(context, [
      { id: 'f3', domainCode: 'FUND' }, { id: 'f1', domainCode: 'FUND' }, { id: 'd1', domainCode: 'DEAL' },
    ]);
    expect(tagged.map((h) => [h.id, h.outsideScope])).toEqual([['f1', false], ['d1', false], ['f3', true]]);
    expect(rpcs).toEqual(['view_scope_for_caller']);
  });
});
