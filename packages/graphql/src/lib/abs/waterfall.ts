/**
 * A structured vehicle's priority of payments: the collateral's collections, gathered into each
 * payment period, stepped down the note stack. Pure. This is the structured-credit interpreter;
 * the fund carry waterfall (fund-accounting/waterfall.ts) is a different thing (capital, preferred
 * return, catch-up and split between owners and the carry receiver).
 *
 * Each payment date:
 *   Interest collected
 *     1. servicing and trustee fees (a shortfall is taken from principal);
 *     2. each note's interest, most senior first, classes of the same priority pro rata. A class
 *        that cannot defer (the most senior, or one marked so) takes a shortfall from principal; a
 *        deferrable class carries it and it is added to its balance (capitalized, PIK);
 *     3. if the overcollateralization test fails (collateral over the notes below the trigger),
 *        what is left pays note principal until the test passes again (turbo);
 *     4. what is left covers the period's realized losses by paying note principal;
 *     5. the rest goes to the equity (residual) class.
 *   Principal collected (scheduled, prepaid, recovered) and what steps 3 and 4 moved over
 *     6. to the notes, sequentially by priority, or pro rata by balance while the vehicle pays pro
 *        rata and the test passes;
 *     7. once every note is paid, to the equity.
 *   Then a note whose balance is more than the collateral behind it (performing balance plus
 *   defaults not yet liquidated) is written down, most junior first. At the clean-up call (collateral
 *   at or below the call percent of the original pool, when the call is taken as exercised) the
 *   collateral is sold, performing loans at par and defaults at their expected recovery, the notes
 *   are paid off in order and the rest goes to the equity.
 *
 * A vehicle with no notes sends everything after fees straight to the equity.
 */
import { addMonths, adjust, daysBetween } from '../cashflow-engine/dates';
import type { CollateralMonth, IndexAt } from './collateral';

export interface NoteClass {
  id: string;
  code: string;
  name: string;
  /** 1 is the most senior; classes with the same priority are paid pro rata. */
  priority: number;
  /** The equity, residual or preferred shares: takes what is left. */
  residual: boolean;
  fixed: boolean;
  couponPct: number | null;
  spreadBps: number | null;
  indexFloorPct: number | null;
  originalBalance: number | null;
  /** Balance at the note balance date (after that date's payment). For the equity, its notional. */
  balance: number;
  /** The last payment date the balance is after. */
  balanceDate: string | null;
  /** Interest a shortfall may defer and capitalize. */
  deferrable: boolean;
  legalFinal: string | null;
  rating: string | null;
}

export type PrincipalPay = 'SEQUENTIAL' | 'PRO_RATA';

export interface VehicleTerms {
  /** Months in a payment period: 1 monthly, 3 quarterly. */
  frequencyMonths: number;
  /** Day of the month notes are paid, the month after the collection period ends; moved to the next business day. */
  paymentDay: number;
  servicingFeeBps: number;
  trusteeFeeBps: number;
  principalPay: PrincipalPay;
  /** Collateral over the notes, percent, below which excess interest pays down the notes. Null for no test. */
  ocTriggerPct: number | null;
  /** Clean-up call: collateral at or below this percent of the original pool. Null for none. */
  cleanupCallPct: number | null;
  originalPoolBalance: number | null;
  /** Whether the projection takes the clean-up call as exercised. */
  exerciseCall: boolean;
  /** Severity the pool's defaults not yet liquidated are sold at in a call, percent. */
  poolSeverityPct: number;
}

export interface NotePeriod {
  id: string;
  begin: number;
  ratePct: number;
  /** Interest for the period plus any carried shortfall. */
  interestDue: number;
  interestPaid: number;
  /** Paid from principal collections to cover a senior shortfall. */
  interestFromPrincipal: number;
  /** Unpaid and added to the balance. */
  deferred: number;
  principal: number;
  writedown: number;
  end: number;
}

export interface PaymentPeriod {
  index: number;
  /** The payment date. */
  date: string;
  /** The collection months paid on this date. */
  collectionStart: string;
  collectionEnd: string;
  accrualDays: number;
  pool: { begin: number; interest: number; scheduled: number; prepaid: number; balloon: number; recovered: number; defaulted: number; loss: number; end: number; pendingDefaults: number; ratePct: number };
  fees: { servicing: number; trustee: number; shortfall: number };
  interestAvailable: number;
  principalAvailable: number;
  notes: NotePeriod[];
  /** Interest moved to principal: to cure the OC test, and to cover realized losses. */
  ocCure: number;
  lossCure: number;
  equity: { interest: number; principal: number; callProceeds: number; total: number };
  /** Collateral (performing plus defaults not yet liquidated) over the notes, before principal is paid, percent. */
  ocRatioPct: number | null;
  ocPass: boolean | null;
  sequential: boolean;
  called: boolean;
}

export interface WaterfallRun {
  periods: PaymentPeriod[];
  calledOn: string | null;
  notes: NoteClass[];
}

const EPS = 0.005;
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

/** The payment date for a collection period ending on a month end. */
export function paymentDateFor(collectionEnd: string, paymentDay: number): string {
  return adjust(addMonths(collectionEnd, 1, paymentDay), 'FOLLOWING');
}

/** A note's coupon for a period starting on a date, percent. */
export function noteRatePct(note: NoteClass, start: string, indexAt: IndexAt, shiftBps = 0): number {
  if (note.residual) return 0;
  if (note.fixed) return note.couponPct ?? 0;
  const index = Math.max(indexAt(start) * 100 + shiftBps / 100, note.indexFloorPct ?? -Infinity);
  return index + (note.spreadBps ?? 0) / 100;
}

/** The collateral months gathered into payment periods. */
export function groupMonths(months: CollateralMonth[], terms: Pick<VehicleTerms, 'frequencyMonths' | 'paymentDay'>): Array<{ date: string; months: CollateralMonth[] }> {
  const size = Math.max(1, Math.round(terms.frequencyMonths));
  const out: Array<{ date: string; months: CollateralMonth[] }> = [];
  for (let i = 0; i < months.length; i += size) {
    const group = months.slice(i, i + size);
    out.push({ date: paymentDateFor(group[group.length - 1].date, terms.paymentDay), months: group });
  }
  return out;
}

/** Pay `amount` across classes by weights (their balances), never more than each one's cap. Returns what each got. */
function proRata(amount: number, caps: number[]): number[] {
  const paid = caps.map(() => 0);
  let left = amount;
  for (let guard = 0; guard < 10 && left > EPS; guard += 1) {
    const open = caps.map((c, i) => c - paid[i]);
    const total = sum(open.filter((x) => x > EPS));
    if (total <= EPS) break;
    let used = 0;
    open.forEach((room, i) => {
      if (room <= EPS) return;
      const take = Math.min(room, left * (room / total));
      paid[i] += take;
      used += take;
    });
    left -= used;
  }
  return paid;
}

/** Run the collateral's months down the note stack. */
export function runNoteWaterfall(input: {
  months: CollateralMonth[];
  notes: NoteClass[];
  terms: VehicleTerms;
  indexAt: IndexAt;
  shiftBps?: number;
}): WaterfallRun {
  const { terms, indexAt } = input;
  const shift = input.shiftBps ?? 0;
  const debt = input.notes.filter((n) => !n.residual).sort((a, b) => a.priority - b.priority || a.code.localeCompare(b.code));
  const equity = input.notes.filter((n) => n.residual);
  const balance = new Map(debt.map((n) => [n.id, Math.max(0, n.balance)]));
  const carried = new Map(debt.map((n) => [n.id, 0]));
  const priorities = [...new Set(debt.map((n) => n.priority))].sort((a, b) => a - b);
  const seniorPriority = priorities[0];
  const groups = groupMonths(input.months, terms);
  const periods: PaymentPeriod[] = [];
  let cumulativeDefaulted = 0;
  let cumulativeLiquidated = 0;
  let previousDate = debt.find((n) => n.balanceDate)?.balanceDate ?? equity.find((n) => n.balanceDate)?.balanceDate ?? null;
  let calledOn: string | null = null;
  const notesOutstanding = () => sum(debt.map((n) => balance.get(n.id) ?? 0));

  for (let gi = 0; gi < groups.length; gi += 1) {
    const g = groups[gi];
    const ms = g.months;
    const start = previousDate ?? addMonths(g.date, -Math.max(1, terms.frequencyMonths));
    const accrualDays = Math.max(0, daysBetween(start, g.date));
    previousDate = g.date;
    const pool = {
      begin: ms[0].begin, interest: sum(ms.map((m) => m.interest)), scheduled: sum(ms.map((m) => m.scheduled)), prepaid: sum(ms.map((m) => m.prepaid)),
      balloon: sum(ms.map((m) => m.balloon)), recovered: sum(ms.map((m) => m.recovered)), defaulted: sum(ms.map((m) => m.defaulted)), loss: sum(ms.map((m) => m.loss)),
      end: ms[ms.length - 1].end, pendingDefaults: 0,
      ratePct: (() => { const w = sum(ms.map((m) => m.begin - m.defaulted)); return w > 0 ? sum(ms.map((m) => m.ratePct * (m.begin - m.defaulted))) / w : 0; })(),
    };
    cumulativeDefaulted += pool.defaulted;
    cumulativeLiquidated += pool.recovered + pool.loss;
    pool.pendingDefaults = Math.max(0, cumulativeDefaulted - cumulativeLiquidated);

    // Fees, on the pool's balance at the start of each collection month.
    const servicing = sum(ms.map((m) => m.begin * terms.servicingFeeBps / 10000 / 12));
    const trustee = sum(ms.map((m) => m.begin * terms.trusteeFeeBps / 10000 / 12));
    let interest = pool.interest;
    let principal = pool.scheduled + pool.prepaid + pool.recovered;
    const fees = servicing + trustee;
    const fromInterest = Math.min(interest, fees);
    interest -= fromInterest;
    const feeShortfallPaid = Math.min(principal, fees - fromInterest);
    principal -= feeShortfallPaid;
    const interestAvailable = pool.interest;
    const principalAvailable = pool.scheduled + pool.prepaid + pool.recovered;

    // Note interest, by priority.
    const rows = new Map<string, NotePeriod>();
    for (const n of debt) {
      const begin = balance.get(n.id) ?? 0;
      const ratePct = noteRatePct(n, start, indexAt, shift);
      const fraction = n.fixed ? terms.frequencyMonths / 12 : accrualDays / 360;
      const due = begin * ratePct / 100 * fraction + (carried.get(n.id) ?? 0);
      rows.set(n.id, { id: n.id, begin, ratePct, interestDue: due, interestPaid: 0, interestFromPrincipal: 0, deferred: 0, principal: 0, writedown: 0, end: begin });
    }
    for (const p of priorities) {
      const cls = debt.filter((n) => n.priority === p);
      const dues = cls.map((n) => rows.get(n.id)!.interestDue);
      const paid = proRata(Math.min(interest, sum(dues)), dues);
      cls.forEach((n, i) => { rows.get(n.id)!.interestPaid += paid[i]; });
      interest -= sum(paid);
      cls.forEach((n) => {
        const row = rows.get(n.id)!;
        let short = row.interestDue - row.interestPaid;
        if (short > EPS && (!n.deferrable || p === seniorPriority)) {
          const take = Math.min(principal, short);
          row.interestFromPrincipal += take;
          row.interestPaid += take;
          principal -= take;
          short -= take;
        }
        if (short > EPS) {
          if (n.deferrable) { row.deferred = short; carried.set(n.id, 0); balance.set(n.id, (balance.get(n.id) ?? 0) + short); }
          else carried.set(n.id, short);
        } else carried.set(n.id, 0);
      });
    }

    // Overcollateralization: collateral (performing plus defaults not yet liquidated, plus principal cash) over the notes.
    const notesBefore = notesOutstanding();
    const assets = pool.end + pool.pendingDefaults + principal;
    const ocRatioPct = notesBefore > EPS ? (assets / notesBefore) * 100 : null;
    const ocPass = terms.ocTriggerPct != null && ocRatioPct != null ? ocRatioPct >= terms.ocTriggerPct : null;
    let ocCure = 0;
    if (ocPass === false && terms.ocTriggerPct) {
      // Interest is not counted in the assets, so paying x of notes from it restores assets / (notes - x) = trigger at x = notes - assets / trigger.
      const need = Math.max(0, notesBefore - assets / (terms.ocTriggerPct / 100));
      ocCure = Math.min(interest, need);
      interest -= ocCure;
    }
    const lossCure = notesBefore - ocCure > EPS ? Math.min(interest, pool.loss) : 0;
    interest -= lossCure;
    let principalForNotes = principal + ocCure + lossCure;
    const sequential = terms.principalPay === 'SEQUENTIAL' || ocPass === false;

    // Clean-up call.
    const callLevel = terms.cleanupCallPct != null && terms.originalPoolBalance ? terms.originalPoolBalance * terms.cleanupCallPct / 100 : null;
    const called = Boolean(terms.exerciseCall && callLevel != null && pool.end > EPS && pool.end <= callLevel && !calledOn);
    let callProceeds = 0;
    if (called) {
      callProceeds = pool.end + pool.pendingDefaults * (1 - terms.poolSeverityPct / 100);
      principalForNotes += callProceeds;
      calledOn = g.date;
    }

    // Principal to the notes.
    if (sequential || called) {
      for (const p of priorities) {
        const cls = debt.filter((n) => n.priority === p);
        const caps = cls.map((n) => balance.get(n.id) ?? 0);
        const paid = proRata(Math.min(principalForNotes, sum(caps)), caps);
        cls.forEach((n, i) => { rows.get(n.id)!.principal += paid[i]; balance.set(n.id, (balance.get(n.id) ?? 0) - paid[i]); });
        principalForNotes -= sum(paid);
      }
    } else {
      const caps = debt.map((n) => balance.get(n.id) ?? 0);
      const paid = proRata(Math.min(principalForNotes, sum(caps)), caps);
      debt.forEach((n, i) => { rows.get(n.id)!.principal += paid[i]; balance.set(n.id, (balance.get(n.id) ?? 0) - paid[i]); });
      principalForNotes -= sum(paid);
    }

    // Write-down: notes above the collateral behind them, most junior first.
    if (!called) {
      let excess = notesOutstanding() - (pool.end + pool.pendingDefaults);
      for (const n of [...debt].reverse()) {
        if (excess <= EPS) break;
        const b = balance.get(n.id) ?? 0;
        const cut = Math.min(b, excess);
        if (cut > EPS) { rows.get(n.id)!.writedown += cut; balance.set(n.id, b - cut); excess -= cut; }
      }
    }
    for (const n of debt) {
      const row = rows.get(n.id)!;
      row.end = Math.max(0, balance.get(n.id) ?? 0);
      if (row.end < EPS) { row.end = 0; balance.set(n.id, 0); }
    }

    const equityInterest = Math.max(0, interest);
    const equityPrincipal = Math.max(0, principalForNotes);
    periods.push({
      index: gi + 1, date: g.date, collectionStart: ms[0].date.slice(0, 8) + '01', collectionEnd: ms[ms.length - 1].date, accrualDays,
      pool, fees: { servicing, trustee, shortfall: Math.max(0, fees - fromInterest - feeShortfallPaid) }, interestAvailable, principalAvailable,
      notes: debt.map((n) => rows.get(n.id)!), ocCure, lossCure,
      equity: { interest: equityInterest, principal: equityPrincipal - (called ? Math.min(equityPrincipal, callProceeds) : 0), callProceeds: called ? Math.min(equityPrincipal, callProceeds) : 0, total: equityInterest + equityPrincipal },
      ocRatioPct, ocPass, sequential, called,
    });
    if (called) break;
    if (pool.end <= EPS && pool.pendingDefaults <= EPS && gi < groups.length - 1 && groups.slice(gi + 1).every((x) => x.months.every((m) => m.recovered <= EPS && m.interest <= EPS))) break;
  }
  return { periods, calledOn, notes: input.notes };
}
