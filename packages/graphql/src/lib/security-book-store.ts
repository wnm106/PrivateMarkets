/**
 * Loads one security for `securityBook` (see security-book.ts for what is worked out from it).
 *
 * Reads go through the shared helpers only (links, values, loadEntities), with the caller's As Of
 * and Knowledge dates: a value as it stood on the As Of date and as known at the Knowledge date, a
 * link when it is in force then. History is the same read at each quarter end before the As Of date.
 *
 * Which surface a security opens on (loan, bond, equity or an interest in a fund) is decided by the
 * SECURITY_SURFACE handoffs in the database (supabase/seed/security_handoff.sql). The surface passes
 * its asset class here, so the book works out the measures that surface shows.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant, links, loadEntities, numeric, read, text, valuesFor, type Def, type ValueRow } from './fund-surface';
import { defsFor, inChunks, neighbours, values } from './performance-store';
import { INDUSTRY_ATTRIBUTE } from './industry';
import {
  cashFlowRows, concentrationOf, debtRisk, equityRisk, fundInterest, historyDates, positionRows, quarterFlows, returnsOf, securityFlags, totalsOf,
  ASSET_CLASSES,
  type AssetClass, type AttrValue, type CashFlowInput, type HistoryPoint, type HoldingInput, type IssuerExposure, type PositionInput, type SecurityBook, type StatementInput,
} from './security-book';

/** How many quarter ends of history the book reads before the As Of date. */
export const SECURITY_HISTORY_QUARTERS = 12;
/** Other securities of the same issuer read for the issuer exposure. */
const ISSUER_SIBLINGS = 30;

const REL = {
  position: 'POSITION_SECURITY', positionFund: 'POSITION_FUND', cashFlow: 'POSITION_CASHFLOW', issuer: 'SECURITY_ISSUER',
  tranche: 'TRANCHE_SECURITY', trancheDeal: 'TRANCHE_DEAL', deal: 'DEAL_SECURITY',
  statement: 'FIS_SECURITY', holding: 'LTH_STATEMENT',
} as const;

/** The attribute each field is read from. The surfaces bind each value they show to the same code. */
export const SECURITY_ATTR = {
  security: {
    currency: 'CURRENCY', coupon: 'COUPON_RATE', spread: 'SPREAD_BPS', fixed: 'IS_FIXED_RATE', maturity: 'MATURITY_DATE',
    frequency: 'INTEREST_PAYMENT_FREQUENCY', price: 'PRICE', priceDate: 'PRICE_DATE', lien: 'LIEN_PRIORITY', pik: 'PIK_TOGGLE_FLAG',
    pikMargin: 'PIK_MARGIN', covLite: 'IS_COV_LITE', revolver: 'IS_REVOLVER', delayedDraw: 'IS_DELAYED_DRAW', defaulted: 'IS_DEFAULTED',
    deferring: 'IS_DEFERRING_INTEREST', ccc: 'CLO_IS_CCC', instrumentType: 'INSTRUMENT_TYPE', sharesOutstanding: 'VOTING_SHARES_OUTSTANDING',
    moodys: 'CLO_MOODYS_FACILITY_RATING', sp: 'CLO_SP_FACILITY_RATING', fitch: 'CLO_FITCH_FACILITY_RATING', cfr: 'CLO_MOODYS_CFR',
    outlook: 'CLO_RATING_OUTLOOK', recovery: 'CLO_MOODYS_RECOVERY_RATE', spRecovery: 'CLO_SP_RECOVERY_RATE',
  },
  /** Debt analytics a record may carry; each one on file wins over the one worked out here. */
  debtOnFile: ['YIELD_TO_MATURITY', 'CURRENT_YIELD', 'SPREAD_TO_MATURITY_BPS', 'MACAULAY_DURATION', 'MODIFIED_DURATION', 'CONVEXITY', 'DV01', 'YIELD_TO_WORST', 'SPREAD_DURATION', 'Z_SPREAD_BPS', 'OAS_BPS'],
  /** Equity analytics a record may carry. */
  equityOnFile: ['ANNUALIZED_VOLATILITY', 'MAX_DRAWDOWN', 'BETA', 'PE_RATIO', 'PB_RATIO', 'EV_EBITDA', 'DIVIDEND_YIELD', 'VAR_1D_95', 'SHARPE_RATIO'],
  position: {
    fairValue: ['MARKET_VALUE', 'CURRENT_VALUE'], par: 'FUNDED_PAR_AMOUNT', unfunded: 'UNFUNDED_COMMITMENT_AMOUNT', commitment: 'OCIO_COMMITMENT_AMOUNT',
    cost: ['POSITION_COST', 'COST_BASIS', 'ACCT_GAAP_COST'], price: ['FAIR_MARKET_PRICE', 'POSITION_MARK'], shares: ['SHARES_HELD', 'QUANTITY'],
    income: 'POSITION_INCOME', realized: 'POSITION_REALIZED_GAIN', accrued: 'ACCRUED_CASH_INTEREST_AMOUNT', irr: ['POSITION_IRR_ITD', 'POSITION_GROSS_IRR'],
    moic: 'POSITION_MOIC_ITD', nonAccrual: 'IS_NON_ACCRUAL', tradeDate: 'TRADE_DATE', hypothetical: 'POSITION_IS_HYPOTHETICAL',
    gaapMode: 'ACCT_GAAP_MODE', cashMode: 'ACCT_CASH_MODE', valuationLevel: 'VALUATION_HIERARCHY_LEVEL', leverage: ['COLLATERAL_TOTAL_LEVERAGE', 'POSITION_LEVERAGE'],
  },
  cashFlow: { amount: 'AMOUNT', date: 'CASHFLOW_DATE', type: 'CASHFLOW_TYPE', status: 'PAYMENT_STATUS', holder: 'CASHFLOW_INVESTOR_AMOUNT', face: 'CASHFLOW_FACE_AMOUNT' },
  issuer: { sector: 'SECTOR', country: 'COUNTRY', industry: INDUSTRY_ATTRIBUTE },
  statement: {
    periodEnd: 'FIS_PERIOD_END', received: 'FIS_RECEIVED_DATE', kind: 'FIS_STATEMENT_TYPE', beginning: 'FIS_BEGINNING_NAV', contributions: 'FIS_CONTRIBUTIONS',
    distributions: 'FIS_DISTRIBUTIONS', managementFees: 'FIS_MANAGEMENT_FEES', expenses: 'FIS_FUND_EXPENSES', income: 'FIS_NET_INVESTMENT_INCOME',
    realized: 'FIS_REALIZED_GAIN', unrealized: 'FIS_UNREALIZED_GAIN', carry: 'FIS_CARRIED_INTEREST', ending: 'FIS_ENDING_NAV', commitment: 'FIS_COMMITMENT',
    unfunded: 'FIS_UNFUNDED', contributedItd: 'FIS_CONTRIBUTED_ITD', distributedItd: 'FIS_DISTRIBUTED_ITD', fundNav: 'FIS_FUND_NAV', gpIrr: 'FIS_GP_NET_IRR', gpTvpi: 'FIS_GP_NET_TVPI',
  },
  holding: {
    sector: 'LTH_SECTOR', geography: 'LTH_GEOGRAPHY', assetType: 'LTH_ASSET_TYPE', fundFairValue: 'LTH_FAIR_VALUE', fundCost: 'LTH_COST',
    invested: 'LTH_INVESTMENT_DATE', status: 'LTH_STATUS', netLeverage: 'LTH_NET_LEVERAGE',
  },
} as const;

const P = SECURITY_ATTR.position;
const POSITION_CODES = [
  ...P.fairValue, P.par, P.unfunded, P.commitment, ...P.cost, ...P.price, ...P.shares, P.income, P.realized, P.accrued, ...P.irr, P.moic,
  P.nonAccrual, P.tradeDate, P.hypothetical, P.gaapMode, P.cashMode, P.valuationLevel, ...P.leverage,
];
const HISTORY_CODES = [...P.fairValue, P.par, ...P.price];

const day = (row: ValueRow | undefined) => { const t = text(row); return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null; };
const bool = (row: ValueRow | undefined) => { const t = text(row).toLowerCase(); return t ? /^(true|t|1|yes|y)$/.test(t) : null; };
const str = (row: ValueRow | undefined) => text(row) || null;

interface AttrDef { id: string; code: string; name: string; dataType: string | null; listCode: string | null }

async function securityAttributes(supabase: SupabaseClient): Promise<AttrDef[]> {
  const { data, error } = await supabase.from('attribute_register')
    .select('id, attribute_code, attribute_name, data_type, reference_list_code')
    .eq('domain_code', 'SECURITY')
    .limit(2000);
  if (error) throw new Error(error.message);
  return (data || []).map((row) => ({
    id: row.id as string, code: row.attribute_code as string, name: (row.attribute_name as string) || (row.attribute_code as string),
    dataType: (row.data_type as string) ?? null, listCode: (row.reference_list_code as string) ?? null,
  }));
}

/** value_code to label for each reference list named. */
async function listLabels(supabase: SupabaseClient, listCodes: string[]): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  if (!listCodes.length) return out;
  const { data: lists, error } = await supabase.from('reference_lists').select('id, list_code').in('list_code', listCodes);
  if (error) throw new Error(error.message);
  const codeOf = new Map((lists || []).map((row) => [row.id as string, row.list_code as string]));
  if (!codeOf.size) return out;
  const { data: rows, error: valueError } = await supabase.from('reference_list_values')
    .select('list_id, value_code, value_label').in('list_id', [...codeOf.keys()]).limit(5000);
  if (valueError) throw new Error(valueError.message);
  for (const row of rows || []) {
    const code = codeOf.get(row.list_id as string);
    if (!code) continue;
    const map = out.get(code) ?? new Map<string, string>();
    map.set(row.value_code as string, (row.value_label as string) || (row.value_code as string));
    out.set(code, map);
  }
  return out;
}

/** The record's template and the ones it is based on, with each attribute's section and label. */
async function templateLayout(supabase: SupabaseClient, templateId: string | null): Promise<{ code: string | null; name: string | null; byAttribute: Map<string, { section: string; label: string | null; order: number }> }> {
  const byAttribute = new Map<string, { section: string; label: string | null; order: number }>();
  if (!templateId) return { code: null, name: null, byAttribute };
  const chain: Array<{ id: string; template_code: string; template_name: string }> = [];
  let next: string | null = templateId;
  for (let i = 0; next && i < 5; i += 1) {
    const res: { data: Record<string, unknown> | null; error: { message: string } | null } = await supabase.from('domain_templates').select('id, template_code, template_name, based_on_template_id').eq('id', next).maybeSingle();
    if (res.error) throw new Error(res.error.message);
    const row = res.data;
    if (!row) break;
    chain.push(row as unknown as { id: string; template_code: string; template_name: string });
    next = (row.based_on_template_id as string | null) ?? null;
  }
  const ids = chain.map((t) => t.id);
  if (!ids.length) return { code: null, name: null, byAttribute };
  const [{ data: sections, error: sError }, { data: assigned, error: aError }] = await Promise.all([
    supabase.from('template_sections').select('id, section_name, display_order').in('template_id', ids),
    supabase.from('template_attribute_assignments').select('template_id, attribute_id, section_id, display_label, display_order').in('template_id', ids).limit(2000),
  ]);
  if (sError) throw new Error(sError.message);
  if (aError) throw new Error(aError.message);
  const sectionOf = new Map((sections || []).map((s) => [s.id as string, { name: s.section_name as string, order: Number(s.display_order ?? 0) }]));
  // The record's own template first: its layout wins over the one it is based on.
  for (const templateIdInChain of ids) {
    for (const row of (assigned || []).filter((a) => a.template_id === templateIdInChain)) {
      if (byAttribute.has(row.attribute_id as string)) continue;
      const section = row.section_id ? sectionOf.get(row.section_id as string) : undefined;
      byAttribute.set(row.attribute_id as string, {
        section: section?.name ?? 'Details',
        label: (row.display_label as string) || null,
        order: (section?.order ?? 99) * 1000 + Number(row.display_order ?? 0),
      });
    }
  }
  return { code: chain[0].template_code, name: chain[0].template_name, byAttribute };
}

const defMap = (defs: AttrDef[]) => new Map(defs.map((d) => [d.code, { id: d.id, code: d.code } as Def]));

export async function loadSecurityBook(
  supabase: SupabaseClient,
  args: { securityId: string; assetClass?: string | null; asOfDate?: string | null; knowledgeDate?: string | null; /** Skip the quarter-end history and the issuer's other securities (a valuation run needs neither). */ light?: boolean },
): Promise<SecurityBook> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const tie = [asOf, knowledge] as const;
  const assetClass = (ASSET_CLASSES as readonly string[]).includes(String(args.assetClass || '').toUpperCase()) ? (String(args.assetClass).toUpperCase() as AssetClass) : null;
  const empty: SecurityBook = {
    asOfDate: asOf, knowledgeDate: knowledge, assetClass, security: null, issuer: null, deal: null, tranche: null, attributes: [], positions: [],
    totals: { fairValue: 0, cost: 0, par: 0, unfunded: 0, commitment: 0, shares: 0, income: 0, unrealized: 0, funds: 0, positions: 0 },
    history: [], cashFlows: [], quarters: [], returns: { total: { irr: null, moic: null, dpi: null, rvpi: null, paidIn: 0, distributed: 0, opening: 0, closing: 0, gain: 0, legs: 0, excluded: 0 }, positions: [] },
    debt: null, equity: null, concentration: [], issuerExposure: [], fund: null, flags: [], errors: [],
  };

  // The record through the entity master view (the record page's own read), for its template and description.
  const { data: found, error: rowError } = await supabase.from('entity_master')
    .select('entity_id, entity_code, entity_name, description, domain_code, template_id').eq('entity_id', args.securityId).maybeSingle();
  if (rowError) return { ...empty, errors: [rowError.message] };
  if (!found || found.domain_code !== 'SECURITY') return { ...empty, errors: ['No security with that id that you can read.'] };
  const row = { ...found, id: found.entity_id as string };
  const errors: string[] = [];
  const soft = <T>(label: string, fallback: T) => (error: unknown): T => { errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`); return fallback; };

  // ---------- the security's own record ----------
  const [attrDefs, layout] = await Promise.all([securityAttributes(supabase), templateLayout(supabase, (row.template_id as string) ?? null).catch(soft('Template', { code: null, name: null, byAttribute: new Map() }))]);
  const allDefs = defMap(attrDefs);
  const [own, labels] = await Promise.all([
    valuesFor(supabase, [row.id], allDefs, ...tie),
    listLabels(supabase, [...new Set(attrDefs.map((d) => d.listCode).filter((c): c is string => Boolean(c)))]).catch(soft('Labels', new Map<string, Map<string, string>>())),
  ]);
  const v = (code: string) => read(own, row.id, allDefs.get(code));
  const attributes: AttrValue[] = attrDefs
    .map((d) => ({ d, value: v(d.code) }))
    .filter(({ value }) => value && text(value) !== '')
    .map(({ d, value }) => {
      const placed = layout.byAttribute.get(d.id);
      const raw = text(value);
      const label = d.listCode ? labels.get(d.listCode)?.get(raw) : undefined;
      return {
        attr: { code: d.code, name: placed?.label || d.name, section: placed?.section ?? 'Other values on file', value: label ?? raw, numeric: numeric(value), dataType: d.dataType, validFrom: value?.valid_from ? String(value.valid_from).slice(0, 10) : null },
        order: placed?.order ?? 999999,
      };
    })
    .sort((a, b) => a.order - b.order || a.attr.name.localeCompare(b.attr.name))
    .map((x) => x.attr);

  const S = SECURITY_ATTR.security;
  const onFile = (codes: readonly string[]) => Object.fromEntries(codes.map((c) => [c, numeric(v(c))]).filter(([, n]) => n != null)) as Record<string, number>;

  // ---------- issuer, tranche and deal; positions and their funds ----------
  const [issuerRels, trancheRels, dealPairs, positionRels, statementRels] = await Promise.all([
    links(supabase, REL.issuer, 'parent_entity_id', [row.id], ...tie),
    links(supabase, REL.tranche, 'child_entity_id', [row.id], ...tie),
    neighbours(supabase, [REL.deal], [row.id], ...tie).catch(soft('Deal', [] as Array<{ from: string; to: string }>)),
    links(supabase, REL.position, 'child_entity_id', [row.id], ...tie),
    assetClass === 'FUND' ? links(supabase, REL.statement, 'child_entity_id', [row.id], ...tie).catch(soft('Statements', [])) : Promise.resolve([]),
  ]);
  const issuerId = issuerRels[0]?.child_entity_id ?? null;
  const trancheId = trancheRels[0]?.parent_entity_id ?? null;
  const positionIds = [...new Set(positionRels.map((r) => r.parent_entity_id))];
  const [fundRels, trancheDeal] = await Promise.all([
    inChunks(positionIds, 500, (chunk) => links(supabase, REL.positionFund, 'parent_entity_id', chunk, ...tie)),
    trancheId ? links(supabase, REL.trancheDeal, 'parent_entity_id', [trancheId], ...tie) : Promise.resolve([]),
  ]);
  const fundOfPosition = new Map(fundRels.map((r) => [r.parent_entity_id, r.child_entity_id]));
  const fundIds = [...new Set(fundRels.map((r) => r.child_entity_id))];
  const dealId = trancheDeal[0]?.child_entity_id ?? dealPairs[0]?.to ?? null;
  const named = await loadEntities(supabase, [...new Set([...positionIds, ...fundIds, ...(issuerId ? [issuerId] : []), ...(trancheId ? [trancheId] : []), ...(dealId ? [dealId] : [])])]);
  const nameOf = new Map(named.map((e) => [e.id, e]));

  const positionDefs = await defsFor(supabase, [...new Set([...POSITION_CODES, ...Object.values(SECURITY_ATTR.cashFlow), ...Object.values(SECURITY_ATTR.issuer)])]);
  const firstOf = (map: Map<string, ValueRow>, id: string, codes: readonly string[]): { value: number | null; code: string | null } => {
    for (const code of codes) { const n = numeric(read(map, id, positionDefs.get(code))); if (n != null) return { value: n, code }; }
    return { value: null, code: null };
  };

  // Each fund's live book, for the security's share of it.
  const fundPositionRels = await inChunks(fundIds, 50, (chunk) => links(supabase, REL.positionFund, 'child_entity_id', chunk, ...tie)).catch(soft('Fund books', []));
  const bookPositionIds = [...new Set(fundPositionRels.map((r) => r.parent_entity_id))];
  const bookDefs = new Map([...positionDefs].filter(([code]) => [...P.fairValue, P.hypothetical].includes(code as never)));
  const [positionValues, bookValues, issuerValues] = await Promise.all([
    values(supabase, positionIds, new Map([...positionDefs].filter(([code]) => (POSITION_CODES as readonly string[]).includes(code))), ...tie),
    values(supabase, bookPositionIds, bookDefs, ...tie).catch(soft('Fund books', new Map<string, ValueRow>())),
    issuerId ? values(supabase, [issuerId], new Map([...positionDefs].filter(([code]) => (Object.values(SECURITY_ATTR.issuer) as string[]).includes(code))), ...tie) : Promise.resolve(new Map<string, ValueRow>()),
  ]);
  const fundBook = new Map<string, number>();
  for (const rel of fundPositionRels) {
    const hypothetical = bool(read(bookValues, rel.parent_entity_id, bookDefs.get(P.hypothetical)));
    const mv = firstOf(bookValues, rel.parent_entity_id, P.fairValue).value;
    if (hypothetical || mv == null || mv <= 0) continue;
    fundBook.set(rel.child_entity_id, (fundBook.get(rel.child_entity_id) ?? 0) + mv);
  }

  const pv = (id: string, code: string) => read(positionValues, id, positionDefs.get(code));
  const inputs: PositionInput[] = positionIds.map((id) => {
    const fundId = fundOfPosition.get(id) ?? null;
    const fv = firstOf(positionValues, id, P.fairValue);
    const cost = firstOf(positionValues, id, P.cost);
    const price = firstOf(positionValues, id, P.price);
    const shares = firstOf(positionValues, id, P.shares);
    return {
      id, name: nameOf.get(id)?.entity_name ?? id, fundId, fundName: fundId ? nameOf.get(fundId)?.entity_name ?? 'Fund' : 'No fund',
      par: numeric(pv(id, P.par)), unfunded: numeric(pv(id, P.unfunded)), commitment: numeric(pv(id, P.commitment)),
      cost: cost.value, costCode: cost.code, fairValue: fv.value, fairValueCode: fv.code, price: price.value, priceCode: price.code, shares: shares.value, sharesCode: shares.code,
      income: numeric(pv(id, P.income)), realized: numeric(pv(id, P.realized)), accrued: numeric(pv(id, P.accrued)),
      irrOnFile: firstOf(positionValues, id, P.irr).value, moicOnFile: numeric(pv(id, P.moic)), nonAccrual: bool(pv(id, P.nonAccrual)),
      tradeDate: day(pv(id, P.tradeDate)), hypothetical: Boolean(bool(pv(id, P.hypothetical))),
      booked: Boolean(str(pv(id, P.gaapMode)) || str(pv(id, P.cashMode))), valuationLevel: str(pv(id, P.valuationLevel)),
      leverage: firstOf(positionValues, id, P.leverage).value, fundBook: fundId ? fundBook.get(fundId) ?? null : null,
    };
  });
  const positions = positionRows(inputs);
  const fundNameOf = (positionId: string) => positions.find((p) => p.id === positionId)?.fundName ?? 'Fund';

  // ---------- history: the same reads at each quarter end ----------
  const dates = historyDates(asOf, SECURITY_HISTORY_QUARTERS);
  const historyPositionDefs = new Map([...positionDefs].filter(([code]) => (HISTORY_CODES as readonly string[]).includes(code)));
  const priceDef = allDefs.get(S.price);
  const history: HistoryPoint[] = args.light ? [] : await inChunks(dates, 1, async ([date]) => {
    const [pvs, sv] = await Promise.all([
      positionIds.length ? values(supabase, positionIds, historyPositionDefs, date, knowledge) : Promise.resolve(new Map<string, ValueRow>()),
      priceDef ? valuesFor(supabase, [row.id], new Map([[S.price, priceDef]]), date, knowledge) : Promise.resolve(new Map<string, ValueRow>()),
    ]);
    let fv = 0; let par = 0; let any = false; let anyPar = false; let wPrice = 0; let wBase = 0;
    for (const id of positionIds) {
      if (positions.find((p) => p.id === id)?.hypothetical) continue;
      const f = firstOf(pvs, id, P.fairValue).value;
      const pa = numeric(read(pvs, id, historyPositionDefs.get(P.par)));
      const pr = firstOf(pvs, id, P.price).value;
      if (f != null) { fv += f; any = true; }
      if (pa != null) { par += pa; anyPar = true; }
      if (pr != null) { const w = pa ?? f ?? 1; wPrice += pr * w; wBase += w; }
    }
    const securityPrice = numeric(read(sv, row.id, priceDef));
    const price = securityPrice ?? (wBase ? wPrice / wBase : null);
    return [{ date, fairValue: any ? fv : null, par: anyPar ? par : null, price, priceSource: securityPrice != null ? 'SECURITY' : price != null ? 'POSITION' : null } as HistoryPoint];
  }).catch(soft('History', [] as HistoryPoint[]));

  // ---------- cash flows ----------
  const flowRels = await inChunks(positionIds, 500, (chunk) => links(supabase, REL.cashFlow, 'parent_entity_id', chunk, ...tie)).catch(soft('Cash flows', []));
  const flowIds = [...new Set(flowRels.map((r) => r.child_entity_id))];
  const flowDefs = new Map([...positionDefs].filter(([code]) => (Object.values(SECURITY_ATTR.cashFlow) as string[]).includes(code)));
  const [flowValues, flowNames] = await Promise.all([values(supabase, flowIds, flowDefs, ...tie), loadEntities(supabase, flowIds)]);
  const flowName = new Map(flowNames.map((e) => [e.id, e.entity_name]));
  const positionOfFlow = new Map(flowRels.map((r) => [r.child_entity_id, r.parent_entity_id]));
  const C = SECURITY_ATTR.cashFlow;
  const fv = (id: string, code: string) => read(flowValues, id, flowDefs.get(code));
  const flowInputs: CashFlowInput[] = flowIds.map((id) => ({
    id, name: flowName.get(id) ?? id, positionId: positionOfFlow.get(id) ?? '', date: day(fv(id, C.date)) ?? '', type: text(fv(id, C.type)).toUpperCase(),
    amount: numeric(fv(id, C.amount)), holderAmount: numeric(fv(id, C.holder)), status: str(fv(id, C.status)), face: numeric(fv(id, C.face)),
  }));
  const cashFlows = cashFlowRows(flowInputs, fundNameOf, asOf);

  // ---------- the issuer's other securities ----------
  let issuerExposure: IssuerExposure[] = [];
  if (issuerId && !args.light) {
    issuerExposure = await (async () => {
      const siblings = (await links(supabase, REL.issuer, 'child_entity_id', [issuerId], ...tie)).map((r) => r.parent_entity_id).slice(0, ISSUER_SIBLINGS);
      const ids = [...new Set([row.id, ...siblings])];
      const posRels = await inChunks(ids, 200, (chunk) => links(supabase, REL.position, 'child_entity_id', chunk, ...tie));
      const posIds = [...new Set(posRels.map((r) => r.parent_entity_id))];
      const [mv, names] = await Promise.all([values(supabase, posIds, bookDefs, ...tie), loadEntities(supabase, ids)]);
      return ids.map((id) => {
        const mine = posRels.filter((r) => r.child_entity_id === id).map((r) => r.parent_entity_id)
          .filter((p) => !bool(read(mv, p, bookDefs.get(P.hypothetical))));
        return {
          securityId: id, name: names.find((e) => e.id === id)?.entity_name ?? id, isThis: id === row.id, positions: mine.length,
          fairValue: mine.reduce((s, p) => s + (firstOf(mv, p, P.fairValue).value ?? 0), 0),
        };
      }).filter((x) => x.isThis || x.positions > 0).sort((a, b) => b.fairValue - a.fairValue);
    })().catch(soft('Issuer exposure', [] as IssuerExposure[]));
  }

  // ---------- an interest in another fund: its statements and what it holds ----------
  let fund: SecurityBook['fund'] = null;
  if (assetClass === 'FUND') {
    fund = await (async () => {
      const statementIds = [...new Set(statementRels.map((r) => r.parent_entity_id))];
      const T = SECURITY_ATTR.statement;
      const H = SECURITY_ATTR.holding;
      const sDefs = await defsFor(supabase, [...Object.values(T), ...Object.values(H)]);
      const [sv, sNames, holdingRels] = await Promise.all([
        values(supabase, statementIds, sDefs, ...tie),
        loadEntities(supabase, statementIds),
        inChunks(statementIds, 200, (chunk) => links(supabase, REL.holding, 'child_entity_id', chunk, ...tie)),
      ]);
      const s = (id: string, code: string) => read(sv, id, sDefs.get(code));
      const statements: StatementInput[] = statementIds.map((id) => ({
        id, name: sNames.find((e) => e.id === id)?.entity_name ?? id, periodEnd: day(s(id, T.periodEnd)) ?? '', received: day(s(id, T.received)), kind: str(s(id, T.kind)),
        beginning: numeric(s(id, T.beginning)), contributions: numeric(s(id, T.contributions)), distributions: numeric(s(id, T.distributions)),
        managementFees: numeric(s(id, T.managementFees)), expenses: numeric(s(id, T.expenses)), income: numeric(s(id, T.income)),
        realized: numeric(s(id, T.realized)), unrealized: numeric(s(id, T.unrealized)), carry: numeric(s(id, T.carry)), ending: numeric(s(id, T.ending)),
        commitment: numeric(s(id, T.commitment)), unfunded: numeric(s(id, T.unfunded)), contributedItd: numeric(s(id, T.contributedItd)),
        distributedItd: numeric(s(id, T.distributedItd)), fundNav: numeric(s(id, T.fundNav)), gpIrr: numeric(s(id, T.gpIrr)), gpTvpi: numeric(s(id, T.gpTvpi)),
      })).filter((x) => x.periodEnd);
      const holdingIds = [...new Set(holdingRels.map((r) => r.parent_entity_id))];
      const statementOfHolding = new Map(holdingRels.map((r) => [r.parent_entity_id, r.child_entity_id]));
      const [hv, hNames] = await Promise.all([values(supabase, holdingIds, sDefs, ...tie), loadEntities(supabase, holdingIds)]);
      const h = (id: string, code: string) => read(hv, id, sDefs.get(code));
      const holdings: HoldingInput[] = holdingIds.map((id) => ({
        id, name: hNames.find((e) => e.id === id)?.entity_name ?? id, statementId: statementOfHolding.get(id) ?? '',
        sector: str(h(id, H.sector)), geography: str(h(id, H.geography)), assetType: str(h(id, H.assetType)),
        fundFairValue: numeric(h(id, H.fundFairValue)), fundCost: numeric(h(id, H.fundCost)), invested: day(h(id, H.invested)),
        status: str(h(id, H.status)), netLeverage: numeric(h(id, H.netLeverage)),
      }));
      return fundInterest({ statements, holdings, flows: cashFlows, positions, asOf });
    })().catch(soft('Fund statements', null));
  }

  // ---------- risk ----------
  const isDebt = assetClass === 'LOAN' || assetClass === 'BOND';
  const ratings = ([['Moody\'s', S.moodys], ['S&P', S.sp], ['Fitch', S.fitch], ['Moody\'s CFR', S.cfr]] as const)
    .map(([agency, code]) => ({ agency, code, value: str(v(code)) ?? '' })).filter((r) => r.value);
  const debt = isDebt ? debtRisk({
    couponPct: numeric(v(S.coupon)), spreadBps: numeric(v(S.spread)), fixed: bool(v(S.fixed)), maturity: day(v(S.maturity)), frequency: str(v(S.frequency)),
    price: numeric(v(S.price)), priceDate: day(v(S.priceDate)), lien: attributes.find((a) => a.code === S.lien)?.value ?? null,
    pik: Boolean(bool(v(S.pik))) || numeric(v(S.pikMargin)) != null, covLite: bool(v(S.covLite)), revolver: Boolean(bool(v(S.revolver))),
    delayedDraw: Boolean(bool(v(S.delayedDraw))), defaulted: Boolean(bool(v(S.defaulted))), deferring: Boolean(bool(v(S.deferring))), ccc: Boolean(bool(v(S.ccc))),
    recoveryPct: numeric(v(S.recovery)) ?? numeric(v(S.spRecovery)), ratings, onFile: onFile(SECURITY_ATTR.debtOnFile),
  }, positions, asOf, assetClass) : null;
  const names = Object.fromEntries(attrDefs.map((d) => [d.code, d.name]));
  const equity = assetClass === 'EQUITY' || assetClass === 'PE'
    ? equityRisk({ history, positions, price: numeric(v(S.price)), sharesOutstanding: numeric(v(S.sharesOutstanding)), onFile: onFile(SECURITY_ATTR.equityOnFile), names })
    : null;

  const issuer = issuerId ? {
    id: issuerId, code: nameOf.get(issuerId)?.entity_code ?? '', name: nameOf.get(issuerId)?.entity_name ?? 'Issuer',
    sector: str(read(issuerValues, issuerId, positionDefs.get(SECURITY_ATTR.issuer.sector))),
    country: str(read(issuerValues, issuerId, positionDefs.get(SECURITY_ATTR.issuer.country))),
    industry: str(read(issuerValues, issuerId, positionDefs.get(SECURITY_ATTR.issuer.industry))),
  } : null;
  const party = (id: string | null) => (id && nameOf.get(id) ? { id, code: nameOf.get(id)!.entity_code, name: nameOf.get(id)!.entity_name } : null);

  const book: Omit<SecurityBook, 'flags' | 'errors'> = {
    asOfDate: asOf, knowledgeDate: knowledge, assetClass,
    security: {
      id: row.id, code: row.entity_code, name: row.entity_name, description: (row.description as string) ?? null,
      templateCode: layout.code, templateName: layout.name, currency: str(v(S.currency)),
    },
    issuer, deal: party(dealId), tranche: party(trancheId), attributes, positions, totals: totalsOf(positions),
    history, cashFlows, quarters: quarterFlows(cashFlows), returns: returnsOf(positions, cashFlows, asOf),
    debt, equity, concentration: concentrationOf(positions), issuerExposure, fund,
  };
  return { ...book, flags: securityFlags(book), errors };
}
