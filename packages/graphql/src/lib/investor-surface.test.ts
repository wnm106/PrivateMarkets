import { describe, expect, it } from 'vitest';
import { xirr } from './calc-engine';
import {
  buildInvestorBook, buildLookthrough, quarterEnd, quarterEndsBetween, quarterLabel,
  type BookAccount, type BookInput, type Labels,
} from './investor-surface';

const M = 1_000_000;

const labels: Labels = {
  type: { PENSION: 'Pension' },
  tax: { TAX_EXEMPT: 'Tax-exempt' },
  kyc: { CLEARED: 'Cleared' },
  country: { US: 'United States' },
  role: { MAIN_FUND: 'Main fund', CO_INVEST: 'Co-invest vehicle' },
  strategy: { DIRECT_LENDING: 'Direct lending', SPECIAL_SITUATIONS: 'Special situations' },
  instrument: { LOAN: 'Loan' },
  status: { CURRENT: 'Current' },
  industry: { HIGH_TECH: 'High Tech Industries', HEALTHCARE_PHARMACEUTICALS: 'Healthcare & Pharmaceuticals' },
};

function account(id: string, fundId: string, periodEnd: string, opening: number, contributions: number, distributions: number, pnl: number, itd: [number, number]): BookAccount {
  return {
    id, name: id, investorId: 'inv', fundId, periodEnd, opening, contributions, distributions, pnl, mgmtFee: null, carry: 0, other: null,
    closing: opening + contributions - distributions + pnl, commitment: 100 * M, contributedItd: itd[0], distributedItd: itd[1],
    unfunded: 100 * M - itd[0], ownershipPct: 10,
  };
}

function input(over: Partial<BookInput> = {}): BookInput {
  return {
    asOf: '2026-11-26',
    labels,
    investors: [{
      id: 'inv', code: 'INV', name: 'Northgate', type: 'PENSION', domicile: 'US', taxStatus: 'TAX_EXEMPT',
      aum: 10_000 * M, pmTargetPct: 15, since: '2019-03-01', kycStatus: 'CLEARED', consultant: '',
    }],
    funds: [
      {
        id: 'main', code: 'MAIN', name: 'Main Fund', programId: 'prog', programName: 'Program', role: 'MAIN_FUND', strategy: 'SPECIAL_SITUATIONS',
        vintage: '2024', totalCommitments: 1000 * M, nav: 900 * M, activities: [],
      },
      {
        id: 'est', code: 'EST', name: 'Senior Credit II', programId: null, programName: null, role: 'MAIN_FUND', strategy: 'DIRECT_LENDING',
        vintage: '2024', totalCommitments: 600 * M, nav: 300 * M,
        activities: [
          { id: 'a1', date: '2025-02-14', kind: 'CAPITAL_CALL', status: 'FUNDED', amount: 240 * M },
          { id: 'a2', date: '2026-03-27', kind: 'DISTRIBUTION', status: 'PAID', amount: 30 * M },
          { id: 'a3', date: '2026-12-18', kind: 'CAPITAL_CALL', status: 'PROJECTED', amount: 60 * M },
        ],
      },
    ],
    commitments: [
      { id: 'c1', code: 'C1', name: 'Northgate in Main', investorId: 'inv', fundId: 'main', amount: 100 * M, date: '2025-09-30', status: 'CURRENT', pastDue: null },
      { id: 'c2', code: 'C2', name: 'Northgate in Senior', investorId: 'inv', fundId: 'est', amount: 60 * M, date: '2025-01-31', status: 'CURRENT', pastDue: null },
    ],
    accounts: [
      account('s1', 'main', '2025-09-30', 0, 40 * M, 0, 1 * M, [40 * M, 0]),
      account('s2', 'main', '2025-12-31', 41 * M, 30 * M, 2 * M, 2 * M, [70 * M, 2 * M]),
      account('s3', 'main', '2026-06-30', 71 * M, 10 * M, 3 * M, 3 * M, [80 * M, 5 * M]),
    ],
    ...over,
  };
}

describe('quarters', () => {
  it('finds the quarter end and its label', () => {
    expect(quarterEnd('2026-11-26')).toBe('2026-12-31');
    expect(quarterEnd('2026-06-30')).toBe('2026-06-30');
    expect(quarterLabel('2026-06-30')).toBe('Q2 2026');
  });

  it('lists quarter ends up to a date', () => {
    expect(quarterEndsBetween('2025-11-14', '2026-07-01')).toEqual(['2025-12-31', '2026-03-31', '2026-06-30']);
  });
});

describe('buildInvestorBook', () => {
  it('reads capital from the latest statement on file', () => {
    const book = buildInvestorBook(input(), 'inv')!;
    const main = book.holdings.find((holding) => holding.fundId === 'main')!;
    expect(main).toMatchObject({
      source: 'STATEMENT', statementDate: '2026-06-30', statementId: 's3', statementCount: 3,
      called: 80 * M, distributed: 5 * M, nav: 81 * M, unfunded: 20 * M, sharePct: 10,
      roleLabel: 'Main fund', strategyLabel: 'Special situations',
    });
    expect(main.tvpi).toBeCloseTo(86 / 80, 6);
    expect(main.dpi).toBeCloseTo(5 / 80, 6);
    expect(main.netIrr).toBeGreaterThan(0);
  });

  it('names the quarters with no statement on file', () => {
    const main = buildInvestorBook(input(), 'inv')!.holdings.find((holding) => holding.fundId === 'main')!;
    expect(main.missingPeriods).toEqual(['2026-03-31', '2026-09-30']);
  });

  it('estimates a commitment with no statement as its share of the fund, and says so', () => {
    const book = buildInvestorBook(input(), 'inv')!;
    const estimate = book.holdings.find((holding) => holding.fundId === 'est')!;
    // 60 of 600 committed is a tenth of the fund's funded calls, paid distributions and NAV. The projected call is not counted.
    expect(estimate).toMatchObject({ source: 'ESTIMATE', sharePct: 10, called: 24 * M, distributed: 3 * M, nav: 30 * M, unfunded: 36 * M });
    expect(estimate.gaps[0]).toMatch(/No capital account statement on file/);
    expect(book.totals.estimatedInvestments).toBe(1);
    expect(book.totals.estimatedPct).toBeCloseTo(60 / 160 * 100, 6);
  });

  it('adds up the investor and groups it by strategy', () => {
    const book = buildInvestorBook(input(), 'inv')!;
    expect(book.totals).toMatchObject({ investments: 2, commitment: 160 * M, called: 104 * M, distributed: 8 * M, nav: 111 * M });
    expect(book.totals.tvpi).toBeCloseTo(119 / 104, 6);
    expect(book.byStrategy.map((group) => [group.label, group.commitment])).toEqual([['Special situations', 100 * M], ['Direct lending', 60 * M]]);
    expect(book.profile.commitmentPctOfAum).toBeCloseTo(1.6, 6);
    expect(book.profile.gaps).toEqual(['Consultant']);
  });

  it('puts each flow in its quarter and runs the totals forward', () => {
    const quarters = buildInvestorBook(input(), 'inv')!.quarters;
    expect(quarters.map((quarter) => quarter.periodEnd)).toEqual(['2025-03-31', '2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30']);
    expect(quarters[0]).toMatchObject({ contributions: 24 * M, estimated: true, statementNav: null });
    expect(quarters[2]).toMatchObject({ contributions: 30 * M, distributions: 2 * M, statementNav: 71 * M, statements: 1, estimated: false });
    expect(quarters[4]).toMatchObject({ cumulativeCalled: 104 * M, cumulativeDistributed: 8 * M });
  });

  it('splits every quarter by fund so the parts add up to the quarter', () => {
    const quarters = buildInvestorBook(input(), 'inv')!.quarters;
    for (const quarter of quarters) {
      expect(quarter.funds.reduce((sum, fund) => sum + fund.contributions, 0)).toBeCloseTo(quarter.contributions, 6);
      expect(quarter.funds.reduce((sum, fund) => sum + fund.distributions, 0)).toBeCloseTo(quarter.distributions, 6);
    }
    expect(quarters[0].funds).toHaveLength(1);
    expect(quarters[2].funds.find((fund) => fund.statementNav != null)?.statementNav).toBe(71 * M);
  });

  it('gives no IRR when the statements start part way through', () => {
    const late = input();
    late.accounts = late.accounts.slice(1);
    const main = buildInvestorBook(late, 'inv')!.holdings.find((holding) => holding.fundId === 'main')!;
    expect(main.netIrr).toBeNull();
    expect(main.irrNote).toMatch(/start after the first contribution/);
    // Capital to date still comes from the statement's own to-date figures.
    expect(main.called).toBe(80 * M);
  });

  it('flags a statement that does not roll and a fund with nothing to take a share of', () => {
    const broken = input();
    broken.accounts[2] = { ...broken.accounts[2], closing: broken.accounts[2].closing! + 5 * M };
    broken.funds[1] = { ...broken.funds[1], totalCommitments: null, role: '' };
    const book = buildInvestorBook(broken, 'inv')!;
    expect(book.holdings.find((holding) => holding.fundId === 'main')!.gaps).toContain('1 statement does not roll from opening to closing');
    expect(book.statements.find((statement) => statement.id === 's3')).toMatchObject({ rolls: false, difference: -5 * M });
    const none = book.holdings.find((holding) => holding.fundId === 'est')!;
    expect(none).toMatchObject({ source: 'NONE', called: null, nav: null, sharePct: null });
    expect(none.gaps).toEqual(expect.arrayContaining(['The fund has no vehicle role', 'The fund has no total commitments, so there is no look-through']));
  });

  it('lists every cash flow behind each IRR, ending with the value left', () => {
    const book = buildInvestorBook(input(), 'inv')!;
    const solve = (flows: Array<{ date: string; amount: number }>) => xirr(flows.map((flow) => flow.date), flows.map((flow) => flow.amount))! * 100;
    for (const rated of [...book.holdings, book.totals]) {
      expect(rated.irrFlows[0].amount).toBeLessThan(0);
      expect(solve(rated.irrFlows)).toBeCloseTo(rated.netIrr!, 6);
      expect(rated.irrFlows.reduce((sum, flow) => sum + flow.amount, 0)).toBeCloseTo((rated.nav ?? 0) + (rated.distributed ?? 0) - (rated.called ?? 0), 2);
    }
    const main = book.holdings.find((holding) => holding.fundId === 'main')!;
    expect(main.irrFlows.at(-1)).toMatchObject({ kind: 'NAV', date: '2026-06-30', amount: 81 * M, recordId: 's3', estimated: false });
    // The pooled rate values every fund on one day: today, when any figure is an estimate.
    expect(new Set(book.totals.irrFlows.filter((flow) => flow.kind === 'NAV').map((flow) => flow.date)).size).toBe(1);
  });

  it('lists no cash flows where there is no IRR', () => {
    const late = input();
    late.accounts = late.accounts.slice(1);
    const book = buildInvestorBook(late, 'inv')!;
    expect(book.holdings.find((holding) => holding.fundId === 'main')!.irrFlows).toEqual([]);
    expect(book.totals.irrFlows).toEqual([]);
  });

  it('ignores statements dated after the As Of date', () => {
    const main = buildInvestorBook(input({ asOf: '2026-01-15' }), 'inv')!.holdings.find((holding) => holding.fundId === 'main')!;
    expect(main).toMatchObject({ statementDate: '2025-12-31', called: 70 * M, nav: 71 * M, missingPeriods: [] });
  });

  it('returns nothing for an investor it was not given', () => {
    expect(buildInvestorBook(input(), 'other')).toBeNull();
  });
});

describe('buildLookthrough', () => {
  const positions = [
    { positionId: 'p1', positionName: 'Acme TL', fundId: 'main', issuerId: 'acme', issuerName: 'Acme', sector: 'HIGH_TECH', instrument: 'LOAN', fairValue: 200 * M },
    { positionId: 'p2', positionName: 'Borealis TL', fundId: 'main', issuerId: 'bor', issuerName: 'Borealis', sector: 'Healthcare', instrument: 'LOAN', fairValue: 100 * M },
    { positionId: 'p3', positionName: 'Acme DDTL', fundId: 'est', issuerId: 'acme', issuerName: 'Acme', sector: 'High Tech Industries', instrument: '', fairValue: 50 * M },
  ];

  it('takes the commitment share of each holding and adds it up by issuer, sector and fund', () => {
    const book = buildInvestorBook(input(), 'inv')!;
    const look = buildLookthrough(book.holdings, positions, labels);
    // A tenth of each fund: 20 + 10 from the main fund, 5 from the other.
    expect(look.total).toBe(35 * M);
    expect(look.byIssuer.map((bar) => [bar.label, bar.amount, bar.funds])).toEqual([['Acme', 25 * M, 2], ['Borealis', 10 * M, 1]]);
    // Industry is the issuer's Moody's industry, by code or by its exact label. Free text is not an industry.
    expect(look.bySector.map((bar) => [bar.label, bar.amount])).toEqual([['High Tech Industries', 25 * M], ['No industry recorded', 10 * M]]);
    expect(look.byInstrument.map((bar) => bar.label)).toEqual(['Loan', 'No instrument type recorded']);
    const main = look.funds.find((fund) => fund.fundId === 'main')!;
    expect(main).toMatchObject({ sharePct: 10, positions: 2, fundFairValue: 300 * M, amount: 30 * M });
    expect(main.coveragePct).toBeCloseTo(300 / 900 * 100, 6);
    expect(look.rows[0]).toMatchObject({ positionId: 'p1', amount: 20 * M });
    expect(look.rows[0].pctOfTotal).toBeCloseTo(20 / 35 * 100, 6);
  });

  it('leaves out a fund it has no share of, and says why', () => {
    const noShare = input();
    noShare.funds[1] = { ...noShare.funds[1], totalCommitments: null };
    const look = buildLookthrough(buildInvestorBook(noShare, 'inv')!.holdings, positions, labels);
    expect(look.total).toBe(30 * M);
    expect(look.funds.find((fund) => fund.fundId === 'est')).toMatchObject({ amount: 0, note: 'No share: the fund has no total commitments.' });
  });
});
