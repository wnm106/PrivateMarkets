/**
 * The fund's full NAV statement on a book's Statements tab: the same statements the Reconciliation
 * page's NAV statement tab draws (fund-rec.ts buildReview: assets and liabilities, operations,
 * changes in net assets, cash flows), the fund administrator's figure against our own line by line,
 * and each against the prior period. Pure: the read is the reconciliation's own review, cut to its
 * statements, so the two pages never disagree.
 *
 * Unlike the investment book's statements (statements.ts), these carry management fees, fund
 * expenses and investor capital, because the administrator's statement does.
 */
import type { RecBind, RecReview, RecStatementLine } from '../fund-rec';

/** One line as the page draws it: the reconciliation's line, sources and all. */
export type NavStatementLine = RecStatementLine;

export interface NavStatementSheet {
  kind: string;
  title: string;
  lines: NavStatementLine[];
}

/**
 * The NAV statement read for a book (a book is its fund): the close period the As Of falls in, or
 * why there is none. Undefined on the view until it is read.
 */
export type NavStatementRead =
  | {
      status: 'READY';
      fundName: string;
      periodLabel: string;
      periodEnd: string;
      priorPeriodEnd: string;
      navReported: number | null;
      navPrior: number | null;
      navReportedSources: RecBind[];
      navPriorSources: RecBind[];
      statements: NavStatementSheet[];
    }
  | { status: 'UNAVAILABLE'; reason: string };

/** The reconciliation's review cut to what the NAV statement shows. */
export function navStatementFromReview(review: Pick<RecReview, 'fundName' | 'periodLabel' | 'periodEnd' | 'priorPeriodEnd' | 'navReported' | 'navPrior' | 'statements' | 'sources'>): NavStatementRead {
  return {
    status: 'READY',
    fundName: review.fundName,
    periodLabel: review.periodLabel,
    periodEnd: review.periodEnd,
    priorPeriodEnd: review.priorPeriodEnd,
    navReported: review.navReported,
    navPrior: review.navPrior,
    navReportedSources: review.sources?.navReported || [],
    navPriorSources: review.sources?.navPrior || [],
    statements: review.statements.filter((statement) => statement.lines.length > 0),
  };
}

const NOT_SHOWN = new Set(['HEADER', 'NOTE']);

/** The internal figure for net assets: the statement's TOTAL line on assets and liabilities named net assets, else its last total. */
function netAssetsLine(statements: NavStatementSheet[]): NavStatementLine | null {
  const sheet = statements.find((statement) => statement.kind === 'BS');
  if (!sheet) return null;
  const totals = sheet.lines.filter((line) => line.role === 'TOTAL');
  return totals.find((line) => /net assets/i.test(line.label)) || totals[totals.length - 1] || null;
}

/**
 * What the NAV statement part publishes: the period and each statement's lines with the
 * administrator's figure, ours, the variance and the change from the prior period, without the
 * source bindings the page uses for right-click. Null while the read is pending.
 */
export function navStatementStory(read: NavStatementRead | null | undefined) {
  if (!read) return null;
  if (read.status === 'UNAVAILABLE') return { available: false as const, reason: read.reason };
  const net = netAssetsLine(read.statements);
  const shown = read.statements.flatMap((statement) => statement.lines.filter((line) => !NOT_SHOWN.has(line.role)));
  return {
    available: true as const,
    fund: read.fundName,
    period: read.periodLabel,
    periodEnd: read.periodEnd,
    comparedWith: read.priorPeriodEnd,
    measures: {
      navReported: read.navReported,
      navPrior: read.navPrior,
      netAssetsAdministrator: net?.current ?? null,
      netAssetsInternal: net?.internal ?? null,
      netAssetsVariance: net?.variance ?? null,
      linesWithVariance: shown.filter((line) => line.varianceFlagged).length,
      linesWithDrift: shown.filter((line) => line.flagged).length,
      linesWithoutInternal: shown.filter((line) => line.current != null && line.internal == null).length,
    },
    statements: read.statements.map((statement) => ({
      kind: statement.kind,
      title: statement.title,
      lines: statement.lines.map((line) => ({
        label: line.label, role: line.role, indent: line.indent, unit: line.unit ?? 'AMOUNT',
        administrator: line.current, internal: line.internal, variance: line.variance, varianceFlagged: line.varianceFlagged,
        prior: line.prior, change: line.change, changePct: line.changePct, drift: line.flagged,
      })),
    })),
  };
}

export type NavStatementStory = NonNullable<ReturnType<typeof navStatementStory>>;

const csvCell = (value: string | number | null | undefined) => {
  if (value == null) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** The whole NAV statement as one CSV: a title block, then each statement with its columns and unformatted amounts. */
export function navStatementCsv(read: Extract<NavStatementRead, { status: 'READY' }>): string {
  const lines: Array<Array<string | number | null | undefined>> = [
    [read.fundName],
    ['NAV statement'],
    [read.periodLabel],
    [`Compared with ${read.priorPeriodEnd}`],
  ];
  for (const statement of read.statements) {
    lines.push([], [statement.title], ['', 'Fund admin', 'Internal', 'Variance', 'Prior', 'Change', 'Change %']);
    for (const line of statement.lines) {
      const blank = NOT_SHOWN.has(line.role);
      lines.push([
        `${'  '.repeat(line.indent || 0)}${line.label}`,
        blank ? null : line.current, blank ? null : line.internal, blank ? null : line.variance,
        blank ? null : line.prior, line.change, line.changePct == null ? null : Math.round(line.changePct * 100) / 100,
      ]);
    }
  }
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** A file name for the NAV statement's export: fund and period end, with nothing a file system refuses. */
export function navStatementFileName(fund: string, periodEnd: string): string {
  const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${slug(fund)}-nav-statement-${periodEnd}.csv`;
}
