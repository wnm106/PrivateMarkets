import type { SurfaceHost } from '@tapestrai/surface-sdk';

/** The headline figures every fund type shares, for one fund, a group or the firm. */
export interface Figures {
  funds: number;
  nav: number | null;
  marketValue: number;
  positions: number;
  cash: number | null;
  commitments: number | null;
  called: number;
  uncalled: number | null;
  calledPct: number | null;
  facilityAvailability: number | null;
  dryPowder: number;
  breaches: number;
  warnings: number;
  testsScored: number;
}

export interface FundRow extends Figures {
  fundId: string;
  fundCode: string;
  fundName: string;
  description: string | null;
  /** The fund this one rolls up to, when it is in the list. A child sits in its family's group. */
  parentFundId: string | null;
  groupKey: string;
  groupLabel: string;
  groupSource: 'STRUCTURE' | 'HANDOFF' | 'NONE';
  cashSource: 'FUND' | 'CLO_ACCOUNTS' | 'NONE';
  livePositions: Array<{ id: string; name: string; marketValue: number }>;
  breachTests: Array<{ ruleCode: string; ruleName: string; status: string; group: string | null; evaluatedAt: string | null }>;
}

export interface Group extends Figures {
  key: string;
  label: string;
  source: 'STRUCTURE' | 'HANDOFF' | 'NONE';
}

export interface Book {
  asOfDate: string;
  knowledgeDate: string;
  funds: FundRow[];
  groups: Group[];
  totals: Figures;
  resultsAsOf: string | null;
  /** The view scope that narrowed the list and its totals, or null when every fund is listed. */
  scope: { name: string; outside: number } | null;
  errors: string[];
}

const FIGURES = 'funds nav marketValue positions cash commitments called uncalled calledPct facilityAvailability dryPowder breaches warnings testsScored';

// The query lives with the surface: it depends only on the public GraphQL schema.
const BOOK = `
  query FundSummaries($asOfDate: Date, $knowledgeDate: DateTime) {
    fundSummaries(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      asOfDate knowledgeDate resultsAsOf errors
      scope { name outside }
      totals { ${FIGURES} }
      groups { key label source ${FIGURES} }
      funds {
        fundId fundCode fundName description parentFundId groupKey groupLabel groupSource cashSource ${FIGURES}
        livePositions { id name marketValue }
        breachTests { ruleCode ruleName status group evaluatedAt }
      }
    }
  }
`;

/** A date-only knowledge date means everything known by the end of that day. */
const knowledgeArg = (value: string) => (!value ? null : /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value);

export async function loadBook(host: SurfaceHost): Promise<{ book: Book | null; error: string | null }> {
  const r = await host.query<{ fundSummaries: Book }>(BOOK, { asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) return { book: null, error: r.error.message };
  return r.data?.fundSummaries ? { book: r.data.fundSummaries, error: null } : { book: null, error: 'Nothing came back.' };
}

const sumOrNull = (items: Array<number | null>) => (items.some((x) => x != null) ? items.reduce<number>((t, x) => t + (x ?? 0), 0) : null);

/**
 * Totals over the funds shown, for group rows and the total row when a search or filter hides some.
 * The same rule as the server's totalFigures (packages/graphql/src/lib/fund-summaries.ts); a test
 * there holds the two equal. Commitments and called are added only over funds that hold commitments.
 */
export function totalOf(rows: readonly Figures[]): Figures {
  const commitments = sumOrNull(rows.map((r) => r.commitments));
  const called = rows.filter((r) => r.commitments != null).reduce((t, r) => t + r.called, 0);
  return {
    funds: rows.reduce((t, r) => t + r.funds, 0),
    nav: sumOrNull(rows.map((r) => r.nav)),
    marketValue: rows.reduce((t, r) => t + r.marketValue, 0),
    positions: rows.reduce((t, r) => t + r.positions, 0),
    cash: sumOrNull(rows.map((r) => r.cash)),
    commitments,
    called,
    uncalled: sumOrNull(rows.map((r) => r.uncalled)),
    calledPct: commitments ? (called / commitments) * 100 : null,
    facilityAvailability: sumOrNull(rows.map((r) => r.facilityAvailability)),
    dryPowder: rows.reduce((t, r) => t + r.dryPowder, 0),
    breaches: rows.reduce((t, r) => t + r.breaches, 0),
    warnings: rows.reduce((t, r) => t + r.warnings, 0),
    testsScored: rows.reduce((t, r) => t + r.testsScored, 0),
  };
}

export function fmtMoney(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

export const fmtPct = (value: number | null | undefined) => (value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(1)}%`);
export const fmtCount = (value: number) => value.toLocaleString('en-US');
export const fmtDay = (value: string | null | undefined) => {
  if (!value) return '';
  const d = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
};
