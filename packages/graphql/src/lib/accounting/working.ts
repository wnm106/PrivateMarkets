/**
 * How an accounting figure is worked out, for the right-click panel: the inputs and the records behind
 * it, each of which can be opened in turn. A balance opens on its opening and its movements; a
 * movement on its causes, holder by holder; a cause on the journal entries that booked it; accrued
 * interest and PIK on the accrual stretches (face x rate x day-count fraction); accretion on the
 * amortization stretches; an entry on its lines and the cash flow it came from. A trial balance
 * account opens on its opening, debits and credits.
 *
 * Every figure is worked out from the same data the tab draws: the roll-forward (journal lines summed
 * by position, account and cause), the ledger lines, the engine's stretches. Nothing reads the
 * database. Accounts are found by their roles through the account map, never by code. Pure: no React.
 */

import { belongsTo, dayBefore, nextDay } from './days';
import { cents, money } from './money';
import { AccountResolver } from './posting';
import { PNL_CAUSES } from './reports';
import { BALANCE_LABELS, BALANCE_ROLES, columnFor, MOVE_LABELS, PNL_GROUPS, type BalanceKey, type MoveColumn, type RollforwardData } from './rollforward';
import { amortizationInside, DAY_COUNT_LABELS, rateText, segmentInside, type AmortizationRow, type CommitmentRow, type SegmentRow } from './position-tabs';
import type { FlowSource } from './lineage';
import type { Account, AccountMapRow } from './types';

/** A value on file a row comes from: right-click opens its sources. */
export interface WorkingSourceRef {
  entityId: string;
  entityName?: string;
  domainCode: string;
  code: string;
  name: string;
}

export interface WorkingRow {
  label: string;
  sub?: string;
  /** A money amount, or text as shown. */
  value: number | string | null;
  /** How the row's value is worked out, built when it is opened. */
  how?: () => Working;
  source?: WorkingSourceRef | null;
}

export interface Working {
  title: string;
  value: number | string | null;
  formula: string;
  rows: WorkingRow[];
  /** Rows left out past the cap. */
  more?: number;
}

/** A journal line as the tabs hold it: a book's, a position's or a facility's holders'. */
export interface WorkingLine {
  bookId?: string | null;
  entryId: string;
  accountingDate: string;
  adjustsDate?: string | null;
  kind: string;
  status?: string | null;
  eventId?: string | null;
  description: string;
  account: string;
  positionId: string | null;
  cause: string;
  amount: number;
  /** A day's accrual read for a whole book: the positions the line adds up. */
  positions?: number;
}

export interface WorkingSource {
  basis: string;
  from: string;
  to: string;
  accounts: readonly Account[];
  accountMap: readonly AccountMapRow[];
  /** The positions the figures cover, by book, with the names the page uses. */
  holders: ReadonlyArray<{ bookId: string; positionId: string; name: string; bookName?: string }>;
  rollforward?: RollforwardData | null;
  lines?: readonly WorkingLine[] | null;
  /** What each account held before the first day, by book and position where known. */
  broughtForward?: ReadonlyArray<{ bookId?: string | null; positionId?: string | null; account: string; amount: number }> | null;
  segments?: readonly SegmentRow[] | null;
  amortization?: readonly AmortizationRow[] | null;
  commitments?: readonly CommitmentRow[] | null;
  /** The cash flow each event came from. */
  flows?: ReadonlyMap<string, FlowSource> | null;
  /** The names of interest contracts, by id, for the terms a stretch ran on. */
  contracts?: ReadonlyMap<string, string> | null;
  /** The book the source reads when it is one book (its lines carry no book). */
  bookId?: string | null;
}

/** Narrows a figure to one book or one position. */
export interface WorkingScope {
  bookId?: string | null;
  positionId?: string | null;
}

/** What a figure on an Accounting tab is, so its working can be built. */
export type WorkKey =
  | { kind: 'balance'; balance: BalanceKey | 'gav' | 'receivables' | 'interestAndPik'; at: 'opening' | 'closing' | MoveColumn; causes?: string[]; notCauses?: string[] }
  | { kind: 'pnl'; group: string | 'total' | 'income' | 'carry' | 'gains' }
  | { kind: 'accrual'; part: 'cash' | 'pik' }
  | { kind: 'amortization' }
  | { kind: 'fees' }
  | { kind: 'cash'; flow: 'received' | 'net' }
  /** Journal lines: by cause, by P&L cause label, in P&L accounts only, in one balance's account, over part of the period. */
  | { kind: 'lines'; label: string; causes?: string[]; pnlLabel?: string; pnl?: boolean; balance?: BalanceKey; from?: string; to?: string; byEntry?: boolean }
  | { kind: 'account'; account: string; at: 'opening' | 'debit' | 'credit' | 'closing' | 'movement' }
  | { kind: 'entry'; entryId: string }
  /** The account a role posts to in the book (cash, borrowings), as the trial balance holds it. */
  | { kind: 'role'; role: string; at: 'opening' | 'closing' | 'movement' }
  /** Every account of some types at the end day, account by account (total assets, NAV). */
  | { kind: 'accounts'; types: Array<'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE'>; label: string; exceptRoles?: string[] };

/** A figure shown with the opposite sign to the ledger (cash received, PIK capitalized) sets negate. */
export type ScopedKey = WorkKey & WorkingScope & { negate?: boolean };

const CAP = 40;

/** Money as the pages show it: two decimals, a loss in brackets. */
export function fmtMoney(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const text = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return value < 0 ? `(${text})` : text;
}
const pctText = (rate: number | null | undefined, digits = 4) => (rate == null || !Number.isFinite(Number(rate)) ? '—' : `${(Number(rate) * 100).toFixed(digits).replace(/0+$/, '').replace(/\.$/, '')}%`);
const sum = (values: readonly number[]) => money(values.reduce((acc, value) => acc + value, 0));
const monthOf = (date: string) => date.slice(0, 7);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1] || month.slice(5, 7)} ${month.slice(0, 4)}`;

const CAUSE_LABELS: Record<string, string> = {
  ...PNL_CAUSES,
  OPENING: 'Opening balance',
  TRANSFER_IN: 'Transferred in',
  TRANSFER_OUT: 'Transferred out',
  PURCHASE: 'Purchase',
  PIK: 'PIK',
  PIK_CAPITALIZED: 'PIK capitalized',
  LOAN_FUNDED_INTEREST: 'Interest funded into the loan',
  FEE_TO_COST: 'Fee taken into cost',
  SALE: 'Sale',
  PAYDOWN: 'Paydown',
  COMMITMENT_FEE_INCOME: 'Unfunded fee accrued',
  INTEREST_RECEIVED: 'Interest received',
  COMMITMENT_FEE_RECEIVED: 'Unfunded fee received',
  UPFRONT_FEE: 'Up-front fee',
  EXIT_FEE: 'Exit fee',
  FX_REALIZED: 'Realized FX',
  FX_REVALUATION: 'FX revaluation',
  FX_UNREALIZED_REVERSED: 'FX unrealized reversed',
  BORROWED: 'Borrowed',
  BORROWING_REPAID: 'Repaid',
  INTEREST_EXPENSE: 'Interest expense',
  UNUSED_FEE_EXPENSE: 'Unused fee expense',
  INTEREST_PAID: 'Interest paid',
  FEE_PAID: 'Fee paid',
  INTEREST_WRITTEN_OFF: 'Interest written off',
  INTEREST_RESERVED: 'Interest reserved',
  RESERVE_RELEASED: 'Interest reserve released',
  NON_ACCRUAL_REVERSED: 'Accrued interest reversed on non-accrual',
  PIK_NON_ACCRUAL_REVERSED: 'Accrued PIK reversed on non-accrual',
  INTEREST_ON_NON_ACCRUAL: 'Interest received on non-accrual',
};
export const causeLabel = (cause: string) => CAUSE_LABELS[cause] || cause.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** The working of every figure on the page, from one source. */
export class Workings {
  private resolver: AccountResolver;
  private accountInfo: Map<string, Account>;
  private holderKeys: Set<string>;

  constructor(private source: WorkingSource) {
    this.resolver = new AccountResolver(source.accountMap, source.accounts);
    this.accountInfo = new Map(source.accounts.map((account) => [account.code, account]));
    this.holderKeys = new Set(source.holders.map((holder) => `${holder.bookId}|${holder.positionId}`));
  }

  /** What a key adds up to, or null when the panel does not hold what it takes. */
  valueOf(key: ScopedKey): number | null {
    const working = this.of(key, '');
    return working && typeof working.value === 'number' ? working.value : null;
  }

  /** The working of a figure, or null when the page holds nothing to work it out from. */
  of(key: ScopedKey, title: string, shown?: number | string | null): Working | null {
    const scope: WorkingScope = { bookId: key.bookId, positionId: key.positionId };
    let working: Working | null = null;
    switch (key.kind) {
      case 'balance': working = key.causes || key.notCauses ? this.filteredMovement(key.balance as BalanceKey, key.at, scope, key.causes, key.notCauses) : this.balance(key.balance, key.at, scope); break;
      case 'pnl': working = this.pnl(key.group, scope); break;
      case 'accrual': working = this.accrual(key.part, scope); break;
      case 'amortization': working = this.amortizationWorking(scope); break;
      case 'fees': working = this.fees(scope); break;
      case 'cash': working = this.cash(key.flow, scope); break;
      case 'lines': working = this.lines(key, scope); break;
      case 'account': working = this.account(key.account, key.at, scope); break;
      case 'entry': working = this.entry(key.entryId); break;
      case 'role': {
        const code = this.resolver.account(key.role, this.source.basis, scope.bookId || this.source.bookId || this.source.holders[0]?.bookId || '')?.code;
        working = code ? this.account(code, key.at, scope) : null;
        break;
      }
      case 'accounts': working = this.accountsOf(key.types, key.label, key.exceptRoles || [], scope); break;
      default: working = null;
    }
    if (!working) return null;
    if (key.negate) working = negated(working);
    const value = shown === undefined ? working.value : shown;
    return { ...working, title, value: value ?? working.value, rows: this.tied(working, value) };
  }

  /** When the rows do not add up to the figure shown, say by how much rather than hide it. */
  private tied(working: Working, shown: number | string | null | undefined): WorkingRow[] {
    if (typeof shown !== 'number' || working.more || !working.rows.length) return working.rows;
    const numeric = working.rows.filter((row) => typeof row.value === 'number' && !row.label.startsWith('='));
    if (numeric.length !== working.rows.filter((row) => !row.label.startsWith('=')).length) return working.rows;
    const total = sum(numeric.map((row) => row.value as number));
    const gap = money(shown - total);
    if (cents(gap) === 0 || Math.abs(gap) > Math.max(1, Math.abs(shown) * 0.5)) return working.rows;
    return [...working.rows, { label: 'Not in the rows above', sub: 'The figure shown less the rows above: rounding, or lines this page does not list', value: gap }];
  }

  // -------------------------------------------------------------------------------------------
  // Scope and names

  private inScope(bookId: string | null | undefined, positionId: string | null | undefined, scope: WorkingScope): boolean {
    const book = bookId || this.source.bookId || null;
    if (scope.positionId && positionId !== scope.positionId) return false;
    if (scope.bookId && book && book !== scope.bookId) return false;
    if (!this.source.holders.length) return true;
    if (!positionId) return !scope.positionId;
    if (!book) return this.source.holders.some((holder) => holder.positionId === positionId);
    return this.holderKeys.has(`${book}|${positionId}`) || !this.source.holders.some((holder) => holder.positionId === positionId);
  }

  private named(positionId: string | null | undefined, bookId?: string | null): string {
    if (!positionId) return 'All positions';
    const holder = this.source.holders.find((item) => item.positionId === positionId && (!bookId || item.bookId === bookId))
      || this.source.holders.find((item) => item.positionId === positionId);
    if (!holder) return positionId;
    return this.manyBooks() && holder.bookName ? `${holder.bookName} · ${holder.name}` : holder.name;
  }

  private manyBooks(): boolean {
    return new Set(this.source.holders.map((holder) => holder.bookId)).size > 1;
  }

  private manyHolders(scope: WorkingScope): boolean {
    if (scope.positionId) return false;
    return this.source.holders.filter((holder) => !scope.bookId || holder.bookId === scope.bookId).length > 1;
  }

  private accountName(code: string): string {
    const account = this.accountInfo.get(code);
    return account ? `${account.code} ${account.name}` : code;
  }

  private periodText(): string {
    return `${this.source.from} to ${this.source.to}`;
  }

  /** The accounts that hold a balance, for each book. */
  private balanceAccount(balance: BalanceKey, bookId: string): string | null {
    const role = BALANCE_ROLES[balance];
    if (!role) return null;
    return this.resolver.account(role, this.source.basis, bookId)?.code || null;
  }

  private balanceOfAccount(account: string, bookId: string): BalanceKey | null {
    for (const key of Object.keys(BALANCE_ROLES) as BalanceKey[]) {
      if (this.balanceAccount(key, bookId) === account) return key;
    }
    return null;
  }

  private bookOf(line: { bookId?: string | null }): string {
    return line.bookId || this.source.bookId || this.source.holders[0]?.bookId || '';
  }

  // -------------------------------------------------------------------------------------------
  // Balances

  private balance(balance: BalanceKey | 'gav' | 'receivables' | 'interestAndPik', at: 'opening' | 'closing' | MoveColumn, scope: WorkingScope): Working | null {
    const roll = this.source.rollforward;
    if (!roll) return null;
    const when = at === 'opening' ? `at ${dayBefore(this.source.from)}` : at === 'closing' ? `at ${this.source.to}` : `${MOVE_LABELS[at].toLowerCase()}, ${this.periodText()}`;
    const parts = (keys: BalanceKey[], formula: string): Working => {
      const rows = keys.map((key) => {
        const value = this.balanceFigure(key, at, scope);
        return { label: BALANCE_LABELS[key], sub: when, value, how: () => this.balance(key, at, scope) || this.empty(BALANCE_LABELS[key], value) };
      }).filter((row, index) => index === 0 || cents(row.value) !== 0);
      return { title: '', value: sum(rows.map((row) => row.value)), formula, rows };
    };
    if (balance === 'gav') return parts(['cost', 'amortization', 'unrealized', 'interestReceivable', 'interestReserve', 'pikReceivable', 'feeReceivable'], `GAV ${when}: fair value (cost, plus discount accreted, plus unrealized) plus the interest, PIK and fee receivable, less any reserve for uncollectible interest. Cash and borrowings are not in it.`);
    if (balance === 'interestAndPik') return parts(['interestReceivable', 'pikReceivable'], `Interest and PIK receivable ${when}.`);
    if (balance === 'receivables') return parts(['interestReceivable', 'interestReserve', 'pikReceivable', 'feeReceivable'], `Interest, PIK and fee receivable ${when}, less any reserve for uncollectible interest: accrued and not yet received or capitalized.`);
    if (balance === 'amortizedCost') return parts(['cost', 'amortization'], `Amortized cost ${when}: cost, plus discount accreted less premium amortized.`);
    if (balance === 'fairValue') return parts(['cost', 'amortization', 'unrealized'], `Fair value ${when}: amortized cost plus unrealized, which is what the mark sets.`);
    if (at === 'closing') return this.closing(balance, scope);
    if (at === 'opening') return this.opening(balance, scope);
    return this.movement(balance, at, scope);
  }

  /** One balance's figure, added up over the scope. */
  balanceFigure(balance: BalanceKey, at: 'opening' | 'closing' | MoveColumn, scope: WorkingScope): number {
    if (balance === 'amortizedCost') return money(this.balanceFigure('cost', at, scope) + this.balanceFigure('amortization', at, scope));
    if (balance === 'fairValue') return money(this.balanceFigure('amortizedCost', at, scope) + this.balanceFigure('unrealized', at, scope));
    if (at === 'closing') {
      const columns = Object.keys(MOVE_LABELS) as MoveColumn[];
      return money(this.balanceFigure(balance, 'opening', scope) + sum(columns.map((column) => this.balanceFigure(balance, column, scope))));
    }
    if (balance === 'par') {
      const roll = this.source.rollforward!;
      if (at === 'opening') return sum(roll.faceOpening.filter((row) => this.inScope(row.bookId, row.positionId, scope)).map((row) => Number(row.face)));
      return sum(roll.faceMoves.filter((row) => this.inScope(row.bookId, row.positionId, scope) && parColumn(row.cause) === at).map((row) => Number(row.face)));
    }
    return sum(this.balanceRows(balance, at, scope).map((row) => row.amount));
  }

  private balanceRows(balance: BalanceKey, at: 'opening' | MoveColumn, scope: WorkingScope) {
    const roll = this.source.rollforward;
    if (!roll) return [];
    if (at === 'opening') {
      return roll.opening
        .filter((row) => this.inScope(row.bookId, row.positionId, scope) && this.balanceAccount(balance, row.bookId) === row.account)
        .map((row) => ({ bookId: row.bookId, positionId: row.positionId, account: row.account, cause: 'OPENING', amount: Number(row.amount) }));
    }
    return roll.moves
      .filter((row) => this.inScope(row.bookId, row.positionId, scope) && this.balanceAccount(balance, row.bookId) === row.account && columnFor(balance, row.cause) === at)
      .map((row) => ({ bookId: row.bookId, positionId: row.positionId, account: row.account, cause: row.cause, amount: Number(row.amount) }));
  }

  private opening(balance: BalanceKey, scope: WorkingScope): Working {
    const day = dayBefore(this.source.from);
    if (balance === 'par') {
      const rows = this.source.rollforward!.faceOpening.filter((row) => this.inScope(row.bookId, row.positionId, scope))
        .map((row) => ({ label: this.named(row.positionId, row.bookId), sub: `Face held at ${day}`, value: money(Number(row.face)) }));
      return { title: '', value: sum(rows.map((row) => row.value)), formula: `Par at the end of ${day}: the face of the lots held before the period starts.`, rows };
    }
    const grouped = new Map<string, { label: string; amount: number; account: string; bookId: string; positionId: string | null }>();
    for (const row of this.balanceRows(balance, 'opening', scope)) {
      const key = `${row.bookId}|${row.positionId}|${row.account}`;
      const held = grouped.get(key) || { label: this.named(row.positionId, row.bookId), amount: 0, account: row.account, bookId: row.bookId, positionId: row.positionId };
      held.amount = money(held.amount + row.amount);
      grouped.set(key, held);
    }
    const rows = [...grouped.values()].filter((row) => cents(row.amount) !== 0)
      .map((row) => ({ label: row.label, sub: `${this.accountName(row.account)} · brought forward`, value: row.amount }));
    return {
      title: '', value: sum(rows.map((row) => row.value)),
      formula: `${BALANCE_LABELS[balance]} at the end of ${day}: every journal line in the account before the period, for the position${this.manyHolders(scope) ? 's' : ''}.`,
      rows,
    };
  }

  private closing(balance: BalanceKey, scope: WorkingScope): Working {
    const columns = (Object.keys(MOVE_LABELS) as MoveColumn[]).filter((column) => cents(this.balanceFigure(balance, column, scope)) !== 0);
    const openingValue = this.balanceFigure(balance, 'opening', scope);
    const rows: WorkingRow[] = [
      { label: `Opening · ${dayBefore(this.source.from)}`, value: openingValue, how: () => this.opening(balance, scope) },
      ...columns.map((column) => ({ label: MOVE_LABELS[column], sub: this.periodText(), value: this.balanceFigure(balance, column, scope), how: () => this.movement(balance, column, scope) })),
    ];
    const closingValue = money(openingValue + sum(columns.map((column) => this.balanceFigure(balance, column, scope))));
    return {
      title: '', value: closingValue,
      formula: `${BALANCE_LABELS[balance]} at ${this.source.to}: the opening plus every movement in the period. Each movement opens on what caused it.`,
      rows,
    };
  }

  private movement(balance: BalanceKey, column: MoveColumn, scope: WorkingScope): Working {
    if (balance === 'par') {
      const grouped = new Map<string, { label: string; sub: string; face: number }>();
      for (const row of this.source.rollforward!.faceMoves.filter((item) => this.inScope(item.bookId, item.positionId, scope) && parColumn(item.cause) === column)) {
        const key = `${row.bookId}|${row.positionId}|${row.cause}`;
        const held = grouped.get(key) || { label: causeLabel(row.cause), sub: this.named(row.positionId, row.bookId), face: 0 };
        held.face = money(held.face + Number(row.face));
        grouped.set(key, held);
      }
      const rows = [...grouped.values()].map((row) => ({ label: row.label, sub: row.sub, value: row.face }));
      return { title: '', value: sum(rows.map((row) => row.value)), formula: `Face that moved in the period (${MOVE_LABELS[column].toLowerCase()}), by cause: in positive, out negative.`, rows };
    }
    const grouped = new Map<string, { cause: string; bookId: string; positionId: string | null; account: string; amount: number }>();
    for (const row of this.balanceRows(balance, column, scope)) {
      const key = `${row.cause}|${this.manyHolders(scope) ? `${row.bookId}|${row.positionId}` : ''}`;
      const held = grouped.get(key) || { cause: row.cause, bookId: row.bookId, positionId: this.manyHolders(scope) ? row.positionId : scope.positionId || null, account: row.account, amount: 0 };
      held.amount = money(held.amount + row.amount);
      grouped.set(key, held);
    }
    const rows: WorkingRow[] = [...grouped.values()].filter((row) => cents(row.amount) !== 0).map((row) => {
      const sub = [this.manyHolders(scope) ? this.named(row.positionId, row.bookId) : null, this.accountName(row.account)].filter(Boolean).join(' · ');
      const rowScope: WorkingScope = this.manyHolders(scope) ? { bookId: row.bookId, positionId: row.positionId } : scope;
      return { label: causeLabel(row.cause), sub, value: row.amount, how: () => this.causeWorking(row.cause, balance, rowScope, row.amount) };
    });
    const single = this.single(rows);
    if (single) return single;
    return {
      title: '', value: sum(rows.map((row) => row.value as number)),
      formula: `${BALANCE_LABELS[balance]}, ${MOVE_LABELS[column].toLowerCase()} from ${this.periodText()}: the journal lines in the account by what caused them${this.manyHolders(scope) ? ', holder by holder' : ''}. Open a cause for its calculation or entries.`,
      rows,
    };
  }

  /** What one cause booked: the calculation when the engine keeps one, else its entries. */
  private causeWorking(cause: string, balance: BalanceKey | null, scope: WorkingScope, amount: number): Working {
    const calc = this.calculationFor(cause, scope);
    if (calc) return calc;
    const accounts = balance ? (account: string, bookId: string) => this.balanceAccount(balance, bookId) === account : null;
    return this.entries((line) => line.cause === cause && (!accounts || accounts(line.account, this.bookOf(line))), scope, `${causeLabel(cause)}${balance ? ` in ${BALANCE_LABELS[balance].toLowerCase()}` : ''}`, amount, 1);
  }

  /** The engine's own calculation behind a cause, when it keeps one. */
  private calculationFor(cause: string, scope: WorkingScope): Working | null {
    if (cause === 'INTEREST_INCOME' && this.hasSegments(scope)) return this.accrual('cash', scope);
    if ((cause === 'PIK_INCOME') && this.hasSegments(scope)) return this.accrual('pik', scope);
    if (cause === 'AMORTIZATION' && this.source.amortization?.some((row) => this.inScope(row.bookId, row.positionId, scope))) return this.amortizationWorking(scope);
    if (cause === 'COMMITMENT_FEE_INCOME' && this.source.commitments?.some((row) => this.inScope(row.bookId, row.positionId, scope))) return this.fees(scope);
    return null;
  }

  private hasSegments(scope: WorkingScope): boolean {
    return Boolean(this.source.segments?.some((row) => this.inScope(row.bookId, row.positionId, scope)));
  }

  // -------------------------------------------------------------------------------------------
  // P&L

  private pnlCauses(group: string): (cause: string) => boolean {
    if (group === 'income') return (cause) => ['interest', 'pik', 'amortization', 'fees'].some((key) => PNL_GROUPS.find((item) => item.key === key)!.causes.includes(cause));
    if (group === 'gains') return (cause) => ['realized', 'unrealized', 'fx'].some((key) => PNL_GROUPS.find((item) => item.key === key)!.causes.includes(cause));
    if (group === 'carry') return (cause) => ['interest', 'pik', 'fees'].some((key) => PNL_GROUPS.find((item) => item.key === key)!.causes.includes(cause));
    if (group === 'total') return () => true;
    if (group === 'other') return (cause) => !PNL_GROUPS.some((item) => item.causes.includes(cause)) || PNL_GROUPS.find((item) => item.key === 'borrowing')!.causes.includes(cause);
    const found = PNL_GROUPS.find((item) => item.key === group);
    return found ? (cause) => found.causes.includes(cause) : () => false;
  }

  private isPnlAccount(account: string): boolean {
    const type = this.accountInfo.get(account)?.type;
    return type === 'INCOME' || type === 'EXPENSE';
  }

  private pnl(group: string, scope: WorkingScope): Working | null {
    const roll = this.source.rollforward;
    if (!roll) return null;
    const label = group === 'total' ? 'P&L' : group === 'income' ? 'Income' : group === 'carry' ? 'Carry' : group === 'gains' ? 'Gains' : PNL_GROUPS.find((item) => item.key === group)?.label || 'Other P&L';
    if (group === 'total' || group === 'income' || group === 'carry' || group === 'gains') {
      const keys = group === 'total' ? [...PNL_GROUPS.map((item) => item.key).filter((key) => key !== 'borrowing'), 'other'] : group === 'income' ? ['interest', 'pik', 'amortization', 'fees'] : group === 'gains' ? ['realized', 'unrealized', 'fx'] : ['interest', 'pik', 'fees'];
      const rows = keys.map((key) => {
        const working = this.pnl(key, scope)!;
        return { label: key === 'other' ? 'Other' : PNL_GROUPS.find((item) => item.key === key)!.label, value: working.value as number, how: () => working };
      }).filter((row) => cents(row.value) !== 0);
      const formula = group === 'total'
        ? `P&L for ${this.periodText()}: every line in an income or expense account, income positive, by what caused it.`
        : group === 'gains' ? `Gains for ${this.periodText()}: realized, the change in unrealized, and FX.` : group === 'income' ? `Income for ${this.periodText()}: interest, PIK, discount accreted and fees.` : `Carry for ${this.periodText()}: interest, PIK and fees, before the mark and accretion.`;
      return { title: label, value: sum(rows.map((row) => row.value)), formula, rows };
    }
    const match = this.pnlCauses(group);
    const grouped = new Map<string, { cause: string; bookId: string; positionId: string | null; amount: number; accounts: Set<string> }>();
    for (const row of roll.moves) {
      if (!this.inScope(row.bookId, row.positionId, scope) || !this.isPnlAccount(row.account) || !match(row.cause)) continue;
      const key = `${row.cause}|${this.manyHolders(scope) ? `${row.bookId}|${row.positionId}` : ''}`;
      const held = grouped.get(key) || { cause: row.cause, bookId: row.bookId, positionId: this.manyHolders(scope) ? row.positionId : scope.positionId || null, amount: 0, accounts: new Set<string>() };
      held.amount = money(held.amount - Number(row.amount));
      held.accounts.add(row.account);
      grouped.set(key, held);
    }
    const rows: WorkingRow[] = [...grouped.values()].filter((row) => cents(row.amount) !== 0).map((row) => {
      const rowScope: WorkingScope = this.manyHolders(scope) ? { bookId: row.bookId, positionId: row.positionId } : scope;
      return {
        label: causeLabel(row.cause),
        sub: [this.manyHolders(scope) ? this.named(row.positionId, row.bookId) : null, [...row.accounts].map((code) => this.accountName(code)).join(', ')].filter(Boolean).join(' · '),
        value: row.amount,
        how: () => this.calculationFor(row.cause, rowScope) || this.entries((line) => line.cause === row.cause && this.isPnlAccount(line.account), rowScope, causeLabel(row.cause), row.amount, -1),
      };
    });
    const single = this.single(rows);
    if (single) return single;
    return {
      title: label, value: sum(rows.map((row) => row.value as number)),
      formula: `${label} for ${this.periodText()}: the lines in income and expense accounts caused by ${PNL_GROUPS.find((item) => item.key === group)?.causes.map((cause) => causeLabel(cause).toLowerCase()).join(', ') || 'anything not grouped elsewhere'}, income positive${this.manyHolders(scope) ? ', holder by holder' : ''}.`,
      rows,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Accruals: face x rate x day-count fraction, stretch by stretch

  private accrual(part: 'cash' | 'pik', scope: WorkingScope): Working | null {
    const segments = (this.source.segments || []).filter((row) => this.inScope(row.bookId, row.positionId, scope));
    if (!segments.length) return null;
    const { from, to } = this.source;
    const many = this.manyHolders(scope);
    const inside = segments
      .map((segment) => ({ segment, inside: segmentInside(segment, from, to) }))
      .filter((item) => item.inside.days > 0 && (part === 'cash' ? cents(item.inside.cash) !== 0 || item.segment.note : cents(item.inside.pik) !== 0))
      .sort((a, b) => a.segment.startsOn.localeCompare(b.segment.startsOn) || a.segment.positionId.localeCompare(b.segment.positionId));
    const merged = inside.map((item) => ({ segments: [item], days: item.inside.days, amount: part === 'cash' ? item.inside.cash : item.inside.pik }));
    const rows: WorkingRow[] = merged.map(({ segments: group, days, amount }) => {
      const first = group[0].segment;
      const start = clipStart(first, from);
      const through = dayBefore(clipEnd(group[group.length - 1].segment, to));
      const rate = part === 'cash' ? first.allInRate : first.pikRate;
      const fraction = group.reduce((acc, item) => acc + (item.segment.days ? (Number(item.segment.yearFraction) * item.inside.days) / item.segment.days : 0), 0);
      const sub = rate == null
        ? (first.note || 'No rate on file: nothing accrues')
        : `${fmtMoney(Number(first.face))} × ${pctText(rate)} × ${fraction.toFixed(6)} (${days} days, ${DAY_COUNT_LABELS[first.dayCount] || first.dayCount})`;
      return {
        label: `${start} to ${through}${many ? ` · ${this.named(first.positionId, first.bookId)}` : ''}`,
        sub,
        value: amount,
        how: () => this.segmentWorking(first, part, start, through, days, fraction, amount),
      };
    });
    const shown = rows.slice(0, CAP);
    const total = sum(merged.map((item) => item.amount));
    return {
      title: part === 'cash' ? 'Interest accrued' : 'PIK accrued',
      value: total,
      formula: part === 'cash'
        ? `Interest accrued ${this.periodText()}: for each stretch of days on which a lot's face, rate and day count hold still, face × all-in cash rate × day-count fraction. A stretch ends at a month end, an event or a change of terms. Open a stretch for its rate.`
        : `PIK accrued ${this.periodText()}: for each stretch, face × PIK rate × day-count fraction. It is capitalized to par on the pay date.`,
      rows: shown,
      more: rows.length > CAP ? rows.length - CAP : undefined,
    };
  }

  private segmentWorking(segment: SegmentRow, part: 'cash' | 'pik', start: string, through: string, days: number, fraction: number, amount: number): Working {
    const contract = segment.contractId;
    const contractName = (contract && this.source.contracts?.get(contract)) || segment.termLabel || undefined;
    const bind = (code: string, name: string): WorkingSourceRef | null => (contract && segment.termsFrom === 'CONTRACT' ? { entityId: contract, entityName: contractName, domainCode: 'INTEREST_CONTRACT', code, name } : null);
    const rows: WorkingRow[] = [
      { label: 'Face', sub: `Lot ${segment.lotId.slice(0, 8)} · ${this.named(segment.positionId, segment.bookId)}`, value: Number(segment.face) },
    ];
    if (part === 'cash') {
      if (segment.kind === 'FLOATING') {
        rows.push({ label: `Base rate${segment.index ? ` · ${segment.index}` : ''}`, sub: segment.indexFrom === 'CURVE' ? 'Read from the forward curve on the reset' : segment.indexFrom === 'FIXING' ? 'The fixing on the contract' : segment.indexFrom === 'FLAT' ? 'A flat rate on file' : 'No fixing found', value: pctText(segment.indexRate), source: segment.indexFrom === 'FIXING' ? bind('CONTRACT_BASE_RATE_FIXING', 'Base Rate Fixing') : null });
        if (segment.floor != null) rows.push({ label: 'Floor', sub: segment.indexRate != null && Number(segment.indexRate) < Number(segment.floor) ? 'Above the base rate, so the floor is used' : 'Below the base rate: not used', value: pctText(segment.floor), source: bind('CONTRACT_FLOOR_RATE', 'Floor Rate') });
        rows.push({ label: 'Spread', value: pctText(segment.spread), source: bind('CONTRACT_SPREAD_BPS', 'Spread (bps)') });
      } else if (segment.kind === 'FIXED') {
        rows.push({ label: 'Fixed rate', value: pctText(segment.allInRate), source: bind('CONTRACT_FIXED_RATE', 'Fixed Rate') });
      }
      if (segment.adjustment) rows.push({ label: segment.adjustment.label, sub: segment.adjustment.appliesTo === 'OVERDUE' ? 'On interest overdue' : 'Added to the rate', value: pctText(segment.adjustment.rate) });
      rows.push({ label: 'All-in cash rate', sub: rateText(segment), value: pctText(segment.allInRate) });
    } else {
      rows.push({ label: 'PIK rate', value: pctText(segment.pikRate), source: bind('CONTRACT_PIK_RATE', 'PIK Rate') });
    }
    rows.push(
      { label: 'Day count', value: DAY_COUNT_LABELS[segment.dayCount] || segment.dayCount, source: bind('CONTRACT_DAY_COUNT', 'Day Count') },
      { label: 'Days', sub: `${start} to ${through}`, value: String(days) },
      { label: 'Day-count fraction', sub: days === segment.days ? 'For the stretch' : `${segment.days} days in the stretch, ${days} in the period`, value: fraction.toFixed(8) },
      { label: '= Accrued', sub: `${fmtMoney(Number(segment.face))} × ${pctText(part === 'cash' ? segment.allInRate : segment.pikRate)} × ${fraction.toFixed(8)}`, value: amount },
    );
    if (segment.payDate) rows.push({ label: 'Paid with', sub: `Payment period to ${segment.paymentEnd || segment.payDate}`, value: segment.payDate });
    return {
      title: `${part === 'cash' ? 'Interest' : 'PIK'}, ${start} to ${through}`,
      value: amount,
      formula: `Face × ${part === 'cash' ? 'all-in cash rate' : 'PIK rate'} × day-count fraction. The terms came from ${segment.termsFrom === 'CONTRACT' ? `the contract "${contractName || segment.termLabel}"` : segment.termsFrom === 'SECURITY' ? "the security's coupon" : segment.termsFrom === 'POSITION' ? "the position's coupon" : 'nowhere on file'}.${segment.note ? ` ${segment.note}` : ''}`,
      rows,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Accretion and fees

  private amortizationWorking(scope: WorkingScope): Working | null {
    const stretches = (this.source.amortization || []).filter((row) => this.inScope(row.bookId, row.positionId, scope));
    if (!stretches.length) return null;
    const { from, to } = this.source;
    const rows: WorkingRow[] = stretches
      .map((row) => ({ row, amount: amortizationInside(row, from, to) }))
      .filter((item) => cents(item.amount) !== 0)
      .sort((a, b) => a.row.startsOn.localeCompare(b.row.startsOn))
      .map(({ row, amount }) => {
        const start = clipStart(row, from);
        const through = dayBefore(clipEnd(row, to));
        const redemption = row.redemption ?? row.face;
        const sub = row.method === 'EFFECTIVE_INTEREST'
          ? `Carrying ${fmtMoney(Number(row.carryingStart))} → ${fmtMoney(Number(row.carryingEnd))} at a ${pctText(row.yield)} effective yield, to ${fmtMoney(Number(redemption))} on ${row.maturity}`
          : `(${fmtMoney(Number(redemption))} − ${fmtMoney(Number(row.carryingStart))}) spread evenly over the days to ${row.maturity}`;
        return {
          label: `${start} to ${through}${this.manyHolders(scope) ? ` · ${this.named(row.positionId, row.bookId)}` : ''}`,
          sub, value: amount,
          how: () => ({
            title: `Accretion, ${start} to ${through}`, value: amount,
            formula: row.method === 'EFFECTIVE_INTEREST'
              ? 'Effective interest: the carrying value grows at the yield that takes cost to the redemption amount at maturity; what it grows by, less the cash coupon, is the accretion.'
              : 'Straight line: what is left to accrete, spread evenly over the days left to maturity.',
            rows: [
              { label: 'Face', sub: `Lot ${row.lotId.slice(0, 8)}`, value: Number(row.face) },
              { label: 'Carrying at start', value: Number(row.carryingStart) },
              { label: 'Carrying at end', value: Number(row.carryingEnd) },
              { label: 'Method', value: row.method === 'EFFECTIVE_INTEREST' ? 'Effective interest' : 'Straight line' },
              ...(row.yield != null ? [{ label: 'Effective yield', sub: 'Continuous, 365-day year', value: pctText(row.yield) }] : []),
              ...(row.couponRate != null ? [{ label: 'Cash coupon solved with', value: pctText(row.couponRate) }] : []),
              { label: 'Redeems at', sub: `On ${row.maturity}${row.redemption != null && cents(Number(row.redemption)) !== cents(Number(row.face)) ? ', face plus the exit fee' : ''}`, value: Number(redemption) },
              { label: 'Days', sub: `${row.days} in the stretch`, value: String(daysInPeriod(row, from, to)) },
              { label: '= Accreted', value: amount },
            ],
          }),
        };
      });
    if (!rows.length) return null;
    return {
      title: 'Discount accreted', value: sum(rows.map((row) => row.value as number)),
      formula: `Discount accreted (premium amortized negative) ${this.periodText()}, stretch by stretch: the change in the lot's carrying value toward what it redeems at.`,
      rows: rows.slice(0, CAP), more: rows.length > CAP ? rows.length - CAP : undefined,
    };
  }

  private fees(scope: WorkingScope): Working | null {
    const stretches = (this.source.commitments || []).filter((row) => this.inScope(row.bookId, row.positionId, scope) && Number(row.fee));
    if (!stretches.length) return null;
    const rows: WorkingRow[] = stretches.sort((a, b) => a.startsOn.localeCompare(b.startsOn)).map((row) => ({
      label: `${row.startsOn} to ${dayBefore(row.endsOn)}${this.manyHolders(scope) ? ` · ${this.named(row.positionId, row.bookId)}` : ''}`,
      sub: `Undrawn ${fmtMoney(Number(row.undrawn))} (commitment ${fmtMoney(Number(row.commitment))} less drawn ${fmtMoney(Number(row.funded))}) × ${pctText(row.feeRate)} × ${Number(row.yearFraction).toFixed(6)} (${row.days} days, ${DAY_COUNT_LABELS[row.dayCount] || row.dayCount})`,
      value: Number(row.fee),
    }));
    return {
      title: 'Unfunded fee accrued', value: sum(rows.map((row) => row.value as number)),
      formula: 'The undrawn commitment × the unfunded fee rate × the day-count fraction, stretch by stretch.',
      rows: rows.slice(0, CAP), more: rows.length > CAP ? rows.length - CAP : undefined,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Cash and causes

  private cash(flow: 'received' | 'net', scope: WorkingScope): Working | null {
    if (!this.source.rollforward) return null;
    if (flow === 'received') {
      const interest = this.balanceFigure('interestReceivable', 'received', scope);
      const fees = this.balanceFigure('feeReceivable', 'received', scope);
      const rows: WorkingRow[] = [
        { label: 'Interest received', sub: 'Settles the interest receivable', value: money(-interest), how: () => this.movement('interestReceivable', 'received', scope) },
        ...(cents(fees) ? [{ label: 'Fees received', sub: 'Settles the fee receivable', value: money(-fees), how: () => this.movement('feeReceivable', 'received', scope) }] : []),
      ];
      return { title: 'Cash received', value: sum(rows.map((row) => row.value as number)), formula: `Interest and fees received in cash ${this.periodText()}: what came off the receivables as cash.`, rows };
    }
    return null;
  }

  private lines(key: Extract<WorkKey, { kind: 'lines' }>, scope: WorkingScope): Working | null {
    if (!this.source.lines) return null;
    const match = (line: WorkingLine) => {
      if (key.causes && !key.causes.includes(line.cause)) return false;
      if (key.pnlLabel && (PNL_CAUSES[line.cause] || line.cause) !== key.pnlLabel) return false;
      if ((key.pnl || key.pnlLabel) && !this.isPnlAccount(line.account)) return false;
      if (key.balance && this.balanceAccount(key.balance, this.bookOf(line)) !== line.account) return false;
      return true;
    };
    const income = Boolean(key.pnl || key.pnlLabel);
    const working = this.entries(match, scope, key.label, undefined, income ? -1 : 1, { from: key.from, to: key.to, byEntry: key.byEntry });
    // A single cause the engine keeps a calculation for opens on it, over the whole period only.
    if (!key.from && key.causes?.length === 1) {
      const calc = this.calculationFor(key.causes[0], scope);
      if (calc) return { ...calc, rows: [...calc.rows] };
    }
    return working;
  }

  /** A movement narrowed to some causes, or all but some. */
  private filteredMovement(balance: BalanceKey, at: 'opening' | 'closing' | MoveColumn, scope: WorkingScope, causes?: string[], notCauses?: string[]): Working | null {
    if (!this.source.rollforward || at === 'opening') return this.balance(balance, at, scope);
    // 'closing' with a cause filter: every movement in the period whose cause passes the filter.
    const all = at === 'closing';
    const keep = (cause: string) => (!causes || causes.includes(cause)) && (!notCauses || !notCauses.includes(cause));
    if (balance === 'par') {
      const grouped = new Map<string, number>();
      for (const row of this.source.rollforward.faceMoves) {
        if (this.inScope(row.bookId, row.positionId, scope) && (all || parColumn(row.cause) === at) && keep(row.cause)) grouped.set(row.cause, money((grouped.get(row.cause) || 0) + Number(row.face)));
      }
      const rows = [...grouped].map(([cause, face]) => ({ label: causeLabel(cause), sub: 'Face', value: face }));
      return { title: '', value: sum(rows.map((row) => row.value)), formula: `Face that moved ${this.periodText()}, by cause.`, rows };
    }
    const columns: MoveColumn[] = all ? (Object.keys(MOVE_LABELS) as MoveColumn[]) : [at as MoveColumn];
    const parts: BalanceKey[] = balance === 'amortizedCost' ? ['cost', 'amortization'] : balance === 'fairValue' ? ['cost', 'amortization', 'unrealized'] : [balance];
    const rows: WorkingRow[] = [];
    for (const part of parts) {
      for (const column of columns) {
        const grouped = new Map<string, number>();
        for (const row of this.balanceRows(part, column, scope)) if (keep(row.cause)) grouped.set(row.cause, money((grouped.get(row.cause) || 0) + row.amount));
        for (const [cause, amount] of grouped) {
          if (!cents(amount)) continue;
          rows.push({ label: causeLabel(cause), sub: BALANCE_LABELS[part], value: amount, how: () => this.causeWorking(cause, part, scope, amount) });
        }
      }
    }
    return { title: '', value: sum(rows.map((row) => row.value as number)), formula: `${BALANCE_LABELS[balance]}, ${all ? 'moved' : MOVE_LABELS[at as MoveColumn].toLowerCase()} from ${this.periodText()}, by cause.`, rows };
  }

  // -------------------------------------------------------------------------------------------
  // Journal entries

  /**
   * The entries whose lines match, one row each; a book's daily accruals add up by month. sign 1 reads
   * debits positive, -1 reads income positive.
   */
  private entries(match: (line: WorkingLine) => boolean, scope: WorkingScope, title: string, amount: number | undefined, sign: 1 | -1, options: { from?: string; to?: string; byEntry?: boolean } = {}): Working {
    const lines = this.source.lines;
    if (!lines) return { title, value: amount ?? null, formula: `${title}. The journal lines behind it are not read yet: open the Ledger tab to read them.`, rows: [] };
    const from = options.from || this.source.from;
    const to = options.to || this.source.to;
    const kept = lines.filter((line) => {
      const own = belongsTo({ accountingDate: line.accountingDate, adjustsDate: line.adjustsDate || null });
      return own >= from && own <= to && match(line) && (line.positionId == null ? !scope.positionId : this.inScope(line.bookId, line.positionId, scope));
    });
    const groups = new Map<string, { label: string; sub: string; amount: number; entryIds: Set<string>; date: string }>();
    for (const line of kept) {
      const accrual = line.kind === 'ACCRUAL' && !options.byEntry;
      const month = monthOf(belongsTo({ accountingDate: line.accountingDate, adjustsDate: line.adjustsDate || null }));
      const key = accrual ? `A|${month}|${line.bookId || ''}|${line.positionId || ''}` : `E|${line.entryId}`;
      const group = groups.get(key) || {
        label: accrual ? `Daily accruals, ${monthLabel(month)}` : `${line.accountingDate} · ${line.description}`,
        sub: [
          line.positionId ? this.named(line.positionId, line.bookId) : line.positions ? `All accruing (${line.positions} positions)` : null,
          accrual ? null : causeLabel(line.cause),
          line.adjustsDate ? `adjusts ${line.adjustsDate}` : null,
          line.status === 'COMPUTED' ? 'computed, not posted' : null,
        ].filter(Boolean).join(' · '),
        amount: 0, entryIds: new Set<string>(), date: line.accountingDate,
      };
      group.amount = money(group.amount + sign * Number(line.amount));
      group.entryIds.add(line.entryId);
      groups.set(key, group);
    }
    const rows: WorkingRow[] = [...groups.values()].filter((group) => cents(group.amount) !== 0).sort((a, b) => a.date.localeCompare(b.date)).map((group) => {
      const ids = [...group.entryIds];
      return {
        label: group.label,
        sub: ids.length > 1 ? `${group.sub ? `${group.sub} · ` : ''}${ids.length} entries` : group.sub || undefined,
        value: group.amount,
        how: ids.length === 1 ? () => this.entry(ids[0]) || this.empty(group.label, group.amount) : () => ({
          title: group.label, value: group.amount,
          formula: 'One entry a day, each the day\'s accrual: face × rate × one day\'s day-count fraction.',
          rows: ids.slice(0, CAP).map((id) => {
            const line = kept.find((item) => item.entryId === id)!;
            const value = sum(kept.filter((item) => item.entryId === id).map((item) => sign * Number(item.amount)));
            return { label: `${line.accountingDate} · ${line.description}`, value, how: () => this.entry(id) || this.empty(line.description, value) };
          }),
          more: ids.length > CAP ? ids.length - CAP : undefined,
        }),
      };
    });
    return {
      title, value: amount ?? sum(rows.map((row) => row.value as number)),
      formula: `${title}, ${from === to ? from : `${from} to ${to}`}: the journal entries that booked it${sign < 0 ? ', income positive' : ', debits positive'}. Open an entry for its lines.`,
      rows: rows.slice(0, CAP), more: rows.length > CAP ? rows.length - CAP : undefined,
    };
  }

  /** One journal entry: its lines, and the cash flow it came from. */
  entry(entryId: string): Working | null {
    const lines = (this.source.lines || []).filter((line) => line.entryId === entryId);
    if (!lines.length) return null;
    const first = lines[0];
    const flow = first.eventId ? this.source.flows?.get(first.eventId) : null;
    const rows: WorkingRow[] = lines.map((line) => {
      const book = this.bookOf(line);
      const balance = this.balanceOfAccount(line.account, book);
      return {
        label: `${Number(line.amount) >= 0 ? 'Dr' : 'Cr'} ${this.accountName(line.account)}`,
        sub: [line.positionId ? this.named(line.positionId, line.bookId) : line.positions ? `${line.positions} positions` : null, causeLabel(line.cause), balance ? BALANCE_LABELS[balance] : null].filter(Boolean).join(' · '),
        value: money(Number(line.amount)),
        how: line.kind === 'ACCRUAL' && line.positionId && (line.cause === 'INTEREST_INCOME' || line.cause === 'PIK_INCOME')
          ? () => this.accrualOn(line.cause === 'PIK_INCOME' ? 'pik' : 'cash', line.positionId!, line.bookId || null, belongsTo({ accountingDate: line.accountingDate, adjustsDate: line.adjustsDate || null })) || this.empty(line.description, Number(line.amount))
          : undefined,
      };
    });
    if (flow) {
      rows.push({ label: 'Cash flow amount', sub: flow.label || `Cash flow of ${flow.date}`, value: Number(flow.amount), source: { entityId: flow.id, entityName: flow.label || undefined, domainCode: 'CASH_FLOW', code: 'AMOUNT', name: 'Amount' } });
      if (flow.face != null) rows.push({ label: 'Face on the cash flow', value: Number(flow.face), source: { entityId: flow.id, entityName: flow.label || undefined, domainCode: 'CASH_FLOW', code: 'CASHFLOW_FACE_AMOUNT', name: 'Face Amount' } });
    }
    const debits = sum(lines.filter((line) => Number(line.amount) > 0).map((line) => Number(line.amount)));
    return {
      title: `${first.accountingDate} · ${first.description}`,
      value: debits,
      formula: `${first.kind === 'PRIOR_DAY' ? `A prior-day adjustment for ${first.adjustsDate}, booked on ${first.accountingDate}` : first.kind === 'ACCRUAL' ? `The daily accrual for ${first.accountingDate}` : first.kind === 'MANUAL' ? `A manual journal on ${first.accountingDate}` : `The engine's entry for ${first.accountingDate}`}${first.status === 'POSTED' ? ', posted' : ', computed and not yet posted'}. Debits are positive, credits in brackets; they add to nil.${flow ? ' It came from the cash flow below: right-click its amount for its sources.' : ''}`,
      rows,
    };
  }

  /** One day's accrual for a position: the stretch covering it, for one day. */
  private accrualOn(part: 'cash' | 'pik', positionId: string, bookId: string | null, date: string): Working | null {
    const stretches = (this.source.segments || []).filter((row) => row.positionId === positionId && (!bookId || row.bookId === bookId) && row.startsOn <= date && date < row.endsOn);
    if (!stretches.length) return null;
    const rows: WorkingRow[] = stretches.map((segment) => {
      const fraction = segment.days ? Number(segment.yearFraction) / segment.days : 0;
      const amount = segment.days ? money(Number(part === 'cash' ? segment.cash : segment.pik) / segment.days) : 0;
      return {
        label: `Lot ${segment.lotId.slice(0, 8)}`,
        sub: `${fmtMoney(Number(segment.face))} × ${pctText(part === 'cash' ? segment.allInRate : segment.pikRate)} × ${fraction.toFixed(8)} (${DAY_COUNT_LABELS[segment.dayCount] || segment.dayCount})`,
        value: amount,
        how: () => this.segmentWorking(segment, part, clipStart(segment, this.source.from), dayBefore(clipEnd(segment, this.source.to)), segmentInside(segment, this.source.from, this.source.to).days, segment.days ? (Number(segment.yearFraction) * segmentInside(segment, this.source.from, this.source.to).days) / segment.days : 0, part === 'cash' ? segmentInside(segment, this.source.from, this.source.to).cash : segmentInside(segment, this.source.from, this.source.to).pik),
      };
    });
    return {
      title: `${part === 'cash' ? 'Interest' : 'PIK'} accrued on ${date}`,
      value: sum(rows.map((row) => row.value as number)),
      formula: 'One day of each lot\'s stretch: face × rate × one day\'s day-count fraction. Open a lot for the whole stretch and its rate.',
      rows,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Trial balance

  private subtree(code: string): Set<string> {
    const out = new Set<string>([code]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const account of this.source.accounts) {
        if (account.parent && out.has(account.parent) && !out.has(account.code)) { out.add(account.code); grew = true; }
      }
    }
    return out;
  }

  private account(code: string, at: 'opening' | 'debit' | 'credit' | 'closing' | 'movement', scope: WorkingScope): Working | null {
    const lines = this.source.lines;
    if (!lines) return null;
    const accounts = this.subtree(code);
    const name = this.accountName(code);
    const header = accounts.size > 1;
    const { from, to } = this.source;
    const inPeriod = (line: WorkingLine) => {
      const own = belongsTo({ accountingDate: line.accountingDate, adjustsDate: line.adjustsDate || null });
      return own >= from && own <= to && accounts.has(line.account) && (line.positionId == null ? !scope.positionId : this.inScope(line.bookId, line.positionId, scope));
    };
    const openingRows = (this.source.broughtForward || []).filter((row) => accounts.has(row.account) && (!scope.positionId || row.positionId === scope.positionId));
    const openingValue = sum(openingRows.map((row) => Number(row.amount)));
    const debit = sum(lines.filter((line) => inPeriod(line) && Number(line.amount) > 0).map((line) => Number(line.amount)));
    const credit = sum(lines.filter((line) => inPeriod(line) && Number(line.amount) < 0).map((line) => -Number(line.amount)));
    const opening = (): Working => {
      const grouped = new Map<string, number>();
      for (const row of openingRows) {
        const key = header ? row.account : row.positionId ? this.named(row.positionId, row.bookId) : 'Brought forward';
        grouped.set(key, money((grouped.get(key) || 0) + Number(row.amount)));
      }
      return {
        title: `${name}, opening`, value: openingValue,
        formula: `The account at the end of ${dayBefore(from)}: every line before the period added up${header ? ', account by account under the heading' : ''}.`,
        rows: [...grouped.entries()].filter(([, value]) => cents(value) !== 0).map(([label, value]) => ({ label: header ? this.accountName(label) : label, value })),
      };
    };
    const side = (which: 'debit' | 'credit'): Working => {
      const byCause = new Map<string, number>();
      for (const line of lines.filter((item) => inPeriod(item) && (which === 'debit' ? Number(item.amount) > 0 : Number(item.amount) < 0))) {
        byCause.set(line.cause, money((byCause.get(line.cause) || 0) + Math.abs(Number(line.amount))));
      }
      const rows: WorkingRow[] = [...byCause.entries()].sort((a, b) => b[1] - a[1]).map(([cause, value]) => ({
        label: causeLabel(cause), value,
        how: () => this.entries((line) => accounts.has(line.account) && line.cause === cause && (which === 'debit' ? Number(line.amount) > 0 : Number(line.amount) < 0), scope, `${causeLabel(cause)}, ${which}s to ${name}`, value, which === 'debit' ? 1 : -1),
      }));
      return {
        title: `${name}, ${which}s`, value: which === 'debit' ? debit : credit,
        formula: `Every ${which} to the account ${from} to ${to}, by what caused it. Each opens on its entries.`,
        rows,
      };
    };
    if (at === 'opening') return opening();
    if (at === 'debit') return side('debit');
    if (at === 'credit') return side('credit');
    const closing = money(openingValue + debit - credit);
    const rows: WorkingRow[] = [
      ...(at === 'closing' ? [{ label: `Opening · ${dayBefore(from)}`, value: openingValue, how: opening }] : []),
      { label: 'Debits', value: debit, how: () => side('debit') },
      { label: 'Credits', value: money(-credit), how: () => side('credit') },
    ];
    return {
      title: name, value: at === 'closing' ? closing : money(debit - credit),
      formula: at === 'closing' ? `${name} at ${to}: the opening, plus debits, less credits.` : `${name}: debits less credits ${from} to ${to}.`,
      rows,
    };
  }

  private accountsOf(types: string[], label: string, exceptRoles: string[], scope: WorkingScope): Working | null {
    if (!this.source.lines) return null;
    const book = scope.bookId || this.source.bookId || this.source.holders[0]?.bookId || '';
    const except = new Set(exceptRoles.map((role) => this.resolver.account(role, this.source.basis, book)?.code).filter(Boolean) as string[]);
    const leaves = this.source.accounts.filter((account) => types.includes(account.type) && !account.isHeader && !except.has(account.code));
    const rows: WorkingRow[] = leaves.map((account) => {
      const working = this.account(account.code, 'closing', scope)!;
      return { label: `${account.code} ${account.name}`, value: working.value as number, how: () => working };
    }).filter((row) => cents(row.value as number) !== 0);
    return {
      title: label, value: sum(rows.map((row) => row.value as number)),
      formula: `${label} at ${this.source.to}: the closing balance of every ${types.map((type) => type.toLowerCase()).join(' and ')} account in the trial balance${except.size ? ', less those shown apart' : ''}, debits positive and credits in brackets. Each account opens on its opening, debits and credits.`,
      rows,
    };
  }

  /**
   * A figure made of one cause opens straight on that cause's working (the stretches, or the entries),
   * with the cause named in its formula, rather than a list of one.
   */
  private single(rows: WorkingRow[]): Working | null {
    if (rows.length !== 1 || !rows[0].how) return null;
    const inner = rows[0].how();
    const named = [rows[0].label, rows[0].sub].filter(Boolean).join(' · ');
    return { ...inner, formula: `All of it is ${named}. ${inner.formula}` };
  }

  private empty(title: string, value: number | string | null): Working {
    return { title, value, formula: 'Nothing more on this page explains it.', rows: [] };
  }
}

/** Which roll-forward column a face move falls in (as positionRolls reads it). */
function parColumn(cause: string): MoveColumn {
  if (cause === 'OPENING' || cause === 'TRANSFER_IN' || cause === 'TRANSFER_OUT') return 'broughtIn';
  if (cause === 'PURCHASE' || cause === 'PIK' || cause === 'SPLIT') return 'added';
  return 'relieved';
}

function clipStart(row: { startsOn: string }, from: string): string {
  return row.startsOn < from ? from : row.startsOn;
}

function clipEnd(row: { endsOn: string }, to: string): string {
  return row.endsOn < nextDay(to) ? row.endsOn : nextDay(to);
}

function daysInPeriod(row: { startsOn: string; endsOn: string }, from: string, to: string): number {
  const start = clipStart(row, from);
  const end = clipEnd(row, to);
  return Math.max(0, Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000));
}

function negated(working: Working): Working {
  const flip = (value: number | string | null) => (typeof value === 'number' ? money(-value) : value);
  return {
    ...working,
    value: flip(working.value),
    // Only this level reads the other way: what each row opens keeps the ledger's signs.
    rows: working.rows.map((row) => ({ ...row, value: flip(row.value) })),
  };
}
