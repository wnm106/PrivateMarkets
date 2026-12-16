/**
 * The administrator pack: what a third-party administrator takes from a book for a period, as files
 * (docs/INVESTMENT_ACCOUNTING.md, "The administrator pack"). Pure. Nothing is entered for it: each file
 * is the figures another tab already shows, laid out one row a record with the pack's key on every row,
 * so the administrator can tell a second copy of the same pack from a new one.
 *
 *   TRANSACTIONS   every entry of the period with what it moved
 *   POSITIONS      each position at the end day: units or par, cost, fair value, what is receivable
 *   CAPITAL        each owner's capital account for the period, which is how the result was allocated
 *   TRIAL_BALANCE  each account's opening, debits, credits and closing
 */

const round = (amount: number) => Math.round((Number(amount) || 0) * 100) / 100 + 0;

export type AdminPackFileCode = 'TRANSACTIONS' | 'POSITIONS' | 'CAPITAL' | 'TRIAL_BALANCE';
export const ADMIN_PACK_FILE_CODES: AdminPackFileCode[] = ['TRANSACTIONS', 'POSITIONS', 'CAPITAL', 'TRIAL_BALANCE'];

export const ADMIN_PACK_FILES: Record<AdminPackFileCode, { label: string; holds: string; from: string }> = {
  TRANSACTIONS: { label: 'Transactions', holds: 'Every entry dated in the period, one row an entry, with the cash, cost, receivable and gain it moved.', from: 'Activity' },
  POSITIONS: { label: 'Positions and valuation', holds: 'Each position at the end day: par or units, amortized cost, fair value, unrealized and what is receivable.', from: 'Positions' },
  CAPITAL: { label: 'Capital accounts', holds: "Each owner's opening balance, contributions, distributions, share of the result, fee, carry and closing balance.", from: 'Fund, Capital accounts' },
  TRIAL_BALANCE: { label: 'Trial balance', holds: "Each account's opening balance, debits, credits and closing balance.", from: 'Ledger, Trial balance' },
};

export interface AdminPackTransaction {
  entryId: string; date: string; settles: string | null; type: string; description: string; position: string | null; positionId: string | null; face: number | null;
  cash: number; cost: number; amortization: number; interestReceivable: number; unrealized: number; realizedGain: number; fxGain: number; pnl: number;
  currency: string | null; cashLocal: number | null; status: string; adjustsDay: string | null; source: string | null;
}
export interface AdminPackPosition {
  positionId: string | null; position: string | null; par: number; amortizedCost: number; interestReceivable: number; pikReceivable: number; fairValue: number; total: number;
}
type CapitalColumn = { opening: number; contributions: number; distributions: number; result: number; fee: number; carry: number; transfers: number; closing: number };
export interface AdminPackOwner {
  code: string; owner: string; className: string; commitment: number; unfunded: number; units: number | null; share?: number; period: CapitalColumn;
}
export interface AdminPackAccount { account: string; name: string; type: string; heading?: boolean; opening: number; debit: number; credit: number; closing: number }

export interface AdminPackInput {
  bookId: string;
  book: string;
  basis: string;
  from: string;
  to: string;
  /** The last locked day of the book, or null when no day is locked. */
  lockedThrough: string | null;
  /** Set when the book is read as it was known on a past day. */
  knownAt?: string | null;
  /** Null where a part is not read or the book does not keep it. */
  transactions: readonly AdminPackTransaction[] | null;
  positions: readonly AdminPackPosition[] | null;
  owners: readonly AdminPackOwner[] | null;
  accounts: readonly AdminPackAccount[] | null;
}

type Cell = string | number | null;
export interface AdminPackFile { code: AdminPackFileCode; label: string; columns: string[]; rows: Cell[][] }

/** The pack's key: the same book, basis, period and knowledge day always give the same key. */
export function adminPackKey(input: Pick<AdminPackInput, 'bookId' | 'basis' | 'from' | 'to' | 'knownAt'>): string {
  const day = (value: string) => value.slice(0, 10).replace(/-/g, '');
  const known = input.knownAt ? `-K${day(input.knownAt)}` : '';
  return `${input.bookId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()}-${input.basis}-${day(input.from)}-${day(input.to)}${known}`;
}

/** Each file of the pack with its rows. A part that is not read gives a file with no rows. */
export function adminPackFiles(input: AdminPackInput): AdminPackFile[] {
  const key = adminPackKey(input);
  const lead = [key, input.book, input.basis];
  const transactions: AdminPackFile = {
    code: 'TRANSACTIONS', label: ADMIN_PACK_FILES.TRANSACTIONS.label,
    columns: ['Pack', 'Book', 'Basis', 'Entry', 'Date', 'Settles', 'Type', 'Description', 'Position', 'Position id', 'Par or units', 'Cash', 'Cost', 'Amortization', 'Interest receivable', 'Unrealized', 'Realized gain', 'FX gain', 'P&L', 'Currency', 'Cash in currency', 'Status', 'Corrects day', 'Source'],
    rows: (input.transactions || []).map((row) => [
      ...lead, row.entryId, row.date, row.settles, row.type, row.description, row.position, row.positionId, row.face == null ? null : round(row.face),
      round(row.cash), round(row.cost), round(row.amortization), round(row.interestReceivable), round(row.unrealized), round(row.realizedGain), round(row.fxGain), round(row.pnl),
      row.currency, row.cashLocal == null ? null : round(row.cashLocal), row.status, row.adjustsDay, row.source,
    ]),
  };
  const positions: AdminPackFile = {
    code: 'POSITIONS', label: ADMIN_PACK_FILES.POSITIONS.label,
    columns: ['Pack', 'Book', 'Basis', 'As of', 'Position', 'Position id', 'Par or units', 'Amortized cost', 'Fair value', 'Unrealized', 'Fair value over cost %', 'Interest receivable', 'PIK receivable', 'P&L in period'],
    rows: (input.positions || []).filter((row) => row.positionId).map((row) => [
      ...lead, input.to, row.position, row.positionId, round(row.par), round(row.amortizedCost), round(row.fairValue), round(row.fairValue - row.amortizedCost),
      round(row.amortizedCost) === 0 ? null : round((row.fairValue / row.amortizedCost) * 100), round(row.interestReceivable), round(row.pikReceivable), round(row.total),
    ]),
  };
  const capital: AdminPackFile = {
    code: 'CAPITAL', label: ADMIN_PACK_FILES.CAPITAL.label,
    columns: ['Pack', 'Book', 'From', 'To', 'Owner', 'Interest', 'Class', 'Commitment', 'Unfunded', 'Units', 'Opening', 'Contributions', 'Distributions', 'Net income and gains', 'Management fee', 'Carried interest', 'Transfers', 'Closing', 'Share %'],
    rows: (input.owners || []).map((row) => [
      key, input.book, input.from, input.to, row.owner, row.code, row.className, round(row.commitment), round(row.unfunded), row.units == null ? null : row.units,
      round(row.period.opening), round(row.period.contributions), round(-row.period.distributions), round(row.period.result), round(row.period.fee), round(row.period.carry), round(row.period.transfers), round(row.period.closing),
      row.share == null ? null : round(row.share),
    ]),
  };
  const trial: AdminPackFile = {
    code: 'TRIAL_BALANCE', label: ADMIN_PACK_FILES.TRIAL_BALANCE.label,
    columns: ['Pack', 'Book', 'Basis', 'From', 'To', 'Account', 'Name', 'Type', 'Opening', 'Debit', 'Credit', 'Closing'],
    rows: (input.accounts || []).filter((row) => !row.heading && (round(row.opening) !== 0 || round(row.debit) !== 0 || round(row.credit) !== 0 || round(row.closing) !== 0)).map((row) => [
      ...lead, input.from, input.to, row.account, row.name, row.type, round(row.opening), round(row.debit), round(row.credit), round(row.closing),
    ]),
  };
  return [transactions, positions, capital, trial];
}

/**
 * The pack as the Ledger tab tells it: its key, whether the period is final, each file with how many
 * rows it holds and its control total, and what to know before handing it over.
 */
export function adminPackStory(input: AdminPackInput | null | undefined) {
  if (!input) return null;
  const files = adminPackFiles(input);
  const read: Record<AdminPackFileCode, boolean> = { TRANSACTIONS: input.transactions != null, POSITIONS: input.positions != null, CAPITAL: input.owners != null, TRIAL_BALANCE: input.accounts != null };
  const final = Boolean(input.lockedThrough && input.to <= input.lockedThrough);
  const sum = (rows: Cell[][], column: number) => round(rows.reduce((total, row) => total + (Number(row[column]) || 0), 0));
  // A control total the administrator can check a loaded file against.
  const control: Record<AdminPackFileCode, { label: string; value: number }> = {
    TRANSACTIONS: { label: 'Net cash', value: sum(files[0].rows, 11) },
    POSITIONS: { label: 'Fair value', value: sum(files[1].rows, 8) },
    CAPITAL: { label: 'Closing capital', value: sum(files[2].rows, 17) },
    TRIAL_BALANCE: { label: 'Debits', value: sum(files[3].rows, 9) },
  };
  const trialCredits = sum(files[3].rows, 10);
  const notes = [
    ...(final ? [] : [input.lockedThrough ? `The book is locked through ${input.lockedThrough}, so the days after it to ${input.to} can still change. Lock the period before the pack is final.` : `No day of the book is locked, so every figure can still change. Lock the period before the pack is final.`]),
    ...(input.knownAt ? [`The book is read as it was known on ${input.knownAt.slice(0, 10)}; the key says so.`] : []),
    ...(read.TRIAL_BALANCE && control.TRIAL_BALANCE.value !== trialCredits ? [`The trial balance's debits (${control.TRIAL_BALANCE.value.toFixed(2)}) and credits (${trialCredits.toFixed(2)}) for the period differ.`] : []),
  ];
  return {
    key: adminPackKey(input),
    book: input.book,
    basis: input.basis,
    period: { from: input.from, to: input.to },
    lockedThrough: input.lockedThrough,
    final,
    standing: final ? 'Final: every day of the period is locked' : 'Not final: the period is not locked through its end',
    knownAt: input.knownAt ? input.knownAt.slice(0, 10) : null,
    files: files.map((file) => ({
      code: file.code,
      label: file.label,
      holds: ADMIN_PACK_FILES[file.code].holds,
      from: ADMIN_PACK_FILES[file.code].from,
      read: read[file.code],
      rows: file.rows.length,
      columns: file.columns.length,
      controlLabel: control[file.code].label,
      control: control[file.code].value,
      fileName: adminPackFileName(input.book, file.code, input.to),
    })),
    rows: files.reduce((total, file) => total + file.rows.length, 0),
    notes,
  };
}
export type AdminPackStory = NonNullable<ReturnType<typeof adminPackStory>>;

/** One file as CSV: a header row, then one row a record. Text that a spreadsheet would run as a formula is kept as text. */
export function adminPackCsv(file: AdminPackFile): string {
  const cell = (value: Cell) => {
    if (value == null) return '';
    if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(2);
    const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [file.columns, ...file.rows].map((row) => row.map(cell).join(',')).join('\n');
}

export function adminPackFileName(book: string, code: AdminPackFileCode, to: string): string {
  return `${book} ${ADMIN_PACK_FILES[code].label.toLowerCase()} ${to}.csv`.replace(/[^\w. -]+/g, '').replace(/\s+/g, ' ');
}
