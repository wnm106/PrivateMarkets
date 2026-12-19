/**
 * One private equity investment through the public GraphQL schema (`peInvestment`), with the user's
 * As Of and Knowledge dates and the exit inputs changed on the page. Every figure is worked out by
 * the platform (packages/graphql/src/lib/private-equity/): the company's cap table from its debt
 * down, each class valued through the waterfall, the plan stepped in date order and each of our
 * funds' equity cash flows. The surface only arranges what comes back. The types mirror that
 * module's JSON.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import { knowledgeArg } from './data';

export type ClassKind = 'SENIOR_DEBT' | 'BOND' | 'BRIDGE' | 'PREFERRED' | 'COMMON' | 'INCENTIVE';
export type HolderKind = 'FUND' | 'CO_INVEST' | 'EMPLOYEE' | 'MANAGEMENT' | 'CO_SPONSOR' | 'LENDER' | 'OTHER';
export type PlanKind = 'EQUITY_INFUSION' | 'FOLLOW_ON' | 'BRIDGE_DRAW' | 'BRIDGE_REPAY' | 'DIVIDEND_RECAP' | 'PARTIAL_REALIZATION' | 'FULL_EXIT';

/** What can be changed on the page for one run. Blank keeps the plan on file. */
export interface PeInputs { exitMultiple: number | null; exitEbitda: number | null; exitDate: string | null; partialSoldPct: number | null }

export interface PeClass {
  id: string; code: string; name: string; kind: ClassKind; kindLabel: string; rank: number; isThis: boolean;
  debt: boolean; principal: number | null; units: number | null; fdUnits: number; fdPct: number | null;
  couponPct: number | null; pik: boolean; maturity: string | null; issuePrice: number | null; prefRatePct: number | null; accrualStart: string | null;
  liqPrefMultiple: number | null; participating: boolean; conversionRatio: number | null; strikePrice: number | null; vestedPct: number | null; price: number | null;
  pref: { base: number; accreted: number; preference: number } | null;
  claim: number | null; valueNow: number | null; valuePerUnit: number | null; attachPct: number | null; detachPct: number | null;
  holders: number; ourUnits: number; ourPct: number | null; ties: boolean; heldUnits: number;
}

export interface PeHolder {
  id: string; source: 'POSITION' | 'HOLDING'; classId: string; className: string; classKind: ClassKind; name: string; kind: HolderKind; kindLabel: string; ours: boolean;
  fundId: string | null; fundName: string | null; units: number; pctOfClass: number | null; fdPct: number | null;
  cost: number | null; fairValue: number | null; valueNow: number | null; hypothetical: boolean;
}

export interface PeFlowRow { date: string; kind: string; label: string; classId: string | null; className: string | null; amount: number; projected: boolean; lineId: string | null; positionId: string | null; holderId: string | null }

export interface PeFund {
  fundId: string; fundName: string; role: string | null; kind: HolderKind; kindLabel: string; positions: number;
  cost: number; fairValue: number; valueNow: number; fdPct: number | null;
  actual: { paidIn: number; distributed: number; net: number; flows: number };
  projected: { calls: number; distributions: number; residual: number; net: number };
  irrToDate: number | null; moicToDate: number | null; irrProjected: number | null; moicProjected: number | null; dpiProjected: number | null;
  flows: PeFlowRow[];
}

export interface PeWaterfallStep { classId: string; name: string; kind: ClassKind; kindLabel: string; rank: number; claim: number | null; paid: number; shortfall: number; perUnit: number | null; converted: boolean; toUs: number }

export interface PeWaterfall {
  date: string; enterpriseValue: number; cash: number; equityValue: number; commonPerUnit: number;
  steps: PeWaterfallStep[];
  /**
   * What each holder is paid at this waterfall. At the exit, costBasis adds planned calls to the cost on file,
   * interimProceeds is cash paid to the holder before the exit, and moic = (interimProceeds + amount) / costBasis.
   */
  byHolder: Array<{
    name: string; kind: HolderKind; kindLabel: string; ours: boolean; fundId: string | null; amount: number;
    costBasis: number | null; costOnFile: number | null; plannedCalls: number; interimProceeds: number; moic: number | null;
  }>;
  toUs: number;
}

export interface PeEvent {
  lineId: string; name: string; date: string; kind: PlanKind; kindLabel: string; classId: string | null; className: string | null;
  amount: number; enterpriseValue: number | null; evFrom: 'PAGE' | 'LINE' | 'EBITDA_X_MULTIPLE' | 'MARK' | null; ebitda: number | null; multiple: number | null; soldPct: number | null; note: string | null;
  toUs: number; toOthers: number; byFund: Array<{ fundId: string; fundName: string; amount: number }>; byClass: Array<{ classId: string; className: string; amount: number }>;
  skipped: string | null; waterfall: PeWaterfall | null;
  /** Debt the line raised (a recap's new borrowing, a takeout's permanent financing) and into which class. */
  raised: { classId: string; className: string; amount: number } | null;
  /** Each class once the line has run: balance for debt, units for equity (0 once repaid or sold). */
  after: Array<{ classId: string; className: string; kind: ClassKind; debt: boolean; balance: number }>;
}

/**
 * The whole plan run again with the exit at one multiple and EBITDA; byClass is what each class is paid at that exit.
 * toUs is what the exit pays all our funds together (equity and credit debt). Equity MOIC and IRR count only our
 * equity and bridge stakes; all-funds MOIC and IRR add our credit funds' debt positions. All four count every flow
 * made and planned. At the base case, equityMoic/equityIrr equal ours.moicProjected/irrProjected.
 */
export interface PeSensitivity {
  multiple: number; ebitda: number; enterpriseValue: number; toUs: number;
  equityMoic: number | null; equityIrr: number | null; allFundsMoic: number | null; allFundsIrr: number | null;
  byClass: Array<{ classId: string; paid: number }>;
}

/** The whole plan run again across exit multiples (rows) and exit EBITDA levels (columns). */
export interface PeSensitivityGrid { multiples: number[]; ebitdas: number[]; cells: PeSensitivity[] }

/** One line of the company's balance sheet, newest quarter first (values line up with columns). */
export interface PeStatementLine { code: string; name: string; section: 'Assets' | 'Liabilities' | 'Equity' | 'Check'; role: string; indent: boolean; /** Worked out from other lines (a total, retained earnings), not stored on the statement. */ derived: boolean; values: Array<number | null> }

/** The company's reported balance sheets, tied to the cap table. */
export interface PeBalanceSheet {
  columns: Array<{ end: string; statementId: string | null; statementName: string | null }>;
  lines: PeStatementLine[];
  ltm: { end: string | null; revenue: number | null; ebitda: number | null };
  ties: Array<{ key: 'debt' | 'cash'; label: string; statement: number | null; capTable: number | null; diff: number | null }>;
  byClass: Array<{ classId: string; name: string; kind: ClassKind; kindLabel: string; debt: boolean; book: number | null; valueNow: number | null }>;
  beforeClose: string | null;
}

export interface PeFlag { severity: 'HIGH' | 'WARN' | 'INFO'; area: 'overview' | 'captable' | 'equityflows' | 'exit'; text: string }

export interface PeCompany {
  id: string; code: string; name: string; sector: string | null; country: string | null; currency: string | null;
  ltmEbitda: number | null; evMultiple: number | null; enterpriseValue: number | null; cash: number | null; entryDate: string | null; entryEnterpriseValue: number | null;
  enterpriseValueNow: number | null; evFrom: 'RECORD' | 'MULTIPLE' | 'NONE'; debt: number; netDebt: number; netLeverage: number | null;
}

export interface PeInvestment {
  ok: boolean;
  reason: string | null;
  asOfDate: string;
  securityId: string | null;
  company: PeCompany | null;
  deal: { id: string; name: string; stage: string | null; strategy: string | null; targetClose: string | null } | null;
  proForma: { closeDate: string } | null;
  inputs: PeInputs;
  classes: PeClass[];
  holders: PeHolder[];
  ownership: { fdUnits: number; ourFdPct: number | null; byKind: Array<{ kind: HolderKind; label: string; fdPct: number; valueNow: number; holders: number }> };
  valueNow: PeWaterfall | null;
  funds: PeFund[];
  ours: {
    cost: number; fairValue: number; valueNow: number; paidIn: number; distributed: number; projectedCalls: number; projectedDistributions: number; residual: number;
    irrToDate: number | null; moicToDate: number | null; irrProjected: number | null; moicProjected: number | null;
    /** All our funds, credit debt included: every flow made and planned. */
    allFundsIrr: number | null; allFundsMoic: number | null; nextFlow: PeFlowRow | null;
  };
  events: PeEvent[];
  exit: (PeEvent & { sensitivity: PeSensitivity[]; sensitivityGrid: PeSensitivityGrid | null }) | null;
  balanceSheet: PeBalanceSheet | null;
  byYear: Array<{ year: string; paidIn: number; distributed: number; net: number; cumulative: number; projected: boolean }>;
  flags: PeFlag[];
  assumptions: string[];
}

/** The attribute each field is read from (packages/graphql/src/lib/pe-investment-store.ts PE_ATTR). */
export const PE_ATTR = {
  company: { ebitda: 'PE_LTM_EBITDA', multiple: 'PE_EV_MULTIPLE', ev: 'PE_ENTERPRISE_VALUE', cash: 'PE_CASH_BALANCE', entryDate: 'PE_ENTRY_DATE', entryEv: 'PE_ENTRY_ENTERPRISE_VALUE', sector: 'SECTOR' },
  class: {
    kind: 'PE_CLASS_KIND', rank: 'PE_CLASS_RANK', units: 'PE_UNITS_OUTSTANDING', issuePrice: 'PE_ISSUE_PRICE', prefRate: 'PE_PREF_RATE_PCT', accrualStart: 'PE_PREF_ACCRUAL_START',
    liqPref: 'PE_LIQ_PREF_MULTIPLE', participating: 'PE_PARTICIPATING', conversion: 'PE_CONVERSION_RATIO', strike: 'PE_STRIKE_PRICE', vested: 'PE_VESTED_PCT',
    principal: 'CURRENT_OUTSTANDING_AMOUNT', coupon: 'COUPON_RATE', spread: 'SPREAD_BPS', maturity: 'MATURITY_DATE', price: 'PRICE',
  },
  holding: { name: 'CAPSTACK_HOLDER_NAME', kind: 'CAPSTACK_HOLDER_KIND', units: 'CAPSTACK_HOLDER_UNITS', cost: 'CAPSTACK_HOLDER_COST' },
  plan: { date: 'CAPPLAN_DATE', kind: 'CAPPLAN_KIND', amount: 'CAPPLAN_AMOUNT', ev: 'CAPPLAN_ENTERPRISE_VALUE', ebitda: 'CAPPLAN_EBITDA', multiple: 'CAPPLAN_EV_MULTIPLE', sold: 'CAPPLAN_SOLD_PCT' },
  position: { units: 'SHARES_HELD', par: 'FUNDED_PAR_AMOUNT', cost: 'POSITION_COST', fairValue: 'MARKET_VALUE' },
} as const;

const PE = `query PeInvestment($securityId: ID, $dealId: ID, $asOfDate: Date, $knowledgeDate: DateTime, $scenario: JSON) {
  peInvestment(securityId: $securityId, dealId: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, scenario: $scenario)
}`;

/** The company's cap table, its waterfall and plan, at the user's dates and with the inputs given. Nothing is saved. */
export async function loadPe(
  host: Pick<SurfaceHost, 'query' | 'asOfDate' | 'knowledgeDate'>,
  securityId: string,
  inputs: Partial<PeInputs> | null,
): Promise<{ pe: PeInvestment | null; error: string | null }> {
  const r = await host.query<{ peInvestment: PeInvestment }>(PE, { securityId, asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate), scenario: inputs && Object.keys(inputs).length ? inputs : null }, 'network-only');
  if (r.error) return { pe: null, error: r.error.message };
  return r.data?.peInvestment ? { pe: r.data.peInvestment, error: null } : { pe: null, error: 'Nothing came back.' };
}
