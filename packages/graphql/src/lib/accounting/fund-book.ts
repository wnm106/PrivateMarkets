/**
 * The fund book: who keeps each part of a fund's books, the administrator's journals loaded onto
 * ours, and the NAV proof (docs/FUND_ACCOUNTING.md, sections 1 and 2). Pure: built from
 * public.accounting_admin_book (supabase/migrations/20270110140000_accounting_fund_book.sql) and the
 * book's own trial balance. Nothing here books anything.
 *
 * The proof: our net assets are the accounts we keep (the investment book), plus the accounts the
 * administrator keeps as its journals posted them, plus whatever is left in clearing. The
 * administrator's net assets are its journals added up. Every account the administrator keeps is
 * its own figure on both sides, so the difference can only sit on the accounts we keep, or in
 * clearing: each is listed, and they add to the difference.
 */
import { money } from './money';
import type { AccountType } from './types';

export const FUND_PARTS = ['INVESTMENTS', 'CASH', 'CAPITAL', 'FEES', 'ALLOCATION', 'CARRY'] as const;
export type FundPart = (typeof FUND_PARTS)[number];
export type FundKeeper = 'OURS' | 'ADMINISTRATOR' | 'OFF';

export const FUND_PART_LABELS: Record<FundPart, string> = {
  INVESTMENTS: 'Investments', CASH: 'Cash and financing', CAPITAL: 'Capital', FEES: 'Fees and expenses', ALLOCATION: 'Allocation to owners', CARRY: 'Carry',
};
export const FUND_KEEPER_LABELS: Record<FundKeeper, string> = { OURS: 'Kept here', ADMINISTRATOR: 'The administrator', OFF: 'Off' };

/** The three settings most managers use. Each is only a preset of the parts. */
export const FUND_BOOK_PRESETS = {
  INVESTMENT_ONLY: { label: 'Investment book only', parts: { CASH: 'OURS', CAPITAL: 'OFF', FEES: 'OFF', ALLOCATION: 'OFF', CARRY: 'OFF' } },
  ADMINISTRATOR_FED: { label: 'Administrator-fed fund book', parts: { CASH: 'ADMINISTRATOR', CAPITAL: 'ADMINISTRATOR', FEES: 'ADMINISTRATOR', ALLOCATION: 'ADMINISTRATOR', CARRY: 'ADMINISTRATOR' } },
  FULL: { label: 'Full fund book', parts: { CASH: 'OURS', CAPITAL: 'OURS', FEES: 'OURS', ALLOCATION: 'OURS', CARRY: 'OURS' } },
} as const satisfies Record<string, { label: string; parts: Record<Exclude<FundPart, 'INVESTMENTS'>, FundKeeper> }>;
export type FundBookPreset = keyof typeof FUND_BOOK_PRESETS;

/** The fund-level accounts the shared chart carries beside the investment book's (supabase/seed/accounting_standard.sql). */
export const FUND_BOOK_ACCOUNTS: Array<{ code: string; name: string; type: AccountType; parent: string | null; isHeader: boolean; part: FundPart }> = [
  { code: '1195', name: 'Administrator clearing', type: 'ASSET', parent: '11', isHeader: false, part: 'INVESTMENTS' },
  { code: '14', name: 'Other assets', type: 'ASSET', parent: '1', isHeader: true, part: 'FEES' },
  { code: '1400', name: 'Capital contributions receivable', type: 'ASSET', parent: '14', isHeader: false, part: 'CAPITAL' },
  { code: '1450', name: 'Prepaid expenses and other assets', type: 'ASSET', parent: '14', isHeader: false, part: 'FEES' },
  { code: '2300', name: 'Management fee payable', type: 'LIABILITY', parent: '2', isHeader: false, part: 'FEES' },
  { code: '2350', name: 'Carried interest payable', type: 'LIABILITY', parent: '2', isHeader: false, part: 'CARRY' },
  { code: '2400', name: 'Distributions payable', type: 'LIABILITY', parent: '2', isHeader: false, part: 'CAPITAL' },
  { code: '2450', name: 'Capital received in advance', type: 'LIABILITY', parent: '2', isHeader: false, part: 'CAPITAL' },
  { code: '31', name: "Partners' capital", type: 'EQUITY', parent: '3', isHeader: true, part: 'CAPITAL' },
  { code: '3100', name: 'Capital contributions', type: 'EQUITY', parent: '31', isHeader: false, part: 'CAPITAL' },
  { code: '3200', name: 'Distributions', type: 'EQUITY', parent: '31', isHeader: false, part: 'CAPITAL' },
  { code: '3300', name: 'Accumulated net results', type: 'EQUITY', parent: '31', isHeader: false, part: 'ALLOCATION' },
  { code: '3400', name: 'Syndication and offering costs', type: 'EQUITY', parent: '31', isHeader: false, part: 'CAPITAL' },
  { code: '4700', name: 'Other income', type: 'INCOME', parent: '4', isHeader: false, part: 'FEES' },
  { code: '5200', name: 'Management fees', type: 'EXPENSE', parent: '5', isHeader: false, part: 'FEES' },
  { code: '5300', name: 'Professional fees', type: 'EXPENSE', parent: '5', isHeader: false, part: 'FEES' },
  { code: '5310', name: 'Administration fees', type: 'EXPENSE', parent: '5', isHeader: false, part: 'FEES' },
  { code: '5400', name: 'Carried interest', type: 'EXPENSE', parent: '5', isHeader: false, part: 'CARRY' },
  { code: '5500', name: 'Organizational costs', type: 'EXPENSE', parent: '5', isHeader: false, part: 'FEES' },
];

export interface AdminBookRead {
  to: string;
  canManage: boolean;
  clearingAccount: string | null;
  parts: Array<{ part: FundPart; keptBy: FundKeeper; startsOn: string | null }>;
  accounts: Array<{ account: string; name: string; type: AccountType; part: FundPart; keptBy: FundKeeper; adminBalance: number; adminLines: number }>;
  entryCount: number;
  entries: Array<{ ref: string; date: string; description: string | null; version: number; postedDebits: number; recordedAt: string; lines: Array<{ adminAccount: string; account: string; part: FundPart; keptBy: FundKeeper; amount: number; posted: boolean }> }>;
  loads: Array<{ id: string; file: string; entries: number; new: number; changed: number; same: number; firstDate: string | null; lastDate: string | null; loadedAt: string; loadedByName: string | null }>;
  accountMap: Array<{ adminAccount: string; account: string; thisBookOnly: boolean }>;
}

/** Which preset the parts are, or null when the fund sits between them. */
export function fundBookSetting(parts: ReadonlyArray<{ part: FundPart; keptBy: FundKeeper }>): FundBookPreset | null {
  const now = new Map(parts.map((row) => [row.part, row.keptBy]));
  for (const key of Object.keys(FUND_BOOK_PRESETS) as FundBookPreset[]) {
    const preset = FUND_BOOK_PRESETS[key].parts as Record<string, FundKeeper>;
    if (Object.keys(preset).every((part) => now.get(part as FundPart) === preset[part])) return key;
  }
  return null;
}

const balanceSheet = (type: AccountType) => type === 'ASSET' || type === 'LIABILITY';

/**
 * The fund book's story. `closing` is our trial balance to the same day (account -> balance, debit
 * positive). Null when the database has no fund book yet.
 */
export function fundBookStory(read: AdminBookRead | null | undefined, closing: ReadonlyArray<{ account: string; balance: number }>) {
  if (!read) return null;
  const ours = new Map(closing.map((row) => [row.account, Number(row.balance) || 0]));
  const setting = fundBookSetting(read.parts);
  const fed = read.parts.some((row) => row.keptBy === 'ADMINISTRATOR');
  const accounts = read.accounts.map((row) => ({ ...row, adminBalance: money(Number(row.adminBalance) || 0), ourBalance: money(ours.get(row.account) || 0), clearing: row.account === read.clearingAccount }));
  const sheet = accounts.filter((row) => balanceSheet(row.type));
  const sum = (rows: typeof accounts, pick: (row: (typeof accounts)[number]) => number) => money(rows.reduce((total, row) => total + pick(row), 0));

  const investmentBook = sum(sheet.filter((row) => row.keptBy === 'OURS' && !row.clearing), (row) => row.ourBalance);
  const fundAccounts = sum(sheet.filter((row) => row.keptBy === 'ADMINISTRATOR'), (row) => row.ourBalance);
  const clearing = sum(sheet.filter((row) => row.clearing), (row) => row.ourBalance);
  const ourNav = money(investmentBook + fundAccounts + clearing);
  const adminNav = sum(sheet, (row) => row.adminBalance);
  const difference = money(adminNav - ourNav);

  // Where the difference sits: each account kept here, the administrator's balance less ours; then clearing.
  const breaks: Array<{ account: string; name: string; part: string; administrator: number; ours: number; difference: number; kind: 'ACCOUNT' | 'CLEARING' }> = sheet
    .filter((row) => row.keptBy === 'OURS' && !row.clearing && money(row.adminBalance - row.ourBalance) !== 0)
    .map((row) => ({ account: row.account, name: row.name, part: FUND_PART_LABELS[row.part], administrator: row.adminBalance, ours: row.ourBalance, difference: money(row.adminBalance - row.ourBalance), kind: 'ACCOUNT' as const }));
  if (clearing !== 0) {
    const account = sheet.find((row) => row.clearing);
    breaks.push({ account: account?.account || '', name: account?.name || 'Administrator clearing', part: 'Clearing', administrator: 0, ours: clearing, difference: money(-clearing), kind: 'CLEARING' });
  }
  // An account the administrator keeps should read the same on both sides once the run has posted its journals.
  const notPosted = sheet
    .filter((row) => row.keptBy === 'ADMINISTRATOR' && money(row.adminBalance - row.ourBalance) !== 0)
    .map((row) => ({ account: row.account, name: row.name, administrator: row.adminBalance, ours: row.ourBalance, difference: money(row.adminBalance - row.ourBalance) }));
  const explained = money(breaks.reduce((total, row) => total + row.difference, 0) + notPosted.reduce((total, row) => total + row.difference, 0));

  return {
    to: read.to,
    canManage: Boolean(read.canManage),
    setting,
    settingLabel: setting ? FUND_BOOK_PRESETS[setting].label : 'A setting of its own',
    administratorFed: fed,
    parts: read.parts.map((row) => ({ part: row.part, label: FUND_PART_LABELS[row.part], keptBy: row.keptBy, keeper: FUND_KEEPER_LABELS[row.keptBy], since: row.startsOn })),
    proof: fed || read.entryCount > 0 ? {
      investmentBook, fundAccounts, clearing, ourNav, administratorNav: adminNav, difference,
      ties: difference === 0,
      breaks: breaks.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference)),
      notPosted,
      /** Zero when the lines listed add to the difference: nothing is unexplained. */
      unexplained: money(difference - explained),
      status: read.entryCount === 0 ? 'No administrator journal is loaded to this day.' : notPosted.length ? 'Run the books: some administrator journals are loaded and not yet posted.' : difference === 0 ? 'Our NAV equals the administrator\'s.' : `${breaks.length} ${breaks.length === 1 ? 'account differs' : 'accounts differ'} from the administrator.`,
    } : null,
    loads: read.loads.map((row) => ({ ...row })),
    entryCount: Number(read.entryCount) || 0,
    entries: read.entries.map((entry) => ({
      ref: entry.ref, date: entry.date, description: entry.description || entry.ref, version: entry.version,
      debits: money(entry.lines.reduce((total, line) => total + Math.max(Number(line.amount) || 0, 0), 0)),
      posted: money(Number(entry.postedDebits) || 0),
      lines: entry.lines.map((line) => ({ adminAccount: line.adminAccount, account: line.account, amount: money(Number(line.amount) || 0), treatment: line.posted ? 'Posted to our books' : 'Kept beside ours' })),
    })),
    entriesLeftOut: Math.max(0, (Number(read.entryCount) || 0) - read.entries.length),
    mappedAccounts: read.accountMap.length,
  };
}
export type FundBookStory = NonNullable<ReturnType<typeof fundBookStory>>;

// ---------------------------------------------------------------------------------------------
// Reading an administrator's general ledger file

export interface AdminFileEntry { ref: string; date: string; description: string; lines: Array<{ account: string; amount: number }> }

/** One line of CSV into cells: quoted cells may hold commas and doubled quotes. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

const HEADINGS: Record<'ref' | 'date' | 'account' | 'accountName' | 'debit' | 'credit' | 'amount' | 'description', RegExp> = {
  ref: /^(journal|je|entry|transaction|trans|txn|voucher|batch|document|doc)[ _-]*(id|no|number|ref|reference|#)?$|^(reference|ref)$/i,
  date: /^(posting|effective|gl|journal|transaction|trans|value|entry)?[ _-]*date$/i,
  account: /^(gl[ _-]*)?(account|acct)[ _-]*(code|number|no|#|id)?$/i,
  accountName: /^(gl[ _-]*)?(account|acct)[ _-]*(name|description|desc|title)$/i,
  debit: /^(debit|dr)s?([ _-]*amount)?$/i,
  credit: /^(credit|cr)s?([ _-]*amount)?$/i,
  amount: /^(net[ _-]*)?(amount|value)([ _-]*\(?(base|local|usd)\)?)?$/i,
  description: /^(description|desc|memo|narrative|narration|comment|comments|line[ _-]*description|journal[ _-]*description)$/i,
};

export const numberOf = (cell: string | undefined): number | null => {
  const text = (cell || '').trim();
  if (!text) return 0;
  const negative = /^\(.*\)$/.test(text) || /^-/.test(text) || /-$/.test(text);
  const digits = text.replace(/[^0-9.]/g, '');
  if (!digits || Number.isNaN(Number(digits))) return null;
  return (negative ? -1 : 1) * Number(digits);
};

export const dayOf = (cell: string | undefined): string | null => {
  const text = (cell || '').trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (match) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (match) return `${match[3]}-${match[1].padStart(2, '0')}-${match[2].padStart(2, '0')}`;
  return null;
};

/**
 * An administrator's general ledger detail, as CSV, into journals. It needs a date, an account
 * and either Debit and Credit columns or one Amount column (debit positive). Rows with the same
 * journal reference are one journal; with no reference column, each day's rows are one journal.
 * Dates are YYYY-MM-DD or MM/DD/YYYY. Returns what stops it instead of guessing.
 */
export function parseAdminLedgerCsv(text: string): { entries: AdminFileEntry[]; lines: number; columns: Record<string, string>; problems: string[] } {
  const rows = csvRows(text);
  const problems: string[] = [];
  if (rows.length < 2) return { entries: [], lines: 0, columns: {}, problems: ['The file has no rows under its headings.'] };
  const head = rows[0].map((cell) => cell.trim());
  const at = {} as Record<keyof typeof HEADINGS, number>;
  for (const key of Object.keys(HEADINGS) as Array<keyof typeof HEADINGS>) at[key] = head.findIndex((cell, index) => HEADINGS[key].test(cell) && !Object.values(at).includes(index));
  const columns: Record<string, string> = {};
  for (const key of Object.keys(at) as Array<keyof typeof HEADINGS>) if (at[key] >= 0) columns[key] = head[at[key]];
  if (at.date < 0) problems.push('No date column was found. Name one Date or Posting date.');
  if (at.account < 0 && at.accountName < 0) problems.push('No account column was found. Name one Account.');
  if (at.amount < 0 && (at.debit < 0 || at.credit < 0)) problems.push('No amounts were found. The file needs Debit and Credit columns, or one Amount column.');
  if (problems.length) return { entries: [], lines: 0, columns, problems };

  const byRef = new Map<string, AdminFileEntry>();
  let lines = 0;
  rows.slice(1).forEach((row, index) => {
    const line = index + 2;
    const date = dayOf(row[at.date]);
    const code = at.account >= 0 ? (row[at.account] || '').trim() : '';
    const name = at.accountName >= 0 ? (row[at.accountName] || '').trim() : '';
    const account = [code, name].filter(Boolean).join(' ');
    const debit = at.debit >= 0 ? numberOf(row[at.debit]) : 0;
    const credit = at.credit >= 0 ? numberOf(row[at.credit]) : 0;
    const net = at.amount >= 0 && (at.debit < 0 || at.credit < 0) ? numberOf(row[at.amount]) : debit == null || credit == null ? null : debit - credit;
    if (!date) { if (problems.length < 20) problems.push(`Row ${line}: "${(row[at.date] || '').trim()}" is not a date (use YYYY-MM-DD or MM/DD/YYYY).`); return; }
    if (!account) { if (problems.length < 20) problems.push(`Row ${line} has no account.`); return; }
    if (net == null) { if (problems.length < 20) problems.push(`Row ${line} has an amount that is not a number.`); return; }
    if (money(net) === 0) return;
    const given = at.ref >= 0 ? (row[at.ref] || '').trim() : '';
    const ref = given || `${date}`;
    const key = `${ref}`;
    let entry = byRef.get(key);
    if (!entry) { entry = { ref, date, description: at.description >= 0 ? (row[at.description] || '').trim() : '', lines: [] }; byRef.set(key, entry); }
    else if (entry.date !== date && problems.length < 20) problems.push(`Journal ${ref} has rows on ${entry.date} and ${date}. A journal has one day.`);
    entry.lines.push({ account, amount: money(net) });
    lines += 1;
  });
  return { entries: [...byRef.values()], lines, columns, problems };
}

// ---------------------------------------------------------------------------------------------
// Reading an administrator's trial balance, where it sends no ledger detail

const BALANCE_HEADING = /^(ending|closing|period[ _-]*end|net|ytd)?[ _-]*(balance|bal)([ _-]*\(?(base|local|usd)\)?)?$/i;

/** The reference a trial balance's journal is loaded under: one a day, so the same day loaded again replaces it. */
export const trialBalanceRef = (date: string) => `TB ${date}`;

/**
 * An administrator's trial balance, as CSV, into balances by account, debit positive. It needs an
 * account column and a Balance column, or Debit and Credit columns. A total row is left out. A
 * trial balance adds to zero; one that does not is a problem, not something to plug.
 */
export function parseAdminTrialBalanceCsv(text: string): { rows: Array<{ account: string; balance: number }>; total: number; columns: Record<string, string>; problems: string[] } {
  const rows = csvRows(text);
  const problems: string[] = [];
  if (rows.length < 2) return { rows: [], total: 0, columns: {}, problems: ['The file has no rows under its headings.'] };
  const head = rows[0].map((cell) => cell.trim());
  const find = (pattern: RegExp, not: number[] = []) => head.findIndex((cell, index) => pattern.test(cell) && !not.includes(index));
  const account = find(HEADINGS.account);
  const accountName = find(HEADINGS.accountName, [account]);
  const debit = find(HEADINGS.debit);
  const credit = find(HEADINGS.credit);
  const balance = find(BALANCE_HEADING) >= 0 ? find(BALANCE_HEADING) : find(HEADINGS.amount);
  const columns: Record<string, string> = {};
  for (const [key, index] of Object.entries({ account, accountName, debit, credit, balance })) if (index >= 0) columns[key] = head[index];
  if (account < 0 && accountName < 0) problems.push('No account column was found. Name one Account.');
  if (balance < 0 && (debit < 0 || credit < 0)) problems.push('No balances were found. The file needs a Balance column, or Debit and Credit columns.');
  if (problems.length) return { rows: [], total: 0, columns, problems };
  const by = new Map<string, number>();
  rows.slice(1).forEach((row, index) => {
    const name = [account >= 0 ? (row[account] || '').trim() : '', accountName >= 0 ? (row[accountName] || '').trim() : ''].filter(Boolean).join(' ');
    if (!name || /^(grand[ _-]*)?totals?\b/i.test(name)) return;
    const dr = debit >= 0 ? numberOf(row[debit]) : 0;
    const cr = credit >= 0 ? numberOf(row[credit]) : 0;
    const value = balance >= 0 && (debit < 0 || credit < 0) ? numberOf(row[balance]) : dr == null || cr == null ? null : dr - cr;
    if (value == null) { if (problems.length < 20) problems.push(`Row ${index + 2} has a balance that is not a number.`); return; }
    by.set(name, money((by.get(name) || 0) + value));
  });
  const out = [...by].map(([name, value]) => ({ account: name, balance: value }));
  const total = money(out.reduce((sum, row) => sum + row.balance, 0));
  if (!out.length) problems.push('The file has no account with a balance.');
  else if (total !== 0) problems.push(`The trial balance does not add to zero: debits less credits come to ${total.toFixed(2)}.`);
  return { rows: out, total, columns, problems };
}

/**
 * A trial balance at a day as one journal: each account's balance less what is already loaded for
 * it to that day. An account loaded before and absent from the trial balance is taken as nil and
 * reversed. Null when nothing moved.
 */
export function trialBalanceJournal(rows: ReadonlyArray<{ account: string; balance: number }>, loaded: ReadonlyArray<{ adminAccount: string; balance: number }>, date: string) {
  const before = new Map(loaded.map((row) => [row.adminAccount, money(Number(row.balance) || 0)]));
  const lines: AdminFileEntry['lines'] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    seen.add(row.account);
    const moved = money(row.balance - (before.get(row.account) || 0));
    if (moved !== 0) lines.push({ account: row.account, amount: moved });
  }
  const absent: string[] = [];
  for (const [account, value] of before) if (!seen.has(account) && value !== 0) { lines.push({ account, amount: money(-value) }); absent.push(account); }
  const entry: AdminFileEntry | null = lines.length ? { ref: trialBalanceRef(date), date, description: `Trial balance at ${date}: movement since what was loaded`, lines } : null;
  return { entry, accounts: rows.length, moved: lines.length, absent, debits: money(lines.reduce((sum, line) => sum + Math.max(0, line.amount), 0)) };
}
