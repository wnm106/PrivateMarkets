'use client';

import { useCallback, useState } from 'react';
import {
  graphqlMutation,
  DELETE_COMPLIANCE_THRESHOLD_MUTATION,
  EVALUATE_COMPLIANCE_RULE_MUTATION,
  UPSERT_COMPLIANCE_THRESHOLD_MUTATION,
} from '@/lib/graphql';
import type { GroupLimitInput } from '@/components/compliance/ComplianceGroupLimits';
import type { TargetBoard, TestRow } from '@tapestrai/graphql/src/lib/compliance-tabs';

export type TargetChange = { soft?: number | null; hard?: number | null; applies?: boolean; direction?: 'MAX' | 'MIN' };

async function upsert(input: Record<string, unknown>) {
  const result = await graphqlMutation<{ upsertComplianceThreshold: { errors: Array<{ message: string }> } }, any>(
    UPSERT_COMPLIANCE_THRESHOLD_MUTATION,
    { input },
  );
  if (result.error) throw new Error(result.error.message);
  const errors = result.data?.upsertComplianceThreshold?.errors || [];
  if (errors.length) throw new Error(errors.map((item) => item.message).join(', '));
}

/**
 * What the Results grid does: save an entity's limit for a rule, a grouped rule's group or rank
 * limits, delete one, and recalculate an entity. Shared by the Compliance page and every
 * surface's Compliance tab, so they save and score the same way.
 */
export function useComplianceActions(input: {
  board: TargetBoard | null;
  asOfDate: string;
  knowledgeDate: string | null;
  /** Reads the limits again after a save. */
  reloadBoard: () => Promise<void>;
  /** Reads the results again after a recalculation. */
  reloadResults: () => Promise<void>;
  /**
   * Scores one entity in place of the default (every rule of the board at the As Of date). A deal's
   * tab rescores its pre-trade check instead.
   */
  recalculate?: (row: TestRow) => Promise<string>;
  /** Said after a limit is saved, in place of the default. */
  savedNote?: (row: TestRow) => string;
}) {
  const { board, asOfDate, knowledgeDate, reloadBoard, reloadResults, recalculate: rescore, savedNote } = input;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const run = useCallback(async (work: () => Promise<string | void>, failed: string) => {
    setBusy(true);
    setNotice('');
    try {
      const said = await work();
      if (said) setNotice(said);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : failed);
    } finally {
      setBusy(false);
    }
  }, []);

  /** A limit edited in the Results grid: the entity's own limit for the rule. */
  const saveTarget = useCallback((row: TestRow, change: TargetChange) => run(async () => {
    await upsert({
      id: row.targetId ?? undefined,
      ruleId: row.ruleId,
      entityId: row.entityId,
      applies: change.applies ?? true,
      limitDirection: change.direction ?? row.direction,
      softLimitValue: 'soft' in change ? change.soft : row.soft,
      hardLimitValue: 'hard' in change ? change.hard : row.hard,
    });
    await reloadBoard();
    return savedNote ? savedNote(row) : `Saved. Recalculate ${row.entityName} in the test's working to score it against the new limit.`;
  }, 'Save failed'), [run, reloadBoard, savedNote]);

  /** A limit for one group, or for groups by rank, of a grouped rule on one entity. */
  const saveGroupLimit = useCallback((row: TestRow, limit: GroupLimitInput) => run(async () => {
    await upsert({ ...limit, ruleId: row.ruleId, entityId: row.entityId, applies: true });
    await reloadBoard();
    return savedNote ? savedNote(row) : `Saved. Recalculate ${row.entityName} to score it against the new limit.`;
  }, 'Save failed'), [run, reloadBoard, savedNote]);

  const removeTarget = useCallback((id: string) => run(async () => {
    const result = await graphqlMutation<{ deleteComplianceThreshold: { errors: Array<{ message: string }> } }, any>(
      DELETE_COMPLIANCE_THRESHOLD_MUTATION,
      { id },
    );
    if (result.error) throw new Error(result.error.message);
    const errors = result.data?.deleteComplianceThreshold?.errors || [];
    if (errors.length) throw new Error(errors.map((item) => item.message).join(', '));
    await reloadBoard();
  }, 'Delete failed'), [run, reloadBoard]);

  /** Scores every rule of the type for one entity, at the As Of date. */
  const recalculate = useCallback((row: TestRow) => run(async () => {
    if (rescore) return rescore(row);
    if (!board) return;
    for (const rule of board.rules) {
      const result = await graphqlMutation<{ evaluateComplianceRule: { errors: Array<{ message: string }> } }, any>(
        EVALUATE_COMPLIANCE_RULE_MUTATION,
        { input: { ruleCode: rule.ruleCode, asOfDate, knowledgeDate: knowledgeDate || undefined, entityId: row.entityId } },
      );
      if (result.error) throw new Error(`${rule.ruleName}: ${result.error.message}`);
      const errors = result.data?.evaluateComplianceRule?.errors || [];
      if (errors.length) throw new Error(`${rule.ruleName}: ${errors.map((item) => item.message).join(', ')}`);
    }
    await Promise.all([reloadResults(), reloadBoard()]);
    return `Recalculated ${row.entityName} as of ${asOfDate}. Positions of entities below it count when the rule includes them.`;
  }, 'Recalculation failed'), [run, rescore, board, asOfDate, knowledgeDate, reloadResults, reloadBoard]);

  return { busy, setBusy, notice, setNotice, saveTarget, saveGroupLimit, removeTarget, recalculate };
}
