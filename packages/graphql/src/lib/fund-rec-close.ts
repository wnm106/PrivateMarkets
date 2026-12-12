/**
 * One fund's close as the reconciliation surface (surfaces/fund-rec) reads it: the review and what
 * is worked out from it — the four sign-off points, the point to open on, which point settles each check and
 * the break summary with its lanes. Matching bank transactions to cash flows is the Operations hub's Cash
 * reconciliation tab, not part of the close. The
 * surface draws these and the assistant reads them through the same surface, so nothing here is
 * worked out a second time in the browser.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { CERTIFICATION_HISTORY_QUERY, standing, versionsFor, type Certification } from './certification-core';
import { loadFundRec } from './fund-rec-store';
import { links } from './fund-surface';
import { summarizeBreaks, type BreakSummary } from './nav-breaks';
import { currentStage, recStages, stageOfCheck, type RecStage, type StageKey } from './rec-stages';
import type { RunQuery } from './run-as-caller';

export type FundRecReview = Awaited<ReturnType<typeof loadFundRec>>;

export interface FundRecClose {
  rec: FundRecReview;
  stages: RecStage[];
  current: StageKey;
  checkStages: Record<string, StageKey>;
  breaks: BreakSummary;
}

export function closeView(rec: FundRecReview): FundRecClose {
  const stages = recStages(rec);
  return {
    rec,
    stages,
    current: currentStage(stages).key,
    checkStages: Object.fromEntries(rec.checks.map((check) => [check.id, stageOfCheck(check.id)])),
    breaks: summarizeBreaks(rec),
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
  return closeView(await loadFundRec(supabase, fundId, periodEnd, asOfDate, knowledgeDate, driftThresholdPct));
}

/** The certification process a NAV close is certified under (golden_master.certification_processes). */
export const CLOSE_PROCESS = 'FUND_CLOSE';

/** Whether a record has a reconciliation: a fund with a NAV statement on file. One cheap read. */
export async function coversFundRec(supabase: SupabaseClient, entityId: string): Promise<boolean> {
  const now = new Date().toISOString();
  return (await links(supabase, 'STATEMENT_FUND', 'child_entity_id', [entityId], now.slice(0, 10), now)).length > 0;
}

/** The certification in force for a close's period, and the reopened one, as the page's certification scope reads them. */
export async function closeCertification(
  run: RunQuery,
  rec: Pick<FundRecReview, 'closeEntityId' | 'periodEnd'>,
): Promise<{ certification: Certification | null; reopened: Certification | null }> {
  if (!rec.closeEntityId) return { certification: null, reopened: null };
  const history = await run<{ certificationHistory: Certification[] }>(CERTIFICATION_HISTORY_QUERY, { subjectEntityId: rec.closeEntityId, processCode: CLOSE_PROCESS });
  const { active, reopened } = standing(versionsFor(history.data?.certificationHistory ?? [], rec.periodEnd));
  return { certification: active, reopened };
}
