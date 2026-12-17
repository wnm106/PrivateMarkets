'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { ComplianceTests } from '@/components/compliance/ComplianceTests';
import { useComplianceActions } from '@/components/compliance/useComplianceActions';
import {
  boardForRules,
  boardWithScore,
  entityComplianceTab,
  resultsForRules,
  SCOPED_COMPLIANCE_RESULTS_QUERY,
  SCOPED_COMPLIANCE_TARGET_BOARD_QUERY,
  type ComplianceResults,
  type TargetBoard,
  type TargetRule,
  type TestResult,
  type TestRow,
} from '@tapestrai/graphql/src/lib/compliance-tabs';
import type { SurfaceTab } from '@tapestrai/graphql/src/lib/fund-surface-tabs';

/** Results someone else scored for these records (a deal's pre-trade check), with the rules it used. */
export interface SuppliedScore {
  results: TestResult[] | null;
  rules?: Array<Pick<TargetRule, 'id' | 'ruleCode' | 'ruleName' | 'ruleCategory'> & Partial<TargetRule>>;
  loading: boolean;
  error?: string | null;
  /** Shown above the grid: what the results are. */
  notes?: string[];
  /** Rescores (a deal's pre-trade check). Returns what to say when done. */
  rescore?: () => Promise<string>;
  /** Told to the assistant with the tab. */
  proForma?: { nothingSaved: boolean; note?: string | null; hypoRun?: object | null; hypoHowToRead?: string } | null;
}

export interface EntityComplianceInput {
  /** The entity type the rules are anchored on (FUND). */
  domainCode: string;
  /** The records shown. */
  entityIds: string[];
  /** Adds the records under them by the type's own links (a fund's sleeves). */
  includeDescendants?: boolean;
  /** The record the page is on: its tests come first for the assistant. */
  entityId?: string | null;
  /** Stored results are read unless a score is supplied. */
  supplied?: SuppliedScore | null;
  enabled?: boolean;
  /** Shows only these rules (a facility's concentration limits). Null or left out: every rule. */
  ruleIds?: readonly string[] | null;
  /** Change it to read again, after the page itself scored. */
  revision?: number;
}

export type EntityComplianceState = ReturnType<typeof useEntityCompliance>;

/**
 * The Compliance page's Results, for some records: the board (rules, limits, who is scored)
 * and the newest results at the user's As Of and Knowledge dates, or a supplied score. Used by
 * the Fund surface, the deal page and Client Management (through the surface host), so each
 * Compliance tab is the same grid as Tools > Compliance, filtered to its records.
 */
export function useEntityCompliance(input: EntityComplianceInput) {
  const { domainCode, includeDescendants = false, entityId = null, supplied = null, enabled = true, revision = 0 } = input;
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const idKey = [...new Set(input.entityIds)].sort().join(',');
  const entityIds = useMemo(() => (idKey ? idKey.split(',') : []), [idKey]);
  const ruleKey = input.ruleIds ? [...new Set(input.ruleIds)].sort().join(',') : null;
  const ruleIds = useMemo(() => (ruleKey == null ? null : ruleKey ? ruleKey.split(',') : []), [ruleKey]);

  const [board, setBoard] = useState<TargetBoard | null>(null);
  const [stored, setStored] = useState<ComplianceResults | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const boardIds = useRef<string[]>([]);
  const latest = useRef(0);

  const loadBoard = useCallback(async () => {
    const result = await graphqlQuery<{ complianceTargetBoard: TargetBoard }, Record<string, unknown>>(
      SCOPED_COMPLIANCE_TARGET_BOARD_QUERY,
      { domainCode, entityIds, includeDescendants },
      'network-only',
    );
    const whole = result.data?.complianceTargetBoard;
    if (result.error || !whole) throw new Error(result.error?.message || 'The compliance limits could not be loaded.');
    const next = boardForRules(whole, ruleIds);
    boardIds.current = next.entities.map((item) => item.entityId);
    setBoard(next);
    return next;
  }, [domainCode, entityIds, includeDescendants, ruleIds]);

  const loadStored = useCallback(async (ids: string[]) => {
    const result = await graphqlQuery<{ complianceDashboard: ComplianceResults }, Record<string, unknown>>(
      SCOPED_COMPLIANCE_RESULTS_QUERY,
      { asOfDate: asOfDate || null, knowledgeDate: knowledgeDate || null, domainCode, entityIds: ids },
      'network-only',
    );
    const next = result.data?.complianceDashboard;
    if (result.error || !next) throw new Error(result.error?.message || 'The compliance results could not be loaded.');
    setStored(resultsForRules(next, ruleIds));
  }, [asOfDate, knowledgeDate, domainCode, ruleIds]);

  const scoreSupplied = supplied != null;
  useEffect(() => {
    if (!enabled || !entityIds.length) {
      setLoading(false);
      return;
    }
    const ticket = ++latest.current;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const next = await loadBoard();
        if (ticket !== latest.current) return;
        if (!scoreSupplied) await loadStored(next.entities.map((item) => item.entityId));
      } catch (err) {
        if (ticket === latest.current) setError(err instanceof Error ? err.message : 'The compliance results could not be loaded.');
      } finally {
        if (ticket === latest.current) setLoading(false);
      }
    })();
  }, [enabled, entityIds, loadBoard, loadStored, scoreSupplied, revision]);

  const reloadBoard = useCallback(async () => { await loadBoard(); }, [loadBoard]);
  const reloadResults = useCallback(async () => {
    if (supplied?.rescore) await supplied.rescore();
    else await loadStored(boardIds.current);
  }, [supplied, loadStored]);

  // A supplied score: the grid reads it with the board's limits; each scored fund counts as enrolled.
  const shownBoard = useMemo(() => {
    if (!board) return null;
    if (!supplied?.results) return board;
    return boardWithScore(board, supplied.results, supplied.rules);
  }, [board, supplied?.results, supplied?.rules]);
  const results = useMemo<ComplianceResults | null>(() => {
    if (supplied) return supplied.results ? { asOfDate: asOfDate || null, knowledgeDate: knowledgeDate || null, results: supplied.results } : null;
    return stored;
  }, [supplied, stored, asOfDate, knowledgeDate]);

  const rescore = supplied?.rescore;
  const actions = useComplianceActions({
    board: shownBoard,
    asOfDate,
    knowledgeDate,
    reloadBoard,
    reloadResults,
    recalculate: rescore ? async () => rescore() : undefined,
    savedNote: rescore ? () => 'Saved. Recalculate to score this check against the new limit.' : undefined,
  });

  const tab: SurfaceTab = useMemo(
    () => entityComplianceTab({ board: shownBoard, results, entityId, proForma: supplied?.proForma ?? null }),
    [shownBoard, results, entityId, supplied?.proForma],
  );

  return {
    board: shownBoard,
    results,
    loading: loading || Boolean(supplied?.loading && !supplied.results),
    error: error || supplied?.error || null,
    notes: supplied?.notes || [],
    actions,
    tab,
  };
}

/** The Results grid for the records the state was loaded for. */
export function EntityCompliancePanel({ state, intro }: { state: EntityComplianceState; intro?: string }) {
  const { actions } = state;
  return (
    <div className="ec-panel">
      {intro && <p className="da-note">{intro}</p>}
      {state.notes.map((note) => <p key={note} className="da-note">{note}</p>)}
      <ComplianceTests
        board={state.board}
        results={state.results?.results ?? null}
        loading={state.loading}
        error={state.error}
        busy={actions.busy}
        notice={actions.notice}
        onSaveTarget={actions.saveTarget}
        onSaveGroupLimit={actions.saveGroupLimit}
        onDeleteLimit={actions.removeTarget}
        onRecalculate={actions.recalculate as (row: TestRow) => void}
      />
    </div>
  );
}
