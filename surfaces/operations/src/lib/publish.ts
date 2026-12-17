/**
 * What every tab tells the assistant, open or not (docs/SURFACE_TABS.md). Built by the view
 * module's own functions from the same book the tabs draw, with totals and flags first and long
 * lists capped. No ids. read_surface runs this too, on the book the operationsBook query returns.
 */
import type { SurfaceTabPayload } from '@tapestrai/surface-sdk';
import type { OperationsBook } from './data';
import { cashRecDeskData, type CashRec } from './cash-rec';
import { cashRulesData, type FinderStatus, type RuleBook } from './cash-rules';
import { DUE_TAB, FACILITY_TABS, HUB_TABS, TAB_INFO, type FacilityTab, type HubTab, type TabKey } from './tab-info';
import {
  calendarView, cashRecView, cashView, certificatesView, commitmentsView, concentrationView, covenantView, Ctx, drawsView, eligibilityView, facilityView,
  financingView, forecastView, investorView, expectedEquityView, ladderView, paymentsView, positionsView, recFundOf, type CalendarView, type CommitmentsView, type LadderView, type Scope,
} from './view';
import { label } from './format';
import { dueToday } from './due';
import { dealFundingDesk, LINE_STATE_TEXT } from './deal-funding';
import { CALL_PART_LABEL, callsDesk, callPlan, type CallOptions, type CallPlan } from './calls';

export { TAB_INFO, HUB_TABS, FACILITY_TABS, DUE_TAB } from './tab-info';

const cap = <T,>(list: readonly T[], n: number) => ({ shown: list.slice(0, n), more: Math.max(0, list.length - n) });
const r0 = (v: number | null | undefined) => (v == null ? null : Math.round(v));
const r2 = (v: number | null | undefined) => (v == null ? null : Math.round(v * 100) / 100);

function tab(key: TabKey, data: Record<string, unknown> | null): SurfaceTabPayload {
  const info = TAB_INFO[key];
  return { label: info.label, purpose: info.purpose, howToRead: info.howToRead, data };
}

/** Due today for the selection in view: counts first, then the items as the tab lists them. */
export function dueTodayData(ctx: Ctx, scope: Scope): Record<string, unknown> {
  const items = dueToday(ctx, scope);
  const byTab: Record<string, number> = {};
  for (const d of items) { const where = TAB_INFO[d.tab as TabKey]?.label ?? d.tab; byTab[where] = (byTab[where] ?? 0) + 1; }
  const list = cap(items, 40);
  return {
    inView: ctx.scopeLabel(scope), blocking: items.filter((d) => d.tone === 'breach').length, toWatch: items.filter((d) => d.tone === 'watch').length, byTab,
    items: list.shown.map((d) => ({ what: d.text, tab: TAB_INFO[d.tab as TabKey]?.label ?? d.tab, tone: d.tone, when: d.when })),
    moreItems: list.more,
  };
}

/** The ladder as the tab draws it: a column per bucket, every source and use grouped as the rows are, then capacity and reserves. */
export function ladderData(v: LadderView, ctx: Ctx): Record<string, unknown> {
  const span = (b: LadderView['buckets'][number]) => (b.size === 'day' ? b.start : `${b.start} to ${b.end}`);
  const label = new Map(v.rows.map((r) => [r.kind, r.label]));
  const groups = (side: 'in' | 'out') => {
    const rows = v.rows.filter((r) => r.side === side);
    return [...new Set(rows.map((r) => r.group))].map((g) => ({ group: g, rows: rows.filter((r) => r.group === g).map((r) => r.label) }));
  };
  return {
    opening: r0(v.opening), buffer: r0(v.buffer), shortfallBuckets: v.shortfalls,
    lowest: v.lowest ? { bucket: span(v.lowest), closing: r0(v.lowest.closing) } : null,
    firstShortfall: v.firstShortfall ? { bucket: span(v.firstShortfall), closing: r0(v.firstShortfall.closing) } : null,
    sources: groups('in'), uses: groups('out'),
    atAsOf: {
      subscriptionLineAvailability: r0(v.subscriptionAvailability), assetBasedFacilityAvailability: r0(v.assetAvailability), facilityAvailability: r0(v.availability),
      commitments: r0(v.commitments), called: r0(v.called), uncalled: r0(v.uncalled), unfundedCommitments: r0(v.unfunded), unfundedReserve: r0(v.reserve),
      unfundedByFund: v.unfundedByFund.map((f) => ({ fund: ctx.fundName(f.fundId), unfunded: r0(f.unfunded), reservePct: f.reservePct })),
    },
    gaps: {
      positionsNotProjected: v.gaps.skippedPositions.length,
      positionsNotProjectedByReason: Object.entries(v.gaps.skippedPositions.reduce<Record<string, number>>((m, p) => ({ ...m, [p.reason]: (m[p.reason] ?? 0) + 1 }), {})).map(([reason, count]) => ({ reason, count })),
      equityPositionsWithNothingExpected: v.gaps.equityNothingExpected.map((p) => ({ position: ctx.position.get(p.id)?.name ?? p.id, value: r0(p.value) })).slice(0, 40),
      expectedFlowsOverdue: v.gaps.equityOverdue.map((p) => ({ position: ctx.position.get(p.positionId)?.name ?? p.positionId, date: p.date, amount: r0(p.amount) })).slice(0, 40),
      fundsWithNoFeeRate: v.gaps.noFeeRate.map((id) => ctx.fundName(id)), fundsWithNoExpenseRatio: v.gaps.noExpenseRatio.map((id) => ctx.fundName(id)),
      facilitiesWithNoSpread: v.gaps.noFacilitySpread.map((id) => ctx.facility.get(id)?.name ?? id), fundsWithNoReservePct: v.gaps.noReservePct.map((id) => ctx.fundName(id)),
    },
    indexesHeldFlat: v.indexes.map((x) => ({ index: x.index, rate: Math.round(x.rate * 1e6) / 1e6, impliedFromCoupons: x.from })),
    assumptions: v.assumptions,
    buckets: v.buckets.map((b) => ({
      size: b.size, from: b.start, to: b.end, opening: r0(b.opening),
      flows: Object.fromEntries(v.kinds.filter((k) => b.byKind[k]).map((k) => [label.get(k) ?? k, r0(b.byKind[k])])),
      in: r0(b.in), out: r0(b.out), net: r0(b.net), closing: r0(b.closing), overBuffer: r0(b.overBuffer), belowBuffer: b.belowBuffer,
      subscriptionLineAvailability: r0(b.subscriptionAvailability), assetBasedFacilityAvailability: r0(b.assetAvailability),
      uncalled: r0(b.uncalled), unfundedCommitments: r0(b.unfunded), unfundedReserve: r0(b.reserve), netLiquidity: r0(b.netLiquidity),
    })),
  };
}

export function commitmentsData(v: CommitmentsView): Record<string, unknown> {
  return {
    next12Months: r0(v.total), committed: r0(v.committed), planned: r0(v.planned), pastDue: r0(v.pastDue), afterTheYear: r0(v.later), undated: r0(v.undated),
    unscheduled: r0(v.unscheduled), unfundedOnPositions: r0(v.unfunded), projectedDelayedDraws: r0(v.projected),
    peakMonth: v.peak ? { month: v.peak.month, total: r0(v.peak.total) } : null,
    months: v.months.map((m) => ({ month: m.month, total: r0(m.total), cash: r0(m.cash), line: r0(m.line), call: r0(m.call), delayedDraws: r0(m.delayed), committed: r0(m.committed), planned: r0(m.planned) })),
  };
}

export function calendarData(v: CalendarView, limit = 60): Record<string, unknown> {
  const open = v.steps.filter((x) => !x.step.done);
  const list = cap(open, limit);
  return {
    stepsOverdue: v.overdue, stepsDueIn5BusinessDays: v.dueSoon, noticeTermsNotSet: v.unset, eventsInNext30Days: v.next30,
    openSteps: list.shown.map(({ event, step }) => ({ doBy: step.dueBy, step: step.label, status: step.status, leadBusinessDays: step.lead, event: event.title, kind: event.kind, eventDate: event.date, fund: event.fund, amount: r0(event.amount), note: step.note })),
    moreOpenSteps: list.more,
    events: cap(v.events, limit).shown.map((e) => ({ date: e.date, kind: e.kind, event: e.title, fund: e.fund, amount: r0(e.amount), steps: e.steps.map((x) => `${x.label}: ${x.status}${x.dueBy ? ` by ${x.dueBy}` : ''}`) })),
    moreEvents: Math.max(0, v.events.length - limit),
  };
}

/** One fund's call as the Capital calls tab builds it. */
export function callData(p: CallPlan): Record<string, unknown> {
  const investors = cap(p.investors, 40);
  return {
    fund: p.fund, callDate: p.callDate, why: p.callDateWhy, noticeDays: p.noticeDays, noticeBy: p.noticeDate, noticeLate: p.noticeLate, earliestCallDateWithNotice: p.earliestCallDate,
    coversThrough: p.coversThrough,
    parts: p.parts.map((x) => ({ part: x.label, amount: r0(x.amount), included: x.included, items: p.lines.filter((l) => l.part === x.part).slice(0, 12).map((l) => ({ what: l.label, date: l.date, amount: r0(l.amount), shareOfSource: l.share < 0.9999 ? r2(l.share * 100) : undefined })) })),
    paysFor: r0(p.gross), cashOnHand: r0(p.cashApplied), freeCashLeft: r0(p.freeCash), alreadyScheduled: p.scheduled.map((a) => ({ call: a.name, date: a.date, amount: r0(a.amount), status: label(a.status) })),
    toCall: r0(p.amount), status: p.state, commitments: r0(p.commitments), called: r0(p.called), uncalled: r0(p.uncalled), overCommitted: p.overCommitted,
    investors: investors.shown.map((i) => ({ investor: i.commitment.investor, commitment: r0(i.commitment.amount), sharePct: r2(i.sharePct), thisCall: r0(i.amount), uncalled: r0(i.unfunded), pastDue: i.pastDue ? r0(i.commitment.pastDue) || true : false })),
    moreInvestors: investors.more,
    gaps: p.gaps,
  };
}

export function hubTabData(ctx: Ctx, scope: Scope, key: HubTab, callOptions?: (CallOptions & { fundId: string }) | null): Record<string, unknown> {
  const inView = ctx.scopeLabel(scope);
  if (key === 'cash') {
    const v = cashView(ctx, scope);
    return {
      inView, ledger: r0(v.ledger), available: r0(v.available), restricted: r0(v.restricted), unrestricted: r0(v.unrestricted), buffer: r0(v.buffer), free: r0(v.free),
      staleBalances: v.stale, accountsWithoutBalance: v.missing,
      byCurrency: v.byCurrency.map((c) => ({ currency: c.currency, ledger: r0(c.ledger), available: r0(c.available) })),
      recordedGaps: v.recordedGaps.map((g) => ({ fund: g.fund, recorded: r0(g.recorded), bank: r0(g.bank) })),
      accounts: cap(v.rows, 60).shown.map((r) => ({ account: r.account.name, fund: r.fund, bank: r.account.bank, purpose: label(r.account.purpose), restricted: r.account.restricted, facility: r.facility, ledger: r0(r.account.ledger), available: r0(r.account.available), balanceDate: r.account.balanceDate, stale: r.stale })),
    };
  }
  if (key === 'positions') {
    const v = positionsView(ctx, scope);
    const list = cap(v.rows, 80);
    return {
      inView, positions: v.count, par: r0(v.par), marketValue: r0(v.marketValue), unfunded: r0(v.unfunded),
      pledged: { count: v.pledgedCount, assignedValue: r0(v.pledgedValue) }, nonAccrual: { count: v.nonAccrual, marketValue: r0(v.nonAccrualValue) },
      revaluationEvents: v.revaluations, tradedNotBooked: { count: v.traded.count, amount: r0(v.traded.amount) },
      byFund: v.byFund.map((f) => ({ fund: f.fund, positions: f.count, par: r0(f.par), marketValue: r0(f.marketValue), unfunded: r0(f.unfunded), pledgedValue: r0(f.pledgedValue) })),
      largest: list.shown.map((r) => ({ position: r.position.name, fund: r.fund, issuer: r.position.issuer, loanType: label(r.position.loanType, '') || null, par: r0(r.position.par), price: r.position.price, marketValue: r0(r.position.marketValue), unfunded: r0(r.position.unfunded), pledgedTo: r.facility, assignedValue: r0(r.position.assignedValue), advanceRate: r.position.advanceRate, nonAccrual: r.position.nonAccrual, revaluation: r.position.revaluation || null })),
      morePositions: list.more,
    };
  }
  if (key === 'funding') {
    const desk = dealFundingDesk(ctx, scope);
    const list = cap(desk.deals, 30);
    return {
      inView, sharesToSetUp: desk.toSetUp, sharesToSetUpBlocking: desk.toSetUpBlocking, plansNotReady: desk.notReady, closingIn7Days: r0(desk.closing7), closingIn30Days: r0(desk.closing30), plannedFundingsIn7Days: r0(desk.due7), plannedFundingsIn30Days: r0(desk.due30),
      pipeline: { deals: desk.pipelineDeals, allocated: r0(desk.pipeline) },
      deals: list.shown.map((d) => ({
        deal: d.deal, stage: label(d.stage, '') || null, confirmed: d.confirmed, closeDate: d.closeDate || null, businessDaysToClose: d.daysToClose,
        allocated: r0(d.allocated), planned: r0(d.planned), status: LINE_STATE_TEXT[d.state],
        funds: d.lines.map((l) => ({
          fund: l.fund, paysFor: l.holders.length && !(l.holders.length === 1 && l.holders[0].fundId === l.fundId) ? l.holders.map((h) => h.fund) : undefined,
          allocated: r0(l.allocated), unfundedLater: r0(l.unfunded) || undefined,
          plan: l.plan ? { status: label(l.plan.status), cash: r0(l.plan.cash), line: r0(l.plan.line), call: r0(l.plan.call), callNotice: l.plan.callNotice || null, lineNotice: l.plan.lineNotice || null } : null,
          notCovered: r0(l.plan ? l.gap : l.allocated), state: LINE_STATE_TEXT[l.state],
          failing: l.row?.checks.filter((c) => !c.ok).map((c) => c.note) ?? [],
          proposal: l.proposal ? { cash: r0(l.proposal.cash), line: r0(l.proposal.line), call: r0(l.proposal.call), freeCashLeft: r0(l.proposal.freeCash), lineAvailableLeft: r0(l.proposal.lineAvailable), canCall: l.proposal.canCall } : undefined,
        })),
      })),
      moreDeals: list.more,
      delayedDraws: cap(desk.delayedDraws, 30).shown.map((r) => ({ date: r.date || null, deal: r.deal, fund: r.fund, amount: r0(r.amount), status: label(r.status), ready: r.ready, failing: r.checks.filter((c) => !c.ok).map((c) => c.note) })),
      commitments: commitmentsData(commitmentsView(ctx, scope)),
    };
  }
  if (key === 'forecast') {
    const v = forecastView(ctx, scope);
    return {
      inView,
      ladders: {
        daily: ladderData(ladderView(ctx, scope, undefined, 'day'), ctx),
        weekly: ladderData(ladderView(ctx, scope, undefined, 'week'), ctx),
        monthly: ladderData(ladderView(ctx, scope, undefined, 'month'), ctx),
      },
      expectedEquity: (() => {
        const e = expectedEquityView(ctx, scope);
        return {
          positionsWithNoSchedule: e.positions.length, expectedIn: r0(e.expectedIn), expectedOut: r0(e.expectedOut), pastTheirDate: e.overdue,
          flows: e.rows.slice(0, 60).map((r) => ({ position: r.position, fund: r.fund, expected: r.what, date: r.date, amount: r0(r.amount), standing: r.overdue ? 'Past its date' : 'In the ladder' })),
        };
      })(),
      coverage: { cash: r0(v.coverage.cash), facilityAvailability: r0(v.coverage.availability), unfundedCommitments: r0(v.coverage.unfunded), ratio: r2(v.coverage.ratio), minimum: v.coverage.min },
      suggestions: v.suggestions.map((s) => ({ fund: s.fund, weekOf: s.week, shortfall: r0(s.shortfall), action: s.action, text: s.text })),
    };
  }
  if (key === 'calendar') return { inView, ...calendarData(calendarView(ctx, scope)) };
  if (key === 'calls') {
    const desk = callsDesk(ctx, scope);
    const v = investorView(ctx, scope);
    const list = cap(v.rows, 40);
    const single = desk.plans.length === 1 ? desk.plans[0].fundId : null;
    const options = single && callOptions && callOptions.fundId === single ? callOptions : {};
    return {
      inView, toCall: r0(desk.toCall), fundsToSchedule: desk.toSchedule, noticesDueSoon: desk.noticeSoon, alreadyScheduled: r0(desk.scheduledAmount), outstandingFromInvestors: r0(desk.outstanding),
      ...(single
        ? { call: callData(callPlan(ctx, single, options)) }
        : { nextCallByFund: desk.plans.map((p) => ({ fund: p.fund, callDate: p.callDate, why: p.callDateWhy, noticeBy: p.noticeDate, noticeLate: p.noticeLate, parts: Object.fromEntries(p.parts.filter((x) => x.amount).map((x) => [CALL_PART_LABEL[x.part], r0(x.amount)])), cashOnHand: r0(p.cashApplied), alreadyScheduled: r0(p.scheduledAmount), toCall: r0(p.amount), status: p.state })) }),
      history: {
        called: r0(v.called), distributed: r0(v.distributed), outstanding: r0(v.outstanding), upcomingCalls: r0(v.upcomingCalls), declaredDistributions: r0(v.declared),
        pastDue: v.rows.filter((r) => r.pastDue).map((r) => ({ call: r.activity.name, fund: r.fund, date: r.activity.date, outstanding: r0(r.activity.outstanding) })),
        activity: list.shown.map((r) => ({ date: r.activity.date, what: r.activity.name, fund: r.fund, kind: label(r.activity.kind), status: label(r.activity.status), amount: r0(r.activity.amount), outstanding: r0(r.activity.outstanding) })),
        moreActivity: list.more,
      },
    };
  }
  if (key === 'financing') {
    const v = financingView(ctx, scope);
    return {
      inView, commitment: r0(v.commitment), drawn: r0(v.drawn), borrowingBase: r0(v.borrowingBase), availability: r0(v.availability), testsInBreach: v.breaches, testsOnWatch: v.watches, certificatesDueIn30Days: v.certificatesDue,
      facilities: v.rows.map((r) => ({ facility: r.facility.name, borrower: r.borrower, parent: r.parent, type: label(r.facility.type), lender: r.facility.lender || null, commitment: r0(r.facility.commitment), drawn: r0(r.facility.drawn), borrowingBase: r0(r.borrowingBase), bbSource: r.bbSource, reportedBorrowingBase: r0(r.facility.reportedBorrowingBase), availability: r0(r.availability), utilisationPct: r2(r.utilisationPct), breaches: r.breaches, watches: r.watches, unscored: r.unscored, nextCertificateDue: r.nextCertificate?.due ?? null, maturity: r.facility.maturity || null, pricing: r.facility.spreadBps != null ? `${r.facility.benchmark || 'Benchmark'} + ${r.facility.spreadBps} bps` : null })),
    };
  }
  if (key === 'payments') {
    const v = paymentsView(ctx, scope);
    const list = cap(v.rows, 60);
    return {
      inView, byStatus: Object.fromEntries(Object.entries(v.counts).map(([s, n]) => [label(s), { count: n, amount: r0(v.amounts[s]) }])),
      issues: v.issues, failedOrReturned: v.failed, pastValueDate: v.overdue, dueToday: v.dueToday, notLinked: v.unlinked,
      payments: list.shown.map((r) => ({ payment: r.payment.name, reference: r.payment.reference || null, kind: label(r.payment.kind), amount: r0(r.payment.amount), valueDate: r.payment.date, cutoff: r.payment.cutoff || null, status: label(r.payment.status), statusAt: r.payment.statusAt || null, account: r.account?.name ?? null, fund: r.fund, beneficiary: r.payment.beneficiary || null, for: r.payment.source?.name || null, issue: r.issue })),
      morePayments: list.more,
    };
  }
  // A fund's rules are read with its reconciliation; buildTabs fills this tab in once they are.
  if (key === 'cashRules') return { inView };
  const v = cashRecView(ctx, scope);
  return {
    inView, openItems: v.openItems, openAmount: r0(v.openAmount), residual: r0(v.residual), fundsNotTied: v.untied, proposedPairsToReview: v.proposed,
    aged: v.aged, agedAmount: r0(v.agedAmount), bankFeedsBehind: v.staleFeeds,
    funds: v.rows.map((r) => ({ fund: r.fund, periodEnd: r.rec.periodEnd || null, matched: r.rec.matched, proposed: r.rec.proposed, openCashFlows: r.rec.openFlows, openBankTransactions: r.rec.openTxns, residual: r0(r.rec.residual), tied: r.rec.tied, aged: r.rec.aged ?? null, agedCutoff: r.rec.agedCutoff || null, oldestOpen: r.rec.oldestOpen ?? null, lastBankDate: r.rec.lastBankDate ?? null, staleFeed: r.staleFeed, error: r.rec.error })),
  };
}

export function facilityTabData(ctx: Ctx, facilityId: string, key: FacilityTab): Record<string, unknown> {
  const facility = ctx.facility.get(facilityId)!;
  const head = { facility: facility.name, borrower: ctx.fundName(facility.fundId), type: label(facility.type) };
  const fv = facilityView(ctx, facility);
  if (fv.unscored && key !== 'draws' && key !== 'certificates') return { ...head, scored: false, note: `The facility's rules have not been scored at ${ctx.asOf}. Open the facility on the Operations hub to score them.` };
  if (key === 'borrowingBase') {
    const bb = fv.bb;
    return {
      ...head, scored: Boolean(bb), status: bb ? label(bb.status) : null,
      eligibleCollateral: r0(bb?.eligible), excess: bb?.excess.map((e) => ({ what: e.label, amount: r0(e.amount) })) ?? [], netEligible: r0(bb?.netEligible),
      weightedAdvanceRatePct: r2(bb?.weightedRate), advanceAmount: r0(bb?.advanceAmount), obligorAndIndustryExcess: r0(bb?.groupedExcess),
      drawn: r0(bb?.drawn ?? facility.drawn), principalCash: r0(bb?.principalCash), unfundedReserve: r0(bb?.reserve), netAdvances: r0(bb?.netAdvances), headroom: r0(bb?.headroom),
      borrowingBase: r0(fv.borrowingBase), bbSource: fv.bbSource, commitment: r0(facility.commitment), availableToDraw: r0(Math.max(0, fv.availability)),
      reportedBorrowingBase: r0(fv.lastCertificate?.borrowingBase ?? facility.reportedBorrowingBase), reportedFor: fv.lastCertificate?.periodEnd ?? null,
    };
  }
  if (key === 'eligibility') {
    const v = eligibilityView(ctx, facility);
    const list = cap(v.rows, 60);
    return {
      ...head, scored: v.scored, eligible: { count: v.eligibleCount, assignedValue: r0(v.eligibleValue) }, notEligible: { count: v.ineligibleCount, assignedValue: r0(v.ineligibleValue) }, advancedAboveSchedule: v.aboveSchedule,
      loans: list.shown.map((r) => ({ loan: r.position.name, eligible: r.eligible, outside: r.outside, aboveSchedule: r.aboveSchedule, loanType: label(r.position.loanType, '') || null, assignedValue: r0(r.position.assignedValue), advanceRate: r.position.advanceRate, ebitda: r0(r.position.ebitda), seniorLeverage: r.position.seniorLeverage, totalLeverage: r.position.totalLeverage, currency: r.position.currency, nonAccrual: r.position.nonAccrual, revaluation: r.position.revaluation || null })),
      moreLoans: list.more,
    };
  }
  if (key === 'concentration') {
    const v = concentrationView(ctx, facility);
    const row = (r: ReturnType<typeof concentrationView>['buckets'][number]) => ({ limit: r.label, sharePct: r2(r.sharePct), limitPct: r2(r.limitPct), status: label(r.status), excess: r0(r.excess) });
    return {
      ...head, totalExcess: r0(v.excess), breaches: v.breaches, watches: v.watches,
      limits: v.buckets.map(row), largestObligors: v.obligors.slice(0, 8).map(row), largestIndustries: v.industries.slice(0, 6).map(row),
    };
  }
  if (key === 'covenants') {
    const v = covenantView(ctx, facility);
    const row = (t: typeof v.covenants[number]) => ({ test: t.ruleName, value: r2(t.computed), unit: t.unit, limit: r2(t.hard), direction: t.direction, status: label(t.status) });
    return { ...head, breaches: v.breaches, watches: v.watches, covenants: v.covenants.map(row), poolTests: v.pool.map(row), rateSchedule: v.schedule ? { loansAboveSchedule: r0(v.schedule.computed), status: label(v.schedule.status) } : null };
  }
  if (key === 'draws') {
    const v = drawsView(ctx, facility);
    return {
      ...head, commitment: r0(facility.commitment), drawn: r0(facility.drawn), undrawn: r0(facility.commitment - facility.drawn), utilisationPct: r2(v.facility.utilisationPct),
      unusedFeeAnnual: r0(v.facility.unusedFeeAnnual), minUseShortfall: r0(v.facility.minUseShortfall), interestAndFeesPaid: r0(v.interestPaid),
      proposed: v.proposed.map((m) => ({ date: m.date, kind: label(m.kind), amount: r0(m.amount), status: label(m.status), purpose: m.purpose || null })),
      movements: cap(v.moves, 40).shown.map((m) => ({ date: m.date, kind: label(m.kind), amount: r0(m.amount), status: label(m.status), what: m.name })),
      terms: { pricing: facility.spreadBps != null ? `${facility.benchmark || 'Benchmark'} + ${facility.spreadBps} bps` : null, unusedFeeBps: facility.unusedFeeBps, reinvestmentEnd: facility.reinvestmentEnd || null, maturity: facility.maturity || null },
    };
  }
  const v = certificatesView(ctx, facility);
  return {
    ...head, overdue: v.overdue, next: v.next ? { report: v.next.certificate.name, due: v.next.certificate.due, daysToDue: v.next.daysToDue } : null,
    latestReported: r0(v.reportedLatest), oursNow: r0(v.ours), difference: r0(v.difference),
    reports: v.rows.map((r) => ({ report: r.certificate.name, periodEnd: r.certificate.periodEnd, due: r.certificate.due, submitted: r.certificate.submitted || null, status: label(r.certificate.status), borrowingBase: r0(r.certificate.borrowingBase), drawn: r0(r.certificate.drawn), collateralValue: r0(r.certificate.collateralValue), overdue: r.overdue })),
  };
}

/**
 * One facility's Concentration limits as the tab draws it: the figures above the grid, then the
 * grid's own story. Null until the grid is read; a facility not yet scored says so instead.
 */
function concentrationData(ctx: Ctx, facilityId: string, grid: SurfaceTabPayload): Record<string, unknown> | null {
  const { limits: _limits, largestObligors: _obligors, largestIndustries: _industries, ...summary } = facilityTabData(ctx, facilityId, 'concentration');
  if (summary.scored === false) return { asOf: ctx.asOf, ...summary };
  if (!grid.data) return null;
  return { asOf: ctx.asOf, ...summary, resultsHowToRead: grid.howToRead ?? null, results: grid.data };
}

/**
 * Every tab, open or not. Due today describes the selection in the tree. The hub tabs describe the
 * selected fund, account or the whole firm. The facility tabs describe the selected facility; with
 * none selected, every facility in view, by name.
 */
export function buildTabs(input: {
  book: OperationsBook | null;
  scope: Scope;
  /** The cash reconciliation of the fund the selection resolves to (recFundOf), once read. Undefined or another fund's: not loaded. */
  cashRec?: CashRec | null;
  /** That fund's match rules and the client's rule finder, once read (loadCashRules). */
  cashRules?: { fundId: string; book: RuleBook; finder: FinderStatus | null } | null;
  /** The Capital calls tab's choices for the fund it is building a call for (call date, window, parts left out, cash). */
  callOptions?: (CallOptions & { fundId: string }) | null;
  /**
   * The open facility's Concentration limits grid: Tools > Compliance's Results for its concentration
   * rules, as the platform builds it (host.useComplianceResults). Its data is null until it is read.
   */
  concentration?: { facilityId: string; tab: SurfaceTabPayload } | null;
}): Record<string, SurfaceTabPayload> {
  const out: Record<string, SurfaceTabPayload> = {};
  if (!input.book) {
    for (const key of [DUE_TAB, ...HUB_TABS, ...FACILITY_TABS]) out[key] = tab(key, null);
    return out;
  }
  const ctx = new Ctx(input.book);
  out[DUE_TAB] = tab(DUE_TAB, { asOf: ctx.asOf, ...dueTodayData(ctx, input.scope) });
  const hubScope: Scope = input.scope.kind === 'facility' ? { kind: 'fund', id: ctx.facility.get(input.scope.id)?.fundId ?? '' } : input.scope;
  for (const key of HUB_TABS) out[key] = tab(key, { asOf: ctx.asOf, ...hubTabData(ctx, hubScope, key, input.callOptions) });
  // A fund or account selection shows the fund's own reconciliation: published once it is read.
  const recFund = recFundOf(ctx, hubScope);
  if (recFund) {
    const rec = input.cashRec && input.cashRec.fundId === recFund ? input.cashRec : null;
    out.cashRec = tab('cashRec', rec ? { asOf: ctx.asOf, inView: ctx.scopeLabel(hubScope), ...cashRecDeskData(rec, hubScope.kind === 'account' ? hubScope.id : null) } : null);
    const rules = input.cashRules && input.cashRules.fundId === recFund ? input.cashRules : null;
    out.cashRules = tab('cashRules', rules ? { asOf: ctx.asOf, inView: ctx.scopeLabel(hubScope), ...cashRulesData(rules.book, rec, rules.finder) } : null);
  } else {
    const v = cashRecView(ctx, hubScope);
    out.cashRules = tab('cashRules', {
      asOf: ctx.asOf, inView: ctx.scopeLabel(hubScope), note: 'Match rules belong to a fund. Choose a fund or one of its bank accounts in the tree to see its rules.',
      funds: v.rows.map((r) => ({ fund: r.fund, periodEnd: r.rec.periodEnd || null, proposedPairs: r.rec.proposed, openBankTransactions: r.rec.openTxns, openCashFlows: r.rec.openFlows })),
    });
  }
  const facilities = input.scope.kind === 'facility' ? [input.scope.id] : ctx.facilities(input.scope).map((f) => f.id);
  for (const key of FACILITY_TABS) {
    const grid = key === 'concentration' && facilities.length === 1 && input.concentration?.facilityId === facilities[0] ? input.concentration.tab : null;
    if (grid) {
      out[key] = tab(key, concentrationData(ctx, facilities[0], grid));
      continue;
    }
    out[key] = tab(key, !facilities.length
      ? { asOf: ctx.asOf, note: 'No credit facility in view.' }
      : facilities.length === 1
        ? { asOf: ctx.asOf, ...facilityTabData(ctx, facilities[0], key) }
        : { asOf: ctx.asOf, facilities: facilities.slice(0, 6).map((id) => facilityTabData(ctx, id, key)), moreFacilities: Math.max(0, facilities.length - 6) });
  }
  return out;
}
