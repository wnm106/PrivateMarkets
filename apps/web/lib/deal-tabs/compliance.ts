/**
 * The deal's Compliance tab: every rule the deal is scored on, for every fund, with the
 * allocation in. Its query, view and story, shared by the tab
 * (components/allocation/DealCompliance.tsx) and the assistant's surface reader. Server-safe.
 */
import { dealCheckResults, resultsForAssignedRules, resultsForFund, splitByDeal } from '../deal-compliance-view';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';
import { boardWithScore, entityComplianceTab, SCOPED_COMPLIANCE_TARGET_BOARD_QUERY, type TargetBoard } from '@tapestrai/graphql/src/lib/compliance-tabs';

/** What the Compliance tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const COMPLIANCE_TAB = {
  label: 'Compliance',
  purpose: 'The Compliance page\'s Results for the funds this deal is allocated or offered to, read from the deal\'s pre-trade score (each fund\'s book with the saved allocation in), and what the last Hypo run did to each fund\'s rules.',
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

export interface Board {
  rules: FundRule[];
  results: FundResult[];
  /** Results that count one of this deal's positions. */
  dealResultIds?: string[];
  /** Nothing is saved on the deal yet: the funds it is offered to are scored on their books as they stand. */
  nothingSaved?: boolean;
}

/** Said on the tab, and to the assistant, when nothing is saved on the deal yet. */
export const NOTHING_SAVED_NOTE = 'Nothing is allocated on this deal yet, so these are each portfolio\'s checks on its book as it stands, without the deal. Run Hypo to test the allocation shown, or commit it to score it here.';

export type Bucket = 'all' | 'over' | 'near' | 'within' | 'na';
export type SortKey = 'utilisation' | 'name' | 'status';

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

export const STATUS_RANK: Record<string, number> = {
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

export function formatRaw(value: number): string {
  if (Math.abs(value) >= 1_000_000) {
    const millionsValue = value / 1_000_000;
    return `$${millionsValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
  }
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function utilisation(result: FundResult, direction?: string | null): number | null {
  const limit = result.hardLimitValue ?? result.softLimitValue;
  if (result.computedValue == null || limit == null || limit === 0) return null;
  const way = result.limitDirection || direction;
  if (way === 'MIN') {
    if (result.computedValue <= 0) return 1;
    return limit / result.computedValue;
  }
  return result.computedValue / limit;
}

export function detailSections(rule: FundRule, result: FundResult): Array<{ label: string; value: string }> {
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

export function explain(rule: FundRule, result: FundResult): string {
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

export interface Tally {
  total: number;
  over: number;
  near: number;
  within: number;
  na: number;
}


export function tally(results: FundResult[], directionFor: (result: FundResult) => string | null | undefined): Tally {
  const counts: Tally = { total: results.length, over: 0, near: 0, within: 0, na: 0 };
  for (const result of results) counts[reading(result, directionFor(result)).bucket] += 1;
  return counts;
}

export const SCORE = `
  mutation ScoreDealCompliance($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime, $holds: [AllocationHoldInput!], $adjustments: [AllocationAdjustmentInput!]) {
    scoreDealCompliance(dealId: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, holds: $holds, adjustments: $adjustments) {
      rules { id ruleCode ruleName ruleCategory resultUnit limitDirection groupByAttributeCode groupLabel }
      results { id ruleId anchorEntityId asOfDate groupByValue numeratorValue denominatorValue computedValue limitDirection softLimitValue hardLimitValue status rankPosition contributingCount }
      dealResultIds
      nothingSaved
      errors { message }
    }
  }
`;

export function childrenOfFunds(funds: Array<{ fundId: string; parentFundId?: string | null }>) {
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
export function outsideLimit(result: FundResult, direction?: string | null): boolean {
  if (result.status === 'HARD_BREACH' || result.status === 'SOFT_BREACH') return true;
  return reading(result, direction).label === 'Over limit';
}

export const TONE_ORDER: Record<string, number> = { breach: 0, near: 2, ok: 3, na: 4 };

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
 * The saved allocation scored by the compliance engine: no holds or adjustments, so nothing is
 * staged or written. The board's score of the saved allocation is the same call.
 */
export async function loadComplianceScore(run: Run, input: { dealId: string } & DealDates): Promise<Loaded<Board>> {
  const result = await run<{ scoreDealCompliance: Board & { errors: Array<{ message: string }> } }>(SCORE, {
    dealId: input.dealId, asOfDate: input.asOfDate || null, knowledgeDate: input.knowledgeDate || null, holds: null, adjustments: null,
  });
  const scored = result.data?.scoreDealCompliance;
  const message = result.error?.message || scored?.errors?.[0]?.message;
  if (!result.aborted && !scored) return { error: message || 'Could not score this allocation' };
  return outcome({ aborted: result.aborted }, () => ({ rules: scored!.rules, results: scored!.results, dealResultIds: scored!.dealResultIds || [], nothingSaved: Boolean(scored!.nothingSaved) }));
}

/** What the tab draws: the fund tree, each fund's results, the deal's tally and the selected fund's rules as filtered and sorted. */
export function complianceView(input: {
  board: Board | null; funds: ComplianceFundRef[]; selectedId: string | null;
  query: string; category: string; bucket: Bucket; sort: SortKey;
}) {
  const { board, funds, selectedId, query, category, bucket, sort } = input;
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
  const branches = { roots, children };
  const fundIds = ids;
  const rules = new Map((board?.rules || []).map((rule) => [rule.id, rule]));
  const byFund = new Map<string, FundResult[]>();
  for (const result of board?.results || []) {
    if (!fundIds.has(result.anchorEntityId)) continue;
    const list = byFund.get(result.anchorEntityId) || [];
    list.push(result);
    byFund.set(result.anchorEntityId, list);
  }
  const dealResults = dealCheckResults(funds, byFund, branches.children);
  const directionFor = (result: FundResult) => result.limitDirection || rules.get(result.ruleId)?.limitDirection;
  const dealTally = tally(dealResults, directionFor);
  const selected = funds.find((fund) => fund.fundId === selectedId) || funds[0] || null;
  const selectedResults = selected ? resultsForFund(selected.fundId, byFund, branches.children) : [];
  const selectedTally = tally(selectedResults, directionFor);
  const rows = (() => {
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
  })();
  const nothingSaved = Boolean(board?.nothingSaved);
  return { branches, fundIds, rules, byFund, dealResults, directionFor, dealTally, selected, selectedResults, selectedTally, rows, nothingSaved };
}

/** The tab as the assistant reads it. */
export function complianceTab(input: { view: ReturnType<typeof complianceView>; hypoRun?: object | null; hypoHowToRead?: string }): SurfaceTab {
  const { hypoRun = null, hypoHowToRead = '' } = input;
  const { dealTally, selected, rows, rules, nothingSaved } = input.view;
  return {
  ...COMPLIANCE_TAB,
  howToRead: `tally counts the rules across the deal. rules lists the selected fund only. value is the rule's computed pro forma figure and hardLimit its limit. When nothingSaved is true no allocation is saved on the deal, so value is the fund as it stands, without the deal. ${hypoHowToRead}`.trim(),
  data: {
    nothingSaved,
    note: nothingSaved ? NOTHING_SAVED_NOTE : null,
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
};
}

/**
 * The tab's story, off the page: the Compliance page's Results builder over the deal's pre-trade
 * score, for the funds it covers, as components/allocation/DealCompliance.tsx publishes it.
 */
export async function dealComplianceTab(run: Run, input: { board: Board; fundIds: string[]; asOfDate?: string | null; knowledgeDate?: string | null }): Promise<SurfaceTab> {
  const { board, fundIds } = input;
  const ids = [...new Set([...fundIds, ...board.results.map((result) => result.anchorEntityId)])];
  const loaded = await run<{ complianceTargetBoard: TargetBoard }>(SCOPED_COMPLIANCE_TARGET_BOARD_QUERY, { domainCode: 'FUND', entityIds: ids, includeDescendants: false });
  const target = loaded.data?.complianceTargetBoard;
  if (!target) throw new Error(loaded.error?.message || 'The compliance limits could not be loaded.');
  const nothingSaved = Boolean(board.nothingSaved);
  return entityComplianceTab({
    board: boardWithScore(target, board.results, board.rules),
    results: { asOfDate: input.asOfDate ?? null, knowledgeDate: input.knowledgeDate ?? null, results: board.results },
    proForma: { nothingSaved, note: nothingSaved ? NOTHING_SAVED_NOTE : null },
  });
}
