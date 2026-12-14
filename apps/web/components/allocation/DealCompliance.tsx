'use client';

import { useEffect, useMemo, useState } from 'react';
import { graphqlMutation } from '@/lib/graphql';
import { usePublishTab } from '@/lib/view-context';
import { NOTHING_SAVED_NOTE, proFormaForFund, proFormaStory, resultKey, type ProFormaSplit, CATEGORY, COMPLIANCE_TAB, SCORE, detailSections, formatMeasure, reading, type Board, type ComplianceFundRef, type FundResult, type FundRule, utilisation } from '@/lib/deal-tabs/compliance';
import { EntityCompliancePanel, useEntityCompliance, type SuppliedScore } from '@/components/compliance/EntityCompliance';
export { proFormaForFund, proFormaStory, resultKey, type ProFormaSplit };
export { CATEGORY, COMPLIANCE_TAB, formatMeasure, reading, type ComplianceFundRef, type FundResult, type FundRule };
import { useTemporalStore } from '@/lib/store';

type ScoreAdjustment = { fundId: string; trancheId: string; type: string; amount?: number | null; reason?: string | null; note?: string | null; saved?: boolean };

const savedScoreRequests = new Map<string, ReturnType<typeof graphqlMutation<{ scoreDealCompliance: Board & { errors: Array<{ message: string }> } }>>>();

export interface DealComplianceScore {
  board: Board | null;
  loading: boolean;
  error: string;
  /** The grid has edits the score does not include: it scores the saved allocation. */
  edited?: boolean;
}

/** What the score covers while the grid has unsaved edits. */
export const SAVED_SCORE_NOTE = 'These scores are for the saved allocation. Your unsaved edits are not scored; run Hypo to test them, or commit to score them.';

export function useDealComplianceScore({
  dealId,
  asOfDate,
  knowledgeDate: knowledgeAt,
  holds,
  adjustments,
  enabled = true,
  live = false,
  version = 0,
}: {
  dealId: string;
  asOfDate?: string | null;
  /** Scores the saved book as known at this instant (a certification). An edit is always scored as known now. */
  knowledgeDate?: string | null;
  holds: Record<string, number>;
  adjustments: ScoreAdjustment[];
  enabled?: boolean;
  /** False scores the saved book. True rescores after the user edits the grid. */
  live?: boolean;
  /** Raised after a commit, so the saved book is scored again. */
  version?: number;
}): DealComplianceScore {
  const [board, setBoard] = useState<Board | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  // Scored as known at the user's Knowledge date. Unsaved edits are scored against what is known now.
  // A certification passes the instant it was certified at; otherwise the user's Knowledge date.
  const userKnowledge = useTemporalStore((state) => state.knowledgeDate);
  const knowledgeDate = knowledgeAt || userKnowledge;
  const holdKey = JSON.stringify(holds);
  const adjustmentKey = JSON.stringify(adjustments);
  const requestKey = live ? `${holdKey}|${adjustmentKey}` : `saved|${version}`;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      setError('');
      const holdList = Object.entries(holds).map(([trancheId, holdPct]) => ({ trancheId, holdPct }));
      const adjustmentList = adjustments.map((item) => ({
        fundId: item.fundId,
        trancheId: item.trancheId,
        type: item.type,
        amount: item.amount,
        reasonCode: item.reason,
        note: item.note,
        // A saved amount is not a what-if override. Scoring never changes the saved allocation.
        saved: item.saved === true ? true : undefined,
      }));
      const savedKey = `${dealId}|${asOfDate || ''}|${knowledgeDate || ''}|saved|${version}`;
      const request = live
        ? graphqlMutation<{ scoreDealCompliance: Board & { errors: Array<{ message: string }> } }>(SCORE, {
          dealId,
          asOfDate: asOfDate || null,
          knowledgeDate: knowledgeDate || null,
          holds: holdList,
          adjustments: adjustmentList,
        })
        : savedScoreRequests.get(savedKey) || graphqlMutation<{ scoreDealCompliance: Board & { errors: Array<{ message: string }> } }>(SCORE, {
          dealId,
          asOfDate: asOfDate || null,
          knowledgeDate: knowledgeDate || null,
          holds: null,
          adjustments: null,
        });
      if (!live) savedScoreRequests.set(savedKey, request);
      request.finally(() => {
        if (savedScoreRequests.get(savedKey) === request) savedScoreRequests.delete(savedKey);
      }).then((result) => {
        if (cancelled) return;
        const scored = result.data?.scoreDealCompliance;
        const message = result.error?.message || scored?.errors?.[0]?.message;
        if (!scored) {
          setError(message || 'Could not score this allocation');
          return;
        }
        setBoard({ rules: scored.rules, results: scored.results, dealResultIds: scored.dealResultIds || [], nothingSaved: Boolean(scored.nothingSaved) });
        if (!scored.results.length && message) setError(message);
      }).catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not score this allocation');
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });
    }, live ? 400 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [dealId, asOfDate, knowledgeDate, enabled, requestKey]);

  return { board, loading, error };
}

/**
 * One part of a fund's pro forma, scored with this allocation in.
 * `moved`: the rules this allocation moves that capacity does not size
 * (`sized` holds the ones it does), shown under the capacity list.
 * `outside`: the fund's other rules already outside their limit, which this
 * allocation does not change.
 */
export function ComplianceGaugeList({
  fundId,
  funds,
  score,
  part,
  sized = new Set(),
}: {
  fundId: string;
  funds: Array<{ fundId: string; fundName: string; parentFundId?: string | null }>;
  score: DealComplianceScore;
  part: 'moved' | 'outside';
  sized?: ReadonlySet<string>;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const rules = useMemo(() => new Map((score.board?.rules || []).map((rule) => [rule.id, rule])), [score.board]);
  const split = useMemo(() => proFormaForFund(fundId, funds, score.board), [fundId, funds, score.board]);

  const row = (result: FundResult) => {
    const rule = rules.get(result.ruleId);
    if (!rule) return null;
    const view = reading(result, result.limitDirection || rule.limitDirection);
    const ratio = utilisation(result, result.limitDirection || rule.limitDirection) ?? 0;
    const owner = result.anchorEntityId === fundId
      ? ''
      : funds.find((fund) => fund.fundId === result.anchorEntityId)?.fundName.replace(/^[^:]+:\s*/, '') || '';
    const group = result.groupByValue ? `${rule.groupLabel || 'Group'} ${result.groupByValue}` : '';
    const open = openId === result.id;
    const sections = detailSections(rule, result);
    return (
      <div key={result.id} className={`da-rule${open ? ' open' : ''}`}>
        <button
          type="button"
          className="da-rulehead"
          aria-expanded={open}
          onClick={() => setOpenId(open ? null : result.id)}
        >
          <span className="da-ruleline">
            <span className="da-twist" aria-hidden="true">{open ? '▾' : '▸'}</span>
            <b>
              <span className="da-rulename">{rule.ruleName}</span>
              {(group || owner) && <span className="da-rulegroup">{[group, owner && `(${owner})`].filter(Boolean).join(' ')}</span>}
            </b>
            <span className={`da-st ${view.tone}`}>{view.label}</span>
          </span>
          <span className={`da-gauge ${view.tone}`}><i style={{ width: `${Math.min(100, ratio * 100)}%` }} /></span>
        </button>
        {open && (
          <div className="da-ruledetail">
            {sections.map((section) => (
              <div key={section.label}><span>{section.label}</span><b>{section.value}</b></div>
            ))}
          </div>
        )}
      </div>
    );
  };

  if (part === 'moved') {
    const unsized = split.moved.filter((result) => !sized.has(resultKey(result.anchorEntityId, rules.get(result.ruleId)?.ruleCode || '', result.groupByValue)));
    if (!unsized.length) return null;
    return (
      <>
        <p className="da-note">Also moved by this allocation. These have no room to size (a count, or no limit on the group), so only the result with it in is shown.</p>
        {unsized.map(row)}
      </>
    );
  }

  if (score.loading && !score.board) return <p className="da-note">Scoring this allocation against the fund's limits.</p>;
  if (!score.board) return <p className="da-note">{score.error || 'The pro forma has not been scored.'}</p>;
  return (
    <>
      {score.edited && <p className="da-note">{SAVED_SCORE_NOTE}</p>}
      <p className="da-note">The fund breaches these on its own book. Buying this deal does not move them.</p>
      {split.outside.length ? split.outside.map(row) : <p className="da-note">None: no other rule on this fund is outside its limit.</p>}
      {split.otherWithin > 0 && (
        <p className="da-note">
          {split.otherWithin} other {split.otherWithin === 1 ? 'rule is' : 'rules are'} within limit and not moved by this deal. The Compliance tab lists every rule.
        </p>
      )}
    </>
  );
}

/**
 * The deal's Compliance tab: the Compliance page's Results grid (Tools > Compliance), filtered to
 * the funds the deal is allocated or offered to, reading the deal's pre-trade score: each fund's
 * book with the saved allocation in. With nothing saved yet, the funds it is offered to are scored
 * on their books as they stand. Recalculate scores the deal again.
 */
export function DealCompliance({ dealId, asOfDate, holds, adjustments, funds, score, onRescore, hypoRun = null, hypoHowToRead = '' }: {
  dealId: string;
  asOfDate?: string | null;
  holds: Record<string, number>;
  adjustments: ScoreAdjustment[];
  funds: ComplianceFundRef[];
  score?: DealComplianceScore;
  /** Scores the saved allocation again. */
  onRescore?: () => void;
  /** The last Hypo run, as the tab tells the assistant. The Hypo panel draws it under this one. */
  hypoRun?: object | null;
  hypoHowToRead?: string;
}) {
  const own = useDealComplianceScore({ dealId, asOfDate, holds, adjustments, enabled: !score });
  const board = score?.board ?? own.board;
  const loading = score?.loading ?? own.loading;
  const error = score?.error ?? own.error;
  const edited = Boolean(score?.edited);
  const nothingSaved = Boolean(board?.nothingSaved);

  // The funds shown: those the deal is allocated or offered to, and any fund the score read.
  const entityIds = useMemo(
    () => [...new Set([...funds.map((fund) => fund.fundId), ...(board?.results || []).map((result) => result.anchorEntityId)])],
    [funds, board],
  );
  const notes = useMemo(() => [
    nothingSaved
      ? `Pre-trade checks. ${NOTHING_SAVED_NOTE}`
      : 'Pre-trade checks: each fund\'s book with this deal\'s saved allocation in, scored by the compliance engine at your As Of and Knowledge dates.',
    ...(edited ? [SAVED_SCORE_NOTE] : []),
  ], [edited, nothingSaved]);
  const supplied = useMemo<SuppliedScore>(() => ({
    results: board ? board.results : null,
    rules: board?.rules,
    loading,
    error: error || null,
    notes,
    rescore: onRescore ? async () => { onRescore(); return 'Scoring the deal again at your As Of and Knowledge dates.'; } : undefined,
    proForma: { nothingSaved, note: nothingSaved ? NOTHING_SAVED_NOTE : null, hypoRun, hypoHowToRead },
  }), [board, loading, error, notes, onRescore, nothingSaved, hypoRun, hypoHowToRead]);

  const state = useEntityCompliance({ domainCode: 'FUND', entityIds, supplied });
  usePublishTab('compliance', state.tab);

  return <EntityCompliancePanel state={state} />;
}
