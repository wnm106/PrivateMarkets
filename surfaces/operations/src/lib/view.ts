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
  ProjectedFlow, ProjectedKind,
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
  /** A group is a fund category: a heading that opens and closes, not a selection. */
  kind: 'firm' | 'group' | 'fund' | 'account' | 'facility';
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
      sub: '',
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
  // Parent funds sit under their fund category, in the Funds list's order. A fund in no listed category stays under the firm.
  const groups = ctx.book.fundGroups ?? [];
  const listed = new Set(groups.map((g) => g.key));
  const categories = groups.map((g): TreeNode => {
    const members = tops.filter((f) => f.groupKey === g.key);
    return { key: `group:${g.key}`, kind: 'group', label: g.label, sub: `${members.length} ${members.length === 1 ? 'fund' : 'funds'}`, alert: null, children: members.map(node) };
  }).filter((g) => g.children.length);
  const loose = tops.filter((f) => !f.groupKey || !listed.has(f.groupKey));
  return { key: null, kind: 'firm', label: 'All funds', sub: '', alert: null, children: [...categories, ...loose.map(node)] };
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

/** An industry by its registered name on the Moody's list; a value not on the list is shown as stored. */
export function industryName(book: OperationsBook, code: string | null): string {
  if (!code) return '—';
  return book.industryLabels?.[code] ?? code;
}

/** The kinds of facility test the Concentration limits tab shows, as the rules' own metadata names them. */
const CONCENTRATION_TESTS = ['CONCENTRATION', 'OBLIGOR', 'INDUSTRY'];

/** The concentration rules among the facility rules: the ones the tab's Results grid is narrowed to. */
export function concentrationRuleIds(book: OperationsBook): string[] {
  return book.facilityRules.filter((rule) => CONCENTRATION_TESTS.includes(rule.test)).map((rule) => rule.id);
}

export function concentrationView(ctx: Ctx, facility: OpsFacility): ConcentrationView {
  const tests = ctx.book.tests.filter((t) => t.facilityId === facility.id);
  const row = (t: OpsTest, text: string): LimitRow => ({ test: t, label: text, sharePct: t.computed, limitPct: t.hard, watchPct: t.soft, excess: groupedExcessOf(t), status: t.status });
  const buckets = byTest(tests, 'CONCENTRATION').map((t) => row(t, t.ruleName));
  const obligors = byTest(tests, 'OBLIGOR').map((t) => row(t, t.group ?? '—'));
  const industries = byTest(tests, 'INDUSTRY').map((t) => row(t, industryName(ctx.book, t.group)));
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

export interface FlowLine {
  label: string; amount: number; kind: string; recordId: string | null; domain: string | null; fundId: string; dealId?: string | null;
  /** The field a right-click opens, when the domain's usual amount field is not the one behind the figure. */
  attr?: [string, string];
  /** A projected amount: what it accrued on, at what annual rate, over what share of a year. */
  basis?: { balance: number; rate: number | null; years: number | null; kind: ProjectedKind };
}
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

/**
 * Every dated flow into or out of the scope's free cash, from the As Of date on. A deal funding is
 * shown gross: the whole funding goes out on the close date, and its leverage line and capital
 * call parts come in on the same date, so only the cash part moves free cash. The funds' quarterly
 * forecast of interest, repayments and fees is spread across the days of each quarter up to
 * `horizonEnd` (by default the end of the 13 weeks).
 */
const isSubscription = (f: OpsFacility) => /SUBSCRIPTION|CAPITAL_CALL/i.test(f.type ?? '');

const PROJECTED_WORD: Record<ProjectedKind, string> = {
  INTEREST: 'interest', FEE_INCOME: 'commitment fee', AMORTIZATION: 'amortization', MATURITY: 'repaid at maturity', PREPAYMENT: 'prepayment',
  FACILITY_INTEREST: 'interest', FACILITY_FEE: 'unused fee', FACILITY_MATURITY: 'repaid at maturity', MANAGEMENT_FEE: 'management fee', FUND_EXPENSES: 'fund expenses',
  DIVIDEND: 'dividend', EQUITY_DISTRIBUTION: 'distribution', EQUITY_EXIT: 'exit proceeds', EQUITY_CALL: 'capital call to pay', EXPECTED_IN: 'expected receipt', EXPECTED_OUT: 'expected payment',
};
/** The field behind a projected amount: the par, drawn balance or fee term a right-click opens. */
const PROJECTED_ATTR: Record<ProjectedKind, [string, string]> = {
  INTEREST: ['FUNDED_PAR_AMOUNT', 'Funded Par'], FEE_INCOME: ['UNFUNDED_COMMITMENT_AMOUNT', 'Unfunded Commitment'], AMORTIZATION: ['FUNDED_PAR_AMOUNT', 'Funded Par'],
  MATURITY: ['FUNDED_PAR_AMOUNT', 'Funded Par'], PREPAYMENT: ['FUNDED_PAR_AMOUNT', 'Funded Par'],
  FACILITY_INTEREST: ['FACILITY_DRAWN', 'Drawn'], FACILITY_FEE: ['FACILITY_UNUSED_FEE_BPS', 'Unused Fee (bps)'], FACILITY_MATURITY: ['FACILITY_MATURITY', 'Maturity'],
  MANAGEMENT_FEE: ['FUND_MGMT_FEE_RATE_PCT', 'Management Fee Rate'], FUND_EXPENSES: ['FUND_EXPENSE_PCT', 'Fund Expenses'],
  DIVIDEND: ['MARKET_VALUE', 'Market Value'], EQUITY_DISTRIBUTION: ['MARKET_VALUE', 'Market Value'], EQUITY_EXIT: ['MARKET_VALUE', 'Market Value'],
  EQUITY_CALL: ['UNFUNDED_COMMITMENT_AMOUNT', 'Unfunded Commitment'], EXPECTED_IN: ['MARKET_VALUE', 'Market Value'], EXPECTED_OUT: ['MARKET_VALUE', 'Market Value'],
};

/** A projected amount as a ladder line: named for its position, facility or fund, opening the field behind it. */
function projectedLine(ctx: Ctx, pf: ProjectedFlow): FlowLine {
  const position = ctx.position.get(pf.sourceId);
  const facility = ctx.facility.get(pf.sourceId);
  const who = position ? (position.issuer || position.name) : facility ? facility.name : ctx.fundName(pf.sourceId);
  // An expected flow a person entered opens the cash flow record itself.
  if (pf.enteredId) {
    return {
      label: `${who}: ${PROJECTED_WORD[pf.kind]} (entered)`, amount: pf.amount, kind: PROJECTED_ROW[pf.kind], recordId: pf.enteredId,
      domain: 'CASH_FLOW', fundId: pf.fundId, attr: ['AMOUNT', 'Amount'],
    };
  }
  return {
    label: `${who}: ${PROJECTED_WORD[pf.kind]}`, amount: pf.amount, kind: PROJECTED_ROW[pf.kind], recordId: pf.sourceId,
    domain: position ? 'POSITION' : facility ? 'CREDIT_FACILITY' : 'FUND', fundId: pf.fundId,
    attr: PROJECTED_ATTR[pf.kind], basis: { balance: pf.balance, rate: pf.rate, years: pf.years, kind: pf.kind },
  };
}

export function flows(ctx: Ctx, scope: Scope, horizonEnd = addDays(weekStart(ctx.asOf), WEEKS * 7 - 1)): Array<FlowLine & { date: string }> {
  const funds = ctx.funds(scope);
  const asOf = ctx.asOf;
  const out: Array<FlowLine & { date: string }> = [];
  const add = (date: string, line: FlowLine) => { if (date && line.amount) out.push({ ...line, date: date < asOf ? asOf : date }); };
  for (const a of ctx.book.activities as OpsActivity[]) {
    if (!funds.has(a.fundId)) continue;
    if (a.kind === 'CAPITAL_CALL' && a.status === 'FUNDED' && (a.outstanding ?? 0) > 0) add(asOf, { label: `${a.name} (receivable)`, amount: a.outstanding ?? 0, kind: 'Call receivable', recordId: a.id, domain: 'CAPITAL_ACTIVITY', fundId: a.fundId, attr: ['ACTIVITY_OUTSTANDING', 'Outstanding'] });
    else if (a.kind === 'CAPITAL_CALL' && UPCOMING_CALL.has(a.status) && a.date >= asOf) add(a.date, { label: a.name, amount: a.amount, kind: 'Capital call', recordId: a.id, domain: 'CAPITAL_ACTIVITY', fundId: a.fundId });
    else if (a.kind === 'DISTRIBUTION' && UPCOMING_DIST.has(a.status) && a.date >= asOf) add(a.date, { label: a.name, amount: -a.amount, kind: 'Distribution', recordId: a.id, domain: 'CAPITAL_ACTIVITY', fundId: a.fundId });
  }
  for (const row of fundingView(ctx, scope).rows) {
    if (row.stale) continue;
    if (row.kind === 'DELAYED_DRAW') {
      add(row.date, { label: `${row.deal} delayed draw`, amount: -row.cash, kind: 'Delayed draw', recordId: row.id.split('|')[0], domain: 'EXPECTED_DRAW', fundId: row.fundId, dealId: row.dealId });
      continue;
    }
    add(row.date, { label: `${row.deal} funding`, amount: -row.amount, kind: 'Deal funding', recordId: row.id, domain: 'DEAL_FUNDING_PLAN', fundId: row.fundId, dealId: row.dealId });
    add(row.date, { label: `${row.deal}: from the leverage line`, amount: row.line, kind: 'Funding from line', recordId: row.id, domain: 'DEAL_FUNDING_PLAN', fundId: row.fundId, dealId: row.dealId });
    const plan = ctx.book.fundings.find((x) => x.id === row.id);
    if (!(plan && callCovering(ctx, plan))) add(row.date, { label: `${row.deal}: from a capital call`, amount: row.call, kind: 'Funding from call', recordId: row.id, domain: 'DEAL_FUNDING_PLAN', fundId: row.fundId, dealId: row.dealId });
  }
  for (const m of ctx.book.facilityMoves) {
    const fac = ctx.facility.get(m.facilityId);
    if (!fac?.fundId || !funds.has(fac.fundId) || m.status === 'SETTLED' || m.status === 'CANCELLED' || m.date < asOf) continue;
    const sub = isSubscription(fac);
    const kind = m.kind === 'DRAW' ? (sub ? 'Subscription line draw' : 'Facility draw')
      : m.kind === 'REPAYMENT' ? (sub ? 'Subscription line repayment' : 'Facility repayment')
        : /FEE/.test(m.kind) ? 'Facility fees' : 'Facility interest';
    add(m.date, { label: `${fac.name}: ${m.name}`, amount: m.kind === 'DRAW' ? m.amount : -m.amount, kind, recordId: m.id, domain: 'FACILITY_DRAW', fundId: fac.fundId });
  }
  // A borrowing base deficiency is repaid within the facility's cure period.
  for (const f of ctx.facilities(scope)) {
    if (!f.fundId) continue;
    const v = facilityView(ctx, f);
    // Availability worked out from the commitment alone cannot show a deficiency.
    if (v.availability >= 0 || v.bbSource === 'COMMITMENT') continue;
    add(addBusinessDays(asOf, f.cureDays ?? 2), { label: `${f.name}: borrowing base deficiency`, amount: v.availability, kind: 'Borrowing base cure', recordId: f.id, domain: 'CREDIT_FACILITY', fundId: f.fundId, attr: ['FACILITY_DRAWN', 'Drawn'] });
  }
  for (const x of ctx.book.transfers) {
    if (!ACTIVE_XFER(x) || x.date < asOf) continue;
    const from = funds.has(x.fromId); const to = funds.has(x.toId);
    if (from && !to) add(x.date, { label: `${x.name} to ${ctx.fundName(x.toId)}`, amount: -x.amount, kind: 'Transfer out', recordId: x.id, domain: 'FUND_TRANSFER', fundId: x.fromId });
    if (to && !from) add(x.date, { label: `${x.name} from ${ctx.fundName(x.fromId)}`, amount: x.amount, kind: 'Transfer in', recordId: x.id, domain: 'FUND_TRANSFER', fundId: x.toId });
  }
  // A payment not tied to a record above leaves free cash on its value date, in the row its kind names.
  for (const p of ctx.book.payments) {
    const account = ctx.account.get(p.accountId);
    if (!account || account.restricted || !funds.has(account.fundId) || p.source || !(p.status === 'INSTRUCTED' || p.status === 'SENT') || p.date < asOf) continue;
    add(p.date, { label: `${p.name} (${p.beneficiary || 'payment'})`, amount: -p.amount, kind: PAYMENT_ROW[p.kind] ?? 'Payment', recordId: p.id, domain: 'PAYMENT', fundId: account.fundId });
  }
  // What the records imply: each position's interest, fees and principal, each facility's costs, each fund's
  // fee and expenses. A recorded payment or facility move in the same quarter replaces a projected cost.
  const projection = ctx.book.projection;
  const paidIn = (fundId: string, kinds: string[], quarter: string, facilityId?: string) =>
    ctx.book.payments.some((p) => kinds.includes(p.kind) && !['FAILED', 'RETURNED', 'CANCELLED'].includes(p.status) && quarterEndOf(p.date) === quarter && ctx.account.get(p.accountId)?.fundId === fundId)
    || (facilityId != null && ctx.book.facilityMoves.some((m) => m.facilityId === facilityId && /INTEREST/.test(m.kind) && m.status !== 'CANCELLED' && quarterEndOf(m.date) === quarter));
  for (const pf of projection?.flows ?? []) {
    if (!funds.has(pf.fundId) || pf.date < asOf || pf.date > horizonEnd) continue;
    const quarter = quarterEndOf(pf.date);
    if (pf.kind === 'MANAGEMENT_FEE' && paidIn(pf.fundId, ['MANAGEMENT_FEE'], quarter)) continue;
    if (pf.kind === 'FUND_EXPENSES' && paidIn(pf.fundId, ['EXPENSE', 'FUND_EXPENSE'], quarter)) continue;
    if (pf.kind === 'FACILITY_INTEREST' && paidIn(pf.fundId, ['FACILITY_INTEREST'], quarter, pf.sourceId)) continue;
    add(pf.date, projectedLine(ctx, pf));
  }
  // The fund's quarterly forecast, spread across the weeks of the quarter, only where the records project
  // nothing: interest and repayments for a fund with no position projected, fees for a fund with no fee terms.
  // Fees are recorded with either sign; they always go out.
  const projectedFunds = new Set(projection?.projectedFunds ?? []);
  const feeFunds = new Set(projection?.feeFunds ?? []);
  for (const q of ctx.book.forecast) {
    if (!funds.has(q.fundId) || !q.quarterEnd) continue;
    const qStart = addDays(quarterEndOf(addDays(q.quarterEnd, -95)), 1);
    if (q.quarterEnd < asOf || qStart > horizonEnd) continue;
    const days = daysBetween(qStart, q.quarterEnd) + 1;
    const inflow = projectedFunds.has(q.fundId) ? 0 : q.interest + q.repayments;
    const fees = feeFunds.has(q.fundId) ? 0 : q.fees;
    if (!inflow && !fees) continue;
    for (let d = weekStart(qStart < asOf ? asOf : qStart); d <= q.quarterEnd && d <= horizonEnd; d = addDays(d, 7)) {
      const from = d < qStart ? qStart : d < asOf ? asOf : d;
      const to = addDays(d, 6) > q.quarterEnd ? q.quarterEnd : addDays(d, 6);
      const share = (daysBetween(from, to) + 1) / days;
      if (share <= 0) continue;
      add(from, { label: 'Interest and repayments (fund forecast)', amount: inflow * share, kind: 'Forecast income', recordId: q.id, domain: 'CASH_FORECAST', fundId: q.fundId });
      add(from, { label: 'Fees and expenses (fund forecast)', amount: -Math.abs(fees) * share, kind: 'Forecast fees', recordId: q.id, domain: 'CASH_FORECAST', fundId: q.fundId, attr: ['FORECAST_FEES', 'Fees'] });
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

// ---------- who calls capital for a fund ----------

/** Funds with investor commitment records. */
function fundsWithCommitments(ctx: Ctx): Set<string> {
  return new Set((ctx.book.commitments ?? []).filter((c) => c.amount > 0).map((c) => c.fundId));
}

/**
 * What a fund's investors have committed: its commitment records added up, or, where no fund in its
 * family or above it records any, the fund's Total Commitments.
 */
export function commitTotal(ctx: Ctx, fundId: string): number {
  const records = (ctx.book.commitments ?? []).filter((c) => c.fundId === fundId);
  if (records.length) return sum(records, (c) => c.amount);
  const withRecords = fundsWithCommitments(ctx);
  const related = [...ctx.family(fundId)];
  for (let at = ctx.fund.get(fundId)?.parentId ?? null; at && ctx.fund.has(at); at = ctx.fund.get(at)?.parentId ?? null) related.push(at);
  if (related.some((id) => withRecords.has(id))) return 0;
  return ctx.fund.get(fundId)?.commitments ?? 0;
}

/** Funds that call capital from investors: those with commitments of their own (commitTotal above zero). */
export function callingFunds(ctx: Ctx): string[] {
  return ctx.book.funds.filter((f) => commitTotal(ctx, f.id) > 0).map((f) => f.id);
}

/**
 * Which funds call the capital for an amount that sits on a fund, and each one's share: the fund
 * itself when it has commitments; else its vehicles that have them, in proportion to what each has
 * committed; else the nearest fund above it that has them. Empty when no fund in reach has any.
 */
export function callersOf(ctx: Ctx, fundId: string): Array<{ fundId: string; share: number }> {
  if (commitTotal(ctx, fundId) > 0) return [{ fundId, share: 1 }];
  const below = ctx.family(fundId).filter((id) => id !== fundId).map((id) => ({ id, total: commitTotal(ctx, id) })).filter((x) => x.total > 0);
  const all = sum(below, (x) => x.total);
  if (all > 0) return below.map((x) => ({ fundId: x.id, share: x.total / all }));
  for (let at = ctx.fund.get(fundId)?.parentId ?? null; at && ctx.fund.has(at); at = ctx.fund.get(at)?.parentId ?? null) {
    if (commitTotal(ctx, at) > 0) return [{ fundId: at, share: 1 }];
  }
  return [];
}

/** A capital call still to come in: issued, scheduled or projected. */
export const isUpcomingCall = (a: OpsActivity) => a.kind === 'CAPITAL_CALL' && UPCOMING_CALL.has(a.status);

/**
 * The capital call that pays a funding plan's call part, when one is recorded: a call of a fund that
 * calls for the plan's fund, dated from the plan's call notice date to its close date. Its amount
 * then counts on the ladder, not the plan's call part, so the money is not counted twice.
 */
export function callCovering(ctx: Ctx, plan: { fundId: string; callNotice: string; closeDate: string }): OpsActivity | null {
  if (!plan.callNotice) return null;
  const callers = new Set(callersOf(ctx, plan.fundId).map((c) => c.fundId));
  return ctx.book.activities.find((a) => a.kind === 'CAPITAL_CALL' && a.status !== 'CANCELLED' && callers.has(a.fundId)
    && a.date >= plan.callNotice && (!plan.closeDate || a.date <= plan.closeDate)) ?? null;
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

export interface CashRecView {
  rows: Array<{ rec: OpsCashRec; fund: string; staleFeed: boolean }>; openItems: number; openAmount: number; residual: number; untied: number; proposed: number;
  /** Open items dated before the aged cut-off (five business days back), and their size. */
  aged: number; agedAmount: number;
  /** Funds whose newest bank transaction is before the prior business day (or that have none). */
  staleFeeds: number;
}

export function cashRecView(ctx: Ctx, scope: Scope): CashRecView {
  const funds = ctx.funds(scope);
  const feedCutoff = staleBefore(ctx.asOf);
  const rows = ctx.book.cashRec.filter((r) => funds.has(r.fundId))
    .map((rec) => ({ rec, fund: ctx.fundName(rec.fundId), staleFeed: !rec.error && (!rec.lastBankDate || rec.lastBankDate < feedCutoff) }))
    .sort((a, b) => Number(a.rec.tied) - Number(b.rec.tied) || (b.rec.aged ?? 0) - (a.rec.aged ?? 0) || a.fund.localeCompare(b.fund));
  return {
    rows,
    openItems: sum(rows, (r) => r.rec.openFlows + r.rec.openTxns),
    openAmount: sum(rows, (r) => Math.abs(r.rec.openFlowAmount) + Math.abs(r.rec.openTxnAmount)),
    residual: sum(rows, (r) => r.rec.residual),
    untied: rows.filter((r) => !r.rec.tied).length,
    proposed: sum(rows, (r) => r.rec.proposed),
    aged: sum(rows, (r) => r.rec.aged ?? 0),
    agedAmount: sum(rows, (r) => r.rec.agedAmount ?? 0),
    staleFeeds: rows.filter((r) => r.staleFeed).length,
  };
}

/**
 * The fund whose cash reconciliation the tab works on for a selection: the fund chosen in the
 * tree, or the fund of the bank account chosen. Null at the firm, or for a fund with no bank
 * account (its vehicles' reconciliations are listed instead).
 */
export function recFundOf(ctx: Ctx, scope: Scope): string | null {
  const id = scope.kind === 'fund' ? scope.id : scope.kind === 'account' ? ctx.account.get(scope.id)?.fundId ?? null : null;
  return id && ctx.book.cashRec.some((r) => r.fundId === id && !r.error) ? id : null;
}

// ---------- Cash ladder ----------

/** One line of the ladder: what it holds (the flow kind), its label, which side it is on and the group it sits in. */
export interface LadderRow { kind: string; label: string; side: 'in' | 'out'; group: string; optional?: boolean; note: string }

/**
 * Every source and use of cash a private credit manager funds or is funded by, in the order the ladder
 * draws them. Each row is drawn whether or not anything falls in it, so a missing source reads as a
 * zero or a flagged gap, never as a row that is not there. An optional row is a fallback or a catch-all
 * and is drawn only when something falls in it.
 */
export const LADDER_ROWS: readonly LadderRow[] = [
  { side: 'in', group: 'Investor capital', kind: 'Capital call', label: 'Capital calls', note: 'Capital calls issued or scheduled, on their due date.' },
  { side: 'in', group: 'Investor capital', kind: 'Call receivable', label: 'Call receivables', note: 'Called capital investors have not yet paid, due now.' },
  { side: 'in', group: 'Investor capital', kind: 'Funding from call', label: 'Calls for deal fundings', note: 'The capital call part of each deal funding plan, on the close date.' },
  { side: 'in', group: 'Leverage', kind: 'Subscription line draw', label: 'Subscription line draws', note: 'Proposed draws on subscription (capital call) facilities.' },
  { side: 'in', group: 'Leverage', kind: 'Facility draw', label: 'Asset-based facility draws', note: 'Proposed draws on asset-based and other facilities.' },
  { side: 'in', group: 'Leverage', kind: 'Funding from line', label: 'Line draws for deal fundings', note: 'The leverage line part of each deal funding plan, on the close date.' },
  { side: 'in', group: 'Portfolio', kind: 'Interest income', label: 'Interest income', note: 'Cash interest on each position, projected by the cashflow engine from its par and terms.' },
  { side: 'in', group: 'Portfolio', kind: 'Fee income', label: 'Unused and commitment fees', note: 'Fees borrowers pay on undrawn delayed draw and revolver commitments.' },
  { side: 'in', group: 'Portfolio', kind: 'Amortization', label: 'Scheduled amortization', note: 'Principal repaid on each position\u2019s amortization schedule.' },
  { side: 'in', group: 'Portfolio', kind: 'Maturity', label: 'Repayments at maturity', note: 'Each position\u2019s par, repaid on its maturity date.' },
  { side: 'in', group: 'Portfolio', kind: 'Prepayment', label: 'Prepayments and sweeps', note: 'Mandatory and voluntary prepayments on the contracts.' },
  { side: 'in', group: 'Portfolio', kind: 'Equity dividends', label: 'Equity dividends', note: 'Dividends on positions with no coupon or maturity: expected dividends entered on the position, else the security\u2019s dividend yield on today\u2019s value, quarterly.' },
  { side: 'in', group: 'Portfolio', kind: 'Equity distributions', label: 'Equity distributions', note: 'Distributions and other receipts entered as expected on an equity or fund-interest position.' },
  { side: 'in', group: 'Portfolio', kind: 'Equity exits', label: 'Equity exit proceeds', note: 'Sale or redemption proceeds entered as expected on a position. Nothing is assumed where none is entered.' },
  { side: 'in', group: 'Portfolio', kind: 'Forecast income', label: 'Interest and repayments (fund forecast)', optional: true, note: 'A fund\u2019s quarterly forecast, used only for a fund whose positions could not be projected.' },
  { side: 'in', group: 'Other', kind: 'Transfer in', label: 'Transfers in from affiliates', note: 'Equity transfers into the funds in view from an affiliated entity.' },
  { side: 'out', group: 'Portfolio', kind: 'Deal funding', label: 'New deal fundings', note: 'Each deal funding plan, gross, on the close date. Its line and call parts come in the same day.' },
  { side: 'out', group: 'Portfolio', kind: 'Delayed draw', label: 'Delayed draw and revolver fundings', note: 'Projected draws borrowers make on their unfunded commitments, at our share.' },
  { side: 'out', group: 'Portfolio', kind: 'Equity calls', label: 'Calls and follow-ons to pay', note: 'Capital calls on fund interests and follow-on purchases entered as expected on a position.' },
  { side: 'out', group: 'Leverage', kind: 'Subscription line repayment', label: 'Subscription line repayments', note: 'Repayments on subscription facilities.' },
  { side: 'out', group: 'Leverage', kind: 'Facility repayment', label: 'Asset-based facility repayments', note: 'Repayments on asset-based and other facilities, and a facility\u2019s drawn balance at its maturity.' },
  { side: 'out', group: 'Leverage', kind: 'Borrowing base cure', label: 'Borrowing base cures', note: 'A borrowing base deficiency repaid within the facility\u2019s cure period.' },
  { side: 'out', group: 'Leverage', kind: 'Facility interest', label: 'Facility interest', note: 'Interest on drawn balances: recorded payments, else projected from each facility\u2019s benchmark and spread.' },
  { side: 'out', group: 'Leverage', kind: 'Facility fees', label: 'Facility unused fees', note: 'Unused fees on undrawn facility commitments.' },
  { side: 'out', group: 'Investors', kind: 'Distribution', label: 'Distributions to investors', note: 'Declared or scheduled distributions, on their payment date.' },
  { side: 'out', group: 'Operating', kind: 'Management fee', label: 'Management fees', note: 'Recorded fee payments, else each fund\u2019s fee rate on its basis at each quarter end.' },
  { side: 'out', group: 'Operating', kind: 'Fund expenses', label: 'Fund expenses', note: 'Recorded expense payments, else each fund\u2019s expense ratio on NAV, quarterly.' },
  { side: 'out', group: 'Operating', kind: 'Forecast fees', label: 'Fees and expenses (fund forecast)', optional: true, note: 'A fund\u2019s quarterly forecast of fees, used only for a fund with no fee or expense terms.' },
  { side: 'out', group: 'Operating', kind: 'Payment', label: 'Other payments', optional: true, note: 'Instructed payments not tied to any record above.' },
  { side: 'out', group: 'Other', kind: 'Transfer out', label: 'Transfers out to affiliates', note: 'Equity transfers out of the funds in view to an affiliated entity.' },
];
export const LADDER_IN = LADDER_ROWS.filter((r) => r.side === 'in').map((r) => r.kind);
export const LADDER_OUT = LADDER_ROWS.filter((r) => r.side === 'out').map((r) => r.kind);
export const LADDER_LABEL: Record<string, string> = Object.fromEntries(LADDER_ROWS.map((r) => [r.kind, r.label]));

/** What an expected flow on a position can be entered as, with the cash flow type it is saved under. */
export const EXPECTED_TYPES = [
  { type: 'DIVIDEND', label: 'Dividend', out: false },
  { type: 'DISTRIBUTION', label: 'Distribution', out: false },
  { type: 'SALE', label: 'Exit proceeds', out: false },
  { type: 'CAPITAL_CALL', label: 'Capital call to pay', out: true },
] as const;
const noSchedule = (p: OpsPosition) => !p.coupon && !p.maturity;
export interface ExpectedRow { id: string; positionId: string; position: string; fundId: string; fund: string; what: string; date: string; amount: number; overdue: boolean }
/**
 * The Cash ladder's expected equity flows: the positions in view with no coupon and no maturity (so no
 * schedule to project), and every expected flow entered on them inside the twelve months, with those
 * whose date has passed.
 */
export function expectedEquityView(ctx: Ctx, scope: Scope) {
  const funds = ctx.funds(scope);
  const projection = ctx.book.projection;
  const named = (id: string) => { const p = ctx.position.get(id); return p ? (p.issuer && !p.name.toLowerCase().startsWith(p.issuer.toLowerCase()) ? `${p.issuer}: ${p.name}` : p.name) : id; };
  const row = (id: string, positionId: string, fundId: string, kind: ProjectedKind, date: string, amount: number, overdue: boolean): ExpectedRow => ({
    id, positionId, position: named(positionId), fundId, fund: ctx.fundName(fundId), what: PROJECTED_WORD[kind].replace(/^./, (c) => c.toUpperCase()), date, amount, overdue,
  });
  const rows = [
    ...(projection?.equity?.overdue ?? []).filter((x) => funds.has(x.fundId)).map((x) => row(x.id, x.positionId, x.fundId, x.kind, x.date, x.amount, true)),
    ...(projection?.flows ?? []).filter((x) => x.enteredId && funds.has(x.fundId)).map((x) => row(x.enteredId!, x.sourceId, x.fundId, x.kind, x.date, x.amount, false)),
  ];
  const positions = (ctx.book.positions as OpsPosition[]).filter((p) => funds.has(p.fundId) && noSchedule(p) && ((p.marketValue ?? 0) > 0 || (p.par ?? 0) > 0 || (p.cost ?? 0) > 0 || (p.unfunded ?? 0) > 0))
    .map((p) => ({ id: p.id, name: named(p.id), fundId: p.fundId, fund: ctx.fundName(p.fundId) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { positions, rows, expectedIn: rows.filter((r) => !r.overdue && r.amount > 0).reduce((n, r) => n + r.amount, 0), expectedOut: rows.filter((r) => !r.overdue && r.amount < 0).reduce((n, r) => n + r.amount, 0), overdue: rows.filter((r) => r.overdue).length };
}

/** The ladder row a projected amount falls in. */
export const PROJECTED_ROW: Record<ProjectedKind, string> = {
  INTEREST: 'Interest income', FEE_INCOME: 'Fee income', AMORTIZATION: 'Amortization', MATURITY: 'Maturity', PREPAYMENT: 'Prepayment',
  FACILITY_INTEREST: 'Facility interest', FACILITY_FEE: 'Facility fees', FACILITY_MATURITY: 'Facility repayment',
  MANAGEMENT_FEE: 'Management fee', FUND_EXPENSES: 'Fund expenses',
  DIVIDEND: 'Equity dividends', EQUITY_DISTRIBUTION: 'Equity distributions', EQUITY_EXIT: 'Equity exits', EQUITY_CALL: 'Equity calls', EXPECTED_IN: 'Equity distributions', EXPECTED_OUT: 'Equity calls',
};

/** The ladder row an instructed payment not tied to a record falls in, by its kind. */
const PAYMENT_ROW: Record<string, string> = {
  MANAGEMENT_FEE: 'Management fee', EXPENSE: 'Fund expenses', FUND_EXPENSE: 'Fund expenses', FACILITY_INTEREST: 'Facility interest', FACILITY_FEE: 'Facility fees',
  DISTRIBUTION: 'Distribution', DEAL_FUNDING: 'Deal funding', DELAYED_DRAW: 'Delayed draw', TRANSFER: 'Transfer out',
};

/** Business days shown one by one, then weeks to the end of the 13th week, then months. */
export const LADDER_DAYS = 10;
export const LADDER_MONTHS = 12;

const monthEnd = (day: string) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).toISOString().slice(0, 10);
const addMonths = (day: string, n: number) => {
  const y = Number(day.slice(0, 4)); const m = Number(day.slice(5, 7)) - 1 + n;
  return new Date(Date.UTC(y + Math.floor(m / 12), ((m % 12) + 12) % 12, 1)).toISOString().slice(0, 10);
};
const minDay = (a: string, b: string) => (a < b ? a : b);

export interface BucketSpan { start: string; end: string; size: 'day' | 'week' | 'month' }

/** The ladder's columns from the As Of date: each business day, then weeks, then calendar months. */
export function ladderSpans(asOf: string, days = LADDER_DAYS, months = LADDER_MONTHS): BucketSpan[] {
  const out: BucketSpan[] = [];
  let start = asOf;
  for (let i = 0; i < days; i += 1) {
    const next = addBusinessDays(start, 1);
    out.push({ start, end: addDays(next, -1), size: 'day' });
    start = next;
  }
  const weeksEnd = addDays(weekStart(asOf), WEEKS * 7 - 1);
  while (start <= weeksEnd) {
    const end = minDay(addDays(start, 6), weeksEnd);
    out.push({ start, end, size: 'week' });
    start = addDays(end, 1);
  }
  const last = monthEnd(addMonths(asOf, months - 1));
  while (start <= last) {
    const end = monthEnd(start);
    out.push({ start, end, size: 'month' });
    start = addDays(end, 1);
  }
  return out;
}

/** One size of column for the whole ladder, each over its usual planning horizon. */
export type LadderGrain = 'day' | 'week' | 'month';
export const LADDER_BUSINESS_DAYS = 20;
export const LADDER_GRAINS: ReadonlyArray<{ key: LadderGrain; label: string; horizon: string }> = [
  { key: 'day', label: 'Daily', horizon: `the next ${LADDER_BUSINESS_DAYS} business days` },
  { key: 'week', label: 'Weekly', horizon: `the next ${WEEKS} weeks` },
  { key: 'month', label: 'Monthly', horizon: `the next ${LADDER_MONTHS} months` },
];

/**
 * The ladder's columns at one size from the As Of date: 20 business days (a day runs to the next
 * business day, so a weekend falls in Friday's), 13 weeks (the first runs from the As Of date to the
 * end of its week), or 12 calendar months (the first runs from the As Of date to the month end).
 */
export function grainSpans(asOf: string, grain: LadderGrain): BucketSpan[] {
  const out: BucketSpan[] = [];
  let start = asOf;
  if (grain === 'day') {
    for (let i = 0; i < LADDER_BUSINESS_DAYS; i += 1) {
      const next = addBusinessDays(start, 1);
      out.push({ start, end: addDays(next, -1), size: 'day' });
      start = next;
    }
    return out;
  }
  if (grain === 'week') {
    const last = addDays(weekStart(asOf), WEEKS * 7 - 1);
    while (start <= last) {
      const end = addDays(weekStart(start), 6);
      out.push({ start, end, size: 'week' });
      start = addDays(end, 1);
    }
    return out;
  }
  const last = monthEnd(addMonths(asOf, LADDER_MONTHS - 1));
  while (start <= last) {
    const end = monthEnd(start);
    out.push({ start, end, size: 'month' });
    start = addDays(end, 1);
  }
  return out;
}

export interface Bucket extends BucketSpan {
  flows: Array<FlowLine & { date: string }>;
  byKind: Record<string, number>;
  in: number; out: number; net: number; opening: number; closing: number;
  buffer: number; overBuffer: number; belowBuffer: boolean;
  /** Undrawn facility availability left after the bucket's draws and repayments: subscription lines, the rest, and both. */
  subscriptionAvailability: number; assetAvailability: number; availability: number;
  /** Commitments not yet called after the bucket's calls; null when no fund in view records its commitments. */
  uncalled: number | null;
  /** Unfunded borrower commitments left after the bucket's delayed draws, and the share of them held in reserve. */
  unfunded: number; reserve: number;
  /** Free cash over the buffer, plus facility availability and uncalled capital, less the unfunded reserve. */
  netLiquidity: number;
}
export interface LadderGaps {
  /** Positions in view the cashflow engine could not project, with their par and why. */
  skippedPositions: Array<{ id: string; par: number; reason: string }>;
  noFeeRate: string[]; noExpenseRatio: string[]; noFacilitySpread: string[];
  /** Positions with no coupon or maturity, no expected flow entered and no dividend yield: no cash is shown for them. */
  equityNothingExpected: Array<{ id: string; value: number }>;
  /** Expected flows entered on a position, dated before As Of and still marked Expected. */
  equityOverdue: Array<{ id: string; positionId: string; date: string; amount: number }>;
  /** Funds in view with unfunded borrower commitments and no Unfunded Reserve set. */
  noReservePct: string[];
}
export interface LadderView {
  opening: number; buffer: number; buckets: Bucket[];
  /** The rows the ladder draws, in order: every source and use, and a fallback row only when something falls in it. */
  rows: LadderRow[];
  /** The rows with a flow in them, in ladder order. */
  kinds: string[];
  lowest: Bucket | null; firstShortfall: Bucket | null; shortfalls: number;
  subscriptionAvailability: number; assetAvailability: number; availability: number;
  uncalled: number | null; called: number; commitments: number | null;
  /** Unfunded borrower commitments at the As Of date by fund, and each fund's reserve share (null when not set). */
  unfundedByFund: Array<{ fundId: string; unfunded: number; reservePct: number | null }>;
  unfunded: number; reserve: number;
  gaps: LadderGaps;
  /** What the projected rows assume, and the index levels held flat. */
  assumptions: string[]; indexes: Array<{ index: string; rate: number; from: number }>;
}

/**
 * The full cash ladder: every flow `flows` returns, laid into business days, weeks or months (one
 * `grain` for the whole ladder, as the Cash ladder tab shows it; without one, days then weeks then
 * months, as a deal's ladder around its close reads it), with free cash running from the unrestricted
 * bank balance, against the buffer, and below it what can still be raised (each kind of facility's
 * availability and uncalled commitments) less what must be held for unfunded borrower commitments.
 * `exclude` leaves flows out, so a deal's ladder can be read with and without the deal.
 */
export function ladderView(ctx: Ctx, scope: Scope, exclude?: (flow: FlowLine) => boolean, grain?: LadderGrain): LadderView {
  const cash = cashView(ctx, scope);
  const spans = grain ? grainSpans(ctx.asOf, grain) : ladderSpans(ctx.asOf);
  const horizonEnd = spans[spans.length - 1].end;
  const all = flows(ctx, scope, horizonEnd).filter((f) => !exclude?.(f));
  const funds = ctx.funds(scope);
  const withCommitments = [...funds].map((id) => ctx.fund.get(id)).filter((f) => f?.commitments != null);
  const commitments = withCommitments.length ? sum(withCommitments, (f) => f!.commitments) : null;
  const called = sum(ctx.book.activities.filter((a) => funds.has(a.fundId) && a.kind === 'CAPITAL_CALL' && a.status === 'FUNDED'), (a) => a.amount);
  const startUncalled = commitments == null ? null : commitments - called;
  const fin = financingView(ctx, scope);
  const startSub = sum(fin.rows.filter((r) => isSubscription(r.facility)), (r) => Math.max(0, r.availability));
  const startAsset = sum(fin.rows.filter((r) => !isSubscription(r.facility)), (r) => Math.max(0, r.availability));
  // Line parts of deal fundings draw on an asset-based facility when the funds in view have one.
  const lineFromAsset = fin.rows.some((r) => !isSubscription(r.facility));

  const unfundedByFund = [...funds].map((fundId) => {
    const fund = ctx.fund.get(fundId);
    const onPositions = sum(ctx.book.positions.filter((p) => p.fundId === fundId), (p) => p.unfunded ?? 0);
    return { fundId, unfunded: fund?.unfundedBorrower ?? onPositions, reservePct: fund?.unfundedReservePct ?? null };
  }).filter((r) => r.unfunded > 0);
  const unfundedNow = new Map(unfundedByFund.map((r) => [r.fundId, r.unfunded]));
  const reserveOf = () => sum(unfundedByFund, (r) => (r.reservePct == null ? 0 : Math.max(0, unfundedNow.get(r.fundId) ?? 0) * r.reservePct / 100));

  let running = cash.unrestricted; let sub = startSub; let asset = startAsset; let uncalled = startUncalled;
  const buckets: Bucket[] = spans.map((span) => {
    const lines = all.filter((f) => f.date >= span.start && f.date <= span.end);
    const byKind: Record<string, number> = {};
    for (const l of lines) byKind[l.kind] = (byKind[l.kind] ?? 0) + l.amount;
    const inSum = sum(lines.filter((l) => l.amount > 0), (l) => l.amount);
    const outSum = -sum(lines.filter((l) => l.amount < 0), (l) => l.amount);
    const opening = running;
    running += inSum - outSum;
    for (const l of lines) {
      if (l.kind === 'Subscription line draw') sub -= l.amount;
      else if (l.kind === 'Subscription line repayment') sub -= l.amount;
      else if (l.kind === 'Facility draw') asset -= l.amount;
      else if (l.kind === 'Funding from line') { if (lineFromAsset) asset -= l.amount; else sub -= l.amount; }
      // A repayment frees availability again; a facility repaid at its maturity ends, so it frees none.
      else if (l.kind === 'Facility repayment' && l.basis?.kind !== 'FACILITY_MATURITY') asset -= l.amount;
      else if (l.kind === 'Delayed draw') unfundedNow.set(l.fundId, (unfundedNow.get(l.fundId) ?? 0) + l.amount);
    }
    if (uncalled != null) uncalled -= (byKind['Capital call'] ?? 0) + (byKind['Funding from call'] ?? 0);
    const reserve = reserveOf();
    const unfunded = sum([...unfundedNow.values()], (v) => Math.max(0, v));
    const availability = Math.max(0, sub) + Math.max(0, asset);
    return {
      ...span, flows: lines, byKind, in: inSum, out: outSum, net: inSum - outSum, opening, closing: running,
      buffer: cash.buffer, overBuffer: running - cash.buffer, belowBuffer: running < cash.buffer,
      subscriptionAvailability: Math.max(0, sub), assetAvailability: Math.max(0, asset), availability, uncalled, unfunded, reserve,
      netLiquidity: running - cash.buffer + availability + (uncalled ?? 0) - reserve,
    };
  });
  const present = new Set(all.filter((f) => f.date <= horizonEnd).map((f) => f.kind));
  const lowest = buckets.reduce<Bucket | null>((m, b) => (!m || b.closing < m.closing ? b : m), null);
  const projection = ctx.book.projection;
  const inView = (ids: string[] | undefined) => (ids ?? []).filter((id) => funds.has(id));
  unfundedNow.clear();
  for (const r of unfundedByFund) unfundedNow.set(r.fundId, r.unfunded);
  return {
    opening: cash.unrestricted, buffer: cash.buffer, buckets,
    rows: LADDER_ROWS.filter((r) => !r.optional || present.has(r.kind)),
    kinds: [...LADDER_IN, ...LADDER_OUT].filter((k) => present.has(k)),
    lowest, firstShortfall: buckets.find((b) => b.belowBuffer) ?? null, shortfalls: buckets.filter((b) => b.belowBuffer).length,
    subscriptionAvailability: startSub, assetAvailability: startAsset, availability: startSub + startAsset,
    uncalled: startUncalled, called, commitments,
    unfundedByFund, unfunded: sum(unfundedByFund, (r) => r.unfunded), reserve: reserveOf(),
    gaps: {
      skippedPositions: (projection?.positions.skipped ?? []).filter((p) => funds.has(p.fundId)).map(({ id, par, reason }) => ({ id, par, reason })),
      equityNothingExpected: (projection?.equity?.nothingExpected ?? []).filter((p) => funds.has(p.fundId)).map(({ id, value }) => ({ id, value })),
      equityOverdue: (projection?.equity?.overdue ?? []).filter((p) => funds.has(p.fundId)).map(({ id, positionId, date, amount }) => ({ id, positionId, date, amount })),
      noFeeRate: inView(projection?.gaps.noFeeRate), noExpenseRatio: inView(projection?.gaps.noExpenseRatio),
      noFacilitySpread: (projection?.gaps.noFacilitySpread ?? []).filter((id) => { const f = ctx.facility.get(id); return !!f?.fundId && funds.has(f.fundId); }),
      noReservePct: unfundedByFund.filter((r) => r.reservePct == null).map((r) => r.fundId),
    },
    assumptions: projection?.assumptions ?? [], indexes: projection?.indexes ?? [],
  };
}

// ---------- Commitments over time ----------

export interface CommitmentMonth {
  month: string; start: string; end: string;
  cash: number; line: number; call: number; delayed: number; total: number;
  committed: number; planned: number;
  rows: FundingRow[];
}
export interface CommitmentsView {
  months: CommitmentMonth[];
  total: number; committed: number; planned: number;
  /** Fundings whose date passed and are not yet funded (not stale): counted in the first month. */
  pastDue: number;
  later: number; undated: number;
  /** Unfunded commitments on positions (revolvers, delayed draws) with no projected draw in view. */
  unscheduled: number; unfunded: number; projected: number;
  peak: CommitmentMonth | null;
}

/** What the funds in view must fund, month by month for the next 12 months, by where the money comes from. */
export function commitmentsView(ctx: Ctx, scope: Scope): CommitmentsView {
  const rows = fundingView(ctx, scope).rows.filter((r) => !r.stale);
  const first = ctx.asOf.slice(0, 7) + '-01';
  const months: CommitmentMonth[] = [];
  for (let i = 0; i < LADDER_MONTHS; i += 1) {
    const start = addMonths(first, i);
    months.push({ month: start.slice(0, 7), start, end: monthEnd(start), cash: 0, line: 0, call: 0, delayed: 0, total: 0, committed: 0, planned: 0, rows: [] });
  }
  const lastEnd = months[months.length - 1].end;
  let later = 0; let undated = 0; let pastDue = 0;
  for (const r of rows) {
    if (!r.date) { undated += r.amount; continue; }
    if (r.date > lastEnd) { later += r.amount; continue; }
    if (r.date < ctx.asOf) pastDue += r.amount;
    const m = months.find((x) => (r.date < ctx.asOf ? x === months[0] : r.date >= x.start && r.date <= x.end))!;
    m.rows.push(r);
    if (r.kind === 'DELAYED_DRAW') m.delayed += r.amount;
    else { m.cash += r.cash; m.line += r.line; m.call += r.call; }
    m.total += r.amount;
    if (r.kind === 'NEW_DEAL' && r.status === 'DRAFT') m.planned += r.amount; else m.committed += r.amount;
  }
  const unfunded = positionsView(ctx, scope).unfunded;
  const projected = sum(rows.filter((r) => r.kind === 'DELAYED_DRAW'), (r) => r.amount);
  return {
    months, total: sum(months, (m) => m.total), committed: sum(months, (m) => m.committed), planned: sum(months, (m) => m.planned),
    pastDue, later, undated, unfunded, projected, unscheduled: Math.max(0, unfunded - projected),
    peak: months.reduce<CommitmentMonth | null>((m, x) => (x.total > 0 && (!m || x.total > m.total) ? x : m), null),
  };
}

// ---------- Calendar: events and the steps that must come before them ----------

export type StepStatus = 'done' | 'overdue' | 'due' | 'upcoming' | 'unset';
export interface CalStep {
  label: string;
  /** The last day to do it, counted back from the event by the lead time. Null when the lead time is not set. */
  dueBy: string | null;
  /** Business days before the event. */
  lead: number | null;
  done: boolean;
  status: StepStatus;
  note: string;
  /** Where the lead time is recorded: the fund term it is counted from. */
  term: { fundId: string; fund: string; code: string; name: string } | null;
}
export interface CalEvent {
  id: string; date: string; kind: string; title: string;
  fundId: string; fund: string; dealId: string | null;
  amount: number | null;
  recordId: string | null; domain: string | null;
  /** The tab where the event is worked, and the tree item it is on when that is not the selection (a facility). */
  tab: string;
  item?: string;
  steps: CalStep[];
}
export interface CalendarView {
  events: CalEvent[];
  steps: Array<{ event: CalEvent; step: CalStep }>;
  overdue: number; dueSoon: number; unset: number; next30: number;
}

/** Steps due within this many business days are due soon. */
export const DUE_SOON_DAYS = 5;
/** A payment is instructed this many business days before its value date (as the Funding tab checks it). */
export const PAYMENT_LEAD = 2;

const CALL_TERM = { code: 'FUND_CALL_NOTICE_DAYS', name: 'Capital Call Notice (days)' } as const;
const LINE_TERM = { code: 'FUND_LINE_NOTICE_DAYS', name: 'Line Draw Notice (days)' } as const;

/**
 * Every dated event ahead for the funds in view, with the steps that must be done before it and the
 * last day for each: a capital call notice the fund's Capital Call Notice (days) before, a line draw
 * notice its Line Draw Notice (days) before, both in business days, and a payment two business days
 * before. A vehicle with no notice term of its own uses its parent fund's. A step whose term is not
 * set has no date and says so. With `dealId`, only that deal's fundings and delayed draws.
 */
export function calendarView(ctx: Ctx, scope: Scope, opts: { dealId?: string | null } = {}): CalendarView {
  const asOf = ctx.asOf;
  const funds = ctx.funds(scope);
  const soon = addBusinessDays(asOf, DUE_SOON_DAYS);
  const horizon = monthEnd(addMonths(asOf, LADDER_MONTHS - 1));
  const paymentFor = new Map<string, OpsPayment>();
  for (const p of ctx.book.payments) if (p.source && LIVE_PAYMENT(p)) paymentFor.set(p.source.id, p);
  const termOf = (fundId: string, which: typeof CALL_TERM | typeof LINE_TERM) => {
    for (let id: string | null = fundId, guard = 0; id && guard < 8; id = ctx.fund.get(id)?.parentId ?? null, guard += 1) {
      const f = ctx.fund.get(id);
      const days = which === CALL_TERM ? f?.callNoticeDays : f?.lineNoticeDays;
      if (days != null) return { days, term: { fundId: id, fund: f!.name, code: which.code, name: which.name } };
    }
    return { days: null, term: { fundId, fund: ctx.fundName(fundId), code: which.code, name: which.name } };
  };
  const step = (label: string, date: string, lead: number | null, done: boolean, note: string, term: CalStep['term'] = null): CalStep => {
    const dueBy = lead == null ? null : addBusinessDays(date, -lead);
    const status: StepStatus = done ? 'done' : dueBy == null ? 'unset' : dueBy < asOf ? 'overdue' : dueBy <= soon ? 'due' : 'upcoming';
    return { label, dueBy, lead, done, status, note, term };
  };
  const noticeStep = (label: string, fundId: string, which: typeof CALL_TERM | typeof LINE_TERM, date: string, done: boolean, doneNote: string) => {
    const t = termOf(fundId, which);
    const note = done ? doneNote : t.days == null ? `No ${which.name} is set for ${ctx.fundName(fundId)} or a fund above it, so there is no date to send it by.` : `${t.days} business days before, from ${t.term.fund}'s ${which.name}.`;
    return step(label, date, t.days, done, note, t.term);
  };
  const paymentStep = (date: string, sourceId: string) => {
    const p = paymentFor.get(sourceId);
    return step('Instruct the payment', date, PAYMENT_LEAD, Boolean(p), p ? `Payment ${p.reference || p.name} is ${p.status.toLowerCase()}.` : `${PAYMENT_LEAD} business days before the value date.`);
  };
  const events: CalEvent[] = [];
  const inWindow = (date: string, from = asOf) => Boolean(date) && date >= from && date <= horizon;

  for (const r of fundingView(ctx, scope).rows) {
    if (r.stale || !r.date || r.date > horizon) continue;
    if (opts.dealId && r.dealId !== opts.dealId) continue;
    if (r.kind === 'DELAYED_DRAW') {
      if (r.date < asOf) continue;
      events.push({ id: r.id, date: r.date, kind: 'Delayed draw', title: `${r.deal} delayed draw`, fundId: r.fundId, fund: r.fund, dealId: r.dealId, amount: r.amount, recordId: r.id.split('|')[0], domain: 'EXPECTED_DRAW', tab: 'funding', steps: [paymentStep(r.date, r.id.split('|')[0])] });
      continue;
    }
    const plan = ctx.book.fundings.find((x) => x.id === r.id);
    const steps: CalStep[] = [];
    if (r.call > 0) steps.push(noticeStep('Send the capital call notice', r.fundId, CALL_TERM, r.date, Boolean(plan?.callNotice), `Call notice dated ${plan?.callNotice}.`));
    if (r.line > 0) steps.push(noticeStep('Send the line draw notice', r.fundId, LINE_TERM, r.date, Boolean(plan?.lineNotice), `Draw notice dated ${plan?.lineNotice}.`));
    const firstNotice = steps.map((x) => x.dueBy).filter((d): d is string => Boolean(d)).sort()[0];
    const approved = r.status === 'APPROVED' || r.status === 'ISSUED';
    const approveBy = firstNotice ?? addBusinessDays(r.date, -PAYMENT_LEAD);
    steps.unshift({
      label: 'Approve the funding plan', dueBy: approveBy, lead: businessDaysBetween(approveBy, r.date), done: approved, term: null,
      status: approved ? 'done' : approveBy < asOf ? 'overdue' : approveBy <= soon ? 'due' : 'upcoming',
      note: approved ? 'The funding plan is approved.' : firstNotice ? 'Before the first notice goes out.' : `${PAYMENT_LEAD} business days before the close.`,
    });
    steps.push(paymentStep(r.date, r.id));
    events.push({ id: r.id, date: r.date, kind: 'Deal funding', title: `${r.deal} funding`, fundId: r.fundId, fund: r.fund, dealId: r.dealId, amount: r.amount, recordId: r.id, domain: 'DEAL_FUNDING_PLAN', tab: 'funding', steps });
  }

  if (!opts.dealId) {
    for (const a of ctx.book.activities) {
      if (!funds.has(a.fundId) || !inWindow(a.date)) continue;
      if (a.kind === 'CAPITAL_CALL' && UPCOMING_CALL.has(a.status)) {
        events.push({ id: a.id, date: a.date, kind: 'Capital call', title: a.name, fundId: a.fundId, fund: ctx.fundName(a.fundId), dealId: null, amount: a.amount, recordId: a.id, domain: 'CAPITAL_ACTIVITY', tab: 'calls', steps: [noticeStep('Send the capital call notice', a.fundId, CALL_TERM, a.date, a.status === 'ISSUED', 'The call is issued.')] });
      } else if (a.kind === 'DISTRIBUTION' && UPCOMING_DIST.has(a.status)) {
        events.push({ id: a.id, date: a.date, kind: 'Distribution', title: a.name, fundId: a.fundId, fund: ctx.fundName(a.fundId), dealId: null, amount: a.amount, recordId: a.id, domain: 'CAPITAL_ACTIVITY', tab: 'calls', steps: [paymentStep(a.date, a.id)] });
      }
    }
    for (const m of ctx.book.facilityMoves) {
      const fac = ctx.facility.get(m.facilityId);
      if (!fac?.fundId || !funds.has(fac.fundId) || m.status === 'SETTLED' || m.status === 'CANCELLED' || !inWindow(m.date)) continue;
      const draw = m.kind === 'DRAW';
      events.push({
        id: m.id, date: m.date, kind: draw ? 'Facility draw' : m.kind === 'REPAYMENT' ? 'Facility repayment' : 'Facility payment', title: `${fac.name}: ${m.name}`,
        fundId: fac.fundId, fund: ctx.fundName(fac.fundId), dealId: null, amount: m.amount, recordId: m.id, domain: 'FACILITY_DRAW', tab: 'draws', item: `facility:${fac.id}`,
        steps: [draw ? noticeStep('Send the draw notice to the agent', fac.fundId, LINE_TERM, m.date, m.status === 'NOTICED', 'The draw is noticed to the agent.') : paymentStep(m.date, m.id)],
      });
    }
    for (const c of ctx.book.certificates) {
      const fac = ctx.facility.get(c.facilityId);
      if (!fac?.fundId || !funds.has(fac.fundId) || !c.due || c.submitted || c.due > horizon || c.due < addDays(asOf, -30)) continue;
      const s = step('Submit the report to the lender', c.due, 0, false, 'Due on the report date.');
      events.push({ id: c.id, date: c.due, kind: 'Certificate', title: `${fac.name}: ${c.name}`, fundId: fac.fundId, fund: ctx.fundName(fac.fundId), dealId: null, amount: null, recordId: c.id, domain: 'BB_CERTIFICATE', tab: 'certificates', item: `facility:${fac.id}`, steps: [s] });
    }
    for (const x of ctx.book.transfers) {
      if (!ACTIVE_XFER(x) || !inWindow(x.date) || !(funds.has(x.fromId) || funds.has(x.toId))) continue;
      events.push({
        id: x.id, date: x.date, kind: 'Transfer', title: `${x.name}: ${ctx.fundName(x.fromId)} to ${ctx.fundName(x.toId)}`, fundId: funds.has(x.fromId) ? x.fromId : x.toId,
        fund: ctx.fundName(funds.has(x.fromId) ? x.fromId : x.toId), dealId: null, amount: x.amount, recordId: x.id, domain: 'FUND_TRANSFER', tab: 'forecast',
        steps: [step('Instruct it at the bank', x.date, PAYMENT_LEAD, x.status === 'INSTRUCTED', x.status === 'INSTRUCTED' ? 'Instructed at the bank.' : `${PAYMENT_LEAD} business days before the value date.`)],
      });
    }
    for (const s of suggestions(ctx, scope)) {
      const date = s.week < asOf ? asOf : s.week;
      const steps = s.action === 'CALL'
        ? [noticeStep('Send a capital call notice to cover it', s.fundId, CALL_TERM, date, false, '')]
        : s.action === 'FACILITY'
          ? [noticeStep('Send a draw notice to cover it', s.fundId, LINE_TERM, date, false, '')]
          : [step('Propose and instruct the transfer', date, PAYMENT_LEAD, false, `${PAYMENT_LEAD} business days before the week.`)];
      events.push({ id: `short|${s.fundId}`, date, kind: 'Shortfall', title: `${s.fund} below its buffer`, fundId: s.fundId, fund: s.fund, dealId: null, amount: s.shortfall, recordId: null, domain: null, tab: 'forecast', steps });
    }
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  const steps = events.flatMap((event) => event.steps.map((step) => ({ event, step })))
    .sort((a, b) => (a.step.dueBy ?? a.event.date).localeCompare(b.step.dueBy ?? b.event.date) || a.event.title.localeCompare(b.event.title));
  const open = steps.filter((x) => !x.step.done);
  return {
    events, steps,
    overdue: open.filter((x) => x.step.status === 'overdue').length,
    dueSoon: open.filter((x) => x.step.status === 'due').length,
    unset: open.filter((x) => x.step.status === 'unset').length,
    next30: events.filter((e) => e.date <= addDays(asOf, 30)).length,
  };
}

/** Business days from one day to a later one. */
export function businessDaysBetween(from: string, to: string): number {
  let n = 0;
  for (let d = from; d < to; d = addBusinessDays(d, 1)) n += 1;
  return n;
}

// ---------- One deal's funding ----------

export interface DealFundLadder {
  fundId: string; fund: string; close: string | null;
  /** The deal's net effect on the fund's free cash: the cash part of its funding and delayed draws. */
  dealCash: number;
  buffer: number;
  before: number | null; after: number | null;
  /** The lowest free cash from the close to eight weeks after it, with the deal and without it. */
  lowestWith: number | null; lowestWithout: number | null;
  lowestWeek: string | null;
  /** The deal takes the fund below its buffer where it would not be without it. */
  pushesBelow: boolean;
  belowAnyway: boolean;
}
export interface DealFundingView {
  rows: FundingRow[];
  total: number; cash: number; line: number; call: number; notReady: number;
  calendar: CalendarView;
  ladders: DealFundLadder[];
}

/** A deal's funding, read from a book of the deal's funds: each fund's split and readiness, the deal's calendar, and each fund's ladder around the close. */
export function dealFundingView(ctx: Ctx, dealId: string): DealFundingView {
  const firm: Scope = { kind: 'firm' };
  const rows = fundingView(ctx, firm).rows.filter((r) => r.dealId === dealId)
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.fund.localeCompare(b.fund));
  const ladders: DealFundLadder[] = [];
  // A fund whose only plans are past their close has nothing to fund, so it has no ladder.
  for (const fundId of [...new Set(rows.filter((r) => !r.stale).map((r) => r.fundId))]) {
    const scope: Scope = { kind: 'fund', id: fundId };
    const mine = rows.filter((r) => r.fundId === fundId && !r.stale);
    const close = mine.map((r) => r.date).filter(Boolean).sort()[0] || null;
    const withDeal = ladderView(ctx, scope);
    const without = ladderView(ctx, scope, (f) => f.dealId === dealId);
    const dealCash = sum(mine, (r) => r.cash);
    const at = close ? withDeal.buckets.findIndex((b) => close >= b.start && close <= b.end) : -1;
    const inRange = (l: LadderView) => (at < 0 ? [] : l.buckets.filter((b) => b.end >= close! && b.start <= addDays(close!, 56)));
    const lowW = inRange(withDeal).reduce<Bucket | null>((m, b) => (!m || b.closing < m.closing ? b : m), null);
    const lowO = inRange(without).reduce<Bucket | null>((m, b) => (!m || b.closing < m.closing ? b : m), null);
    ladders.push({
      fundId, fund: ctx.fundName(fundId), close, dealCash, buffer: withDeal.buffer,
      before: at < 0 ? null : at === 0 ? withDeal.opening : withDeal.buckets[at - 1].closing,
      after: at < 0 ? null : withDeal.buckets[at].closing,
      lowestWith: lowW?.closing ?? null, lowestWithout: lowO?.closing ?? null, lowestWeek: lowW?.start ?? null,
      pushesBelow: Boolean(lowW && lowO && lowW.closing < withDeal.buffer && lowO.closing >= withDeal.buffer),
      belowAnyway: Boolean(lowO && lowO.closing < withDeal.buffer),
    });
  }
  const live = rows.filter((r) => !r.stale);
  return {
    rows, total: sum(live, (r) => r.amount), cash: sum(live, (r) => r.cash), line: sum(live, (r) => r.line), call: sum(live, (r) => r.call),
    notReady: live.filter((r) => !r.ready).length,
    calendar: calendarView(ctx, firm, { dealId }),
    ladders,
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
  for (const r of cashRecView(ctx, scope).rows) {
    if (r.rec.error || r.rec.tied) continue;
    const open = r.rec.openFlows + r.rec.openTxns;
    const parts = [r.rec.proposed ? `${r.rec.proposed} proposed pair${r.rec.proposed === 1 ? '' : 's'} to review` : '', open ? `${open} open item${open === 1 ? '' : 's'}` : ''].filter(Boolean);
    items.push({ tab: 'cashRec', item: `fund:${r.rec.fundId}`, text: `${r.fund}: cash does not tie to the bank${parts.length ? ` (${parts.join(', ')})` : ''}`, tone: 'watch', when: r.rec.periodEnd || asOf });
  }
  const cash = cashView(ctx, scope);
  for (const r of cash.rows) if (r.stale) items.push({ tab: 'cash', item: key, text: `${r.account.name}: ${r.account.balanceDate ? `balance from ${r.account.balanceDate}` : 'no balance'}`, tone: 'watch', when: r.account.balanceDate ?? asOf });
  return items.sort((a, b) => (a.tone === b.tone ? a.when.localeCompare(b.when) : a.tone === 'breach' ? -1 : 1));
}
