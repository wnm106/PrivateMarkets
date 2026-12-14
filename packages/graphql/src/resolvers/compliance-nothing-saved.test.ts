import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  anchors: { asOf: '2026-12-14', knowledge: '2026-12-14T23:59:59Z', dealCode: 'DEAL-1', clientId: 'client-1', fundIds: [] as string[] },
  draftCalls: [] as unknown[][],
  planFunds: [] as string[][],
}));

vi.mock('../lib/allocation-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/allocation-store')>();
  return {
    ...actual,
    loadDealScoreAnchors: vi.fn(async () => store.anchors),
    loadAllocationDraft: vi.fn(async (...args: unknown[]) => {
      store.draftCalls.push(args);
      return { marker: 'draft' };
    }),
    previewFromDraft: vi.fn(() => ({ rows: [{ fundId: 'fund-parent' }, { fundId: 'fund-sleeve' }] })),
  };
});

vi.mock('../lib/deal-hypo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/deal-hypo')>();
  return { ...actual, assertMayScoreDeal: vi.fn(async () => 'user-1') };
});

vi.mock('../lib/deal-compliance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/deal-compliance')>();
  return {
    ...actual,
    loadDealScorePlans: vi.fn(async (_compliance: unknown, fundIds: Iterable<string>) => {
      const funds = [...fundIds];
      store.planFunds.push(funds);
      return funds.length ? [{ rule: { id: 'rule-1', rule_code: 'ISSUER_CAP', rule_name: 'Issuer cap', rule_category: 'CONCENTRATION', is_active: true }, anchorIds: funds, groupLabel: null }] : [];
    }),
    ruleVersionsAt: vi.fn(async () => new Map()),
    scoreDealFunds: vi.fn(async () => [
      { id: 'res-1', ruleId: 'rule-1', anchorEntityId: 'fund-parent', contributingEntityIds: [] },
    ]),
  };
});

import { complianceResolvers } from './compliance';

/** A client whose every read answers with no rows. */
function emptyClient(): any {
  const chain: any = new Proxy(function () {}, {
    get(_target, property) {
      if (property === 'then') return (resolve: (value: unknown) => void) => resolve({ data: [], error: null });
      if (property === 'maybeSingle') return async () => ({ data: null, error: null });
      return chain;
    },
    apply() {
      return chain;
    },
  });
  return chain;
}

function context() {
  const client = emptyClient();
  return { supabase: client, supabaseAdmin: client, user: { id: 'user-1' }, requestId: 'test', loaders: {} } as any;
}

describe('scoreDealCompliance with nothing saved on the deal', () => {
  const score = complianceResolvers.Mutation.scoreDealCompliance;

  beforeEach(() => {
    store.draftCalls.length = 0;
    store.planFunds.length = 0;
  });

  it('scores the funds the allocation offers the deal to, and says nothing is saved', async () => {
    store.anchors.fundIds = [];
    const result: any = await score(undefined, { dealId: 'deal-1', asOfDate: '2026-12-14', knowledgeDate: null } as any, context());
    expect(result.errors).toEqual([]);
    expect(result.nothingSaved).toBe(true);
    expect(store.planFunds).toEqual([['fund-parent', 'fund-sleeve']]);
    expect(result.rules.map((rule: any) => rule.ruleCode)).toEqual(['ISSUER_CAP']);
    expect(result.results).toHaveLength(1);
    // The draft is read with no holds or adjustments: the saved holds, nothing staged.
    expect(store.draftCalls[0].slice(1, 5)).toEqual(['deal-1', '2026-12-14', null, null]);
  });

  it('scores only the funds holding the deal once something is saved', async () => {
    store.anchors.fundIds = ['fund-sleeve'];
    const result: any = await score(undefined, { dealId: 'deal-1', asOfDate: '2026-12-14', knowledgeDate: null } as any, context());
    expect(result.nothingSaved).toBe(false);
    expect(store.draftCalls).toHaveLength(0);
    expect(store.planFunds).toEqual([['fund-sleeve']]);
  });
});
