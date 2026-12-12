/**
 * The Overview tab that each level of the Accounting page opens on: a book's GAV story with each
 * position's contribution, a position's value, P&L, what it accrues at and what happened to it, and a
 * facility's economics across its holders with its key activity (draws, paydowns, contract rolls).
 * Built from the same rolls and tab data the other tabs draw, so every figure here is one the deeper
 * tabs show in detail. Pure: no React, no reads. See docs/INVESTMENT_ACCOUNTING.md, "The landing view".
 */

import { cents, money } from './money';
import { PNL_GROUPS, type BalanceKey, type MoveColumn, type PositionRoll } from './rollforward';

/** What GAV is made of here: the investments at fair value and the income accrued on them. */
export const GAV_PARTS: readonly BalanceKey[] = ['cost', 'amortization', 'unrealized', 'interestReceivable', 'interestReserve', 'pikReceivable', 'feeReceivable'];

export const BRIDGE_LABELS = {
  opening: 'Opening GAV',
  broughtIn: 'Brought in',
  invested: 'Invested',
  returned: 'Sold and repaid',
  earned: 'Income earned',
  collected: 'Income collected',
  revalued: 'Revalued',
  other: 'Other',
  closing: 'Closing GAV',
} as const;
export type BridgeKey = keyof typeof BRIDGE_LABELS;

type RollLike = Pick<PositionRoll, 'balances' | 'pnl' | 'pnlTotal'>;

const balance = (roll: RollLike, key: BalanceKey) => roll.balances.find((row) => row.key === key);
const opening = (roll: RollLike, key: BalanceKey) => balance(roll, key)?.opening ?? 0;
const closing = (roll: RollLike, key: BalanceKey) => balance(roll, key)?.closing ?? 0;
const move = (roll: RollLike, key: BalanceKey, column: MoveColumn) => balance(roll, key)?.moves[column] ?? 0;
const sumParts = (pick: (key: BalanceKey) => number) => money(GAV_PARTS.reduce((sum, key) => sum + pick(key), 0));

/** GAV at each end: fair value (cost, amortization, unrealized) plus interest, PIK and fee receivable. */
export function gavOf(roll: RollLike) {
  return { opening: sumParts((key) => opening(roll, key)), closing: sumParts((key) => closing(roll, key)) };
}

/**
 * GAV from opening to closing by what moved it. PIK capitalized moves the PIK receivable into cost and
 * leaves GAV where it was, so it is taken out of both Invested and Income collected.
 */
export function gavBridge(roll: RollLike) {
  const column = (name: MoveColumn) => sumParts((key) => move(roll, key, name));
  const pikCapitalized = money(-move(roll, 'pikReceivable', 'received'));
  const gav = gavOf(roll);
  const steps: Record<BridgeKey, number> = {
    opening: gav.opening,
    broughtIn: column('broughtIn'),
    invested: money(column('added') - pikCapitalized),
    returned: column('relieved'),
    earned: money(column('accrued') + column('amortized')),
    collected: money(column('received') + pikCapitalized),
    revalued: column('revalued'),
    other: column('other'),
    closing: gav.closing,
  };
  const moved = (['broughtIn', 'invested', 'returned', 'earned', 'collected', 'revalued', 'other'] as BridgeKey[]).reduce((sum, key) => sum + steps[key], 0);
  return {
    steps: (Object.keys(BRIDGE_LABELS) as BridgeKey[])
      .filter((key) => key === 'opening' || key === 'closing' || cents(steps[key]) !== 0)
      .map((key) => ({ key, label: BRIDGE_LABELS[key], amount: steps[key], total: key === 'opening' || key === 'closing' })),
    pikCapitalized,
    check: money(steps.closing - steps.opening - moved),
  };
}

/** P&L by the groups a fund accountant reads, leaving out groups with nothing in them (Interest income always shows). */
export function pnlByGroup(roll: RollLike) {
  const rows = [...PNL_GROUPS, { key: 'other', label: 'Other' }].map((group) => ({ key: group.key, label: group.label, amount: money(roll.pnl[group.key] || 0) }));
  return rows.filter((row) => row.key === 'interest' || cents(row.amount) !== 0);
}

const INCOME_GROUPS = ['interest', 'pik', 'amortization', 'fees'];
/** Income (interest, PIK, accretion, fees) against gains and losses (realized, unrealized, FX) and the rest. */
export function incomeAndGains(roll: RollLike) {
  const income = money(INCOME_GROUPS.reduce((sum, key) => sum + (roll.pnl[key] || 0), 0));
  return { income, gains: money(roll.pnlTotal - income) };
}

/** Days from one date to another, both counted. */
export function daysIn(from: string, to: string): number {
  return Math.max(1, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1);
}

const pct = (value: number, base: number) => (cents(base) === 0 ? null : Math.round((value / base) * 1e6) / 1e4);
/** A period return over the GAV the period opened on, and that return a year at the same pace (simple). */
export function returnOn(pnl: number, base: number, days: number) {
  const period = pct(pnl, base);
  return { periodPct: period, annualizedPct: period == null ? null : Math.round(((period * 365) / days) * 100) / 100 };
}

// -------------------------------------------------------------------------------------------------
// A book

export const BOOK_OVERVIEW_INFO = {
  label: 'Overview',
  purpose:
    "The book's GAV story for the period: what it opened and closed at, what moved it (investing, sales and paydowns, income earned and collected, revaluation), its P&L by cause and the return on opening GAV, and each position's contribution to that P&L and its share of GAV. Choose a position to drill into its accrual terms, activity and trial balance.",
  howToRead:
    "GAV here is gross asset value of the investments: fair value (cost plus accretion plus unrealized) plus interest, PIK and fee receivable, at the end of each day of the period, from the same position roll-forward as the Positions and Roll-forward tabs; the book's cash and its borrowings are not in it. Income earned is interest, PIK and fees accrued plus discount accreted; Income collected is interest and fees received (negative), with PIK capitalized taken out of both Invested and Income collected since it leaves GAV unchanged. Sold and repaid is the carrying value relieved: proceeds less the realized gain. Contribution is a position's P&L over the book's opening GAV, in basis points, and the contributions add up to the book's return. Return is P&L over opening GAV; annualized is that return times 365 over the period's days, not compounded. A position opened in the period has no opening GAV and so no return of its own. On the Cash basis there is no accrued income or unrealized, so GAV is cost.",
} as const;

export interface BookOverviewInput {
  book: string;
  basis: string;
  from: string;
  to: string;
  /** Each position's roll, borrowing facilities left out, and the book's name for it. */
  rolls: Array<{ roll: PositionRoll; name: string }>;
  total: RollLike;
  /** What the book owes its credit facilities at the end, if it borrows. */
  borrowings: number | null;
  status: { lockedThrough: string | null; lastRun: string | null; eventsSinceRun: number; flags: number; blocking: number; nextStep: string };
  /** The book's Daily P&L by day, for the trend. */
  days: Array<{ date: string; reported: number }>;
}

const POSITION_CAP = 60;

export function bookOverviewData(input: BookOverviewInput) {
  const gav = gavOf(input.total);
  const days = daysIn(input.from, input.to);
  const bridge = gavBridge(input.total);
  const split = incomeAndGains(input.total);
  const accrued = money(move(input.total, 'interestReceivable', 'accrued') + move(input.total, 'pikReceivable', 'accrued') + move(input.total, 'feeReceivable', 'accrued'));
  const positions = input.rolls
    .map(({ roll, name }) => {
      const own = gavOf(roll);
      const parts = incomeAndGains(roll);
      return {
        positionId: roll.positionId,
        position: name,
        par: closing(roll, 'par'),
        fairValue: closing(roll, 'fairValue'),
        accruedIncome: money(closing(roll, 'interestReceivable') + closing(roll, 'pikReceivable') + closing(roll, 'feeReceivable')),
        openingGav: own.opening,
        gav: own.closing,
        gavSharePct: pct(own.closing, gav.closing),
        income: parts.income,
        gains: parts.gains,
        pnl: roll.pnlTotal,
        contributionBps: gav.opening ? Math.round((roll.pnlTotal / gav.opening) * 1e6) / 100 : null,
        pnlSharePct: pct(roll.pnlTotal, input.total.pnlTotal),
        returnPct: returnOn(roll.pnlTotal, own.opening, days).periodPct,
      };
    })
    .sort((a, b) => b.pnl - a.pnl || b.gav - a.gav || a.position.localeCompare(b.position));
  let cumulative = 0;
  const trend = input.days.map((day) => {
    cumulative = money(cumulative + day.reported);
    return { date: day.date, pnl: day.reported, cumulative };
  });
  return {
    book: input.book,
    basis: input.basis,
    period: { from: input.from, to: input.to, days },
    gav: {
      opening: gav.opening,
      closing: gav.closing,
      change: money(gav.closing - gav.opening),
      fairValue: closing(input.total, 'fairValue'),
      accruedIncome: money(closing(input.total, 'interestReceivable') + closing(input.total, 'pikReceivable') + closing(input.total, 'feeReceivable')),
      par: closing(input.total, 'par'),
      borrowings: input.borrowings,
    },
    bridge: bridge.steps,
    bridgeCheck: bridge.check,
    pikCapitalized: bridge.pikCapitalized,
    pnl: {
      total: input.total.pnlTotal,
      income: split.income,
      gains: split.gains,
      byCause: pnlByGroup(input.total),
      return: returnOn(input.total.pnlTotal, gav.opening, days),
    },
    accrual: {
      accrued,
      accretion: move(input.total, 'amortization', 'amortized'),
      collected: money(-(move(input.total, 'interestReceivable', 'received') + move(input.total, 'feeReceivable', 'received'))),
      pikCapitalized: bridge.pikCapitalized,
      receivable: money(closing(input.total, 'interestReceivable') + closing(input.total, 'pikReceivable') + closing(input.total, 'feeReceivable')),
      perDay: money((accrued + move(input.total, 'amortization', 'amortized')) / days),
      days,
    },
    trend,
    positionCount: positions.length,
    positions: positions.slice(0, POSITION_CAP),
    positionsLeftOut: Math.max(0, positions.length - POSITION_CAP),
    topContributors: positions.filter((row) => row.pnl > 0).slice(0, 3).map((row) => row.position),
    detractors: positions.filter((row) => row.pnl < 0).slice(-3).reverse().map((row) => row.position),
    status: input.status,
  };
}

// -------------------------------------------------------------------------------------------------
// A position

export const POSITION_OVERVIEW_INFO = {
  label: 'Overview',
  purpose:
    "The position at a glance: its GAV and what moved it, its P&L by cause and return, what it accrues at now and per day, the interest due and received, its key activity in the period, and its trial balance, each with the tab that shows it in full.",
  howToRead:
    "GAV is fair value plus interest, PIK and fee receivable, as on the book's Overview, and the bridge reads the same way. Accruing per day is the latest accrual stretch's interest and PIK over its days. Key activity is every entry on the position other than the daily accrual, newest first: trades, draws, paydowns, interest and PIK received, marks. The trial balance lists the accounts the position posts to with their closing balances, debit positive and credit negative. Return is P&L over opening GAV; a position opened in the period has none.",
} as const;

export interface PositionOverviewInput {
  position: string;
  book: string;
  basis: string;
  from: string;
  to: string;
  roll: RollLike;
  current: { rate: string; allInRatePct: number | null; pikRatePct: number | null; dayCount: string; term: string; source: string | null; accruing: boolean; note: string | null } | null;
  facility: string | null;
  lastAccrual: { date: string; through: string; days: number; accrued: number; pik: number; face: number } | null;
  payments: Array<{ from: string; through: string; payDate: string; accrued: number; received: number; difference: number; status: string }>;
  stillOwed: number;
  owedBack: number;
  entries: Array<{ entryId?: string; date: string; description: string; status: string; cash: number; cost: number; pnl: number }>;
  accounts: Array<{ account: string; name: string; heading: boolean; closing: number; opening: number }>;
  onFile: Array<{ balance: string; ours: number; onFile: number | null; difference: number | null }>;
}

export function positionOverviewData(input: PositionOverviewInput) {
  const gav = gavOf(input.roll);
  const days = daysIn(input.from, input.to);
  const bridge = gavBridge(input.roll);
  const split = incomeAndGains(input.roll);
  const due = input.payments.filter((payment) => payment.payDate <= input.to);
  const next = input.payments.filter((payment) => payment.payDate > input.to).sort((a, b) => a.payDate.localeCompare(b.payDate))[0] || null;
  const entries = [...input.entries].sort((a, b) => b.date.localeCompare(a.date));
  const accounts = input.accounts.filter((row) => !row.heading && (cents(row.closing) !== 0 || cents(row.opening) !== 0));
  return {
    position: input.position,
    book: input.book,
    basis: input.basis,
    facility: input.facility,
    period: { from: input.from, to: input.to, days },
    value: {
      par: closing(input.roll, 'par'),
      amortizedCost: closing(input.roll, 'amortizedCost'),
      unrealized: closing(input.roll, 'unrealized'),
      fairValue: closing(input.roll, 'fairValue'),
      interestReceivable: closing(input.roll, 'interestReceivable'),
      pikReceivable: closing(input.roll, 'pikReceivable'),
      openingGav: gav.opening,
      gav: gav.closing,
    },
    bridge: bridge.steps,
    bridgeCheck: bridge.check,
    pnl: { total: input.roll.pnlTotal, income: split.income, gains: split.gains, byCause: pnlByGroup(input.roll), return: returnOn(input.roll.pnlTotal, gav.opening, days) },
    accruing: {
      ...(input.current || { rate: null, allInRatePct: null, pikRatePct: null, dayCount: null, term: null, source: null, accruing: false, note: 'No terms in force at the end day.' }),
      perDay: input.lastAccrual && input.lastAccrual.days ? money((input.lastAccrual.accrued + input.lastAccrual.pik) / input.lastAccrual.days) : null,
      perDayOn: input.lastAccrual ? { from: input.lastAccrual.date, through: input.lastAccrual.through, face: input.lastAccrual.face, accrued: input.lastAccrual.accrued, pik: input.lastAccrual.pik, days: input.lastAccrual.days } : null,
      // From the roll, as the bridge and the P&L read them.
      accrued: move(input.roll, 'interestReceivable', 'accrued'),
      pikAccrued: move(input.roll, 'pikReceivable', 'accrued'),
      amortized: move(input.roll, 'amortization', 'amortized'),
    },
    interest: {
      due: due.length,
      settled: due.filter((payment) => cents(payment.difference) === 0).length,
      stillOwed: input.stillOwed,
      owedBack: input.owedBack,
      next: next ? { payDate: next.payDate, accrued: next.accrued, for: `${next.from} to ${next.through}` } : null,
      latest: due.sort((a, b) => b.payDate.localeCompare(a.payDate))[0] || null,
    },
    keyActivity: entries.slice(0, 12),
    activityCount: entries.length,
    trialBalance: accounts.slice(0, 20).map((row) => ({ account: row.account, name: row.name, opening: row.opening, closing: row.closing })),
    trialBalanceTies: cents(accounts.reduce((sum, row) => sum + row.closing, 0)) === 0,
    differencesOnFile: input.onFile.filter((row) => row.difference != null && Math.abs(row.difference) >= 1).map((row) => ({ balance: row.balance, difference: row.difference })),
  };
}

// -------------------------------------------------------------------------------------------------
// A facility

export const FACILITY_OVERVIEW_INFO = {
  label: 'Overview',
  purpose:
    "The facility's economics across every book that holds it: the global facility's size and our share, what we hold, the rate it accrues at and the contract in force, the next roll, its P&L by cause and return, and the key activity in the period (draws, paydowns, contract rolls, rate sets, PIK, interest received) with the holders it was split to.",
  howToRead:
    "Global is the facility as a whole, across every lender: its funded outstanding on file (Current Outstanding Amount on the facility, read at the end day as known on the Knowledge date), else the Amount on the contract in force, flagged; our share is our holders' par over it, and the rest is held outside the platform by other lenders (the Global tab tells it in full). Every other figure is ours, the holders' books added up, as on the Accruals and Roll-forward tabs. GAV is fair value plus interest, PIK and fee receivable. A contract roll is a contract starting in the period: the contract it replaced ends the day before, the rate set is the new contract's rate, and globalChange is the change in the facility's Amount at the roll (a global paydown when negative, an upsize when positive). The next roll is the end of the contract in force, or the next contract on file to start. Each other activity row is one kind of entry on one day, added up across the holders' books: face moved, cash in (positive) or out, and P&L. Commitment is our par plus the unfunded commitment on file for each holder.",
} as const;

export interface FacilityOverviewInput {
  facility: string;
  basis: string;
  from: string;
  to: string;
  total: RollLike;
  holders: Array<{ book: string; position: string; positionId: string; bookId: string; roll: RollLike | null; rate: string | null; allInRatePct: number | null; unfunded: number | null }>;
  contracts: Array<{ id: string; name: string; kind: string; from: string | null; to: string | null; rate: string; amount: number | null }>;
  transactions: Array<{ entryId?: string; date: string; type: string; positionId: string | null; face: number | null; cash: number; pnl: number }>;
  accrued: number;
  pikAccrued: number;
  received: number;
  receivable: number;
}

const ACTIVITY_CAP = 40;

export function facilityOverviewData(input: FacilityOverviewInput) {
  const gav = gavOf(input.total);
  const days = daysIn(input.from, input.to);
  const split = incomeAndGains(input.total);
  const par = closing(input.total, 'par');
  const unfunded = money(input.holders.reduce((sum, holder) => sum + (holder.unfunded || 0), 0));
  const priced = input.contracts.filter((contract) => contract.kind !== 'ADJUSTMENT').sort((a, b) => String(a.from || '').localeCompare(String(b.from || '')));
  const inForce = [...priced].reverse().find((contract) => (!contract.from || contract.from <= input.to) && (!contract.to || contract.to >= input.to)) || null;
  const nextStart = priced.find((contract) => contract.from && contract.from > input.to) || null;
  const nextRoll = nextStart
    ? { date: nextStart.from!, what: `${nextStart.name} starts`, rate: nextStart.rate }
    : inForce?.to && inForce.to >= input.to ? { date: inForce.to, what: `${inForce.name} ends`, rate: null } : null;
  const global = inForce?.amount ?? null;

  const rolls = priced
    .filter((contract) => contract.from && contract.from >= input.from && contract.from <= input.to)
    .map((contract) => {
      const before = priced.filter((other) => other !== contract && other.from && other.from < contract.from!).pop() || null;
      const resized = before?.amount != null && contract.amount != null && cents(before.amount) !== cents(contract.amount) ? money(contract.amount - before.amount) : null;
      return {
        date: contract.from!, type: 'Contract roll', what: before ? `${before.name} to ${contract.name}` : `${contract.name} starts`, rate: contract.rate, face: contract.amount, cash: 0, pnl: 0, holders: input.holders.length, entryIds: [] as string[],
        globalChange: resized,
      };
    });
  const grouped = new Map<string, { date: string; type: string; what: string; rate: string | null; face: number; cash: number; pnl: number; holders: Set<string>; entryIds: string[] }>();
  for (const row of input.transactions) {
    const key = `${row.date}|${row.type}`;
    const held = grouped.get(key) || { date: row.date, type: row.type, what: row.type, rate: null, face: 0, cash: 0, pnl: 0, holders: new Set<string>(), entryIds: [] as string[] };
    if (row.entryId) held.entryIds.push(row.entryId);
    held.face = money(held.face + (row.face || 0));
    held.cash = money(held.cash + row.cash);
    held.pnl = money(held.pnl + row.pnl);
    if (row.positionId) held.holders.add(row.positionId);
    grouped.set(key, held);
  }
  const activity = [
    ...rolls,
    ...[...grouped.values()].map((row) => ({ date: row.date, type: row.type, what: row.what, rate: row.rate, face: cents(row.face) ? row.face : null, cash: row.cash, pnl: row.pnl, holders: row.holders.size, globalChange: null as number | null, entryIds: row.entryIds.slice(0, 20) })),
  ].sort((a, b) => b.date.localeCompare(a.date) || a.type.localeCompare(b.type));
  const byType = new Map<string, { type: string; count: number; face: number; cash: number }>();
  for (const row of activity) {
    const held = byType.get(row.type) || { type: row.type, count: 0, face: 0, cash: 0 };
    held.count += 1;
    held.face = money(held.face + (row.type === 'Contract roll' ? 0 : row.face || 0));
    held.cash = money(held.cash + row.cash);
    byType.set(row.type, held);
  }

  return {
    facility: input.facility,
    basis: input.basis,
    period: { from: input.from, to: input.to, days },
    economics: {
      globalAmount: global,
      ourSharePct: global ? pct(par, global) : null,
      par,
      commitment: money(par + unfunded),
      unfunded,
      amortizedCost: closing(input.total, 'amortizedCost'),
      fairValue: closing(input.total, 'fairValue'),
      openingGav: gav.opening,
      gav: gav.closing,
      holders: input.holders.length,
      books: new Set(input.holders.map((holder) => holder.bookId)).size,
    },
    contract: inForce ? { name: inForce.name, from: inForce.from, to: inForce.to, rate: inForce.rate } : null,
    // The all-in rate our largest holder accrues at the end day.
    allInRatePct: [...input.holders].sort((a, b) => (b.roll ? closing(b.roll, 'par') : 0) - (a.roll ? closing(a.roll, 'par') : 0)).find((holder) => holder.allInRatePct != null)?.allInRatePct ?? null,
    nextRoll,
    accrual: { accrued: input.accrued, pikAccrued: input.pikAccrued, received: input.received, receivable: input.receivable, perDay: money((input.accrued + input.pikAccrued) / days) },
    pnl: { total: input.total.pnlTotal, income: split.income, gains: split.gains, byCause: pnlByGroup(input.total), return: returnOn(input.total.pnlTotal, gav.opening, days) },
    activityByType: [...byType.values()].sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
    keyActivity: activity.slice(0, ACTIVITY_CAP),
    activityLeftOut: Math.max(0, activity.length - ACTIVITY_CAP),
    holders: input.holders
      .map((holder) => {
        const holderPar = holder.roll ? closing(holder.roll, 'par') : 0;
        const own = holder.roll ? gavOf(holder.roll) : { opening: 0, closing: 0 };
        return {
          book: holder.book, bookId: holder.bookId, position: holder.position, positionId: holder.positionId,
          par: holderPar, sharePct: pct(holderPar, par), gav: own.closing, pnl: holder.roll?.pnlTotal ?? 0, rate: holder.rate,
        };
      })
      .sort((a, b) => b.par - a.par || a.book.localeCompare(b.book)),
  };
}
