import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { OperationsBook, OpsTest } from '@tapestrai-surfaces/operations/src/lib/data';
import {
  borrowingBaseView, calendarView, cashView, commitmentsView, concentrationView, Ctx, dealFundingView, dueToday, eligibilityView, facilityView, forecastView, fundingView,
  addDays, buildTree, grainSpans, ladderSpans, ladderView, parseScope, paymentsView, weekStart,
} from '@tapestrai-surfaces/operations/src/lib/view';
import { transferCheck } from '@tapestrai-surfaces/operations/src/lib/transfers';
import { buildTabs, DUE_TAB, FACILITY_TABS, facilityTabData, HUB_TABS } from '@tapestrai-surfaces/operations/src/lib/publish';

const AS_OF = '2026-12-02'; // a Wednesday

function test(over: Partial<OpsTest>): OpsTest {
  return {
    facilityId: 'fac', resultId: 'r', ruleId: 'rule', ruleCode: 'FAC_X', ruleName: 'Test', description: '', test: 'POOL', groupLabel: '', valueFormat: null,
    unit: 'PERCENTAGE', direction: 'MAX', group: null, rank: null, numerator: null, denominator: null, computed: null, soft: null, hard: null,
    status: 'PASS', terms: [], evaluatedAt: `${AS_OF}T12:00:00Z`, lines: null, ...over,
  };
}

/** A fund with a financing vehicle under it, the vehicle's asset-based facility and its tests. */
function book(over: Partial<OperationsBook> = {}): OperationsBook {
  const fund = (id: string, name: string, parentId: string | null, buffer: number) => ({
    id, code: id.toUpperCase(), name, parentId, structure: null, strategy: null, nav: 300e6, recordedCash: null, cashBuffer: buffer,
    commitments: null, liquidityMin: 1.25, unfundedBorrower: null, currency: 'USD', callNoticeDays: 10, lineNoticeDays: 3,
    feeRatePct: null, feeBasis: null, feeStepDownDate: null, feeStepDownRatePct: null, feeStepDownBasis: null, expensePct: null, unfundedReservePct: null,
  });
  const account = (id: string, fundId: string, ledger: number, restricted: boolean, balanceDate: string | null, facilityId: string | null = null) => ({
    id, code: id, name: id, fundId, facilityId, bank: 'Bank', number: '1', label: id, currency: 'USD', purpose: restricted ? 'PRINCIPAL_COLLECTION' : 'OPERATING',
    restricted, ledger, available: ledger, balanceDate,
  });
  const loan = (id: string, assignedValue: number, rate: number) => ({
    id, code: id, name: id, fundId: 'spv', facilityId: 'fac', trancheId: null, securityId: null, issuerId: null, issuer: id, industry: null, country: 'US',
    loanType: 'SENIOR_SECURED', lien: 'FIRST_LIEN', strategy: null, currency: 'USD', par: assignedValue, price: 100, marketValue: assignedValue, cost: assignedValue,
    unfunded: 0, assignedValue, advanceRate: rate, ebitda: 30e6, seniorLeverage: 4, totalLeverage: 5, nonAccrual: false, revaluation: '', recurring: false,
    covLite: false, fixedRate: false, revolver: false, delayedDraw: false, spreadBps: 550, maturity: '2031-01-01', coupon: null,
  });
  return {
    asOfDate: AS_OF,
    knowledgeDate: `${AS_OF}T23:59:59Z`,
    funds: [fund('main', 'Main Fund', null, 5e6), fund('spv', 'Funding SPV', 'main', 1e6)],
    accounts: [
      account('main-ops', 'main', 30e6, false, '2026-12-01'),
      account('spv-ops', 'spv', 2e6, false, '2026-11-20'),
      account('spv-prin', 'spv', 5e6, true, '2026-12-01', 'fac'),
    ],
    facilities: [{
      id: 'fac', code: 'FAC', name: 'Revolver', fundId: 'spv', type: 'ASSET_BASED', lender: 'Agent', commitment: 300e6, drawn: 240e6,
      reportedBorrowingBase: 258e6, maturity: '2031-04-15', benchmark: 'SOFR', spreadBps: 250, unusedFeeBps: 50, unusedFeeStepBps: 25, unusedFeeStepPct: 75,
      minUtilizationPct: 75, rampEnd: '2026-10-15', reinvestmentEnd: '2029-04-15', cureDays: 2, reportDays: 20,
      schedule: { flLarge: 70, flMid: 65, flSmall: 55, lastOut: 50, recurring: 45, secondLien: 30 }, minEbitda: 5e6, maxSeniorLeverage: 5.5, maxTotalLeverage: 7,
    }],
    positions: [loan('a', 300e6, 70), loan('b', 130e6, 65), { ...loan('c', 20e6, 65), nonAccrual: true }],
    activities: [],
    forecast: [],
    fundings: [
      { id: 'f1', name: 'f1', fundId: 'spv', dealId: 'd1', dealName: 'Deal One', dealStage: 'CLOSING', closeDate: '2026-12-03', status: 'APPROVED', cash: 1.5e6, line: 0, call: 0, callNotice: '', lineNotice: '' },
      { id: 'f2', name: 'f2', fundId: 'spv', dealId: 'd2', dealName: 'Deal Two', dealStage: 'CLOSING', closeDate: '2026-12-10', status: 'DRAFT', cash: 3e6, line: 0, call: 0, callNotice: '', lineNotice: '' },
    ],
    draws: [],
    facilityMoves: [],
    certificates: [{ id: 'c1', name: 'November report', facilityId: 'fac', periodEnd: '2026-11-30', due: '2026-12-20', submitted: '', status: 'DUE', borrowingBase: null, drawn: null, collateralValue: null }],
    affiliations: [{ id: 'af', name: 'Main and SPV', upperId: 'main', lowerId: 'spv', type: 'PARENT_SUBSIDIARY', allowsContribution: true, allowsDistribution: true, allowsReturnOfCapital: false }],
    transfers: [],
    payments: [
      { id: 'p1', name: 'Fee', accountId: 'main-ops', reference: 'R1', kind: 'MANAGEMENT_FEE', amount: 1e6, currency: 'USD', date: AS_OF, cutoff: '15:00 ET', status: 'SENT', statusAt: '', beneficiary: 'Adviser', failure: '', source: null },
      { id: 'p2', name: 'Audit', accountId: 'main-ops', reference: 'R2', kind: 'EXPENSE', amount: 0.2e6, currency: 'USD', date: '2026-12-01', cutoff: '', status: 'RETURNED', statusAt: '', beneficiary: 'Auditor', failure: 'Account closed', source: null },
    ],
    cashRec: [],
    facilityRules: [{ id: 'rule', code: 'FAC_BORROWING_BASE', name: 'Facility Borrowing Base', test: 'BORROWING_BASE' }],
    tests: [
      // Net advances 240 − 5 + 0 = 235 over net eligible 430 − 2.85 = 427.15, against a weighted rate of 68.49%.
      test({
        ruleCode: 'FAC_BORROWING_BASE', test: 'BORROWING_BASE', numerator: 235e6, denominator: 427.15e6, computed: 235 / 427.15 * 100, hard: 68.49, soft: 65.07, unit: 'PERCENTAGE',
        terms: [
          { side: 'numerator', label: 'Advances outstanding', value: 240e6, sign: 1 },
          { side: 'numerator', label: 'Less principal collection cash', value: 5e6, sign: -1 },
          { side: 'numerator', label: 'Plus unfunded commitment reserve', value: 0, sign: 1 },
          { side: 'denominator', label: 'Eligible collateral', value: 430e6, sign: 1 },
          { side: 'denominator', label: 'Second lien above its limit', value: 2.85e6, sign: -1 },
          { side: 'denominator', label: 'Last-out above its limit', value: 0, sign: -1 },
        ],
        lines: [
          { side: 'DENOMINATOR', order: 1, label: 'Eligible collateral', entityId: 'a', amount: 300e6 },
          { side: 'DENOMINATOR', order: 1, label: 'Eligible collateral', entityId: 'b', amount: 130e6 },
        ],
      }),
      test({ ruleCode: 'FAC_CONC_OBLIGOR', test: 'OBLIGOR', group: 'a', numerator: 300e6, denominator: 430e6, computed: 69.8, hard: 10, soft: 9, status: 'HARD_BREACH' }),
    ],
    unscoredFacilityIds: [],
    ...over,
  };
}

describe('operations hub: cash', () => {
  it('counts restricted cash out of free cash and takes the buffers off', () => {
    const ctx = new Ctx(book());
    const v = cashView(ctx, { kind: 'firm' });
    assert.equal(v.available, 37e6);
    assert.equal(v.restricted, 5e6);
    assert.equal(v.unrestricted, 32e6);
    assert.equal(v.buffer, 6e6);
    assert.equal(v.free, 26e6);
    // A balance struck before the prior business day is stale.
    assert.equal(v.stale, 1);
  });

  it('narrows to a fund and its vehicles, or to one account', () => {
    const ctx = new Ctx(book());
    assert.equal(cashView(ctx, { kind: 'fund', id: 'spv' }).available, 7e6);
    assert.equal(cashView(ctx, { kind: 'fund', id: 'main' }).available, 37e6);
    assert.equal(cashView(ctx, { kind: 'account', id: 'spv-ops' }).available, 2e6);
    assert.deepEqual(parseScope(ctx.book, 'facility:fac'), { kind: 'facility', id: 'fac' });
    assert.deepEqual(parseScope(ctx.book, 'fund:nope'), { kind: 'firm' });
  });
});

describe('operations hub: borrowing base', () => {
  it('reads the engine: net eligible times the weighted rate, less grouped excess at the rate', () => {
    const ctx = new Ctx(book());
    const bb = borrowingBaseView(ctx, ctx.facility.get('fac')!)!;
    assert.equal(bb.eligible, 430e6);
    assert.deepEqual(bb.excess, [{ label: 'Second lien above its limit', amount: 2.85e6 }]);
    const gross = 427.15e6 * 0.6849;
    // The largest obligor is 300 of 430 against a 10% limit: 257 above it, at the weighted rate.
    const grouped = (300e6 - 0.1 * 430e6) * 0.6849;
    assert.ok(Math.abs(bb.groupedDeduction - grouped) < 1);
    assert.ok(Math.abs(bb.advanceAmount - (gross - grouped)) < 1);
    assert.equal(bb.netAdvances, 235e6);
    assert.ok(bb.headroom < 0, 'the obligor excess turns the headroom into a deficiency');
    assert.equal(bb.status, 'HARD_BREACH');
  });

  it('caps availability at the commitment and reports the source', () => {
    const passing = book({ tests: book().tests.filter((t) => t.test === 'BORROWING_BASE') });
    const ctx = new Ctx(passing);
    const v = facilityView(ctx, ctx.facility.get('fac')!);
    const advance = 427.15e6 * 0.6849;
    assert.equal(v.bbSource, 'ENGINE');
    assert.ok(Math.abs((v.borrowingBase ?? 0) - (advance + 5e6 - 0)) < 1);
    assert.ok(Math.abs(v.availability - (Math.min(300e6, advance + 5e6) - 240e6)) < 1);
    // Above 75% use the lower unused fee applies: 60m undrawn at 25 bps.
    assert.equal(v.unusedFeeAnnual, 60e6 * 25 / 10000);
    assert.equal(v.minUseShortfall, 0);
  });

  it('falls back to the reported figure when the engine has nothing', () => {
    const ctx = new Ctx(book({ tests: [], unscoredFacilityIds: ['fac'] }));
    const v = facilityView(ctx, ctx.facility.get('fac')!);
    assert.equal(v.bbSource, 'REPORTED');
    assert.equal(v.borrowingBase, 258e6);
    assert.equal(v.unscored, true);
  });

  it('takes eligibility from the loans the engine counted', () => {
    const ctx = new Ctx(book());
    const v = eligibilityView(ctx, ctx.facility.get('fac')!);
    assert.equal(v.eligibleCount, 2);
    assert.equal(v.ineligibleCount, 1);
    const c = v.rows.find((r) => r.position.id === 'c')!;
    assert.equal(c.eligible, false);
    assert.deepEqual(c.outside, ['On non-accrual']);
  });
});

describe('operations hub: funding, payments and the forecast', () => {
  it('spends free cash in date order and flags fundings it does not cover', () => {
    const ctx = new Ctx(book());
    const v = fundingView(ctx, { kind: 'fund', id: 'spv' });
    // The vehicle has 2m unrestricted less a 1m buffer: the first 1.5m funding is short.
    const [first, second] = v.rows;
    assert.equal(first.deal, 'Deal One');
    assert.equal(first.checks.find((c) => c.label === 'Cash covers')!.ok, false);
    assert.equal(first.checks.find((c) => c.label === 'Payment instructed')!.ok, false, 'due within two business days with no payment');
    assert.equal(second.checks.find((c) => c.label === 'Approved')!.ok, false);
    assert.equal(v.notReady, 2);
  });

  it('leaves withdrawn plans out and stale plans out of the totals, the forecast and due today', () => {
    const base = book();
    const old = { ...base.fundings[0], id: 'old', dealName: 'Old Deal', closeDate: '2024-05-09', cash: 50e6 };
    const gone = { ...base.fundings[0], id: 'gone', dealName: 'Gone Deal', status: 'WITHDRAWN', closeDate: '2026-12-05', cash: 9e6 };
    const ctx = new Ctx(book({ fundings: [...base.fundings, old, gone] }));
    const v = fundingView(ctx, { kind: 'fund', id: 'spv' });
    assert.ok(!v.rows.some((r) => r.id === 'gone'));
    const stale = v.rows.find((r) => r.id === 'old')!;
    assert.equal(stale.stale, true);
    assert.equal(v.rows[v.rows.length - 1].id, 'old', 'stale plans are listed last');
    assert.equal(v.stale, 1);
    assert.equal(v.notReady, 2, 'the stale plan is not counted as a funding to make');
    // The 50m stale plan spends no cash and is not in week 1.
    const f = forecastView(ctx, { kind: 'fund', id: 'spv' }, false);
    assert.ok(!f.weeks[0].outflows.some((l) => l.label.startsWith('Old Deal')));
    assert.ok(!dueToday(ctx, { kind: 'fund', id: 'spv' }).some((d) => d.text.startsWith('Old Deal')));
  });

  it('raises failed and due-today payments as issues', () => {
    const ctx = new Ctx(book());
    const v = paymentsView(ctx, { kind: 'firm' });
    assert.equal(v.failed, 1);
    assert.equal(v.dueToday, 1);
    assert.match(v.rows[0].issue ?? '', /Returned: Account closed|Due today/);
  });

  it('runs 13 weeks from the Monday of the As Of week and suggests an equity transfer for a shortfall', () => {
    const ctx = new Ctx(book());
    const spv = forecastView(ctx, { kind: 'fund', id: 'spv' });
    assert.equal(spv.weeks.length, 13);
    assert.equal(spv.weeks[0].start, weekStart(AS_OF));
    assert.equal(spv.opening, 2e6);
    // 1.5m and 3m go out in the first two weeks against a 1m buffer.
    assert.ok(spv.weeks[1].belowBuffer);
    const s = spv.suggestions.find((x) => x.fundId === 'spv')!;
    assert.equal(s.action, 'TRANSFER');
    assert.equal(s.kind, 'CONTRIBUTION');
    assert.equal(s.fromId, 'main');
  });

  it('checks a transfer against the affiliation and the sender’s buffer', () => {
    const ctx = new Ctx(book());
    const ok = transferCheck(ctx, { fromId: 'main', toId: 'spv', kind: 'CONTRIBUTION', amount: 3e6, date: '2026-12-04', reason: '', affiliationId: null });
    assert.equal(ok.ok, true);
    assert.equal(ok.affiliation?.id, 'af');
    const wrongWay = transferCheck(ctx, { fromId: 'spv', toId: 'main', kind: 'CONTRIBUTION', amount: 1e6, date: '2026-12-04', reason: '', affiliationId: null });
    assert.equal(wrongWay.ok, false);
    const notAllowed = transferCheck(ctx, { fromId: 'spv', toId: 'main', kind: 'RETURN_OF_CAPITAL', amount: 1e6, date: '2026-12-04', reason: '', affiliationId: null });
    assert.equal(notAllowed.affiliation, null);
    const tooBig = transferCheck(ctx, { fromId: 'main', toId: 'spv', kind: 'CONTRIBUTION', amount: 29e6, date: '2026-12-04', reason: '', affiliationId: null });
    assert.equal(tooBig.items.find((i) => i.label === 'The sender keeps its buffer')!.ok, false);
  });

  it('lists what is due today, blocking items first', () => {
    const ctx = new Ctx(book());
    const items = dueToday(ctx, { kind: 'firm' });
    assert.ok(items.length > 0);
    assert.equal(items[0].tone, 'breach');
    assert.ok(items.some((i) => i.tab === 'covenants'), 'a facility test in breach');
  });
});

describe('operations hub: cash ladder, commitments and calendar', () => {
  // The fixture's facility breaches its obligor limit; tests about fundings read it within its base.
  const inBase = { tests: book().tests.filter((t) => t.test === 'BORROWING_BASE') };
  const plan = (over: Partial<OperationsBook['fundings'][number]>): OperationsBook['fundings'][number] => ({
    id: 'f3', name: 'f3', fundId: 'spv', dealId: 'd3', dealName: 'Deal Three', dealStage: 'CLOSING', closeDate: '2026-12-31', status: 'APPROVED',
    cash: 0.5e6, line: 1e6, call: 2e6, callNotice: '', lineNotice: '', ...over,
  });

  it('lays out ten business days, then weeks to the end of the 13th week, then months to a year', () => {
    const spans = ladderSpans(AS_OF);
    assert.deepEqual(spans.slice(0, 10).map((s) => s.size), Array(10).fill('day'));
    // Friday's bucket holds the weekend.
    assert.deepEqual(spans[2], { start: '2026-12-04', end: '2026-12-06', size: 'day' });
    assert.equal(spans[10].start, '2026-12-16');
    assert.equal(spans.filter((s) => s.size === 'week').at(-1)!.end, '2027-02-28');
    assert.equal(spans.at(-1)!.end, '2027-11-30');
    for (let i = 1; i < spans.length; i += 1) assert.equal(spans[i].start > spans[i - 1].end, true);
  });

  it('lays the whole ladder out daily, weekly or monthly, each closing where the others do', () => {
    const days = grainSpans(AS_OF, 'day');
    assert.equal(days.length, 20);
    assert.deepEqual(days[2], { start: '2026-12-04', end: '2026-12-06', size: 'day' });
    const weeks = grainSpans(AS_OF, 'week');
    // The first week runs from the As Of date (a Wednesday) to its Sunday, the last to the end of the 13th week.
    assert.deepEqual(weeks[0], { start: AS_OF, end: '2026-12-06', size: 'week' });
    assert.equal(weeks.length, 13);
    assert.equal(weeks.at(-1)!.end, '2027-02-28');
    const months = grainSpans(AS_OF, 'month');
    assert.deepEqual(months[0], { start: AS_OF, end: '2026-12-31', size: 'month' });
    assert.equal(months.length, 12);
    assert.equal(months.at(-1)!.end, '2027-11-30');
    for (const spans of [days, weeks, months]) for (let i = 1; i < spans.length; i += 1) assert.equal(spans[i].start, addDays(spans[i - 1].end, 1));
    // The same flows close the same way: a monthly bucket ends on the balance its weeks reach.
    const ctx = new Ctx(book({ fundings: [plan({})] }));
    const w = ladderView(ctx, { kind: 'fund', id: 'spv' }, undefined, 'week');
    const m = ladderView(ctx, { kind: 'fund', id: 'spv' }, undefined, 'month');
    const febWeek = w.buckets.at(-1)!;
    const feb = m.buckets.find((b) => b.end === '2027-02-28')!;
    assert.equal(Math.round(feb.closing), Math.round(febWeek.closing));
  });

  it('shows a funding gross, so only its cash part moves free cash, and runs the balance from bank cash', () => {
    const ctx = new Ctx(book({ ...inBase, fundings: [plan({})] }));
    const v = ladderView(ctx, { kind: 'fund', id: 'spv' });
    const close = v.buckets.find((b) => b.start <= '2026-12-31' && b.end >= '2026-12-31')!;
    assert.equal(close.byKind['Deal funding'], -3.5e6);
    assert.equal(close.byKind['Funding from line'], 1e6);
    assert.equal(close.byKind['Funding from call'], 2e6);
    assert.equal(close.net, -0.5e6);
    assert.equal(v.opening, 2e6);
    assert.equal(v.buckets.at(-1)!.closing, 1.5e6);
    // The line part comes off the facility's availability.
    assert.equal(close.availability, v.availability - 1e6);
  });

  it('adds the projected portfolio, facility and fund costs, unless a recorded payment or the fund’s forecast covers them', () => {
    const flow = (over: Partial<NonNullable<OperationsBook['projection']>['flows'][number]>) => ({
      fundId: 'spv', sourceId: 'a', date: '2027-01-01', kind: 'INTEREST' as const, amount: 2e6, balance: 100e6, rate: 0.08, years: 0.25, ...over,
    });
    const projection: NonNullable<OperationsBook['projection']> = {
      horizonEnd: '2027-12-31',
      flows: [
        flow({}),
        flow({ kind: 'MATURITY', date: '2027-02-15', amount: 10e6, rate: null, years: null }),
        flow({ kind: 'FACILITY_INTEREST', sourceId: 'fac', amount: -3.8e6, balance: 240e6, rate: 0.0625 }),
        // Main's fee this quarter is already paid (p1, sent on the As Of date); next quarter's is not.
        flow({ fundId: 'main', sourceId: 'main', kind: 'MANAGEMENT_FEE', date: '2026-12-31', amount: -1.5e6, balance: 480e6, rate: 0.0125 }),
        flow({ fundId: 'main', sourceId: 'main', kind: 'MANAGEMENT_FEE', date: '2027-03-31', amount: -1.5e6, balance: 480e6, rate: 0.0125 }),
      ],
      projectedFunds: ['spv'], feeFunds: ['main'],
      positions: { projected: 2, projectedPar: 430e6, skipped: [{ id: 'c', fundId: 'spv', par: 20e6, reason: 'Non-accrual: no receipts assumed' }] },
      indexes: [{ index: 'SOFR', rate: 0.0375, from: 2 }], assumptions: ['Held flat.'],
      gaps: { noFeeRate: [], noExpenseRatio: ['main'], noFacilitySpread: [] },
    };
    const forecast = [{ id: 'q', fundId: 'spv', quarterEnd: '2027-03-31', interest: 9e6, repayments: 0, calls: 0, fundings: 0, distributions: 0, fees: 0.4e6, paydown: 0 }];
    const ctx = new Ctx(book({ ...inBase, projection, forecast, payments: book().payments.filter((p) => p.kind === 'MANAGEMENT_FEE') }));
    const v = ladderView(ctx, { kind: 'firm' }, undefined, 'month');
    const total = (kind: string) => v.buckets.reduce((sum, b) => sum + (b.byKind[kind] ?? 0), 0);
    assert.equal(total('Interest income'), 2e6);
    assert.equal(total('Maturity'), 10e6);
    assert.equal(total('Facility interest'), -3.8e6);
    // The fee paid this quarter (p1, 1m) stands in for the projected 1.5m; next quarter's is projected.
    assert.equal(total('Management fee'), -1e6 - 1.5e6);
    // The spv's positions are projected, so its forecast interest is not added; its fees are, since no fee terms cover it.
    assert.equal(total('Forecast income'), 0);
    assert.equal(total('Forecast fees'), -0.4e6);
    // Every core row is drawn, even an empty one; a fallback row only when something is in it.
    assert.ok(v.rows.some((r) => r.kind === 'Prepayment'));
    assert.ok(v.rows.some((r) => r.kind === 'Forecast fees'));
    assert.ok(!v.rows.some((r) => r.kind === 'Forecast income'));
    const interest = v.buckets.find((b) => b.byKind['Interest income'])!.flows.find((l) => l.kind === 'Interest income')!;
    assert.deepEqual(interest.attr, ['FUNDED_PAR_AMOUNT', 'Funded Par']);
    assert.deepEqual(interest.basis, { balance: 100e6, rate: 0.08, years: 0.25, kind: 'INTEREST' });
    assert.equal(v.gaps.skippedPositions.length, 1);
    assert.deepEqual(v.gaps.noExpenseRatio, ['main']);
  });

  it('repays a borrowing base deficiency within the cure period', () => {
    const ctx = new Ctx(book());
    const v = ladderView(ctx, { kind: 'firm' }, undefined, 'day');
    const deficiency = facilityView(ctx, ctx.facility.get('fac')!).availability;
    assert.ok(deficiency < 0);
    const cure = v.buckets.find((b) => b.byKind['Borrowing base cure'])!;
    assert.equal(cure.start, '2026-12-04', 'two business days after the As Of date');
    assert.equal(cure.byKind['Borrowing base cure'], deficiency);
  });

  it('holds back the unfunded reserve from net liquidity, and lists a fund with no reserve set', () => {
    const base = book(inBase);
    const funds = base.funds.map((f) => (f.id === 'spv' ? { ...f, unfundedBorrower: 10e6, unfundedReservePct: 50 } : f));
    const positions = base.positions.map((p) => (p.id === 'b' ? { ...p, fundId: 'main', unfunded: 4e6 } : p));
    const v = ladderView(new Ctx(book({ funds, positions })), { kind: 'firm' }, undefined, 'month');
    assert.equal(v.unfunded, 14e6);
    assert.equal(v.reserve, 5e6);
    assert.deepEqual(v.gaps.noReservePct, ['main']);
    const first = v.buckets[0];
    assert.equal(first.reserve, 5e6);
    assert.equal(first.netLiquidity, first.closing - first.buffer + first.availability + (first.uncalled ?? 0) - 5e6);
    assert.equal(first.subscriptionAvailability, 0);
    assert.equal(first.assetAvailability, first.availability);
  });

  it('splits commitments by month and source, committed against planned', () => {
    const ctx = new Ctx(book({ fundings: [...book().fundings, plan({ status: 'DRAFT' })] }));
    const v = commitmentsView(ctx, { kind: 'firm' });
    assert.equal(v.months[0].month, '2026-12');
    assert.equal(v.months[0].cash, 1.5e6 + 3e6 + 0.5e6);
    assert.equal(v.months[0].line, 1e6);
    assert.equal(v.months[0].call, 2e6);
    assert.equal(v.committed, 1.5e6);
    assert.equal(v.planned, 3e6 + 3.5e6);
  });

  it('counts each step back from the close by the fund terms, from the parent when a vehicle has none', () => {
    const funds = book().funds.map((f) => (f.id === 'spv' ? { ...f, callNoticeDays: null, lineNoticeDays: null } : f));
    const ctx = new Ctx(book({ funds, fundings: [plan({ lineNotice: '2026-12-20' })] }));
    const event = calendarView(ctx, { kind: 'firm' }).events.find((e) => e.id === 'f3')!;
    const call = event.steps.find((s) => s.label === 'Send the capital call notice')!;
    // Ten business days before Thursday 31 December, from Main Fund's term.
    assert.equal(call.dueBy, '2026-12-17');
    assert.equal(call.term?.fund, 'Main Fund');
    assert.equal(call.status, 'upcoming');
    assert.equal(event.steps.find((s) => s.label === 'Send the line draw notice')!.status, 'done');
    assert.equal(event.steps.find((s) => s.label === 'Approve the funding plan')!.status, 'done');
    assert.equal(event.steps.find((s) => s.label === 'Instruct the payment')!.dueBy, '2026-12-29');
  });

  it('has no date for a step when no fund above it sets the term', () => {
    const funds = book().funds.map((f) => ({ ...f, callNoticeDays: null }));
    const ctx = new Ctx(book({ funds, fundings: [plan({})] }));
    const v = calendarView(ctx, { kind: 'firm' });
    const call = v.events.find((e) => e.id === 'f3')!.steps.find((s) => s.label === 'Send the capital call notice')!;
    assert.equal(call.dueBy, null);
    assert.equal(call.status, 'unset');
    assert.ok(v.unset >= 1);
  });

  it('tells a deal what its funding does to each fund, with and without it', () => {
    const ctx = new Ctx(book({ tests: book().tests.filter((t) => t.test === 'BORROWING_BASE'), fundings: [book().fundings[1]] }));
    const v = dealFundingView(ctx, 'd2');
    assert.equal(v.rows.length, 1);
    const spv = v.ladders.find((l) => l.fundId === 'spv')!;
    assert.equal(spv.dealCash, 3e6);
    assert.equal(spv.lowestWithout, 2e6);
    assert.equal(spv.lowestWith, -1e6);
    assert.equal(spv.pushesBelow, true);
    assert.equal(spv.belowAnyway, false);
    assert.ok(v.calendar.events.every((e) => e.dealId === 'd2'));
  });
});

describe('operations hub: the tree', () => {
  it('lists parent funds under their fund category, in the order given, with vehicles under the parent', () => {
    const b = book();
    const [main, spv] = b.funds;
    const other = { ...main, id: 'bdc', code: 'BDC', name: 'Listed BDC', groupKey: 'STRUCTURE:PUBLIC_BDC' };
    const tree = buildTree(new Ctx({
      ...b,
      funds: [{ ...main, groupKey: 'STRUCTURE:CLOSED_END' }, { ...spv, groupKey: 'STRUCTURE:CLOSED_END' }, other],
      fundGroups: [{ key: 'STRUCTURE:PUBLIC_BDC', label: 'Public BDC' }, { key: 'STRUCTURE:CLOSED_END', label: 'Closed-end' }, { key: 'NONE', label: 'Structure not set' }],
    }));
    assert.deepEqual(tree.children.map((g) => [g.kind, g.label, g.sub]), [['group', 'Public BDC', '1 fund'], ['group', 'Closed-end', '1 fund']]);
    const parent = tree.children[1].children[0];
    assert.equal(parent.key, 'fund:main');
    assert.deepEqual(parent.children.map((c) => c.kind), ['fund', 'account']);
    assert.deepEqual(parent.children[0].children.map((c) => c.kind), ['facility', 'account', 'account']);
  });

  it('keeps the funds under the firm when the book names no categories', () => {
    assert.deepEqual(buildTree(new Ctx(book())).children.map((c) => c.key), ['fund:main']);
  });
});

describe('operations hub: what the assistant is told', () => {
  it('publishes every tab, with data null until the book loads', () => {
    const empty = buildTabs({ book: null, scope: { kind: 'firm' } });
    for (const key of [DUE_TAB, ...HUB_TABS, ...FACILITY_TABS]) assert.equal(empty[key]?.data, null, key);
    const full = buildTabs({ book: book(), scope: { kind: 'facility', id: 'fac' } });
    for (const key of [DUE_TAB, ...HUB_TABS, ...FACILITY_TABS]) assert.ok(full[key]?.data, key);
    const due = full[DUE_TAB].data as { blocking: number; toWatch: number; items: unknown[] };
    assert.equal(due.blocking + due.toWatch, due.items.length);
    assert.equal((full.borrowingBase.data as Record<string, unknown>).facility, 'Revolver');
    const told = JSON.stringify(full);
    assert.ok(!told.includes('"fac"') && !told.includes('"spv"') && !told.includes('"rule"'), 'no record ids');
  });
});

describe('industry names', () => {
  it('shows and publishes an industry limit by its name on the Moody’s list, and a value not on the list as stored', () => {
    const industry = (group: string) => test({ ruleCode: `FAC_IND_${group}`, ruleName: 'Industry limit', test: 'INDUSTRY', group, computed: 12, hard: 15, soft: 13.5 });
    const ctx = new Ctx(book({ tests: [industry('FIRE_FINANCE'), industry('Space Tourism')], industryLabels: { FIRE_FINANCE: 'FIRE: Finance' } }));
    assert.deepEqual(concentrationView(ctx, ctx.book.facilities[0]).industries.map((r) => r.label), ['FIRE: Finance', 'Space Tourism']);
    const told = facilityTabData(ctx, 'fac', 'concentration') as { largestIndustries: Array<{ limit: string }> };
    assert.deepEqual(told.largestIndustries.map((r) => r.limit), ['FIRE: Finance', 'Space Tourism']);
  });
});

// ---------- Fundings by deal, capital calls, due items ----------

import type { OpsAllocation, OpsCommitment } from '@tapestrai-surfaces/operations/src/lib/data';
import { dealFundingDesk, proposeSplit } from '@tapestrai-surfaces/operations/src/lib/deal-funding';
import { callPlan, callsDesk } from '@tapestrai-surfaces/operations/src/lib/calls';
import { callersOf, callCovering, flows as ladderFlows } from '@tapestrai-surfaces/operations/src/lib/view';
import { dueToday as dueWithDesks } from '@tapestrai-surfaces/operations/src/lib/due';

const alloc = (over: Partial<OpsAllocation>): OpsAllocation => ({
  dealId: 'd9', dealName: 'Deal Nine', dealStage: 'CLOSING', closeDate: '2026-12-04', confirmed: true, fundId: 'spv', atClose: 4e6, unfunded: 0, proposals: ['p'], ...over,
});
const commit = (id: string, fundId: string, investor: string, amount: number, over: Partial<OpsCommitment> = {}): OpsCommitment => ({
  id, name: id, fundId, investorId: `inv-${id}`, investor, amount, status: 'ACTIVE', pastDue: 0, date: '2025-01-01', ...over,
});

describe('operations hub: fundings by deal', () => {
  it('lists a confirmed allocation with no plan as to set up, with a proposed split from cash first', () => {
    const ctx = new Ctx(book({ allocations: [alloc({ fundId: 'main' })] }));
    const desk = dealFundingDesk(ctx, { kind: 'firm' });
    const deal = desk.deals.find((d) => d.dealId === 'd9');
    assert.ok(deal);
    assert.equal(deal.lines[0].state, 'NO_PLAN');
    assert.equal(deal.toSetUp, 1);
    assert.ok(desk.toSetUp >= 1);
    // Closes in two business days, so it is blocking.
    assert.ok(desk.toSetUpBlocking >= 1);
    const split = deal.lines[0].proposal;
    assert.ok(split);
    assert.equal(split.cash + split.line + split.call, 4e6);
    assert.ok(split.cash > 0, 'free cash is used first');
    // Closes on the 4th, within 7 days of the 2nd: counted at its allocation, with no plan.
    assert.ok(desk.closing7 >= 4e6);
  });

  it('pays a vehicle share from its parent fund plan and flags a plan short of the allocation', () => {
    const ctx = new Ctx(book({
      allocations: [alloc({ dealId: 'd2', dealName: 'Deal Two', closeDate: '2026-12-10', atClose: 5e6 })],
      fundings: [{ id: 'f2', name: 'f2', fundId: 'main', dealId: 'd2', dealName: 'Deal Two', dealStage: 'CLOSING', closeDate: '2026-12-10', status: 'DRAFT', cash: 3e6, line: 0, call: 0, callNotice: '', lineNotice: '' }],
    }));
    const deal = dealFundingDesk(ctx, { kind: 'firm' }).deals.find((d) => d.dealId === 'd2');
    assert.ok(deal);
    assert.equal(deal.lines.length, 1);
    assert.equal(deal.lines[0].fundId, 'main');
    assert.equal(deal.lines[0].holders[0].fundId, 'spv');
    assert.equal(deal.lines[0].state, 'MISMATCH');
    assert.equal(deal.lines[0].gap, 2e6);
    assert.equal(deal.lines[0].proposal?.cash, 2e6);
  });

  it('keeps a deal that is not confirmed as pipeline, not to set up', () => {
    const ctx = new Ctx(book({ fundings: [], allocations: [alloc({ confirmed: false, dealStage: 'DILIGENCE', closeDate: '2027-01-20' })] }));
    const desk = dealFundingDesk(ctx, { kind: 'firm' });
    assert.equal(desk.deals[0].lines[0].state, 'PIPELINE');
    assert.equal(desk.toSetUp, 0);
    assert.equal(desk.pipeline, 4e6);
    assert.equal(desk.pipelineDeals, 1);
  });

  it('splits past free cash into the line and then a call', () => {
    const ctx = new Ctx(book({ fundings: [] }));
    const split = proposeSplit(ctx, 'spv', 1e9, '2026-12-10');
    assert.equal(Math.round(split.cash + split.line + split.call), 1e9);
    assert.ok(split.call > 0);
    assert.ok(split.line <= split.lineAvailable + 0.01);
  });
});

describe('operations hub: capital calls', () => {
  const callBook = (over: Partial<OperationsBook> = {}) => book({
    fundings: [{ id: 'f3', name: 'f3', fundId: 'main', dealId: 'd3', dealName: 'Deal Three', dealStage: 'CLOSING', closeDate: '2026-12-21', status: 'APPROVED', cash: 0, line: 0, call: 60e6, callNotice: '', lineNotice: '' }],
    commitments: [commit('c1', 'main', 'Pension A', 300e6), commit('c2', 'main', 'Endowment B', 100e6, { pastDue: 1 })],
    ...over,
  });

  it('works out who calls: the fund itself, else its vehicles pro rata, else the fund above', () => {
    const ctx = new Ctx(callBook());
    assert.deepEqual(callersOf(ctx, 'main'), [{ fundId: 'main', share: 1 }]);
    assert.deepEqual(callersOf(ctx, 'spv'), [{ fundId: 'main', share: 1 }]);
    const split = new Ctx(callBook({ commitments: [commit('c1', 'spv', 'A', 100e6)] }));
    assert.deepEqual(callersOf(split, 'main'), [{ fundId: 'spv', share: 1 }]);
  });

  it('builds the call from the funding, nets nothing when cash is off, and splits it by commitment', () => {
    const ctx = new Ctx(callBook());
    const plan = callPlan(ctx, 'main', { netCash: false, leaveOut: ['MANAGEMENT_FEE', 'FUND_EXPENSES', 'LINE_PAYDOWN', 'LINE_COST'] });
    assert.equal(plan.callDate, '2026-12-21');
    assert.equal(plan.amount, 60e6);
    assert.equal(plan.state, 'TO_SCHEDULE');
    assert.equal(plan.investors.length, 2);
    assert.equal(plan.investors[0].amount, 45e6);
    assert.equal(plan.investors[1].amount, 15e6);
    assert.equal(plan.pastDueInvestors, 1);
    assert.deepEqual(plan.plansCovered, ['f3']);
    // Ten business days of notice before the 21st.
    assert.equal(plan.noticeDate, '2026-12-07');
  });

  it('puts free cash toward the call and lists it on the desk', () => {
    const ctx = new Ctx(callBook());
    const plan = callPlan(ctx, 'main', { leaveOut: ['MANAGEMENT_FEE', 'FUND_EXPENSES', 'LINE_PAYDOWN', 'LINE_COST'] });
    assert.ok(plan.cashApplied > 0);
    assert.equal(plan.amount, 60e6 - plan.cashApplied);
    const desk = callsDesk(ctx, { kind: 'firm' });
    assert.deepEqual(desk.plans.map((p) => p.fundId), ['main']);
  });

  it('does not count a funding twice once a call covering it is scheduled', () => {
    const covered = callBook({
      fundings: [{ id: 'f3', name: 'f3', fundId: 'main', dealId: 'd3', dealName: 'Deal Three', dealStage: 'CLOSING', closeDate: '2026-12-21', status: 'APPROVED', cash: 0, line: 0, call: 6e6, callNotice: '2026-12-07', lineNotice: '' }],
      activities: [{ id: 'a1', name: 'Call 4', fundId: 'main', kind: 'CAPITAL_CALL', status: 'SCHEDULED', date: '2026-12-18', amount: 6e6, outstanding: null }],
    });
    const ctx = new Ctx(covered);
    assert.equal(callCovering(ctx, covered.fundings[0])?.id, 'a1');
    const labels = ladderFlows(ctx, { kind: 'firm' }).map((f) => f.kind);
    assert.ok(!labels.includes('Funding from call'));
    const plan = callPlan(ctx, 'main', { callDate: '2026-12-21', netCash: false, leaveOut: ['MANAGEMENT_FEE', 'FUND_EXPENSES', 'LINE_PAYDOWN', 'LINE_COST'] });
    assert.equal(plan.amount, 0);
    assert.equal(plan.state, 'SCHEDULED');
  });

  it('puts confirmed shares with no plan and calls with notice due on Due today', () => {
    const ctx = new Ctx(callBook({ allocations: [alloc({})] }));
    const items = dueWithDesks(ctx, { kind: 'firm' });
    assert.ok(items.some((i) => i.tab === 'funding' && i.tone === 'breach' && /Deal Nine/.test(i.text)));
    // Notice for the 21st was due on the 7th, after the As Of date of the 2nd: within five business days.
    assert.ok(items.some((i) => i.tab === 'calls' && /Main Fund/.test(i.text)));
  });

  it('publishes the Fundings and Capital calls tabs', () => {
    const b = callBook({ allocations: [alloc({})] });
    const tabs = buildTabs({ book: b, scope: { kind: 'firm' } });
    assert.equal(tabs.funding.label, 'Fundings');
    assert.equal(tabs.calls.label, 'Capital calls');
    assert.ok(tabs.calls.purpose && tabs.calls.data);
    const fundings = tabs.funding.data as { deals: Array<{ deal: string }> };
    assert.ok(fundings.deals.some((d) => d.deal === 'Deal Nine'));
    assert.equal(tabs.investors, undefined);
  });
});
