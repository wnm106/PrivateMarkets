/** The pipeline list: what each deal offers our sleeves, what is staged, and what needs a look. */
import type { Commitment, Deal, FundingPlan, OcioData } from './types';
import { parseDay } from './format';
import { ATTEST, DEAL_CANCELLED, isClosedPlan, isPendingPlan } from './data';
import { attestState, type Standing } from './eligibility';

/** Stages where a deal is being allocated, so an unstaged hold or an open attestation needs a look. */
export const LIVE_STAGES = new Set(['ALLOCATION', 'CLOSING']);

export interface DealView {
  deal: Deal;
  hold: number;
  stageLabel: string;
  closeDays: number | null;
  staged: number;
  /** Pending plans (draft or approved) with at least one attestation not cleared. */
  openAttestations: number;
  /** Live, and either less than 99% of the hold is staged or an attestation is open. */
  needsAttention: boolean;
  cancelled: boolean;
}

export function dealViews(data: OcioData, asOf: Date): DealView[] {
  return data.deals.map((d) => {
    const close = parseDay(d.close);
    const hold = d.tranches.reduce((s, t) => s + t.hold, 0);
    // Withdrawn and cancelled plans count for nothing; traded and booked ones stay staged.
    const staged = d.plans.filter((p) => !isClosedPlan(p.status)).reduce((s, p) => s + (p.amount || 0), 0);
    const openAttestations = d.plans.filter((p) => isPendingPlan(p.status) && ATTEST.some((a) => attestState(a.key, p[a.key]) !== 'ok')).length;
    const live = LIVE_STAGES.has(d.stage || '');
    return {
      deal: d,
      hold,
      stageLabel: data.stages.find((s) => s.code === d.stage)?.label || d.stage || '—',
      closeDays: close ? Math.round((close.getTime() - asOf.getTime()) / 864e5) : null,
      staged,
      openAttestations,
      needsAttention: live && (staged < hold * 0.99 || openAttestations > 0),
      cancelled: d.stage === DEAL_CANCELLED,
    };
  });
}

/**
 * A commitment line on the Commitments tab: in the book (a holding's own amount, or a trade on
 * it), or pending (a draft or approved funding plan). A pending line reads its classification
 * from the deal's investment, its amount from the plan and its date from the deal's target close.
 */
export type CommitmentLine = Commitment & { pending: { plan: FundingPlan; deal: Deal } | null };

export function pendingLines(data: OcioData, sleeveIds: Set<string>): CommitmentLine[] {
  const out: CommitmentLine[] = [];
  for (const d of data.deals) {
    for (const p of d.plans) {
      if (!sleeveIds.has(p.fundId) || !isPendingPlan(p.status)) continue;
      const { id: _d, code: _c, name: _n, stage: _s, close: _cl, description: _de, size: _si, tranches: _t, plans: _p, ...facts } = d;
      out.push({
        ...facts,
        id: p.id,
        code: d.code,
        name: d.name,
        sleeveId: p.fundId,
        amount: p.amount || 0,
        date: d.close || '',
        currency: null,
        allocationYear: null,
        followOn: null,
        contractual: p.contractual,
        esg: p.esg,
        strategyReview: p.strategyReview,
        holdingId: data.holdings.find((h) => h.sleeveId === p.fundId && h.securityId === d.securityId)?.id ?? p.id,
        trade: null,
        isNew: false,
        pending: { plan: p, deal: d },
      });
    }
  }
  return out.sort((x, y) => y.date.localeCompare(x.date));
}

/** What the open deal's page shows, for the assistant: built from the same rows the grid draws. */
export interface OpenDealSummary {
  deal: string;
  standings: Record<Standing, number>;
  awaitingAttestation: number;
  allocated: number;
  hold: number;
  sleeves: Array<{
    sleeve: string;
    client: string | null;
    standing: string;
    why: string[];
    awaiting: string[];
    /** Each attestation's answer, by its label; Not taken when none. */
    attestations: Record<string, string>;
    /** The pacing capital the allocation shares by: remaining profile allocation over years left. */
    annualPace: number;
    sharingRatio: number;
    /** The least of engine capacity and target-maximum headroom; null when nothing caps it. */
    capacity: number | null;
    capacityBasis: string | null;
    allocation: number;
    plan: string | null;
    /**
     * With no live plan, the sleeve's last plan for the deal (withdrawn or cancelled), what it was
     * staged at, and whether Stage again can resubmit it now. Null when there is a live plan or none.
     */
    previousPlan: { status: string | null; staged: string | null; canStageAgain: boolean } | null;
  }>;
}
