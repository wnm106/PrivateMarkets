/**
 * Reads the performance book through the public GraphQL schema, with the user's As Of and
 * Knowledge dates. Every figure is worked out by the platform (`performanceBook`,
 * packages/graphql/src/lib/performance.ts); the surface only arranges what comes back.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import type { IncomeData } from './income';

export interface Metrics {
  irr: number | null;
  moic: number | null;
  dpi: number | null;
  rvpi: number | null;
  paidIn: number;
  distributed: number;
  opening: number;
  closing: number;
  gain: number;
  legs: number;
  /** Positions or accounts left out: a value but nothing put in during the window. */
  excluded: number;
}

/**
 * A TRANCHE pools every fund that holds a deal tranche; a TRANCHE_FUND is one fund's share of it.
 * A SECTOR_DEAL is a deal's positions in one sector; a SECTOR_TRANCHE is a tranche's, under its SECTOR_DEAL.
 */
export type Dimension = 'TOTAL' | 'FAMILY' | 'FUND' | 'DEAL' | 'DEAL_FUND' | 'TRANCHE' | 'TRANCHE_FUND' | 'SECTOR' | 'SECTOR_DEAL' | 'SECTOR_TRANCHE' | 'POSITION' | 'INVESTOR' | 'INVESTOR_FUND';

export interface Group {
  dimension: Dimension;
  key: string;
  label: string;
  entityId: string | null;
  parentKey: string | null;
  gross: Metrics | null;
  net: Metrics | null;
  /** The last statement date net runs to, when it is before the window's end. */
  netEndDate?: string | null;
  /** Gross over the same dates as net. Gross to net compares net with this. */
  grossAtNetEnd?: Metrics | null;
  positionIds: string[];
  accountIds: string[];
}

export interface WindowResult {
  key: string;
  label: string;
  startDate: string | null;
  endDate: string;
  netExcluded: boolean;
  total: Group;
  groups: Group[];
}

export interface Leg {
  basis: 'GROSS' | 'NET';
  id: string;
  flows: Array<{ date: string; amount: number; kind: 'OPENING' | 'FLOW' | 'CLOSING'; recordId: string | null }>;
}

export interface Fund {
  id: string;
  code: string;
  name: string;
  familyId: string;
  isFamily: boolean;
  vintage: string | null;
  strategy: string | null;
  reportedNetIrr: number | null;
  reportedGrossIrr: number | null;
  nav: number | null;
}

export interface CashFlow { id: string; date: string; amount: number; type: string | null }

export interface Position {
  id: string;
  name: string;
  fundId: string;
  dealId: string | null;
  trancheId: string | null;
  securityId: string | null;
  issuerId: string | null;
  issuerName: string | null;
  sector: string | null;
  sectorFrom: 'ISSUER' | null;
  flows: CashFlow[];
  marks: Array<{ date: string; value: number | null }>;
}

export interface Statement {
  recordId: string | null;
  recordName: string;
  periodEnd: string;
  contributions: number;
  distributions: number;
  closing: number;
  opening: number | null;
  commitment: number | null;
  contributedItd: number | null;
  distributedItd: number | null;
  unfunded: number | null;
}

export interface Account { id: string; investorId: string; fundId: string; statements: Statement[] }

export interface Book {
  asOfDate: string;
  knowledgeDate: string;
  windows: WindowResult[];
  funds: Fund[];
  positions: Position[];
  deals: Array<{ id: string; name: string; sector: string | null }>;
  tranches: Array<{ id: string; name: string; dealId: string }>;
  investors: Array<{ id: string; name: string; type: string | null }>;
  accounts: Account[];
  sectors: string[];
  unmeasuredPositions: number;
}

export interface WindowInput { key: string; label?: string; startDate?: string | null; endDate?: string | null }

export interface Filter {
  includeFundIds?: string[];
  excludeFundIds?: string[];
  includeDealIds?: string[];
  excludeDealIds?: string[];
  includeSectors?: string[];
  excludeSectors?: string[];
}

/** The attributes the surface shows directly. Right-click on each opens its sources. */
export const ATTR = {
  marketValue: 'MARKET_VALUE',
  flowAmount: 'CASHFLOW_INVESTOR_AMOUNT',
  flowDate: 'CASHFLOW_DATE',
  /** A position's industry: its issuer's Moody's industry, the platform's registered classification. */
  issuerIndustry: 'MOODYS_INDUSTRY_CODE',
  dealSector: 'DEAL_SECTOR',
  vintage: 'FUND_VINTAGE',
  strategy: 'FUND_STRATEGY',
  netIrr: 'FUND_NET_IRR',
  grossIrr: 'FUND_GROSS_IRR',
  nav: 'NAV',
  investorType: 'INVESTOR_TYPE',
  periodEnd: 'CAPACCT_PERIOD_END',
  contributions: 'CAPACCT_CONTRIBUTIONS',
  distributions: 'CAPACCT_DISTRIBUTIONS',
  closing: 'CAPACCT_CLOSING',
  opening: 'CAPACCT_OPENING',
  commitment: 'CAPACCT_COMMITMENT',
  contributedItd: 'CAPACCT_CONTRIBUTED_ITD',
  distributedItd: 'CAPACCT_DISTRIBUTED_ITD',
  unfunded: 'CAPACCT_UNFUNDED',
} as const;

const METRICS = 'irr moic dpi rvpi paidIn distributed opening closing gain legs excluded';
const GROUP = `dimension key label entityId parentKey positionIds accountIds gross { ${METRICS} } net { ${METRICS} } netEndDate grossAtNetEnd { ${METRICS} }`;
const BOOK = `
  asOfDate knowledgeDate sectors unmeasuredPositions
  windows { key label startDate endDate netExcluded total { ${GROUP} } groups { ${GROUP} } }
  funds { id code name familyId isFamily vintage strategy reportedNetIrr reportedGrossIrr nav }
  positions { id name fundId dealId trancheId securityId issuerId issuerName sector sectorFrom flows { id date amount type } marks { date value } }
  deals { id name sector }
  tranches { id name dealId }
  investors { id name type }
  accounts { id investorId fundId statements { recordId recordName periodEnd contributions distributions closing opening commitment contributedItd distributedItd unfunded } }`;

const FUNDS = `query PerformanceFunds($asOfDate: Date, $knowledgeDate: DateTime) {
  funds: entities(filter: { domainCode: "FUND", isActive: true }, pagination: { first: 2000 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { edges { node { id } } }
}`;

const PERFORMANCE = `query PerformanceBook($fundIds: [ID!]!, $windows: [PerformanceWindowInput!], $filter: PerformanceFilterInput, $asOfDate: Date, $knowledgeDate: DateTime) {
  performanceBook(fundIds: $fundIds, windows: $windows, filter: $filter, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { ${BOOK} }
}`;

/**
 * The Knowledge date as the API reads it. A bare day means what was known by the end of
 * that day; today (or later) means now. A datetime passes through.
 */
export function knowledgeArg(knowledgeDate: string | null | undefined): string | null {
  const text = (knowledgeDate || '').trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const today = new Date().toISOString().slice(0, 10);
    return text >= today ? null : `${text}T23:59:59.999Z`;
  }
  return text;
}

const dates = (host: SurfaceHost) => ({ asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) });

/** Every active fund the user may see: the book is measured across all of them. */
export async function loadFundIds(host: SurfaceHost): Promise<{ ids: string[]; error: string | null }> {
  const r = await host.query<{ funds: { edges: Array<{ node: { id: string } }> } }>(FUNDS, dates(host), 'network-only');
  if (r.error) return { ids: [], error: r.error.message };
  return { ids: (r.data?.funds.edges || []).map((edge) => edge.node.id), error: null };
}

const LEGS = `query PerformanceCashFlows($fundIds: [ID!]!, $windows: [PerformanceWindowInput!], $ids: [String!], $asOfDate: Date, $knowledgeDate: DateTime) {
  performanceBook(fundIds: $fundIds, windows: $windows, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
    windows { legs(ids: $ids) { basis id flows { date amount kind recordId } } }
  }
}`;

/**
 * The cash flows some positions or accounts put into one window's returns, read when a drill-down
 * opens. Read at the book's own As Of and Knowledge instant, so they solve to the figure shown.
 */
export async function loadLegs(host: SurfaceHost, book: Book, window: WindowResult, fundIds: string[], ids: string[]): Promise<Leg[]> {
  const r = await host.query<{ performanceBook: { windows: Array<{ legs: Leg[] }> } }>(LEGS, {
    fundIds,
    ids,
    windows: [{ key: window.key, startDate: window.startDate, endDate: window.endDate }],
    asOfDate: book.asOfDate,
    knowledgeDate: book.knowledgeDate,
  }, 'network-only');
  const legs = r.data?.performanceBook.windows[0]?.legs;
  if (r.error || !legs) throw new Error(`Could not read the cash flows: ${r.error?.message || 'nothing came back'}.`);
  return legs;
}

export async function loadBook(host: SurfaceHost, fundIds: string[], windows?: WindowInput[] | null, filter?: Filter | null): Promise<{ book: Book | null; error: string | null }> {
  const r = await host.query<{ performanceBook: Book }>(PERFORMANCE, { fundIds, windows: windows ?? null, filter: filter ?? null, ...dates(host) }, 'network-only');
  if (r.error) return { book: null, error: r.error.message };
  return { book: r.data?.performanceBook ?? null, error: r.data?.performanceBook ? null : 'Nothing came back.' };
}

const INCOME = `query PerformanceIncome($fundIds: [ID!]!, $from: Date, $to: Date, $asOfDate: Date, $knowledgeDate: DateTime) {
  performanceIncome(fundIds: $fundIds, from: $from, to: $to, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;

/**
 * Income by accounting basis over one window, from the ledger: each position's P&L by line on every
 * basis the engine keeps, over the window the other tabs are measured over. Known is the user's: none
 * (or today) reads the live books, an earlier one reads each book as known then.
 */
export async function loadIncome(host: SurfaceHost, book: Book, window: WindowResult, fundIds: string[]): Promise<{ income: IncomeData | null; error: string | null }> {
  const r = await host.query<{ performanceIncome: IncomeData }>(INCOME, {
    fundIds, from: window.startDate, to: window.endDate, asOfDate: book.asOfDate, knowledgeDate: knowledgeArg(host.knowledgeDate),
  }, 'network-only');
  if (r.error) return { income: null, error: r.error.message };
  return { income: r.data?.performanceIncome ?? null, error: r.data?.performanceIncome ? null : 'Nothing came back.' };
}
