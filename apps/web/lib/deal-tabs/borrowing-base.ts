/**
 * The deal's borrowing-base tab: its query, load and story, shared by the tab
 * (DealBorrowingBase.tsx) and the assistant's surface reader. Server-safe.
 */
import {
  formatMeasure,
  headline,
  isHeadline,
  latestRun,
  limitText,
  orderTests,
  STATUS_LABEL,
  testLine,
  type BbResult,
  type BbRule,
  type Headline,
} from '../collateral-view';
import { type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

export const BORROWING_BASE_TAB = {
  label: 'Borrowing base',
  purpose: 'What the collateral supports: the borrowing base and availability against loans outstanding, and each concentration and pool quality test.',
};

export const HOW_TO_READ = 'The tests are compliance rules anchored on this deal, scored by the compliance engine as of the As Of date. advance: effectiveRatePct is loans outstanding over net eligible collateral; the limit is the deal\'s advance rate. borrowingBase is net eligible collateral times the advance rate; availability is the borrowing base less loans outstanding (negative is a shortfall to repay). waterfall lists the engine\'s terms: a memo term is shown for context and not counted; a negative contribution is taken out. tests: status is Pass, Watch (past the warning level, within the limit) or Breach (past the limit); headroom is the distance to the limit in the rule\'s unit, negative past it. For a test by group (lessee, product, equipment type), value is the group closest to its limit.';

export const RULES = `
  query DealBorrowingBaseRules($asOfDate: Date) {
    complianceRules(filter: { anchorDomainCode: "DEAL", isActive: true }) {
      id ruleCode ruleName ruleCategory description metadata
      currentVersion(asOfDate: $asOfDate) { resultUnit limitDirection metadata }
    }
  }
`;

export const RESULT_FIELDS = 'id runId ruleId knowledgeDate groupByValue numeratorValue denominatorValue computedValue softLimitValue hardLimitValue status contributingCount asOfDate evaluatedAt detail';

export const RESULTS = `
  query DealBorrowingBaseResults($dealId: ID!) {
    complianceResults(filter: { anchorEntityId: { equals: $dealId } }, pagination: { first: 500 }) {
      edges { node { ${RESULT_FIELDS} } }
    }
  }
`;

export const EVALUATE = `
  mutation EvaluateBorrowingBaseRule($input: EvaluateComplianceRuleInput!) {
    evaluateComplianceRule(input: $input) {
      run { id results { ${RESULT_FIELDS} } }
      errors { message }
    }
  }
`;

export const CONTRIBUTORS = `
  query BorrowingBaseContributors($resultId: ID!) {
    complianceResultContributors(resultId: $resultId) {
      total
      rows { entityId entityName numeratorValue sharePercent }
    }
  }
`;

export interface RuleRow {
  id: string;
  ruleCode: string;
  ruleName: string;
  ruleCategory: string;
  description?: string | null;
  metadata?: Record<string, unknown> | null;
  currentVersion?: { resultUnit: string; limitDirection: string; metadata?: Record<string, unknown> | null } | null;
}

export interface ResultRow {
  id: string;
  runId: string;
  ruleId: string;
  knowledgeDate?: string | null;
  groupByValue?: string | null;
  numeratorValue?: number | null;
  denominatorValue?: number | null;
  computedValue?: number | null;
  softLimitValue?: number | null;
  hardLimitValue?: number | null;
  status: string;
  contributingCount?: number | null;
  asOfDate: string;
  evaluatedAt: string;
  detail?: Record<string, unknown> | null;
}

export function toResult(row: ResultRow): BbResult {
  return {
    id: row.id,
    runId: row.runId,
    ruleId: row.ruleId,
    group: row.groupByValue ?? null,
    numerator: row.numeratorValue ?? null,
    denominator: row.denominatorValue ?? null,
    computed: row.computedValue ?? null,
    soft: row.softLimitValue ?? null,
    hard: row.hardLimitValue ?? null,
    status: row.status,
    contributingCount: row.contributingCount ?? 0,
    asOfDate: row.asOfDate,
    evaluatedAt: row.evaluatedAt,
    detail: row.detail ?? null,
  };
}

export const CATEGORY_LABEL: Record<string, string> = {
  COVERAGE: 'Coverage',
  CONCENTRATION: 'Concentration',
  COLLATERAL_QUALITY: 'Pool quality',
  ELIGIBILITY: 'Eligibility',
};

/**
 * The borrowing base rules anchored on deals, and the deal's stored results scored at the same
 * As Of and Knowledge dates (when `stored`). It never scores: the tab scores a deal that has no
 * results at those dates, and that is a write. `current` says whether a page still wants the
 * answer; null means it no longer does.
 */
export async function loadBorrowingBase(
  run: Run,
  input: { dealId: string; stored: boolean } & DealDates,
  current: (result: { aborted?: boolean }) => boolean = (result) => !result.aborted,
): Promise<Loaded<{ rules: BbRule[]; byRule: Map<string, BbResult[]> }> | null> {
  const { dealId, knowledgeDate } = input;
  const asOfDate = input.asOfDate || '';
    const ruleData = await run<{ complianceRules: RuleRow[] }>(RULES, { asOfDate });
    if (!current(ruleData)) return null;
    if (ruleData.error?.message) return { error: ruleData.error.message };
    const list: BbRule[] = (ruleData.data?.complianceRules || []).filter((row) => row.currentVersion).map((row) => ({
      id: row.id,
      code: row.ruleCode,
      name: row.ruleName,
      category: row.ruleCategory,
      description: row.description,
      metadata: row.metadata || {},
      unit: row.currentVersion!.resultUnit,
      direction: row.currentVersion!.limitDirection,
      versionMetadata: row.currentVersion!.metadata || {},
    }));
    // Stored results scored at the same As Of and Knowledge dates answer unless a rescore is
    // asked for; a deal never scored at those dates is scored now.
    let byRule = new Map<string, BbResult[]>();
    if (input.stored) {
      const stored = await run<{ complianceResults: { edges: Array<{ node: ResultRow }> } }>(RESULTS, { dealId });
      if (!current(stored)) return null;
      const known = knowledgeDate ? new Date(knowledgeDate).getTime() : null;
      const rows = (stored.data?.complianceResults.edges || [])
        .map((edge) => edge.node)
        .filter((row) => known == null || (row.knowledgeDate != null && new Date(row.knowledgeDate).getTime() === known));
      byRule = latestRun(rows.map(toResult), asOfDate);
    }
    return { value: { rules: list, byRule } };
}

/** What the tab draws: the headline advance test and the other tests, in order. */
export function borrowingBaseView(rules: BbRule[], results: Map<string, BbResult[]>) {
    const scored = rules.filter((rule) => results.has(rule.id));
    const lead = scored.find(isHeadline);
    const leadResult = lead ? results.get(lead.id)?.[0] ?? null : null;
    const bb: Headline | null = leadResult ? headline(leadResult) : null;
    const tests = orderTests(scored.filter((rule) => rule !== lead).map((rule) => testLine(rule, results.get(rule.id) || [])));
    return { lead, leadResult, bb, tests };
}

/** The tab as the assistant reads it. */
export function borrowingBaseTab(input: { loading: boolean; view: ReturnType<typeof borrowingBaseView>; rules: BbRule[]; asOfDate: string }): SurfaceTab {
  const { loading, view, rules, asOfDate } = input;
  return {
  ...BORROWING_BASE_TAB,
  howToRead: HOW_TO_READ,
  data: loading ? null : {
    asOfDate,
    advance: view.lead && view.bb ? {
      test: view.lead.name,
      status: STATUS_LABEL[view.bb.status] || view.bb.status,
      loansOutstanding: view.bb.outstanding,
      netEligibleCollateral: view.bb.netEligible,
      advanceRatePct: view.bb.advanceRate,
      watchAbovePct: view.bb.watchRate,
      effectiveRatePct: view.bb.effectiveRate == null ? null : Number(view.bb.effectiveRate.toFixed(2)),
      borrowingBase: view.bb.borrowingBase == null ? null : Math.round(view.bb.borrowingBase),
      availability: view.bb.availability == null ? null : Math.round(view.bb.availability),
      waterfall: view.bb.terms.map((term) => ({ line: term.label, value: term.value, contribution: term.memo ? null : term.contribution, memo: term.memo })),
    } : null,
    tests: view.tests.map((line) => ({
      test: line.rule.name,
      kind: CATEGORY_LABEL[line.rule.category] || line.rule.category,
      status: STATUS_LABEL[line.status] || line.status,
      group: line.lead?.group ?? null,
      value: line.lead ? formatMeasure(line.rule, line.lead.computed) : null,
      limit: limitText(line.rule, line.lead),
      headroom: line.headroom == null ? null : formatMeasure(line.rule, line.headroom),
      groups: line.groups.length > 1 ? line.groups.slice(0, 12).map((g) => ({ group: g.group, value: formatMeasure(line.rule, g.computed), status: STATUS_LABEL[g.status] || g.status })) : undefined,
    })),
    note: rules.length === 0 ? 'No borrowing base rules are anchored on deals.' : undefined,
  },
};
}
