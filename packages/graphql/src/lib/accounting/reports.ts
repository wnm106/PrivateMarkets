/**
 * What the books say: trial balance, daily P&L and holdings, worked out from
 * journal lines and lots. The Accounting page and the assistant both read
 * these. Pure.
 */

import { belongsTo } from './days';
import { cents, money } from './money';
import type { Account, AccountType, EntryKind, Lot, LotRelief } from './types';

export interface LedgerLine {
  entryId: string;
  accountingDate: string;
  adjustsDate: string | null;
  kind: EntryKind;
  status: 'COMPUTED' | 'POSTED';
  eventId: string | null;
  description: string;
  account: string;
  positionId: string | null;
  cause: string;
  amount: number;
  /** A day's accrual read for the whole book: how many positions the line adds up (positionId is null). */
  positions?: number;
}

export interface TrialBalanceRow {
  account: string;
  name: string;
  type: AccountType | 'UNKNOWN';
  debit: number;
  credit: number;
  balance: number;
}

export interface TrialBalance {
  asOf: string;
  rows: TrialBalanceRow[];
  totalDebit: number;
  totalCredit: number;
  balances: boolean;
}

export function trialBalance(lines: readonly LedgerLine[], accounts: readonly Account[], asOf: string): TrialBalance {
  const byAccount = new Map<string, number>();
  for (const line of lines) {
    if (belongsTo(line) > asOf) continue;
    byAccount.set(line.account, (byAccount.get(line.account) || 0) + cents(line.amount));
  }
  const info = new Map(accounts.map((account) => [account.code, account]));
  const rows = [...byAccount.entries()]
    .filter(([, value]) => value !== 0)
    .map(([code, value]) => ({
      account: code,
      name: info.get(code)?.name || code,
      type: (info.get(code)?.type || 'UNKNOWN') as TrialBalanceRow['type'],
      debit: value > 0 ? value / 100 : 0,
      credit: value < 0 ? -value / 100 : 0,
      balance: value / 100,
    }))
    .sort((a, b) => a.account.localeCompare(b.account));
  const totalDebit = money(rows.reduce((acc, row) => acc + row.debit, 0));
  const totalCredit = money(rows.reduce((acc, row) => acc + row.credit, 0));
  return { asOf, rows, totalDebit, totalCredit, balances: cents(totalDebit) === cents(totalCredit) };
}

/** P&L causes and their labels, in the order a day's P&L is read. */
export const PNL_CAUSES: Record<string, string> = {
  INTEREST_INCOME: 'Interest income',
  INTEREST_PURCHASED: 'Accrued interest bought',
  INTEREST_SOLD: 'Accrued interest sold',
  INTEREST_ON_NON_ACCRUAL: 'Interest received on non-accrual',
  INTEREST_WRITTEN_OFF: 'Interest written off',
  INTEREST_RESERVED: 'Interest reserved',
  RESERVE_RELEASED: 'Interest reserve released',
  NON_ACCRUAL_REVERSED: 'Interest reversed on non-accrual',
  PIK_NON_ACCRUAL_REVERSED: 'PIK reversed on non-accrual',
  FEE_INCOME: 'Fee income',
  DIVIDEND_INCOME: 'Dividend income',
  PIK_INCOME: 'PIK income',
  AMORTIZATION: 'Accretion and amortization',
  REALIZED_GAIN: 'Realized gain',
  UNREALIZED: 'Change in unrealized',
  UNREALIZED_REVERSED: 'Unrealized reversed on relief',
  MANUAL: 'Manual journals',
};

export interface PnlDay {
  date: string;
  /** Today's P&L by cause: income is positive, a loss negative. */
  byCause: Record<string, number>;
  today: number;
  /** Adjustments for this day booked later, on a day after it was locked, by the day each was booked. */
  priorDayAdjustments: Array<{ bookedOn: string; amount: number }>;
  reported: number;
}

/**
 * P&L is what moves income and expense accounts, read with income as positive. Each line counts on
 * the day it belongs to: a prior-day adjustment on the locked day it adjusts, shown apart from that
 * day's own P&L with the day it was booked.
 */
export function dailyPnl(lines: readonly LedgerLine[], accounts: readonly Account[], from: string, to: string): { days: PnlDay[]; total: number } {
  const types = new Map(accounts.map((account) => [account.code, account.type]));
  const days = new Map<string, PnlDay>();
  const dayOf = (date: string) => {
    let day = days.get(date);
    if (!day) {
      day = { date, byCause: {}, today: 0, priorDayAdjustments: [], reported: 0 };
      days.set(date, day);
    }
    return day;
  };
  for (const line of lines) {
    const own = belongsTo(line);
    if (own < from || own > to) continue;
    const type = types.get(line.account);
    if (type !== 'INCOME' && type !== 'EXPENSE') continue;
    const pnl = -line.amount;
    const day = dayOf(own);
    if (line.adjustsDate) {
      const held = day.priorDayAdjustments.find((item) => item.bookedOn === line.accountingDate);
      if (held) held.amount = money(held.amount + pnl);
      else day.priorDayAdjustments.push({ bookedOn: line.accountingDate, amount: money(pnl) });
    } else {
      day.byCause[line.cause] = money((day.byCause[line.cause] || 0) + pnl);
      day.today = money(day.today + pnl);
    }
  }
  const out = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const day of out) {
    day.priorDayAdjustments = day.priorDayAdjustments.filter((item) => cents(item.amount) !== 0).sort((a, b) => a.bookedOn.localeCompare(b.bookedOn));
    day.reported = money(day.today + day.priorDayAdjustments.reduce((acc, item) => acc + item.amount, 0));
  }
  return { days: out, total: money(out.reduce((acc, day) => acc + day.reported, 0)) };
}

export interface HoldingRow {
  positionId: string;
  lots: number;
  openLots: number;
  face: number;
  cost: number;
  /** Discount accreted or premium amortized and still held: amortized cost is cost plus this. */
  amortized: number;
  realizedGain: number;
  proceeds: number;
  /** The currency the position's lots are held in (the first lot's), when the ledger records it. */
  currency: string | null;
}

export function holdings(lots: readonly Lot[], reliefs: readonly LotRelief[]): HoldingRow[] {
  const rows = new Map<string, HoldingRow>();
  const rowOf = (positionId: string) => {
    let row = rows.get(positionId);
    if (!row) {
      row = { positionId, lots: 0, openLots: 0, face: 0, cost: 0, amortized: 0, realizedGain: 0, proceeds: 0, currency: null };
      rows.set(positionId, row);
    }
    return row;
  };
  for (const lot of lots) {
    const row = rowOf(lot.positionId);
    row.lots += 1;
    if (!row.currency && lot.currency) row.currency = lot.currency;
    if (lot.face > 0) row.openLots += 1;
    row.face = money(row.face + lot.face);
    row.cost = money(row.cost + lot.cost);
    row.amortized = money(row.amortized + Number(lot.amortized || 0));
  }
  for (const relief of reliefs) {
    const row = rowOf(relief.positionId);
    row.realizedGain = money(row.realizedGain + relief.gain);
    row.proceeds = money(row.proceeds + relief.proceeds);
  }
  return [...rows.values()].sort((a, b) => b.cost - a.cost || a.positionId.localeCompare(b.positionId));
}

/** Which statement an account's balance belongs on. */
export type Statement = 'ASSETS_AND_LIABILITIES' | 'OPERATIONS';
export const STATEMENT_OF: Record<AccountType, Statement> = {
  ASSET: 'ASSETS_AND_LIABILITIES', LIABILITY: 'ASSETS_AND_LIABILITIES', EQUITY: 'ASSETS_AND_LIABILITIES',
  INCOME: 'OPERATIONS', EXPENSE: 'OPERATIONS',
};
export const STATEMENT_LABELS: Record<Statement, string> = {
  ASSETS_AND_LIABILITIES: 'Statement of assets and liabilities',
  OPERATIONS: 'Statement of operations',
};

/** One line of the trial balance: an account, or a heading that adds up the accounts under it. */
export interface TrialRow {
  code: string;
  name: string;
  type: AccountType | 'UNKNOWN';
  statement: Statement | null;
  parent: string | null;
  level: number;
  isHeader: boolean;
  /** Balance the day before the period, debit positive. */
  opening: number;
  /** Debits and credits posted in the period, each as a positive amount. */
  debit: number;
  credit: number;
  /** Balance at the end of the period, debit positive. */
  closing: number;
  /** Lines posted to the account in the period (for a heading, to the accounts under it). */
  lines: number;
}

export interface TrialTree {
  from: string;
  asOf: string;
  rows: TrialRow[];
  totals: { opening: number; debit: number; credit: number; closing: number; closingDebit: number; closingCredit: number };
  balances: boolean;
  /** Accounts posted to that are not in the chart. */
  notInChart: string[];
}

const NOT_IN_CHART = '~';

/**
 * The trial balance in the chart's own order: each heading, then the accounts and headings under it, with
 * the balance brought forward, the period's debits and credits, and the closing balance. Headings add up the
 * rows under them. A posted account missing from the chart is shown under "Not in the chart".
 */
export function trialBalanceTree(
  carried: ReadonlyArray<{ account: string; amount: number }>,
  lines: readonly LedgerLine[],
  accounts: readonly Account[],
  from: string,
  asOf: string,
): TrialTree {
  const info = new Map(accounts.map((account) => [account.code, account]));
  const figures = new Map<string, { opening: number; debit: number; credit: number; lines: number }>();
  const figureOf = (code: string) => {
    let row = figures.get(code);
    if (!row) { row = { opening: 0, debit: 0, credit: 0, lines: 0 }; figures.set(code, row); }
    return row;
  };
  for (const row of carried) figureOf(row.account).opening += cents(Number(row.amount));
  for (const line of lines) {
    const own = belongsTo(line);
    if (own < from || own > asOf) continue;
    const row = figureOf(line.account);
    const amount = cents(Number(line.amount));
    if (amount > 0) row.debit += amount; else row.credit -= amount;
    row.lines += 1;
  }
  const notInChart = [...figures.keys()].filter((code) => !info.has(code)).sort();

  const children = new Map<string, Account[]>();
  const roots: Account[] = [];
  for (const account of accounts) {
    const parent = account.parent && info.has(account.parent) ? account.parent : null;
    if (parent) children.set(parent, [...(children.get(parent) || []), account]);
    else roots.push(account);
  }
  const byCode = (a: Account, b: Account) => a.code.localeCompare(b.code, 'en', { numeric: false });
  const rows: TrialRow[] = [];
  const walk = (account: Account, level: number): { opening: number; debit: number; credit: number; lines: number } => {
    const index = rows.length;
    const own = figures.get(account.code) || { opening: 0, debit: 0, credit: 0, lines: 0 };
    rows.push({
      code: account.code, name: account.name, type: account.type, statement: STATEMENT_OF[account.type] || null, parent: account.parent,
      level, isHeader: Boolean(account.isHeader), opening: 0, debit: 0, credit: 0, closing: 0, lines: 0,
    });
    const sum = { ...own };
    for (const child of (children.get(account.code) || []).sort(byCode)) {
      const under = walk(child, level + 1);
      sum.opening += under.opening; sum.debit += under.debit; sum.credit += under.credit; sum.lines += under.lines;
    }
    const row = rows[index];
    row.opening = sum.opening / 100; row.debit = sum.debit / 100; row.credit = sum.credit / 100;
    row.closing = (sum.opening + sum.debit - sum.credit) / 100; row.lines = sum.lines;
    return sum;
  };
  for (const root of roots.sort(byCode)) walk(root, 0);
  if (notInChart.length) {
    const start = rows.length;
    rows.push({ code: NOT_IN_CHART, name: 'Not in the chart', type: 'UNKNOWN', statement: null, parent: null, level: 0, isHeader: true, opening: 0, debit: 0, credit: 0, closing: 0, lines: 0 });
    for (const code of notInChart) {
      const own = figures.get(code)!;
      rows.push({ code, name: code, type: 'UNKNOWN', statement: null, parent: NOT_IN_CHART, level: 1, isHeader: false, opening: own.opening / 100, debit: own.debit / 100, credit: own.credit / 100, closing: (own.opening + own.debit - own.credit) / 100, lines: own.lines });
    }
    const head = rows[start];
    for (const row of rows.slice(start + 1)) { head.opening = money(head.opening + row.opening); head.debit = money(head.debit + row.debit); head.credit = money(head.credit + row.credit); head.closing = money(head.closing + row.closing); head.lines += row.lines; }
  }

  const leaves = [...figures.entries()];
  const total = (pick: (row: { opening: number; debit: number; credit: number }) => number) => leaves.reduce((acc, [, row]) => acc + pick(row), 0) / 100;
  const closings = leaves.map(([, row]) => row.opening + row.debit - row.credit);
  const totals = {
    opening: total((row) => row.opening),
    debit: total((row) => row.debit),
    credit: total((row) => row.credit),
    closing: closings.reduce((acc, value) => acc + value, 0) / 100,
    closingDebit: closings.filter((value) => value > 0).reduce((acc, value) => acc + value, 0) / 100,
    closingCredit: -closings.filter((value) => value < 0).reduce((acc, value) => acc + value, 0) / 100,
  };
  return { from, asOf, rows, totals, balances: cents(totals.closing) === 0 && cents(totals.debit) === cents(totals.credit), notInChart };
}

/** One account's ledger for the period: what was brought forward, each line posted, and the running balance. */
export function accountLedger(
  carried: ReadonlyArray<{ account: string; amount: number }>,
  lines: readonly LedgerLine[],
  account: string,
  from: string,
  to: string,
): { account: string; opening: number; rows: Array<LedgerLine & { debit: number; credit: number; balance: number }>; closing: number } {
  const opening = money(carried.filter((row) => row.account === account).reduce((acc, row) => acc + Number(row.amount), 0));
  let running = opening;
  const rows = lines
    .filter((line) => line.account === account && belongsTo(line) >= from && belongsTo(line) <= to)
    .map((line) => {
      const amount = Number(line.amount);
      running = money(running + amount);
      return { ...line, debit: amount > 0 ? amount : 0, credit: amount < 0 ? -amount : 0, balance: running };
    });
  return { account, opening, rows, closing: running };
}
