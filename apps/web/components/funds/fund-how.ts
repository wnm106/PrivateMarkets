/**
 * How each figure the fund surface works out is worked out, and the records behind it.
 *
 * The server works these out in packages/graphql/src/lib/fund-surface.ts (loadFundSurface). Each
 * derivation here states that same rule and lists the stored values it reads, each bound to its
 * attribute, so right-click on a figure opens the formula and right-click on a row opens its sources.
 * A row that is itself worked out carries its own derivation.
 */

import { attrBind, type AttrBind } from '@/components/detail/InspectValue';
import type { Derivation, DerivationRow } from '@/components/detail/DerivedValue';
import type { FundSurfaceData, FundBar } from './FundSurface';
import { count, dollars, multiple, one, paren, pct, per100, points, when } from './fund-format';

type Fund = FundSurfaceData;
type Activity = Fund['activities'][number];
type Position = Fund['positions'][number];
type Investor = Fund['investors'][number];
type Line = Fund['statements'][number]['rows'][number];
type Mark = Fund['marks'][number];
type Plan = Fund['plans'][number];
export type How = () => Derivation;

const row = (label: string, value: string, bind?: AttrBind | null, sub?: string): DerivationRow => ({ label, value, bind, sub });
const worked = (label: string, value: string, how: How, sub?: string): DerivationRow => ({ label, value, how, sub });

export const GROUP_NAME = { strategy: 'strategy', sector: 'sector', issuer: 'issuer' } as const;

/** Every derivation on the page for one fund load. */
export function fundHow(fund: Fund) {
  const ofFund = (code: string, name: string) => attrBind(fund.fundId, 'FUND', code, name, fund.fundName);
  const ofFacility = (code: string, name: string) => attrBind(fund.facility?.id, 'CREDIT_FACILITY', code, name, `${fund.fundName} facility`);
  const ofStatement = (code: string, name: string) => attrBind(fund.statementId, 'NAV_STATEMENT', code, name, fund.periodLabel ? `NAV statement ${fund.periodLabel}` : 'NAV statement');
  const ofActivity = (item: Activity, code: string, name: string) => attrBind(item.id, 'CAPITAL_ACTIVITY', code, name, item.label);
  const ofPosition = (item: { id: string; name: string }, code: string, name: string) => attrBind(item.id, 'POSITION', code, name, item.name);
  const ofCommitment = (item: Investor, code: string, name: string) => attrBind(item.id, 'INVESTOR_COMMITMENT', code, name, item.name);

  const fundedCalls = fund.activities.filter((item) => item.kind === 'CAPITAL_CALL' && item.status === 'FUNDED');
  const paidOut = fund.activities.filter((item) => item.kind === 'DISTRIBUTION' && item.status === 'PAID');
  const live = fund.positions.filter((item) => item.active);
  const activityRow = (item: Activity) => row(item.label, dollars(item.amount), ofActivity(item, 'ACTIVITY_AMOUNT', 'Amount'), when(item.date));
  const fairValueRow = (item: Position) => row(item.name, dollars(item.fairValue), ofPosition(item, 'MARKET_VALUE', 'Fair Value'));

  const commitmentsRow = () => row('Total commitments', dollars(fund.commitments), ofFund('FUND_TOTAL_COMMITMENTS', 'Total Commitments'));
  const navRow = () => row('NAV', dollars(fund.nav), ofFund('NAV', 'NAV'));
  const cashRow = () => row('Cash on hand', dollars(fund.cash), ofFund('FUND_CASH_BALANCE', 'Cash on Hand'));

  const called: How = () => ({
    title: 'Called to date',
    value: dollars(fund.called),
    formula: 'The sum of the fund\u2019s funded capital calls dated on or before the As Of date. Projected and scheduled calls do not count.',
    rows: fundedCalls.map(activityRow),
  });
  const distributed: How = () => ({
    title: 'Distributed',
    value: dollars(fund.distributed),
    formula: 'The sum of the fund\u2019s paid distributions dated on or before the As Of date.',
    rows: paidOut.map(activityRow),
  });
  const calledPct: How = () => ({
    title: 'Called, share of commitments',
    value: pct(fund.pacing.calledPct),
    formula: 'Called to date divided by total commitments.',
    rows: [worked('Called to date', dollars(fund.called), called), commitmentsRow()],
  });
  const unfunded: How = () => ({
    title: 'Unfunded',
    value: dollars(fund.unfunded),
    formula: 'Total commitments less capital called to date.',
    rows: [commitmentsRow(), worked('Called to date', dollars(fund.called), called)],
  });
  const netPaidIn: How = () => ({
    title: 'Net paid-in',
    value: dollars(fund.netPaidIn),
    formula: 'Capital called to date less distributions paid to date.',
    rows: [worked('Called to date', dollars(fund.called), called), worked('Distributed', dollars(fund.distributed), distributed)],
  });
  const paidIn = () => worked('Paid-in (called to date)', dollars(fund.called), called);
  const tvpi: How = () => ({
    title: 'TVPI',
    value: multiple(fund.tvpi),
    formula: 'NAV plus distributions paid, divided by capital called (paid-in).',
    rows: [navRow(), worked('Distributed', dollars(fund.distributed), distributed), paidIn()],
  });
  const dpi: How = () => ({
    title: 'DPI',
    value: multiple(fund.dpi),
    formula: 'Distributions paid divided by capital called (paid-in).',
    rows: [worked('Distributed', dollars(fund.distributed), distributed), paidIn()],
  });
  const rvpi: How = () => ({
    title: 'RVPI',
    value: multiple(fund.rvpi),
    formula: 'NAV divided by capital called (paid-in).',
    rows: [navRow(), paidIn()],
  });
  const drag = (value: number | null) => (value == null ? '\u2014' : `(${one(value)})`);
  const netIrr: How = () => ({
    title: 'Net IRR',
    value: pct(fund.netIrr),
    formula: 'Gross IRR less the management fee, fund expense and carry accrual drags, each in percentage points. It is blank until all four are recorded.',
    rows: [
      row('Gross IRR', pct(fund.grossIrr), ofFund('FUND_GROSS_IRR', 'Gross IRR')),
      row('Management fee', drag(fund.feeDrag), ofFund('FUND_FEE_DRAG_PTS', 'Management Fee Drag')),
      row('Fund expenses', drag(fund.expenseDrag), ofFund('FUND_EXPENSE_DRAG_PTS', 'Fund Expense Drag')),
      row('Carry accrual', drag(fund.carryDrag), ofFund('FUND_CARRY_DRAG_PTS', 'Carry Drag')),
    ],
  });

  const facilityRows = () => (fund.facility ? [
    row('Commitment', dollars(fund.facility.commitment), ofFacility('FACILITY_COMMITMENT', 'Commitment')),
    row('Borrowing base', dollars(fund.facility.borrowingBase), ofFacility('FACILITY_BORROWING_BASE', 'Borrowing Base')),
    row('Drawn', dollars(fund.facility.drawn), ofFacility('FACILITY_DRAWN', 'Drawn')),
  ] : []);
  const facilityAvailability: How = () => ({
    title: 'Facility availability',
    value: dollars(fund.facilityAvailability),
    formula: fund.facility
      ? 'The facility commitment, capped by the borrowing base, less what is drawn.'
      : 'No credit facility is linked to this fund, so nothing is available from one.',
    rows: facilityRows(),
  });
  const utilization: How = () => ({
    title: 'Facility utilization',
    value: pct(fund.facility?.utilization, 0),
    formula: 'Drawn divided by the facility commitment.',
    rows: facilityRows().filter((item) => item.label !== 'Borrowing base'),
  });
  const availableLiquidity: How = () => ({
    title: 'Available liquidity',
    value: dollars(fund.availableLiquidity),
    formula: 'Cash on hand plus what the credit facility can still lend.',
    rows: [cashRow(), worked('Facility availability', dollars(fund.facilityAvailability), facilityAvailability)],
  });
  const liquidityCoverage: How = () => ({
    title: 'Liquidity coverage',
    value: multiple(fund.liquidityCoverage, 1),
    formula: `Cash plus facility availability, divided by unfunded borrower commitments. Below the minimum of ${multiple(fund.liquidityMin, 2)} it is flagged.`,
    rows: [
      cashRow(),
      worked('Facility availability', dollars(fund.facilityAvailability), facilityAvailability),
      row('Unfunded borrower commitments', dollars(fund.unfundedBorrower), ofFund('FUND_UNFUNDED_BORROWER_COMMITMENTS', 'Unfunded Borrower Commitments')),
      row('Minimum coverage', multiple(fund.liquidityMin, 2), ofFund('FUND_LIQUIDITY_COVERAGE_MIN', 'Liquidity Coverage Minimum')),
    ],
  });
  const facilityShareOfNav: How = () => ({
    title: 'Facility drawn, share of NAV',
    value: fund.nav ? pct((fund.facility?.drawn || 0) / fund.nav * 100, 0) : '\u2014',
    formula: 'Drawn on the credit facility divided by NAV.',
    rows: [row('Drawn', dollars(fund.facility?.drawn || 0), ofFacility('FACILITY_DRAWN', 'Drawn')), navRow()],
  });

  const investmentsFairValue: How = () => ({
    title: 'Investments at fair value',
    value: dollars(fund.investmentsFairValue),
    formula: 'The sum of fair value over the fund\u2019s live positions (a fair value above zero, not a pre-trade scenario).',
    rows: live.map(fairValueRow),
  });
  const activePositions: How = () => ({
    title: 'Active positions',
    value: count(fund.activePositions),
    formula: 'The count of the fund\u2019s live positions: a fair value above zero, not a pre-trade scenario.',
    rows: live.map(fairValueRow),
  });
  const sectorCount: How = () => {
    const sectors = new Map<string, Position[]>();
    for (const item of live) sectors.set(item.sector, [...(sectors.get(item.sector) || []), item]);
    return {
      title: 'Sectors',
      value: count(fund.sectorCount),
      formula: 'The number of different issuer sectors across the live positions.',
      rows: [...sectors.entries()].map(([sector, items]) => {
        const first = items[0];
        return row(sector, `${items.length} position${items.length === 1 ? '' : 's'}`, attrBind(first.issuerId, 'ISSUER', 'SECTOR', 'Sector', first.issuer), items.map((item) => item.name).join(', '));
      }),
    };
  };
  const floatingRate: How = () => ({
    title: 'Floating rate',
    value: pct(fund.floatingRatePct, 0),
    formula: 'Fair value of the live positions that pay a floating rate, divided by investments at fair value.',
    rows: [
      ...live.filter((item) => item.floating).map((item) => row(item.name, dollars(item.fairValue), ofPosition(item, 'POSITION_IS_FLOATING', 'Is Floating'), 'Floating')),
      worked('Investments at fair value', dollars(fund.investmentsFairValue), investmentsFairValue),
    ],
  });
  const weighted = (title: string, value: string, code: string, name: string, pick: (item: Position) => number | null, show: (value: number | null) => string): How => () => ({
    title,
    value,
    formula: `Each live position\u2019s ${name.toLowerCase()} weighted by its fair value: the sum of fair value times ${name.toLowerCase()}, divided by investments at fair value. A position with none recorded counts as zero.`,
    rows: [
      ...live.map((item) => row(item.name, show(pick(item)), ofPosition(item, code, name), `Fair value ${dollars(item.fairValue)}`)),
      worked('Investments at fair value', dollars(fund.investmentsFairValue), investmentsFairValue),
    ],
  });
  const weightedLeverage = weighted('Weighted leverage', multiple(fund.weightedLeverage, 1), 'POSITION_LEVERAGE', 'Leverage', (item) => item.leverage, (value) => multiple(value, 1));
  const weightedMark = weighted('Weighted mark', one(fund.weightedMark), 'POSITION_MARK', 'Administrator Mark', (item) => item.mark, one);
  const marksBelow: How = () => ({
    title: 'Marks below 97',
    value: count(fund.marksBelow),
    formula: 'The count of live positions whose administrator mark is below 97.',
    rows: live.filter((item) => item.mark != null && item.mark < 97).map((item) => row(item.name, one(item.mark), ofPosition(item, 'POSITION_MARK', 'Administrator Mark'))),
  });

  const navPer100: How = () => ({
    title: 'NAV per $100 committed',
    value: per100(fund.nav, fund.commitments),
    formula: 'NAV divided by total commitments, times 100.',
    rows: [navRow(), commitmentsRow()],
  });
  const compositionShare = (line: Line): How => () => ({
    title: `${line.label}, share of NAV`,
    value: fund.nav && line.signed != null ? pct(line.signed / fund.nav * 100) : '\u2014',
    formula: 'The administrator\u2019s amount for the line (liabilities negative) divided by NAV.',
    rows: [row(line.label, paren(line.signed), ofStatement(line.id, line.label)), navRow()],
  });
  const navWhole: How = () => ({
    title: 'Net asset value, share of NAV',
    value: '100.0%',
    formula: 'NAV is the whole the composition lines are shares of, so it is 100% of itself.',
    rows: [navRow()],
  });

  // Capital pacing
  const planPct: How = () => ({
    title: `Plan at ${fund.pacing.planLabel || 'quarter'}`,
    value: pct(fund.pacing.planPct),
    formula: 'The deployment plan\u2019s called share for the latest quarter that has ended by the As Of date.',
    rows: [row(fund.pacing.planLabel || 'Plan quarter', pct(fund.pacing.planPct))],
  });
  const behind: How = () => ({
    title: 'Versus plan',
    value: `${points(fund.pacing.behindPts)} (${dollars(fund.pacing.behindAmount)})`,
    formula: 'The plan\u2019s called share less the share called to date, in percentage points. The dollar figure is those points of total commitments.',
    rows: [worked('Plan', pct(fund.pacing.planPct), planPct), worked('Called to date', pct(fund.pacing.calledPct), calledPct), commitmentsRow()],
  });
  const trailingCall: How = () => {
    const last = fundedCalls.slice().sort((a, b) => a.date.localeCompare(b.date)).slice(-4);
    return {
      title: 'Trailing four-quarter call',
      value: dollars(fund.pacing.trailingCall),
      formula: 'The average of the last four funded capital calls dated on or before the As Of date.',
      rows: last.map(activityRow),
    };
  };
  const requiredCall: How = () => ({
    title: 'Required call per quarter',
    value: dollars(fund.pacing.requiredCall),
    formula: 'The target called share of commitments, less capital called to date, spread evenly over the plan quarters still to come up to the end of the investment period.',
    rows: [
      row('Target called', pct(fund.targetCalledPct, 0), ofFund('FUND_TARGET_CALLED_PCT', 'Target Called')),
      commitmentsRow(),
      worked('Called to date', dollars(fund.called), called),
      row('Still to call', dollars(fund.pacing.callToTarget), null, 'Target called share of commitments, less called to date'),
      row('Investment period ends', when(fund.investmentPeriodEnd), ofFund('FUND_INVESTMENT_PERIOD_END', 'Investment Period End')),
      row('Quarters remaining', count(fund.pacing.quartersRemaining), null, 'Plan quarter-ends after the As Of date, up to the end of the investment period'),
      worked('Trailing four-quarter call', dollars(fund.pacing.trailingCall), trailingCall, 'Shown for comparison'),
    ],
  });
  const monthsRemaining: How = () => ({
    title: 'Months remaining',
    value: fund.monthsRemaining == null ? '\u2014' : count(fund.monthsRemaining),
    formula: 'Whole months from the As Of date to the end of the investment period. A month-end As Of date counts that month as closed.',
    rows: [row('Investment period ends', when(fund.investmentPeriodEnd), ofFund('FUND_INVESTMENT_PERIOD_END', 'Investment Period End'))],
  });
  const ofPlan = (plan: Plan, code: string, name: string) => attrBind(plan.id, 'CAPITAL_PLAN', code, name, plan.label);
  const futureCalls = (plan: Plan) => fund.plans.slice(0, fund.plans.indexOf(plan) + 1)
    .map((item) => row(item.label, paren(item.callAmount), ofPlan(item, 'PLAN_CALL_AMOUNT', 'Projected Call'), 'Projected call'));
  const planCumulative = (plan: Plan): How => () => ({
    title: `${plan.label} cumulative`,
    value: paren(plan.cumulative),
    formula: 'Capital called through the last quarter that has ended, plus each projected call from then through this quarter.',
    rows: [worked('Called to date', dollars(fund.called), called), ...futureCalls(plan)],
  });
  const planCalledPct = (plan: Plan): How => () => ({
    title: `${plan.label} % called`,
    value: pct(plan.calledPct),
    formula: 'The cumulative called through this quarter divided by total commitments.',
    rows: [worked('Cumulative', paren(plan.cumulative), planCumulative(plan)), commitmentsRow()],
  });
  const planUnfunded = (plan: Plan): How => () => ({
    title: `${plan.label} unfunded`,
    value: paren(plan.unfunded),
    formula: 'Total commitments less the cumulative called through this quarter.',
    rows: [commitmentsRow(), worked('Cumulative', paren(plan.cumulative), planCumulative(plan))],
  });
  const planVersus = (plan: Plan): How => () => ({
    title: `${plan.label} versus plan`,
    value: points(plan.versusPts),
    formula: 'The projected called share less the plan\u2019s called share, in percentage points.',
    rows: [worked('% called', pct(plan.calledPct), planCalledPct(plan)), row('Plan', pct(plan.planPct), ofPlan(plan, 'PLAN_CALLED_PCT', 'Plan Called'))],
  });

  // Capital activity
  const activityShare = (item: Activity): How => () => ({
    title: `${item.label}, share of commitments`,
    value: pct(item.pctOfCommitments),
    formula: 'The activity\u2019s amount divided by total commitments.',
    rows: [activityRow(item), commitmentsRow()],
  });
  const nextCall: How = () => ({
    title: 'Next call (projected)',
    value: fund.nextCall ? dollars(fund.nextCall.amount) : '\u2014',
    formula: 'The earliest projected capital call dated after the As Of date.',
    rows: fund.activities.filter((item) => item.kind === 'CAPITAL_CALL' && item.status === 'PROJECTED').map(activityRow),
  });

  // NAV statement review
  const lineBind = (line: Line) => ofStatement(line.id, line.label);
  const variance = (line: Line): How => () => ({
    title: `${line.label} variance`,
    value: paren(line.variance, 2),
    formula: 'The fund administrator\u2019s amount less the internal amount. A difference of a dollar or less shows as none.',
    rows: [row('Fund admin', paren(line.administrator, 2), lineBind(line), 'Fund administrator source'), row('Internal', paren(line.shadow, 2), lineBind(line), 'Internal source')],
  });
  const variancePct = (line: Line): How => () => ({
    title: `${line.label} variance %`,
    value: pct(line.variancePct, 2),
    formula: 'The variance as a share of the internal amount, ignoring its sign.',
    rows: [worked('Variance', paren(line.variance, 2), variance(line)), row('Internal', paren(line.shadow, 2), lineBind(line), 'Internal source')],
  });
  const tolerance = () => row('Tolerance', `${fund.tolerancePct}%`, ofStatement('STATEMENT_TOLERANCE_PCT', 'Tolerance'));
  const lineStatus = (line: Line): How => () => ({
    title: `${line.label} status`,
    value: line.status || '\u2014',
    formula: 'Within tolerance when the two sources differ by a dollar or less, or by no more than the tolerance as a share of the internal amount. Otherwise it needs review until someone resolves it.',
    rows: [
      worked('Variance %', pct(line.variancePct, 2), variancePct(line)),
      tolerance(),
      row('Accepted lines', line.status === 'RESOLVED' ? 'Includes this line' : 'Not this line', ofStatement('STATEMENT_ACCEPTED_LINES', 'Accepted Lines')),
    ],
  });
  const markDifference = (mark: Mark): How => () => ({
    title: `${mark.name} difference`,
    value: one(mark.difference),
    formula: 'The administrator mark less the valuation agent price, in points.',
    rows: [row('Administrator mark', one(mark.mark), ofPosition(mark, 'POSITION_MARK', 'Administrator Mark')), row('Agent price', one(mark.agent), ofPosition(mark, 'POSITION_AGENT_MARK', 'Agent Mark'))],
  });
  const markImpact = (mark: Mark): How => () => {
    const position = fund.positions.find((item) => item.id === mark.id);
    return {
      title: `${mark.name} value impact`,
      value: paren(mark.impact),
      formula: 'The position\u2019s cost times the mark difference, divided by 100.',
      rows: [row('Cost', dollars(position?.cost), ofPosition(mark, 'POSITION_COST', 'Cost')), worked('Difference (pts)', one(mark.difference), markDifference(mark))],
    };
  };
  const markStatus = (mark: Mark): How => () => ({
    title: `${mark.name} status`,
    value: mark.status || '\u2014',
    formula: 'Within tolerance when the administrator mark and the agent price are within one point. Otherwise it needs review until someone resolves it.',
    rows: [worked('Difference (pts)', one(mark.difference), markDifference(mark)), row('Resolved', mark.status === 'RESOLVED' ? 'Yes' : 'No', ofPosition(mark, 'POSITION_MARK_RESOLVED', 'Mark Resolved'))],
  });
  const reviewItems = () => [
    ...fund.statements.flatMap((statement) => statement.rows)
      .filter((line) => line.status === 'REVIEW' || line.status === 'RESOLVED')
      .map((line) => worked(line.label, line.status === 'RESOLVED' ? 'Resolved' : 'Review', lineStatus(line), 'Statement line')),
    ...fund.marks.filter((mark) => mark.status === 'REVIEW' || mark.status === 'RESOLVED')
      .map((mark) => worked(mark.name, mark.status === 'RESOLVED' ? 'Resolved' : 'Review', markStatus(mark), 'Position mark')),
  ];
  const resolved = fund.reviewFlagged - fund.reviewOpen;
  const reviewProgress: How = () => ({
    title: 'NAV statement review',
    value: `${resolved} of ${fund.reviewFlagged}`,
    formula: 'Statement lines outside tolerance and position marks more than a point off the agent price are flagged. The figure is how many of the flagged items are resolved.',
    rows: reviewItems(),
  });
  const reviewOpen: How = () => ({
    title: 'Open review items',
    value: count(fund.reviewOpen),
    formula: 'Flagged statement lines and position marks not yet resolved.',
    rows: reviewItems().filter((item) => item.value === 'Review'),
  });

  // Returns
  const positionGain = (item: Position): How => () => ({
    title: `${item.name} gain`,
    value: paren(item.gain),
    formula: 'Fair value plus income plus realized gain, less cost.',
    rows: [
      row('Fair value', dollars(item.fairValue), ofPosition(item, 'MARKET_VALUE', 'Fair Value')),
      row('Income', dollars(item.income), ofPosition(item, 'POSITION_INCOME', 'Income')),
      row('Realized', dollars(item.realized), ofPosition(item, 'POSITION_REALIZED_GAIN', 'Realized Gain')),
      row('Cost', dollars(item.cost), ofPosition(item, 'POSITION_COST', 'Cost')),
    ],
  });
  const positionMoic = (item: Position): How => () => ({
    title: `${item.name} MOIC`,
    value: multiple(item.moic),
    formula: 'Fair value plus income plus realized gain, divided by cost.',
    rows: [
      row('Fair value', dollars(item.fairValue), ofPosition(item, 'MARKET_VALUE', 'Fair Value')),
      row('Income', dollars(item.income), ofPosition(item, 'POSITION_INCOME', 'Income')),
      row('Realized', dollars(item.realized), ofPosition(item, 'POSITION_REALIZED_GAIN', 'Realized Gain')),
      row('Cost', dollars(item.cost), ofPosition(item, 'POSITION_COST', 'Cost')),
    ],
  });
  const positionTotal = (title: string, value: string, code: string, name: string, pick: (item: Position) => number, onlyLive = false): How => () => ({
    title: `Total ${title.toLowerCase()}`,
    value,
    formula: onlyLive
      ? `The sum of ${title.toLowerCase()} over the live positions. An exited position\u2019s fair value is not counted.`
      : `The sum of ${title.toLowerCase()} over every position in the table.`,
    rows: (onlyLive ? live : fund.positions).map((item) => row(item.name, paren(pick(item)), ofPosition(item, code, name))),
  });
  const totalGain = (value: string): How => () => ({
    title: 'Total gain',
    value,
    formula: 'The sum of each position\u2019s gain: fair value plus income plus realized gain, less cost.',
    rows: fund.positions.map((item) => worked(item.name, paren(item.gain), positionGain(item))),
  });
  const totalMoic = (value: string, totals: { cost: number; fairValue: number; income: number; realized: number }): How => () => ({
    title: 'Total MOIC',
    value,
    formula: 'Total fair value plus total income plus total realized gain, divided by total cost.',
    rows: [
      worked('Fair value', paren(totals.fairValue), positionTotal('Fair value', paren(totals.fairValue), 'MARKET_VALUE', 'Fair Value', (item) => item.fairValue, true)),
      worked('Income', paren(totals.income), positionTotal('Income', paren(totals.income), 'POSITION_INCOME', 'Income', (item) => item.income)),
      worked('Realized', paren(totals.realized), positionTotal('Realized', paren(totals.realized), 'POSITION_REALIZED_GAIN', 'Realized Gain', (item) => item.realized)),
      worked('Cost', paren(totals.cost), positionTotal('Cost', paren(totals.cost), 'POSITION_COST', 'Cost', (item) => item.cost)),
    ],
  });

  // Liquidity: the cash forecast's worked-out rows.
  const forecastFlows = (index: number) => fund.forecastRows
    .filter((item) => item.cells[index]?.entityId && item.cells[index]?.attributeCode)
    .map((item) => {
      const cell = item.cells[index];
      return row(item.label, paren(cell.amount), attrBind(cell.entityId, 'CASH_FORECAST', cell.attributeCode!, item.label, fund.forecastLabels[index]));
    });
  const forecastCell = (label: string, index: number): How => {
    const quarter = fund.forecastLabels[index] || '';
    const cellOf = (name: string, at: number) => fund.forecastRows.find((item) => item.label === name)?.cells[at]?.amount ?? null;
    if (label === 'Beginning cash') {
      return () => ({
        title: `Beginning cash, ${quarter}`,
        value: paren(cellOf(label, index)),
        formula: index === 0 ? 'The fund\u2019s cash on hand at the start of the forecast.' : 'The ending cash of the quarter before.',
        rows: index === 0 ? [cashRow()] : [worked(`Ending cash, ${fund.forecastLabels[index - 1]}`, paren(cellOf('Ending cash', index - 1)), forecastCell('Ending cash', index - 1))],
      });
    }
    if (label === 'Ending cash') {
      return () => ({
        title: `Ending cash, ${quarter}`,
        value: paren(cellOf(label, index)),
        formula: 'Beginning cash plus the quarter\u2019s projected flows: interest, repayments, new fundings, fees, distributions, capital calls and facility paydown, each with its sign.',
        rows: [worked('Beginning cash', paren(cellOf('Beginning cash', index)), forecastCell('Beginning cash', index)), ...forecastFlows(index)],
      });
    }
    return () => ({
      title: `Facility balance, ${quarter}`,
      value: paren(cellOf(label, index)),
      formula: 'What is drawn on the credit facility today, plus each projected facility paydown through this quarter.',
      rows: [
        row('Drawn today', dollars(fund.facility?.drawn || 0), ofFacility('FACILITY_DRAWN', 'Drawn')),
        ...fund.forecastLabels.slice(0, index + 1).map((name, at) => {
          const cell = fund.forecastRows.find((item) => item.label === 'Facility paydown')?.cells[at];
          return row(`Paydown, ${name}`, paren(cell?.amount), cell?.entityId && cell.attributeCode ? attrBind(cell.entityId, 'CASH_FORECAST', cell.attributeCode, 'Facility paydown', name) : null);
        }),
      ],
    });
  };

  // Investors
  const investorCount: How = () => ({
    title: 'Investors',
    value: count(fund.investorCount),
    formula: 'The count of commitments to the fund, including the GP and affiliates.',
    rows: fund.investors.map((item) => row(item.name, dollars(item.commitment), ofCommitment(item, 'COMMITMENT_AMOUNT', 'Commitment'), item.typeLabel)),
  });
  const investorShare = (item: Investor): How => () => ({
    title: `${item.name}, share of fund`,
    value: pct(item.sharePct),
    formula: 'The investor\u2019s commitment divided by total commitments.',
    rows: [row('Commitment', dollars(item.commitment), ofCommitment(item, 'COMMITMENT_AMOUNT', 'Commitment')), commitmentsRow()],
  });
  const largestInvestor: How = () => {
    const largest = fund.investors[0];
    return largest ? investorShare(largest)() : { title: 'Largest investor', value: '\u2014', formula: 'No commitment is recorded for the fund.' };
  };
  const pastDue: How = () => {
    const late = fund.investors.filter((item) => item.status === 'PAST_DUE' || item.pastDue > 0);
    return {
      title: 'Past due',
      value: dollars(fund.pastDue?.amount || 0),
      formula: 'The sum of past-due amounts over commitments that are past due.',
      rows: late.map((item) => row(item.name, dollars(item.pastDue), ofCommitment(item, 'COMMITMENT_PAST_DUE', 'Past Due'))),
    };
  };
  const capitalCode: Record<'called' | 'unfunded' | 'distributions' | 'nav', [string, string]> = {
    called: ['CAPACCT_CONTRIBUTED_ITD', 'Contributed to Date'],
    unfunded: ['CAPACCT_UNFUNDED', 'Unfunded Commitment'],
    distributions: ['CAPACCT_DISTRIBUTED_ITD', 'Distributed to Date'],
    nav: ['CAPACCT_CLOSING', 'Closing Capital'],
  };
  const fundFigure: Record<'called' | 'distributions' | 'nav', () => DerivationRow> = {
    called: () => worked('Fund called to date', dollars(fund.called), called),
    distributions: () => worked('Fund distributed', dollars(fund.distributed), distributed),
    nav: navRow,
  };
  /** One investor's capital figure when no statement is on file: its commitment share of the fund's. */
  const estimatedCapital = (item: Investor, field: 'called' | 'unfunded' | 'distributions' | 'nav'): How => () => {
    const share = worked('Share of fund', pct(item.sharePct), investorShare(item));
    if (field === 'unfunded') {
      return {
        title: `${item.name} unfunded (estimated)`,
        value: paren(item.unfunded),
        formula: 'No capital account statement is on file, so this is the investor\u2019s commitment less its estimated called capital.',
        rows: [row('Commitment', dollars(item.commitment), ofCommitment(item, 'COMMITMENT_AMOUNT', 'Commitment')), worked('Called (estimated)', paren(item.called), estimatedCapital(item, 'called'))],
      };
    }
    return {
      title: `${item.name} ${field === 'nav' ? 'NAV' : field} (estimated)`,
      value: paren(item[field]),
      formula: `No capital account statement is on file, so this is the investor\u2019s commitment share of the fund\u2019s ${field === 'nav' ? 'NAV' : field === 'called' ? 'capital called to date' : 'distributions paid'}.`,
      rows: [share, fundFigure[field]()],
    };
  };
  const accountRow = (item: Investor, field: 'called' | 'unfunded' | 'distributions' | 'nav'): DerivationRow => (item.source === 'STATEMENT'
    ? row(item.name, paren(item[field]), attrBind(item.statementId, 'CAPITAL_ACCOUNT', capitalCode[field][0], capitalCode[field][1], `${item.name} statement`), `Statement, ${when(item.statementDate)}`)
    : worked(item.name, paren(item[field]), estimatedCapital(item, field), 'Estimated'));
  const accountTotal = (field: 'called' | 'unfunded' | 'distributions' | 'nav', title: string, value: string, items: Investor[] = fund.investors): How => () => ({
    title,
    value,
    formula: `The sum over the investors listed of each capital account\u2019s ${field === 'nav' ? 'NAV' : field}: read from the investor\u2019s latest capital account statement when one is on file, else its commitment share of the fund.`,
    rows: items.map((item) => accountRow(item, field)),
  });
  const commitmentTotal = (value: string, items: Investor[]): How => () => ({
    title: 'Total commitment',
    value,
    formula: 'The sum of the commitments of the investors listed.',
    rows: items.map((item) => row(item.name, paren(item.commitment), ofCommitment(item, 'COMMITMENT_AMOUNT', 'Commitment'))),
  });
  const commitmentTotalShare = (value: string, items: Investor[], total: number): How => () => ({
    title: 'Listed commitments, share of fund',
    value,
    formula: 'The commitments of the investors listed divided by total commitments.',
    rows: [worked('Listed commitments', paren(total), commitmentTotal(paren(total), items)), commitmentsRow()],
  });
  const accountsDpi: How = () => {
    const sum = (pick: (item: Investor) => number) => fund.investors.reduce((total, item) => total + pick(item), 0);
    return {
      title: 'DPI across capital accounts',
      value: multiple(sum((item) => item.called) ? sum((item) => item.distributions) / sum((item) => item.called) : null),
      formula: 'Distributions across the capital accounts divided by capital called across them.',
      rows: [
        worked('Distributions', dollars(sum((item) => item.distributions)), accountTotal('distributions', 'Distributions', dollars(sum((item) => item.distributions)))),
        worked('Called', dollars(sum((item) => item.called)), accountTotal('called', 'Called', dollars(sum((item) => item.called)))),
      ],
    };
  };
  const accountsCalledShare: How = () => {
    const total = fund.investors.reduce((sum, item) => sum + item.called, 0);
    return {
      title: 'Called across capital accounts, share of commitments',
      value: pct(fund.commitments ? total / fund.commitments * 100 : null, 0),
      formula: 'Capital called across the capital accounts divided by total commitments.',
      rows: [worked('Called', dollars(total), accountTotal('called', 'Called', dollars(total))), commitmentsRow()],
    };
  };
  const investorType = (item: Fund['investorTypes'][number]): How => () => {
    const members = fund.investors.filter((investor) => investor.typeLabel === item.label);
    return {
      title: `${item.label} commitments`,
      value: `${dollars(item.amount)} \u00b7 ${pct(item.sharePct, 0)}`,
      formula: 'The sum of commitments from investors of this type, and that sum divided by total commitments.',
      rows: [
        ...members.map((investor) => row(investor.name, dollars(investor.commitment), ofCommitment(investor, 'COMMITMENT_AMOUNT', 'Commitment'))),
        commitmentsRow(),
      ],
    };
  };

  // Filings
  const statementCount: How = () => ({
    title: 'Statements',
    value: count(fund.statements.length),
    formula: 'The NAV statements on file for the period that have lines recorded: balance sheet, operations, changes in net assets and cash flows.',
    rows: fund.statements.map((item) => row(item.title, `${item.rows.length} lines`, ofStatement('STATEMENT_PERIOD_LABEL', 'Period Label'), item.period)),
  });
  const filingStatus: How = () => ({
    title: 'Filing status',
    value: fund.certified ? 'Certified' : 'Open',
    formula: 'Certified once the period\u2019s NAV statement is certified; open until then.',
    rows: [row('Certified', fund.certified ? 'Yes' : 'No', ofStatement('STATEMENT_CERTIFIED', 'Certified'))],
  });

  // Exposure
  const members = (group: keyof typeof GROUP_NAME, bar: FundBar) => live.filter((item) => (
    group === 'strategy' ? item.strategy === bar.label : group === 'sector' ? item.sector === bar.key : item.issuer === bar.label
  ));
  const barAmount = (group: keyof typeof GROUP_NAME, bar: FundBar): How => () => ({
    title: `${bar.label} exposure`,
    value: dollars(bar.amount),
    formula: `The sum of fair value over the live positions in this ${GROUP_NAME[group]}.`,
    rows: members(group, bar).map(fairValueRow),
  });
  const barShare = (group: keyof typeof GROUP_NAME, bar: FundBar): How => () => ({
    title: `${bar.label}, share of investments`,
    value: pct(bar.sharePct),
    formula: `The fair value in this ${GROUP_NAME[group]} divided by investments at fair value.`,
    rows: [worked(bar.label, dollars(bar.amount), barAmount(group, bar)), worked('Investments at fair value', dollars(fund.investmentsFairValue), investmentsFairValue)],
  });
  const barLimit = (group: keyof typeof GROUP_NAME, bar: FundBar): How => () => ({
    title: `${bar.label} limit`,
    value: pct(bar.limitPct, 0),
    formula: `The hard limit of the fund\u2019s ${bar.ruleCode || 'concentration'} rule for this ${GROUP_NAME[group]}: a threshold set for it, or the rule\u2019s limit for its rank. Click to set a limit for it on this fund; the warning level is 85% of the limit.`,
    rows: [row('Compliance rule', bar.ruleCode || '\u2014')],
  });
  const barStatus = (group: keyof typeof GROUP_NAME, bar: FundBar): How => () => ({
    title: `${bar.label} status`,
    value: bar.status,
    formula: 'Over when the share reaches the limit. Near when it reaches the warning level: the threshold\u2019s soft limit, or 85% of the hard limit when none is set. Otherwise within the limit.',
    rows: [worked('Share', pct(bar.sharePct), barShare(group, bar)), worked('Limit', pct(bar.limitPct, 0), barLimit(group, bar))],
  });

  return {
    called, distributed, calledPct, unfunded, netPaidIn, tvpi, dpi, rvpi, netIrr,
    facilityAvailability, utilization, availableLiquidity, liquidityCoverage, facilityShareOfNav,
    investmentsFairValue, activePositions, sectorCount, floatingRate, weightedLeverage, weightedMark, marksBelow,
    navPer100, compositionShare, navWhole,
    planPct, behind, trailingCall, requiredCall, monthsRemaining, planCumulative, planCalledPct, planUnfunded, planVersus,
    activityShare, nextCall,
    variance, variancePct, lineStatus, markDifference, markImpact, markStatus, reviewProgress, reviewOpen,
    positionGain, positionMoic, positionTotal, totalGain, totalMoic,
    forecastCell,
    investorCount, investorShare, largestInvestor, pastDue, estimatedCapital, accountTotal, commitmentTotal, commitmentTotalShare,
    accountsDpi, accountsCalledShare, investorType,
    statementCount, filingStatus,
    barAmount, barShare, barLimit, barStatus,
  };
}
