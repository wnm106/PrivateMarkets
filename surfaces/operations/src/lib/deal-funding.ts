/**
 * Fundings by deal: each deal the funds are allocated to, with every fund's share under it, and
 * whether that share is set up to fund. Server-safe (no React): the Fundings tab draws from it and
 * read_surface tells the assistant from the same functions (publish.ts).
 *
 * An allocation is what the deal page saved for a fund (book.allocations). A funding plan
 * (DEAL_FUNDING_PLAN) says how a fund pays its share: from cash, a leverage line or a capital call.
 * A plan may sit on the fund that holds the allocation or on a fund above it (a sleeve's parent);
 * each allocation is paid by the plan of the nearest fund up its family that has one for the deal.
 *
 * Nothing here names a fund, a deal or a stage: confirmed comes from the book, which reads it from
 * the deal's stage the way the deal page books an allocation.
 */
import type { OpsFunding } from './data';
import { addDays, addBusinessDays, cashView, Ctx, daysBetween, facilityView, fundingView, STALE_DAYS, type FundingRow, type Scope } from './view';

/** A plan within this share of its allocation (or a dollar) covers it. */
export const COVER_TOLERANCE = 0.005;
/** Deals not yet confirmed are listed when they close within this many days, or have no close date. */
export const PIPELINE_DAYS = 120;
/** A confirmed share with no plan is blocking this many business days before the close. */
export const SETUP_BLOCKING_DAYS = 5;

const ENDED = new Set(['WITHDRAWN', 'CANCELLED']);
const sum = <T,>(rows: readonly T[], pick: (row: T) => number) => rows.reduce((total, row) => total + pick(row), 0);

export type LineState = 'NO_PLAN' | 'MISMATCH' | 'NOT_READY' | 'READY' | 'FUNDED' | 'STALE' | 'PIPELINE';

export const LINE_STATE_TEXT: Record<LineState, string> = {
  NO_PLAN: 'No funding plan', MISMATCH: 'Plan differs from allocation', NOT_READY: 'Not ready', READY: 'Ready',
  FUNDED: 'Funded', STALE: 'Past close date', PIPELINE: 'Not confirmed',
};

/** How a fund would pay an amount: free cash first, then line availability, then a capital call. */
export interface Split {
  cash: number; line: number; call: number;
  /** What each source had to give at the time: free cash left after earlier fundings, line availability left. */
  freeCash: number; lineAvailable: number;
  /** The facilities whose availability the line part counts on. */
  facilities: string[];
  /** The fund (or a fund in its family) records investor commitments to call. */
  canCall: boolean;
}

export interface FundingLine {
  key: string;
  dealId: string;
  /** The fund that pays: the plan's fund, or (with no plan) the fund that holds the allocation. */
  fundId: string;
  fund: string;
  /** The funds whose allocations this line pays, with each share. */
  holders: Array<{ fundId: string; fund: string; atClose: number; unfunded: number; proposals: string[] }>;
  allocated: number;
  unfunded: number;
  plan: OpsFunding | null;
  planned: number;
  /** allocated − planned, when there is a plan. */
  gap: number | null;
  /** The readiness row the Funding checks work out for the plan. */
  row: FundingRow | null;
  state: LineState;
  /** What Set up funding proposes for a line with no plan, or the rest of a plan short of its allocation. */
  proposal: Split | null;
}

export interface DealFunding {
  dealId: string;
  deal: string;
  stage: string | null;
  closeDate: string;
  confirmed: boolean;
  /** Business days from the As Of date to the close (negative once passed); null with no close date. */
  daysToClose: number | null;
  lines: FundingLine[];
  allocated: number;
  planned: number;
  /** Lines with no plan, or a plan that differs from the allocation, on a confirmed deal. */
  toSetUp: number;
  notReady: number;
  state: LineState;
}

export interface DealFundingDesk {
  deals: DealFunding[];
  toSetUp: number;
  /** Confirmed shares with no plan closing within SETUP_BLOCKING_DAYS business days (or already past). */
  toSetUpBlocking: number;
  notReady: number;
  pipeline: number;
  pipelineDeals: number;
  delayedDraws: FundingRow[];
  due7: number; due30: number;
  /** Confirmed shares still to fund whose deal closes within 7 and 30 days: the plan, or the allocation where larger or with no plan. */
  closing7: number; closing30: number;
}

/** A line's amount still to fund: the larger of its allocation and its plan. */
export const toFund = (l: FundingLine) => Math.max(l.allocated, l.planned);

/** Confirmed shares not yet funded whose deal closes from the As Of date to `days` after it. */
export function closingLines(deals: readonly DealFunding[], asOf: string, days: number): Array<{ deal: DealFunding; line: FundingLine }> {
  const end = addDays(asOf, days);
  return deals.filter((d) => d.confirmed && d.closeDate && d.closeDate >= asOf && d.closeDate <= end)
    .flatMap((d) => d.lines.filter((l) => l.state !== 'FUNDED' && l.state !== 'STALE').map((l) => ({ deal: d, line: l })));
}

const businessDaysTo = (from: string, to: string) => {
  if (to === from) return 0;
  const sign = to > from ? 1 : -1;
  let n = 0;
  for (let d = from; sign > 0 ? d < to : d > to; d = addDays(d, sign)) {
    const w = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (w !== 0 && w !== 6) n += sign;
  }
  return n;
};

/** The funds above a fund, nearest first. */
export function ancestors(ctx: Ctx, fundId: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([fundId]);
  let at = ctx.fund.get(fundId)?.parentId ?? null;
  while (at && !seen.has(at) && ctx.fund.has(at)) { out.push(at); seen.add(at); at = ctx.fund.get(at)?.parentId ?? null; }
  return out;
}

/** Investor commitments recorded on a fund, its vehicles or the funds above it. */
export function canCallFrom(ctx: Ctx, fundId: string): boolean {
  const commitments = ctx.book.commitments ?? [];
  const family = new Set([...ctx.family(fundId), ...ancestors(ctx, fundId)]);
  return commitments.some((c) => family.has(c.fundId)) || [...family].some((id) => (ctx.fund.get(id)?.commitments ?? 0) > 0);
}

/**
 * How a fund would pay `amount` on `date`: its free cash (unrestricted available less its buffer,
 * across its own family) less the cash parts of its live plans dated on or before, then the
 * availability left on its own facilities and those of the funds above it, less the line parts of
 * those plans, then a capital call for the rest.
 */
export function proposeSplit(ctx: Ctx, fundId: string, amount: number, date: string): Split {
  const funding = fundingView(ctx, { kind: 'firm' });
  const family = new Set(ctx.family(fundId));
  const before = funding.rows.filter((r) => !r.stale && family.has(r.fundId) && (!date || !r.date || r.date <= date));
  const freeCash = Math.max(0, cashView(ctx, { kind: 'fund', id: fundId }).free - sum(before, (r) => r.cash));
  const lineFunds = new Set([...family, ...ancestors(ctx, fundId)]);
  const facilities = ctx.book.facilities.filter((f) => f.fundId && lineFunds.has(f.fundId));
  const usedLine = sum(funding.rows.filter((r) => !r.stale && lineFunds.has(r.fundId)), (r) => r.line);
  const lineAvailable = Math.max(0, sum(facilities, (f) => Math.max(0, facilityView(ctx, f).availability)) - usedLine);
  const want = Math.max(0, amount);
  const cash = Math.min(want, freeCash);
  const line = Math.min(want - cash, lineAvailable);
  const call = Math.max(0, want - cash - line);
  const round = (v: number) => Math.round(v * 100) / 100;
  return { cash: round(cash), line: round(line), call: round(call), freeCash, lineAvailable, facilities: facilities.map((f) => f.name), canCall: canCallFrom(ctx, fundId) };
}

const covers = (planned: number, allocated: number) => Math.abs(planned - allocated) <= Math.max(1, allocated * COVER_TOLERANCE);

/** Every deal with an allocation or a live funding plan in view, with each fund's line under it. */
export function dealFundingDesk(ctx: Ctx, scope: Scope): DealFundingDesk {
  const asOf = ctx.asOf;
  const inView = ctx.funds(scope);
  const readiness = new Map(fundingView(ctx, { kind: 'firm' }).rows.filter((r) => r.kind === 'NEW_DEAL').map((r) => [r.id, r]));
  const allocations = ctx.book.allocations ?? [];
  const dealIds = [...new Set([...allocations.map((a) => a.dealId), ...ctx.book.fundings.filter((x) => x.dealId).map((x) => x.dealId as string)])];
  const deals: DealFunding[] = [];

  for (const dealId of dealIds) {
    const allocs = allocations.filter((a) => a.dealId === dealId);
    const plans = ctx.book.fundings.filter((x) => x.dealId === dealId && !ENDED.has(x.status));
    if (!allocs.length && !plans.length) continue;
    const deal = allocs[0]?.dealName ?? plans[0]?.dealName ?? 'Deal';
    const stage = allocs[0]?.dealStage ?? plans[0]?.dealStage ?? null;
    const closeDate = allocs[0]?.closeDate || plans[0]?.closeDate || '';
    // A deal with plans and no saved allocation is treated as confirmed: someone set up its funding.
    const confirmed = allocs.length ? allocs[0].confirmed : true;
    const planOf = new Map<string, OpsFunding>();
    for (const p of plans) if (!planOf.has(p.fundId)) planOf.set(p.fundId, p);

    // Each allocation goes to the plan of the nearest fund up its family that has one, else stands on its own.
    const lineAt = new Map<string, FundingLine>();
    const lineFor = (fundId: string): FundingLine => {
      let line = lineAt.get(fundId);
      if (!line) {
        const plan = planOf.get(fundId) ?? null;
        line = {
          key: `${dealId}|${fundId}`, dealId, fundId, fund: ctx.fundName(fundId), holders: [], allocated: 0, unfunded: 0, plan,
          planned: plan ? plan.cash + plan.line + plan.call : 0, gap: null, row: plan ? readiness.get(plan.id) ?? null : null, state: 'NO_PLAN', proposal: null,
        };
        lineAt.set(fundId, line);
      }
      return line;
    };
    for (const a of allocs) {
      const payer = [a.fundId, ...ancestors(ctx, a.fundId)].find((id) => planOf.has(id)) ?? a.fundId;
      const line = lineFor(payer);
      line.holders.push({ fundId: a.fundId, fund: ctx.fundName(a.fundId), atClose: a.atClose, unfunded: a.unfunded, proposals: a.proposals });
      line.allocated += a.atClose;
      line.unfunded += a.unfunded;
    }
    for (const p of plans) lineFor(p.fundId);

    const stale = Boolean(closeDate) && closeDate < addDays(asOf, -STALE_DAYS);
    const lines = [...lineAt.values()].filter((l) => inView.has(l.fundId) || l.holders.some((h) => inView.has(h.fundId)));
    for (const l of lines) {
      if (l.plan) l.gap = l.allocated - l.planned;
      if (!confirmed) l.state = 'PIPELINE';
      else if (l.plan?.status === 'FUNDED') l.state = 'FUNDED';
      else if (stale) l.state = 'STALE';
      else if (!l.plan) l.state = 'NO_PLAN';
      else if (l.holders.length && !covers(l.planned, l.allocated)) l.state = 'MISMATCH';
      else l.state = l.row?.ready ? 'READY' : 'NOT_READY';
      const need = !l.plan ? l.allocated : l.state === 'MISMATCH' ? Math.max(0, l.allocated - l.planned) : 0;
      if ((l.state === 'NO_PLAN' || l.state === 'MISMATCH' || l.state === 'PIPELINE') && need > 0) l.proposal = proposeSplit(ctx, l.fundId, need, closeDate);
    }
    lines.sort((a, b) => a.fund.localeCompare(b.fund));
    if (!lines.length) continue;

    // Keep what ops still has to act on: a live plan, a confirmed share still to fund, or a deal coming up.
    const live = lines.some((l) => l.plan && l.plan.status !== 'FUNDED');
    const openShare = confirmed && !stale && lines.some((l) => l.state === 'NO_PLAN' || l.state === 'MISMATCH');
    const coming = !confirmed && (!closeDate || daysBetween(asOf, closeDate) <= PIPELINE_DAYS) && (!closeDate || closeDate >= addDays(asOf, -STALE_DAYS));
    const recentFunded = lines.some((l) => l.state === 'FUNDED') && Boolean(closeDate) && closeDate >= addDays(asOf, -STALE_DAYS);
    if (!live && !openShare && !coming && !recentFunded) continue;

    const order: LineState[] = ['NO_PLAN', 'MISMATCH', 'NOT_READY', 'STALE', 'PIPELINE', 'READY', 'FUNDED'];
    const state = order.find((s) => lines.some((l) => l.state === s)) ?? 'READY';
    deals.push({
      dealId, deal, stage, closeDate, confirmed,
      daysToClose: closeDate ? businessDaysTo(asOf, closeDate) : null,
      lines,
      allocated: sum(lines, (l) => l.allocated), planned: sum(lines, (l) => l.planned),
      toSetUp: lines.filter((l) => l.state === 'NO_PLAN' || l.state === 'MISMATCH').length,
      notReady: lines.filter((l) => l.state === 'NOT_READY').length,
      state,
    });
  }
  const rank = (d: DealFunding) => (d.toSetUp ? 0 : d.notReady ? 1 : d.state === 'STALE' ? 4 : d.confirmed ? 2 : 3);
  deals.sort((a, b) => rank(a) - rank(b) || (a.closeDate || '9999').localeCompare(b.closeDate || '9999') || a.deal.localeCompare(b.deal));

  const funding = fundingView(ctx, scope);
  const delayedDraws = funding.rows.filter((r) => r.kind === 'DELAYED_DRAW');
  const soon = addBusinessDays(asOf, SETUP_BLOCKING_DAYS);
  const confirmedDeals = deals.filter((d) => d.confirmed);
  return {
    deals,
    toSetUp: sum(confirmedDeals, (d) => d.toSetUp),
    toSetUpBlocking: sum(confirmedDeals.filter((d) => !d.closeDate || d.closeDate <= soon), (d) => d.toSetUp),
    notReady: sum(deals, (d) => d.notReady),
    pipeline: sum(deals.filter((d) => !d.confirmed), (d) => d.allocated),
    pipelineDeals: deals.filter((d) => !d.confirmed).length,
    delayedDraws,
    due7: funding.due7, due30: funding.due30,
    closing7: sum(closingLines(deals, asOf, 7), (x) => toFund(x.line)),
    closing30: sum(closingLines(deals, asOf, 30), (x) => toFund(x.line)),
  };
}
