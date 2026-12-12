/**
 * Loads one BDC for `bdcBook` (see bdc-book.ts for what is worked out from it).
 *
 * Reads go through the shared helpers only (links, values, loadEntities), with the caller's As Of
 * and Knowledge dates: a quarter is read when its quarter end is on or before the As Of date and
 * its filing is known by the Knowledge date; an instrument when it is outstanding at the As Of date.
 *
 * A fund is a BDC when its FUND_STRUCTURE is PUBLIC_BDC, the same test the fund page's handoff to
 * the BDC surface uses (supabase/seed/bdc_handoff.sql).
 *
 * The RIC and BDC tests are compliance rules (supabase/seed/bdc_compliance_rules.sql), found by
 * metadata.bdc_test. The book reads each rule's latest stored result for the fund on or before the
 * As Of date and known by the Knowledge date (compliance.latest_results_as_of), the same read the
 * Compliance page makes, and works nothing out itself.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant, loadEntities, numeric, read, text, type ValueRow } from './fund-surface';
import { defsFor, neighbours, values } from './performance-store';
import {
  bdcFlags, capitalStructure, deriveQuarters, liquidityOf, regulatoryTests, returnPeriods, taxYears,
  type BdcTerms, type CapitalStructure, type Flag, type InstrumentInput, type Liquidity, type Quarter, type QuarterInput, type RegulatoryTest, type ReturnPeriod, type TaxYear, type TestResultInput, type TestRuleInput,
} from './bdc-book';

/** How many quarters the book shows. The one before them is read for their opening balances. */
export const BDC_QUARTERS = 8;

export const BDC_STRUCTURE = 'PUBLIC_BDC';

const REL = { quarter: ['BDCQ_FUND'], financing: ['BDCFIN_FUND'], facility: ['FACILITY_FUND'] } as const;

/** The attribute each field of the book is read from. The surface binds each value it shows to the same code. */
export const BDC_ATTR = {
  fund: {
    structure: 'FUND_STRUCTURE', ticker: 'BDC_TICKER', exchange: 'BDC_EXCHANGE', adviser: 'BDC_ADVISER',
    bdcElection: 'BDC_ELECTION_DATE', ricElection: 'BDC_RIC_ELECTION_DATE', taxYearEndMonth: 'BDC_TAX_YEAR_END_MONTH',
    dividendFrequency: 'BDC_DIVIDEND_FREQUENCY', baseFeePct: 'BDC_BASE_FEE_PCT', baseFeeBasis: 'BDC_BASE_FEE_BASIS',
    hurdleQtrPct: 'BDC_HURDLE_QTR_PCT', incentiveIncomePct: 'BDC_INCENTIVE_INCOME_PCT', incentiveCgPct: 'BDC_INCENTIVE_CG_PCT',
    minAssetCoveragePct: 'BDC_MIN_ASSET_COVERAGE_PCT', targetDeLow: 'BDC_TARGET_DE_LOW', targetDeHigh: 'BDC_TARGET_DE_HIGH',
    unfundedCommitments: 'FUND_UNFUNDED_BORROWER_COMMITMENTS',
  },
  quarter: {
    periodEnd: 'BDCQ_PERIOD_END', filed: 'BDCQ_FILED_DATE', form: 'BDCQ_FORM',
    interestIncome: 'BDCQ_INTEREST_INCOME', pikIncome: 'BDCQ_PIK_INCOME', dividendIncome: 'BDCQ_DIVIDEND_INCOME', feeIncome: 'BDCQ_FEE_INCOME',
    interestExpense: 'BDCQ_INTEREST_EXPENSE', baseFee: 'BDCQ_BASE_MGMT_FEE', incentiveFee: 'BDCQ_INCENTIVE_FEE', feeWaiver: 'BDCQ_FEE_WAIVER',
    adminExpense: 'BDCQ_ADMIN_EXPENSE', otherExpense: 'BDCQ_OTHER_EXPENSE', taxExpense: 'BDCQ_TAX_EXPENSE',
    realizedGain: 'BDCQ_REALIZED_GAIN', unrealizedChange: 'BDCQ_UNREALIZED_CHANGE', cgIncentiveFee: 'BDCQ_CG_INCENTIVE_FEE',
    totalAssets: 'BDCQ_TOTAL_ASSETS', investmentsFv: 'BDCQ_INVESTMENTS_FV', investmentsCost: 'BDCQ_INVESTMENTS_COST', cash: 'BDCQ_CASH',
    netAssets: 'BDCQ_NET_ASSETS', debt: 'BDCQ_DEBT_OUTSTANDING', sbaDebt: 'BDCQ_SBA_DEBT', preferred: 'BDCQ_PREFERRED',
    sharesOutstanding: 'BDCQ_SHARES_OUTSTANDING', weightedShares: 'BDCQ_WEIGHTED_SHARES', sharePrice: 'BDCQ_SHARE_PRICE',
    sharesIssued: 'BDCQ_SHARES_ISSUED', issueProceeds: 'BDCQ_ISSUE_PROCEEDS', sharesRepurchased: 'BDCQ_SHARES_REPURCHASED', repurchaseCost: 'BDCQ_REPURCHASE_COST',
    divBasePs: 'BDCQ_DIV_BASE_PS', divSupplementalPs: 'BDCQ_DIV_SUPPLEMENTAL_PS', divSpecialPs: 'BDCQ_DIV_SPECIAL_PS',
    portfolioCompanies: 'BDCQ_PORTFOLIO_COMPANIES', debtYieldCostPct: 'BDCQ_DEBT_YIELD_COST_PCT', firstLienPct: 'BDCQ_FIRST_LIEN_PCT',
    floatingRatePct: 'BDCQ_FLOATING_RATE_PCT', nonAccrualCost: 'BDCQ_NON_ACCRUAL_COST', nonAccrualFv: 'BDCQ_NON_ACCRUAL_FV',
    newCommitments: 'BDCQ_NEW_COMMITMENTS', fundings: 'BDCQ_FUNDINGS', repayments: 'BDCQ_REPAYMENTS',
    taxableIncome: 'BDCQ_TAXABLE_INCOME', capGainNetIncome: 'BDCQ_CAP_GAIN_NET_INCOME', spillover: 'BDCQ_SPILLOVER',
    charOrdinaryPct: 'BDCQ_CHAR_ORDINARY_PCT', charQualifiedPct: 'BDCQ_CHAR_QUALIFIED_PCT', charCapGainPct: 'BDCQ_CHAR_CAPGAIN_PCT', charRocPct: 'BDCQ_CHAR_ROC_PCT',
    qualifyingAssetsPct: 'BDCQ_QUALIFYING_ASSETS_PCT', ricGoodIncomePct: 'BDCQ_RIC_GOOD_INCOME_PCT', ricDiversifiedPct: 'BDCQ_RIC_DIVERSIFIED_PCT',
    ricLargestIssuerPct: 'BDCQ_RIC_LARGEST_ISSUER_PCT',
  },
  financing: {
    type: 'BDCFIN_TYPE', secured: 'BDCFIN_SECURED', inAssetCoverage: 'BDCFIN_IN_ASSET_COVERAGE', holder: 'BDCFIN_HOLDER',
    commitment: 'BDCFIN_COMMITMENT', outstanding: 'BDCFIN_OUTSTANDING', rateType: 'BDCFIN_RATE_TYPE', couponPct: 'BDCFIN_COUPON_PCT',
    benchmark: 'BDCFIN_BENCHMARK', spreadBps: 'BDCFIN_SPREAD_BPS', issued: 'BDCFIN_ISSUE_DATE', maturity: 'BDCFIN_MATURITY', rating: 'BDCFIN_RATING',
  },
  facility: {
    type: 'FACILITY_TYPE', holder: 'FACILITY_LENDER', commitment: 'FACILITY_COMMITMENT', outstanding: 'FACILITY_DRAWN',
    borrowingBase: 'FACILITY_BORROWING_BASE', benchmark: 'FACILITY_BENCHMARK', spreadBps: 'FACILITY_SPREAD_BPS', maturity: 'FACILITY_MATURITY',
  },
} as const;

export interface BdcFund {
  id: string; code: string; name: string; structure: string | null; isBdc: boolean;
  ticker: string | null; exchange: string | null; adviser: string | null; bdcElection: string | null; ricElection: string | null;
  dividendFrequency: string | null; terms: BdcTerms & { catchUpQtrPct: number | null };
}

export interface BdcBook {
  asOfDate: string;
  knowledgeDate: string;
  fund: BdcFund | null;
  /** The last eight quarters filed by the As Of date, oldest first. */
  quarters: Quarter[];
  latest: Quarter | null;
  capital: CapitalStructure | null;
  taxYears: TaxYear[];
  returns: ReturnPeriod[];
  liquidity: Liquidity | null;
  tests: RegulatoryTest[];
  flags: Flag[];
  errors: string[];
}

const day = (row: ValueRow | undefined) => { const t = text(row); return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null; };
const bool = (row: ValueRow | undefined) => { const t = text(row).toLowerCase(); return t ? /^(true|t|1|yes)$/.test(t) : null; };
const str = (row: ValueRow | undefined) => text(row) || null;

export async function loadBdcBook(
  supabase: SupabaseClient,
  args: { fundId: string; asOfDate?: string | null; knowledgeDate?: string | null },
): Promise<BdcBook> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const tie = [asOf, knowledge] as const;
  const empty: BdcBook = { asOfDate: asOf, knowledgeDate: knowledge, fund: null, quarters: [], latest: null, capital: null, taxYears: [], returns: [], liquidity: null, tests: [], flags: [], errors: [] };

  const [row] = await loadEntities(supabase, [args.fundId]);
  if (!row || (row.domain_code && row.domain_code !== 'FUND')) return { ...empty, errors: ['No fund with that id that you can read.'] };

  const fundDefs = await defsFor(supabase, Object.values(BDC_ATTR.fund));
  const [fundValues, quarterPairs, financingPairs, facilityPairs] = await Promise.all([
    values(supabase, [row.id], fundDefs, ...tie),
    neighbours(supabase, REL.quarter, [row.id], ...tie),
    neighbours(supabase, REL.financing, [row.id], ...tie),
    neighbours(supabase, REL.facility, [row.id], ...tie),
  ]);
  const f = (code: string) => read(fundValues, row.id, fundDefs.get(code));
  const A = BDC_ATTR.fund;
  const terms: BdcTerms = {
    baseFeePct: numeric(f(A.baseFeePct)), baseFeeBasis: str(f(A.baseFeeBasis)), hurdleQtrPct: numeric(f(A.hurdleQtrPct)),
    incentiveIncomePct: numeric(f(A.incentiveIncomePct)), incentiveCgPct: numeric(f(A.incentiveCgPct)),
    minAssetCoveragePct: numeric(f(A.minAssetCoveragePct)), targetDeLow: numeric(f(A.targetDeLow)), targetDeHigh: numeric(f(A.targetDeHigh)),
    taxYearEndMonth: numeric(f(A.taxYearEndMonth)),
  };
  const structure = str(f(A.structure));
  const fund: BdcFund = {
    id: row.id, code: row.entity_code, name: row.entity_name, structure, isBdc: structure === BDC_STRUCTURE,
    ticker: str(f(A.ticker)), exchange: str(f(A.exchange)), adviser: str(f(A.adviser)),
    bdcElection: day(f(A.bdcElection)), ricElection: day(f(A.ricElection)), dividendFrequency: str(f(A.dividendFrequency)),
    terms: { ...terms, catchUpQtrPct: terms.hurdleQtrPct != null && terms.incentiveIncomePct != null && terms.incentiveIncomePct < 100 ? terms.hurdleQtrPct / (1 - terms.incentiveIncomePct / 100) : null },
  };
  if (!fund.isBdc) return { ...empty, fund };

  const errors: string[] = [];
  const quarterIds = [...new Set(quarterPairs.map((p) => p.to))];
  const financingIds = [...new Set(financingPairs.map((p) => p.to))];
  const facilityIds = [...new Set(facilityPairs.map((p) => p.to))];
  const [qDefs, finDefs, facDefs, names] = await Promise.all([
    defsFor(supabase, Object.values(BDC_ATTR.quarter)),
    defsFor(supabase, Object.values(BDC_ATTR.financing)),
    defsFor(supabase, Object.values(BDC_ATTR.facility)),
    loadEntities(supabase, [...quarterIds, ...financingIds, ...facilityIds]),
  ]);
  const [qValues, finValues, facValues] = await Promise.all([
    values(supabase, quarterIds, qDefs, ...tie),
    values(supabase, financingIds, finDefs, ...tie),
    values(supabase, facilityIds, facDefs, ...tie),
  ]);
  const nameOf = new Map(names.map((n) => [n.id, n.entity_name]));

  // A quarter counts once its quarter end has passed at the As Of date.
  const Q = BDC_ATTR.quarter;
  const inputs: QuarterInput[] = [];
  for (const id of quarterIds) {
    const v = (code: string) => read(qValues, id, qDefs.get(code));
    const n = (code: string) => numeric(v(code));
    const periodEnd = day(v(Q.periodEnd));
    if (!periodEnd) { errors.push(`${nameOf.get(id) ?? id} has no quarter end.`); continue; }
    if (periodEnd > asOf) continue;
    inputs.push({
      id, name: nameOf.get(id) ?? periodEnd, periodEnd, filed: day(v(Q.filed)), form: str(v(Q.form)),
      interestIncome: n(Q.interestIncome), pikIncome: n(Q.pikIncome), dividendIncome: n(Q.dividendIncome), feeIncome: n(Q.feeIncome),
      interestExpense: n(Q.interestExpense), baseFee: n(Q.baseFee), incentiveFee: n(Q.incentiveFee), feeWaiver: n(Q.feeWaiver),
      adminExpense: n(Q.adminExpense), otherExpense: n(Q.otherExpense), taxExpense: n(Q.taxExpense),
      realizedGain: n(Q.realizedGain), unrealizedChange: n(Q.unrealizedChange), cgIncentiveFee: n(Q.cgIncentiveFee),
      totalAssets: n(Q.totalAssets), investmentsFv: n(Q.investmentsFv), investmentsCost: n(Q.investmentsCost), cash: n(Q.cash),
      netAssets: n(Q.netAssets), debt: n(Q.debt), sbaDebt: n(Q.sbaDebt), preferred: n(Q.preferred),
      sharesOutstanding: n(Q.sharesOutstanding), weightedShares: n(Q.weightedShares), sharePrice: n(Q.sharePrice),
      sharesIssued: n(Q.sharesIssued), issueProceeds: n(Q.issueProceeds), sharesRepurchased: n(Q.sharesRepurchased), repurchaseCost: n(Q.repurchaseCost),
      divBasePs: n(Q.divBasePs), divSupplementalPs: n(Q.divSupplementalPs), divSpecialPs: n(Q.divSpecialPs),
      portfolioCompanies: n(Q.portfolioCompanies), debtYieldCostPct: n(Q.debtYieldCostPct), firstLienPct: n(Q.firstLienPct),
      floatingRatePct: n(Q.floatingRatePct), nonAccrualCost: n(Q.nonAccrualCost), nonAccrualFv: n(Q.nonAccrualFv),
      newCommitments: n(Q.newCommitments), fundings: n(Q.fundings), repayments: n(Q.repayments),
      taxableIncome: n(Q.taxableIncome), capGainNetIncome: n(Q.capGainNetIncome), spillover: n(Q.spillover),
      charOrdinaryPct: n(Q.charOrdinaryPct), charQualifiedPct: n(Q.charQualifiedPct), charCapGainPct: n(Q.charCapGainPct), charRocPct: n(Q.charRocPct),
      qualifyingAssetsPct: n(Q.qualifyingAssetsPct), ricGoodIncomePct: n(Q.ricGoodIncomePct), ricDiversifiedPct: n(Q.ricDiversifiedPct),
      ricLargestIssuerPct: n(Q.ricLargestIssuerPct),
    });
  }
  inputs.sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  // The quarter before the eight shown is read only for their opening balances.
  const derived = deriveQuarters(inputs.slice(-(BDC_QUARTERS + 1)), terms);
  const quarters = derived.length > BDC_QUARTERS ? derived.slice(1) : derived;
  const latest = quarters[quarters.length - 1] ?? null;

  const F = BDC_ATTR.financing;
  const C = BDC_ATTR.facility;
  const instruments: InstrumentInput[] = [
    ...financingIds.map((id): InstrumentInput => {
      const v = (code: string) => read(finValues, id, finDefs.get(code));
      return {
        id, name: nameOf.get(id) ?? 'Financing', domain: 'BDC_FINANCING',
        type: str(v(F.type)), secured: bool(v(F.secured)), inAssetCoverage: bool(v(F.inAssetCoverage)), holder: str(v(F.holder)),
        commitment: numeric(v(F.commitment)), outstanding: numeric(v(F.outstanding)), borrowingBase: null,
        rateType: str(v(F.rateType)), couponPct: numeric(v(F.couponPct)), benchmark: str(v(F.benchmark)), spreadBps: numeric(v(F.spreadBps)),
        issued: day(v(F.issued)), maturity: day(v(F.maturity)), rating: str(v(F.rating)),
      };
    }),
    ...facilityIds.map((id): InstrumentInput => {
      const v = (code: string) => read(facValues, id, facDefs.get(code));
      return {
        id, name: nameOf.get(id) ?? 'Credit facility', domain: 'CREDIT_FACILITY',
        type: str(v(C.type)), secured: true, inAssetCoverage: true, holder: str(v(C.holder)),
        commitment: numeric(v(C.commitment)), outstanding: numeric(v(C.outstanding)), borrowingBase: numeric(v(C.borrowingBase)),
        rateType: 'FLOATING', couponPct: null, benchmark: str(v(C.benchmark)), spreadBps: numeric(v(C.spreadBps)),
        issued: null, maturity: day(v(C.maturity)), rating: null,
      };
    }),
  ];
  const capital = capitalStructure(instruments, latest, terms, asOf);
  const years = taxYears(quarters, terms);
  const tests = regulatoryTests(...(await loadTestResults(supabase, row.id, asOf, knowledge, errors)), quarters);
  const flags = bdcFlags(quarters, capital, years, tests);
  if (!quarters.length) errors.push('No quarter is on file for this BDC at the As Of date.');
  const liquidity = liquidityOf(capital, latest, numeric(f(A.unfundedCommitments)));
  return { asOfDate: asOf, knowledgeDate: knowledge, fund, quarters, latest, capital, taxYears: years, returns: returnPeriods(quarters), liquidity, tests, flags, errors };
}

/**
 * The BDC test rules the caller can read and each one's latest result for the fund on or before
 * the As Of date, known by the Knowledge date. A failed read leaves the tests unscored and says so.
 */
async function loadTestResults(
  supabase: SupabaseClient, fundId: string, asOf: string, knowledge: string, errors: string[],
): Promise<[TestRuleInput[], TestResultInput[]]> {
  const compliance = supabase.schema('compliance');
  const { data: ruleRows, error: ruleError } = await compliance
    .from('rules')
    .select('id, rule_code, rule_name, description, client_id, metadata')
    .eq('is_active', true)
    .not('metadata->>bdc_test', 'is', null);
  if (ruleError) { errors.push(`The RIC and BDC test rules could not be read: ${ruleError.message}`); return [[], []]; }
  if (!ruleRows?.length) return [[], []];
  const ids = ruleRows.map((r) => r.id as string);
  const [{ data: versions }, { data: latest, error: resultError }] = await Promise.all([
    compliance.from('rule_versions').select('rule_id, version_number, limit_direction').in('rule_id', ids).eq('is_active', true),
    compliance.rpc('latest_results_as_of', { p_rule_ids: ids, p_as_of_date: asOf, p_knowledge_date: knowledge }),
  ]);
  if (resultError) errors.push(`The RIC and BDC test results could not be read: ${resultError.message}`);
  const direction = new Map<string, 'MIN' | 'MAX'>();
  for (const v of [...(versions ?? [])].sort((a, b) => a.version_number - b.version_number)) direction.set(v.rule_id, v.limit_direction === 'MAX' ? 'MAX' : 'MIN');
  const rules: TestRuleInput[] = ruleRows.map((r) => ({
    id: r.id, code: r.rule_code, name: r.rule_name, description: r.description ?? null, clientId: r.client_id ?? null,
    metadata: (r.metadata ?? null) as Record<string, unknown> | null, direction: direction.get(r.id) ?? 'MIN',
  }));
  const rows = ((Array.isArray(latest) ? latest : []) as Array<Record<string, any>>)
    .filter((r) => r.anchor_entity_id === fundId && r.group_by_value == null);
  // The amounts each result was worked out from are kept in its detail.
  // The amounts each result was worked out from are kept in its detail, in the order of the rule
  // version's lines on each side; each line names the quarter figure it read.
  const detail = new Map<string, any>();
  const lines = new Map<string, Array<{ side: string; attribute_code: string | null }>>();
  if (rows.length) {
    const [{ data: details }, { data: lineRows }] = await Promise.all([
      compliance.from('rule_evaluation_results').select('id, detail').in('id', rows.map((r) => r.id)),
      compliance.from('rule_measure_lines').select('rule_version_id, side, line_order, attribute_code')
        .in('rule_version_id', [...new Set(rows.map((r) => r.rule_version_id))]).order('line_order'),
    ]);
    for (const d of details ?? []) detail.set(d.id, d.detail);
    for (const l of lineRows ?? []) lines.set(l.rule_version_id, [...(lines.get(l.rule_version_id) ?? []), l]);
  }
  const withAttributes = (versionId: string, terms: Array<Record<string, any>>) => {
    const seen = { numerator: 0, denominator: 0 } as Record<string, number>;
    return terms.map((t) => {
      const side = t.side === 'denominator' ? 'denominator' : 'numerator';
      const line = (lines.get(versionId) ?? []).filter((l) => l.side === side.toUpperCase())[seen[side]++];
      return { ...t, attributeCode: line?.attribute_code ?? null };
    });
  };
  const results: TestResultInput[] = rows
    .map((r) => ({
      id: r.id, ruleId: r.rule_id, asOfDate: String(r.as_of_date).slice(0, 10), evaluatedAt: r.evaluated_at ?? null,
      computed: num(r.computed_value), soft: num(r.soft_limit_value), hard: num(r.hard_limit_value),
      direction: r.limit_direction ?? null, status: r.status ?? null,
      terms: Array.isArray(detail.get(r.id)?.terms) ? withAttributes(r.rule_version_id, detail.get(r.id).terms) : null,
    }));
  return [rules, results];
}

const num = (v: unknown): number | null => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
