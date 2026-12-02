/**
 * What every tab tells the assistant, open or not (docs/SURFACE_TABS.md). Built by the view
 * module's own functions from the same book the tabs draw, with totals and flags first and long
 * lists capped. No ids. read_surface runs this too, on the book the operationsBook query returns.
 */
import type { SurfaceTabPayload } from '@tapestrai/surface-sdk';
import type { OperationsBook } from './data';
import { FACILITY_TABS, HUB_TABS, TAB_INFO, type FacilityTab, type HubTab } from './tab-info';
import {
  cashRecView, cashView, certificatesView, concentrationView, covenantView, Ctx, drawsView, dueToday, eligibilityView, facilityView,
  financingView, forecastView, fundingView, investorView, paymentsView, positionsView, type Scope,
} from './view';
import { label } from './format';

export { TAB_INFO, HUB_TABS, FACILITY_TABS } from './tab-info';

const cap = <T,>(list: readonly T[], n: number) => ({ shown: list.slice(0, n), more: Math.max(0, list.length - n) });
const r0 = (v: number | null | undefined) => (v == null ? null : Math.round(v));
const r2 = (v: number | null | undefined) => (v == null ? null : Math.round(v * 100) / 100);

function tab(key: HubTab | FacilityTab, data: Record<string, unknown> | null): SurfaceTabPayload {
  const info = TAB_INFO[key];
  return { label: info.label, purpose: info.purpose, howToRead: info.howToRead, data };
}

export function hubTabData(ctx: Ctx, scope: Scope, key: HubTab): Record<string, unknown> {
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
    const v = fundingView(ctx, scope);
    const list = cap(v.rows, 60);
    return {
      inView, due7: r0(v.due7), due30: r0(v.due30), due90: r0(v.due90), committed: r0(v.committed), planned: r0(v.planned), notReady: v.notReady, undated: v.undated, stalePlans: v.stale,
      fundings: list.shown.map((r) => ({ date: r.date || null, deal: r.deal, fund: r.fund, kind: r.kind === 'NEW_DEAL' ? 'Deal funding' : 'Delayed draw', amount: r0(r.amount), cash: r0(r.cash), line: r0(r.line), call: r0(r.call), status: label(r.status), ready: r.ready, stale: r.stale, failing: r.checks.filter((c) => !c.ok).map((c) => c.note), payment: r.payment ? `${r.payment.reference || r.payment.name} ${r.payment.status.toLowerCase()}` : null })),
      moreFundings: list.more,
    };
  }
  if (key === 'forecast') {
    const v = forecastView(ctx, scope);
    return {
      inView, opening: r0(v.opening), buffer: r0(v.buffer), lowest: v.lowest ? { weekOf: v.lowest.week, closing: r0(v.lowest.closing) } : null, shortfallWeeks: v.shortfallWeeks,
      coverage: { cash: r0(v.coverage.cash), facilityAvailability: r0(v.coverage.availability), unfundedCommitments: r0(v.coverage.unfunded), ratio: r2(v.coverage.ratio), minimum: v.coverage.min },
      suggestions: v.suggestions.map((s) => ({ fund: s.fund, weekOf: s.week, shortfall: r0(s.shortfall), action: s.action, text: s.text })),
      weeks: v.weeks.map((w) => ({ weekOf: w.start, in: r0(w.in), out: r0(w.out), net: r0(w.net), closing: r0(w.closing), belowBuffer: w.belowBuffer, largest: [...w.inflows, ...w.outflows].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).slice(0, 3).map((l) => ({ what: l.label, amount: r0(l.amount) })) })),
      quarters: v.quarters.map((q) => ({ quarterEnd: q.quarterEnd, in: r0(q.in), out: r0(q.out), net: r0(q.net), closing: r0(q.closing) })),
    };
  }
  if (key === 'investors') {
    const v = investorView(ctx, scope);
    const list = cap(v.rows, 60);
    return {
      inView, called: r0(v.called), distributed: r0(v.distributed), outstanding: r0(v.outstanding), upcomingCalls: r0(v.upcomingCalls), declaredDistributions: r0(v.declared),
      pastDue: v.rows.filter((r) => r.pastDue).map((r) => ({ call: r.activity.name, fund: r.fund, date: r.activity.date, outstanding: r0(r.activity.outstanding) })),
      activity: list.shown.map((r) => ({ date: r.activity.date, what: r.activity.name, fund: r.fund, kind: label(r.activity.kind), status: label(r.activity.status), amount: r0(r.activity.amount), outstanding: r0(r.activity.outstanding) })),
      moreActivity: list.more,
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
  const v = cashRecView(ctx, scope);
  return {
    inView, openItems: v.openItems, openAmount: r0(v.openAmount), residual: r0(v.residual), fundsNotTied: v.untied, proposedPairsToReview: v.proposed,
    funds: v.rows.map((r) => ({ fund: r.fund, periodEnd: r.rec.periodEnd || null, matched: r.rec.matched, proposed: r.rec.proposed, openCashFlows: r.rec.openFlows, openBankTransactions: r.rec.openTxns, residual: r0(r.rec.residual), tied: r.rec.tied, error: r.rec.error })),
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
 * Every tab, open or not. The hub tabs describe the selected fund, account or the whole firm. The
 * facility tabs describe the selected facility; with none selected, every facility in view, by name.
 */
export function buildTabs(input: { book: OperationsBook | null; scope: Scope }): Record<string, SurfaceTabPayload> {
  const out: Record<string, SurfaceTabPayload> = {};
  if (!input.book) {
    for (const key of [...HUB_TABS, ...FACILITY_TABS]) out[key] = tab(key, null);
    return out;
  }
  const ctx = new Ctx(input.book);
  const hubScope: Scope = input.scope.kind === 'facility' ? { kind: 'fund', id: ctx.facility.get(input.scope.id)?.fundId ?? '' } : input.scope;
  for (const key of HUB_TABS) out[key] = tab(key, { asOf: ctx.asOf, ...hubTabData(ctx, hubScope, key) });
  const facilities = input.scope.kind === 'facility' ? [input.scope.id] : ctx.facilities(input.scope).map((f) => f.id);
  for (const key of FACILITY_TABS) {
    out[key] = tab(key, !facilities.length
      ? { asOf: ctx.asOf, note: 'No credit facility in view.' }
      : facilities.length === 1
        ? { asOf: ctx.asOf, ...facilityTabData(ctx, facilities[0], key) }
        : { asOf: ctx.asOf, facilities: facilities.slice(0, 6).map((id) => facilityTabData(ctx, id, key)), moreFacilities: Math.max(0, facilities.length - 6) });
  }
  out.dueToday = {
    label: 'Due today',
    purpose: 'What operations must do before today’s cut-offs and what is blocking it, for the selection in view. Shown beside every tab.',
    howToRead: 'Breach items first, then watch items, earliest first. Each names the tab where it is worked.',
    data: { asOf: ctx.asOf, inView: ctx.scopeLabel(input.scope), items: dueToday(ctx, input.scope).slice(0, 30).map((d) => ({ what: d.text, tab: TAB_INFO[d.tab as HubTab]?.label ?? d.tab, tone: d.tone, when: d.when })) },
  };
  return out;
}
