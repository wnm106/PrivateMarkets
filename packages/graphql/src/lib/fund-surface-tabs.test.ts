import { describe, expect, it } from 'vitest';
import { FUND_TAB_INFO, fundTabs, pendingFundTabs, type FundTabSource } from './fund-surface-tabs';

const bar = { label: 'Software', amount: 40, sharePct: 40, limitPct: 25, status: 'OVER', ruleCode: 'SECTOR_LIMIT' };

/** A fund load as the server returns it: rows carry ids and fields the tabs do not read. */
const fund = {
  fundName: 'Fund III', reportingDate: '2026-09-30', commitmentsClosed: '2024-01-15', investmentPeriodEnd: '2028-01-15', monthsRemaining: 16,
  nav: 90, commitments: 200, called: 100, distributed: 20, unfunded: 100, netPaidIn: 80,
  grossIrr: 0.12, feeDrag: 0.01, expenseDrag: 0.005, carryDrag: 0.015, netIrr: 0.09, tvpi: 1.1, dpi: 0.2, rvpi: 0.9,
  cash: 5, unfundedBorrower: 10, liquidityMin: 1.2, targetCalledPct: 90, facilityAvailability: 15, availableLiquidity: 20, liquidityCoverage: 2,
  investmentsFairValue: 100, activePositions: 1, sectorCount: 1, floatingRatePct: 100, weightedLeverage: 4.5, weightedMark: 98, marksBelow: 0,
  reviewOpen: 1, reviewFlagged: 2, certified: false, tolerancePct: 0.5, periodLabel: 'Q3 2026', investorCount: 1, statementId: 'stmt-1',
  facility: { id: 'fac-1', name: 'Sub line', commitment: 50, drawn: 35, borrowingBase: 50, availability: 15, utilization: 0.7, maturity: '2029-01-01' },
  navChart: { labels: ['Q3'], values: [90] },
  pacingChart: { labels: ['Q3'], plan: [55], actual: [50], projected: [null] },
  activityChart: { labels: ['Q3'], calls: [10], distributions: [2] },
  rollforward: [{ id: 'l1', label: 'Opening NAV', role: 'OPENING', administrator: 85 }],
  composition: [{ id: 'l2', label: 'Investments', administrator: 100 }],
  plans: [{ id: 'p1', label: 'Q3 2026', quarterEnd: '2026-09-30', future: false, callAmount: 10, cumulative: 100, calledPct: 50, unfunded: 100, planPct: 55, versusPts: -5 }],
  activities: [{ id: 'a1', date: '2026-08-01', label: 'Call 4', kind: 'CAPITAL_CALL', amount: 10, signed: 10, status: 'FUNDED', statusLabel: 'Funded', outstanding: 0, notice: 'n', pctOfCommitments: 5 }],
  statements: [{ kind: 'BS', title: 'Statement of Assets and Liabilities', period: 'As of Q3', comparable: true, rows: [{ id: 'r1', label: 'Cash', role: 'LINE', indent: 0, administrator: 5, shadow: 5.1, variance: -0.1, variancePct: -2, status: 'FLAGGED' }] }],
  marks: [{ id: 'm1', name: 'Acme TL', mark: 98, agent: 99, difference: -1, impact: -0.1, status: 'OPEN' }],
  positions: [{ id: 'x1', issuerId: 'i1', strategyCode: 'DL', name: 'Acme TL', strategy: 'Direct lending', sector: 'Software', issuer: 'Acme', cost: 95, fairValue: 100, income: 4, realized: 0, gain: 5, moic: 1.09, grossIrr: 0.11, mark: 98, coupon: 'S+550', leverage: 4.5, floating: true, active: true }],
  forecastLabels: ['Q4'],
  forecastRows: [{ label: 'Calls', emphasize: true, cells: [{ amount: 12, entityId: 'f1', attributeCode: 'CALL' }] }],
  investors: [{ id: 'v1', investorId: 'inv-1', typeCode: 'PENSION', name: 'State Pension', typeLabel: 'Pension', commitment: 200, sharePct: 100, called: 100, unfunded: 100, distributions: 20, nav: 90, status: 'ACTIVE', pastDue: 0, source: 'STATEMENT', statementDate: '2026-09-30', statementId: 's1' }],
  investorTypes: [{ label: 'Pension', amount: 200, sharePct: 100 }],
  exposure: { strategy: [{ ...bar, key: 'DL', ruleId: 'rule-1', thresholdId: 't1' }], sector: [], issuer: [] },
  pacing: { calledPct: 50, planPct: 55, planLabel: 'Q3 2026', behindPts: 5, behindAmount: 10, requiredCall: 8, trailingCall: 6, quartersRemaining: 5, callToTarget: 40 },
  nextCall: { id: 'c5', amount: 12, notice: '2026-10-15', date: '2026-11-01' },
  largestInvestor: { name: 'State Pension', sharePct: 100 },
  pastDue: null,
};

describe('fund surface tabs', () => {
  it('builds every unconditional tab, and the conditional ones only when the surface rules open them', () => {
    expect(Object.keys(fundTabs(fund, new Set()))).toEqual(['nav', 'pacing', 'activity', 'review', 'returns', 'liquidity', 'investors', 'exposure', 'positions']);
    expect(fundTabs(fund, new Set()).positions.data).toBeNull();
    expect(pendingFundTabs(new Set()).positions.data).toBeNull();
    expect(Object.keys(fundTabs(fund, new Set(['accounts', 'filings'])))).toContain('accounts');
    expect(Object.keys(pendingFundTabs(new Set(['filings'])))).toContain('filings');
    expect(Object.values(pendingFundTabs(new Set())).every((tab) => tab.data === null)).toBe(true);
  });

  it('carries each tab\'s label, purpose and reading notes', () => {
    const tabs = fundTabs(fund, new Set());
    expect(tabs.exposure.label).toBe(FUND_TAB_INFO.exposure.label);
    expect(tabs.exposure.howToRead).toBe(FUND_TAB_INFO.exposure.howToRead);
  });

  it('publishes the story without ids or fields only the server load carries', () => {
    const text = JSON.stringify(fundTabs(fund, new Set(['accounts', 'filings'])));
    for (const field of ['"id"', 'ruleId', 'thresholdId', 'issuerId', 'entityId', 'attributeCode', 'statementId', 'quarterEnd', 'Sub line']) {
      expect(text).not.toContain(field);
    }
    const tabs = fundTabs(fund, new Set());
    expect((tabs.exposure.data as { byStrategy: unknown[] }).byStrategy[0]).toEqual(bar);
    expect((tabs.activity.data as { nextCall: unknown }).nextCall).toEqual({ amount: 12, notice: '2026-10-15', date: '2026-11-01' });
  });

  it('gives the call still to make and the quarters it is spread over, so a reader never divides them out', () => {
    const pacing = (fundTabs(fund, new Set()).pacing.data as { pacing: Record<string, unknown> }).pacing;
    expect(pacing).toMatchObject({ requiredCall: 8, quartersRemaining: 5, callToTarget: 40 });
    expect(FUND_TAB_INFO.pacing.howToRead).toMatch(/quartersRemaining/);
  });
});
