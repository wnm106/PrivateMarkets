'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { graphqlMutation } from '@/lib/graphql';
import { dealCheckResults, resultsForAssignedRules, resultsForFund, splitByDeal } from '@/lib/deal-compliance-view';
import { usePublishTab } from '@/lib/view-context';
import { useTemporalStore } from '@/lib/store';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';

/** What the Compliance tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const COMPLIANCE_TAB = {
  label: 'Compliance',
  purpose: 'How this deal scores against each compliance rule, pro forma, for the fund selected in the tab, and what the last Hypo run did to each fund\'s rules.',
};

export interface ComplianceFundRef {
  fundId: string;
  fundName: string;
  parentFundId?: string | null;
  level: string;
}

export interface FundRule {
  id: string;
  ruleCode: string;
  ruleName: string;
  ruleCategory: string;
  resultUnit?: string | null;
  limitDirection?: string | null;
  groupByAttributeCode?: string | null;
  groupLabel?: string | null;
}

export interface FundResult {
  id: string;
  ruleId: string;
  anchorEntityId: string;
  groupByValue?: string | null;
  numeratorValue?: number | null;
  denominatorValue?: number | null;
  computedValue?: number | null;
  limitDirection?: string | null;
  softLimitValue?: number | null;
  hardLimitValue?: number | null;
  status: string;
  rankPosition?: number | null;
  contributingCount?: number | null;
}

interface Board {
  rules: FundRule[];
  results: FundResult[];
  /** Results that count one of this deal's positions. */
  dealResultIds?: string[];
}

type Bucket = 'all' | 'over' | 'near' | 'within' | 'na';
type SortKey = 'utilisation' | 'name' | 'status';

export const CATEGORY: Record<string, string> = {
  CONCENTRATION: 'Concentration',
  EXPOSURE: 'Exposure',
  DIVERSIFICATION: 'Diversification',
  ELIGIBILITY: 'Eligibility',
  LEVERAGE: 'Credit and leverage',
  LIQUIDITY: 'Liquidity',
  FORTY_ACT: '40 Act',
  COVERAGE: 'Coverage',
  COLLATERAL_QUALITY: 'Collateral quality',
  OTHER: 'Other',
};

const STATUS_RANK: Record<string, number> = {
  HARD_BREACH: 0,
  SOFT_BREACH: 1,
  ERROR: 2,
  NO_DATA: 3,
  PASS: 4,
};

export function reading(result: FundResult, direction?: string | null): { bucket: Exclude<Bucket, 'all'>; tone: string; label: string } {
  if (result.status === 'NO_DATA' || result.status === 'ERROR' || result.computedValue == null) {
    return { bucket: 'na', tone: 'na', label: result.status === 'ERROR' ? 'Error' : 'Not applicable' };
  }
  // The rule's own status wins over the ratio: a soft limit or a MIN rule can breach below 100%.
  if (result.status === 'HARD_BREACH') return { bucket: 'over', tone: 'breach', label: 'Over limit' };
  if (result.status === 'SOFT_BREACH') return { bucket: 'near', tone: 'near', label: 'Over soft limit' };
  const ratio = utilisation(result, direction);
  if (ratio == null) return { bucket: 'within', tone: 'ok', label: 'Within limit' };
  if (ratio > 1.005) return { bucket: 'over', tone: 'breach', label: 'Over limit' };
  if (ratio >= 0.995) return { bucket: 'over', tone: 'breach', label: 'At limit' };
  if (ratio >= 0.85) return { bucket: 'near', tone: 'near', label: 'Near limit' };
  return { bucket: 'within', tone: 'ok', label: 'Within limit' };
}

export function formatMeasure(value: number | null | undefined, unit?: string | null): string {
  if (value == null || Number.isNaN(value)) return '—';
  if (unit === 'PERCENTAGE') return `${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
  if (unit === 'CURRENCY') {
    if (Math.abs(value) >= 1_000_000) {
      const millionsValue = value / 1_000_000;
      return `$${millionsValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
    }
    return value.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  }
  if (unit === 'COUNT') return value.toLocaleString('en-US', { maximumFractionDigits: 0 });
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatRaw(value: number): string {
  if (Math.abs(value) >= 1_000_000) {
    const millionsValue = value / 1_000_000;
    return `$${millionsValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
  }
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function utilisation(result: FundResult, direction?: string | null): number | null {
  const limit = result.hardLimitValue ?? result.softLimitValue;
  if (result.computedValue == null || limit == null || limit === 0) return null;
  const way = result.limitDirection || direction;
  if (way === 'MIN') {
    if (result.computedValue <= 0) return 1;
    return limit / result.computedValue;
  }
  return result.computedValue / limit;
}

function detailSections(rule: FundRule, result: FundResult): Array<{ label: string; value: string }> {
  const direction = result.limitDirection || rule.limitDirection;
  const sections: Array<{ label: string; value: string }> = [];
  if (result.groupByValue) {
    sections.push({
      label: rule.groupLabel || 'Group',
      value: result.groupByValue,
    });
  }
  if (result.rankPosition != null) sections.push({ label: 'Rank', value: String(result.rankPosition) });
  if (result.contributingCount != null) {
    sections.push({ label: 'Positions', value: result.contributingCount.toLocaleString('en-US') });
  }
  sections.push({ label: 'Pro-forma', value: formatMeasure(result.computedValue, rule.resultUnit) });
  if (result.hardLimitValue != null) {
    sections.push({
      label: direction === 'MIN' ? 'Floor' : 'Limit',
      value: formatMeasure(result.hardLimitValue, rule.resultUnit),
    });
  }
  if (result.softLimitValue != null) {
    sections.push({ label: 'Soft limit', value: formatMeasure(result.softLimitValue, rule.resultUnit) });
  }
  if (result.numeratorValue != null) sections.push({ label: 'Numerator', value: formatRaw(result.numeratorValue) });
  if (result.denominatorValue != null) sections.push({ label: 'Denominator', value: formatRaw(result.denominatorValue) });
  return sections;
}

function explain(rule: FundRule, result: FundResult): string {
  const direction = result.limitDirection || rule.limitDirection;
  const groupName = result.groupByValue
    ? `${rule.groupLabel || 'Group'} ${result.groupByValue}. `
    : '';
  const rank = result.rankPosition != null ? `Rank ${result.rankPosition}. ` : '';
  const count = result.contributingCount != null
    ? `${result.contributingCount} position${result.contributingCount === 1 ? '' : 's'}. `
    : '';
  const value = formatMeasure(result.computedValue, rule.resultUnit);
  const hard = formatMeasure(result.hardLimitValue, rule.resultUnit);
  const bound = direction === 'MIN' ? 'floor of' : 'limit of';
  const parts = result.numeratorValue != null && result.denominatorValue != null
    ? ` Numerator ${formatRaw(result.numeratorValue)}, denominator ${formatRaw(result.denominatorValue)}.`
    : '';
  return `${groupName}${rank}${count}Pro-forma ${value} against a ${bound} ${hard}.${parts}`;
}

interface Tally {
  total: number;
  over: number;
  near: number;
  within: number;
  na: number;
}

function PortfolioNode({ fund, childrenOf, depth, selectedId, collapsed, countsFor, onToggle, onSelect }: {
  fund: ComplianceFundRef;
  childrenOf: Map<string, ComplianceFundRef[]>;
  depth: number;
  selectedId: string | null;
  collapsed: Set<string>;
  countsFor: (id: string) => Tally;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const children = childrenOf.get(fund.fundId) || [];
  const open = !collapsed.has(fund.fundId);
  const atLimit = countsFor(fund.fundId).over > 0;
  const label = depth > 0 ? fund.fundName.replace(/^[^:]+:\s*/, '') : fund.fundName;
  return (
    <div className="dc-branch" role="treeitem" aria-expanded={children.length ? open : undefined} aria-selected={selectedId === fund.fundId}>
      <div className={`dc-row${selectedId === fund.fundId ? ' on' : ''}`}>
        {children.length ? (
          <button type="button" className="dc-twist" aria-label={open ? `Collapse ${label}` : `Expand ${label}`} aria-expanded={open} onClick={() => onToggle(fund.fundId)}>{open ? '▾' : '▸'}</button>
        ) : (
          <span className="dc-twist" aria-hidden="true" />
        )}
        <button type="button" className="dc-node" aria-pressed={selectedId === fund.fundId} onClick={() => onSelect(fund.fundId)}>
          <b>{label}</b>
          {atLimit && <span className="dc-limit"><i className="dc-sq breach" /> At limit</span>}
        </button>
      </div>
      {children.length > 0 && open && (
        <div className="dc-kids" role="group" style={{ marginLeft: 14 + depth * 4 }}>
          {children.map((child) => (
            <PortfolioNode
              key={child.fundId}
              fund={child}
              childrenOf={childrenOf}
              depth={depth + 1}
              selectedId={selectedId}
              collapsed={collapsed}
              countsFor={countsFor}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function tally(results: FundResult[], directionFor: (result: FundResult) => string | null | undefined): Tally {
  const counts: Tally = { total: results.length, over: 0, near: 0, within: 0, na: 0 };
  for (const result of results) counts[reading(result, directionFor(result)).bucket] += 1;
  return counts;
}

const SCORE = `
  mutation ScoreDealCompliance($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime, $holds: [AllocationHoldInput!], $adjustments: [AllocationAdjustmentInput!]) {
    scoreDealCompliance(dealId: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, holds: $holds, adjustments: $adjustments) {
      rules { id ruleCode ruleName ruleCategory resultUnit limitDirection groupByAttributeCode groupLabel }
      results { id ruleId anchorEntityId groupByValue numeratorValue denominatorValue computedValue limitDirection softLimitValue hardLimitValue status rankPosition contributingCount }
      dealResultIds
      errors { message }
    }
  }
`;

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
        setBoard({ rules: scored.rules, results: scored.results, dealResultIds: scored.dealResultIds || [] });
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

function childrenOfFunds(funds: Array<{ fundId: string; parentFundId?: string | null }>) {
  const ids = new Set(funds.map((fund) => fund.fundId));
  const children = new Map<string, Array<{ fundId: string }>>();
  for (const fund of funds) {
    if (!fund.parentFundId || !ids.has(fund.parentFundId)) continue;
    const list = children.get(fund.parentFundId) || [];
    list.push({ fundId: fund.fundId });
    children.set(fund.parentFundId, list);
  }
  return children;
}

/**
 * A result already outside its limit: a hard or soft breach, or over the
 * limit. A result exactly at its limit passes (a minimum of 1 met by 1).
 */
function outsideLimit(result: FundResult, direction?: string | null): boolean {
  if (result.status === 'HARD_BREACH' || result.status === 'SOFT_BREACH') return true;
  return reading(result, direction).label === 'Over limit';
}

const TONE_ORDER: Record<string, number> = { breach: 0, near: 2, ok: 3, na: 4 };

/** The key a capacity reading and a pro forma result share: fund, rule and group. */
export function resultKey(fundId: string, ruleCode: string, group: string | null | undefined): string {
  const value = group && group !== '__ALL__' && group !== '__UNASSIGNED__' ? group : '';
  return `${fundId}|${ruleCode}|${value}`;
}

export interface ProFormaSplit {
  moved: FundResult[];
  outside: FundResult[];
  otherWithin: number;
  /** False when the deal places nothing the rules count on this fund. */
  dealOnFund: boolean;
}

/**
 * One fund's pro forma, as the side panel and the capital tab show it: the
 * rules this deal moves (a result counts a deal position), then the fund's
 * other rules that are already outside their limit. Rules the deal does not
 * move and that are within their limit are only counted.
 */
export function proFormaForFund(
  fundId: string,
  funds: Array<{ fundId: string; parentFundId?: string | null }>,
  board: Board | null,
): ProFormaSplit {
  const rules = new Map((board?.rules || []).map((rule) => [rule.id, rule]));
  const byFund = new Map<string, FundResult[]>();
  for (const result of board?.results || []) {
    const list = byFund.get(result.anchorEntityId) || [];
    list.push(result);
    byFund.set(result.anchorEntityId, list);
  }
  const direction = (result: FundResult) => result.limitDirection || rules.get(result.ruleId)?.limitDirection;
  const visible = resultsForAssignedRules(fundId, byFund, childrenOfFunds(funds)).filter((result) => rules.has(result.ruleId));
  // The capacity list's order: status first, then how close the result is to its limit.
  visible.sort((left, right) => (
    (TONE_ORDER[reading(left, direction(left)).tone] ?? 9) - (TONE_ORDER[reading(right, direction(right)).tone] ?? 9)
    || (utilisation(right, direction(right)) ?? -1) - (utilisation(left, direction(left)) ?? -1)
  ));
  const dealIds = new Set(board?.dealResultIds || []);
  const split = splitByDeal(visible, dealIds, (result) => outsideLimit(result, direction(result)));
  return { ...split, dealOnFund: split.moved.length > 0 };
}

/**
 * The pro forma as plain lines, for the tab the assistant reads. Null until
 * scored. `sized` holds the capacity keys already shown with their figure now
 * and with the deal; those moved rules are left out here.
 */
export function proFormaStory(
  fundId: string,
  funds: Array<{ fundId: string; fundName: string; parentFundId?: string | null }>,
  board: Board | null,
  sized: ReadonlySet<string> = new Set(),
) {
  if (!board) return null;
  const rules = new Map(board.rules.map((rule) => [rule.id, rule]));
  const split = proFormaForFund(fundId, funds, board);
  const line = (result: FundResult) => {
    const rule = rules.get(result.ruleId);
    return {
      rule: rule?.ruleName || result.ruleId,
      group: result.groupByValue || null,
      heldBy: result.anchorEntityId === fundId ? null : funds.find((fund) => fund.fundId === result.anchorEntityId)?.fundName || null,
      withDeal: formatMeasure(result.computedValue, rule?.resultUnit),
      limit: formatMeasure(result.hardLimitValue ?? result.softLimitValue, rule?.resultUnit),
      status: reading(result, result.limitDirection || rule?.limitDirection).label,
    };
  };
  return {
    movedNotSized: split.moved
      .filter((result) => !sized.has(resultKey(result.anchorEntityId, rules.get(result.ruleId)?.ruleCode || '', result.groupByValue)))
      .map(line),
    alreadyOutsideLimit: split.outside.map(line),
    otherRulesWithinLimit: split.otherWithin,
  };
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

export function DealCompliance({ dealId, asOfDate, holds, adjustments, funds, score, hypoRun = null, hypoHowToRead = '' }: {
  dealId: string;
  asOfDate?: string | null;
  holds: Record<string, number>;
  adjustments: ScoreAdjustment[];
  funds: ComplianceFundRef[];
  score?: DealComplianceScore;
  /** The last Hypo run, as the tab tells the assistant. The Hypo panel draws it under this one. */
  hypoRun?: object | null;
  hypoHowToRead?: string;
}) {
  const own = useDealComplianceScore({ dealId, asOfDate, holds, adjustments, enabled: !score });
  const board = score?.board ?? own.board;
  const loading = score?.loading ?? own.loading;
  const error = score?.error ?? own.error;
  const edited = Boolean(score?.edited);
  const [selectedId, setSelectedId] = useState<string | null>(funds.find((fund) => fund.level === 'PORTFOLIO')?.fundId || funds[0]?.fundId || null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('ALL');
  const [sort, setSort] = useState<SortKey>('utilisation');
  const [bucket, setBucket] = useState<Bucket>('all');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const branches = useMemo(() => {
    const ids = new Set(funds.map((fund) => fund.fundId));
    const children = new Map<string, ComplianceFundRef[]>();
    const roots: ComplianceFundRef[] = [];
    for (const fund of funds) {
      if (fund.parentFundId && ids.has(fund.parentFundId)) {
        const list = children.get(fund.parentFundId) || [];
        list.push(fund);
        children.set(fund.parentFundId, list);
      } else {
        roots.push(fund);
      }
    }
    return { roots, children };
  }, [funds]);

  const fundIds = useMemo(() => new Set(funds.map((fund) => fund.fundId)), [funds]);
  const rules = useMemo(() => new Map((board?.rules || []).map((rule) => [rule.id, rule])), [board]);
  const byFund = useMemo(() => {
    const grouped = new Map<string, FundResult[]>();
    for (const result of board?.results || []) {
      if (!fundIds.has(result.anchorEntityId)) continue;
      const list = grouped.get(result.anchorEntityId) || [];
      list.push(result);
      grouped.set(result.anchorEntityId, list);
    }
    return grouped;
  }, [board, fundIds]);

  const dealResults = useMemo(
    () => dealCheckResults(funds, byFund, branches.children),
    [funds, byFund, branches.children],
  );
  const directionFor = (result: FundResult) => result.limitDirection || rules.get(result.ruleId)?.limitDirection;
  const dealTally = tally(dealResults, directionFor);
  const selected = funds.find((fund) => fund.fundId === selectedId) || funds[0] || null;
  const selectedResults = selected ? resultsForFund(selected.fundId, byFund, branches.children) : [];
  const selectedTally = tally(selectedResults, directionFor);

  const categories = useMemo(() => {
    const codes = new Set<string>();
    for (const result of selectedResults) {
      const rule = rules.get(result.ruleId);
      if (rule) codes.add(rule.ruleCategory);
    }
    return [...codes].sort();
  }, [selectedResults, rules]);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const visible = selectedResults.filter((result) => {
      const rule = rules.get(result.ruleId);
      if (!rule) return false;
      if (bucket !== 'all' && reading(result, rule.limitDirection).bucket !== bucket) return false;
      if (category !== 'ALL' && rule.ruleCategory !== category) return false;
      if (!needle) return true;
      const haystack = `${rule.ruleName} ${rule.ruleCode} ${result.groupByValue || ''} ${CATEGORY[rule.ruleCategory] || rule.ruleCategory}`.toLowerCase();
      return haystack.includes(needle);
    });
    visible.sort((left, right) => {
      const leftRule = rules.get(left.ruleId);
      const rightRule = rules.get(right.ruleId);
      if (sort === 'name') return (leftRule?.ruleName || '').localeCompare(rightRule?.ruleName || '');
      if (sort === 'status') return (STATUS_RANK[left.status] ?? 9) - (STATUS_RANK[right.status] ?? 9);
      const leftUse = utilisation(left, leftRule?.limitDirection);
      const rightUse = utilisation(right, rightRule?.limitDirection);
      return (rightUse ?? -1) - (leftUse ?? -1);
    });
    return visible;
  }, [selectedResults, rules, query, category, bucket, sort]);

  usePublishTab('compliance', {
    ...COMPLIANCE_TAB,
    howToRead: `tally counts the rules across the deal. rules lists the selected fund only. value is the rule's computed pro forma figure and hardLimit its limit. ${hypoHowToRead}`.trim(),
    data: {
      hypoRun,
      tally: dealTally,
      selectedFund: selected?.fundName || null,
      rules: rows.slice(0, 80).map((result) => {
        const rule = rules.get(result.ruleId);
        return {
          fund: selected?.fundName || null,
          rule: rule?.ruleName || result.ruleId,
          category: rule?.ruleCategory || null,
          status: result.status,
          value: result.computedValue ?? null,
          hardLimit: result.hardLimitValue ?? null,
          group: result.groupByValue || null,
        };
      }),
    },
  });

  const countHow = (label: string, value: number, formula: string): Derivation => ({
    title: label,
    value: String(value),
    formula,
    rows: [
      { label: 'Within limit', value: String(dealTally.within) },
      { label: 'Near or at limit', value: String(dealTally.near) },
      { label: 'At or over the limit', value: String(dealTally.over) },
      { label: 'Portfolios scored', value: String(funds.length) },
    ],
  });
  const resultHow = (rule: { ruleName: string; resultUnit?: string | null; limitDirection?: string | null }, result: { computedValue?: number | null; hardLimitValue?: number | null; softLimitValue?: number | null; groupByValue?: string | null }, ratio: number | null, shown: string): Derivation => ({
    title: `${rule.ruleName}${result.groupByValue ? `, ${result.groupByValue}` : ''}`,
    value: shown,
    formula: `The rule scored by the compliance evaluator on ${selected?.fundName || 'the portfolio'}'s book with this allocation in. Utilisation is the pro-forma figure as a share of the limit${rule.limitDirection === 'MIN' ? ', read the other way for a minimum' : ''}.`,
    rows: [
      { label: 'Pro-forma', value: formatMeasure(result.computedValue, rule.resultUnit) },
      { label: 'Limit', value: formatMeasure(result.hardLimitValue ?? result.softLimitValue, rule.resultUnit) },
      ...(result.softLimitValue != null && result.hardLimitValue != null ? [{ label: 'Soft limit', value: formatMeasure(result.softLimitValue, rule.resultUnit) }] : []),
      { label: 'Utilisation', value: ratio == null ? '—' : `${Math.round(ratio * 100)}%` },
    ],
  });

  return (
    <section className="da-sec dc">
      <div className="dc-top">
        <h2>Pre-trade checks</h2>
        <span className="dc-signed">Not signed</span>
      </div>
      {error && <div className="xp-error">{error}</div>}
      {edited && <p className="da-note">{SAVED_SCORE_NOTE}</p>}
      <div className="dc-kpis">
        <div>
          <span>Checks run</span>
          <b>{loading ? '—' : <Derived name="Checks run" how={() => countHow('Checks run', dealTally.total, 'Every rule result scored for this deal, across the portfolios it is allocated to.')}>{dealTally.total}</Derived>}</b>
          <small>{funds.length} portfolio{funds.length === 1 ? '' : 's'}</small>
        </div>
        <div>
          <span>Within limit</span>
          <b>{loading ? '—' : <Derived name="Within limit" how={() => countHow('Within limit', dealTally.within, 'Results that stay inside the limit with this allocation.')}>{dealTally.within}</Derived>}</b>
        </div>
        <div>
          <span>Near or at limit</span>
          <b className={dealTally.near ? 'near' : ''}>{loading ? '—' : <Derived name="Near or at limit" how={() => countHow('Near or at limit', dealTally.near, 'Results past the soft limit, or within reach of the hard limit, with this allocation.')}>{dealTally.near}</Derived>}</b>
          <small>Watch list</small>
        </div>
        <div>
          <span>Breaches</span>
          <b className={dealTally.over ? 'breach' : ''}>{loading ? '—' : <Derived name="Breaches" how={() => countHow('Breaches', dealTally.over, 'Results at or over the hard limit with this allocation.')}>{dealTally.over}</Derived>}</b>
          <small>{dealTally.over ? 'At or over the limit' : 'None'}</small>
        </div>
        <div>
          <span>Exceptions pending</span>
          <b><Derived name="Exceptions pending" how={() => ({ title: 'Exceptions pending', value: '0', formula: 'Waivers waiting for approval. There is no waiver register yet, so there are none.' })}>0</Derived></b>
          <small>No waiver register</small>
        </div>
      </div>

      <div className="dc-layout">
        <div>
          <div className="dc-kicker">Portfolio</div>
          <div className="dc-tree" role="tree" aria-label="Portfolios">
            {branches.roots.map((fund) => (
              <PortfolioNode
                key={fund.fundId}
                fund={fund}
                childrenOf={branches.children}
                depth={0}
                selectedId={selected?.fundId || null}
                collapsed={collapsed}
                countsFor={(id) => tally(resultsForFund(id, byFund, branches.children), directionFor)}
                onToggle={(id) => setCollapsed((current) => {
                  const next = new Set(current);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                })}
                onSelect={(id) => { setSelectedId(id); setBucket('all'); }}
              />
            ))}
          </div>
        </div>

        <div>
          {selected && (
            <>
              <h3 className="dc-title">{selected.fundName}</h3>
              <p className="da-note">
                {`${selectedTally.total} ${selectedTally.total === 1 ? 'check' : 'checks'}: ${selectedTally.within} within limit, ${selectedTally.near} near the limit, ${selectedTally.over} at or over the limit${selectedTally.na ? `, ${selectedTally.na} not applicable` : ''}`}
              </p>
            </>
          )}
          <div className="dc-tools">
            <input type="search" value={query} placeholder="Search rules" aria-label="Search rules" onChange={(event) => setQuery(event.target.value)} />
            <select aria-label="Category" value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="ALL">All categories</option>
              {categories.map((code) => <option key={code} value={code}>{CATEGORY[code] || code}</option>)}
            </select>
            <select aria-label="Sort checks" value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
              <option value="utilisation">Sort by utilisation</option>
              <option value="status">Sort by status</option>
              <option value="name">Sort by rule</option>
            </select>
          </div>
          <div className="dc-chips" role="tablist" aria-label="Filter by status">
            {([
              ['all', 'All', selectedTally.total],
              ['over', 'At limit', selectedTally.over],
              ['near', 'Near limit', selectedTally.near],
              ['within', 'Within limit', selectedTally.within],
              ['na', 'Not applicable', selectedTally.na],
            ] as const).map(([key, label, count]) => (
              <button key={key} type="button" className="btn btn-sm" aria-pressed={bucket === key} onClick={() => setBucket(key)}>{label} {count}</button>
            ))}
          </div>

          {loading && !board ? <div className="xp-empty">Scoring the book and this allocation…</div> : (
            <div className="dc-tablewrap">
              <table className="dc-table">
                <thead>
                  <tr>
                    <th>Rule</th>
                    <th>Category</th>
                    <th className="num">Limit</th>
                    <th className="num">Pro-forma</th>
                    <th>Utilisation</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((result) => {
                    const rule = rules.get(result.ruleId);
                    if (!rule) return null;
                    const ratio = utilisation(result, rule.limitDirection);
                    const place = reading(result, rule.limitDirection);
                    const owner = result.anchorEntityId === selected?.fundId
                      ? ''
                      : funds.find((fund) => fund.fundId === result.anchorEntityId)?.fundName;
                    return (
                      <tr key={result.id}>
                        <td className="dc-rule">
                          <b><Link href={`/admin/compliance/${encodeURIComponent(rule.ruleCode)}`}>{rule.ruleName}</Link></b>
                          <small>{owner ? `${owner}. ` : ''}{explain(rule, result)}</small>
                        </td>
                        <td>{CATEGORY[rule.ruleCategory] || rule.ruleCategory}</td>
                        <td className="num"><Derived name={`${rule.ruleName} limit`} how={() => resultHow(rule, result, ratio, formatMeasure(result.hardLimitValue ?? result.softLimitValue, rule.resultUnit))}>{formatMeasure(result.hardLimitValue ?? result.softLimitValue, rule.resultUnit)}</Derived></td>
                        <td className="num"><Derived name={`${rule.ruleName} pro-forma`} how={() => resultHow(rule, result, ratio, formatMeasure(result.computedValue, rule.resultUnit))}>{formatMeasure(result.computedValue, rule.resultUnit)}</Derived></td>
                        <td>
                          <div className="dc-util">
                            <div className={`da-gauge ${place.tone}`}><i style={{ width: `${Math.min(100, Math.max(0, (ratio || 0) * 100))}%` }} /></div>
                            <span>{ratio == null ? '—' : <Derived name={`${rule.ruleName} utilisation`} how={() => resultHow(rule, result, ratio, `${Math.round(ratio * 100)}%`)}>{`${Math.round(ratio * 100)}%`}</Derived>}</span>
                          </div>
                        </td>
                        <td><span className={`da-st ${place.tone}`}>{place.label}</span></td>
                      </tr>
                    );
                  })}
                  {!rows.length && (
                    <tr><td colSpan={6} className="dc-empty">{selectedResults.length ? 'No checks match this filter.' : 'This portfolio has no compliance results.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
