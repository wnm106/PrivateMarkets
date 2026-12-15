/**
 * Capital calls: for each fund that calls capital, the next call built up from everything it must
 * pay for, less the cash it can put toward it and the calls already scheduled, split across its
 * investors by commitment. Server-safe (no React): the Capital calls tab draws from it and
 * read_surface tells the assistant from the same functions (publish.ts).
 *
 * What a call pays for, from the As Of date to the date it covers through:
 * - the capital call part of each deal funding plan (DEAL_FUNDING_PLAN),
 * - the fund's management fee and fund expenses, as the cash ladder projects them from the fee terms,
 * - the subscription line: what is drawn now, draws proposed in the window and the line part of
 *   fundings paid from a subscription line, less repayments already proposed,
 * - the subscription line's interest and unused fees, as the ladder projects them.
 * An amount on a fund with no commitments of its own is called by the funds that call for it
 * (callersOf in view.ts), each its share.
 */
import type { OpsActivity, OpsCommitment, OpsFacility } from './data';
import {
  addBusinessDays, addDays, callersOf, callingFunds, cashView, commitTotal, Ctx, fundingView, isUpcomingCall, type Scope,
} from './view';
import { ancestors } from './deal-funding';

export type CallPart = 'FUNDING' | 'MANAGEMENT_FEE' | 'FUND_EXPENSES' | 'LINE_PAYDOWN' | 'LINE_COST';

export const CALL_PARTS: ReadonlyArray<{ key: CallPart; label: string; note: string }> = [
  { key: 'FUNDING', label: 'Deal fundings', note: 'The capital call part of each funding plan dated in the window.' },
  { key: 'MANAGEMENT_FEE', label: 'Management fee', note: 'The management fee for each quarter end in the window, on the fund’s fee rate and basis.' },
  { key: 'FUND_EXPENSES', label: 'Fund expenses', note: 'Fund expenses for each quarter end in the window, at the fund’s expense ratio of NAV.' },
  { key: 'LINE_PAYDOWN', label: 'Subscription line paydown', note: 'Drawn now on the subscription line, plus draws proposed and line parts of fundings in the window, less repayments proposed.' },
  { key: 'LINE_COST', label: 'Line interest and fees', note: 'Subscription line interest and unused fees projected in the window.' },
];
export const CALL_PART_LABEL: Record<CallPart, string> = Object.fromEntries(CALL_PARTS.map((p) => [p.key, p.label])) as Record<CallPart, string>;

export interface CallLine {
  part: CallPart;
  label: string;
  sub: string;
  date: string;
  /** This fund's part of the amount. */
  amount: number;
  /** The whole amount on the source record, and this fund's share of it. */
  whole: number;
  share: number;
  recordId: string | null;
  domain: string | null;
  attr: [string, string] | null;
}

export interface InvestorShare {
  commitment: OpsCommitment;
  sharePct: number;
  amount: number;
  /** Their commitment not yet called, at the fund's called share. */
  unfunded: number;
  pastDue: boolean;
}

export interface CallOptions {
  callDate?: string | null;
  coversThrough?: string | null;
  /** Parts left out of the call. */
  leaveOut?: readonly CallPart[];
  /** Put the fund's free cash toward the call. Default true. */
  netCash?: boolean;
}

export interface CallPlan {
  fundId: string;
  fund: string;
  callDate: string;
  /** Why this date: the first funding the call must pay for, the call already scheduled, or the quarter end. */
  callDateWhy: string;
  noticeDays: number | null;
  noticeDate: string | null;
  /** The notice date is before the As Of date: the call cannot be made on this date with full notice. */
  noticeLate: boolean;
  /** The first date a call noticed today could be made. */
  earliestCallDate: string | null;
  coversThrough: string;
  lines: CallLine[];
  parts: Array<{ part: CallPart; label: string; amount: number; included: boolean }>;
  gross: number;
  freeCash: number;
  cashApplied: number;
  scheduled: OpsActivity[];
  scheduledAmount: number;
  amount: number;
  commitments: number;
  called: number;
  uncalled: number;
  /** The call is more than the commitments left to call. */
  overCommitted: boolean;
  investors: InvestorShare[];
  pastDueInvestors: number;
  state: 'TO_SCHEDULE' | 'SCHEDULED' | 'NOTHING';
  gaps: string[];
  /** Funding plans whose call part this call pays, for Schedule the call to give each the call's notice date. */
  plansCovered: string[];
}

const isSubscription = (f: OpsFacility) => /SUBSCRIPTION|CAPITAL_CALL/i.test(f.type ?? '');
const sum = <T,>(rows: readonly T[], pick: (row: T) => number) => rows.reduce((total, row) => total + pick(row), 0);
const cents = (v: number) => Math.round(v * 100) / 100;
const quarterEnd = (day: string) => {
  const y = Number(day.slice(0, 4)); const m = Number(day.slice(5, 7));
  return new Date(Date.UTC(y, Math.ceil(m / 3) * 3, 0)).toISOString().slice(0, 10);
};

/** The fund's Capital Call Notice (days), or the nearest fund above it that sets one. */
export function noticeDaysOf(ctx: Ctx, fundId: string): number | null {
  for (const id of [fundId, ...ancestors(ctx, fundId)]) {
    const days = ctx.fund.get(id)?.callNoticeDays;
    if (days != null) return days;
  }
  return null;
}

/** Every amount in the window, as this fund's part of it. */
function callLines(ctx: Ctx, fundId: string, from: string, through: string): CallLine[] {
  const lines: CallLine[] = [];
  const shareOf = (sourceFund: string) => callersOf(ctx, sourceFund).find((c) => c.fundId === fundId)?.share ?? 0;
  const inWindow = (d: string) => Boolean(d) && d >= from && d <= through;
  const push = (line: Omit<CallLine, 'amount'>) => { const amount = cents(line.whole * line.share); if (Math.abs(amount) >= 0.01) lines.push({ ...line, amount }); };

  for (const row of fundingView(ctx, { kind: 'firm' }).rows) {
    if (row.kind !== 'NEW_DEAL' || row.stale || row.call <= 0 || !inWindow(row.date)) continue;
    const share = shareOf(row.fundId);
    if (share > 0) push({ part: 'FUNDING', label: row.deal, sub: `${row.fund} · close ${row.date}`, date: row.date, whole: row.call, share, recordId: row.id, domain: 'DEAL_FUNDING_PLAN', attr: ['FUNDING_CALL_AMOUNT', 'From Capital Call'] });
  }
  for (const pf of ctx.book.projection?.flows ?? []) {
    if (!inWindow(pf.date)) continue;
    if (pf.kind === 'MANAGEMENT_FEE' || pf.kind === 'FUND_EXPENSES') {
      const share = shareOf(pf.fundId);
      if (share > 0) push({ part: pf.kind, label: `${ctx.fundName(pf.fundId)}: ${pf.kind === 'MANAGEMENT_FEE' ? 'management fee' : 'fund expenses'}`, sub: `Quarter ending ${pf.date}`, date: pf.date, whole: Math.abs(pf.amount), share, recordId: pf.fundId, domain: 'FUND', attr: pf.kind === 'MANAGEMENT_FEE' ? ['FUND_MGMT_FEE_RATE_PCT', 'Management Fee Rate'] : ['FUND_EXPENSE_PCT', 'Fund Expenses'] });
      continue;
    }
    if (pf.kind === 'FACILITY_INTEREST' || pf.kind === 'FACILITY_FEE') {
      const fac = ctx.facility.get(pf.sourceId);
      if (!fac || !isSubscription(fac) || !fac.fundId) continue;
      const share = shareOf(fac.fundId);
      if (share > 0) push({ part: 'LINE_COST', label: `${fac.name}: ${pf.kind === 'FACILITY_INTEREST' ? 'interest' : 'unused fee'}`, sub: pf.date, date: pf.date, whole: Math.abs(pf.amount), share, recordId: fac.id, domain: 'CREDIT_FACILITY', attr: pf.kind === 'FACILITY_INTEREST' ? ['FACILITY_DRAWN', 'Drawn'] : ['FACILITY_UNUSED_FEE_BPS', 'Unused Fee (bps)'] });
    }
  }
  for (const fac of ctx.book.facilities.filter(isSubscription)) {
    if (!fac.fundId) continue;
    const share = shareOf(fac.fundId);
    if (share <= 0) continue;
    if (fac.drawn > 0) push({ part: 'LINE_PAYDOWN', label: `${fac.name}: drawn now`, sub: fac.lender || 'Subscription line', date: from, whole: fac.drawn, share, recordId: fac.id, domain: 'CREDIT_FACILITY', attr: ['FACILITY_DRAWN', 'Drawn'] });
    for (const m of ctx.book.facilityMoves) {
      if (m.facilityId !== fac.id || m.status === 'SETTLED' || m.status === 'CANCELLED' || !inWindow(m.date)) continue;
      if (m.kind === 'DRAW') push({ part: 'LINE_PAYDOWN', label: `${fac.name}: ${m.name}`, sub: `Draw ${m.date}`, date: m.date, whole: m.amount, share, recordId: m.id, domain: 'FACILITY_DRAW', attr: ['FACDRAW_AMOUNT', 'Amount'] });
      if (m.kind === 'REPAYMENT') push({ part: 'LINE_PAYDOWN', label: `${fac.name}: ${m.name}`, sub: `Repayment ${m.date}`, date: m.date, whole: -m.amount, share, recordId: m.id, domain: 'FACILITY_DRAW', attr: ['FACDRAW_AMOUNT', 'Amount'] });
    }
  }
  // The line part of a funding is paid from a subscription line when every line the paying fund can draw on is one.
  for (const row of fundingView(ctx, { kind: 'firm' }).rows) {
    if (row.kind !== 'NEW_DEAL' || row.stale || row.line <= 0 || !inWindow(row.date)) continue;
    const reach = new Set([...ctx.family(row.fundId), ...ancestors(ctx, row.fundId)]);
    const lines = ctx.book.facilities.filter((f) => f.fundId && reach.has(f.fundId));
    if (!lines.length || !lines.every(isSubscription)) continue;
    const share = shareOf(row.fundId);
    if (share > 0) push({ part: 'LINE_PAYDOWN', label: `${row.deal}: from the subscription line`, sub: `${row.fund} · close ${row.date}`, date: row.date, whole: row.line, share, recordId: row.id, domain: 'DEAL_FUNDING_PLAN', attr: ['FUNDING_LINE_AMOUNT', 'From Leverage Line'] });
  }
  return lines.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}

/** The next call for one fund that calls capital. */
export function callPlan(ctx: Ctx, fundId: string, options: CallOptions = {}): CallPlan {
  const asOf = ctx.asOf;
  const noticeDays = noticeDaysOf(ctx, fundId);
  const earliestCallDate = noticeDays != null ? addBusinessDays(asOf, noticeDays) : null;
  const upcoming = ctx.book.activities.filter((a) => a.fundId === fundId && isUpcomingCall(a) && a.date >= asOf).sort((a, b) => a.date.localeCompare(b.date));

  // The date: what the person chose, else the first funding the call must pay for, else the call already scheduled, else the quarter end.
  const scan = callLines(ctx, fundId, asOf, addDays(asOf, 366)).filter((l) => l.part === 'FUNDING');
  let callDate = options.callDate || '';
  let callDateWhy = 'Chosen';
  if (!callDate) {
    const firstFunding = scan.find((l) => !upcoming.some((a) => a.date <= l.date));
    if (firstFunding) { callDate = firstFunding.date; callDateWhy = `The close of ${firstFunding.label}, the first funding it pays for`; }
    else if (upcoming[0]) { callDate = upcoming[0].date; callDateWhy = `The call already scheduled (${upcoming[0].name})`; }
    else { callDate = quarterEnd(asOf); callDateWhy = 'The quarter end, when the management fee is due'; }
  }
  const coversThrough = options.coversThrough && options.coversThrough >= callDate ? options.coversThrough : quarterEnd(callDate);
  const lines = callLines(ctx, fundId, asOf, coversThrough);
  const leaveOut = new Set(options.leaveOut ?? []);
  const parts = CALL_PARTS.map((p) => ({ part: p.key, label: p.label, amount: cents(sum(lines.filter((l) => l.part === p.key), (l) => l.amount)), included: !leaveOut.has(p.key) }));
  const gross = cents(sum(parts.filter((p) => p.included), (p) => Math.max(0, p.amount)));

  // The fund's own free cash, less the cash parts of its own fundings in the window.
  const family = new Set(ctx.family(fundId));
  const cashOut = sum(fundingView(ctx, { kind: 'firm' }).rows.filter((r) => !r.stale && family.has(r.fundId) && r.date && r.date >= asOf && r.date <= coversThrough), (r) => r.cash);
  const freeCash = Math.max(0, cashView(ctx, { kind: 'fund', id: fundId }).free - cashOut);
  const cashApplied = options.netCash === false ? 0 : cents(Math.min(gross, freeCash));
  const scheduled = upcoming.filter((a) => a.date <= coversThrough);
  const scheduledAmount = cents(sum(scheduled, (a) => a.amount));
  const amount = cents(Math.max(0, gross - cashApplied - scheduledAmount));

  const commitments = commitTotal(ctx, fundId);
  const called = sum(ctx.book.activities.filter((a) => a.fundId === fundId && a.kind === 'CAPITAL_CALL' && a.status === 'FUNDED'), (a) => a.amount);
  const uncalled = Math.max(0, commitments - called);
  const records = (ctx.book.commitments ?? []).filter((c) => c.fundId === fundId && c.amount > 0);
  const recordTotal = sum(records, (c) => c.amount);
  const investors: InvestorShare[] = records.map((c) => ({
    commitment: c,
    sharePct: recordTotal ? (c.amount / recordTotal) * 100 : 0,
    amount: recordTotal ? cents((amount * c.amount) / recordTotal) : 0,
    unfunded: commitments ? cents((c.amount * uncalled) / commitments) : 0,
    pastDue: c.pastDue > 0 || /PAST_DUE|DEFAULT/i.test(c.status),
  })).sort((a, b) => b.commitment.amount - a.commitment.amount || a.commitment.investor.localeCompare(b.commitment.investor));

  const noticeDate = noticeDays != null ? addBusinessDays(callDate, -noticeDays) : null;
  const gaps: string[] = [];
  if (noticeDays == null) gaps.push('No Capital Call Notice (days) on the fund or above it, so there is no notice date.');
  if (!records.length) gaps.push('No investor commitments recorded, so the call is not split by investor.');
  const undated = fundingView(ctx, { kind: 'firm' }).rows.filter((r) => r.kind === 'NEW_DEAL' && !r.stale && r.call > 0 && !r.date && callersOf(ctx, r.fundId).some((c) => c.fundId === fundId));
  if (undated.length) gaps.push(`${undated.length} funding${undated.length === 1 ? '' : 's'} with a call part and no close date are left out.`);
  const plansCovered = [...new Set(lines.filter((l) => l.part === 'FUNDING' && l.recordId).map((l) => l.recordId as string))]
    .filter((id) => !(ctx.book.fundings.find((x) => x.id === id)?.callNotice));

  return {
    fundId, fund: ctx.fundName(fundId), callDate, callDateWhy, noticeDays, noticeDate,
    noticeLate: Boolean(noticeDate && noticeDate < asOf), earliestCallDate,
    coversThrough, lines, parts, gross, freeCash, cashApplied, scheduled, scheduledAmount, amount,
    commitments, called, uncalled, overCommitted: amount > uncalled + 0.5,
    investors, pastDueInvestors: investors.filter((i) => i.pastDue).length,
    state: amount > 0.5 ? 'TO_SCHEDULE' : scheduledAmount > 0 ? 'SCHEDULED' : 'NOTHING',
    gaps, plansCovered,
  };
}

export interface CallsDesk {
  plans: CallPlan[];
  toCall: number;
  toSchedule: number;
  /** Calls to schedule whose notice date is within five business days, or has passed. */
  noticeSoon: number;
  scheduledAmount: number;
  outstanding: number;
  pastDueInvestors: number;
}

/** The funds in view that call capital, each with its next call. */
export function callsDesk(ctx: Ctx, scope: Scope): CallsDesk {
  const inView = ctx.funds(scope);
  const callers = callingFunds(ctx).filter((id) => inView.has(id) || (scope.kind === 'fund' && callersOf(ctx, scope.id).some((c) => c.fundId === id)));
  const plans = callers.map((id) => callPlan(ctx, id)).sort((a, b) => (a.state === 'TO_SCHEDULE' ? 0 : 1) - (b.state === 'TO_SCHEDULE' ? 0 : 1) || a.callDate.localeCompare(b.callDate) || a.fund.localeCompare(b.fund));
  const soon = addBusinessDays(ctx.asOf, 5);
  const due = plans.filter((p) => p.state === 'TO_SCHEDULE');
  return {
    plans,
    toCall: cents(sum(due, (p) => p.amount)),
    toSchedule: due.length,
    noticeSoon: due.filter((p) => p.noticeDate && p.noticeDate <= soon).length,
    scheduledAmount: cents(sum(plans, (p) => p.scheduledAmount)),
    outstanding: sum(ctx.book.activities.filter((a) => callers.includes(a.fundId) && a.kind === 'CAPITAL_CALL' && a.status === 'FUNDED'), (a) => a.outstanding ?? 0),
    pastDueInvestors: sum(plans, (p) => p.pastDueInvestors),
  };
}
