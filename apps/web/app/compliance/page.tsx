'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  graphqlQuery,
  graphqlMutation,
  COMPLIANCE_RESULTS_QUERY,
  COMPLIANCE_RULE_BOOK_QUERY,
  COMPLIANCE_TARGET_BOARD_QUERY,
  CREATE_COMPLIANCE_RULE_MUTATION,
  CREATE_COMPLIANCE_RULE_VERSION_MUTATION,
  UPSERT_COMPLIANCE_THRESHOLD_MUTATION,
  DELETE_COMPLIANCE_THRESHOLD_MUTATION,
  EVALUATE_COMPLIANCE_RULE_MUTATION,
  ENQUEUE_COMPLIANCE_RUN_MUTATION,
} from '@/lib/graphql';
import { ComplianceTests } from '@/components/compliance/ComplianceTests';
import type { GroupLimitInput } from '@/components/compliance/ComplianceGroupLimits';
import { CATEGORY_LABEL } from '@/lib/compliance-dashboard';
import {
  complianceAssist,
  complianceTabs,
  unitWord,
  type ComplianceResults,
  type ComplianceTabKey,
  type RuleBookRow,
  type TargetBoard,
  type TestRow,
} from '@tapestrai/graphql/src/lib/compliance-tabs';
import { useTemporalStore } from '@/lib/store';
import { usePublishAssist, usePublishTabs } from '@/lib/view-context';
import { ComplianceRuleForm, ComplianceRuleFormData, buildComplianceVersionInput } from '@/components/forms/ComplianceRuleForm';
import { AppGrid, type ColDef } from '@/components/grid/AppGrid';
import { COMPLIANCE_READ_ONLY_NOTE, useCanEditCompliance } from '@/lib/compliance-access';

const TABS: ComplianceTabKey[] = ['results', 'rules'];

/** The entity type and the open tab are kept in the URL. Older links to Tests or Targets open Results. */
function readUrl() {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab');
  return {
    tab: (TABS.includes(tab as ComplianceTabKey) ? tab : 'results') as ComplianceTabKey,
    type: params.get('type'),
  };
}

function writeUrl(next: { tab: ComplianceTabKey; type: string | null }) {
  const params = new URLSearchParams(window.location.search);
  const set = (key: string, value: string | null) => (value ? params.set(key, value) : params.delete(key));
  set('type', next.type);
  set('tab', next.tab === 'results' ? null : next.tab);
  params.delete('entity');
  const query = params.toString();
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
}

/** How long ago an ISO instant was, in words ("2 minutes ago"). */
function relativeAge(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return 'earlier';
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export default function CompliancePage() {
  const router = useRouter();
  const canEdit = useCanEditCompliance();
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const [tab, setTab] = useState<ComplianceTabKey>('results');
  const [typeCode, setTypeCode] = useState<string | null>(null);
  const [urlRead, setUrlRead] = useState(false);

  // The type's entities, rules and targets.
  const [board, setBoard] = useState<TargetBoard | null>(null);
  const [boardLoading, setBoardLoading] = useState(true);
  const [boardError, setBoardError] = useState<string | null>(null);

  // The type's results at the user's dates.
  const [results, setResults] = useState<ComplianceResults | null>(null);
  const [resultsLoading, setResultsLoading] = useState(true);
  const [resultsError, setResultsError] = useState<string | null>(null);

  // Rules
  const [rules, setRules] = useState<RuleBookRow[]>([]);
  const [rulesLoading, setRulesLoading] = useState(true);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Limits saved from the Results grid
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  // Clears the results poll when the page unmounts.
  const pollTimer = useRef<number | null>(null);
  useEffect(() => () => { if (pollTimer.current != null) window.clearInterval(pollTimer.current); }, []);

  useEffect(() => {
    const url = readUrl();
    setTab(url.tab);
    setTypeCode(url.type);
    setUrlRead(true);
  }, []);

  useEffect(() => {
    if (urlRead) writeUrl({ tab, type: typeCode });
  }, [urlRead, tab, typeCode]);

  const loadBoard = useCallback(async (type: string | null) => {
    setBoardLoading(true);
    setBoardError(null);
    try {
      const result = await graphqlQuery<{ complianceTargetBoard: TargetBoard }, { domainCode: string | null }>(
        COMPLIANCE_TARGET_BOARD_QUERY,
        { domainCode: type },
        'network-only',
      );
      const next = result.data?.complianceTargetBoard;
      if (result.error || !next) throw new Error(result.error?.message || 'The tests could not be loaded.');
      setBoard(next);
      if (!next.domainCode) {
        // No type chosen, or one with no active rule: open the type with the most targets.
        setTypeCode(next.types[0]?.domainCode || null);
      }
    } catch (err) {
      setBoardError(err instanceof Error ? err.message : 'The tests could not be loaded.');
    } finally {
      setBoardLoading(false);
    }
  }, []);

  useEffect(() => {
    if (urlRead) loadBoard(typeCode);
  }, [urlRead, typeCode, loadBoard]);

  const loadResults = useCallback(async () => {
    if (!typeCode) return;
    setResultsLoading(true);
    setResultsError(null);
    try {
      const result = await graphqlQuery<{ complianceDashboard: ComplianceResults }, { asOfDate: string | null; knowledgeDate: string | null; domainCode: string }>(
        COMPLIANCE_RESULTS_QUERY,
        { asOfDate: asOfDate || null, knowledgeDate: knowledgeDate || null, domainCode: typeCode },
        'network-only',
      );
      const next = result.data?.complianceDashboard;
      if (result.error || !next) throw new Error(result.error?.message || 'The compliance results could not be loaded.');
      setResults(next);
    } catch (err) {
      setResultsError(err instanceof Error ? err.message : 'The compliance results could not be loaded.');
      setResults(null);
    } finally {
      setResultsLoading(false);
    }
  }, [typeCode, asOfDate, knowledgeDate]);

  useEffect(() => { loadResults(); }, [loadResults]);

  const fetchRules = async () => {
    setRulesLoading(true);
    setRulesError(null);
    try {
      const result = await graphqlQuery<{ complianceRules: RuleBookRow[] }, {}>(COMPLIANCE_RULE_BOOK_QUERY, {}, 'network-only');
      if (result.error || !result.data?.complianceRules) {
        setRulesError(result.error?.message || 'The rule book could not be loaded.');
        setRules([]);
        return;
      }
      setRules(result.data.complianceRules);
    } catch (error) {
      setRulesError(error instanceof Error ? error.message : 'The rule book could not be loaded.');
      setRules([]);
    } finally {
      setRulesLoading(false);
    }
  };

  useEffect(() => { fetchRules(); }, []);

  // The board and results shown are the chosen type's; a switch shows nothing stale.
  const typeBoard = board && board.domainCode === typeCode ? board : null;
  const typeRules = useMemo(() => rules.filter((rule) => rule.anchorDomainCode === typeCode), [rules, typeCode]);

  const tabs = complianceTabs({
    results,
    rules: rulesLoading ? null : rules,
    board: typeBoard,
  });
  usePublishTabs(tabs);
  // The assistant's opening line and suggested questions, from the Results tab's own figures.
  usePublishAssist(complianceAssist(tabs.results.data as Parameters<typeof complianceAssist>[0]));

  const ruleColumns = useMemo<ColDef<RuleBookRow>[]>(() => [
    {
      colId: 'category',
      headerName: 'Category',
      rowGroup: true,
      hide: true,
      sort: 'asc',
      valueGetter: (params) => (params.data ? CATEGORY_LABEL[params.data.ruleCategory] || params.data.ruleCategory : ''),
    },
    {
      colId: 'ruleName',
      headerName: 'Rule',
      minWidth: 260,
      flex: 2,
      sort: 'asc',
      valueGetter: (params) => params.data?.ruleName || '',
      comparator: (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }),
      cellRenderer: (params: { data?: RuleBookRow }) => (
        params.data ? (
          <Link href={`/compliance/${encodeURIComponent(params.data.ruleCode)}`} style={{ fontWeight: 600 }}>
            {params.data.ruleName}
          </Link>
        ) : null
      ),
    },
    { colId: 'ruleCode', headerName: 'Code', minWidth: 170, flex: 1, cellClass: 'mono', valueGetter: (params) => params.data?.ruleCode || '' },
    { colId: 'appliesTo', headerName: 'Applies to', minWidth: 150, flex: 1, valueGetter: (params) => (params.data ? (params.data.appliesToAll ? 'All entities' : 'Specific entities') : '') },
    { colId: 'unit', headerName: 'Result', minWidth: 120, flex: 1, valueGetter: (params) => (params.data?.currentVersion ? unitWord(params.data.currentVersion.resultUnit) : 'No version') },
    {
      colId: 'status',
      headerName: 'Status',
      minWidth: 120,
      valueGetter: (params) => (params.data ? (params.data.isActive ? 'Active' : 'Disabled') : ''),
      cellRenderer: (params: { data?: RuleBookRow }) => (
        params.data ? <span className={`da-st ${params.data.isActive ? 'ok' : 'na'}`}>{params.data.isActive ? 'Active' : 'Disabled'}</span> : null
      ),
    },
  ], []);

  const upsert = async (input: Record<string, unknown>) => {
    const result = await graphqlMutation<{ upsertComplianceThreshold: { errors: Array<{ message: string }> } }, any>(
      UPSERT_COMPLIANCE_THRESHOLD_MUTATION,
      { input },
    );
    if (result.error) throw new Error(result.error.message);
    const errors = result.data?.upsertComplianceThreshold?.errors || [];
    if (errors.length) throw new Error(errors.map((item) => item.message).join(', '));
  };

  /** A limit edited in the Results grid: the entity's own limit for the rule. */
  const saveTestTarget = useCallback(async (row: TestRow, change: { soft?: number | null; hard?: number | null; applies?: boolean; direction?: 'MAX' | 'MIN' }) => {
    setBusy(true);
    setNotice('');
    try {
      await upsert({
        id: row.targetId ?? undefined,
        ruleId: row.ruleId,
        entityId: row.entityId,
        applies: change.applies ?? true,
        limitDirection: change.direction ?? row.direction,
        softLimitValue: 'soft' in change ? change.soft : row.soft,
        hardLimitValue: 'hard' in change ? change.hard : row.hard,
      });
      await loadBoard(typeCode);
      setNotice(`Saved. Recalculate ${row.entityName} in the test's working to score it against the new limit.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }, [loadBoard, typeCode]);

  /** A limit for one group, or for groups by rank, of a grouped rule on one entity. */
  const saveGroupLimit = useCallback(async (row: TestRow, input: GroupLimitInput) => {
    setBusy(true);
    setNotice('');
    try {
      await upsert({ ...input, ruleId: row.ruleId, entityId: row.entityId, applies: true });
      await loadBoard(typeCode);
      setNotice(`Saved. Recalculate ${row.entityName} to score it against the new limit.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }, [loadBoard, typeCode]);

  const removeTarget = async (id: string) => {
    setBusy(true);
    setNotice('');
    try {
      const result = await graphqlMutation<{ deleteComplianceThreshold: { errors: Array<{ message: string }> } }, any>(
        DELETE_COMPLIANCE_THRESHOLD_MUTATION,
        { id },
      );
      if (result.error) throw new Error(result.error.message);
      const errors = result.data?.deleteComplianceThreshold?.errors || [];
      if (errors.length) throw new Error(errors.map((item) => item.message).join(', '));
      await loadBoard(typeCode);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(false);
    }
  };

  /** Scores every rule of the type for one entity, at the As Of date. */
  const recalculate = useCallback(async (row: TestRow) => {
    if (!typeBoard) return;
    setBusy(true);
    setNotice('');
    try {
      for (const rule of typeBoard.rules) {
        const result = await graphqlMutation<{ evaluateComplianceRule: { errors: Array<{ message: string }> } }, any>(
          EVALUATE_COMPLIANCE_RULE_MUTATION,
          { input: { ruleCode: rule.ruleCode, asOfDate, knowledgeDate: knowledgeDate || undefined, entityId: row.entityId } },
        );
        if (result.error) throw new Error(`${rule.ruleName}: ${result.error.message}`);
        const errors = result.data?.evaluateComplianceRule?.errors || [];
        if (errors.length) throw new Error(`${rule.ruleName}: ${errors.map((item) => item.message).join(', ')}`);
      }
      await Promise.all([loadResults(), loadBoard(typeCode)]);
      setNotice(`Recalculated ${row.entityName} as of ${asOfDate}. Positions of entities below it count when the rule includes them.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Recalculation failed');
    } finally {
      setBusy(false);
    }
  }, [typeBoard, asOfDate, knowledgeDate, loadResults, loadBoard, typeCode]);

  /** Queues one compliance.evaluate run for the type's rules at the prevailing As Of and Known dates. */
  const runAll = useCallback(async () => {
    if (!typeBoard || !typeBoard.rules.length) return;
    setBusy(true);
    setNotice('');
    try {
      const result = await graphqlMutation<{ enqueueComplianceRun: { runId: string | null; errors: Array<{ message: string }> } }, any>(
        ENQUEUE_COMPLIANCE_RUN_MUTATION,
        { input: { ruleCodes: typeBoard.rules.map((rule) => rule.ruleCode), asOfDate, knowledgeDate: knowledgeDate || undefined, targets: [{ domainCode: typeBoard.domainCode }] } },
      );
      if (result.error) throw new Error(result.error.message);
      const errors = result.data?.enqueueComplianceRun?.errors || [];
      if (errors.length) throw new Error(errors.map((item) => item.message).join(', '));
      setNotice(`Queued a run as of ${asOfDate}. The results refresh when it finishes.`);
      // Reload every few seconds so the figures catch up when the worker's run lands, then stop.
      if (pollTimer.current != null) window.clearInterval(pollTimer.current);
      let ticks = 0;
      pollTimer.current = window.setInterval(() => {
        ticks += 1;
        loadResults();
        if (ticks >= 30) {
          window.clearInterval(pollTimer.current!);
          pollTimer.current = null;
        }
      }, 6000);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Run failed to queue');
    } finally {
      setBusy(false);
    }
  }, [typeBoard, asOfDate, knowledgeDate, loadResults]);

  // When the latest run was scored, from the newest result's system time.
  const scoredAt = useMemo(() => {
    const times = (results?.results ?? [])
      .map((row) => row.evaluatedAt)
      .filter((value): value is string => typeof value === 'string' && value.length > 0);
    if (!times.length) return null;
    return times.reduce((latest, value) => (value > latest ? value : latest), times[0]);
  }, [results]);

  // A field one of the rules reads was written after its run: the figures may be out of date.
  const anyStale = useMemo(() => (results?.results ?? []).some((row) => row.stale === true), [results]);

  const handleCreate = async (data: ComplianceRuleFormData) => {
    setSubmitting(true);
    try {
      const ruleResult = await graphqlMutation<{ createComplianceRule: { rule: { id: string } | null; errors: any[] } }, any>(
        CREATE_COMPLIANCE_RULE_MUTATION,
        {
          input: {
            ruleCode: data.ruleCode,
            ruleName: data.ruleName,
            ruleCategory: data.ruleCategory,
            anchorDomainCode: data.anchorDomainCode,
            appliesToAll: data.appliesToAll,
            description: data.description || undefined,
          },
        }
      );

      const ruleErrors = ruleResult.data?.createComplianceRule?.errors || [];
      const ruleId = ruleResult.data?.createComplianceRule?.rule?.id;
      if (!ruleId || ruleErrors.length > 0) {
        alert(`Failed to create rule: ${ruleErrors.map((e: any) => e.message).join(', ') || 'Unknown error'}`);
        return;
      }

      const versionResult = await graphqlMutation<{ createComplianceRuleVersion: { version: any; errors: any[] } }, any>(
        CREATE_COMPLIANCE_RULE_VERSION_MUTATION,
        { input: buildComplianceVersionInput(ruleId, data) }
      );

      const versionErrors = versionResult.data?.createComplianceRuleVersion?.errors || [];
      if (versionErrors.length > 0) {
        alert(`Rule created, but version failed: ${versionErrors.map((e: any) => e.message).join(', ')}`);
      }

      setShowCreateForm(false);
      await fetchRules();
      router.push(`/compliance/${data.ruleCode}`);
    } catch (error: any) {
      console.error('Error creating compliance rule:', error);
      alert(`Error: ${error.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  const types = board?.types || [];

  return (
    <div className="view-fade da">
      <div className="cp-head">
        <h1>Compliance</h1>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <span className="cp-scored" title={scoredAt ?? undefined}>
            {scoredAt ? <>Scored {relativeAge(scoredAt)}{anyStale && <span className="cp-stale"> · Stale</span>}</> : 'Not scored yet'}
          </span>
          <button
            type="button"
            className="btn"
            onClick={runAll}
            disabled={busy || !typeBoard || !typeBoard.rules.length}
            title="Re-score every rule of this type at the As Of and Known dates at the top"
          >
            {busy ? 'Running…' : 'Run'}
          </button>
          <div className="cp-seg" role="group" aria-label="Entity type">
          {types.map((type) => (
            <button
              key={type.domainCode}
              type="button"
              className={type.domainCode === typeCode ? 'on' : ''}
              aria-pressed={type.domainCode === typeCode}
              onClick={() => { if (type.domainCode !== typeCode) { setTypeCode(type.domainCode); setResults(null); } }}
            >
              {type.domainName}<span>{type.ruleCount}</span>
            </button>
          ))}
          </div>
        </div>
      </div>

      <div className="da-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'results'} className={tab === 'results' ? 'on' : ''} onClick={() => setTab('results')}>Results</button>
        <button type="button" role="tab" aria-selected={tab === 'rules'} className={tab === 'rules' ? 'on' : ''} onClick={() => setTab('rules')}>Rules</button>
      </div>

      {tab === 'results' && (
        <ComplianceTests
          board={typeBoard}
          results={results?.results ?? null}
          loading={boardLoading || resultsLoading}
          error={boardError || resultsError}
          busy={busy}
          notice={notice}
          onSaveTarget={saveTestTarget}
          onSaveGroupLimit={saveGroupLimit}
          onDeleteLimit={removeTarget}
          onRecalculate={recalculate}
        />
      )}

      {tab === 'rules' && (showCreateForm ? (
        <section className="da-sec">
          <div className="da-sechead">
            <h2>New rule</h2>
            <p>The rule is saved with its first version, then opened for review.</p>
          </div>
          <ComplianceRuleForm
            onSubmit={handleCreate}
            onCancel={() => setShowCreateForm(false)}
            submitting={submitting}
          />
        </section>
      ) : (
        <section className="da-sec">
          <div className="da-sechead">
            <div>
              <h2>Rules</h2>
              <p>The rules anchored on this entity type. Select a rule name to open and edit it. Use the column filters to search.</p>
            </div>
            <div className="page-actions">
              {canEdit ? (
                <button type="button" className="btn btn-primary" onClick={() => setShowCreateForm(true)}>New rule</button>
              ) : canEdit === false ? <span className="da-note">{COMPLIANCE_READ_ONLY_NOTE}</span> : null}
            </div>
          </div>

          {rulesError && <p className="da-note" style={{ color: 'var(--red)' }}>{rulesError}</p>}
          <AppGrid
            className="cp-rules-grid"
            rows={typeRules}
            columns={ruleColumns}
            getRowId={(row) => row.id}
            loading={rulesLoading}
            autoHeight
            groupDefaultExpanded={-1}
            groupDisplayType="groupRows"
            rowGroupPanelShow="never"
            emptyMessage="No compliance rule is anchored on this entity type."
          />
        </section>
      ))}
    </div>
  );
}
