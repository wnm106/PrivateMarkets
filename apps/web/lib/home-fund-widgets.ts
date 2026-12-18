/**
 * The Funds and Compliance widgets on the home page, built from the Fund surface's own book
 * (`fundSummaries`), so a widget and the Fund surface never disagree. Pure: the widget draws these
 * and the page publishes the same story to the assistant.
 */

export interface FundBookRow {
  fundId: string;
  fundName: string;
  parentFundId: string | null;
  nav: number | null;
  dryPowder: number;
  breaches: number;
  warnings: number;
  testsScored: number;
  breachTests: Array<{ ruleCode: string; ruleName: string; status: string }>;
}

export interface FundBook {
  asOfDate: string;
  knowledgeDate: string;
  funds: FundBookRow[];
  totals: { funds: number; nav: number | null; dryPowder: number; breaches: number; warnings: number; testsScored: number };
  scope: { name: string; outside: number } | null;
  errors: string[];
}

export const FUND_BOOK_QUERY = `
  query HomeFundBook($asOfDate: Date, $knowledgeDate: DateTime) {
    fundSummaries(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      asOfDate knowledgeDate errors
      scope { name outside }
      totals { funds nav dryPowder breaches warnings testsScored }
      funds { fundId fundName parentFundId nav dryPowder breaches warnings testsScored breachTests { ruleCode ruleName status } }
    }
  }
`;

/** Rows each size lists under its headline. */
export const ROWS_BY_SIZE = { S: 3, M: 6, L: 12 } as const;

export function compactMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}bn`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}m`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

/** Every fund the book lists, as its totals add them (a scope narrows both the same way). */
function listed(book: FundBook): FundBookRow[] {
  return book.funds;
}

export interface FundsStory {
  nav: number | null;
  dryPowder: number;
  funds: number;
  scope: { name: string; outside: number } | null;
  largest: Array<{ fundId: string; fundName: string; nav: number | null; dryPowder: number }>;
}

export function fundsStory(book: FundBook, rows: number): FundsStory {
  const largest = listed(book)
    .slice()
    .sort((a, b) => (b.nav ?? 0) - (a.nav ?? 0) || a.fundName.localeCompare(b.fundName))
    .slice(0, rows)
    .map((fund) => ({ fundId: fund.fundId, fundName: fund.fundName, nav: fund.nav, dryPowder: fund.dryPowder }));
  return { nav: book.totals.nav, dryPowder: book.totals.dryPowder, funds: book.totals.funds, scope: book.scope, largest };
}

export interface ComplianceStory {
  breaches: number;
  warnings: number;
  testsScored: number;
  /** Funds with a breach or a warning, all of them, of which `funds` lists the first few. */
  flagged: number;
  scope: { name: string; outside: number } | null;
  /** Funds with a breach first, then those near a limit, each with its tests. */
  funds: Array<{ fundId: string; fundName: string; breaches: number; warnings: number; tests: Array<{ ruleName: string; status: string }> }>;
}

export function complianceStory(book: FundBook, rows: number): ComplianceStory {
  const flagged = book.funds
    .filter((fund) => fund.breaches > 0 || fund.warnings > 0)
    .sort((a, b) => b.breaches - a.breaches || b.warnings - a.warnings || a.fundName.localeCompare(b.fundName));
  return {
    breaches: book.totals.breaches,
    warnings: book.totals.warnings,
    testsScored: book.totals.testsScored,
    flagged: flagged.length,
    scope: book.scope,
    funds: flagged.slice(0, rows).map((fund) => ({
      fundId: fund.fundId,
      fundName: fund.fundName,
      breaches: fund.breaches,
      warnings: fund.warnings,
      tests: fund.breachTests.slice(0, 3).map((test) => ({ ruleName: test.ruleName, status: test.status })),
    })),
  };
}

/** The funds behind a total, largest first, for its "how this is worked out". */
export function navRows(book: FundBook): Array<{ fundId: string; fundName: string; value: number | null }> {
  return listed(book)
    .slice()
    .sort((a, b) => (b.nav ?? 0) - (a.nav ?? 0))
    .map((fund) => ({ fundId: fund.fundId, fundName: fund.fundName, value: fund.nav }));
}

export function dryPowderRows(book: FundBook): Array<{ fundId: string; fundName: string; value: number }> {
  return listed(book)
    .slice()
    .sort((a, b) => b.dryPowder - a.dryPowder)
    .map((fund) => ({ fundId: fund.fundId, fundName: fund.fundName, value: fund.dryPowder }));
}

export function testRows(book: FundBook, kind: 'breaches' | 'warnings'): Array<{ fundId: string; fundName: string; value: number }> {
  return book.funds
    .filter((fund) => fund[kind] > 0)
    .sort((a, b) => b[kind] - a[kind])
    .map((fund) => ({ fundId: fund.fundId, fundName: fund.fundName, value: fund[kind] }));
}
