/**
 * What one investor has paid into one fund, been paid back and is worth there.
 *
 * It comes from the investor's capital account statements (the PCAP), one per
 * period: the latest on or before the As Of date gives contributions and
 * distributions to date, closing capital and unfunded. An investor with no
 * statement on file gets its commitment share of the fund's own calls,
 * distributions and NAV instead, marked as an estimate.
 *
 * The investor surface and the fund surface both read an investor's capital
 * through here, so the two screens cannot disagree.
 */

export type CapitalSource = 'STATEMENT' | 'ESTIMATE' | 'NONE';

/** The figures of one capital account statement this rule reads. */
export interface CapitalStatement {
  id: string;
  periodEnd: string;
  contributions: number | null;
  distributions: number | null;
  closing: number | null;
  contributedItd: number | null;
  distributedItd: number | null;
  unfunded: number | null;
}

export interface InvestorCapital {
  source: CapitalSource;
  called: number | null;
  distributed: number | null;
  nav: number | null;
  unfunded: number | null;
  /** The period end of the statement the figures come from. */
  statementDate: string;
  /** The capital account record the figures come from. */
  statementId: string | null;
  /** Contributions added up over the statements on file, to compare with contributions to date. */
  paidIn: number | null;
}

const present = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);
const total = (values: Array<number | null | undefined>) => values.reduce<number>((sum, value) => sum + (present(value) ? value : 0), 0);

export const NO_CAPITAL: InvestorCapital = {
  source: 'NONE', called: null, distributed: null, nav: null, unfunded: null, statementDate: '', statementId: null, paidIn: null,
};

/** The statements dated on or before a date, oldest first. */
export function statementsTo<T extends { periodEnd: string }>(statements: T[], asOf: string): T[] {
  return statements
    .filter((statement) => statement.periodEnd && statement.periodEnd <= asOf)
    .sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
}

/**
 * Capital from statements, given oldest first. To-date figures are taken from
 * the latest statement when it prints them, and added up over the statements
 * otherwise. Null when there is no statement.
 */
export function capitalFromStatements(statements: CapitalStatement[], commitment: number | null): InvestorCapital | null {
  if (!statements.length) return null;
  const last = statements[statements.length - 1];
  const paidIn = total(statements.map((statement) => statement.contributions));
  const paidOut = total(statements.map((statement) => Math.abs(statement.distributions ?? 0)));
  const called = last.contributedItd ?? paidIn;
  return {
    source: 'STATEMENT',
    called,
    distributed: last.distributedItd ?? paidOut,
    nav: last.closing,
    unfunded: last.unfunded ?? (present(commitment) ? commitment - called : null),
    statementDate: last.periodEnd,
    statementId: last.id,
    paidIn,
  };
}

/** Capital as the commitment share of the fund's own calls, distributions and NAV. */
export function capitalFromShare(
  share: number, fund: { called: number; distributed: number; nav: number | null }, commitment: number | null,
): InvestorCapital {
  const called = fund.called * share;
  return {
    source: 'ESTIMATE',
    called,
    distributed: fund.distributed * share,
    nav: present(fund.nav) ? fund.nav * share : null,
    unfunded: present(commitment) ? commitment - called : null,
    statementDate: '',
    statementId: null,
    paidIn: null,
  };
}
