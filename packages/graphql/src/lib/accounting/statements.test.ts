import { describe, expect, it } from 'vitest';
import { bookStatements, statementCsv, statementFileName, statementPackFileName, statementPackHtml, statementPackSheets, statementStanding, type StatementAccount } from './statements';

const account = (code: string, name: string, type: string, opening: number, closing: number, heading = false): StatementAccount => ({ account: code, name, type, level: heading ? 0 : 1, heading, opening, closing });
const input = {
  book: 'Fund One, L.P.', basis: 'GAAP', from: '2026-11-01', to: '2026-11-30', lockedThrough: '2026-11-30', closedThrough: '2026-10-31',
  accounts: [
    account('1', 'Assets', 'ASSET', 1000, 1105, true),
    account('1000', 'Cash', 'ASSET', 100, 180),
    account('1200', 'Investments at cost', 'ASSET', 900, 925),
    account('1300', 'Unused', 'ASSET', 0, 0),
    account('2200', 'Borrowings', 'LIABILITY', -200, -250),
    account('3000', 'Opening balance equity', 'EQUITY', -800, -800),
    account('4000', 'Interest income', 'INCOME', -50, -90),
    account('4500', 'Realized gain (loss)', 'INCOME', 0, 5),
    account('5100', 'Interest expense', 'EXPENSE', 10, 20),
  ],
  portfolio: [
    { position: 'Loan A', par: 600, amortizedCost: 590, fairValue: 595 },
    { position: 'Loan B, "second lien"', par: 340, amortizedCost: 335, fairValue: 330 },
    { position: 'Exited', par: 0, amortizedCost: 0, fairValue: 0, exited: true },
  ],
};

describe('bookStatements', () => {
  const built = bookStatements(input);
  const s = built.statements;
  const amount = (statement: keyof typeof s, key: string) => s[statement].rows.find((row) => row.key === key)!.amounts[0];

  it('lays out assets less liabilities as net assets, leaving out unused accounts and headings', () => {
    expect(s.assetsAndLiabilities.rows.map((row) => row.key)).toEqual(['assets', '1000', '1200', 'totalAssets', 'liabilities', '2200', 'totalLiabilities', 'netAssets']);
    expect(amount('assetsAndLiabilities', 'totalAssets')).toBe(1105);
    expect(amount('assetsAndLiabilities', '2200')).toBe(250);
    expect(s.assetsAndLiabilities.rows.find((row) => row.key === 'netAssets')!.amounts).toEqual([855, 800]);
  });

  it('shows what income and expense accounts moved in the period, income positive', () => {
    expect(amount('operations', '4000')).toBe(40);
    expect(amount('operations', '4500')).toBe(-5);
    expect(amount('operations', 'totalIncome')).toBe(35);
    expect(amount('operations', 'totalExpenses')).toBe(10);
    expect(amount('operations', 'fromOperations')).toBe(25);
  });

  it('bridges net assets: opening, operations, and what no income or expense account explains', () => {
    expect(s.changesInNetAssets.rows.map((row) => row.amounts[0])).toEqual([800, 25, 30, 855]);
  });

  it('lists what is held with its share of net assets', () => {
    expect(s.scheduleOfInvestments.rows.map((row) => row.label)).toEqual(['Loan A', 'Loan B, "second lien"', 'Total investments · 2']);
    expect(s.scheduleOfInvestments.rows[0].amounts).toEqual([600, 590, 595, 69.59]);
    expect(s.scheduleOfInvestments.rows[2].amounts).toEqual([940, 925, 925, 108.19]);
    expect(built.measures).toMatchObject({ netAssets: 855, fromOperations: 25, investments: 2 });
  });

  it('says whether the period can still move', () => {
    expect(built.standingKey).toBe('LOCKED');
    expect(statementStanding({ to: '2026-10-31', lockedThrough: '2026-11-30', closedThrough: '2026-10-31' }).key).toBe('CLOSED');
    expect(statementStanding({ to: '2026-12-09', lockedThrough: '2026-11-30', closedThrough: null }).key).toBe('OPEN');
  });

  it('exports a statement as CSV with quoted text and plain numbers', () => {
    const csv = statementCsv(s.scheduleOfInvestments, { book: built.book, basis: built.basis, standing: built.standing });
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('"Fund One, L.P."');
    expect(lines[1]).toBe('Schedule of investments');
    expect(lines[6]).toBe(',Par,Amortized cost,Fair value,% of net assets');
    expect(lines[8]).toBe('"  Loan B, ""second lien""",340,335,330,38.6');
    expect(statementFileName(built.book, s.scheduleOfInvestments, '2026-11-30')).toBe('fund-one-l-p-schedule-of-investments-2026-11-30.csv');
  });

  it('builds the pack as one sheet per statement with amounts as numbers', () => {
    const heading = { book: built.book, basis: built.basis, standing: built.standing };
    const sheets = statementPackSheets(s, heading);
    expect(sheets.map((sheet) => sheet.name)).toEqual(['Assets and liabilities', 'Operations', 'Changes in net assets', 'Schedule of investments']);
    for (const sheet of sheets) expect(sheet.name.length).toBeLessThanOrEqual(31);
    const soi = sheets[3];
    expect(soi.rows[soi.headerRows - 1]).toEqual(['', 'Par', 'Amortized cost', 'Fair value', '% of net assets']);
    // A percentage is a fraction, so Excel's percent format shows it as written on the page.
    expect(soi.rows[soi.headerRows][1]).toBe(600);
    expect(soi.rows[soi.headerRows][4]).toBeCloseTo(0.6959, 6);
    expect(soi.percentColumns).toEqual([false, false, false, true]);
    expect(statementPackFileName(built.book, '2026-11-30', 'xlsx')).toBe('fund-one-l-p-financial-statements-2026-11-30.xlsx');
  });

  it('builds a printable pack with a page per statement and escaped text', () => {
    const html = statementPackHtml(s, { book: 'A & B <Fund>', basis: built.basis, standing: built.standing });
    expect(html.match(/<section>/g)?.length).toBe(4);
    expect(html).toContain('A &amp; B &lt;Fund&gt;');
    expect(html).toContain('Loan B, &quot;second lien&quot;');
    expect(html).toContain('<td class="num">69.6%</td>');
    expect(html).not.toContain('<Fund>');
  });
});
