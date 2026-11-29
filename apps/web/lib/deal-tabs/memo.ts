/**
 * The deal's memo tab: its query, load and story, shared by the tab
 * (IcMemo.tsx) and the assistant's surface reader. Server-safe.
 */
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

/** What the IC memo tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const MEMO_TAB = {
  label: 'IC memo',
  purpose: 'The investment committee memorandum: recommendation, thesis, sources and uses, financial summary, approvals and open items.',
};

export const SECTIONS = [
  ['recommendation', 'Recommendation'],
  ['overview', 'Transaction overview'],
  ['sources', 'Sources and uses'],
  ['thesis', 'Investment thesis'],
  ['financials', 'Financial summary'],
  ['returns', 'Returns'],
  ['risks', 'Risks and mitigants'],
  ['allocation', 'Proposed allocation'],
  ['participation', 'Participation and limits'],
  ['approvals', 'Approvals'],
  ['items', 'Open items'],
] as const;

export const STRATEGY: Record<string, string> = {
  DIRECT_LENDING: 'Direct Lending',
  OPPORTUNISTIC_CREDIT: 'Opportunistic Credit',
  ASSET_BASED_FINANCE: 'Asset-Based Finance',
  SPECIAL_SITUATIONS: 'Special Situations',
};

export const STATUS_LABEL: Record<string, string> = { DRAFT: 'Draft', CIRCULATED: 'Circulated', APPROVED: 'Approved' };
export const ROLE_LABEL: Record<string, string> = { CHAIR: 'Chair', MEMBER: 'Member', RISK: 'Risk' };
export const DECISION_LABEL: Record<string, string> = { PENDING: 'Pending', APPROVED: 'Approved', DECLINED: 'Declined', ABSTAINED: 'Abstained' };
export const DECISION_CYCLE = ['PENDING', 'APPROVED', 'DECLINED', 'ABSTAINED'];
export const STATUS_CYCLE = ['DRAFT', 'CIRCULATED', 'APPROVED'];

export interface MemoPoint { id: string; kind: string; title: string; body: string; sortOrder: number }
export interface CapitalItem { id: string; side: string; label: string; amount: number; sortOrder: number }
export interface Period {
  id: string; label: string; basis: string; sortOrder: number;
  revenue: number | null; ebitda: number | null; ebitdaMargin: number | null; freeCashFlow: number | null;
  fundedDebtToEbitda: number | null; ebitdaToCashInterest: number | null;
}
export interface Approval { id: string; member: string; role: string; decision: string; decidedOn: string; sortOrder: number }
export interface OpenItem { id: string; title: string; status: string; sortOrder: number }
export interface TrancheYield { trancheId: string; grossYield: number | null; seniority: string }

export interface MemoDoc {
  dealId: string;
  clientId: string;
  issuerId: string;
  memoStatus: string;
  team: string;
  icDate: string;
  sector: string;
  baseRate: number | null;
  holdYears: number | null;
  expectedMoic: number | null;
  blendedIrr: number | null;
  recommendation: string;
  points: MemoPoint[];
  capitalItems: CapitalItem[];
  periods: Period[];
  approvals: Approval[];
  openItems: OpenItem[];
  trancheYields: TrancheYield[];
  errors: Array<{ message: string }>;
}

export interface MemoTranche {
  id: string;
  name: string;
  label?: string | null;
  size: number;
  holdPct: number;
  unfunded: boolean;
  instrumentType: string;
  equityLinked?: boolean | null;
  pricing?: string | null;
  status?: string | null;
  securityId?: string | null;
}

export interface MemoPreview {
  dealName: string;
  strategy?: string | null;
  borrower?: string | null;
  borrowerId?: string | null;
  sponsor?: string | null;
  sponsorId?: string | null;
  pricing?: string | null;
  oid?: string | null;
  leverage?: string | null;
  maturity?: string | null;
  closeDate?: string | null;
  facilitySize: number;
  targetHold: number;
  allocated: number;
  unallocated: number;
  adjustments: Array<{ type: string }>;
  tranches: MemoTranche[];
  rows: Array<{
    fundId: string;
    fundName: string;
    level: string;
    total: number;
    cells: Array<{ trancheId: string; eligible: boolean; amount: number; exclusionText?: string | null; capReason?: string | null }>;
  }>;
}

export const QUERY = `
  query IcMemo($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    icMemo(dealId: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      dealId clientId issuerId memoStatus team icDate sector
      baseRate holdYears expectedMoic blendedIrr recommendation
      points { id kind title body sortOrder }
      capitalItems { id side label amount sortOrder }
      periods { id label basis sortOrder revenue ebitda ebitdaMargin freeCashFlow fundedDebtToEbitda ebitdaToCashInterest }
      approvals { id member role decision decidedOn sortOrder }
      openItems { id title status sortOrder }
      trancheYields { trancheId grossYield seniority }
      errors { message }
    }
  }
`;

export function day(value?: string | null, withDay = true): string {
  if (!value) return '';
  const parsed = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleDateString('en-US', {
    month: 'short', day: withDay ? 'numeric' : undefined, year: 'numeric', timeZone: 'UTC',
  });
}

export function plain(amount: number, digits = 1): string {
  return (amount / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function num(value: number | null | undefined, digits: number, suffix = ''): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}${suffix}`;
}

export function nextCode(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
}

/** The deal's investment committee memorandum, at the user's dates. */
export async function loadMemo(run: Run, input: { dealId: string } & DealDates): Promise<Loaded<MemoDoc>> {
  const result = await run<{ icMemo: MemoDoc }>(QUERY, { dealId: input.dealId, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate || null });
  const doc = result.data?.icMemo;
  const message = result.error?.message || doc?.errors?.[0]?.message;
  if (!result.aborted && (message || !doc)) return { error: message || 'Could not load the memorandum' };
  return outcome({ aborted: result.aborted }, () => doc!);
}

/** The tab as the assistant reads it. `active` is the section the reader has open. */
export function memoTab(memo: MemoDoc | null, active: string): SurfaceTab {
  return {
  ...MEMO_TAB,
  howToRead: 'section is the part of the memo the reader has open. capital lists sources and uses. approvals are the committee members\' decisions.',
  data: memo ? {
    section: active,
    status: memo.memoStatus,
    team: memo.team,
    icDate: memo.icDate,
    recommendation: memo.recommendation,
    baseRate: memo.baseRate,
    holdYears: memo.holdYears,
    expectedMoic: memo.expectedMoic,
    blendedIrr: memo.blendedIrr,
    points: memo.points.map((point) => ({ kind: point.kind, title: point.title })),
    capital: memo.capitalItems.map((item) => ({ side: item.side, label: item.label, amount: item.amount })),
    periods: memo.periods.map((period) => ({
      label: period.label,
      revenue: period.revenue,
      ebitda: period.ebitda,
      margin: period.ebitdaMargin,
    })),
    approvals: memo.approvals.map((row) => ({ member: row.member, role: row.role, decision: row.decision })),
    openItems: memo.openItems.map((item) => ({ title: item.title, status: item.status })),
  } : null,
};
}
