/**
 * A position's books, opening to closing: each balance's opening, its movements by cause and its
 * closing, its P&L by cause, and the check that ties them. Built from journal lines summed by
 * position, account and cause (accounting_rollforward), so a book's positions add up to its trial
 * balance and a facility's holders add up to the facility. Pure.
 *
 * Accounts are found by their roles through the account map, never by code.
 */

import type { StatementLineDef } from './statement-lines';
import { cents, money } from './money';
import { AccountResolver } from './posting';
import type { Account, AccountMapRow, Basis, PolicyRow } from './types';

export interface RollforwardData {
  basis: string;
  from: string;
  to: string;
  opening: Array<{ bookId: string; positionId: string | null; account: string; amount: number }>;
  moves: Array<{ bookId: string; positionId: string | null; account: string; cause: string; amount: number }>;
  faceOpening: Array<{ bookId: string; positionId: string; face: number }>;
  faceMoves: Array<{ bookId: string; positionId: string; cause: string; face: number }>;
  books: Array<{ bookId: string; bookName: string; lockedThrough: string | null; canManage?: boolean }>;
  /** The setup the books run on (accounting.setup_for): the chart and map, and the policies and bases the views name. */
  setup?: { accounts: Account[]; accountMap: AccountMapRow[]; policies?: PolicyRow[]; bases?: Array<Basis & { engineReady: boolean }>; statementLines?: StatementLineDef[] } | null;
}

export type BalanceKey = 'par' | 'cost' | 'amortization' | 'amortizedCost' | 'interestReceivable' | 'interestReserve' | 'pikReceivable' | 'feeReceivable' | 'deferredFee' | 'unrealized' | 'fairValue'
  | 'borrowings' | 'interestPayable' | 'dividendReceivable' | 'escrowReceivable';

/** Balances only some holdings have (fees, borrowings, equity): a view leaves their rows out while they are nothing. */
export const OCCASIONAL_BALANCES: readonly BalanceKey[] = ['feeReceivable', 'deferredFee', 'borrowings', 'interestPayable', 'dividendReceivable', 'escrowReceivable'];
export type MoveColumn = 'broughtIn' | 'added' | 'relieved' | 'amortized' | 'accrued' | 'received' | 'revalued' | 'other';

export const BALANCE_LABELS: Record<BalanceKey, string> = {
  par: 'Par',
  cost: 'Cost',
  amortization: 'Discount and premium amortized',
  amortizedCost: 'Amortized cost',
  interestReceivable: 'Interest receivable',
  interestReserve: 'Reserve for uncollectible interest',
  pikReceivable: 'PIK receivable',
  feeReceivable: 'Fee receivable',
  deferredFee: 'Deferred fee income',
  unrealized: 'Unrealized',
  fairValue: 'Fair value',
  borrowings: 'Borrowings',
  interestPayable: 'Interest and fees payable',
  dividendReceivable: 'Dividends receivable',
  escrowReceivable: 'Escrow and deferred proceeds receivable',
};

export const MOVE_LABELS: Record<MoveColumn, string> = {
  broughtIn: 'Brought in or carried',
  added: 'Purchases and PIK',
  relieved: 'Sales and paydowns',
  amortized: 'Amortized',
  accrued: 'Accrued',
  received: 'Received',
  revalued: 'Revalued',
  other: 'Other',
};

/**
 * The role each balance is kept under. Amortized cost is cost plus the amortization; fair value is
 * amortized cost plus unrealized; par is face.
 */
export const BALANCE_ROLES: Partial<Record<BalanceKey, string>> = {
  cost: 'INVESTMENT_COST',
  amortization: 'INVESTMENT_AMORTIZATION',
  interestReceivable: 'INTEREST_RECEIVABLE',
  // A contra to interest receivable: a credit, so negative.
  interestReserve: 'INTEREST_RESERVE',
  pikReceivable: 'PIK_RECEIVABLE',
  feeReceivable: 'FEE_RECEIVABLE',
  deferredFee: 'DEFERRED_FEE_INCOME',
  unrealized: 'UNREALIZED_APPRECIATION',
  // Liabilities are kept as their ledger balances: a credit is negative.
  borrowings: 'BORROWINGS',
  interestPayable: 'BORROWING_INTEREST_PAYABLE',
  // Equity: dividends declared or accrued and not received, and sale proceeds held in escrow.
  dividendReceivable: 'DIVIDEND_RECEIVABLE',
  escrowReceivable: 'ESCROW_RECEIVABLE',
};

/** The role transfers and exchanges settle through between books or tranches, and the causes of a carry at carrying value. */
export const CLEARING_ROLE = 'TRANSFER_CLEARING';
export const CARRY_CAUSES: ReadonlySet<string> = new Set(['TRANSFER_IN', 'TRANSFER_OUT']);

/** Which column a cause moves a balance in. */
const COLUMN_OF: Record<string, MoveColumn> = {
  OPENING: 'broughtIn',
  // A transfer or restructuring at carrying value moves balances in and out without P&L or cash.
  TRANSFER_IN: 'broughtIn',
  TRANSFER_OUT: 'broughtIn',
  PURCHASE: 'added',
  PIK: 'added',
  LOAN_FUNDED_INTEREST: 'added',
  FEE_TO_COST: 'added',
  SALE: 'relieved',
  PAYDOWN: 'relieved',
  UNREALIZED_REVERSED: 'relieved',
  INTEREST_INCOME: 'accrued',
  PIK_INCOME: 'accrued',
  COMMITMENT_FEE_INCOME: 'accrued',
  INTEREST_RECEIVED: 'received',
  COMMITMENT_FEE_RECEIVED: 'received',
  // Accrued interest bought with a bond comes into the receivable with the purchase; sold goes out with the sale.
  INTEREST_PURCHASED: 'added',
  INTEREST_SOLD: 'relieved',
  UNREALIZED: 'revalued',
  FX_REVALUATION: 'revalued',
  FX_UNREALIZED_REVERSED: 'relieved',
  AMORTIZATION: 'amortized',
  UPFRONT_FEE: 'received',
  OID: 'received',
  // Equity: a cost capitalized, a distribution off cost, a write-off, and a dividend paid in shares.
  COST_CAPITALIZED: 'added',
  PIK_DIVIDEND: 'added',
  RETURN_OF_CAPITAL: 'relieved',
  WRITTEN_OFF: 'relieved',
  // Dividends declared or accrued, received and written off; sale proceeds left in escrow, released and written off.
  DIVIDEND_INCOME: 'accrued',
  PIK_DIVIDEND_INCOME: 'accrued',
  DIVIDEND_RECEIVED: 'received',
  SALE_PROCEEDS_DEFERRED: 'added',
  ESCROW_RELEASED: 'received',
  BORROWED: 'added',
  BORROWING_REPAID: 'relieved',
  INTEREST_EXPENSE: 'accrued',
  UNUSED_FEE_EXPENSE: 'accrued',
  INTEREST_PAID: 'received',
  FEE_PAID: 'received',
  // Interest owed settled without cash: written off, or reversed on going on non-accrual. Shown with what was received.
  INTEREST_WRITTEN_OFF: 'received',
  NON_ACCRUAL_REVERSED: 'received',
  PIK_NON_ACCRUAL_REVERSED: 'received',
};

/**
 * PIK capitalized adds to cost and settles the PIK receivable; an up-front fee taken into cost lowers
 * cost and releases deferred fee income: the column depends on the balance.
 */
export function columnFor(balance: BalanceKey, cause: string): MoveColumn {
  if (cause === 'PIK_CAPITALIZED') return balance === 'pikReceivable' ? 'received' : 'added';
  if (cause === 'FEE_TO_COST') return balance === 'deferredFee' ? 'relieved' : 'added';
  return COLUMN_OF[cause] || 'other';
}

/** P&L causes, grouped as a fund accountant reads them. */
export const PNL_GROUPS: Array<{ key: string; label: string; causes: string[] }> = [
  { key: 'interest', label: 'Interest income', causes: ['INTEREST_INCOME', 'INTEREST_PURCHASED', 'INTEREST_SOLD', 'INTEREST_WRITTEN_OFF', 'INTEREST_RESERVED', 'RESERVE_RELEASED', 'NON_ACCRUAL_REVERSED', 'INTEREST_ON_NON_ACCRUAL'] },
  { key: 'pik', label: 'PIK income', causes: ['PIK_INCOME', 'PIK_NON_ACCRUAL_REVERSED', 'PIK_DIVIDEND', 'PIK_DIVIDEND_INCOME'] },
  { key: 'amortization', label: 'Accretion and amortization', causes: ['AMORTIZATION'] },
  { key: 'fees', label: 'Fee and dividend income', causes: ['FEE_INCOME', 'COMMITMENT_FEE_INCOME', 'UPFRONT_FEE', 'EXIT_FEE', 'DIVIDEND_INCOME', 'DIVIDEND_WRITTEN_OFF'] },
  { key: 'realized', label: 'Realized gain', causes: ['REALIZED_GAIN'] },
  { key: 'unrealized', label: 'Change in unrealized', causes: ['UNREALIZED', 'UNREALIZED_REVERSED'] },
  { key: 'fx', label: 'FX gain (loss)', causes: ['FX_REALIZED', 'FX_REVALUATION', 'FX_UNREALIZED_REVERSED'] },
  { key: 'borrowing', label: 'Interest and fees on borrowings', causes: ['INTEREST_EXPENSE', 'UNUSED_FEE_EXPENSE'] },
];
const OTHER_PNL = { key: 'other', label: 'Other' };

export interface BalanceRow {
  key: BalanceKey;
  label: string;
  opening: number;
  moves: Record<MoveColumn, number>;
  closing: number;
}

export interface PositionRoll {
  bookId: string;
  positionId: string | null;
  balances: BalanceRow[];
  /** P&L by group (interest, pik, amortization, fees, realized, unrealized, fx, other): income positive, loss negative. */
  pnl: Record<string, number>;
  pnlTotal: number;
  /** Cash the position moved in the period: in positive, out negative. */
  netCash: number;
  /**
   * The roll-forward ties when P&L equals the change in what the position holds (cost, unrealized,
   * receivables and deferred fee income, and for a facility the book borrows on its borrowings and
   * payable), less what was brought in, plus net cash. This is the difference: zero when it ties.
   */
  untied: number;
}

const emptyMoves = (): Record<MoveColumn, number> => ({ broughtIn: 0, added: 0, relieved: 0, amortized: 0, accrued: 0, received: 0, revalued: 0, other: 0 });

/** Balances worked out from others, never read from an account. */
const DERIVED: readonly BalanceKey[] = ['amortizedCost', 'fairValue'];

export function positionRolls(data: RollforwardData, accounts: readonly Account[], map: readonly AccountMapRow[]): PositionRoll[] {
  const resolver = new AccountResolver(map, accounts);
  const types = new Map(accounts.map((account) => [account.code, account.type]));
  const keyOf = (bookId: string, positionId: string | null) => `${bookId}|${positionId || ''}`;

  // Which balance each account holds, for each book (a book may map a role to its own account).
  const balanceOf = new Map<string, Map<string, BalanceKey>>();
  const cashOf = new Map<string, string | null>();
  // Transfers and exchanges settle through clearing: a carry's side is left out (nothing was paid), an exchange's counts as cash.
  const clearingOf = new Map<string, string | null>();
  for (const book of new Set([...data.opening, ...data.moves].map((row) => row.bookId))) {
    const byAccount = new Map<string, BalanceKey>();
    for (const [key, role] of Object.entries(BALANCE_ROLES) as Array<[BalanceKey, string]>) {
      const account = resolver.account(role, data.basis, book);
      if (account) byAccount.set(account.code, key);
    }
    balanceOf.set(book, byAccount);
    cashOf.set(book, resolver.account('CASH', data.basis, book)?.code || null);
    clearingOf.set(book, resolver.account(CLEARING_ROLE, data.basis, book)?.code || null);
  }

  const rolls = new Map<string, PositionRoll>();
  const rollOf = (bookId: string, positionId: string | null) => {
    const key = keyOf(bookId, positionId);
    let roll = rolls.get(key);
    if (!roll) {
      roll = {
        bookId, positionId,
        balances: (Object.keys(BALANCE_LABELS) as BalanceKey[]).map((balance) => ({ key: balance, label: BALANCE_LABELS[balance], opening: 0, moves: emptyMoves(), closing: 0 })),
        pnl: {}, pnlTotal: 0, netCash: 0, untied: 0,
      };
      rolls.set(key, roll);
    }
    return roll;
  };
  const row = (roll: PositionRoll, key: BalanceKey) => roll.balances.find((item) => item.key === key)!;

  for (const line of data.opening) {
    const balance = balanceOf.get(line.bookId)?.get(line.account);
    if (!balance) continue;
    const target = row(rollOf(line.bookId, line.positionId), balance);
    target.opening = money(target.opening + Number(line.amount));
  }
  for (const line of data.moves) {
    const roll = rollOf(line.bookId, line.positionId);
    const amount = Number(line.amount);
    const balance = balanceOf.get(line.bookId)?.get(line.account);
    if (balance) {
      const target = row(roll, balance);
      const column = columnFor(balance, line.cause);
      target.moves[column] = money(target.moves[column] + amount);
      continue;
    }
    if (line.account === cashOf.get(line.bookId)) {
      roll.netCash = money(roll.netCash + amount);
      continue;
    }
    if (line.account === clearingOf.get(line.bookId)) {
      if (!CARRY_CAUSES.has(line.cause)) roll.netCash = money(roll.netCash + amount);
      continue;
    }
    const type = types.get(line.account);
    if (type === 'INCOME' || type === 'EXPENSE') {
      const group = PNL_GROUPS.find((item) => item.causes.includes(line.cause))?.key || OTHER_PNL.key;
      roll.pnl[group] = money((roll.pnl[group] || 0) - amount);
      roll.pnlTotal = money(roll.pnlTotal - amount);
    }
  }
  for (const face of data.faceOpening) {
    const target = row(rollOf(face.bookId, face.positionId), 'par');
    target.opening = money(target.opening + Number(face.face));
  }
  for (const face of data.faceMoves) {
    const target = row(rollOf(face.bookId, face.positionId), 'par');
    const column: MoveColumn = face.cause === 'OPENING' || CARRY_CAUSES.has(face.cause) ? 'broughtIn' : face.cause === 'PURCHASE' || face.cause === 'PIK' || face.cause === 'SPLIT' ? 'added' : 'relieved';
    target.moves[column] = money(target.moves[column] + Number(face.face));
  }

  for (const roll of rolls.values()) {
    for (const balance of roll.balances) {
      if (DERIVED.includes(balance.key)) continue;
      balance.closing = money(balance.opening + Object.values(balance.moves).reduce((sum, value) => sum + value, 0));
    }
    const sum = (target: BalanceRow, parts: BalanceRow[]) => {
      target.opening = money(parts.reduce((acc, part) => acc + part.opening, 0));
      target.closing = money(parts.reduce((acc, part) => acc + part.closing, 0));
      for (const column of Object.keys(target.moves) as MoveColumn[]) target.moves[column] = money(parts.reduce((acc, part) => acc + part.moves[column], 0));
    };
    const cost = row(roll, 'cost');
    const amortization = row(roll, 'amortization');
    const unrealized = row(roll, 'unrealized');
    sum(row(roll, 'amortizedCost'), [cost, amortization]);
    sum(row(roll, 'fairValue'), [cost, amortization, unrealized]);

    const held = (balance: BalanceRow) => balance.closing - balance.opening - balance.moves.broughtIn;
    const change = held(cost) + held(amortization) + held(unrealized) + held(row(roll, 'interestReceivable')) + held(row(roll, 'interestReserve')) + held(row(roll, 'pikReceivable')) + held(row(roll, 'feeReceivable')) + held(row(roll, 'deferredFee'))
      + held(row(roll, 'borrowings')) + held(row(roll, 'interestPayable')) + held(row(roll, 'dividendReceivable')) + held(row(roll, 'escrowReceivable'));
    roll.untied = money(roll.pnlTotal - (change + roll.netCash));
  }

  return [...rolls.values()].filter((roll) => roll.balances.some((balance) => cents(balance.opening) !== 0 || cents(balance.closing) !== 0 || Object.values(balance.moves).some((value) => cents(value) !== 0)) || cents(roll.pnlTotal) !== 0);
}

/** The positions' rolls added up: a book's, or a facility's across its holders. */
export function totalRoll(rolls: readonly PositionRoll[]): Omit<PositionRoll, 'bookId' | 'positionId'> {
  const balances = (Object.keys(BALANCE_LABELS) as BalanceKey[]).map((key) => {
    const rows = rolls.map((roll) => roll.balances.find((item) => item.key === key)!);
    const moves = emptyMoves();
    for (const column of Object.keys(moves) as MoveColumn[]) moves[column] = money(rows.reduce((sum, item) => sum + item.moves[column], 0));
    return {
      key, label: BALANCE_LABELS[key], moves,
      opening: money(rows.reduce((sum, item) => sum + item.opening, 0)),
      closing: money(rows.reduce((sum, item) => sum + item.closing, 0)),
    };
  });
  const pnl: Record<string, number> = {};
  for (const roll of rolls) for (const [key, value] of Object.entries(roll.pnl)) pnl[key] = money((pnl[key] || 0) + value);
  return {
    balances,
    pnl,
    pnlTotal: money(rolls.reduce((sum, roll) => sum + roll.pnlTotal, 0)),
    netCash: money(rolls.reduce((sum, roll) => sum + roll.netCash, 0)),
    untied: money(rolls.reduce((sum, roll) => sum + roll.untied, 0)),
  };
}

export const pnlLabel = (key: string) => PNL_GROUPS.find((group) => group.key === key)?.label || OTHER_PNL.label;
