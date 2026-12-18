/** What the investor surface's two queries return. The figures are worked out by the platform, not here. */

export interface Profile {
  id: string;
  code: string;
  name: string;
  typeCode: string | null;
  typeLabel: string | null;
  domicileCode: string | null;
  domicileLabel: string | null;
  taxStatusCode: string | null;
  taxStatusLabel: string | null;
  aum: number | null;
  pmTargetPct: number | null;
  since: string | null;
  kycStatusCode: string | null;
  kycStatusLabel: string | null;
  consultant: string | null;
  commitmentPctOfAum: number | null;
  gaps: string[];
}

export interface Totals {
  investments: number;
  funds: number;
  commitment: number;
  called: number;
  distributed: number;
  nav: number;
  unfunded: number;
  gain: number;
  dpi: number | null;
  rvpi: number | null;
  tvpi: number | null;
  netIrr: number | null;
  irrNote: string | null;
  /** Read for the open investor; the pipeline leaves it out. */
  irrFlows?: IrrFlow[];
  calledPct: number | null;
  estimatedPct: number | null;
  estimatedInvestments: number;
  pastDue: number;
  lastStatementDate: string | null;
  missingStatements: number;
  coInvestCommitment: number;
}

export interface Group {
  code: string;
  label: string;
  investments: number;
  commitment: number;
  called: number;
  distributed: number;
  nav: number;
  unfunded: number;
  sharePct: number | null;
  dpi: number | null;
  tvpi: number | null;
}

export type Source = 'STATEMENT' | 'ESTIMATE' | 'NONE';

/** One dated amount a net IRR is solved from: money in negative. */
export interface IrrFlow {
  date: string;
  amount: number;
  kind: 'CONTRIBUTION' | 'DISTRIBUTION' | 'NAV';
  fundId: string;
  recordId: string | null;
  estimated: boolean;
}

export interface Holding {
  commitmentId: string;
  commitmentName: string;
  fundId: string;
  fundCode: string | null;
  fundName: string;
  programId: string | null;
  programName: string | null;
  roleCode: string | null;
  roleLabel: string | null;
  strategyCode: string | null;
  strategyLabel: string | null;
  vintage: string | null;
  commitmentDate: string | null;
  status: string | null;
  statusLabel: string | null;
  pastDue: number | null;
  commitment: number | null;
  called: number | null;
  distributed: number | null;
  nav: number | null;
  unfunded: number | null;
  gain: number | null;
  dpi: number | null;
  rvpi: number | null;
  tvpi: number | null;
  netIrr: number | null;
  irrNote: string | null;
  irrFlows?: IrrFlow[];
  source: Source;
  statementDate: string | null;
  statementId: string | null;
  statementCount: number;
  missingPeriods: string[];
  fundCommitments: number | null;
  sharePct: number | null;
  ownershipPct: number | null;
  fundCalled: number | null;
  fundDistributed: number | null;
  fundNav: number | null;
  gaps: string[];
}

export interface Statement {
  id: string;
  name: string;
  fundId: string;
  fundName: string;
  periodEnd: string;
  periodLabel: string;
  opening: number | null;
  contributions: number | null;
  distributions: number | null;
  pnl: number | null;
  mgmtFee: number | null;
  carry: number | null;
  other: number | null;
  closing: number | null;
  commitment: number | null;
  contributedItd: number | null;
  distributedItd: number | null;
  unfunded: number | null;
  ownershipPct: number | null;
  rolls: boolean | null;
  difference: number | null;
}

export interface QuarterFund {
  fundId: string;
  fundName: string;
  contributions: number;
  distributions: number;
  statementNav: number | null;
  statements: number;
  estimated: boolean;
}

export interface Quarter {
  periodEnd: string;
  label: string;
  contributions: number;
  distributions: number;
  net: number;
  cumulativeCalled: number;
  cumulativeDistributed: number;
  statementNav: number | null;
  statements: number;
  funds: QuarterFund[];
  estimated: boolean;
}

export interface LookRow {
  positionId: string;
  positionName: string;
  fundId: string;
  fundName: string;
  issuerId: string | null;
  issuerName: string;
  sector: string;
  instrument: string;
  sharePct: number;
  fundFairValue: number;
  amount: number;
  pctOfTotal: number | null;
}

export interface LookBar {
  key: string;
  label: string;
  entityId: string | null;
  amount: number;
  pctOfTotal: number | null;
  holdings: number;
  funds: number;
}

export interface LookFund {
  fundId: string;
  fundName: string;
  roleLabel: string | null;
  commitment: number | null;
  fundCommitments: number | null;
  sharePct: number | null;
  positions: number;
  fundFairValue: number;
  amount: number;
  fundNav: number | null;
  coveragePct: number | null;
  note: string | null;
}

export interface Lookthrough {
  total: number;
  positions: number;
  issuers: number;
  funds: LookFund[];
  byIssuer: LookBar[];
  bySector: LookBar[];
  byInstrument: LookBar[];
  rows: LookRow[];
  more: number;
}

export interface Investor {
  asOf: string;
  profile: Profile;
  totals: Totals;
  holdings: Holding[];
  byStrategy: Group[];
  byRole: Group[];
  statements: Statement[];
  quarters: Quarter[];
  lookthrough: Lookthrough;
}

export interface PipelineRow {
  profile: Profile;
  totals: Totals;
  strategies: Group[];
  roles: Group[];
  gaps: string[];
}

export interface Pipeline {
  asOf: string;
  investors: PipelineRow[];
  strategies: Array<{ code: string; label: string }>;
  totals: {
    investors: number;
    commitment: number;
    called: number;
    distributed: number;
    nav: number;
    unfunded: number;
    tvpi: number | null;
    dpi: number | null;
    estimatedPct: number | null;
    missingStatements: number;
  };
}

/** A document on file for the investor, with the records it is linked to. */
export interface DocumentRow {
  id: string;
  title: string;
  typeCode: string;
  typeName: string;
  documentDate: string | null;
  status: string;
  entities: Array<{ entityId: string; role: string }>;
}

export interface ListValue { code: string; label: string }

export type TabKey = 'investments' | 'capital' | 'waterfall' | 'lookthrough' | 'statements' | 'structure' | 'campaigns' | 'kyc' | 'alerts' | 'parties';
export const TAB_KEYS: TabKey[] = ['investments', 'capital', 'waterfall', 'lookthrough', 'statements', 'structure', 'campaigns', 'kyc', 'alerts', 'parties'];
/** Tabs shown only to someone who may read KYC records (permission kyc.read). */
export const KYC_TABS: TabKey[] = ['kyc', 'alerts', 'parties'];
/** The tab row: Alerts and Parties sit inside KYC as its views, so the row shows KYC only. */
export const ROW_KEYS: TabKey[] = TAB_KEYS.filter((key) => key !== 'alerts' && key !== 'parties');
/** The views inside KYC, with the names their buttons show. */
export const KYC_VIEW_LABEL: Record<'kyc' | 'alerts' | 'parties', string> = { kyc: 'Cases', alerts: 'Alerts', parties: 'Parties' };
