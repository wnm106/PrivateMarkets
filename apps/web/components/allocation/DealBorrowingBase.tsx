'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { attrBind } from '@/components/detail/InspectValue';
import { Bound, Derived, type Derivation } from '@/components/detail/DerivedValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { ResultDrill } from '@/components/compliance/ResultDrill';
import {
  formatMeasure, headline, headroomOf, isHeadline, latestRun, limitText, money, orderTests, percent, STATUS_LABEL, testLine, toneOf,
  type BbResult, type BbRule, type Headline, type TestLine,
} from '@/lib/collateral-view';

export const BORROWING_BASE_TAB = {
  label: 'Borrowing base',
  purpose: 'What the collateral supports: the borrowing base and availability against loans outstanding, and each concentration and pool quality test.',
};

const HOW_TO_READ = 'The tests are compliance rules anchored on this deal, scored by the compliance engine as of the As Of date. advance: effectiveRatePct is loans outstanding over net eligible collateral; the limit is the deal\'s advance rate. borrowingBase is net eligible collateral times the advance rate; availability is the borrowing base less loans outstanding (negative is a shortfall to repay). waterfall lists the engine\'s terms: a memo term is shown for context and not counted; a negative contribution is taken out. tests: status is Pass, Watch (past the warning level, within the limit) or Breach (past the limit); headroom is the distance to the limit in the rule\'s unit, negative past it. For a test by group (lessee, product, equipment type), value is the group closest to its limit.';

const RULES = `
  query DealBorrowingBaseRules($asOfDate: Date) {
    complianceRules(filter: { anchorDomainCode: "DEAL", isActive: true }) {
      id ruleCode ruleName ruleCategory description metadata
      currentVersion(asOfDate: $asOfDate) { resultUnit limitDirection metadata }
    }
  }
`;

const RESULT_FIELDS = 'id runId ruleId knowledgeDate groupByValue numeratorValue denominatorValue computedValue softLimitValue hardLimitValue status contributingCount asOfDate evaluatedAt detail';

const RESULTS = `
  query DealBorrowingBaseResults($dealId: ID!) {
    complianceResults(filter: { anchorEntityId: { equals: $dealId } }, pagination: { first: 500 }) {
      edges { node { ${RESULT_FIELDS} } }
    }
  }
`;

const EVALUATE = `
  mutation EvaluateBorrowingBaseRule($input: EvaluateComplianceRuleInput!) {
    evaluateComplianceRule(input: $input) {
      run { id results { ${RESULT_FIELDS} } }
      errors { message }
    }
  }
`;

const CONTRIBUTORS = `
  query BorrowingBaseContributors($resultId: ID!) {
    complianceResultContributors(resultId: $resultId) {
      total
      rows { entityId entityName numeratorValue sharePercent }
    }
  }
`;

interface RuleRow {
  id: string;
  ruleCode: string;
  ruleName: string;
  ruleCategory: string;
  description?: string | null;
  metadata?: Record<string, unknown> | null;
  currentVersion?: { resultUnit: string; limitDirection: string; metadata?: Record<string, unknown> | null } | null;
}

interface ResultRow {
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

function toResult(row: ResultRow): BbResult {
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

const CATEGORY_LABEL: Record<string, string> = {
  COVERAGE: 'Coverage',
  CONCENTRATION: 'Concentration',
  COLLATERAL_QUALITY: 'Pool quality',
  ELIGIBILITY: 'Eligibility',
};

function Pill({ status }: { status: string }) {
  return <span className={`cb-st ${toneOf(status)}`}>{STATUS_LABEL[status] || status}</span>;
}

export function DealBorrowingBase({ dealId, dealName }: { dealId: string; dealName: string }) {
  const { asOfDate, knowledgeDate } = useSurfaceDates();
  const [rules, setRules] = useState<BbRule[]>([]);
  const [results, setResults] = useState<Map<string, BbResult[]>>(new Map());
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scoredAt, setScoredAt] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  // The result whose working is open (components/compliance/ResultDrill).
  const [drillId, setDrillId] = useState<string | null>(null);
  const latest = useLatestRequest();

  const evaluate = useCallback(async (list: BbRule[]) => {
    setRunning(true);
    const fresh: BbResult[] = [];
    const failures: string[] = [];
    for (const rule of list) {
      const run = await graphqlMutation<{ evaluateComplianceRule: { run: { id: string; results: ResultRow[] } | null; errors: Array<{ message: string }> } }>(
        EVALUATE,
        { input: { ruleCode: rule.code, asOfDate, knowledgeDate: knowledgeDate || undefined, entityId: dealId } },
      );
      const payload = run.data?.evaluateComplianceRule;
      if (run.error?.message || payload?.errors?.length) failures.push(`${rule.name}: ${run.error?.message || payload?.errors[0]?.message}`);
      for (const row of payload?.run?.results || []) fresh.push(toResult(row));
    }
    setRunning(false);
    setScoredAt(new Date().toISOString());
    if (failures.length) setError(failures.join(' '));
    return latestRun(fresh, asOfDate);
  }, [asOfDate, dealId, knowledgeDate]);

  const load = useCallback(async (rescore: boolean) => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    const ruleData = await graphqlQuery<{ complianceRules: RuleRow[] }>(RULES, { asOfDate }, 'network-only', request.signal);
    if (!request.current(ruleData)) return;
    if (ruleData.error?.message) { setError(ruleData.error.message); setLoading(false); return; }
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
    setRules(list);
    // Stored results scored at the same As Of and Knowledge dates answer unless a rescore is
    // asked for; a deal never scored at those dates is scored now.
    let byRule = new Map<string, BbResult[]>();
    if (!rescore) {
      const stored = await graphqlQuery<{ complianceResults: { edges: Array<{ node: ResultRow }> } }>(RESULTS, { dealId }, 'network-only', request.signal);
      if (!request.current(stored)) return;
      const known = knowledgeDate ? new Date(knowledgeDate).getTime() : null;
      const rows = (stored.data?.complianceResults.edges || [])
        .map((edge) => edge.node)
        .filter((row) => known == null || (row.knowledgeDate != null && new Date(row.knowledgeDate).getTime() === known));
      byRule = latestRun(rows.map(toResult), asOfDate);
    }
    if (byRule.size === 0 && list.length > 0) byRule = await evaluate(list);
    if (!request.current()) return;
    setResults(byRule);
    setLoading(false);
  }, [asOfDate, dealId, evaluate, knowledgeDate, latest]);

  useEffect(() => { void load(false); }, [load]);

  const view = useMemo(() => {
    const scored = rules.filter((rule) => results.has(rule.id));
    const lead = scored.find(isHeadline);
    const leadResult = lead ? results.get(lead.id)?.[0] ?? null : null;
    const bb: Headline | null = leadResult ? headline(leadResult) : null;
    const tests = orderTests(scored.filter((rule) => rule !== lead).map((rule) => testLine(rule, results.get(rule.id) || [])));
    return { lead, leadResult, bb, tests };
  }, [results, rules]);

  usePublishTab('borrowingBase', {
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
  });

  const dealBind = (code: string, name: string) => attrBind(dealId, 'DEAL', code, name, dealName);

  const resultHow = (rule: BbRule, result: BbResult): Derivation => {
    const terms = Array.isArray(result.detail?.terms) ? (result.detail?.terms as Array<{ side: string; label: string; value: number | null; sign?: number }>) : [];
    const rows: Derivation['rows'] = terms.length
      ? terms.map((term) => ({
        label: term.label,
        sub: term.side === 'denominator' ? (term.sign === 0 ? 'shown, not counted' : 'divided by') : undefined,
        value: (term.sign ?? 1) < 0 ? `− ${formatMeasure({ unit: rule.unit === 'PERCENTAGE' ? 'CURRENCY' : rule.unit, versionMetadata: rule.versionMetadata }, term.value)}` : formatMeasure({ unit: rule.unit === 'PERCENTAGE' ? 'CURRENCY' : rule.unit, versionMetadata: rule.versionMetadata }, term.value),
      }))
      : [
        { label: 'Numerator', value: money(result.numerator) },
        ...(result.denominator != null ? [{ label: 'Denominator', value: money(result.denominator) }] : []),
      ];
    rows.push({ label: 'Limit', value: limitText(rule, result) });
    if (result.soft != null) rows.push({ label: 'Watch from', value: formatMeasure(rule, result.soft) });
    return {
      title: result.group ? `${rule.name}: ${result.group}` : rule.name,
      value: formatMeasure(rule, result.computed),
      formula: `${rule.description || rule.name} Scored by the compliance engine for ${dealName} as of ${result.asOfDate.slice(0, 10)}.`,
      rows,
    };
  };

  const [members, setMembers] = useState<Record<string, Derivation['rows']>>({});
  const loadMembers = useCallback(async (resultId: string) => {
    if (members[resultId]) return;
    const data = await graphqlQuery<{ complianceResultContributors: { total: number; rows: Array<{ entityId: string; entityName?: string | null; numeratorValue?: number | null; sharePercent?: number | null }> } }>(
      CONTRIBUTORS, { resultId }, 'network-only',
    );
    const rows = (data.data?.complianceResultContributors.rows || []).slice(0, 12).map((row) => ({
      label: row.entityName || row.entityId,
      sub: row.sharePercent != null ? `${percent(row.sharePercent)} of the group` : undefined,
      value: money(row.numeratorValue),
    }));
    setMembers((current) => ({ ...current, [resultId]: rows }));
  }, [members]);

  if (loading) return <div className="xp-empty">{running ? 'Scoring the borrowing base tests…' : 'Loading the borrowing base…'}</div>;

  const bb = view.bb;
  const unitMoney = (value: number | null) => money(value);
  const runAgain = (
    <button type="button" className="btn btn-sm" disabled={running} onClick={() => { void load(true); }}>
      {running ? 'Scoring…' : 'Score again'}
    </button>
  );
  const openWorking = (resultId: string, name: string) => (
    <button type="button" className="btn btn-sm cb-open" aria-label={`Open the working of ${name}`} onClick={() => setDrillId(resultId)}>Open</button>
  );

  return (
    <>
      <div className="da cb">
        {error && <div className="xp-error">{error}</div>}
        {rules.length > 0 && results.size === 0 && (
          <div className="xp-empty">No borrowing base test scores this deal as of {asOfDate}. A deal is tested when its Collateral Type matches a rule&apos;s collateral. {runAgain}</div>
        )}

        {view.lead && view.leadResult && bb && (
          <section className="da-sec">
            <div className="da-sechead cb-head">
              <div>
                <h2>{view.lead.name} <Pill status={bb.status} /></h2>
                <p>As of {asOfDate}{scoredAt ? ', scored just now' : `, scored ${view.leadResult.evaluatedAt.slice(0, 16).replace('T', ' ')}`}.</p>
              </div>
              <div className="cb-actions">
                <button type="button" className="btn btn-sm" onClick={() => setDrillId(view.leadResult!.id)}>Open the working</button>
                {runAgain}
              </div>
            </div>
            <div className="cb-tiles">
              <div className="cb-tile big">
                <span>Borrowing base</span>
                <strong>
                  <Derived name="Borrowing base" how={() => ({
                    title: 'Borrowing base',
                    value: unitMoney(bb.borrowingBase),
                    formula: 'Net eligible collateral times the deal\'s advance rate.',
                    rows: [
                      { label: 'Net eligible collateral', value: unitMoney(bb.netEligible) },
                      { label: 'Advance rate', value: percent(bb.advanceRate), bind: dealBind('DEAL_ADVANCE_RATE', 'Advance Rate') },
                    ],
                  })}>{unitMoney(bb.borrowingBase)}</Derived>
                </strong>
              </div>
              <div className="cb-tile">
                <span>Loans outstanding</span>
                <strong><Bound bind={dealBind('DEAL_LOANS_OUTSTANDING', 'Loans Outstanding')} value={String(bb.outstanding ?? '')}>{unitMoney(bb.outstanding)}</Bound></strong>
              </div>
              <div className="cb-tile">
                <span>Availability</span>
                <strong className={bb.availability != null && bb.availability < 0 ? 'dn' : ''}>
                  <Derived name="Availability" how={() => ({
                    title: 'Availability',
                    value: unitMoney(bb.availability),
                    formula: 'The borrowing base less loans outstanding. A negative figure is a shortfall the borrower must repay or cure with more collateral.',
                    rows: [
                      { label: 'Borrowing base', value: unitMoney(bb.borrowingBase) },
                      { label: 'Loans outstanding', value: unitMoney(bb.outstanding), bind: dealBind('DEAL_LOANS_OUTSTANDING', 'Loans Outstanding') },
                    ],
                  })}>{unitMoney(bb.availability)}</Derived>
                </strong>
              </div>
              <div className="cb-tile">
                <span>Advanced against net eligible</span>
                <strong><Derived name="Effective advance rate" how={() => resultHow(view.lead!, view.leadResult!)}>{percent(bb.effectiveRate)}</Derived></strong>
              </div>
              <div className="cb-tile">
                <span>Advance rate</span>
                <strong><Bound bind={dealBind('DEAL_ADVANCE_RATE', 'Advance Rate')} value={String(bb.advanceRate ?? '')}>{percent(bb.advanceRate)}</Bound></strong>
              </div>
            </div>

            <div className="cb-meter" aria-label="Loans outstanding against the borrowing base">
              {bb.borrowingBase != null && bb.outstanding != null && (
                <>
                  <span className="cb-meter-track">
                    <i className={toneOf(bb.status)} style={{ width: `${Math.min(100, (bb.outstanding / Math.max(bb.borrowingBase, bb.outstanding)) * 100)}%` }} />
                  </span>
                  <span className="cb-meter-cap">
                    Outstanding is{' '}
                    <Derived name="Borrowing base used" how={() => ({
                      title: 'Borrowing base used',
                      value: percent(bb.borrowingBase ? (bb.outstanding! / bb.borrowingBase) * 100 : null),
                      formula: 'Loans outstanding over the borrowing base.',
                      rows: [{ label: 'Loans outstanding', value: unitMoney(bb.outstanding) }, { label: 'Borrowing base', value: unitMoney(bb.borrowingBase) }],
                    })}>{percent(bb.borrowingBase ? (bb.outstanding / bb.borrowingBase) * 100 : null)}</Derived>
                    {' '}of the borrowing base.
                  </span>
                </>
              )}
            </div>

            <h3 className="cb-sub">How the borrowing base is built</h3>
            <table className="cb-fall">
              <tbody>
                {bb.pool != null && (
                  <tr className="memo">
                    <td>{bb.terms.find((term) => term.memo)?.label}</td>
                    <td className="num"><Derived name="Pool before eligibility" how={() => resultHow(view.lead!, view.leadResult!)}>{unitMoney(bb.pool)}</Derived></td>
                  </tr>
                )}
                {bb.notEligible != null && (
                  <tr>
                    <td>Not eligible</td>
                    <td className="num">
                      <Derived name="Not eligible" how={() => ({
                        title: 'Not eligible',
                        value: unitMoney(bb.notEligible),
                        formula: 'The whole pool less what the rule counts as eligible. The rule says what is excluded.',
                        rows: [{ label: 'Pool', value: unitMoney(bb.pool) }, ...bb.terms.filter((t) => !t.memo && t.sign > 0).map((t) => ({ label: t.label, value: unitMoney(t.value) }))],
                      })}>− {unitMoney(bb.notEligible)}</Derived>
                    </td>
                  </tr>
                )}
                {bb.terms.filter((term) => !term.memo).map((term) => (
                  <tr key={term.label}>
                    <td>{term.label}</td>
                    <td className="num">
                      <Derived name={term.label} how={() => resultHow(view.lead!, view.leadResult!)}>{term.sign < 0 ? `− ${unitMoney(term.value)}` : unitMoney(term.value)}</Derived>
                    </td>
                  </tr>
                ))}
                <tr className="sum">
                  <td>Net eligible collateral</td>
                  <td className="num"><Derived name="Net eligible collateral" how={() => resultHow(view.lead!, view.leadResult!)}>{unitMoney(bb.netEligible)}</Derived></td>
                </tr>
                <tr>
                  <td>Times the advance rate</td>
                  <td className="num"><Bound bind={dealBind('DEAL_ADVANCE_RATE', 'Advance Rate')} value={String(bb.advanceRate ?? '')}>× {percent(bb.advanceRate)}</Bound></td>
                </tr>
                <tr className="sum">
                  <td>Borrowing base</td>
                  <td className="num"><Derived name="Borrowing base" how={() => ({ title: 'Borrowing base', value: unitMoney(bb.borrowingBase), formula: 'Net eligible collateral times the advance rate.', rows: [{ label: 'Net eligible collateral', value: unitMoney(bb.netEligible) }, { label: 'Advance rate', value: percent(bb.advanceRate), bind: dealBind('DEAL_ADVANCE_RATE', 'Advance Rate') }] })}>{unitMoney(bb.borrowingBase)}</Derived></td>
                </tr>
                <tr>
                  <td>Less loans outstanding</td>
                  <td className="num"><Bound bind={dealBind('DEAL_LOANS_OUTSTANDING', 'Loans Outstanding')} value={String(bb.outstanding ?? '')}>− {unitMoney(bb.outstanding)}</Bound></td>
                </tr>
                <tr className="sum">
                  <td>Availability</td>
                  <td className="num"><Derived name="Availability" how={() => ({ title: 'Availability', value: unitMoney(bb.availability), formula: 'The borrowing base less loans outstanding.', rows: [{ label: 'Borrowing base', value: unitMoney(bb.borrowingBase) }, { label: 'Loans outstanding', value: unitMoney(bb.outstanding), bind: dealBind('DEAL_LOANS_OUTSTANDING', 'Loans Outstanding') }] })}>{unitMoney(bb.availability)}</Derived></td>
                </tr>
              </tbody>
            </table>
          </section>
        )}

        {view.tests.length > 0 && (
          <section className="da-sec">
            <div className="da-sechead cb-head">
              <div>
                <h2>Concentration and pool quality tests</h2>
                <p>Breaches first, then watches. A test by group shows the group closest to its limit; open it for every group.</p>
              </div>
              {!view.lead && runAgain}
            </div>
            <div className="cb-frame">
              <table className="cb-tests">
                <thead>
                  <tr>
                    <th>Test</th>
                    <th>Kind</th>
                    <th>Group</th>
                    <th className="num">Value</th>
                    <th className="num">Limit</th>
                    <th className="num">Headroom</th>
                    <th>Status</th>
                    <th>Working</th>
                  </tr>
                </thead>
                <tbody>
                  {view.tests.map((line: TestLine) => {
                    const grouped = line.groups.length > 1 || Boolean(line.lead?.group);
                    const expanded = open.has(line.rule.id);
                    return (
                      <Fragment key={line.rule.id}>
                        <tr className={`tone-${toneOf(line.status)}`}>
                          <td className="cb-name">
                            {grouped ? (
                              <button type="button" className="cb-toggle" aria-expanded={expanded} onClick={() => { if (!expanded) line.groups.forEach((group) => { void loadMembers(group.id); }); setOpen((cur) => { const next = new Set(cur); if (next.has(line.rule.id)) next.delete(line.rule.id); else next.add(line.rule.id); return next; }); }}>
                                {expanded ? '▾' : '▸'} {line.rule.name}
                              </button>
                            ) : line.rule.name}
                          </td>
                          <td>{CATEGORY_LABEL[line.rule.category] || line.rule.category}</td>
                          <td>{line.lead?.group || (grouped ? '' : 'Whole pool')}</td>
                          <td className="num">{line.lead ? <Derived name={line.rule.name} how={() => resultHow(line.rule, line.lead!)}>{formatMeasure(line.rule, line.lead.computed)}</Derived> : '—'}</td>
                          <td className="num">{limitText(line.rule, line.lead)}</td>
                          <td className="num">
                            {line.headroom != null ? (
                              <Derived name={`${line.rule.name} headroom`} how={() => ({
                                title: `${line.rule.name} headroom`,
                                value: formatMeasure(line.rule, line.headroom),
                                formula: line.rule.direction === 'MIN' ? 'The value less its minimum. Negative is below the minimum.' : 'The limit less the value. Negative is past the limit.',
                                rows: [{ label: 'Value', value: formatMeasure(line.rule, line.lead?.computed) }, { label: 'Limit', value: limitText(line.rule, line.lead) }],
                              })}>{formatMeasure(line.rule, line.headroom)}</Derived>
                            ) : '—'}
                          </td>
                          <td><Pill status={line.status} /></td>
                          <td>{line.lead ? openWorking(line.lead.id, line.rule.name) : null}</td>
                        </tr>
                        {expanded && line.groups.map((group) => (
                          <tr key={group.id} className="cb-group">
                            <td />
                            <td />
                            <td>{group.group}</td>
                            <td className="num">
                              <Derived name={`${line.rule.name}: ${group.group}`} how={() => ({ ...resultHow(line.rule, group), rows: [...(members[group.id] || []), ...(resultHow(line.rule, group).rows || [])], more: members[group.id] && group.contributingCount > 12 ? group.contributingCount - 12 : undefined })}>
                                {formatMeasure(line.rule, group.computed)}
                              </Derived>
                            </td>
                            <td className="num">{limitText(line.rule, group)}</td>
                            <td className="num">
                              <Derived name={`${line.rule.name}: ${group.group} headroom`} how={() => ({
                                title: `${group.group} headroom`,
                                value: formatMeasure(line.rule, headroomOf(group, line.rule.direction)),
                                formula: line.rule.direction === 'MIN' ? 'The value less its minimum. Negative is below the minimum.' : 'The limit less the value. Negative is past the limit.',
                                rows: [{ label: 'Value', value: formatMeasure(line.rule, group.computed) }, { label: 'Limit', value: limitText(line.rule, group) }],
                              })}>{formatMeasure(line.rule, headroomOf(group, line.rule.direction))}</Derived>
                            </td>
                            <td><Pill status={group.status} /></td>
                            <td>{openWorking(group.id, `${line.rule.name}: ${group.group}`)}</td>
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
      {drillId && <ResultDrill resultId={drillId} onClose={() => setDrillId(null)} />}
    </>
  );
}
