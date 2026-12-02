/**
 * Every figure the Operations hub shows, worked out from the operations book. Server-safe (no
 * React): the page draws from these and read_surface tells the assistant from the same
 * functions (lib/publish.ts), so the screen and the assistant never disagree.
 *
 * Facility tests are the compliance engine's stored results. This module only arranges them:
 * the borrowing base is the engine's net eligible collateral times its weighted advance rate
 * (the same reading the deal's Borrowing base tab makes), and eligibility is the set of loans the
 * engine counted. Nothing here decides whether a loan is eligible or what its rate should be.
 */
import type {
  OperationsBook, OpsAccount, OpsActivity, OpsCashRec, OpsCertificate, OpsFacility, OpsFacilityMove, OpsFund, OpsPayment, OpsPosition, OpsTest, OpsTransfer,
} from './data';

// ---------- dates ----------

const DAY = 86400000;
const toTime = (day: string) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
export const addDays = (day: string, n: number) => new Date(toTime(day) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((toTime(to) - toTime(from)) / DAY);
const weekday = (day: string) => new Date(toTime(day)).getUTCDay();
/** The Monday on or before a day. */
export const weekStart = (day: string) => addDays(day, -((weekday(day) + 6) % 7));
export function addBusinessDays(day: string, n: number): string {
  let d = day;
  let left = Math.abs(n);
  const step = n < 0 ? -1 : 1;
  while (left > 0) { d = addDays(d, step); if (weekday(d) !== 0 && weekday(d) !== 6) left -= 1; }
  return d;
}
const quarterEndOf = (day: string) => {
  const y = Number(day.slice(0, 4)); const m = Number(day.slice(5, 7));
  const qm = Math.ceil(m / 3) * 3;
  return new Date(Date.UTC(y, qm, 0)).toISOString().slice(0, 10);
};

export const WEEKS = 13;
const sum = <T,>(rows: readonly T[], pick: (row: T) => number | null | undefined) => rows.reduce((total, row) => total + (pick(row) ?? 0), 0);

// ---------- scope: what the tree has selected ----------

export type Scope =
  | { kind: 'firm' }
  | { kind: 'fund'; id: string }
  | { kind: 'account'; id: string }
  | { kind: 'facility'; id: string };

export function parseScope(book: OperationsBook, item: string | null): Scope {
  const [kind, id] = (item || '').split(':');
  if (kind === 'fund' && book.funds.some((f) => f.id === id)) return { kind, id };
  if (kind === 'account' && book.accounts.some((a) => a.id === id)) return { kind, id };
  if (kind === 'facility' && book.facilities.some((f) => f.id === id)) return { kind, id };
  return { kind: 'firm' };
}

export const scopeKey = (scope: Scope) => (scope.kind === 'firm' ? null : `${scope.kind}:${scope.id}`);

export class Ctx {
  readonly fund: Map<string, OpsFund>;
  readonly account: Map<string, OpsAccount>;
  readonly facility: Map<string, OpsFacility>;
  readonly position: Map<string, OpsPosition>;
  readonly childFunds: Map<string, OpsFund[]>;
  constructor(readonly book: OperationsBook) {
    this.fund = new Map(book.funds.map((f) => [f.id, f]));
    this.account = new Map(book.accounts.map((a) => [a.id, a]));
    this.facility = new Map(book.facilities.map((f) => [f.id, f]));
    this.position = new Map(book.positions.map((p) => [p.id, p]));
    this.childFunds = new Map();
    for (const f of book.funds) {
      if (!f.parentId || !this.fund.has(f.parentId)) continue;
      const list = this.childFunds.get(f.parentId) ?? [];
      list.push(f);
      this.childFunds.set(f.parentId, list);
    }
  }
  get asOf() { return this.book.asOfDate; }
  fundName(id: string | null | undefined) { return (id && this.fund.get(id)?.name) || '—'; }
  /** A fund and every vehicle under it. */
  family(id: string): string[] {
    const out = [id];
    for (const child of this.childFunds.get(id) ?? []) out.push(...this.family(child.id));
    return out;
  }
  /** The funds whose records the scope covers. */
  funds(scope: Scope): Set<string> {
    if (scope.kind === 'firm') return new Set(this.book.funds.map((f) => f.id));
    if (scope.kind === 'fund') return new Set(this.family(scope.id));
    if (scope.kind === 'account') return new Set([this.account.get(scope.id)?.fundId ?? '']);
    return new Set([this.facility.get(scope.id)?.fundId ?? '']);
  }
  accounts(scope: Scope): OpsAccount[] {
    if (scope.kind === 'account') return this.book.accounts.filter((a) => a.id === scope.id);
    if (scope.kind === 'facility') return this.book.accounts.filter((a) => a.facilityId === scope.id);
    const funds = this.funds(scope);
    return this.book.accounts.filter((a) => funds.has(a.fundId));
  }
  facilities(scope: Scope): OpsFacility[] {
    if (scope.kind === 'facility') return this.book.facilities.filter((f) => f.id === scope.id);
    const funds = this.funds(scope);
    return this.book.facilities.filter((f) => f.fundId && funds.has(f.fundId));
  }
  scopeLabel(scope: Scope): string {
    if (scope.kind === 'firm') return 'All funds';
    if (scope.kind === 'fund') return this.fundName(scope.id);
    if (scope.kind === 'account') return this.account.get(scope.id)?.name ?? 'Bank account';
    return this.facility.get(scope.id)?.name ?? 'Credit facility';
  }
}

// ---------- the tree ----------

export interface TreeNode {
  key: string | null;
  kind: 'firm' | 'fund' | 'account' | 'facility';
  label: string;
  sub: string;
  children: TreeNode[];
  /** A facility test in breach, a failed payment, a fund short of its buffer. */
  alert: 'breach' | 'watch' | null;
}

export function buildTree(ctx: Ctx): TreeNode {
  const tests = facilityTestCounts(ctx);
  const node = (f: OpsFund): TreeNode => {
    const vehicles = (ctx.childFunds.get(f.id) ?? []).slice().sort((a, b) => a.name.localeCompare(b.name));
    const accounts = ctx.book.accounts.filter((a) => a.fundId === f.id).sort((a, b) => a.name.localeCompare(b.name));
    const facilities = ctx.book.facilities.filter((x) => x.fundId === f.id);
    return {
      key: `fund:${f.id}`, kind: 'fund', label: f.name,
      sub: [vehicles.length ? `${vehicles.length} vehicle${vehicles.length === 1 ? '' : 's'}` : '', accounts.length ? `${accounts.length} account${accounts.length === 1 ? '' : 's'}` : '', facilities.length ? `${facilities.length} facilit${facilities.length === 1 ? 'y' : 'ies'}` : ''].filter(Boolean).join(' · '),
      alert: null,
      children: [
        ...vehicles.map(node),
        ...facilities.map((x): TreeNode => {
          const t = tests.get(x.id);
          return { key: `facility:${x.id}`, kind: 'facility', label: x.name, sub: label(x.type), children: [], alert: t?.breach ? 'breach' : t?.watch ? 'watch' : null };
        }),
        ...accounts.map((a): TreeNode => ({ key: `account:${a.id}`, kind: 'account', label: a.name, sub: [a.bank, a.number ? `…${a.number}` : ''].filter(Boolean).join(' '), children: [], alert: null })),
      ],
    };
  };
  const tops = ctx.book.funds.filter((f) => !f.parentId || !ctx.fund.has(f.parentId));
  return { key: null, kind: 'firm', label: 'All funds', sub: `${ctx.book.funds.length} funds`, alert: null, children: tops.map(node) };
}

const label = (code: string | null) => ({ SUBSCRIPTION: 'Subscription line', ASSET_BASED: 'Asset-based leverage', NAV: 'NAV facility' } as Record<string, string>)[code ?? ''] ?? 'Credit facility';

// ---------- Cash ----------

export interface CashRow { account: OpsAccount; fund: string; facility: string | null; stale: boolean }
export interface CashView {
  rows: CashRow[];
  ledger: number; available: number; restricted: number; unrestricted: number; buffer: number; free: number;
  byCurrency: Array<{ currency: string; ledger: number; available: number }>;
  stale: number; missing: number;
  /** Cash a fund records (FUND_CASH_BALANCE) against what its bank accounts hold, where they differ. */
  recordedGaps: Array<{ fund: string; fundId: string; recorded: number; bank: number }>;
}

/** The business day before the As Of date: a balance struck before it is stale. */
export const staleBefore = (asOf: string) => addBusinessDays(asOf, -1);

export function cashView(ctx: Ctx, scope: Scope): CashView {
  const accounts = ctx.accounts(scope);
  const cutoff = staleBefore(ctx.asOf);
  const rows = accounts.map((account) => ({
    account,
    fund: ctx.fundName(account.fundId),
    facility: account.facilityId ? ctx.facility.get(account.facilityId)?.name ?? null : null,
    stale: !account.balanceDate || account.balanceDate < cutoff,
  })).sort((a, b) => a.fund.localeCompare(b.fund) || a.account.name.localeCompare(b.account.name));
  const avail = (a: OpsAccount) => a.available ?? a.ledger ?? 0;
  const restricted = sum(accounts.filter((a) => a.restricted), avail);
  const unrestricted = sum(accounts.filter((a) => !a.restricted), avail);
  const buffer = scope.kind === 'firm' || scope.kind === 'fund' ? sum([...ctx.funds(scope)].map((id) => ctx.fund.get(id)), (f) => f?.cashBuffer) : 0;
  const currencies = new Map<string, { ledger: number; available: number }>();
  for (const a of accounts) {
    const c = currencies.get(a.currency) ?? { ledger: 0, available: 0 };
    c.ledger += a.ledger ?? 0; c.available += avail(a);
    currencies.set(a.currency, c);
  }
  const recordedGaps: CashView['recordedGaps'] = [];
  if (scope.kind !== 'account' && scope.kind !== 'facility') {
    for (const id of ctx.funds(scope)) {
      const f = ctx.fund.get(id);
      const mine = ctx.book.accounts.filter((a) => a.fundId === id && !a.restricted);
      if (!f || f.recordedCash == null || !mine.length) continue;
      const bank = sum(mine, avail);
      if (Math.abs(bank - f.recordedCash) > 1) recordedGaps.push({ fund: f.name, fundId: id, recorded: f.recordedCash, bank });
    }
  }
  return {
    rows,
    ledger: sum(accounts, (a) => a.ledger), available: sum(accounts, avail), restricted, unrestricted, buffer,
    free: unrestricted - buffer,
    byCurrency: [...currencies.entries()].map(([currency, c]) => ({ currency, ...c })),
    stale: rows.filter((r) => r.stale && r.account.balanceDate).length,
    missing: rows.filter((r) => !r.account.balanceDate).length,
    recordedGaps,
  };
}

// ---------- Positions ----------

export interface PositionRow { position: OpsPosition; fund: string; facility: string | null }
export interface PositionsView {
  rows: PositionRow[];
  count: number; par: number; marketValue: number; unfunded: number; pledgedCount: number; pledgedValue: number;
  nonAccrual: number; nonAccrualValue: number; revaluations: number;
  traded: { count: number; amount: number };
  byFund: Array<{ fundId: string; fund: string; count: number; par: number; marketValue: number; unfunded: number; pledgedValue: number }>;
}

export function positionsView(ctx: Ctx, scope: Scope): PositionsView {
  const funds = ctx.funds(scope);
  const inScope = ctx.book.positions.filter((p) => (scope.kind === 'facility' ? p.facilityId === scope.id : funds.has(p.fundId)));
  const rows = inScope.map((position) => ({ position, fund: ctx.fundName(position.fundId), facility: position.facilityId ? ctx.facility.get(position.facilityId)?.name ?? null : null }))
    .sort((a, b) => (b.position.marketValue ?? 0) - (a.position.marketValue ?? 0));
  const pledged = inScope.filter((p) => p.facilityId);
  // Traded, not yet booked: a deal funding the books have not taken (FUNDING_STATUS ISSUED).
  const traded = ctx.book.fundings.filter((x) => x.status === 'ISSUED' && funds.has(x.fundId));
  const byFund = new Map<string, PositionsView['byFund'][number]>();
  for (const p of inScope) {
    const row = byFund.get(p.fundId) ?? { fundId: p.fundId, fund: ctx.fundName(p.fundId), count: 0, par: 0, marketValue: 0, unfunded: 0, pledgedValue: 0 };
    row.count += 1; row.par += p.par ?? 0; row.marketValue += p.marketValue ?? 0; row.unfunded += p.unfunded ?? 0;
    if (p.facilityId) row.pledgedValue += p.assignedValue ?? 0;
    byFund.set(p.fundId, row);
  }
  return {
    rows,
    count: inScope.length, par: sum(inScope, (p) => p.par), marketValue: sum(inScope, (p) => p.marketValue), unfunded: sum(inScope, (p) => p.unfunded),
    pledgedCount: pledged.length, pledgedValue: sum(pledged, (p) => p.assignedValue),
    nonAccrual: inScope.filter((p) => p.nonAccrual).length, nonAccrualValue: sum(inScope.filter((p) => p.nonAccrual), (p) => p.marketValue),
    revaluations: inScope.filter((p) => p.revaluation).length,
    traded: { count: traded.length, amount: sum(traded, (x) => x.cash + x.line + x.call) },
    byFund: [...byFund.values()].sort((a, b) => b.marketValue - a.marketValue),
  };
}

// ---------- Funding ----------

export interface Check { label: string; ok: boolean; note: string }
export interface FundingRow {
  id: string; kind: 'NEW_DEAL' | 'DELAYED_DRAW'; date: string; deal: string; dealId: string | null; fundId: string; fund: string;
  amount: number; cash: number; line: number; call: number; status: string; checks: Check[]; ready: boolean;
  payment: OpsPayment | null; share: number | null;
  /** The close date passed more than STALE_DAYS ago and the plan is not funded: a record to tidy, not a funding to make. */
  stale: boolean;
}
export interface FundingView {
  rows: FundingRow[];
  due7: number; due30: number; due90: number; committed: number; planned: number; notReady: number; undated: number;
  stale: number;
}

/** A funding plan whose close date passed this many days ago and is still not funded is stale. */
export const STALE_DAYS = 14;
/** Plans that will not fund: dropped before they were committed, or busted after. */
const ENDED = new Set(['FUNDED', 'WITHDRAWN', 'CANCELLED']);

const LIVE_PAYMENT = (p: OpsPayment) => p.status !== 'FAILED' && p.status !== 'RETURNED' && p.status !== 'CANCELLED';

export function fundingView(ctx: Ctx, scope: Scope): FundingView {
  const funds = ctx.funds(scope);
  const asOf = ctx.asOf;
  const paymentFor = new Map<string, OpsPayment>();
  for (const p of ctx.book.payments) if (p.source && LIVE_PAYMENT(p)) paymentFor.set(p.source.id, p);
  const rows: FundingRow[] = [];
  for (const x of ctx.book.fundings) {
    if (ENDED.has(x.status) || !funds.has(x.fundId)) continue;
    rows.push({
      id: x.id, kind: 'NEW_DEAL', date: x.closeDate, deal: x.dealName, dealId: x.dealId, fundId: x.fundId, fund: ctx.fundName(x.fundId),
      amount: x.cash + x.line + x.call, cash: x.cash, line: x.line, call: x.call, status: x.status, checks: [], ready: false,
      payment: paymentFor.get(x.id) ?? null, share: null, stale: Boolean(x.closeDate) && x.closeDate < addDays(asOf, -STALE_DAYS),
    });
  }
  for (const d of ctx.book.draws) {
    if (d.status !== 'PROJECTED' || (d.date && d.date < asOf)) continue;
    for (const s of d.shares) {
      if (!funds.has(s.fundId)) continue;
      const amount = d.amount * s.share;
      rows.push({
        id: `${d.id}|${s.fundId}`, kind: 'DELAYED_DRAW', date: d.date, deal: d.dealName, dealId: d.dealId, fundId: s.fundId, fund: ctx.fundName(s.fundId),
        amount, cash: amount, line: 0, call: 0, status: d.status, checks: [], ready: false, payment: paymentFor.get(d.id) ?? null, share: s.share, stale: false,
      });
    }
  }
  // Live fundings in date order; stale plans after them.
  rows.sort((a, b) => Number(a.stale) - Number(b.stale) || (a.date || '9999').localeCompare(b.date || '9999') || a.deal.localeCompare(b.deal));

  // Cash each fund can use, spent in date order. A stale plan spends nothing.
  const left = new Map<string, number>();
  for (const id of funds) left.set(id, cashView(ctx, { kind: 'fund', id }).free);
  const soon = addBusinessDays(asOf, 2);
  for (const row of rows) {
    if (row.stale) {
      row.checks = [{ label: 'Close date', ok: false, note: `The close date ${row.date} passed and the plan is not funded. Mark it funded, or withdrawn if it will not close.` }];
      row.ready = false;
      continue;
    }
    const checks: Check[] = [];
    if (row.kind === 'NEW_DEAL') checks.push({ label: 'Approved', ok: row.status === 'APPROVED' || row.status === 'ISSUED', note: row.status === 'DRAFT' ? 'The funding plan is still a draft.' : 'The funding plan is approved.' });
    const free = left.get(row.fundId) ?? 0;
    const covered = row.cash <= free + 0.5;
    checks.push({ label: 'Cash covers', ok: covered, note: covered ? `Free cash covers the cash part after earlier fundings.` : `Free cash left after earlier fundings is short by ${Math.round(row.cash - free).toLocaleString('en-US')}.` });
    left.set(row.fundId, free - row.cash);
    if (row.line > 0) {
      const plan = ctx.book.fundings.find((x) => x.id === row.id);
      checks.push({ label: 'Line notice', ok: Boolean(plan?.lineNotice), note: plan?.lineNotice ? `Draw notice dated ${plan.lineNotice}.` : 'No draw notice date for the leverage line part.' });
    }
    if (row.call > 0) {
      const plan = ctx.book.fundings.find((x) => x.id === row.id);
      checks.push({ label: 'Call notice', ok: Boolean(plan?.callNotice), note: plan?.callNotice ? `Call notice dated ${plan.callNotice}.` : 'No capital call notice date for the call part.' });
    }
    if (row.date && row.date <= soon) checks.push({ label: 'Payment instructed', ok: Boolean(row.payment), note: row.payment ? `Payment ${row.payment.reference || row.payment.name} is ${row.payment.status.toLowerCase()}.` : 'Due within two business days and no payment is instructed.' });
    row.checks = checks;
    row.ready = checks.every((c) => c.ok);
  }
  const within = (days: number) => sum(rows.filter((r) => r.date && r.date >= asOf && r.date <= addDays(asOf, days)), (r) => r.amount);
  return {
    rows,
    due7: within(7), due30: within(30), due90: within(90),
    committed: sum(rows.filter((r) => !r.stale && (r.kind === 'DELAYED_DRAW' || r.status === 'APPROVED' || r.status === 'ISSUED')), (r) => r.amount),
    planned: sum(rows.filter((r) => !r.stale && r.kind === 'NEW_DEAL' && r.status === 'DRAFT'), (r) => r.amount),
    notReady: rows.filter((r) => !r.ready && !r.stale).length,
    undated: rows.filter((r) => !r.date).length,
    stale: rows.filter((r) => r.stale).length,
  };
}

// ---------- Financing and the facility tabs ----------

export interface BorrowingBaseView {
  test: OpsTest;
  eligible: number;
  excess: Array<{ label: string; amount: number }>;
  netEligible: number;
  weightedRate: number | null;
  watchRate: number | null;
  /** Net eligible collateral times the weighted advance rate. */
  advanceAmount: number;
  drawn: number; principalCash: number; reserve: number; netAdvances: number;
  /** Obligor and industry excess (grouped tests), taken out at the weighted rate. */
  groupedExcess: number; groupedDeduction: number;
  /** What the collateral supports less net advances. Negative is a deficiency. */
  headroom: number;
  utilisationPct: number | null;
  status: string;
}

export interface FacilityView {
  facility: OpsFacility;
  borrower: string; parent: string | null;
  scored: boolean; unscored: boolean;
  bb: BorrowingBaseView | null;
  /** Borrowing base the hub uses: ours when the engine scored it, else the lender's reported figure. */
  borrowingBase: number | null; bbSource: 'ENGINE' | 'REPORTED' | 'COMMITMENT';
  availability: number;
  utilisationPct: number | null;
  tests: OpsTest[]; breaches: number; watches: number;
  nextCertificate: OpsCertificate | null; lastCertificate: OpsCertificate | null;
  pledgedCount: number; pledgedValue: number;
  unusedFeeAnnual: number | null; minUseShortfall: number;
}

const byTest = (tests: OpsTest[], kind: string) => tests.filter((t) => t.test === kind);

export function facilityTestCounts(ctx: Ctx): Map<string, { breach: number; watch: number }> {
  const out = new Map<string, { breach: number; watch: number }>();
  for (const t of ctx.book.tests) {
    const c = out.get(t.facilityId) ?? { breach: 0, watch: 0 };
    if (t.status === 'HARD_BREACH') c.breach += 1;
    else if (t.status === 'SOFT_BREACH') c.watch += 1;
    out.set(t.facilityId, c);
  }
  return out;
}

const groupedExcessOf = (t: OpsTest) => (t.numerator != null && t.denominator != null && t.hard != null ? Math.max(0, t.numerator - (t.hard / 100) * t.denominator) : 0);

export function borrowingBaseView(ctx: Ctx, facility: OpsFacility): BorrowingBaseView | null {
  const tests = ctx.book.tests.filter((t) => t.facilityId === facility.id);
  const test = byTest(tests, 'BORROWING_BASE')[0];
  if (!test) return null;
  const term = (side: string, order: number) => test.terms.filter((t) => t.side === side)[order - 1];
  const den = test.terms.filter((t) => t.side === 'denominator');
  const eligible = den[0]?.value ?? 0;
  const excess = den.slice(1).filter((t) => (t.value ?? 0) > 0.5).map((t) => ({ label: t.label, amount: t.value ?? 0 }));
  const netEligible = test.denominator ?? eligible - sum(excess, (e) => e.amount);
  const rate = test.hard;
  const advanceAmount = rate != null ? netEligible * rate / 100 : 0;
  const grouped = tests.filter((t) => t.test === 'OBLIGOR' || t.test === 'INDUSTRY');
  const groupedExcess = sum(grouped, groupedExcessOf);
  const groupedDeduction = rate != null ? groupedExcess * rate / 100 : 0;
  const netAdvances = test.numerator ?? 0;
  return {
    test, eligible, excess, netEligible, weightedRate: rate, watchRate: test.soft,
    advanceAmount: advanceAmount - groupedDeduction,
    drawn: term('numerator', 1)?.value ?? facility.drawn,
    principalCash: term('numerator', 2)?.value ?? 0,
    reserve: term('numerator', 3)?.value ?? 0,
    netAdvances, groupedExcess, groupedDeduction,
    headroom: advanceAmount - groupedDeduction - netAdvances,
    utilisationPct: advanceAmount - groupedDeduction > 0 ? netAdvances / (advanceAmount - groupedDeduction) * 100 : null,
    status: groupedDeduction > 0 && advanceAmount - groupedDeduction < netAdvances ? 'HARD_BREACH' : test.status,
  };
}

export function facilityView(ctx: Ctx, facility: OpsFacility): FacilityView {
  const tests = ctx.book.tests.filter((t) => t.facilityId === facility.id);
  const bb = borrowingBaseView(ctx, facility);
  const borrower = ctx.fundName(facility.fundId);
  const parentId = facility.fundId ? ctx.fund.get(facility.fundId)?.parentId ?? null : null;
  // The borrowing base itself: what the collateral supports, plus principal cash, less the reserve.
  const ours = bb ? bb.advanceAmount + bb.principalCash - bb.reserve : null;
  const borrowingBase = ours ?? facility.reportedBorrowingBase ?? null;
  const bbSource: FacilityView['bbSource'] = ours != null ? 'ENGINE' : facility.reportedBorrowingBase != null ? 'REPORTED' : 'COMMITMENT';
  const availability = Math.min(facility.commitment, borrowingBase ?? facility.commitment) - facility.drawn;
  const certs = ctx.book.certificates.filter((c) => c.facilityId === facility.id);
  const next = certs.filter((c) => c.status === 'DUE').sort((a, b) => a.due.localeCompare(b.due))[0] ?? null;
  const last = certs.filter((c) => c.status !== 'DUE').sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0] ?? null;
  const pledged = ctx.book.positions.filter((p) => p.facilityId === facility.id);
  const used = facility.commitment ? facility.drawn / facility.commitment * 100 : null;
  const fee = facility.unusedFeeBps == null ? null
    : (facility.unusedFeeStepPct != null && used != null && used > facility.unusedFeeStepPct && facility.unusedFeeStepBps != null ? facility.unusedFeeStepBps : facility.unusedFeeBps);
  const minUse = facility.minUtilizationPct != null && (!facility.rampEnd || facility.rampEnd <= ctx.asOf)
    ? Math.max(0, facility.commitment * facility.minUtilizationPct / 100 - facility.drawn) : 0;
  return {
    facility, borrower, parent: parentId ? ctx.fundName(parentId) : null,
    scored: tests.length > 0, unscored: ctx.book.unscoredFacilityIds.includes(facility.id),
    bb, borrowingBase, bbSource, availability, utilisationPct: used,
    tests, breaches: tests.filter((t) => t.status === 'HARD_BREACH').length, watches: tests.filter((t) => t.status === 'SOFT_BREACH').length,
    nextCertificate: next, lastCertificate: last,
    pledgedCount: pledged.length, pledgedValue: sum(pledged, (p) => p.assignedValue),
    unusedFeeAnnual: fee == null ? null : Math.max(0, facility.commitment - facility.drawn) * fee / 10000,
    minUseShortfall: minUse,
  };
}

export interface FinancingView { rows: FacilityView[]; commitment: number; drawn: number; borrowingBase: number; availability: number; breaches: number; watches: number; certificatesDue: number }

export function financingView(ctx: Ctx, scope: Scope): FinancingView {
  const rows = ctx.facilities(scope).map((f) => facilityView(ctx, f));
  return {
    rows,
    commitment: sum(rows, (r) => r.facility.commitment), drawn: sum(rows, (r) => r.facility.drawn),
    borrowingBase: sum(rows, (r) => r.borrowingBase ?? r.facility.commitment), availability: sum(rows, (r) => Math.max(0, r.availability)),
    breaches: sum(rows, (r) => r.breaches), watches: sum(rows, (r) => r.watches),
    certificatesDue: rows.filter((r) => r.nextCertificate && r.nextCertificate.due <= addDays(ctx.asOf, 30)).length,
  };
}

/** The pledged loans, and which the engine counted as eligible collateral. */
export interface EligibilityRow {
  position: OpsPosition;
  eligible: boolean | null;
  /** The loan's facts that sit outside the limits the facility states. Shown for loans the engine left out. */
  outside: string[];
  aboveSchedule: boolean;
}
export interface EligibilityView { rows: EligibilityRow[]; eligibleCount: number; eligibleValue: number; ineligibleCount: number; ineligibleValue: number; aboveSchedule: number; scored: boolean }

export function eligibilityView(ctx: Ctx, facility: OpsFacility): EligibilityView {
  const tests = ctx.book.tests.filter((t) => t.facilityId === facility.id);
  const bbTest = byTest(tests, 'BORROWING_BASE')[0];
  const rateTest = byTest(tests, 'RATE_SCHEDULE')[0];
  const eligibleIds = bbTest?.lines ? new Set(bbTest.lines.filter((l) => l.side === 'DENOMINATOR' && l.order === 1).map((l) => l.entityId)) : null;
  // Each line of the rate schedule test counts the eligible loans of one class advanced above its rate.
  const aboveIds = new Set((rateTest?.lines ?? []).filter((l) => l.side === 'NUMERATOR').map((l) => l.entityId));
  const rows = ctx.book.positions.filter((p) => p.facilityId === facility.id).map((position) => {
    const eligible = eligibleIds ? eligibleIds.has(position.id) : null;
    const outside: string[] = [];
    if (eligible === false) {
      if (position.nonAccrual) outside.push('On non-accrual');
      if (position.currency && position.currency !== 'USD') outside.push(`Denominated in ${position.currency}`);
      if (facility.minEbitda != null && position.ebitda != null && position.ebitda < facility.minEbitda) outside.push('Obligor EBITDA under the facility minimum');
      if (facility.maxSeniorLeverage != null && position.seniorLeverage != null && position.seniorLeverage > facility.maxSeniorLeverage) outside.push('First lien leverage over the facility maximum');
      if (facility.maxTotalLeverage != null && position.totalLeverage != null && position.totalLeverage > facility.maxTotalLeverage) outside.push('Total leverage over the facility maximum');
    }
    return { position, eligible, outside, aboveSchedule: aboveIds.has(position.id) };
  }).sort((a, b) => Number(a.eligible ?? true) - Number(b.eligible ?? true) || (b.position.assignedValue ?? 0) - (a.position.assignedValue ?? 0));
  const yes = rows.filter((r) => r.eligible === true);
  const no = rows.filter((r) => r.eligible === false);
  return {
    rows, eligibleCount: yes.length, eligibleValue: sum(yes, (r) => r.position.assignedValue),
    ineligibleCount: no.length, ineligibleValue: sum(no, (r) => r.position.assignedValue),
    aboveSchedule: rows.filter((r) => r.aboveSchedule).length, scored: Boolean(bbTest),
  };
}

export interface LimitRow { test: OpsTest; label: string; sharePct: number | null; limitPct: number | null; watchPct: number | null; excess: number; status: string }
export interface ConcentrationView { buckets: LimitRow[]; obligors: LimitRow[]; industries: LimitRow[]; excess: number; breaches: number; watches: number }

export function concentrationView(ctx: Ctx, facility: OpsFacility, industryName: (code: string | null) => string = (c) => c ?? '—'): ConcentrationView {
  const tests = ctx.book.tests.filter((t) => t.facilityId === facility.id);
  const row = (t: OpsTest, text: string): LimitRow => ({ test: t, label: text, sharePct: t.computed, limitPct: t.hard, watchPct: t.soft, excess: groupedExcessOf(t), status: t.status });
  const buckets = byTest(tests, 'CONCENTRATION').map((t) => row(t, t.ruleName));
  const obligors = byTest(tests, 'OBLIGOR').map((t) => row(t, t.group ?? '—'));
  const industries = byTest(tests, 'INDUSTRY').map((t) => row(t, industryName(t.group)));
  const all = [...buckets, ...obligors, ...industries];
  return {
    buckets, obligors, industries,
    excess: sum(all, (r) => r.excess),
    breaches: all.filter((r) => r.status === 'HARD_BREACH').length,
    watches: all.filter((r) => r.status === 'SOFT_BREACH').length,
  };
}

export interface CovenantView { covenants: OpsTest[]; pool: OpsTest[]; schedule: OpsTest | null; breaches: number; watches: number }

export function covenantView(ctx: Ctx, facility: OpsFacility): CovenantView {
  const tests = ctx.book.tests.filter((t) => t.facilityId === facility.id);
  const covenants = byTest(tests, 'COVENANT');
  const pool = byTest(tests, 'POOL');
  const schedule = byTest(tests, 'RATE_SCHEDULE')[0] ?? null;
  const all = [...covenants, ...pool, ...(schedule ? [schedule] : [])];
  return { covenants, pool, schedule, breaches: all.filter((t) => t.status === 'HARD_BREACH').length, watches: all.filter((t) => t.status === 'SOFT_BREACH').length };
}

export interface DrawsView { moves: OpsFacilityMove[]; settledDraws: number; settledRepayments: number; proposed: OpsFacilityMove[]; interestPaid: number; facility: FacilityView }

export function drawsView(ctx: Ctx, facility: OpsFacility): DrawsView {
  const moves = ctx.book.facilityMoves.filter((m) => m.facilityId === facility.id).slice().sort((a, b) => b.date.localeCompare(a.date));
  const settled = moves.filter((m) => m.status === 'SETTLED');
  return {
    moves,
    settledDraws: sum(settled.filter((m) => m.kind === 'DRAW'), (m) => m.amount),
    settledRepayments: sum(settled.filter((m) => m.kind === 'REPAYMENT'), (m) => m.amount),
    proposed: moves.filter((m) => m.status !== 'SETTLED' && m.status !== 'CANCELLED'),
    interestPaid: sum(settled.filter((m) => m.kind === 'INTEREST' || m.kind === 'FEE'), (m) => m.amount),
    facility: facilityView(ctx, facility),
  };
}

export interface CertificateRow { certificate: OpsCertificate; daysToDue: number | null; overdue: boolean }
export interface CertificatesView { rows: CertificateRow[]; next: CertificateRow | null; overdue: number; reportedLatest: number | null; ours: number | null; difference: number | null }

export function certificatesView(ctx: Ctx, facility: OpsFacility): CertificatesView {
  const view = facilityView(ctx, facility);
  const rows = ctx.book.certificates.filter((c) => c.facilityId === facility.id).map((certificate) => {
    const daysToDue = certificate.due ? daysBetween(ctx.asOf, certificate.due) : null;
    return { certificate, daysToDue, overdue: certificate.status === 'DUE' && daysToDue != null && daysToDue < 0 };
  });
  const next = rows.filter((r) => r.certificate.status === 'DUE').sort((a, b) => a.certificate.due.localeCompare(b.certificate.due))[0] ?? null;
  const reported = view.lastCertificate?.borrowingBase ?? null;
  const ours = view.bbSource === 'ENGINE' ? view.borrowingBase : null;
  return { rows, next, overdue: rows.filter((r) => r.overdue).length, reportedLatest: reported, ours, difference: reported != null && ours != null ? ours - reported : null };
}

// ---------- Liquidity forecast ----------

export interface FlowLine { label: string; amount: number; kind: string; recordId: string | null; domain: string | null; fundId: string }
export interface Week { start: string; end: string; inflows: FlowLine[]; outflows: FlowLine[]; in: number; out: number; net: number; closing: number; belowBuffer: boolean }
export interface QuarterRow { quarterEnd: string; in: number; out: number; net: number; closing: number }
export interface Suggestion { fundId: string; fund: string; week: string; shortfall: number; action: 'TRANSFER' | 'FACILITY' | 'CALL'; text: string; fromId: string | null; toId: string | null; kind: string | null; amount: number; affiliationId: string | null }
export interface ForecastView {
  opening: number; buffer: number; weeks: Week[]; quarters: QuarterRow[];
  lowest: { week: string; closing: number } | null; shortfallWeeks: number;
  coverage: { cash: number; availability: number; unfunded: number; ratio: number | null; min: number | null };
  suggestions: Suggestion[];
}

const ACTIVE_XFER = (x: OpsTransfer) => x.status === 'PROPOSED' || x.status === 'INSTRUCTED';
const UPCOMING_CALL = new Set(['ISSUED', 'SCHEDULED', 'PROJECTED']);
const UPCOMING_DIST = new Set(['DECLARED', 'SCHEDULED', 'PROJECTED']);

/** Every dated flow into or out of the scope's free cash, from the As Of date on. */
export function flows(ctx: Ctx, scope: Scope): Array<FlowLine & { date: string }> {
  const funds = ctx.funds(scope);
  const asOf = ctx.asOf;
  const out: Array<FlowLine & { date: string }> = [];
  const add = (date: string, line: FlowLine) => { if (date && line.amount) out.push({ ...line, date: date < asOf ? asOf : date }); };
  for (const a of ctx.book.activities as OpsActivity[]) {
    if (!funds.has(a.fundId)) continue;
    if (a.kind === 'CAPITAL_CALL' && a.status === 'FUNDED' && (a.outstanding ?? 0) > 0) add(asOf, { label: `${a.name} (receivable)`, amount: a.outstanding ?? 0, kind: 'Call receivable', recordId: a.id, domain: 'CAPITAL_ACTIVITY', fundId: a.fundId });
    else if (a.kind === 'CAPITAL_CALL' && UPCOMING_CALL.has(a.status) && a.date >= asOf) add(a.date, { label: a.name, amount: a.amount, kind: 'Capital call', recordId: a.id, domain: 'CAPITAL_ACTIVITY', fundId: a.fundId });
    else if (a.kind === 'DISTRIBUTION' && UPCOMING_DIST.has(a.status) && a.date >= asOf) add(a.date, { label: a.name, amount: -a.amount, kind: 'Distribution', recordId: a.id, domain: 'CAPITAL_ACTIVITY', fundId: a.fundId });
  }
  for (const row of fundingView(ctx, scope).rows) {
    if (row.cash && !row.stale) add(row.date, { label: `${row.deal}${row.kind === 'DELAYED_DRAW' ? ' delayed draw' : ' funding'}`, amount: -row.cash, kind: row.kind === 'DELAYED_DRAW' ? 'Delayed draw' : 'Deal funding', recordId: row.kind === 'NEW_DEAL' ? row.id : row.id.split('|')[0], domain: row.kind === 'NEW_DEAL' ? 'DEAL_FUNDING_PLAN' : 'EXPECTED_DRAW', fundId: row.fundId });
  }
  for (const m of ctx.book.facilityMoves) {
    const fac = ctx.facility.get(m.facilityId);
    if (!fac?.fundId || !funds.has(fac.fundId) || m.status === 'SETTLED' || m.status === 'CANCELLED' || m.date < asOf) continue;
    add(m.date, { label: `${fac.name}: ${m.name}`, amount: m.kind === 'DRAW' ? m.amount : -m.amount, kind: m.kind === 'DRAW' ? 'Facility draw' : 'Facility payment', recordId: m.id, domain: 'FACILITY_DRAW', fundId: fac.fundId });
  }
  for (const x of ctx.book.transfers) {
    if (!ACTIVE_XFER(x) || x.date < asOf) continue;
    const from = funds.has(x.fromId); const to = funds.has(x.toId);
    if (from && !to) add(x.date, { label: `${x.name} to ${ctx.fundName(x.toId)}`, amount: -x.amount, kind: 'Transfer out', recordId: x.id, domain: 'FUND_TRANSFER', fundId: x.fromId });
    if (to && !from) add(x.date, { label: `${x.name} from ${ctx.fundName(x.fromId)}`, amount: x.amount, kind: 'Transfer in', recordId: x.id, domain: 'FUND_TRANSFER', fundId: x.toId });
  }
  // A payment not tied to a record above leaves free cash on its value date.
  for (const p of ctx.book.payments) {
    const account = ctx.account.get(p.accountId);
    if (!account || account.restricted || !funds.has(account.fundId) || p.source || !(p.status === 'INSTRUCTED' || p.status === 'SENT') || p.date < asOf) continue;
    add(p.date, { label: `${p.name} (${p.beneficiary || 'payment'})`, amount: -p.amount, kind: 'Payment', recordId: p.id, domain: 'PAYMENT', fundId: account.fundId });
  }
  // Interest and repayments the fund's quarterly forecast expects, spread across the weeks of the quarter.
  const horizonEnd = addDays(weekStart(asOf), WEEKS * 7 - 1);
  for (const q of ctx.book.forecast) {
    if (!funds.has(q.fundId) || !q.quarterEnd) continue;
    const qStart = addDays(quarterEndOf(addDays(q.quarterEnd, -95)), 1);
    if (q.quarterEnd < asOf || qStart > horizonEnd) continue;
    const days = daysBetween(qStart, q.quarterEnd) + 1;
    const inflow = q.interest + q.repayments;
    if (!inflow) continue;
    for (let d = weekStart(qStart < asOf ? asOf : qStart); d <= q.quarterEnd && d <= horizonEnd; d = addDays(d, 7)) {
      const from = d < qStart ? qStart : d < asOf ? asOf : d;
      const to = addDays(d, 6) > q.quarterEnd ? q.quarterEnd : addDays(d, 6);
      const share = (daysBetween(from, to) + 1) / days;
      if (share > 0) add(from, { label: 'Interest and repayments (fund forecast)', amount: inflow * share, kind: 'Forecast income', recordId: q.id, domain: 'CASH_FORECAST', fundId: q.fundId });
    }
  }
  return out;
}

export function forecastView(ctx: Ctx, scope: Scope, withSuggestions = true): ForecastView {
  const cash = cashView(ctx, scope);
  const opening = cash.unrestricted;
  const buffer = cash.buffer;
  const start = weekStart(ctx.asOf);
  const all = flows(ctx, scope);
  let running = opening;
  const weeks: Week[] = [];
  for (let i = 0; i < WEEKS; i += 1) {
    const s = addDays(start, i * 7); const e = addDays(s, 6);
    const lines = all.filter((f) => f.date >= s && f.date <= e);
    const inflows = lines.filter((l) => l.amount > 0).map(({ date: _d, ...l }) => l);
    const outflows = lines.filter((l) => l.amount < 0).map(({ date: _d, ...l }) => l);
    const inSum = sum(inflows, (l) => l.amount); const outSum = -sum(outflows, (l) => l.amount);
    running += inSum - outSum;
    weeks.push({ start: s, end: e, inflows, outflows, in: inSum, out: outSum, net: inSum - outSum, closing: running, belowBuffer: running < buffer });
  }
  const horizonEnd = weeks[weeks.length - 1].end;
  const funds = ctx.funds(scope);
  const quarters: QuarterRow[] = [];
  let qClose = running;
  const later = ctx.book.forecast.filter((q) => funds.has(q.fundId) && q.quarterEnd > horizonEnd);
  for (const qe of [...new Set(later.map((q) => q.quarterEnd))].sort().slice(0, 4)) {
    const rows = later.filter((q) => q.quarterEnd === qe);
    const inflow = sum(rows, (q) => q.interest + q.repayments + q.calls);
    const outflow = sum(rows, (q) => q.fundings + q.distributions + q.fees + q.paydown);
    qClose += inflow - outflow;
    quarters.push({ quarterEnd: qe, in: inflow, out: outflow, net: inflow - outflow, closing: qClose });
  }
  const low = weeks.reduce<Week | null>((m, w) => (!m || w.closing < m.closing ? w : m), null);
  const fin = financingView(ctx, scope);
  const unfundedAttr = sum([...funds].map((id) => ctx.fund.get(id)), (f) => f?.unfundedBorrower);
  const unfunded = unfundedAttr || positionsView(ctx, scope).unfunded;
  const mins = [...funds].map((id) => ctx.fund.get(id)?.liquidityMin).filter((v): v is number => v != null);
  const view: ForecastView = {
    opening, buffer, weeks, quarters,
    lowest: low ? { week: low.start, closing: low.closing } : null,
    shortfallWeeks: weeks.filter((w) => w.belowBuffer).length,
    coverage: { cash: opening, availability: fin.availability, unfunded, ratio: unfunded > 0 ? (opening + fin.availability) / unfunded : null, min: mins.length ? Math.max(...mins) : null },
    suggestions: [],
  };
  if (withSuggestions) view.suggestions = suggestions(ctx, scope);
  return view;
}

/**
 * For each fund in scope whose own forecast falls below its buffer: an equity transfer from an
 * affiliated entity with cash to spare (when the affiliation allows that kind), else a draw on
 * the fund's facility, else a capital call.
 */
export function suggestions(ctx: Ctx, scope: Scope): Suggestion[] {
  const out: Suggestion[] = [];
  for (const id of ctx.funds(scope)) {
    // Each entity on its own: a vehicle holds its own cash.
    const f = ownForecast(ctx, id);
    const short = f.weeks.find((w) => w.belowBuffer);
    if (!short) continue;
    const need = f.buffer - Math.min(...f.weeks.map((w) => w.closing));
    const fund = ctx.fundName(id);
    let done = false;
    for (const a of ctx.book.affiliations) {
      const kind = a.lowerId === id && a.allowsContribution ? 'CONTRIBUTION' : a.upperId === id && a.allowsDistribution ? 'DISTRIBUTION' : null;
      if (!kind) continue;
      const fromId = kind === 'CONTRIBUTION' ? a.upperId : a.lowerId;
      const spare = surplusOwn(ctx, fromId);
      if (spare <= 0) continue;
      const amount = Math.ceil(Math.min(need, spare) / 100000) * 100000;
      out.push({
        fundId: id, fund, week: short.start, shortfall: need, action: 'TRANSFER', fromId, toId: id, kind, amount, affiliationId: a.id,
        text: `${kind === 'CONTRIBUTION' ? 'Contribution' : 'Distribution'} of ${Math.round(amount).toLocaleString('en-US')} from ${ctx.fundName(fromId)} by ${short.start}.`,
      });
      done = true;
      break;
    }
    if (done) continue;
    const fac = ctx.book.facilities.map((x) => facilityView(ctx, x)).find((x) => x.facility.fundId === id && x.availability > 0);
    if (fac) {
      out.push({ fundId: id, fund, week: short.start, shortfall: need, action: 'FACILITY', fromId: null, toId: id, kind: null, amount: Math.min(need, fac.availability), affiliationId: null, text: `Draw on ${fac.facility.name}, which has ${Math.round(fac.availability).toLocaleString('en-US')} available.` });
      continue;
    }
    out.push({ fundId: id, fund, week: short.start, shortfall: need, action: 'CALL', fromId: null, toId: id, kind: null, amount: need, affiliationId: null, text: 'Call capital from investors.' });
  }
  return out;
}

/** One entity's own forecast: its own accounts and flows, not its vehicles'. */
function ownForecast(ctx: Ctx, fundId: string): ForecastView {
  const sub = new Ctx({
    ...ctx.book,
    funds: ctx.book.funds.map((f) => (f.parentId === fundId ? { ...f, parentId: null } : f)),
  });
  return forecastView(sub, { kind: 'fund', id: fundId }, false);
}

function surplusOwn(ctx: Ctx, fundId: string): number {
  const f = ownForecast(ctx, fundId);
  return Math.min(f.opening, ...f.weeks.map((w) => w.closing)) - f.buffer;
}

// ---------- Investor capital ----------

export interface InvestorView {
  called: number; distributed: number; outstanding: number; upcomingCalls: number; declared: number;
  rows: Array<{ activity: OpsActivity; fund: string; pastDue: boolean }>;
}

export function investorView(ctx: Ctx, scope: Scope): InvestorView {
  const funds = ctx.funds(scope);
  const asOf = ctx.asOf;
  const acts = ctx.book.activities.filter((a) => funds.has(a.fundId));
  const happened = (a: OpsActivity) => !a.date || a.date <= asOf;
  const recent = addDays(asOf, -180);
  const rows = acts
    .filter((a) => a.date >= recent || UPCOMING_CALL.has(a.status) || UPCOMING_DIST.has(a.status) || (a.outstanding ?? 0) > 0)
    .map((activity) => ({ activity, fund: ctx.fundName(activity.fundId), pastDue: activity.kind === 'CAPITAL_CALL' && activity.status === 'FUNDED' && (activity.outstanding ?? 0) > 0 && activity.date < asOf }))
    .sort((a, b) => b.activity.date.localeCompare(a.activity.date));
  return {
    called: sum(acts.filter((a) => a.kind === 'CAPITAL_CALL' && a.status === 'FUNDED' && happened(a)), (a) => a.amount),
    distributed: sum(acts.filter((a) => a.kind === 'DISTRIBUTION' && a.status === 'PAID' && happened(a)), (a) => a.amount),
    outstanding: sum(acts.filter((a) => a.kind === 'CAPITAL_CALL' && a.status === 'FUNDED'), (a) => a.outstanding),
    upcomingCalls: sum(acts.filter((a) => a.kind === 'CAPITAL_CALL' && UPCOMING_CALL.has(a.status) && a.date >= asOf), (a) => a.amount),
    declared: sum(acts.filter((a) => a.kind === 'DISTRIBUTION' && UPCOMING_DIST.has(a.status) && a.date >= asOf), (a) => a.amount),
    rows,
  };
}

// ---------- Payments ----------

export interface PaymentRow { payment: OpsPayment; account: OpsAccount | null; fund: string; issue: string | null }
export interface PaymentsView {
  rows: PaymentRow[];
  counts: Record<string, number>; amounts: Record<string, number>;
  issues: number; failed: number; overdue: number; dueToday: number; unlinked: number;
}

const SHOULD_LINK = new Set(['DEAL_FUNDING', 'DELAYED_DRAW', 'FACILITY_REPAYMENT', 'FACILITY_INTEREST', 'DISTRIBUTION', 'TRANSFER']);
const OPEN = (p: OpsPayment) => p.status === 'INSTRUCTED' || p.status === 'SENT';

export function paymentIssue(p: OpsPayment, asOf: string): string | null {
  if (p.status === 'FAILED' || p.status === 'RETURNED') return `${p.status === 'FAILED' ? 'Failed' : 'Returned'}${p.failure ? `: ${p.failure}` : ''}`;
  if (OPEN(p) && p.date < asOf) return 'Value date passed and not settled';
  if (OPEN(p) && p.date === asOf) return `Due today${p.cutoff ? `, cut-off ${p.cutoff}` : ''}`;
  if (!p.source && SHOULD_LINK.has(p.kind)) return 'Not linked to what it pays for';
  return null;
}

export function paymentsView(ctx: Ctx, scope: Scope): PaymentsView {
  const accounts = new Set(ctx.accounts(scope).map((a) => a.id));
  const rows = ctx.book.payments.filter((p) => accounts.has(p.accountId)).map((payment) => {
    const account = ctx.account.get(payment.accountId) ?? null;
    return { payment, account, fund: ctx.fundName(account?.fundId), issue: paymentIssue(payment, ctx.asOf) };
  }).sort((a, b) => Number(!a.issue) - Number(!b.issue) || b.payment.date.localeCompare(a.payment.date));
  const counts: Record<string, number> = {}; const amounts: Record<string, number> = {};
  for (const r of rows) { counts[r.payment.status] = (counts[r.payment.status] ?? 0) + 1; amounts[r.payment.status] = (amounts[r.payment.status] ?? 0) + r.payment.amount; }
  return {
    rows, counts, amounts,
    issues: rows.filter((r) => r.issue).length,
    failed: rows.filter((r) => r.payment.status === 'FAILED' || r.payment.status === 'RETURNED').length,
    overdue: rows.filter((r) => OPEN(r.payment) && r.payment.date < ctx.asOf).length,
    dueToday: rows.filter((r) => OPEN(r.payment) && r.payment.date === ctx.asOf).length,
    unlinked: rows.filter((r) => !r.payment.source && SHOULD_LINK.has(r.payment.kind)).length,
  };
}

// ---------- Cash reconciliation ----------

export interface CashRecView { rows: Array<{ rec: OpsCashRec; fund: string }>; openItems: number; openAmount: number; residual: number; untied: number; proposed: number }

export function cashRecView(ctx: Ctx, scope: Scope): CashRecView {
  const funds = ctx.funds(scope);
  const rows = ctx.book.cashRec.filter((r) => funds.has(r.fundId)).map((rec) => ({ rec, fund: ctx.fundName(rec.fundId) })).sort((a, b) => Number(a.rec.tied) - Number(b.rec.tied) || a.fund.localeCompare(b.fund));
  return {
    rows,
    openItems: sum(rows, (r) => r.rec.openFlows + r.rec.openTxns),
    openAmount: sum(rows, (r) => Math.abs(r.rec.openFlowAmount) + Math.abs(r.rec.openTxnAmount)),
    residual: sum(rows, (r) => r.rec.residual),
    untied: rows.filter((r) => !r.rec.tied).length,
    proposed: sum(rows, (r) => r.rec.proposed),
  };
}

// ---------- Due today ----------

export interface DueItem { tab: string; item: string | null; text: string; tone: 'breach' | 'watch'; when: string }

/** What needs doing before today's cut-offs, and what is blocking it. Each item opens where it is worked. */
export function dueToday(ctx: Ctx, scope: Scope): DueItem[] {
  const asOf = ctx.asOf;
  const items: DueItem[] = [];
  const key = scopeKey(scope);
  for (const r of paymentsView(ctx, scope).rows) {
    if (!r.issue || r.issue.startsWith('Not linked')) continue;
    items.push({ tab: 'payments', item: key, text: `${r.payment.name}: ${r.issue}`, tone: r.payment.status === 'FAILED' || r.payment.status === 'RETURNED' || r.payment.date < asOf ? 'breach' : 'watch', when: r.payment.date });
  }
  for (const r of fundingView(ctx, scope).rows) {
    if (r.ready || r.stale || !r.date || r.date > addBusinessDays(asOf, 2)) continue;
    items.push({ tab: 'funding', item: key, text: `${r.deal} (${r.fund}): ${r.checks.filter((c) => !c.ok).map((c) => c.label.toLowerCase()).join(', ')} not done`, tone: 'breach', when: r.date });
  }
  const funds = ctx.funds(scope);
  for (const x of ctx.book.transfers) {
    if (x.status !== 'PROPOSED' || x.date > addBusinessDays(asOf, 2) || !(funds.has(x.fromId) || funds.has(x.toId))) continue;
    items.push({ tab: 'forecast', item: key, text: `${x.name}: proposed, not yet instructed at the bank`, tone: 'watch', when: x.date });
  }
  for (const f of ctx.facilities(scope)) {
    const v = facilityView(ctx, f);
    if (v.nextCertificate && v.nextCertificate.due <= addDays(asOf, 7)) items.push({ tab: 'certificates', item: `facility:${f.id}`, text: `${f.name}: ${v.nextCertificate.name} due ${v.nextCertificate.due}`, tone: v.nextCertificate.due < asOf ? 'breach' : 'watch', when: v.nextCertificate.due });
    if (v.breaches) items.push({ tab: 'covenants', item: `facility:${f.id}`, text: `${f.name}: ${v.breaches} test${v.breaches === 1 ? '' : 's'} in breach`, tone: 'breach', when: asOf });
    if (v.unscored) items.push({ tab: 'borrowingBase', item: `facility:${f.id}`, text: `${f.name}: not scored at ${asOf}`, tone: 'watch', when: asOf });
    if (v.bb && v.bb.headroom < 0) items.push({ tab: 'borrowingBase', item: `facility:${f.id}`, text: `${f.name}: borrowing base deficiency, cure within ${f.cureDays ?? 2} business days`, tone: 'breach', when: asOf });
  }
  const cash = cashView(ctx, scope);
  for (const r of cash.rows) if (r.stale) items.push({ tab: 'cash', item: key, text: `${r.account.name}: ${r.account.balanceDate ? `balance from ${r.account.balanceDate}` : 'no balance'}`, tone: 'watch', when: r.account.balanceDate ?? asOf });
  return items.sort((a, b) => (a.tone === b.tone ? a.when.localeCompare(b.when) : a.tone === 'breach' ? -1 : 1));
}
