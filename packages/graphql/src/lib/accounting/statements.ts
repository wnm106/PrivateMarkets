/**
 * A book's statement suite for a period: the statement of assets and liabilities, the statement
 * of operations, the statement of changes in net assets and the schedule of investments. Pure:
 * laid out from the trial balance and the portfolio the other tabs draw, so each statement ties to
 * them by construction. Every statement has the same shape (columns, then rows of amounts), which
 * the Statements tab draws, publishes and exports as CSV.
 *
 * These are the investment book's statements. Management fees, fund expenses and investor capital
 * are not booked here until the fund book is (docs/FUND_ACCOUNTING.md), and each statement says so.
 */
import { money } from './money';
import { chartStatements, type StatementLineDef } from './statement-lines';

export type StatementKey = 'assetsAndLiabilities' | 'operations' | 'changesInNetAssets' | 'scheduleOfInvestments';
export const STATEMENT_TITLES: Record<StatementKey, string> = {
  assetsAndLiabilities: 'Statement of assets and liabilities',
  operations: 'Statement of operations',
  changesInNetAssets: 'Statement of changes in net assets',
  scheduleOfInvestments: 'Schedule of investments',
};
export const STATEMENT_KEYS = Object.keys(STATEMENT_TITLES) as StatementKey[];

export interface StatementRow {
  /** A stable key for the row within its statement. */
  key: string;
  label: string;
  /** Indent: 0 for a heading or total, 1 and up for the lines under it. */
  level: number;
  kind: 'heading' | 'line' | 'total';
  /** One amount per column after the first; null leaves the cell empty. */
  amounts: Array<number | null>;
  /** The account behind a line, when it is one account. */
  account?: string;
  /** The NAV chart line the row is, or reports under, when the statement is laid out in chart lines. */
  line?: string;
  /** How a worked-out line is worked out, and its parts, for right-click. */
  formula?: string;
  parts?: Array<{ label: string; amount: number }>;
}

export interface Statement {
  key: StatementKey;
  title: string;
  /** "As of 2026-11-30" or "2026-11-01 to 2026-11-30". */
  period: string;
  /** The amount columns' headings, and which are percentages. */
  columns: Array<{ label: string; percent?: boolean }>;
  rows: StatementRow[];
  note: string;
}

export interface StatementAccount {
  account: string;
  name: string;
  type: string;
  level: number;
  heading: boolean;
  opening: number;
  closing: number;
}

export interface StatementsInput {
  book: string;
  basis: string;
  from: string;
  to: string;
  accounts: StatementAccount[];
  /** The positions held at the end day, from the Overview's portfolio. */
  portfolio: Array<{ position: string; par: number; amortizedCost: number; fairValue: number; exited?: boolean }>;
  /** The day the books are locked through, and the month they are closed through. */
  lockedThrough: string | null;
  closedThrough: string | null;
  /**
   * The NAV chart the statements are laid out in, and each account's line (setup statementLines and
   * statementLine). Without it, or with no line, the three statements fall back to one row per account.
   */
  chart?: {
    lines: StatementLineDef[];
    lineOf: (account: string) => string | null | undefined;
    /** Lines the fund's NAV statement shows, so the two show the same line items. */
    onNavStatement?: ReadonlySet<string>;
  } | null;
}

const INVESTMENT_BOOK_NOTE = "The investment book only: management fees, fund expenses and investor capital are not booked here, so net assets are not the fund's NAV.";

/** Whether the period's figures can still move: final when the end day is in a closed month, posted when its days are locked. */
export function statementStanding(input: Pick<StatementsInput, 'to' | 'lockedThrough' | 'closedThrough'>): { key: 'CLOSED' | 'LOCKED' | 'OPEN'; label: string } {
  if (input.closedThrough && input.to <= input.closedThrough) return { key: 'CLOSED', label: 'Closed: the month is certified.' };
  if (input.lockedThrough && input.to <= input.lockedThrough) return { key: 'LOCKED', label: 'Locked, not closed: the days are posted; the month is not certified yet.' };
  return { key: 'OPEN', label: 'Open: days after the lock are computed and can move on the next run.' };
}

export function bookStatements(input: StatementsInput) {
  const leaves = input.accounts.filter((row) => !row.heading);
  const of = (type: string) => leaves.filter((row) => row.type === type);
  const moved = (row: StatementAccount) => money(row.closing - row.opening);
  const asOf = `As of ${input.to}`;
  const period = `${input.from} to ${input.to}`;

  // Assets and liabilities: debit balances positive; liabilities shown as positive amounts owed.
  const assets = of('ASSET').filter((row) => row.closing !== 0 || row.opening !== 0);
  const liabilities = of('LIABILITY').filter((row) => row.closing !== 0 || row.opening !== 0);
  const totalAssets = money(assets.reduce((sum, row) => sum + row.closing, 0));
  const totalAssetsOpening = money(assets.reduce((sum, row) => sum + row.opening, 0));
  const totalLiabilities = money(-liabilities.reduce((sum, row) => sum + row.closing, 0));
  const totalLiabilitiesOpening = money(-liabilities.reduce((sum, row) => sum + row.opening, 0));
  const netAssets = money(totalAssets - totalLiabilities);
  const netAssetsOpening = money(totalAssetsOpening - totalLiabilitiesOpening);
  const assetsAndLiabilities: Statement = {
    key: 'assetsAndLiabilities', title: STATEMENT_TITLES.assetsAndLiabilities, period: asOf,
    columns: [{ label: input.to }, { label: `Day before ${input.from}` }],
    rows: [
      { key: 'assets', label: 'Assets', level: 0, kind: 'heading', amounts: [null, null] },
      ...assets.map((row) => ({ key: row.account, label: row.name, level: 1, kind: 'line' as const, amounts: [money(row.closing), money(row.opening)], account: row.account })),
      { key: 'totalAssets', label: 'Total assets', level: 0, kind: 'total', amounts: [totalAssets, totalAssetsOpening] },
      { key: 'liabilities', label: 'Liabilities', level: 0, kind: 'heading', amounts: [null, null] },
      ...liabilities.map((row) => ({ key: row.account, label: row.name, level: 1, kind: 'line' as const, amounts: [money(-row.closing), money(-row.opening)], account: row.account })),
      { key: 'totalLiabilities', label: 'Total liabilities', level: 0, kind: 'total', amounts: [totalLiabilities, totalLiabilitiesOpening] },
      { key: 'netAssets', label: 'Net assets', level: 0, kind: 'total', amounts: [netAssets, netAssetsOpening] },
    ],
    note: INVESTMENT_BOOK_NOTE,
  };

  // Operations: what each income and expense account moved in the period. Income is a credit, shown positive.
  const income = of('INCOME').map((row) => ({ row, amount: money(-moved(row)) })).filter((item) => item.amount !== 0);
  const expenses = of('EXPENSE').map((row) => ({ row, amount: moved(row) })).filter((item) => item.amount !== 0);
  const totalIncome = money(income.reduce((sum, item) => sum + item.amount, 0));
  const totalExpenses = money(expenses.reduce((sum, item) => sum + item.amount, 0));
  const fromOperations = money(totalIncome - totalExpenses);
  const operations: Statement = {
    key: 'operations', title: STATEMENT_TITLES.operations, period,
    columns: [{ label: period }],
    rows: [
      { key: 'income', label: 'Investment income and gains', level: 0, kind: 'heading', amounts: [null] },
      ...income.map((item) => ({ key: item.row.account, label: item.row.name, level: 1, kind: 'line' as const, amounts: [item.amount], account: item.row.account })),
      { key: 'totalIncome', label: 'Total investment income and gains', level: 0, kind: 'total', amounts: [totalIncome] },
      { key: 'expenses', label: 'Expenses', level: 0, kind: 'heading', amounts: [null] },
      ...expenses.map((item) => ({ key: item.row.account, label: item.row.name, level: 1, kind: 'line' as const, amounts: [item.amount], account: item.row.account })),
      { key: 'totalExpenses', label: 'Total expenses', level: 0, kind: 'total', amounts: [totalExpenses] },
      { key: 'fromOperations', label: 'Net increase (decrease) in net assets from operations', level: 0, kind: 'total', amounts: [fromOperations] },
    ],
    note: `Income and realized and unrealized gains are shown together, by account. ${INVESTMENT_BOOK_NOTE}`,
  };

  // Changes in net assets: opening, operations, and what moved net assets that no income or expense account explains.
  const other = money(netAssets - netAssetsOpening - fromOperations);
  const changesInNetAssets: Statement = {
    key: 'changesInNetAssets', title: STATEMENT_TITLES.changesInNetAssets, period,
    columns: [{ label: period }],
    rows: [
      { key: 'opening', label: `Net assets, day before ${input.from}`, level: 0, kind: 'total', amounts: [netAssetsOpening] },
      { key: 'fromOperations', label: 'Net increase (decrease) from operations', level: 1, kind: 'line', amounts: [fromOperations] },
      { key: 'capital', label: 'Capital and other movements not in income or expense', level: 1, kind: 'line', amounts: [other] },
      { key: 'closing', label: `Net assets, ${input.to}`, level: 0, kind: 'total', amounts: [netAssets] },
    ],
    note: `Capital and other movements is what moved net assets that no income or expense account explains: cash put into or taken out of the book. ${INVESTMENT_BOOK_NOTE}`,
  };

  // In the NAV chart's lines, as the NAV statement and the administrator lay them out.
  const laid = input.chart?.lines.length ? chartStatements({ lines: input.chart.lines, accounts: input.accounts, lineOf: input.chart.lineOf, onNavStatement: input.chart.onNavStatement }) : null;
  if (laid) {
    const unplacedRows = (types: string[], kind: 'BS' | 'OPS') => {
      const rows = laid.unplaced.filter((row) => types.includes(row.type));
      if (!rows.length) return [];
      return [
        { key: 'unplaced', label: 'Accounts on no statement line (not in the totals above)', level: 0, kind: 'heading' as const, amounts: kind === 'BS' ? [null, null] : [null] },
        ...rows.map((row) => {
          const sign = row.type === 'ASSET' || row.type === 'EXPENSE' ? 1 : -1;
          return { key: `unplaced:${row.account}`, label: `${row.account} ${row.name}`, level: 1, kind: 'line' as const, account: row.account,
            amounts: kind === 'BS' ? [money(sign * row.closing), money(sign * row.opening)] : [money(sign * (row.closing - row.opening))] };
        }),
      ];
    };
    const unplacedNote = laid.unplaced.length
      ? ` ${laid.unplaced.length === 1 ? 'One account reports' : `${laid.unplaced.length} accounts report`} on no statement line and ${laid.unplaced.length === 1 ? 'is' : 'are'} listed at the foot, outside the totals: give ${laid.unplaced.length === 1 ? 'it' : 'each'} a line in Setup > Accounts.`
      : '';
    const chartNote = 'Laid out in the NAV chart\'s lines, the same lines as the NAV statement: each line adds up the accounts under it.';
    assetsAndLiabilities.rows = [...laid.BS, ...unplacedRows(['ASSET', 'LIABILITY', 'EQUITY'], 'BS')];
    assetsAndLiabilities.note = `${chartNote}${unplacedNote} ${INVESTMENT_BOOK_NOTE}`;
    operations.rows = [...laid.OPS, ...unplacedRows(['INCOME', 'EXPENSE'], 'OPS')];
    operations.note = `${chartNote}${unplacedNote} ${INVESTMENT_BOOK_NOTE}`;
    changesInNetAssets.rows = laid.CHANGES;
    changesInNetAssets.note = `Worked out from the statement of assets and liabilities and the statement of operations, in the NAV chart's lines. Other capital transactions is what moved net assets that no other line explains. ${INVESTMENT_BOOK_NOTE}`;
  }

  // Schedule of investments: what is held at the end day, largest first, as a share of net assets.
  const held = input.portfolio.filter((row) => !row.exited && (row.par !== 0 || row.fairValue !== 0 || row.amortizedCost !== 0));
  const share = (value: number) => (netAssets ? Math.round((value / netAssets) * 10000) / 100 : null);
  const sum = (key: 'par' | 'amortizedCost' | 'fairValue') => money(held.reduce((total, row) => total + row[key], 0));
  const scheduleOfInvestments: Statement = {
    key: 'scheduleOfInvestments', title: STATEMENT_TITLES.scheduleOfInvestments, period: asOf,
    columns: [{ label: 'Par' }, { label: 'Amortized cost' }, { label: 'Fair value' }, { label: '% of net assets', percent: true }],
    rows: [
      ...held.map((row, index) => ({ key: `p${index}`, label: row.position, level: 1, kind: 'line' as const, amounts: [money(row.par), money(row.amortizedCost), money(row.fairValue), share(row.fairValue)] })),
      { key: 'total', label: `Total investments · ${held.length}`, level: 0, kind: 'total', amounts: [sum('par'), sum('amortizedCost'), sum('fairValue'), share(sum('fairValue'))] },
    ],
    note: `Positions held at the end day, largest fair value first. Industry, rate, maturity and the share by strategy are not on this schedule yet. ${INVESTMENT_BOOK_NOTE}`,
  };

  const standing = statementStanding(input);
  return {
    book: input.book,
    basis: input.basis,
    period: { from: input.from, to: input.to },
    standing: standing.label,
    standingKey: standing.key,
    measures: { totalAssets, totalLiabilities, netAssets, netAssetsOpening, fromOperations, investments: held.length, fairValue: sum('fairValue') },
    statements: { assetsAndLiabilities, operations, changesInNetAssets, scheduleOfInvestments },
  };
}

export type BookStatements = ReturnType<typeof bookStatements>;

const csvCell = (value: string | number | null) => {
  if (value == null) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** A statement as CSV: a title block, the column headings, then one line per row with unformatted amounts. */
export function statementCsv(statement: Statement, heading: { book: string; basis: string; standing: string }): string {
  const lines: Array<Array<string | number | null>> = [
    [heading.book],
    [statement.title],
    [statement.period],
    [`Basis: ${heading.basis}`],
    [heading.standing],
    [],
    ['', ...statement.columns.map((column) => column.label)],
    ...statement.rows.map((row) => [`${'  '.repeat(row.level)}${row.label}`, ...row.amounts]),
    [],
    [statement.note],
  ];
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** A file name for a statement's export: fund, statement and end day, with nothing a file system refuses. */
export function statementFileName(book: string, statement: Statement, to: string): string {
  const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${slug(book)}-${slug(statement.title)}-${to}.csv`;
}

export interface StatementPackHeading { book: string; basis: string; standing: string }

/** A sheet name Excel takes: 31 characters, none of \ / ? * [ ] :. */
const sheetName = (title: string) => title.replace(/^Statement of /, '').replace(/[\\/?*[\]:]/g, ' ').replace(/^./, (first) => first.toUpperCase()).slice(0, 31);

/**
 * The statement pack as sheets of plain cells: one sheet per statement, a title block, the column
 * headings, then a row per line with amounts as numbers (percentages as fractions). `headerRows`
 * is how many rows stand above the first line, so the writer knows which cells are amounts.
 */
export function statementPackSheets(statements: Record<StatementKey, Statement>, heading: StatementPackHeading) {
  return STATEMENT_KEYS.map((key) => {
    const statement = statements[key];
    const top: Array<Array<string | number | null>> = [[heading.book], [statement.title], [statement.period], [`Basis: ${heading.basis}`], [heading.standing], [], ['', ...statement.columns.map((column) => column.label)]];
    const body = statement.rows.map((row) => [`${'  '.repeat(row.level)}${row.label}`, ...row.amounts.map((amount, index) => (amount == null ? null : statement.columns[index]?.percent ? amount / 100 : amount))]);
    return {
      key,
      name: sheetName(statement.title),
      headerRows: top.length,
      percentColumns: statement.columns.map((column) => Boolean(column.percent)),
      widths: [Math.min(60, Math.max(28, ...statement.rows.map((row) => row.label.length + row.level * 2))), ...statement.columns.map(() => 18)],
      rows: [...top, ...body, [], [statement.note]],
    };
  });
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch] as string));
const packAmount = (amount: number | null, percent: boolean) =>
  amount == null ? '' : percent ? `${amount.toFixed(1)}%` : amount < 0 ? `(${Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})` : amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The statement pack as one printable page set: each statement on its own page, for the browser's Save as PDF. */
export function statementPackHtml(statements: Record<StatementKey, Statement>, heading: StatementPackHeading): string {
  const pages = STATEMENT_KEYS.map((key) => {
    const statement = statements[key];
    const rows = statement.rows.map((row) => `<tr class="${row.kind}"><td style="padding-left:${row.level * 16}px">${escapeHtml(row.label)}</td>${row.amounts.map((amount, index) => `<td class="num">${packAmount(amount, Boolean(statement.columns[index]?.percent))}</td>`).join('')}</tr>`).join('');
    return `<section><header><h1>${escapeHtml(heading.book)}</h1><h2>${escapeHtml(statement.title)}</h2><p>${escapeHtml(statement.period)} · Basis: ${escapeHtml(heading.basis)}</p><p class="standing">${escapeHtml(heading.standing)}</p></header><table><thead><tr><th></th>${statement.columns.map((column) => `<th class="num">${escapeHtml(column.label)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table><p class="note">${escapeHtml(statement.note)}</p></section>`;
  }).join('');
  const css = 'body{font:12px/1.45 Helvetica,Arial,sans-serif;color:#111;margin:32px}section{page-break-after:always}section:last-child{page-break-after:auto}h1{font-size:16px;margin:0}h2{font-size:14px;margin:2px 0}header p{margin:2px 0;color:#444}header{text-align:center;margin-bottom:18px}table{width:100%;border-collapse:collapse}th,td{padding:3px 6px;text-align:left}th{border-bottom:1px solid #111;font-weight:600}.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}tr.heading td{font-weight:600;padding-top:10px}tr.total td{font-weight:600;border-top:1px solid #111}.note{margin-top:16px;color:#444;font-size:12px}@page{margin:18mm}';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(heading.book)} · financial statements</title><style>${css}</style></head><body>${pages}</body></html>`;
}

/** A file name for the whole pack. */
export function statementPackFileName(book: string, to: string, extension: string): string {
  const slug = book.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${slug}-financial-statements-${to}.${extension}`;
}
