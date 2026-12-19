/**
 * Loads one private equity investment for `peInvestment` (see private-equity/investment.ts for what is
 * worked out), at the caller's As Of and Knowledge dates, through the shared readers only.
 *
 *   a class (SECURITY) or a deal -> the portfolio company (SECURITY_ISSUER, or DEAL_ISSUER)
 *   the company -> its classes (SECURITY_ISSUER) -> our positions (POSITION_SECURITY -> POSITION_FUND)
 *                                                   and everyone else's holdings (CAPSTACK_HOLDER_SECURITY)
 *               -> its plan lines (CAPPLAN_ISSUER, each optionally CAPPLAN_SECURITY, a takeout CAPPLAN_FUNDED_BY)
 *               -> its reported quarterly statements (STATEMENT_ISSUER), for the balance sheet
 *   our positions -> their cash flows (POSITION_CASHFLOW), settled to the As Of date
 *   the company -> its deal (DEAL_ISSUER), preferring a private equity one
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant, links, loadEntities, numeric, read, text, type ValueRow } from './fund-surface';
import { defsFor, inChunks, values } from './performance-store';
import { classifyFlow } from './security-book';
import { KIND_RANK, NO_OVERRIDES, type ClassInput, type HolderInput, type PlanLine, type PlanOverrides } from './private-equity/engine';
import { buildPeInvestment, classKind, holderKind, kindForRole, planKind, type ActualFlowInput, type CompanyMeta, type DealMeta, type FundMeta, type PeInvestment, type PeStatementLine, type PeStatementsInput } from './private-equity/investment';
import { readStatementSeries } from './borrower-financials-store';
import { projectStatementBook, statementAttributesFromRegister } from './statement-book';

const REL = {
  issuer: 'SECURITY_ISSUER', dealIssuer: 'DEAL_ISSUER', position: 'POSITION_SECURITY', positionFund: 'POSITION_FUND', cashFlow: 'POSITION_CASHFLOW',
  holding: 'CAPSTACK_HOLDER_SECURITY', planIssuer: 'CAPPLAN_ISSUER', planSecurity: 'CAPPLAN_SECURITY', planFundedBy: 'CAPPLAN_FUNDED_BY',
} as const;

/** The attribute each field is read from. The surface binds each value it shows to the same code. */
export const PE_ATTR = {
  company: {
    ebitda: 'PE_LTM_EBITDA', multiple: 'PE_EV_MULTIPLE', ev: 'PE_ENTERPRISE_VALUE', cash: 'PE_CASH_BALANCE', entryDate: 'PE_ENTRY_DATE', entryEv: 'PE_ENTRY_ENTERPRISE_VALUE',
    sector: 'SECTOR', country: 'COUNTRY', currency: 'CURRENCY',
  },
  class: {
    kind: 'PE_CLASS_KIND', rank: 'PE_CLASS_RANK', units: 'PE_UNITS_OUTSTANDING', issuePrice: 'PE_ISSUE_PRICE', prefRate: 'PE_PREF_RATE_PCT', accrualStart: 'PE_PREF_ACCRUAL_START',
    liqPref: 'PE_LIQ_PREF_MULTIPLE', participating: 'PE_PARTICIPATING', conversion: 'PE_CONVERSION_RATIO', strike: 'PE_STRIKE_PRICE', vested: 'PE_VESTED_PCT',
    principal: 'CURRENT_OUTSTANDING_AMOUNT', coupon: 'COUPON_RATE', pik: 'PIK_TOGGLE_FLAG', maturity: 'MATURITY_DATE', price: 'PRICE', instrumentType: 'INSTRUMENT_TYPE',
  },
  holding: { name: 'CAPSTACK_HOLDER_NAME', kind: 'CAPSTACK_HOLDER_KIND', units: 'CAPSTACK_HOLDER_UNITS', cost: 'CAPSTACK_HOLDER_COST', note: 'CAPSTACK_HOLDER_NOTE' },
  plan: { date: 'CAPPLAN_DATE', kind: 'CAPPLAN_KIND', amount: 'CAPPLAN_AMOUNT', ev: 'CAPPLAN_ENTERPRISE_VALUE', ebitda: 'CAPPLAN_EBITDA', multiple: 'CAPPLAN_EV_MULTIPLE', sold: 'CAPPLAN_SOLD_PCT', note: 'CAPPLAN_NOTE' },
  position: { units: ['SHARES_HELD', 'QUANTITY'], par: 'FUNDED_PAR_AMOUNT', cost: ['POSITION_COST', 'COST_BASIS'], fairValue: ['MARKET_VALUE', 'CURRENT_VALUE'], hypothetical: 'POSITION_IS_HYPOTHETICAL' },
  fund: { role: 'FUND_VEHICLE_ROLE' },
  deal: { stage: 'DEAL_STAGE', strategy: 'DEAL_STRATEGY', targetClose: 'DEAL_TARGET_CLOSE_DATE' },
  cashFlow: { amount: 'AMOUNT', date: 'CASHFLOW_DATE', type: 'CASHFLOW_TYPE', status: 'PAYMENT_STATUS', holder: 'CASHFLOW_INVESTOR_AMOUNT' },
} as const;

const day = (row: ValueRow | undefined) => { const t = text(row); return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null; };
const bool = (row: ValueRow | undefined) => /^(true|t|1|yes|y)$/i.test(text(row));
const str = (row: ValueRow | undefined) => text(row) || null;

/** Page changes to the plan, from the query's JSON: numbers and a date only, anything else ignored. */
export function peOverrides(raw: Record<string, unknown> | null | undefined): PlanOverrides {
  const n = (k: string) => { const v = raw?.[k]; const x = typeof v === 'string' && v.trim() ? Number(v) : v; return typeof x === 'number' && Number.isFinite(x) ? x : null; };
  const d = typeof raw?.exitDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.exitDate) ? raw.exitDate : null;
  return { exitMultiple: n('exitMultiple'), exitEbitda: n('exitEbitda'), exitDate: d, partialSoldPct: n('partialSoldPct') };
}

export async function loadPeInvestment(
  supabase: SupabaseClient,
  args: { securityId?: string | null; dealId?: string | null; asOfDate?: string | null; knowledgeDate?: string | null; scenario?: Record<string, unknown> | null },
): Promise<PeInvestment> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const tie = [asOf, knowledge] as const;
  const page = args.scenario ? peOverrides(args.scenario) : NO_OVERRIDES;
  const securityId = args.securityId ?? null;
  const none = () => buildPeInvestment({ asOfDate: asOf, securityId, company: null, deal: null, classes: [], holders: [], plan: [], actual: [], funds: [], page });

  // ---------- the company ----------
  let companyId: string | null = null;
  if (securityId) companyId = (await links(supabase, REL.issuer, 'parent_entity_id', [securityId], ...tie))[0]?.child_entity_id ?? null;
  else if (args.dealId) companyId = (await links(supabase, REL.dealIssuer, 'parent_entity_id', [args.dealId], ...tie))[0]?.child_entity_id ?? null;
  if (!companyId) return none();

  const C = PE_ATTR.company;
  const K = PE_ATTR.class;
  const H = PE_ATTR.holding;
  const L = PE_ATTR.plan;
  const P = PE_ATTR.position;
  const F = PE_ATTR.cashFlow;
  const [classRels, planRels, dealRels, defs] = await Promise.all([
    links(supabase, REL.issuer, 'child_entity_id', [companyId], ...tie),
    links(supabase, REL.planIssuer, 'child_entity_id', [companyId], ...tie),
    links(supabase, REL.dealIssuer, 'child_entity_id', [companyId], ...tie),
    defsFor(supabase, [...new Set([
      ...Object.values(C), ...Object.values(K), ...Object.values(H), ...Object.values(L), ...P.units, P.par, ...P.cost, ...P.fairValue, P.hypothetical,
      PE_ATTR.fund.role, ...Object.values(PE_ATTR.deal), ...Object.values(F),
    ])]),
  ]);
  const pick = (codes: readonly string[]) => new Map([...defs].filter(([code]) => codes.includes(code)));
  const classIdsAll = [...new Set(classRels.map((r) => r.parent_entity_id))];
  const lineIds = [...new Set(planRels.map((r) => r.parent_entity_id))];
  const dealIds = [...new Set([...(args.dealId ? [args.dealId] : []), ...dealRels.map((r) => r.parent_entity_id)])];

  const [named, companyValues, classValues, lineValues, lineClassRels, lineFundedRels, dealValues, positionRels, holdingRels, statements] = await Promise.all([
    loadEntities(supabase, [companyId, ...classIdsAll, ...lineIds, ...dealIds]),
    values(supabase, [companyId], pick(Object.values(C)), ...tie),
    values(supabase, classIdsAll, pick(Object.values(K)), ...tie),
    values(supabase, lineIds, pick(Object.values(L)), ...tie),
    lineIds.length ? links(supabase, REL.planSecurity, 'parent_entity_id', lineIds, ...tie) : Promise.resolve([]),
    lineIds.length ? links(supabase, REL.planFundedBy, 'parent_entity_id', lineIds, ...tie) : Promise.resolve([]),
    values(supabase, dealIds, pick(Object.values(PE_ATTR.deal)), ...tie),
    inChunks(classIdsAll, 200, (chunk) => links(supabase, REL.position, 'child_entity_id', chunk, ...tie)),
    inChunks(classIdsAll, 200, (chunk) => links(supabase, REL.holding, 'child_entity_id', chunk, ...tie)),
    readBalanceSheets(supabase, companyId, asOf, knowledge),
  ]);
  const nameOf = new Map(named.map((e) => [e.id, e]));
  const cv = (code: string) => read(companyValues, companyId!, defs.get(code));

  // ---------- the classes: a security of the company with a PE class kind (or an instrument type that reads as one) ----------
  // A class reads as its own name on the company's pages: "Corvane Industrial Software Common Units" shows as "Common Units".
  const companyName = nameOf.get(companyId)?.entity_name ?? '';
  // A class or plan line is named after the company ("Corvane ... Common Units", "Corvane ...: Exit"); the page already shows the company.
  const short = (name: string) => {
    if (!companyName || !name.startsWith(companyName) || name.length <= companyName.length + 2) return name;
    const rest = name.slice(companyName.length);
    return rest.startsWith(': ') ? rest.slice(2) : rest.startsWith(' ') ? rest.slice(1) : name;
  };
  const classes: ClassInput[] = [];
  for (const id of classIdsAll) {
    const v = (code: string) => read(classValues, id, defs.get(code));
    const kind = classKind(str(v(K.kind)), str(v(K.instrumentType)));
    if (!kind || (!str(v(K.kind)) && !numeric(v(K.units)) && !numeric(v(K.principal)))) continue;
    classes.push({
      id, code: nameOf.get(id)?.entity_code ?? id, name: short(nameOf.get(id)?.entity_name ?? id), kind, rank: numeric(v(K.rank)) ?? KIND_RANK[kind],
      principal: numeric(v(K.principal)), couponPct: numeric(v(K.coupon)), pik: bool(v(K.pik)), maturity: day(v(K.maturity)),
      units: numeric(v(K.units)), issuePrice: numeric(v(K.issuePrice)), prefRatePct: numeric(v(K.prefRate)), accrualStart: day(v(K.accrualStart)),
      liqPrefMultiple: numeric(v(K.liqPref)), participating: bool(v(K.participating)), conversionRatio: numeric(v(K.conversion)),
      strikePrice: numeric(v(K.strike)), vestedPct: numeric(v(K.vested)), price: numeric(v(K.price)),
    });
  }
  const classIds = new Set(classes.map((c) => c.id));

  // ---------- who holds each class ----------
  const positionIds = [...new Set(positionRels.filter((r) => classIds.has(r.child_entity_id)).map((r) => r.parent_entity_id))];
  const holdingIds = [...new Set(holdingRels.filter((r) => classIds.has(r.child_entity_id)).map((r) => r.parent_entity_id))];
  const [fundRels, positionValues, holdingValues, flowRels] = await Promise.all([
    inChunks(positionIds, 500, (chunk) => links(supabase, REL.positionFund, 'parent_entity_id', chunk, ...tie)),
    values(supabase, positionIds, pick([...P.units, P.par, ...P.cost, ...P.fairValue, P.hypothetical]), ...tie),
    values(supabase, holdingIds, pick(Object.values(H)), ...tie),
    inChunks(positionIds, 500, (chunk) => links(supabase, REL.cashFlow, 'parent_entity_id', chunk, ...tie)),
  ]);
  const fundOf = new Map(fundRels.map((r) => [r.parent_entity_id, r.child_entity_id]));
  const fundIds = [...new Set(fundOf.values())];
  const flowIds = [...new Set(flowRels.map((r) => r.child_entity_id))];
  const [named2, fundValues, flowValues] = await Promise.all([
    loadEntities(supabase, [...fundIds, ...positionIds, ...holdingIds, ...flowIds]),
    values(supabase, fundIds, pick([PE_ATTR.fund.role]), ...tie),
    values(supabase, flowIds, pick(Object.values(F)), ...tie),
  ]);
  const name2 = new Map(named2.map((e) => [e.id, e]));
  const first = (map: Map<string, ValueRow>, id: string, codes: readonly string[]) => { for (const c of codes) { const n = numeric(read(map, id, defs.get(c))); if (n != null) return n; } return null; };
  const classOfPosition = new Map(positionRels.map((r) => [r.parent_entity_id, r.child_entity_id]));
  const classOfHolding = new Map(holdingRels.map((r) => [r.parent_entity_id, r.child_entity_id]));
  const kindOfClass = new Map(classes.map((c) => [c.id, c.kind]));
  const funds: FundMeta[] = fundIds.map((id) => ({ id, name: name2.get(id)?.entity_name ?? id, role: str(read(fundValues, id, defs.get(PE_ATTR.fund.role))) }));
  const fundMeta = new Map(funds.map((f) => [f.id, f]));

  const holders: HolderInput[] = [
    ...positionIds.map((id): HolderInput => {
      const classId = classOfPosition.get(id)!;
      const debt = ['SENIOR_DEBT', 'BOND', 'BRIDGE'].includes(kindOfClass.get(classId) ?? '');
      const fundId = fundOf.get(id) ?? null;
      const units = debt ? (numeric(read(positionValues, id, defs.get(P.par))) ?? first(positionValues, id, P.units) ?? 0) : (first(positionValues, id, P.units) ?? 0);
      return {
        id, source: 'POSITION', classId, name: name2.get(id)?.entity_name ?? id, kind: kindForRole(fundId ? fundMeta.get(fundId)?.role ?? null : null),
        fundId, fundName: fundId ? fundMeta.get(fundId)?.name ?? null : null, units, cost: first(positionValues, id, P.cost), fairValue: first(positionValues, id, P.fairValue),
        hypothetical: bool(read(positionValues, id, defs.get(P.hypothetical))),
      };
    }),
    ...holdingIds.map((id): HolderInput => {
      const hv = (code: string) => read(holdingValues, id, defs.get(code));
      return {
        id, source: 'HOLDING', classId: classOfHolding.get(id)!, name: str(hv(H.name)) ?? name2.get(id)?.entity_name ?? id, kind: holderKind(str(hv(H.kind))),
        fundId: null, fundName: null, units: numeric(hv(H.units)) ?? 0, cost: numeric(hv(H.cost)), fairValue: null, hypothetical: false,
      };
    }),
  ];

  // ---------- the plan ----------
  const lineClass = new Map(lineClassRels.map((r) => [r.parent_entity_id, r.child_entity_id]));
  const lineFundedBy = new Map(lineFundedRels.map((r) => [r.parent_entity_id, r.child_entity_id]));
  const plan: PlanLine[] = [];
  for (const id of lineIds) {
    const lv = (code: string) => read(lineValues, id, defs.get(code));
    const kind = planKind(str(lv(L.kind)));
    const date = day(lv(L.date));
    if (!kind || !date) continue;
    plan.push({
      id, name: short(nameOf.get(id)?.entity_name ?? id), date, kind, amount: numeric(lv(L.amount)), classId: lineClass.get(id) ?? null, fundedById: lineFundedBy.get(id) ?? null,
      enterpriseValue: numeric(lv(L.ev)), ebitda: numeric(lv(L.ebitda)), multiple: numeric(lv(L.multiple)), soldPct: numeric(lv(L.sold)), note: str(lv(L.note)),
    });
  }

  // ---------- the flows already made ----------
  const positionOfFlow = new Map(flowRels.map((r) => [r.child_entity_id, r.parent_entity_id]));
  const actual: ActualFlowInput[] = flowIds.map((id) => {
    const fv = (code: string) => read(flowValues, id, defs.get(code));
    const input = { id, name: name2.get(id)?.entity_name ?? id, positionId: positionOfFlow.get(id) ?? '', date: day(fv(F.date)) ?? '', type: text(fv(F.type)).toUpperCase(), amount: numeric(fv(F.amount)), holderAmount: numeric(fv(F.holder)), status: str(fv(F.status)), face: null };
    return { id, name: input.name, positionId: input.positionId, date: input.date, type: input.type, signed: classifyFlow(input).signed };
  }).filter((f) => f.date);

  // ---------- the company and its deal ----------
  const company: CompanyMeta = {
    id: companyId, code: nameOf.get(companyId)?.entity_code ?? companyId, name: nameOf.get(companyId)?.entity_name ?? 'Company',
    sector: str(cv(C.sector)), country: str(cv(C.country)), currency: str(cv(C.currency)),
    ltmEbitda: numeric(cv(C.ebitda)), evMultiple: numeric(cv(C.multiple)), enterpriseValue: numeric(cv(C.ev)), cash: numeric(cv(C.cash)),
    entryDate: day(cv(C.entryDate)), entryEnterpriseValue: numeric(cv(C.entryEv)), ebitdaGrowthPct: null,
  };
  const dealOf = (id: string): DealMeta => ({ id, name: nameOf.get(id)?.entity_name ?? id, stage: str(read(dealValues, id, defs.get(PE_ATTR.deal.stage))), strategy: str(read(dealValues, id, defs.get(PE_ATTR.deal.strategy))), targetClose: day(read(dealValues, id, defs.get(PE_ATTR.deal.targetClose))) });
  const dealId = args.dealId ?? dealIds.find((id) => (str(read(dealValues, id, defs.get(PE_ATTR.deal.strategy))) ?? '').toUpperCase() === 'PRIVATE_EQUITY') ?? dealIds[0] ?? null;

  return buildPeInvestment({ asOfDate: asOf, securityId, company, deal: dealId ? dealOf(dealId) : null, classes, holders, plan, actual, funds, page, statements });
}

/** Quarter ends shown on the balance sheet, newest first. */
const BALANCE_QUARTERS = 5;
const SECTION_OF: Record<string, PeStatementLine['section']> = {
  STATEMENT_CASH: 'Assets', STATEMENT_AR: 'Assets', STATEMENT_PREPAID: 'Assets', STATEMENT_CURRENT_ASSETS: 'Assets', STATEMENT_PPE: 'Assets', STATEMENT_GOODWILL: 'Assets', STATEMENT_TOTAL_ASSETS: 'Assets',
  STATEMENT_AP: 'Liabilities', STATEMENT_ACCRUED: 'Liabilities', STATEMENT_DEFERRED: 'Liabilities', STATEMENT_CURRENT_LIABILITIES: 'Liabilities', STATEMENT_DEBT: 'Liabilities', STATEMENT_TOTAL_LIABILITIES: 'Liabilities',
  STATEMENT_CONTRIBUTED: 'Equity', STATEMENT_RETAINED: 'Equity', STATEMENT_TOTAL_EQUITY: 'Equity', STATEMENT_TOTAL_LIABILITIES_EQUITY: 'Equity', STATEMENT_BALANCE_CHECK: 'Check',
};
const LINE_ORDER = Object.keys(SECTION_OF);

/**
 * The company's balance sheet at its last few reported quarter ends, as the deal's Financials tab reads
 * the same statements (readStatementSeries + the statement book, which works out the totals). Null when
 * the company has no reported quarters by the As Of date.
 */
async function readBalanceSheets(supabase: SupabaseClient, companyId: string, asOf: string, knowledge: string): Promise<PeStatementsInput | null> {
  const series = await readStatementSeries(supabase, companyId, asOf, knowledge);
  if (!series.periods.length) return null;
  const attributes = statementAttributesFromRegister(series.register);
  const book = projectStatementBook(series.periods, attributes, asOf, 'quarter');
  const actual = book.columns.filter((c) => c.actual && c.end <= asOf).slice(-BALANCE_QUARTERS).reverse();
  if (!actual.length) return null;
  const nameOf = new Map(attributes.map((a) => [a.code, a]));
  const lines: PeStatementLine[] = LINE_ORDER.filter((code) => nameOf.has(code)).map((code) => {
    const a = nameOf.get(code)!;
    return { code, name: a.name, section: SECTION_OF[code], role: a.role, indent: a.indent, derived: Boolean(a.formula), values: actual.map((c) => c.values[code] ?? null) };
  });
  return {
    columns: actual.map((c) => ({ end: c.end, statementId: c.entityId ?? null, statementName: c.entityName ?? null })),
    lines,
    ltm: { end: book.pinned?.end ?? null, revenue: book.pinned?.values.STATEMENT_REVENUE ?? null, ebitda: book.pinned?.values.STATEMENT_EBITDA ?? null },
  };
}
