/**
 * What the ABS surface's projection tabs tell the assistant (docs/SURFACE_TABS.md), built from the
 * same absStructure run the tabs draw. No React: read_surface builds the same tabs on the server.
 */
import type { SurfacePaneSummary } from '@tapestrai/surface-sdk';
import type { AbsStructure, FlowRow } from './abs';

type Info = { label: string; purpose: string; howToRead: string };

export const ABS_TAB_INFO = {
  overview: {
    label: 'Overview',
    purpose: 'The class at a glance: our holding and share of the class, the next payment to us and what is projected to maturity, the class\'s rate, factor, credit enhancement, average life and yield at the mark, and the vehicle and its collateral behind it.',
    howToRead: 'Amounts in the vehicle\'s currency. sharePct is par held across every fund over the class\'s current balance; each projected payment to the class is shared the same way. Rates and yields are percent; creditEnhancementPct is the pool less this class and every class senior to it, over the pool. walYears counts from the As Of date. Everything projected is one run of the collateral at the assumptions shown (inputs), an estimate, not a contractual schedule. irr is a decimal from cash flows already received.',
  },
  collateral: {
    label: 'Collateral',
    purpose: 'What the vehicle holds and how it is projected to pay: each pool line (a stratified group of residential or commercial mortgages) with its balance, rate, term, interest-only and lockout months, balloon, LTV, FICO or DSCR and delinquency, the prepayment, default and severity assumptions it runs at and where each comes from, and the pool\'s collections year by year.',
    howToRead: 'Each line is projected monthly from its balance date: defaults = performing balance x the CDR as a monthly rate; interest = performing balance x rate / 12; scheduled principal is a level payment after interest-only months, with the rest at maturity as a balloon; prepaid = what is left x the CPR as a monthly rate, none in lockout; recovery (1 - severity) and loss come in the recovery lag after a default. assumptionFrom says PAGE (typed on the tab for this run), LINE (on the pool line), VEHICLE (the vehicle\'s base) or DEFAULT (residential 10 CPR, 1 CDR, 30% severity, 12 months; commercial 5 CPR after lockout, 1.5 CDR, 35%, 18 months). lossPct is the projected life loss over the current balance. byYear sums the months of each calendar year.',
  },
  structure: {
    label: 'Structure',
    purpose: 'How the vehicle pays: the capital stack from the most senior note to the equity, each class\'s rate, balance, factor, credit enhancement, next payment, average life, last payment, write-down and yield at the mark, the payment rules (frequency, fees, sequential or pro rata, OC trigger, clean-up call) and every payment date stepped down the waterfall.',
    howToRead: 'Each payment date: interest collected pays fees, then each class\'s interest by priority (a deferrable class capitalizes a shortfall; a senior one takes it from principal), then, if the OC test fails, pays down the senior notes; then covers the period\'s realized losses; the rest goes to the equity. Principal collected (and what the OC and loss cures moved) pays the notes sequentially, or pro rata while the vehicle pays pro rata and the test passes, then the equity. A class is written down where the notes stand above the collateral behind them. ocRatioPct is collateral (performing plus defaults not yet liquidated plus principal collected) over the notes before principal. periods lists the first payment dates after the As Of date; each class figure is its interest plus principal.',
  },
  cashflows: {
    label: 'Cashflows',
    purpose: 'What we are projected to receive from this class: the next payment date with our interest and principal, every payment to maturity, and each fund\'s position\'s share of the class and of each payment.',
    howToRead: 'Our payments are the class\'s projected payments times our share (par held over the class balance); a position\'s are times its own share. balance is our par after the payment. Scenario positions are listed with their share and left out of totals. Projected, not received: Performance has what has been received.',
  },
} satisfies Record<string, Info>;

const usd = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n));
const r = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const flow = (f: FlowRow | null) => (f ? { date: f.date, interest: usd(f.interest), principal: usd(f.principal), total: usd(f.total), balanceAfter: usd(f.balance), ratePct: r(f.ratePct, 4) } : null);

/** Data for one ABS projection tab, from the run the tab draws. Null when the run has not come back. */
export function absTabData(key: 'overview' | 'collateral' | 'structure' | 'cashflows', a: AbsStructure | null): Record<string, unknown> | null {
  if (!a) return null;
  if (!a.ok) return { ran: false, reason: a.reason };
  const flags = a.flags.filter((f) => f.area === key || (key === 'overview' && f.severity === 'HIGH')).map((f) => ({ severity: f.severity, text: f.text }));
  const n = a.thisNote;
  const inputs = { ...a.inputs, sofrNowPct: r(a.index.nowPct, 3), sofrFrom: a.index.from };
  switch (key) {
    case 'overview':
      return {
        flags, inputs,
        holding: { parHeld: usd(a.held.par), sharePct: r(a.held.sharePct, 4), fairValue: usd(a.held.fairValue), nextPayment: flow(a.held.nextPayment), projectedTotal: usd(a.held.totals.total), projectedInterest: usd(a.held.totals.interest), projectedPrincipal: usd(a.held.totals.principal) },
        class: n ? { name: n.name, residual: n.residual, rate: n.rateLabel, ratePctNow: r(n.ratePctNow, 4), rating: n.rating, balance: usd(n.balance), factor: r(n.factor, 4), creditEnhancementPct: r(n.creditEnhancementPct), walYears: r(n.walYears), lastPayment: n.finalDate, legalFinal: n.legalFinal, price: n.price, yieldAtMarkPct: r(n.yieldAtMarkPct) } : null,
        vehicle: a.vehicle ? { name: a.vehicle.name, type: a.vehicle.kind, collateral: a.vehicle.collateralTypes, closingDate: a.vehicle.closingDate, classes: a.notes.length } : null,
        pool: { balance: usd(a.pool.balance), factor: r(a.pool.factor, 4), projectedLossPct: r(a.pool.projected.lossPct) },
        assumptions: a.assumptions,
      };
    case 'collateral': {
      const years = [...new Set(a.months.map((m) => m.date.slice(0, 4)))];
      return {
        flags, inputs,
        pool: {
          balance: usd(a.pool.balance), originalBalance: usd(a.pool.originalBalance), factor: r(a.pool.factor, 4), balanceDate: a.pool.balanceDate, waRatePct: r(a.pool.waRatePct, 3),
          waRemainingTermMonths: r(a.pool.waRemainingTermMonths, 0), loans: a.pool.loanCount, waLtvPct: r(a.pool.waLtvPct, 1), waFico: r(a.pool.waFico, 0), waDscr: r(a.pool.waDscr),
          delinquent60Pct: r(a.pool.delinquent60Pct), projected: { interest: usd(a.pool.projected.interest), principal: usd(a.pool.projected.principal), defaulted: usd(a.pool.projected.defaulted), loss: usd(a.pool.projected.loss), lossPct: r(a.pool.projected.lossPct), walYears: r(a.pool.projected.walYears) },
        },
        lines: a.lines.map((l) => ({
          name: l.name, type: l.typeLabel, propertyType: l.propertyType, balance: usd(l.balance), sharePct: r(l.sharePct, 1), rate: l.rateLabel, ratePctNow: r(l.ratePctNow, 3),
          remainingTermMonths: l.remainingTermMonths, amortTermMonths: l.amortTermMonths, ioMonthsRemaining: l.ioMonthsRemaining, lockoutMonthsRemaining: l.lockoutMonthsRemaining,
          balloonPct: r(l.balloonPct, 1), loans: l.loanCount, ltvPct: l.ltvPct, fico: l.fico, dscr: l.dscr, delinquent60Pct: l.delinquent60Pct,
          cprPct: l.assumptions.cprPct, cdrPct: l.assumptions.cdrPct, severityPct: l.assumptions.severityPct, recoveryLagMonths: l.assumptions.recoveryLagMonths, assumptionFrom: l.assumptions.from,
          projectedLossPct: r(l.projected.lossPct), walYears: r(l.projected.walYears),
        })),
        byYear: years.slice(0, 40).map((y) => {
          const ms = a.months.filter((m) => m.date.startsWith(y));
          const s = (k: 'interest' | 'scheduled' | 'prepaid' | 'defaulted' | 'recovered' | 'loss') => usd(ms.reduce((t, m) => t + m[k], 0));
          return { year: y, interest: s('interest'), scheduled: s('scheduled'), prepaid: s('prepaid'), defaulted: s('defaulted'), recovered: s('recovered'), loss: s('loss'), endBalance: usd(ms[ms.length - 1]?.end) };
        }),
      };
    }
    case 'structure': {
      const future = a.periods.filter((p) => p.date > a.asOfDate);
      const v = a.vehicle;
      return {
        flags, inputs,
        rules: v ? { frequencyMonths: v.frequencyMonths, paymentDay: v.paymentDay, principalPay: v.principalPay, servicingFeeBps: v.servicingFeeBps, trusteeFeeBps: v.trusteeFeeBps, ocTriggerPct: v.ocTriggerPct, cleanupCallPct: v.cleanupCallPct, calledOn: a.calledOn, defaultsUsed: Object.entries(v.termsFrom).filter(([, x]) => x === 'DEFAULT').map(([k]) => k) } : null,
        classes: a.notes.map((x) => ({
          name: x.name, thisSecurity: x.isThis, priority: x.residual ? 'residual' : x.priority, rating: x.rating, rate: x.rateLabel, ratePctNow: r(x.ratePctNow, 4), deferrable: x.deferrable,
          originalBalance: usd(x.originalBalance), balance: usd(x.balance), factor: r(x.factor, 4), creditEnhancementPct: r(x.creditEnhancementPct), stackPct: r(x.stackPct, 1),
          nextPayment: flow(x.nextPayment), projectedInterest: usd(x.totals.interest), projectedPrincipal: usd(x.totals.principal), writtenDown: usd(x.totals.writedown), deferred: usd(x.totals.deferred),
          walYears: r(x.walYears), lastPayment: x.finalDate, legalFinal: x.legalFinal, price: x.price, yieldAtMarkPct: r(x.yieldAtMarkPct),
        })),
        equity: { name: a.equity.name, projectedTotal: usd(a.equity.total), nextPayment: usd(a.equity.nextPayment) },
        periods: future.slice(0, 36).map((p) => ({
          date: p.date, collected: usd(p.interestAvailable + p.principalAvailable), interestCollected: usd(p.interestAvailable), principalCollected: usd(p.principalAvailable),
          fees: usd(p.fees.servicing + p.fees.trustee), byClass: Object.fromEntries(p.notes.map((x) => [a.notes.find((y) => y.id === x.id)?.name ?? x.id, usd(x.interestPaid + x.principal)])),
          equity: usd(p.equity.total), ocRatioPct: r(p.ocRatioPct, 1), ocPass: p.ocPass, sequential: p.sequential, called: p.called,
        })),
        periodsProjected: future.length,
      };
    }
    case 'cashflows':
      return {
        flags, inputs, sharePct: r(a.held.sharePct, 4), parHeld: usd(a.held.par),
        nextPayment: flow(a.held.nextPayment), classNextPayment: flow(n?.nextPayment ?? null),
        totals: { interest: usd(a.held.totals.interest), principal: usd(a.held.totals.principal), total: usd(a.held.totals.total), writtenDown: usd(a.held.totals.writedown), payments: a.held.flows.length },
        payments: a.held.flows.slice(0, 60).map(flow),
        byFund: a.held.positions.map((p) => ({ fund: p.fundName, position: p.positionName, par: usd(p.par), sharePct: r(p.sharePct, 4), scenario: p.hypothetical, nextPayment: flow(p.nextPayment), projectedInterest: usd(p.totals.interest), projectedPrincipal: usd(p.totals.principal), fairValue: usd(p.fairValue) })),
      };
  }
}

/** What the Outlook pane shows for a class of an asset-backed vehicle, by tab. */
export const ABS_PANE: SurfacePaneSummary = {
  overview: [
    { label: 'Next payment to us', path: 'holding.nextPayment.total', format: 'amount' },
    { label: 'Next payment date', path: 'holding.nextPayment.date', format: 'date' },
    { label: 'Par held', path: 'holding.parHeld', format: 'amount' },
    { label: 'Share of the class', path: 'holding.sharePct', format: 'percent' },
    { label: 'Rate', path: 'class.rate' },
    { label: 'Average life', path: 'class.walYears', format: 'number' },
    { label: 'Yield at the mark', path: 'class.yieldAtMarkPct', format: 'percent' },
    { label: 'Vehicle', path: 'vehicle.name' },
  ],
  cashflows: [
    { label: 'Next payment', path: 'nextPayment.total', format: 'amount' },
    { label: 'Interest', path: 'nextPayment.interest', format: 'amount' },
    { label: 'Principal', path: 'nextPayment.principal', format: 'amount' },
    { label: 'Projected to maturity', path: 'totals.total', format: 'amount' },
  ],
  structure: [
    { label: 'Classes', value: (data) => (Array.isArray(data.classes) ? data.classes.length : null), format: 'number' },
    { label: 'Principal paid', path: 'rules.principalPay', format: 'label' },
    { label: 'OC trigger', path: 'rules.ocTriggerPct', format: 'percent' },
  ],
  collateral: [
    { label: 'Pool balance', path: 'pool.balance', format: 'amount' },
    { label: 'Pool factor', path: 'pool.factor', format: 'number' },
    { label: 'WA rate', path: 'pool.waRatePct', format: 'percent' },
    { label: 'Projected life loss', path: 'pool.projected.lossPct', format: 'percent' },
  ],
};
