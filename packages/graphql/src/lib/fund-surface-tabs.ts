/**
 * What each tab of the fund surface tells the assistant.
 *
 * One builder for both readers: the fund page publishes these tabs as the screen
 * data (docs/SURFACE_TABS.md), and the read_surface tool returns the same tabs for
 * a fund the user is not looking at. Both build from the one fund surface load, so
 * the assistant and the screen never disagree. Amounts are in dollars.
 *
 * The input is the fields the tabs read, so the page's GraphQL result and the
 * server's loadFundSurface both fit it. Nested objects are copied field by field:
 * the server's rows carry more fields than the page asks for, and ids mean nothing
 * to a reader.
 */

import type { PaneSummary } from './pane-summary';

/** One tab as the assistant reads it. The same shape as TabPayload in apps/web/lib/view-context.ts. */
export interface SurfaceTab {
  label: string;
  purpose: string;
  howToRead?: string;
  data: Record<string, unknown> | null;
}

interface TabLine {
  label: string;
  role?: string;
  administrator: number | null;
  shadow?: number | null;
  variance?: number | null;
  variancePct?: number | null;
  status?: string | null;
}

interface TabBar {
  label: string;
  amount: number;
  sharePct: number | null;
  limitPct: number | null;
  status: string;
  ruleCode: string | null;
}

interface TabPosition {
  name: string;
  strategy: string;
  sector: string;
  issuer: string;
  cost: number;
  fairValue: number;
  income: number;
  realized: number;
  gain: number;
  moic: number | null;
  grossIrr: number | null;
  mark: number | null;
  coupon: string;
  leverage: number | null;
  floating: boolean;
  active: boolean;
}

interface TabInvestor {
  name: string;
  typeLabel: string;
  commitment: number;
  sharePct: number | null;
  called: number;
  unfunded: number;
  distributions: number;
  nav: number;
  status: string;
  pastDue: number;
  source: string;
  statementDate: string | null;
}

/** The fields of a fund surface load that the tabs read. */
export interface FundTabSource {
  fundName: string;
  reportingDate: string;
  commitmentsClosed: string;
  investmentPeriodEnd: string;
  monthsRemaining: number | null;
  nav: number;
  commitments: number;
  called: number;
  distributed: number;
  unfunded: number;
  netPaidIn: number;
  grossIrr: number | null;
  feeDrag: number | null;
  expenseDrag: number | null;
  carryDrag: number | null;
  netIrr: number | null;
  tvpi: number | null;
  dpi: number | null;
  rvpi: number | null;
  cash: number;
  unfundedBorrower: number;
  liquidityMin: number;
  targetCalledPct: number;
  facilityAvailability: number;
  availableLiquidity: number;
  liquidityCoverage: number | null;
  investmentsFairValue: number;
  activePositions: number;
  sectorCount: number;
  floatingRatePct: number | null;
  weightedLeverage: number | null;
  weightedMark: number | null;
  marksBelow: number;
  reviewOpen: number;
  reviewFlagged: number;
  certified: boolean;
  tolerancePct: number;
  periodLabel: string;
  investorCount: number;
  facility: null | { commitment: number; drawn: number; borrowingBase: number; availability: number; utilization: number | null; maturity: string };
  navChart: { labels: string[]; values: Array<number | null> };
  pacingChart: { labels: string[]; plan: Array<number | null>; actual: Array<number | null>; projected: Array<number | null> };
  activityChart: { labels: string[]; calls: number[]; distributions: number[] };
  rollforward: TabLine[];
  composition: TabLine[];
  plans: Array<{ label: string; callAmount: number | null; cumulative: number | null; calledPct: number | null; unfunded: number | null; planPct: number | null; versusPts: number | null }>;
  activities: Array<{ date: string; label: string; kind: string; amount: number; statusLabel: string; outstanding: number | null; pctOfCommitments: number | null }>;
  statements: Array<{ title: string; period: string; comparable: boolean; rows: TabLine[] }>;
  marks: Array<{ name: string; mark: number | null; agent: number | null; difference: number | null; impact: number | null; status: string | null }>;
  positions: TabPosition[];
  positionViewsSummary?: string | null;
  forecastLabels: string[];
  forecastRows: Array<{ label: string; cells: Array<{ amount: number | null }> }>;
  investors: TabInvestor[];
  investorTypes: Array<{ label: string; amount: number; sharePct: number | null }>;
  exposure: { strategy: TabBar[]; sector: TabBar[]; issuer: TabBar[] };
  pacing: { calledPct: number | null; planPct: number | null; planLabel: string; behindPts: number | null; behindAmount: number | null; requiredCall: number | null; trailingCall: number | null; quartersRemaining: number; callToTarget: number | null };
  nextCall: { amount: number; notice: string; date: string } | null;
  largestInvestor: { name: string; sharePct: number | null } | null;
  pastDue: { name: string; amount: number | null } | null;
}

/** The name, purpose and reading notes of each tab, published whether or not the fund has loaded. */
export const FUND_TAB_INFO = {
  nav: {
    label: 'NAV',
    purpose: 'What the fund is worth at the reporting date: NAV, how it rolls forward and what it is made of.',
    howToRead: 'Amounts are in dollars from the administrator. navChart is quarter-end NAV. rollforward is the administrator\'s NAV roll-forward. composition lists the lines behind the NAV.',
  },
  pacing: {
    label: 'Capital pacing',
    purpose: 'Whether capital is being called on plan: called to date against the deployment plan, and the call needed to reach the target by the end of the investment period.',
    howToRead: 'behindPts above zero means behind plan. callToTarget is the capital still to call to reach targetCalledPct. requiredCall is callToTarget spread over quartersRemaining, the plan quarters from the As Of date to investmentPeriodEnd; monthsRemaining also counts from the As Of date, not from reportingDate. Compare requiredCall with trailingCall, the trailing four-quarter average.',
  },
  activity: {
    label: 'Capital activity',
    purpose: 'Capital calls and distributions: totals to date, the next projected call and each call or distribution.',
    howToRead: 'status is funded, paid, scheduled or projected. outstanding is what is still to be received on a call.',
  },
  review: {
    label: 'NAV statement review',
    purpose: 'Whether the administrator\'s NAV statements agree with our own calculation, line by line, and what must be resolved before the NAV is certified.',
    howToRead: 'variance is the difference between the administrator\'s figure and our own calculation (shadow). A line outside the tolerance is flagged. reviewOpen counts the flagged lines not yet resolved. certified means the NAV is signed off.',
  },
  returns: {
    label: 'Returns',
    purpose: 'How the fund has performed: gross to net IRR, TVPI, DPI and RVPI, and the return on each position against cost.',
    howToRead: 'IRRs are since inception. netIrr is after fees, expenses and the carry accrual. TVPI = (NAV + distributions) / paid-in; DPI = distributions / paid-in; RVPI = NAV / paid-in.',
  },
  liquidity: {
    label: 'Liquidity',
    purpose: 'Whether the fund can meet its obligations: cash, facility availability, unfunded commitments both ways and a four-quarter cash forecast.',
    howToRead: 'liquidityCoverage = (cash + facility availability) / unfunded borrower commitments, to be compared with liquidityMin. forecast rows are by quarter.',
  },
  investors: {
    label: 'Investors',
    purpose: 'Who has invested in the fund: each investor\'s commitment, called and unfunded capital, distributions and NAV share.',
    howToRead: 'Called, unfunded, distributions and NAV come from each investor\'s latest capital account statement (source STATEMENT, dated statementDate). An investor with no statement on file shows its commitment share of the fund\'s calls, distributions and NAV (source ESTIMATE). pastDue is called capital not yet received.',
  },
  exposure: {
    label: 'Exposure',
    purpose: 'How concentrated the investments are by strategy, sector and issuer, against their limits, and the active positions behind them.',
    howToRead: 'sharePct is the share of investments at fair value. limitPct is the hard limit from the compliance rule for that strategy, sector, or issuer (ruleCode). status is OVER above the hard limit and NEAR above the warning. A fund with sleeves (child funds) counts their positions too, as the compliance engine does.',
  },
  positions: {
    label: 'All positions',
    purpose: 'Every position across every fund, grouped by fund, with the saved view\'s filters, KPIs, highlights and expandable row detail.',
    howToRead: 'The tab mounts the saved position view "All positions by fund". Rows are grouped by fund and all groups open. The filter tree lists each field\'s distinct values and row counts, and narrows the visible records; KPI cards summarize every row the server returned for the view and its population filter, each record counted once, and do not change with the tree, search or page. The grid shows one page at a time: pagination.page is the page on screen (1 based), pagination.pages is how many pages there are, and pagination.pageSize is the rows a page is set to; matched is every row the server returned, shown is the rows left by the filter tree and search across all loaded rows, and rows lists up to 60 of those loaded rows, not only the current page. Expand a position row to resolve its dashboard from the row\'s facts at your As Of and Known dates; only the expanded row\'s dashboard loads.',
  },
  accounts: {
    label: 'Capital accounts',
    purpose: 'Each investor\'s capital account in a closed-end fund: commitment, called, unfunded, distributions and NAV.',
    howToRead: 'An account with source STATEMENT is read from the investor\'s latest capital account statement (PCAP), dated statementDate. An account with source ESTIMATE has no statement on file and is the investor\'s commitment share of the fund\'s own calls, distributions and NAV. called, unfunded and distributions are the totals of the accounts; fundActivityCalled and fundActivityDistributions are what the fund\'s own capital activity records, which can differ when statements are on file and the activity is not.',
  },
  filings: {
    label: 'Shareholder filings',
    purpose: 'The statements that go into a public BDC\'s shareholder report, and whether the NAV behind them is certified.',
  },
} satisfies Record<string, Omit<SurfaceTab, 'data'>>;

/** Tabs the surface rules open for some funds only. */
const CONDITIONAL_TABS = new Set(['accounts', 'filings']);

const cap = <T,>(rows: T[], limit: number) => rows.slice(0, limit);

function exposureStory(bar: TabBar) {
  return {
    label: bar.label,
    amount: bar.amount,
    sharePct: bar.sharePct,
    limitPct: bar.limitPct,
    status: bar.status,
    ruleCode: bar.ruleCode,
  };
}

/**
 * The capital accounts added up. With statements on file this is what the investors' statements
 * say, which the fund's own capital activity may not have caught up with.
 */
export function accountTotals(fund: Pick<FundTabSource, 'investors'>) {
  const sum = (pick: (item: TabInvestor) => number) => fund.investors.reduce((total, item) => total + pick(item), 0);
  const statements = fund.investors.filter((item) => item.source === 'STATEMENT');
  return {
    called: sum((item) => item.called),
    unfunded: sum((item) => item.unfunded),
    distributions: sum((item) => item.distributions),
    nav: sum((item) => item.nav),
    accountsFromStatements: statements.length,
    accountsEstimated: fund.investors.length - statements.length,
    latestStatementDate: statements.map((item) => item.statementDate || '').sort().pop() || null,
  };
}

/**
 * Every tab with data: null, for while the fund is still loading. A conditional tab
 * is listed only when the surface rules are already known to open it.
 */
export function pendingFundTabs(open: ReadonlySet<string>): Record<string, SurfaceTab> {
  return Object.fromEntries(Object.entries(FUND_TAB_INFO)
    .filter(([key]) => !CONDITIONAL_TABS.has(key) || open.has(key))
    .map(([key, tab]) => [key, { ...tab, data: null }]));
}

/** Every tab of the fund surface, built from one load. `open` is the panel keys the surface rules render. */
/**
 * The fund page's pane summary (pane-summary.ts): what the Outlook pane shows for a fund, tab by
 * tab, from the data fundTabs publishes. Amounts are dollars; IRRs and percentages are in percent.
 * The order here is the order the pane shows the tabs; surface-reader.ts places Compliance after Liquidity.
 */
export const FUND_PANE: PaneSummary = {
  nav: [
    { label: 'NAV', path: 'nav', format: 'amount' },
    { label: 'Reporting date', path: 'reportingDate', format: 'date' },
    { label: 'NAV per 100 committed', path: 'navPer100Committed', format: 'number' },
    { label: 'Investments at fair value', path: 'investmentsFairValue', format: 'amount' },
    { label: 'Active positions', path: 'activePositions', format: 'number' },
    { label: 'Facility drawn', path: 'facilityDrawn', format: 'amount' },
  ],
  returns: [
    { label: 'Net IRR', path: 'netIrr', format: 'percent' },
    { label: 'Gross IRR', path: 'grossIrr', format: 'percent' },
    { label: 'TVPI', path: 'tvpi', format: 'multiple' },
    { label: 'DPI', path: 'dpi', format: 'multiple' },
    { label: 'RVPI', path: 'rvpi', format: 'multiple' },
  ],
  liquidity: [
    { label: 'Available liquidity', path: 'availableLiquidity', format: 'amount' },
    { label: 'Cash', path: 'cash', format: 'amount' },
    { label: 'Facility availability', path: 'facilityAvailability', format: 'amount' },
    { label: 'Liquidity coverage', path: 'liquidityCoverage', format: 'multiple' },
    { label: 'Callable investor commitments', path: 'callableInvestorCommitments', format: 'amount' },
    { label: 'Unfunded borrower commitments', path: 'unfundedBorrowerCommitments', format: 'amount' },
  ],
  pacing: [
    { label: 'Called', path: 'pacing.calledPct', format: 'percent' },
    { label: 'Plan', path: 'pacing.planPct', format: 'percent' },
    { label: 'Behind plan', path: 'pacing.behindPts', format: 'points' },
    { label: 'Call needed each quarter', path: 'pacing.requiredCall', format: 'amount' },
    { label: 'Investment period ends', path: 'investmentPeriodEnd', format: 'date' },
  ],
  activity: [
    { label: 'Called to date', path: 'called', format: 'amount' },
    { label: 'Distributed to date', path: 'distributed', format: 'amount' },
    { label: 'Net paid in', path: 'netPaidIn', format: 'amount' },
    { label: 'Next call', path: 'nextCall.amount', format: 'amount' },
    { label: 'Next call date', path: 'nextCall.date', format: 'date' },
  ],
  review: [
    { label: 'Period', path: 'period' },
    { label: 'Certified', path: 'certified', format: 'yesNo' },
    { label: 'Lines flagged', path: 'flagged', format: 'number' },
    { label: 'Still open', path: 'open', format: 'number' },
  ],
  investors: [
    { label: 'Investors', path: 'investorCount', format: 'number' },
    { label: 'Commitments', path: 'commitments', format: 'amount' },
    { label: 'Largest investor', path: 'largestInvestor.name' },
    { label: 'Largest investor share', path: 'largestInvestor.sharePct', format: 'percent' },
    { label: 'Past due', path: 'pastDue.name' },
  ],
  exposure: [
    { label: 'Active positions', path: 'activePositions', format: 'number' },
    { label: 'Sectors', path: 'sectors', format: 'number' },
    { label: 'Floating rate', path: 'floatingRatePct', format: 'percent' },
    { label: 'Weighted leverage', path: 'weightedLeverage', format: 'multiple' },
    { label: 'Weighted mark', path: 'weightedMark', format: 'number' },
    { label: 'Marks below 97', path: 'marksBelow97', format: 'number' },
  ],
};

export function fundTabs(fund: FundTabSource, open: ReadonlySet<string>): Record<string, SurfaceTab> {
  const navPer100 = fund.commitments ? (fund.nav / fund.commitments) * 100 : null;
  const line = (row: TabLine) => ({ label: row.label, administrator: row.administrator, shadow: row.shadow ?? null, variance: row.variance ?? null, variancePct: row.variancePct ?? null, status: row.status ?? null });
  const facility = fund.facility && {
    commitment: fund.facility.commitment, drawn: fund.facility.drawn, borrowingBase: fund.facility.borrowingBase,
    availability: fund.facility.availability, utilization: fund.facility.utilization, maturity: fund.facility.maturity,
  };
  return {
    nav: {
      ...FUND_TAB_INFO.nav,
      data: {
        fund: fund.fundName, reportingDate: fund.reportingDate, nav: fund.nav, navPer100Committed: navPer100,
        investmentsFairValue: fund.investmentsFairValue, activePositions: fund.activePositions,
        facilityDrawn: fund.facility?.drawn ?? 0,
        navChart: { labels: fund.navChart.labels, values: fund.navChart.values },
        rollforward: fund.rollforward.map((row) => ({ label: row.label, role: row.role, amount: row.administrator })),
        composition: fund.composition.map((row) => ({ label: row.label, amount: row.administrator })),
      },
    },
    pacing: {
      ...FUND_TAB_INFO.pacing,
      data: {
        pacing: {
          calledPct: fund.pacing.calledPct, planPct: fund.pacing.planPct, planLabel: fund.pacing.planLabel,
          behindPts: fund.pacing.behindPts, behindAmount: fund.pacing.behindAmount,
          requiredCall: fund.pacing.requiredCall, trailingCall: fund.pacing.trailingCall,
          quartersRemaining: fund.pacing.quartersRemaining, callToTarget: fund.pacing.callToTarget,
        },
        called: fund.called, commitments: fund.commitments, targetCalledPct: fund.targetCalledPct,
        investmentPeriodEnd: fund.investmentPeriodEnd, monthsRemaining: fund.monthsRemaining,
        chart: { labels: fund.pacingChart.labels, plan: fund.pacingChart.plan, actual: fund.pacingChart.actual, projected: fund.pacingChart.projected },
        plans: fund.plans.map((plan) => ({ label: plan.label, callAmount: plan.callAmount, cumulative: plan.cumulative, calledPct: plan.calledPct, unfunded: plan.unfunded, planPct: plan.planPct, versusPts: plan.versusPts })),
      },
    },
    activity: {
      ...FUND_TAB_INFO.activity,
      data: {
        called: fund.called, distributed: fund.distributed, netPaidIn: fund.netPaidIn,
        nextCall: fund.nextCall && { amount: fund.nextCall.amount, notice: fund.nextCall.notice, date: fund.nextCall.date },
        chart: { labels: fund.activityChart.labels, calls: fund.activityChart.calls, distributions: fund.activityChart.distributions },
        activities: cap(fund.activities, 60).map((item) => ({ date: item.date, label: item.label, kind: item.kind, amount: item.amount, status: item.statusLabel, outstanding: item.outstanding, pctOfCommitments: item.pctOfCommitments })),
      },
    },
    review: {
      ...FUND_TAB_INFO.review,
      data: {
        period: fund.periodLabel, certified: fund.certified, tolerancePct: fund.tolerancePct,
        flagged: fund.reviewFlagged, open: fund.reviewOpen,
        statements: fund.statements.map((statement) => ({ title: statement.title, period: statement.period, comparable: statement.comparable, lines: cap(statement.rows, 80).map(line) })),
        marks: cap(fund.marks, 60).map((mark) => ({ name: mark.name, mark: mark.mark, agent: mark.agent, difference: mark.difference, impact: mark.impact, status: mark.status })),
      },
    },
    returns: {
      ...FUND_TAB_INFO.returns,
      data: {
        grossIrr: fund.grossIrr, netIrr: fund.netIrr, feeDrag: fund.feeDrag, expenseDrag: fund.expenseDrag, carryDrag: fund.carryDrag,
        tvpi: fund.tvpi, dpi: fund.dpi, rvpi: fund.rvpi,
        positions: cap(fund.positions, 80).map((position) => ({ name: position.name, strategy: position.strategy, sector: position.sector, cost: position.cost, fairValue: position.fairValue, income: position.income, realized: position.realized, gain: position.gain, moic: position.moic, grossIrr: position.grossIrr, active: position.active })),
      },
    },
    liquidity: {
      ...FUND_TAB_INFO.liquidity,
      data: {
        cash: fund.cash, facilityAvailability: fund.facilityAvailability, availableLiquidity: fund.availableLiquidity,
        callableInvestorCommitments: fund.unfunded, unfundedBorrowerCommitments: fund.unfundedBorrower,
        liquidityCoverage: fund.liquidityCoverage, liquidityMin: fund.liquidityMin,
        facility,
        forecast: { quarters: fund.forecastLabels, rows: fund.forecastRows.map((row) => ({ label: row.label, amounts: row.cells.map((cell) => cell.amount) })) },
      },
    },
    investors: {
      ...FUND_TAB_INFO.investors,
      data: {
        investorCount: fund.investorCount, commitments: fund.commitments, commitmentsClosed: fund.commitmentsClosed,
        largestInvestor: fund.largestInvestor && { name: fund.largestInvestor.name, sharePct: fund.largestInvestor.sharePct },
        pastDue: fund.pastDue && { name: fund.pastDue.name, amount: fund.pastDue.amount },
        byType: fund.investorTypes.map((item) => ({ label: item.label, amount: item.amount, sharePct: item.sharePct })),
        investors: cap(fund.investors, 120).map((item) => ({ name: item.name, type: item.typeLabel, commitment: item.commitment, sharePct: item.sharePct, called: item.called, unfunded: item.unfunded, distributions: item.distributions, nav: item.nav, status: item.status, pastDue: item.pastDue, source: item.source, statementDate: item.statementDate })),
      },
    },
    exposure: {
      ...FUND_TAB_INFO.exposure,
      data: {
        activePositions: fund.activePositions, sectors: fund.sectorCount, floatingRatePct: fund.floatingRatePct,
        weightedLeverage: fund.weightedLeverage, weightedMark: fund.weightedMark, marksBelow97: fund.marksBelow,
        byStrategy: fund.exposure.strategy.map(exposureStory), bySector: fund.exposure.sector.map(exposureStory), byIssuer: fund.exposure.issuer.map(exposureStory),
        positions: cap(fund.positions.filter((position) => position.active), 80).map((position) => ({ name: position.name, sector: position.sector, issuer: position.issuer, fairValue: position.fairValue, coupon: position.coupon, leverage: position.leverage, floating: position.floating, mark: position.mark })),
      },
    },
    positions: {
      ...FUND_TAB_INFO.positions,
      data: null,
    },
    ...(open.has('accounts') ? {
      accounts: {
        ...FUND_TAB_INFO.accounts,
        data: {
          commitments: fund.commitments, ...accountTotals(fund),
          fundActivityCalled: fund.called, fundActivityDistributions: fund.distributed,
          accounts: cap(fund.investors, 120).map((item) => ({ name: item.name, commitment: item.commitment, called: item.called, unfunded: item.unfunded, distributions: item.distributions, nav: item.nav, source: item.source, statementDate: item.statementDate })),
        },
      },
    } : {}),
    ...(open.has('filings') ? {
      filings: {
        ...FUND_TAB_INFO.filings,
        data: {
          nav: fund.nav, navPer100Committed: navPer100, period: fund.periodLabel, certified: fund.certified,
          filings: fund.statements.map((statement) => ({ title: statement.title, period: statement.period, status: fund.certified ? 'Certified' : 'Open' })),
        },
      },
    } : {}),
  };
}
