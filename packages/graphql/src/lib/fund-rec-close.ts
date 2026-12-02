/**
 * One fund's close as the reconciliation surface (surfaces/fund-rec) reads it: the review, its
 * cash matching, and what is worked out from them — the six stages, the stage to open on, which
 * stage settles each check, the break summary and the adjustment that would clear cash. The
 * surface draws these and the assistant reads them through the same surface, so nothing here is
 * worked out a second time in the browser.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { clearingAdjustment, type AdjustmentSide, type CashRec } from './cash-rec';
import { loadCashRec } from './cash-rec-store';
import { loadFundRec } from './fund-rec-store';
import { summarizeBreaks, type BreakSummary } from './nav-breaks';
import { currentStage, recStages, stageOfCheck, type RecStage, type StageKey } from './rec-stages';

export type FundRecReview = Awaited<ReturnType<typeof loadFundRec>>;

export interface FundRecClose {
  rec: FundRecReview;
  cash: CashRec | null;
  stages: RecStage[];
  current: StageKey;
  checkStages: Record<string, StageKey>;
  breaks: BreakSummary;
  cashClearing: { amount: number; side: AdjustmentSide } | null;
}

export function closeView(rec: FundRecReview, cash: CashRec | null): FundRecClose {
  const stages = recStages(rec, cash ? cash.summary : null);
  return {
    rec,
    cash,
    stages,
    current: currentStage(stages).key,
    checkStages: Object.fromEntries(rec.checks.map((check) => [check.id, stageOfCheck(check.id)])),
    breaks: summarizeBreaks(rec),
    cashClearing: cash ? clearingAdjustment(cash.summary.residual) : null,
  };
}

export async function loadFundRecClose(
  supabase: SupabaseClient,
  fundId: string,
  periodEnd: string | null | undefined,
  asOfDate: string | null | undefined,
  knowledgeDate: string | null | undefined,
  driftThresholdPct = 10,
): Promise<FundRecClose> {
  const [rec, cash] = await Promise.all([
    loadFundRec(supabase, fundId, periodEnd, asOfDate, knowledgeDate, driftThresholdPct),
    loadCashRec(supabase, fundId, periodEnd, asOfDate, knowledgeDate),
  ]);
  return closeView(rec, cash);
}
