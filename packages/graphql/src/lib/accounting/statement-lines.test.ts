import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chartStatements, type StatementLineDef } from './statement-lines';
import { bookStatements, type StatementAccount } from './statements';
import { STANDARD_STATEMENT_LINES } from './standard-setup';

const root = resolve(__dirname, '../../../../..');
const migration = readFileSync(resolve(root, 'supabase/migrations/20261122100000_nav_report_chart.sql'), 'utf8');
const sumsSeed = readFileSync(resolve(root, 'supabase/seed/nav_statement_ledger_sums.sql'), 'utf8');

/** The NAV chart as accounting.setup_for hands it out: the migration's lines with the seed's ledger sums. */
function chart(): StatementLineDef[] {
  const json = migration.slice(migration.indexOf('$chart$[') + 7, migration.indexOf(']$chart$') + 1);
  const rows = JSON.parse(json) as Array<{ code: string; name: string; section: string; role: string; indent?: number }>;
  const sums = new Map([...sumsSeed.matchAll(/\('([A-Z_]+)', '(\[.*?\])'\)/g)].map((match) => [match[1], JSON.parse(match[2])]));
  return rows.map((row, index) => ({ code: row.code, name: row.name, section: row.section, role: row.role, indent: row.indent ?? 0, order: (index + 1) * 10, ledgerSum: sums.get(row.code) ?? null }));
}

const account = (code: string, name: string, type: string, closing: number, opening = 0): StatementAccount => ({ account: code, name, type, level: 1, heading: false, opening, closing });

// Debit positive, as the trial balance carries them. Net assets: 468 - 116 = 352.
const ACCOUNTS: StatementAccount[] = [
  account('1000', 'Cash', 'ASSET', 14, 18),
  account('1100', 'Interest receivable', 'ASSET', 5, 4),
  account('1200', 'Investments at cost', 'ASSET', 440, 420),
  account('1300', 'Unrealized appreciation on investments', 'ASSET', 9, 12),
  account('2200', 'Borrowings under credit facilities', 'LIABILITY', -110, -105),
  account('2300', 'Management fee payable', 'LIABILITY', -2, -2),
  account('2100', 'Accrued expenses', 'LIABILITY', -4, -3),
  account('3100', 'Capital contributions', 'EQUITY', -360, -340),
  account('3200', 'Distributions', 'EQUITY', 52, 48),
  account('4000', 'Interest income', 'INCOME', -40, -30),
  account('4300', 'PIK income', 'INCOME', -3, -2),
  account('4500', 'Realized gain (loss) on investments', 'INCOME', -6, -2),
  account('4600', 'Net change in unrealized appreciation', 'INCOME', -9, -12),
  account('5100', 'Interest expense on borrowings', 'EXPENSE', 8, 6),
  account('5200', 'Management fees', 'EXPENSE', 6, 4),
  account('9999', 'Suspense', 'ASSET', 0, 0),
];
const lineOf = (code: string) => STANDARD_STATEMENT_LINES[code];

describe('chart statements', () => {
  const lines = chart();

  it('every ledger sum names lines on the chart', () => {
    const codes = new Set(lines.map((line) => line.code));
    for (const line of lines) for (const part of line.ledgerSum || []) if (part.line) expect(codes.has(part.line), `${line.code} -> ${part.line}`).toBe(true);
    for (const code of Object.values(STANDARD_STATEMENT_LINES)) expect(codes.has(code), code).toBe(true);
  });

  it('adds each line up from its accounts and works the totals out from the lines', () => {
    const { figures, BS, OPS, CHANGES, unplaced } = chartStatements({ lines, accounts: ACCOUNTS, lineOf });
    expect(unplaced).toEqual([]);
    expect(figures.NAV_BS_INVESTMENTS).toEqual({ now: 449, opening: 432 });
    expect(figures.NAV_BS_TOTAL_ASSETS).toEqual({ now: 468, opening: 454 });
    expect(figures.NAV_BS_TOTAL_LIABILITIES).toEqual({ now: 116, opening: 110 });
    expect(figures.NAV_BS_NET_ASSETS).toEqual({ now: 352, opening: 344 });
    // Accumulated results: net assets less capital.
    expect(figures.NAV_BS_ACCUMULATED.now).toBe(352 - 360 + 52);
    expect(figures.NAV_OP_TOTAL_INCOME.now).toBe(10 + 1);
    expect(figures.NAV_OP_TOTAL_EXPENSES.now).toBe(2 + 2);
    expect(figures.NAV_OP_NET_INVESTMENT_INCOME.now).toBe(7);
    expect(figures.NAV_OP_TOTAL_GAIN.now).toBe(4 - 3);
    expect(figures.NAV_OP_NET_INCREASE.now).toBe(8);
    expect(figures.NAV_CH_BEGINNING.now).toBe(344);
    expect(figures.NAV_CH_CONTRIBUTIONS.now).toBe(20);
    expect(figures.NAV_CH_DISTRIBUTIONS.now).toBe(-4);
    expect(figures.NAV_CH_ENDING.now).toBe(352);
    expect(figures.NAV_CH_OTHER_CAPITAL.now).toBe(352 - 344 - 8 - 20 + 4);

    const labels = (rows: typeof BS) => rows.map((row) => row.label);
    expect(labels(BS)).toEqual([
      'Assets', 'Total investments at fair value', '1200 Investments at cost', '1300 Unrealized appreciation on investments',
      'Cash and equivalents', '1000 Cash', 'Interest receivable', '1100 Interest receivable', 'Total assets',
      'Liabilities', 'Debt and credit facility', '2200 Borrowings under credit facilities', 'Accrued management fee', '2300 Management fee payable',
      'Accrued expenses and interest', '2100 Accrued expenses', 'Total liabilities',
      'Net assets', 'Capital contributions', '3100 Capital contributions', 'Cumulative distributions', '3200 Distributions',
      'Accumulated net investment income and gains', 'Net assets', 'Total liabilities and net assets',
    ]);
    expect(BS.find((row) => row.label === 'Cumulative distributions')?.amounts).toEqual([-52, -48]);
    expect(labels(OPS)).toContain('Net investment income');
    // A subtotal that only repeats one line is left out.
    expect(labels(OPS)).not.toContain('Net realized gain, total');
    expect(labels(OPS)).not.toContain('Expenses before waivers and expense support');
    expect(labels(OPS)).toContain('Total expenses');
    expect(OPS.find((row) => row.key === 'NAV_OP_NET_INVESTMENT_INCOME')?.parts).toEqual([
      { label: '+ Total investment income', amount: 11 }, { label: '− Total expenses', amount: 4 },
    ]);
    expect(CHANGES.at(-1)).toMatchObject({ label: 'End of period', amounts: [352], kind: 'total' });
  });

  it('shows the lines the NAV statement shows even at nothing, and lists an account on no line apart', () => {
    const { BS, unplaced } = chartStatements({ lines, accounts: [...ACCOUNTS, account('1999', 'Odd asset', 'ASSET', 3)], lineOf, onNavStatement: new Set(['NAV_BS_ACCRUED_PERF']) });
    expect(BS.find((row) => row.key === 'NAV_BS_ACCRUED_PERF')?.amounts).toEqual([0, 0]);
    expect(unplaced.map((row) => row.account)).toEqual(['1999']);
  });

  it('the book statements use the chart when they have one, and the account rows without', () => {
    const base = { book: 'Fund', basis: 'GAAP', from: '2026-07-01', to: '2026-09-30', accounts: ACCOUNTS, portfolio: [], lockedThrough: null, closedThrough: null };
    const withChart = bookStatements({ ...base, chart: { lines, lineOf } });
    expect(withChart.statements.assetsAndLiabilities.rows[0].label).toBe('Assets');
    expect(withChart.statements.assetsAndLiabilities.rows.some((row) => row.line === 'NAV_BS_CASH')).toBe(true);
    expect(withChart.statements.operations.rows.find((row) => row.key === 'NAV_OP_NET_INCREASE')?.amounts).toEqual([withChart.measures.fromOperations]);
    const without = bookStatements(base);
    expect(without.statements.assetsAndLiabilities.rows.some((row) => row.line)).toBe(false);
  });
});
