/**
 * The Campaigns and Waterfall tabs' reads (investorCampaigns, investorWaterfall), with the user's
 * As Of and Knowledge dates. The platform works the figures out (packages/graphql/src/lib/
 * investor-campaigns.ts and investor-waterfall.ts); these are the shapes it returns.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import { knowledgeArg } from './data';

export interface TimelineEvent {
  at: string;
  kind: 'EMAIL' | 'MEETING' | 'CALL' | 'NOTE' | 'TASK' | 'STAGE' | 'TARGET' | 'AMOUNT' | 'JOINED';
  title: string;
  detail: string | null;
  direction: string | null;
  with: string[];
  ours: string[];
  by: string | null;
  interactionId: string | null;
  open: boolean;
}

export interface Campaign {
  raiseId: string;
  code: string;
  name: string;
  fundId: string | null;
  fundName: string | null;
  status: { code: string; label: string } | null;
  done: boolean;
  owner: string | null;
  raiseTarget: number | null;
  hardCap: number | null;
  firstClose: string | null;
  daysToFirstClose: number | null;
  places: Array<{ id: string; name: string; companyId: string | null; companyName: string | null; values: Record<string, string> }>;
  stage: { code: string; label: string; probability: number; holdsAmount: boolean; committed: boolean } | null;
  target: number;
  amount: number;
  weighted: number;
  note: string | null;
  shareOfRaiseTarget: number | null;
  campaign: { investors: number; targeted: number; indicated: number; committed: number; pctOfTarget: number | null };
  touches: number;
  lastTouch: string | null;
  openTasks: number;
  timeline: TimelineEvent[];
}

export interface InvestorCampaigns {
  asOf: string;
  investorId: string;
  investorName: string;
  companies: Array<{ id: string; name: string }>;
  stages: Array<{ code: string; label: string; probability: number }>;
  campaigns: Campaign[];
  totals: { campaigns: number; open: number; target: number; amount: number; weighted: number; touches: number };
  untagged: { count: number; last: string | null };
  noCompany: boolean;
}

export interface Tier { key: string; label: string; total: number; gp: number; lp: number }
export interface WaterfallStep { date: string; asOf: boolean; what: string; close: number | null; amount: number; days: number; accrued: number; toPreferred: number; toCapital: number; capital: number; preferred: number }
export interface WaterfallOwner {
  code: string; owner: string; className: string; classCode: string;
  closeNumber: number | null; closeLabel: string | null; closeDate: string | null;
  commitment: number; contributed: number; returned: number; netContributed: number;
  capital: number; preferredAccrued: number; preferredOutstanding: number;
  distributable: number; profit: number; tiers: Tier[]; carry: number; toInvestor: number; left: number;
  carryPercentOfProfit: number; netMultiple: number | null; steps: WaterfallStep[];
}
export type FundWaterfallStatus = 'RUN' | 'NO_BOOK' | 'NO_OWNERS' | 'NOT_AN_OWNER' | 'PAYS_NO_CARRY' | 'WAITING' | 'PENDING' | 'UNAVAILABLE' | 'FAILED';
export interface FundWaterfall {
  fundId: string;
  fundName: string;
  fundCode: string | null;
  status: FundWaterfallStatus;
  note: string;
  basis: string | null;
  commitments: number;
  terms: { carryRate: number; preferredRate: number; compounding: 'SIMPLE' | 'COMPOUND'; catchUpShare: number; carryPercent: number; preferredPercent: number; catchUpPercent: number; note: string | null } | null;
  waterfallBasis: string | null;
  owners: WaterfallOwner[];
  notPaying: Array<{ code: string; owner: string; className: string; commitment: number; why: string }>;
  investor: { commitment: number; contributed: number; returned: number; capital: number; preferredOutstanding: number; distributable: number; profit: number; carry: number; toInvestor: number; netMultiple: number | null; tiers: Tier[] } | null;
  fund: { payingOwners: number; distributable: number; earned: number; profit: number; carryPercentOfProfit: number; closes: number } | null;
  shareOfFundCarry: number | null;
  flags: string[];
}
export interface InvestorWaterfall {
  asOf: string;
  investorId: string;
  investorName: string;
  funds: FundWaterfall[];
  totals: { funds: number; run: number; contributed: number; returned: number; capital: number; preferredOutstanding: number; distributable: number; carry: number; toInvestor: number; profit: number; netMultiple: number | null };
}

const CAMPAIGNS = `query InvestorCampaigns($investorId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
  investorCampaigns(investorId: $investorId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;
const WATERFALL = `query InvestorWaterfall($investorId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
  investorWaterfall(investorId: $investorId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;

const dates = (host: SurfaceHost) => ({ asOfDate: host.asOfDate, knowledgeDate: knowledgeArg(host.knowledgeDate) });

export async function loadCampaigns(host: SurfaceHost, investorId: string): Promise<{ data: InvestorCampaigns | null; error: string | null }> {
  const result = await host.query<{ investorCampaigns: { campaigns: InvestorCampaigns | null; error: string | null } }>(CAMPAIGNS, { investorId, ...dates(host) }, 'network-only');
  const failed = result.error?.message || result.data?.investorCampaigns?.error;
  if (failed || !result.data?.investorCampaigns?.campaigns) return { data: null, error: failed || 'Nothing came back.' };
  return { data: result.data.investorCampaigns.campaigns, error: null };
}

export async function loadWaterfall(host: SurfaceHost, investorId: string): Promise<{ data: InvestorWaterfall | null; error: string | null }> {
  const result = await host.query<{ investorWaterfall: { waterfall: InvestorWaterfall | null; error: string | null } }>(WATERFALL, { investorId, ...dates(host) }, 'network-only');
  const failed = result.error?.message || result.data?.investorWaterfall?.error;
  if (failed || !result.data?.investorWaterfall?.waterfall) return { data: null, error: failed || 'Nothing came back.' };
  return { data: result.data.investorWaterfall.waterfall, error: null };
}
