import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readEntitySurface } from '@tapestrai/graphql/src/lib/surface-reader';
import { buildTabs, TAB_INFO } from '../../../../surfaces/performance/src/lib/publish';
import { DEFAULT_SPEC } from '../../../../surfaces/performance/src/lib/adhoc';
// Registers the readable surfaces (vi.mock below is hoisted above these imports).
import './surface-tools';

/** The loads the Performance reader makes, as the server answers them. */
const store = vi.hoisted(() => ({
  domainOf: new Map<string, string>(),
  familyCalls: [] as Array<{ fundId: string; asOfDate?: string | null; knowledgeDate?: string | null }>,
  bookCalls: [] as Array<{ fundIds: string[]; asOfDate?: string | null; knowledgeDate?: string | null }>,
  book: null as unknown,
  incomeCalls: [] as Array<{ fundIds: string[]; from?: string | null; to: string; knowledgeDate?: string | null }>,
}));

vi.mock('@tapestrai/graphql/src/lib/fund-surface', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tapestrai/graphql/src/lib/fund-surface')>()),
  loadEntities: async (_supabase: unknown, ids: string[]) => ids.filter((id) => store.domainOf.has(id)).map((id) => ({ id, entity_code: id, entity_name: id, domain_code: store.domainOf.get(id) })),
}));

vi.mock('@tapestrai/graphql/src/lib/performance-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tapestrai/graphql/src/lib/performance-store')>()),
  fundFamilyIds: async (_supabase: unknown, fundId: string, asOfDate?: string | null, knowledgeDate?: string | null) => {
    store.familyCalls.push({ fundId, asOfDate, knowledgeDate });
    return ['fam-1', 'fund-a', 'fund-b'];
  },
  loadPerformanceBook: async (_supabase: unknown, args: { fundIds: string[]; asOfDate?: string | null; knowledgeDate?: string | null }) => {
    store.bookCalls.push(args);
    return store.book;
  },
}));

vi.mock('@tapestrai/graphql/src/lib/performance-income', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tapestrai/graphql/src/lib/performance-income')>()),
  loadPerformanceIncome: async (_supabase: unknown, args: { fundIds: string[]; from?: string | null; to: string; knowledgeDate?: string | null }) => {
    store.incomeCalls.push(args);
    return {
      from: args.from ?? null, to: args.to, knowledgeDate: null, lines: [],
      bases: [
        { code: 'CASH', label: 'Cash', kind: 'CASH', books: [{ bookId: 'fund-a', bookName: 'Fund III-A', status: 'LIVE', startsOn: '2026-01-01', lastRunAt: null, lockedThrough: null, reason: null }], positions: [{ bookId: 'fund-a', positionId: 'pos-1', pnl: { interest: 900, realized: 100 }, total: 1_000 }] },
        { code: 'GAAP', label: 'GAAP', kind: 'GAAP', books: [{ bookId: 'fund-a', bookName: 'Fund III-A', status: 'LIVE', startsOn: '2026-01-01', lastRunAt: null, lockedThrough: null, reason: null }], positions: [{ bookId: 'fund-a', positionId: 'pos-1', pnl: { interest: 950, amortization: 300 }, total: 1_250 }] },
      ],
    };
  },
}));

const metrics = (irr: number, paidIn: number) => ({ irr, moic: 1.2, dpi: 0.3, rvpi: 0.9, paidIn, distributed: paidIn * 0.3, opening: 0, closing: paidIn * 0.9, gain: paidIn * 0.2, legs: 4, excluded: 0 });
const group = (dimension: string, key: string, label: string, parentKey: string | null, irr: number, paidIn: number, net = true) => ({
  dimension, key, label, entityId: key, parentKey, gross: metrics(irr, paidIn), net: net ? metrics(irr - 0.03, paidIn) : null, positionIds: ['pos-1'], accountIds: ['acct-1'],
});

/** A family of two vehicles with one position, one deal and one investor, inception to date. */
function bookWith(irr: number) {
  return {
    asOfDate: '2026-09-30', knowledgeDate: '2026-09-30T23:59:59.999Z', sectors: ['Software'], unmeasuredPositions: 0,
    windows: [{
      key: 'ITD', label: 'Inception to date', startDate: null, endDate: '2026-09-30', netExcluded: false,
      total: group('TOTAL', 'TOTAL', 'Total', null, irr, 100),
      groups: [
        group('FAMILY', 'fam-1', 'Fund III', null, irr, 100),
        group('FUND', 'fund-a', 'Fund III-A', 'FAMILY|fam-1', irr, 60),
        group('FUND', 'fund-b', 'Fund III-B', 'FAMILY|fam-1', irr, 40),
        group('POSITION', 'pos-1', 'Acme TL', null, irr, 100, false),
        group('SECTOR', 'Software', 'Software', null, irr, 100, false),
        group('DEAL', 'deal-1', 'Acme', null, irr, 100, false),
        group('DEAL_FUND', 'deal-1|fund-a', 'Fund III-A', 'DEAL|deal-1', irr, 100, false),
        group('INVESTOR', 'inv-1', 'State Pension', null, irr, 100),
        group('INVESTOR_FUND', 'inv-1|fund-a', 'Fund III-A', 'INVESTOR|inv-1', irr, 100),
      ],
    }],
    funds: [
      { id: 'fam-1', code: 'F3', name: 'Fund III', familyId: 'fam-1', isFamily: true, vintage: '2022', strategy: 'Direct lending', reportedNetIrr: 9, reportedGrossIrr: 12, nav: 90 },
      { id: 'fund-a', code: 'F3A', name: 'Fund III-A', familyId: 'fam-1', isFamily: false, vintage: '2022', strategy: 'Direct lending', reportedNetIrr: null, reportedGrossIrr: null, nav: 50 },
    ],
    positions: [{ id: 'pos-1', name: 'Acme TL', fundId: 'fund-a', dealId: 'deal-1', trancheId: null, securityId: null, issuerId: 'iss-1', issuerName: 'Acme', sector: 'Software', sectorFrom: 'ISSUER', flows: [], marks: [] }],
    deals: [{ id: 'deal-1', name: 'Acme', sector: 'Software' }],
    investors: [{ id: 'inv-1', name: 'State Pension', type: 'Pension' }],
    accounts: [{ id: 'acct-1', investorId: 'inv-1', fundId: 'fund-a', statements: [{ recordId: 's1', recordName: 'Q3', periodEnd: '2026-09-30', contributions: 10, distributions: 2, closing: 90, commitment: 200, contributedItd: 100, distributedItd: 30, unfunded: 100 }] }],
  };
}

const supabase = {} as SupabaseClient;

describe('performance surface, read off-page', () => {
  beforeEach(() => {
    store.domainOf = new Map([['fund-a', 'FUND'], ['deal-1', 'DEAL']]);
    store.familyCalls = [];
    store.bookCalls = [];
    store.incomeCalls = [];
    store.book = bookWith(0.12);
  });

  it('reads every tab for a fund, measured over its family at the dates asked for', async () => {
    const read = await readEntitySurface(supabase, { entityId: 'fund-a', surface: 'performance', asOfDate: '2026-09-30', knowledgeDate: '2026-10-05' });
    expect(read.found).toBe(true);
    expect(read.surface).toBe('Performance');
    expect(read.available?.map((tab) => tab.key)).toEqual(['overview', 'portfolio', 'funds', 'investors', 'income', 'explore']);
    expect(store.familyCalls).toEqual([{ fundId: 'fund-a', asOfDate: '2026-09-30', knowledgeDate: '2026-10-05' }]);
    expect(store.bookCalls[0]).toMatchObject({ fundIds: ['fam-1', 'fund-a', 'fund-b'], asOfDate: '2026-09-30', knowledgeDate: '2026-10-05' });

    const funds = read.tabs!.funds.data as { measuredOver: string; families: Array<{ family: string; gross: { irr: number }; grossToNetIrr: number; vehicles: Array<{ vehicle: string }> }>; chosenVehicle: { vehicle: string } | null };
    expect(funds.measuredOver).toBe('Fund III and its vehicles, not the whole firm');
    expect(funds.families[0]).toMatchObject({ family: 'Fund III', gross: { irr: 0.12 } });
    expect(funds.families[0].grossToNetIrr).toBeCloseTo(-0.03);
    expect(funds.families[0].vehicles.map((v) => v.vehicle)).toEqual(['Fund III-A', 'Fund III-B']);
    // The fund read is the vehicle chosen on Funds.
    expect(funds.chosenVehicle?.vehicle).toBe('Fund III-A');
    expect((read.tabs!.investors.data as { investors: Array<{ investor: string }> }).investors[0].investor).toBe('State Pension');
    expect(read.tabs!.funds.howToRead).toContain('annualised XIRR');
    // Overview is the family's own, as the page shows it with the family picked in its tree.
    const overview = read.tabs!.overview.data as { scope: { level: string; name: string }; family: { gross: { irr: number } }; grossToNet: Array<{ vehicle: string }> };
    expect(overview.scope).toEqual({ level: 'family', name: 'Fund III' });
    expect(overview.family.gross.irr).toBe(0.12);
    expect(overview.grossToNet.map((row) => row.vehicle)).toEqual(['Fund III-A', 'Fund III-B']);
    // Income by basis over the same window, from the family's books, at the Known asked for.
    expect(store.incomeCalls).toEqual([{ fundIds: ['fam-1', 'fund-a', 'fund-b'], from: null, to: '2026-09-30', knowledgeDate: '2026-10-05' }]);
    const income = read.tabs!.income.data as { shownOn: string; groupedBy: string; total: Record<string, number>; rows: Array<{ deal: string; why?: string }> };
    expect(income.shownOn).toBe('GAAP');
    expect(income.groupedBy).toBe('deal');
    expect(income.total).toEqual({ Cash: 1_000, GAAP: 1_250, difference: 250 });
    expect(income.rows[0].deal).toBe('Acme');
    expect(income.rows[0].why).toContain('GAAP accreted $300 of discount');
  });

  it('adds the pane only when the pane asks, and leaves the assistant read as it was', async () => {
    const plain = await readEntitySurface(supabase, { entityId: 'fund-a', surface: 'performance' });
    expect(plain.pane).toBeUndefined();
    const read = await readEntitySurface(supabase, { entityId: 'fund-a', surface: 'performance', pane: true });
    // Performance declares no summary, so every tab shows its first figures, in the surface's order.
    expect(read.pane?.length).toBeGreaterThan(0);
    expect(read.pane!.every((tab) => !tab.summary && tab.facts.length <= 8)).toBe(true);
    expect(read.pane![0].key).toBe('overview');
    expect(read.tabs).toEqual(plain.tabs);
  });

  it('names only the tabs asked for, with their rows', async () => {
    const read = await readEntitySurface(supabase, { entityId: 'fund-a', surface: 'Performance', tabs: ['funds', 'Portfolio'] });
    expect(Object.keys(read.tabs!)).toEqual(['funds', 'portfolio']);
    expect((read.tabs!.portfolio.data as { deals: Array<{ deal: string }> }).deals[0].deal).toBe('Acme');
  });

  it('reads a later book as a moved IRR, so the brief can compare two dates', async () => {
    const before = await readEntitySurface(supabase, { entityId: 'fund-a', surface: 'performance', tabs: ['funds'], asOfDate: '2026-06-30' });
    store.book = bookWith(0.14);
    const after = await readEntitySurface(supabase, { entityId: 'fund-a', surface: 'performance', tabs: ['funds'], asOfDate: '2026-09-30' });
    const irr = (read: typeof before) => (read.tabs!.funds.data as { families: Array<{ gross: { irr: number } }> }).families[0].gross.irr;
    expect(irr(before)).toBe(0.12);
    expect(irr(after)).toBe(0.14);
  });

  it('does not read a record that is not a fund', async () => {
    const read = await readEntitySurface(supabase, { entityId: 'deal-1', surface: 'performance' });
    expect(read.found).toBe(false);
    expect(store.bookCalls).toEqual([]);
  });

  it('builds the tabs the page publishes when no scope is given: no measuredOver', () => {
    const book = bookWith(0.12) as unknown as Parameters<typeof buildTabs>[0]['book'];
    const page = buildTabs({ book, windowKey: 'ITD', adhoc: { book, spec: DEFAULT_SPEC, stale: false } });
    expect(Object.keys(page)).toEqual(Object.keys(TAB_INFO));
    for (const tab of Object.values(page)) if (tab.data) expect(tab.data).not.toHaveProperty('measuredOver');
    // Income is read from the ledger in its own load: null until it is in.
    expect(page.income.data).toBeNull();
    expect(Object.keys(page.funds.data!)).toEqual(['period', 'firmTotal', 'needsAttention', 'grossIrrMedian', 'families', 'moreFamilies', 'chosenVehicle']);
  });
});
