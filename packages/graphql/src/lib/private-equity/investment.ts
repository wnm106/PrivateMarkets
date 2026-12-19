/**
 * One private equity investment as the PE security surface and the deal page's PE tabs show it: the
 * company's cap table at the As Of date with every holder and their fully diluted share, what each
 * class and holder is worth at the enterprise value on file (the waterfall), the plan stepped into
 * equity cash flows, and each of our funds' and vehicles' actual and projected flows, IRR and multiple.
 * Pure: the store reads the records. The JSON returned is what `peInvestment` answers.
 */
import { xirr } from '../calc-engine';
import {
  CLASS_KINDS, HOLDER_LABEL, isDebt, isEquity, KIND_LABEL, markValue, NO_OVERRIDES, PLAN_LABEL, prefValue, runPlan, waterfall, initialState, years,
  type ClassInput, type ClassKind, type CompanyInput, type HolderInput, type HolderKind, type PlanEvent, type PlanKind, type PlanLine, type PlanOverrides, type State, type Waterfall,
} from './engine';

export interface CompanyMeta extends CompanyInput {
  id: string;
  code: string;
  name: string;
  sector: string | null;
  country: string | null;
  currency: string | null;
  entryDate: string | null;
  entryEnterpriseValue: number | null;
  /** Where the enterprise value came from: kept on the company, EBITDA times the multiple, or neither. */
  ebitdaGrowthPct: number | null;
}

export interface DealMeta { id: string; name: string; stage: string | null; strategy: string | null; targetClose: string | null }

/** Stages at which a deal's positions are real holdings, not proposals. */
export const BOOKED_DEAL_STAGES = ['CLOSING', 'CLOSED'];

export interface ActualFlowInput {
  id: string;
  name: string;
  positionId: string;
  date: string;
  type: string;
  /** From the holder's side: money put in negative, money back positive; zero for non-cash. */
  signed: number;
  /** A flow that has not happened yet: the pro forma closing of a deal not yet closed. */
  projected?: boolean;
}

export interface FundMeta { id: string; name: string; role: string | null }

export interface PeInput {
  asOfDate: string;
  securityId: string | null;
  company: CompanyMeta | null;
  deal: DealMeta | null;
  classes: ClassInput[];
  holders: HolderInput[];
  plan: PlanLine[];
  actual: ActualFlowInput[];
  funds: FundMeta[];
  page: PlanOverrides;
  /** The company's reported balance sheets; null when none are on file. */
  statements?: PeStatementsInput | null;
}

export interface PeFlag { severity: 'HIGH' | 'WARN' | 'INFO'; area: 'overview' | 'captable' | 'equityflows' | 'exit'; text: string }

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Fully diluted units a class counts for: common and incentive units as they are, preferred as converted. Debt none. */
export const fdUnits = (c: ClassInput, units: number) => (c.kind === 'PREFERRED' ? units * (c.conversionRatio ?? 1) : isEquity(c.kind) ? units : 0);

/** The kind of holder our position is, from the vehicle role of the fund that holds it. */
export function kindForRole(role: string | null): HolderKind {
  const r = (role || '').toUpperCase();
  if (r === 'CO_INVEST') return 'CO_INVEST';
  if (r === 'EMPLOYEE_VEHICLE' || r === 'EMPLOYEE') return 'EMPLOYEE';
  return 'FUND';
}

export function holderKind(raw: string | null): HolderKind {
  const r = (raw || '').toUpperCase().replace(/[^A-Z]+/g, '_');
  const all: HolderKind[] = ['FUND', 'CO_INVEST', 'EMPLOYEE', 'MANAGEMENT', 'CO_SPONSOR', 'LENDER', 'OTHER'];
  if ((all as string[]).includes(r)) return r as HolderKind;
  if (/MANAG|ROLLOVER|MIP|INCENTIVE/.test(r)) return 'MANAGEMENT';
  if (/LEND|NOTE|BANK|CLO|CREDIT/.test(r)) return 'LENDER';
  if (/SPONSOR/.test(r)) return 'CO_SPONSOR';
  if (/EMPLOY/.test(r)) return 'EMPLOYEE';
  if (/CO_?INV/.test(r)) return 'CO_INVEST';
  return 'OTHER';
}

export function classKind(raw: string | null, instrumentType: string | null): ClassKind | null {
  const r = (raw || '').toUpperCase().replace(/[^A-Z]+/g, '_');
  if ((CLASS_KINDS as readonly string[]).includes(r)) return r as ClassKind;
  const t = `${r} ${(instrumentType || '').toUpperCase()}`;
  if (/BRIDGE/.test(t)) return 'BRIDGE';
  if (/INCENTIVE|MIP|PROFITS|OPTION/.test(t)) return 'INCENTIVE';
  if (/PREF/.test(t)) return 'PREFERRED';
  if (/COMMON|ORDINARY|EQUITY/.test(t)) return 'COMMON';
  if (/BOND|NOTE/.test(t)) return 'BOND';
  if (/LOAN|TERM|REVOLV|DEBT/.test(t)) return 'SENIOR_DEBT';
  return null;
}

export function planKind(raw: string | null): PlanKind | null {
  const r = (raw || '').toUpperCase().replace(/[^A-Z]+/g, '_');
  const map: Record<string, PlanKind> = {
    EQUITY_INFUSION: 'EQUITY_INFUSION', INFUSION: 'EQUITY_INFUSION', CAPITAL_CALL: 'EQUITY_INFUSION', FOLLOW_ON: 'FOLLOW_ON', ADD_ON: 'FOLLOW_ON',
    BRIDGE_DRAW: 'BRIDGE_DRAW', BRIDGE: 'BRIDGE_DRAW', BRIDGE_REPAY: 'BRIDGE_REPAY', BRIDGE_TAKEOUT: 'BRIDGE_REPAY', TAKEOUT: 'BRIDGE_REPAY',
    DIVIDEND_RECAP: 'DIVIDEND_RECAP', RECAP: 'DIVIDEND_RECAP', PARTIAL_REALIZATION: 'PARTIAL_REALIZATION', PARTIAL_SALE: 'PARTIAL_REALIZATION', SELL_DOWN: 'PARTIAL_REALIZATION',
    FULL_EXIT: 'FULL_EXIT', EXIT: 'FULL_EXIT', REALIZATION: 'FULL_EXIT', IPO: 'FULL_EXIT', SALE: 'FULL_EXIT',
  };
  return map[r] ?? null;
}

// ======================================================================== the output

export interface PeClass {
  id: string; code: string; name: string; kind: ClassKind; kindLabel: string; rank: number; isThis: boolean;
  debt: boolean; principal: number | null; units: number | null; fdUnits: number; fdPct: number | null;
  couponPct: number | null; pik: boolean; maturity: string | null; issuePrice: number | null; prefRatePct: number | null; accrualStart: string | null;
  liqPrefMultiple: number | null; participating: boolean; conversionRatio: number | null; strikePrice: number | null; vestedPct: number | null; price: number | null;
  /** Preferred at the As Of date: paid in, accreted, and the preference it takes first. */
  pref: { base: number; accreted: number; preference: number } | null;
  /** What the class is owed ahead of the classes below it (debt balance, preference), null for common. */
  claim: number | null;
  /** What the class is worth at the enterprise value on file, through the waterfall. */
  valueNow: number | null;
  valuePerUnit: number | null;
  /** Where the class attaches and detaches as a share of the enterprise value on file. */
  attachPct: number | null; detachPct: number | null;
  holders: number; ourUnits: number; ourPct: number | null;
  /** Holders' units (or principal) add up to the class, within a unit. */
  ties: boolean; heldUnits: number;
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

export interface PeEvent {
  lineId: string; name: string; date: string; kind: PlanKind; kindLabel: string; classId: string | null; className: string | null;
  amount: number; enterpriseValue: number | null; evFrom: PlanEvent['evFrom']; ebitda: number | null; multiple: number | null; soldPct: number | null; note: string | null;
  toUs: number; toOthers: number; byFund: Array<{ fundId: string; fundName: string; amount: number }>; byClass: Array<{ classId: string; className: string; amount: number }>;
  skipped: string | null; waterfall: PeWaterfall | null;
  /** Debt the line raised (a recap's borrowing, the permanent financing that takes out a bridge). */
  raised: { classId: string; className: string; amount: number } | null;
  /** Each class's balance after the line: principal for debt, units for equity. */
  after: Array<{ classId: string; className: string; kind: ClassKind; debt: boolean; balance: number }>;
}

/** One line of the company's balance sheet, at each quarter end shown (newest first). */
export interface PeStatementLine { code: string; name: string; section: 'Assets' | 'Liabilities' | 'Equity' | 'Check'; role: string; indent: boolean; /** Worked out from other lines (a total, retained earnings), not stored on the statement. */ derived: boolean; values: Array<number | null> }

/** The company's balance sheet as reported, read from its quarterly statements (STATEMENT_PERIOD). */
export interface PeStatementsInput {
  columns: Array<{ end: string; statementId: string | null; statementName: string | null }>;
  lines: PeStatementLine[];
  /** Trailing twelve months at the newest quarter. */
  ltm: { end: string | null; revenue: number | null; ebitda: number | null };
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

export interface PeBalanceSheet extends PeStatementsInput {
  /** The balance sheet's debt and cash at the newest quarter against the cap table's. */
  ties: Array<{ key: 'debt' | 'cash'; label: string; statement: number | null; capTable: number | null; diff: number | null }>;
  /** Each class at book (debt balance, equity paid in at issue) against what it is worth through the waterfall. */
  byClass: Array<{ classId: string; name: string; kind: ClassKind; kindLabel: string; debt: boolean; book: number | null; valueNow: number | null }>;
  /** The deal's close date when the newest statement comes before it: the statements are the company before the buyout, the cap table pro forma. */
  beforeClose: string | null;
}

export interface PeWaterfall {
  date: string; enterpriseValue: number; cash: number; equityValue: number; commonPerUnit: number;
  steps: Array<{ classId: string; name: string; kind: ClassKind; kindLabel: string; rank: number; claim: number | null; paid: number; shortfall: number; perUnit: number | null; converted: boolean; toUs: number }>;
  byHolder: Array<{
    name: string; kind: HolderKind; kindLabel: string; ours: boolean; fundId: string | null; amount: number;
    costBasis: number | null; costOnFile: number | null; plannedCalls: number; interimProceeds: number; moic: number | null;
  }>;
  toUs: number;
}

export interface PeInvestment {
  ok: boolean;
  reason: string | null;
  asOfDate: string;
  securityId: string | null;
  company: (CompanyMeta & { enterpriseValueNow: number | null; evFrom: 'RECORD' | 'MULTIPLE' | 'NONE'; netDebt: number; netLeverage: number | null; debt: number }) | null;
  deal: DealMeta | null;
  /** Set when the deal has not closed and the cap table is shown as if our proposals closed on this date. */
  proForma: { closeDate: string } | null;
  inputs: PlanOverrides;
  classes: PeClass[];
  holders: PeHolder[];
  ownership: { fdUnits: number; ourFdPct: number | null; byKind: Array<{ kind: HolderKind; label: string; fdPct: number; valueNow: number; holders: number }> };
  valueNow: PeWaterfall | null;
  funds: PeFund[];
  ours: { cost: number; fairValue: number; valueNow: number; paidIn: number; distributed: number; projectedCalls: number; projectedDistributions: number; residual: number; irrToDate: number | null; moicToDate: number | null; irrProjected: number | null; moicProjected: number | null; allFundsIrr: number | null; allFundsMoic: number | null; nextFlow: PeFlowRow | null };
  events: PeEvent[];
  balanceSheet: PeBalanceSheet | null;
  exit: (PeEvent & { sensitivity: PeSensitivity[]; sensitivityGrid: PeSensitivityGrid | null }) | null;
  byYear: Array<{ year: string; paidIn: number; distributed: number; net: number; cumulative: number; projected: boolean }>;
  flags: PeFlag[];
  assumptions: string[];
}

function empty(asOf: string, securityId: string | null, reason: string, page: PlanOverrides): PeInvestment {
  return {
    ok: false, reason, asOfDate: asOf, securityId, company: null, deal: null, proForma: null, inputs: page, classes: [], holders: [],
    ownership: { fdUnits: 0, ourFdPct: null, byKind: [] }, valueNow: null, funds: [],
    ours: { cost: 0, fairValue: 0, valueNow: 0, paidIn: 0, distributed: 0, projectedCalls: 0, projectedDistributions: 0, residual: 0, irrToDate: null, moicToDate: null, irrProjected: null, moicProjected: null, allFundsIrr: null, allFundsMoic: null, nextFlow: null },
    events: [], balanceSheet: null, exit: null, byYear: [], flags: [], assumptions: [],
  };
}

/** A holder rollup before the exit's cost basis and interim proceeds are added. */
type HolderPaid = Pick<PeWaterfall['byHolder'][number], 'name' | 'kind' | 'ours' | 'fundId' | 'amount'>;
const HOLDER_BASIS_NONE: Pick<PeWaterfall['byHolder'][number], 'costBasis' | 'costOnFile' | 'plannedCalls' | 'interimProceeds' | 'moic'> = { costBasis: null, costOnFile: null, plannedCalls: 0, interimProceeds: 0, moic: null };
const holderKey = (h: Pick<HolderInput, 'fundId' | 'kind' | 'name'>) => h.fundId ?? `${h.kind}:${h.name}`;

/** A plan line's waterfall, with what it paid each holder taken from the line's own flows. */
function describedByFlows(w: Waterfall, flows: PlanEvent['flows'], holderById: Map<string, HolderInput>, ours: (holderId: string) => boolean): PeWaterfall {
  const byHolder = new Map<string, HolderPaid>();
  const toUsByClass = new Map<string, number>();
  for (const f of flows) {
    const h = holderById.get(f.holderId);
    if (!h || f.amount <= 0) continue;
    const key = holderKey(h);
    const row = byHolder.get(key) ?? { name: h.fundName ?? h.name, kind: h.kind, ours: ours(h.id), fundId: h.fundId, amount: 0 };
    row.amount += f.amount;
    byHolder.set(key, row);
    if (ours(h.id)) toUsByClass.set(f.classId, (toUsByClass.get(f.classId) ?? 0) + f.amount);
  }
  return {
    date: w.date, enterpriseValue: w.enterpriseValue, cash: w.cash, equityValue: w.equityValue, commonPerUnit: w.commonPerUnit,
    steps: w.steps.map((s) => ({ ...s, kindLabel: KIND_LABEL[s.kind], toUs: toUsByClass.get(s.classId) ?? 0 })),
    byHolder: [...byHolder.values()].map((h) => ({ ...h, ...HOLDER_BASIS_NONE, kindLabel: HOLDER_LABEL[h.kind] })).sort((a, b) => Number(b.ours) - Number(a.ours) || b.amount - a.amount),
    toUs: sum([...toUsByClass.values()]),
  };
}

/** Run the waterfall and say what it pays each holder. */
function described(state: State, w: Waterfall, ours: (holderId: string) => boolean): PeWaterfall {
  const byHolder = new Map<string, HolderPaid>();
  const toUsByClass = new Map<string, number>();
  for (const [classId, paid] of w.paidTo) {
    const ids = [...state.holders.values()].filter((h) => h.classId === classId);
    const held = sum(ids.map((h) => state.holdings.get(h.id) ?? 0));
    for (const h of ids) {
      const part = held ? (paid * (state.holdings.get(h.id) ?? 0)) / held : 0;
      const key = holderKey(h);
      const row = byHolder.get(key) ?? { name: h.fundName ?? h.name, kind: h.kind, ours: ours(h.id), fundId: h.fundId, amount: 0 };
      row.amount += part;
      byHolder.set(key, row);
      if (ours(h.id)) toUsByClass.set(classId, (toUsByClass.get(classId) ?? 0) + part);
    }
  }
  return {
    date: w.date, enterpriseValue: w.enterpriseValue, cash: w.cash, equityValue: w.equityValue, commonPerUnit: w.commonPerUnit,
    steps: w.steps.map((s) => ({ ...s, kindLabel: KIND_LABEL[s.kind], toUs: toUsByClass.get(s.classId) ?? 0 })),
    byHolder: [...byHolder.values()].map((h) => ({ ...h, ...HOLDER_BASIS_NONE, kindLabel: HOLDER_LABEL[h.kind] })).sort((a, b) => Number(b.ours) - Number(a.ours) || b.amount - a.amount),
    toUs: sum([...toUsByClass.values()]),
  };
}

/** Cash-on-cash multiple and IRR of dated flows: money in negative, money back positive. */
function flowReturns(flows: Array<{ date: string; amount: number }>): { irr: number | null; moic: number | null } {
  const dated = flows.filter((f) => f.amount);
  if (!dated.length) return { irr: null, moic: null };
  const paidIn = -sum(dated.filter((f) => f.amount < 0).map((f) => f.amount));
  const back = sum(dated.filter((f) => f.amount > 0).map((f) => f.amount));
  return { irr: xirr(dated.map((f) => f.date), dated.map((f) => f.amount)), moic: paidIn ? back / paidIn : null };
}

/**
 * Add each exit holder's cost basis (cost on file plus planned calls before the exit), interim proceeds
 * (settled distributions plus cash paid before the exit) and total MOIC (interim + exit over basis).
 */
function withExitBasis(
  rows: PeWaterfall['byHolder'],
  exitLineId: string,
  events: PlanEvent[],
  actualFlows: Array<{ amount: number; holderId: string | null }>,
  holders: HolderInput[],
): PeWaterfall['byHolder'] {
  const holderById = new Map(holders.map((h) => [h.id, h]));
  const extra = new Map<string, { costOnFile: number | null; plannedCalls: number; interimProceeds: number }>();
  const get = (key: string) => {
    let x = extra.get(key);
    if (!x) { x = { costOnFile: null, plannedCalls: 0, interimProceeds: 0 }; extra.set(key, x); }
    return x;
  };
  for (const h of holders) if (h.cost != null) { const x = get(holderKey(h)); x.costOnFile = (x.costOnFile ?? 0) + h.cost; }
  for (const f of actualFlows) {
    if (f.amount <= 0 || !f.holderId) continue;
    const h = holderById.get(f.holderId);
    if (h) get(holderKey(h)).interimProceeds += f.amount;
  }
  for (const e of events) {
    if (e.line.id === exitLineId) continue;
    for (const f of e.flows) {
      const h = holderById.get(f.holderId);
      if (!h || !f.amount) continue;
      const x = get(holderKey(h));
      if (f.amount < 0) x.plannedCalls += -f.amount; else x.interimProceeds += f.amount;
    }
  }
  return rows.map((row) => {
    const x = extra.get(holderKey({ fundId: row.fundId, kind: row.kind, name: row.name }));
    const costOnFile = x?.costOnFile ?? null;
    const plannedCalls = x?.plannedCalls ?? 0;
    const costBasis = costOnFile != null ? costOnFile + plannedCalls : null;
    const interimProceeds = x?.interimProceeds ?? 0;
    const moic = costBasis && costBasis > 0 ? (row.amount + interimProceeds) / costBasis : null;
    return { ...row, costBasis, costOnFile, plannedCalls, interimProceeds, moic };
  });
}

/**
 * A deal not yet closed, with only proposed positions: the cap table is shown pro forma, as if the
 * proposals closed on the target close date (or the As Of date if that has passed), and each proposal's
 * amount is paid in then. Null when the deal has closed, has no proposals, or we already hold live positions.
 */
export function proFormaClose(input: PeInput): { input: PeInput; closeDate: string } | null {
  const deal = input.deal;
  if (!deal || BOOKED_DEAL_STAGES.includes((deal.stage ?? '').toUpperCase())) return null;
  const ours = input.holders.filter((h) => h.source === 'POSITION' && h.fundId);
  if (!ours.length || ours.some((h) => !h.hypothetical)) return null;
  const closeDate = deal.targetClose && deal.targetClose > input.asOfDate ? deal.targetClose : input.asOfDate;
  const holders = input.holders.map((h) => (h.source === 'POSITION' && h.fundId ? { ...h, hypothetical: false } : h));
  const closing: ActualFlowInput[] = ours.map((h) => ({
    id: `proforma:${h.id}`, name: 'Closing (pro forma)', positionId: h.id, date: closeDate, type: 'CLOSING', signed: -(h.cost ?? h.fairValue ?? 0), projected: true,
  })).filter((f) => f.signed);
  return { input: { ...input, holders, actual: [...input.actual, ...closing] }, closeDate };
}

export function buildPeInvestment(raw: PeInput): PeInvestment {
  const pro = proFormaClose(raw);
  const input = pro ? pro.input : raw;
  const { asOfDate: asOf, page } = input;
  if (!input.company) return empty(asOf, input.securityId, 'This security has no issuer on file, so there is no company to build a cap table for.', page);
  if (!input.classes.length) return empty(asOf, input.securityId, 'The company has no classes on file: link its securities to it (SECURITY_ISSUER) and give each a PE class kind.', page);
  const company = input.company;
  const classes = [...input.classes].sort((a, b) => a.rank - b.rank || CLASS_KINDS.indexOf(a.kind) - CLASS_KINDS.indexOf(b.kind) || a.name.localeCompare(b.name));
  const classOf = new Map(classes.map((c) => [c.id, c]));
  const holders = input.holders.filter((h) => classOf.has(h.classId));
  const isOurs = (h: HolderInput) => h.source === 'POSITION' && Boolean(h.fundId);
  const oursIds = new Set(holders.filter(isOurs).map((h) => h.id));
  const ours = (id: string) => oursIds.has(id);
  // Equity cash flows are a sponsor's: our funds' stakes below the senior debt (the bridge, preferred,
  // common). A credit fund's share of the term loan or notes is on the cap table, not in these flows.
  const kindOfClass = new Map(classes.map((c) => [c.id, c.kind]));
  const isStake = (h: HolderInput) => isOurs(h) && !['SENIOR_DEBT', 'BOND'].includes(kindOfClass.get(h.classId) ?? '');
  const stakeIds = new Set(holders.filter(isStake).map((h) => h.id));
  const fundMeta = new Map(input.funds.map((f) => [f.id, f]));
  const flags: PeFlag[] = [];
  const assumptions: string[] = [];

  // ---------- the cap table at the As Of date ----------
  const state = initialState(asOf, classes, holders);
  const mark = markValue(company);
  const evFrom: 'RECORD' | 'MULTIPLE' | 'NONE' = company.enterpriseValue != null ? 'RECORD' : mark != null ? 'MULTIPLE' : 'NONE';
  const cash = company.cash ?? 0;
  const now = mark != null ? waterfall(state, mark, cash, asOf) : null;
  const valueNow = now ? described(state, now, ours) : null;
  const debt = sum(classes.filter((c) => isDebt(c.kind)).map((c) => state.classes.get(c.id)!.principal));
  const fdTotal = sum(classes.map((c) => fdUnits(c, state.classes.get(c.id)!.units)));

  let attach = 0;
  let commonRange: [number, number] | null = null;
  const classRows: PeClass[] = classes.map((c) => {
    const s = state.classes.get(c.id)!;
    const mine = holders.filter((h) => h.classId === c.id && !h.hypothetical);
    const held = sum(mine.map((h) => h.units));
    const outstanding = isDebt(c.kind) ? s.principal : s.units;
    const ourUnits = sum(mine.filter(isOurs).map((h) => h.units));
    const pref = c.kind === 'PREFERRED' ? prefValue(s, asOf) : null;
    const claim = isDebt(c.kind) ? s.principal : pref ? pref.preference : null;
    const value = now ? now.paidTo.get(c.id) ?? 0 : null;
    const fd = fdUnits(c, s.units);
    let attachPct: number | null = null;
    let detachPct: number | null = null;
    if (mark && mark > 0 && c.kind === 'INCENTIVE' && commonRange) {
      // Incentive units are paid alongside common above their strike, so they share its slice.
      [attachPct, detachPct] = commonRange;
    } else if (mark && mark > 0) {
      const size = claim ?? value ?? 0;
      attachPct = Math.min(100, (attach / mark) * 100);
      detachPct = Math.min(100, ((attach + size) / mark) * 100);
      if (c.kind === 'COMMON') commonRange = [attachPct, 100];
      if (c.kind !== 'INCENTIVE') attach += size;
    }
    return {
      id: c.id, code: c.code, name: c.name, kind: c.kind, kindLabel: KIND_LABEL[c.kind], rank: c.rank, isThis: c.id === input.securityId,
      debt: isDebt(c.kind), principal: isDebt(c.kind) ? s.principal : null, units: isEquity(c.kind) ? s.units : null, fdUnits: fd, fdPct: fdTotal ? (fd / fdTotal) * 100 : null,
      couponPct: c.couponPct, pik: c.pik, maturity: c.maturity, issuePrice: c.issuePrice, prefRatePct: c.prefRatePct, accrualStart: c.accrualStart,
      liqPrefMultiple: c.liqPrefMultiple, participating: c.participating, conversionRatio: c.conversionRatio, strikePrice: c.strikePrice, vestedPct: c.kind === 'INCENTIVE' ? s.vested * 100 : null, price: c.price,
      pref, claim, valueNow: value, valuePerUnit: value != null ? (isDebt(c.kind) ? (outstanding ? (value / outstanding) * 100 : null) : (outstanding ? value / outstanding : null)) : null,
      attachPct, detachPct, holders: mine.length, ourUnits, ourPct: outstanding ? (ourUnits / outstanding) * 100 : null,
      ties: Math.abs(held - outstanding) <= Math.max(1, outstanding * 1e-6), heldUnits: held,
    };
  });

  const holderRows: PeHolder[] = holders.map((h) => {
    const c = classOf.get(h.classId)!;
    const s = state.classes.get(c.id)!;
    const outstanding = isDebt(c.kind) ? s.principal : s.units;
    const classValue = now?.paidTo.get(c.id) ?? null;
    const held = sum(holders.filter((x) => x.classId === c.id && !x.hypothetical).map((x) => x.units));
    return {
      id: h.id, source: h.source, classId: c.id, className: c.name, classKind: c.kind, name: h.fundName ?? h.name, kind: h.kind, kindLabel: HOLDER_LABEL[h.kind], ours: isOurs(h),
      fundId: h.fundId, fundName: h.fundName, units: h.units, pctOfClass: outstanding ? (h.units / outstanding) * 100 : null,
      fdPct: fdTotal && isEquity(c.kind) ? (fdUnits(c, h.units) / fdTotal) * 100 : null,
      cost: h.cost, fairValue: h.fairValue, valueNow: classValue != null && held && !h.hypothetical ? (classValue * h.units) / held : null, hypothetical: h.hypothetical,
    };
  }).sort((a, b) => classes.indexOf(classOf.get(a.classId)!) - classes.indexOf(classOf.get(b.classId)!) || Number(b.ours) - Number(a.ours) || b.units - a.units);

  const byKind = new Map<HolderKind, { fdPct: number; valueNow: number; holders: number }>();
  for (const h of holderRows.filter((x) => !x.hypothetical)) {
    const k = byKind.get(h.kind) ?? { fdPct: 0, valueNow: 0, holders: 0 };
    k.fdPct += h.fdPct ?? 0;
    k.valueNow += h.valueNow ?? 0;
    k.holders += 1;
    byKind.set(h.kind, k);
  }
  const ourFd = sum(holderRows.filter((h) => h.ours && !h.hypothetical).map((h) => h.fdPct ?? 0));

  // ---------- the plan, from the As Of date on ----------
  const events = runPlan(state, input.plan, company, page);
  let residualWaterfall: Waterfall | null = null;
  const exited = events.some((e) => e.line.kind === 'FULL_EXIT' && !e.skipped);
  const lastDate = events.length ? events[events.length - 1].line.date : asOf;
  if (!exited && mark != null) {
    const at = lastDate > asOf ? lastDate : asOf;
    residualWaterfall = waterfall(state, mark, cash, at);
  }

  const holderById = new Map(holders.map((h) => [h.id, h]));
  const eventRows: PeEvent[] = events.map((e) => {
    const byFund = new Map<string, { fundId: string; fundName: string; amount: number }>();
    const byClass = new Map<string, { classId: string; className: string; amount: number }>();
    let toUs = 0;
    let toOthers = 0;
    for (const f of e.flows) {
      const h = holderById.get(f.holderId);
      if (!h) continue;
      const cl = byClass.get(f.classId) ?? { classId: f.classId, className: classOf.get(f.classId)?.name ?? f.classId, amount: 0 };
      cl.amount += f.amount;
      byClass.set(f.classId, cl);
      if (ours(h.id) && h.fundId) {
        toUs += f.amount;
        const row = byFund.get(h.fundId) ?? { fundId: h.fundId, fundName: h.fundName ?? h.fundId, amount: 0 };
        row.amount += f.amount;
        byFund.set(h.fundId, row);
      } else toOthers += f.amount;
    }
    return {
      lineId: e.line.id, name: e.line.name, date: e.line.date, kind: e.line.kind, kindLabel: PLAN_LABEL[e.line.kind], classId: e.line.classId, className: e.line.classId ? classOf.get(e.line.classId)?.name ?? null : null,
      amount: e.amount, enterpriseValue: e.enterpriseValue, evFrom: e.evFrom, ebitda: e.line.ebitda, multiple: e.enterpriseValue != null && (e.line.ebitda ?? company.ltmEbitda) ? e.enterpriseValue / (e.line.ebitda ?? company.ltmEbitda)! : e.line.multiple,
      soldPct: e.line.kind === 'FULL_EXIT' ? 100 : e.line.kind === 'PARTIAL_REALIZATION' ? (page.partialSoldPct ?? e.line.soldPct) : null, note: e.line.note,
      toUs, toOthers, byFund: [...byFund.values()], byClass: [...byClass.values()], skipped: e.skipped,
      // The plan has run past this line by now, so who was paid is read off the line's own flows, not the holdings left.
      waterfall: e.waterfall ? describedByFlows(e.waterfall, e.flows, holderById, ours) : null,
      raised: e.raised ? { ...e.raised, className: classOf.get(e.raised.classId)?.name ?? e.raised.classId } : null,
      after: classes.map((c) => ({ classId: c.id, className: c.name, kind: c.kind, debt: isDebt(c.kind), balance: e.after[c.id] ?? 0 })),
    };
  });
  // The flows a plan event pays our holders, by position.
  const planFlows: PeFlowRow[] = events.flatMap((e) => e.flows.filter((f) => stakeIds.has(f.holderId)).map((f) => ({
    date: f.date, kind: f.kind, label: PLAN_LABEL[f.kind], classId: f.classId, className: classOf.get(f.classId)?.name ?? null, amount: f.amount, projected: true, lineId: f.lineId, positionId: f.holderId, holderId: f.holderId,
  })));
  // What is left at the end of a plan with no exit, valued at the mark: a value, not cash.
  const residualFlows: PeFlowRow[] = [];
  if (residualWaterfall) {
    for (const [classId, paid] of residualWaterfall.paidTo) {
      const ids = [...state.holders.values()].filter((h) => h.classId === classId);
      const held = sum(ids.map((h) => state.holdings.get(h.id) ?? 0));
      for (const h of ids.filter((x) => ours(x.id))) {
        const part = held ? (paid * (state.holdings.get(h.id) ?? 0)) / held : 0;
        if (part) residualFlows.push({ date: residualWaterfall.date, kind: 'RESIDUAL', label: 'Value left at the mark', classId, className: classOf.get(classId)?.name ?? null, amount: part, projected: true, lineId: null, positionId: h.id, holderId: h.id });
      }
    }
  }
  const positionOf = new Map(holders.filter(isStake).map((h) => [h.id, h]));
  const actualFlows: PeFlowRow[] = input.actual.filter((f) => positionOf.has(f.positionId) && (f.date <= asOf || f.projected) && f.signed !== 0).map((f) => {
    const h = positionOf.get(f.positionId)!;
    return { date: f.date, kind: f.type, label: f.name, classId: h.classId, className: classOf.get(h.classId)?.name ?? null, amount: f.signed, projected: Boolean(f.projected), lineId: null, positionId: f.positionId, holderId: f.positionId };
  });
  // Every one of our positions, credit debt included, for the all-funds returns and the exit holder rollup.
  const allFundActualFlows: PeFlowRow[] = input.actual.filter((f) => oursIds.has(f.positionId) && (f.date <= asOf || f.projected) && f.signed !== 0).map((f) => {
    const h = holderById.get(f.positionId)!;
    return { date: f.date, kind: f.type, label: f.name, classId: h.classId, className: classOf.get(h.classId)?.name ?? null, amount: f.signed, projected: Boolean(f.projected), lineId: null, positionId: f.positionId, holderId: f.positionId };
  });
  const closingFlows = actualFlows.filter((f) => f.projected);
  const madeFlows = actualFlows.filter((f) => !f.projected);

  // ---------- each of our funds and vehicles ----------
  const fundIds = [...new Set(holders.filter(isStake).map((h) => h.fundId!))];
  const metrics = (flows: PeFlowRow[]) => flowReturns(flows);
  const fundRows: PeFund[] = fundIds.map((fundId) => {
    const mine = holders.filter((h) => isStake(h) && h.fundId === fundId);
    const live = mine.filter((h) => !h.hypothetical);
    const ids = new Set(live.map((h) => h.id));
    const actual = madeFlows.filter((f) => ids.has(f.positionId!));
    const projected = [...closingFlows, ...planFlows].filter((f) => ids.has(f.holderId!));
    const residual = residualFlows.filter((f) => ids.has(f.holderId!));
    const vNow = sum(holderRows.filter((h) => ids.has(h.id)).map((h) => h.valueNow ?? 0));
    const toDate = metrics([...actual, ...(vNow ? [{ date: asOf, kind: 'VALUE', label: 'Value now', classId: null, className: null, amount: vNow, projected: false, lineId: null, positionId: null, holderId: null }] : [])]);
    const all = metrics([...actual, ...projected, ...residual]);
    const paidIn = -sum(actual.filter((f) => f.amount < 0).map((f) => f.amount));
    const distributed = sum(actual.filter((f) => f.amount > 0).map((f) => f.amount));
    const calls = -sum(projected.filter((f) => f.amount < 0).map((f) => f.amount));
    const dists = sum(projected.filter((f) => f.amount > 0).map((f) => f.amount));
    const res = sum(residual.map((f) => f.amount));
    const meta = fundMeta.get(fundId);
    const kind = live[0]?.kind ?? kindForRole(meta?.role ?? null);
    return {
      fundId, fundName: meta?.name ?? mine[0]?.fundName ?? fundId, role: meta?.role ?? null, kind, kindLabel: HOLDER_LABEL[kind], positions: live.length,
      cost: sum(live.map((h) => h.cost ?? 0)), fairValue: sum(live.map((h) => h.fairValue ?? 0)), valueNow: vNow,
      fdPct: sum(holderRows.filter((h) => ids.has(h.id)).map((h) => h.fdPct ?? 0)),
      actual: { paidIn, distributed, net: distributed - paidIn, flows: actual.length },
      projected: { calls, distributions: dists, residual: res, net: dists - calls + res },
      irrToDate: toDate.irr, moicToDate: toDate.moic, irrProjected: all.irr, moicProjected: (paidIn + calls) ? (distributed + dists + res) / (paidIn + calls) : null,
      dpiProjected: (paidIn + calls) ? (distributed + dists) / (paidIn + calls) : null,
      flows: [...actual, ...projected, ...residual].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
    };
  }).sort((a, b) => b.cost - a.cost || a.fundName.localeCompare(b.fundName));

  const allOurFlows = [...actualFlows, ...planFlows];
  const totalPaidIn = sum(fundRows.map((f) => f.actual.paidIn));
  const totalDist = sum(fundRows.map((f) => f.actual.distributed));
  const totalCalls = sum(fundRows.map((f) => f.projected.calls));
  const totalDists = sum(fundRows.map((f) => f.projected.distributions));
  const totalResidual = sum(fundRows.map((f) => f.projected.residual));
  const oursValueNow = sum(fundRows.map((f) => f.valueNow));
  const toDate = metrics([...madeFlows, ...(oursValueNow ? [{ date: asOf, kind: 'VALUE', label: '', classId: null, className: null, amount: oursValueNow, projected: false, lineId: null, positionId: null, holderId: null }] : [])]);
  const projectedAll = metrics([...allOurFlows, ...residualFlows]);
  // All-funds returns add our credit funds' debt positions: principal funded, repayments and exit payouts.
  const allFundPlanFlows = events.flatMap((e) => e.flows).filter((f) => oursIds.has(f.holderId)).map((f) => ({ date: f.date, amount: f.amount }));
  const allFundsAll = flowReturns([...allFundActualFlows, ...allFundPlanFlows, ...residualFlows]);
  const upcoming = [...closingFlows, ...planFlows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const next = upcoming.length ? (() => {
    const first = upcoming[0].date;
    const same = upcoming.filter((f) => f.date === first);
    return { ...same[0], amount: sum(same.map((f) => f.amount)), positionId: null, holderId: null };
  })() : null;

  // ---------- by year, actual then projected ----------
  const years_ = new Map<string, { paidIn: number; distributed: number; projected: boolean }>();
  for (const f of [...allOurFlows, ...residualFlows]) {
    const y = f.date.slice(0, 4);
    const row = years_.get(y) ?? { paidIn: 0, distributed: 0, projected: false };
    if (f.amount < 0) row.paidIn += -f.amount; else row.distributed += f.amount;
    if (f.projected) row.projected = true;
    years_.set(y, row);
  }
  let cumulative = 0;
  const byYear = [...years_.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([year, v]) => {
    cumulative += v.distributed - v.paidIn;
    return { year, paidIn: v.paidIn, distributed: v.distributed, net: v.distributed - v.paidIn, cumulative, projected: v.projected };
  });

  // ---------- the exit, and what it pays us as the multiple and EBITDA move ----------
  const exitEvent = [...eventRows].reverse().find((e) => e.kind === 'FULL_EXIT' && !e.skipped) ?? null;
  let exit: PeInvestment['exit'] = null;
  if (exitEvent && exitEvent.enterpriseValue != null) {
    const ebitda = (input.page.exitEbitda ?? input.plan.find((l) => l.id === exitEvent.lineId)?.ebitda ?? company.ltmEbitda) ?? null;
    const base = exitEvent.multiple ?? (ebitda ? exitEvent.enterpriseValue / ebitda : null);
    const sensitivity: PeSensitivity[] = [];
    const runAt = (multiple: number, atEbitda: number): PeSensitivity => ({
      multiple, ebitda: atEbitda, enterpriseValue: multiple * atEbitda, ...rerunExit(input, classes, holders, multiple, atEbitda),
    });
    if (ebitda && base) {
      for (const step of [-2, -1, 0, 1, 2]) {
        const m = r2(base + step);
        if (m > 0) sensitivity.push(runAt(m, ebitda));
      }
    }
    // Multiple x EBITDA: the same plan run again at the base multiple +/- 2 turns and EBITDA +/- 20% in 10% steps.
    let sensitivityGrid: PeSensitivityGrid | null = null;
    if (ebitda && base) {
      const multiples = [-2, -1, 0, 1, 2].map((step) => r2(base + step)).filter((m) => m > 0);
      const ebitdas = [...new Set([0.8, 0.9, 1, 1.1, 1.2].map((f) => (f === 1 ? ebitda : Math.round(ebitda * f))).filter((e) => e > 0))];
      sensitivityGrid = { multiples, ebitdas, cells: multiples.flatMap((m) => ebitdas.map((e) => runAt(m, e))) };
    }
    const waterfall = exitEvent.waterfall ? { ...exitEvent.waterfall, byHolder: withExitBasis(exitEvent.waterfall.byHolder, exitEvent.lineId, events, allFundActualFlows, holders) } : null;
    exit = { ...exitEvent, waterfall, sensitivity, sensitivityGrid };
  }

  // ---------- flags ----------
  const untied = classRows.filter((c) => !c.ties && c.holders > 0);
  for (const c of untied) flags.push({ severity: 'WARN', area: 'captable', text: `${c.name}: holders add up to ${Math.round(c.heldUnits).toLocaleString('en-US')} against ${Math.round((c.debt ? c.principal : c.units) ?? 0).toLocaleString('en-US')} outstanding, so the cap table does not tie. Shares of the class are taken over what the holders hold.` });
  if (pro) flags.push({ severity: 'INFO', area: 'captable', text: `${input.deal?.name ?? 'The deal'} has not closed: the cap table shows our proposed positions as if they closed on ${pro.closeDate}, and each proposal is paid in then.` });
  if (evFrom === 'NONE') flags.push({ severity: 'HIGH', area: 'overview', text: 'No enterprise value on file and no EBITDA and multiple to work one out: nothing is valued through the waterfall.' });
  for (const c of classRows.filter((x) => x.kind === 'BRIDGE' && (x.principal ?? 0) > 0 && x.maturity)) {
    const repaid = eventRows.some((e) => e.kind === 'BRIDGE_REPAY' && !e.skipped && (!e.classId || e.classId === c.id) && e.date <= c.maturity!);
    const monthsLeft = years(asOf, c.maturity!) * 12;
    if (!repaid) flags.push({ severity: monthsLeft < 6 ? 'HIGH' : 'WARN', area: 'equityflows', text: `${c.name} matures ${c.maturity} with ${Math.round(c.principal!).toLocaleString('en-US')} outstanding and no takeout in the plan before then.` });
  }
  for (const c of classRows.filter((x) => x.kind === 'PREFERRED' && x.pref && x.valueNow != null && x.valueNow < x.pref.preference - 1)) {
    flags.push({ severity: 'HIGH', area: 'captable', text: `${c.name} is worth ${Math.round(c.valueNow!).toLocaleString('en-US')} at the mark, short of its ${Math.round(c.pref!.preference).toLocaleString('en-US')} preference: common is worth nothing.` });
  }
  for (const c of classRows.filter((x) => x.kind === 'INCENTIVE' && now && (x.strikePrice ?? 0) >= now.commonPerUnit)) {
    flags.push({ severity: 'INFO', area: 'captable', text: `${c.name} is out of the money at the mark: common is worth ${now!.commonPerUnit.toFixed(2)} a unit against a ${c.strikePrice?.toFixed(2)} strike.` });
  }
  if (company.ltmEbitda && debt) {
    const lev = (debt - cash) / company.ltmEbitda;
    if (lev > 6.5) flags.push({ severity: 'WARN', area: 'overview', text: `Net leverage is ${lev.toFixed(1)}x LTM EBITDA.` });
  }
  if (!exited) flags.push({ severity: 'INFO', area: 'equityflows', text: input.plan.length ? 'The plan has no exit after the As Of date: what is left is valued at the mark at the last plan date, not as cash.' : 'No plan lines on file: only the flows already made are shown, and what is held is valued at the mark.' });
  for (const e of eventRows.filter((x) => x.skipped && x.date > asOf)) flags.push({ severity: 'WARN', area: 'equityflows', text: `${e.name} (${e.date}) did nothing: ${e.skipped}` });
  const thisClass = classRows.find((c) => c.isThis);
  if (input.securityId && !thisClass) flags.push({ severity: 'WARN', area: 'overview', text: 'This security is not one of the company\'s classes: give it a PE class kind.' });
  const ourCost = sum(fundRows.map((f) => f.cost));
  if (ourCost && oursValueNow && oursValueNow < ourCost * 0.9) flags.push({ severity: 'WARN', area: 'overview', text: `Our holdings are worth ${Math.round(oursValueNow).toLocaleString('en-US')} through the waterfall, ${Math.round((1 - oursValueNow / ourCost) * 100)}% below cost.` });
  const order = { HIGH: 0, WARN: 1, INFO: 2 } as const;
  flags.sort((a, b) => order[a.severity] - order[b.severity]);

  assumptions.push(
    evFrom === 'RECORD' ? 'The enterprise value now is the one kept on the company.' : evFrom === 'MULTIPLE' ? 'The enterprise value now is LTM EBITDA times the EV multiple on the company.' : 'No enterprise value now.',
    'The waterfall pays debt by rank (its balance; a PIK balance grows at its coupon), then each preferred its preference (paid in times the liquidation multiple, plus accreted dividends) unless converting pays it more, then common, converted or participating preferred and vested incentive units over their strike at one value per common unit.',
    'Planned lines after the As Of date are stepped in date order; lines on or before it are history and read from the records. An infusion or draw is funded by the class\'s holders pro rata; a realization pays each holder its units\' share of what its class is paid; a recap dividend goes to common units.',
    'Incentive units vest fully on an exit; a partial realization sells the share vested then.',
    'Equity returns count only our funds\' equity and bridge stakes, every flow made and planned; all-funds returns add our credit funds\' debt positions (principal funded, repayments and exit payouts). A holder\'s total MOIC at the exit adds its interim proceeds to what it is paid at the exit, over its cost basis on file plus planned calls.',
  );

  return {
    ok: true, reason: null, asOfDate: asOf, securityId: input.securityId,
    company: { ...company, enterpriseValueNow: mark, evFrom, debt, netDebt: debt - cash, netLeverage: company.ltmEbitda ? (debt - cash) / company.ltmEbitda : null },
    deal: input.deal, proForma: pro ? { closeDate: pro.closeDate } : null, inputs: page, classes: classRows, holders: holderRows,
    ownership: { fdUnits: fdTotal, ourFdPct: fdTotal ? ourFd : null, byKind: [...byKind.entries()].map(([kind, v]) => ({ kind, label: HOLDER_LABEL[kind], ...v })).sort((a, b) => b.fdPct - a.fdPct) },
    valueNow, funds: fundRows,
    ours: {
      cost: ourCost, fairValue: sum(fundRows.map((f) => f.fairValue)), valueNow: oursValueNow, paidIn: totalPaidIn, distributed: totalDist,
      projectedCalls: totalCalls, projectedDistributions: totalDists, residual: totalResidual, irrToDate: toDate.irr, moicToDate: toDate.moic,
      irrProjected: projectedAll.irr, moicProjected: projectedAll.moic, allFundsIrr: allFundsAll.irr, allFundsMoic: allFundsAll.moic, nextFlow: next,
    },
    events: eventRows, balanceSheet: balanceSheetOf(input.statements ?? null, classRows, debt, cash, pro?.closeDate ?? null), exit, byYear, flags, assumptions,
  };
}

/** The reported balance sheet, tied to the cap table: its debt and cash against the classes', each class at book and at value. */
function balanceSheetOf(st: PeStatementsInput | null, classes: PeClass[], debt: number, cash: number, closeDate: string | null): PeBalanceSheet | null {
  if (!st || !st.columns.length) return null;
  const at = (code: string) => st.lines.find((l) => l.code === code)?.values[0] ?? null;
  const tie = (key: 'debt' | 'cash', label: string, statement: number | null, capTable: number | null) => ({ key, label, statement, capTable, diff: statement != null && capTable != null ? statement - capTable : null });
  return {
    ...st,
    ties: [tie('debt', 'Debt', at('STATEMENT_DEBT'), debt), tie('cash', 'Cash', at('STATEMENT_CASH'), cash)],
    byClass: classes.map((c) => ({
      classId: c.id, name: c.name, kind: c.kind, kindLabel: c.kindLabel, debt: c.debt,
      book: c.debt ? c.principal : c.units != null && c.issuePrice != null ? c.units * c.issuePrice : null, valueNow: c.valueNow,
    })),
    beforeClose: closeDate && st.columns[0].end < closeDate ? closeDate : null,
  };
}

/**
 * The plan run again with the exit at one multiple and EBITDA: what it pays all our funds in all,
 * and the returns on our equity and bridge stakes separately from all our funds (credit debt included).
 */
function rerunExit(
  input: PeInput, classes: ClassInput[], holders: HolderInput[], multiple: number, ebitda: number,
): Omit<PeSensitivity, 'multiple' | 'ebitda' | 'enterpriseValue'> {
  const page = { ...(input.page ?? NO_OVERRIDES), exitMultiple: multiple, exitEbitda: ebitda };
  const state = initialState(input.asOfDate, classes, holders);
  const events = runPlan(state, input.plan, input.company!, page);
  const kindOf = new Map(classes.map((c) => [c.id, c.kind]));
  const ourIds = new Set(holders.filter((h) => h.source === 'POSITION' && h.fundId).map((h) => h.id));
  // Same split as the company run: our equity and bridge stakes, without credit funds' senior debt and notes.
  const stakeIds = new Set(holders.filter((h) => h.source === 'POSITION' && h.fundId && !['SENIOR_DEBT', 'BOND'].includes(kindOf.get(h.classId) ?? '')).map((h) => h.id));
  const actual = input.actual.filter((f) => (f.date <= input.asOfDate || f.projected) && f.signed !== 0);
  const planFlows = events.flatMap((e) => e.flows);
  const returns = (ids: Set<string>) => flowReturns([
    ...actual.filter((f) => ids.has(f.positionId)).map((f) => ({ date: f.date, amount: f.signed })),
    ...planFlows.filter((f) => ids.has(f.holderId)).map((f) => ({ date: f.date, amount: f.amount })),
  ]);
  const equity = returns(stakeIds);
  const all = returns(ourIds);
  const exitLine = events.find((e) => e.line.kind === 'FULL_EXIT' && !e.skipped);
  const toUs = exitLine ? sum(exitLine.flows.filter((f) => ourIds.has(f.holderId)).map((f) => f.amount)) : 0;
  const byClass = exitLine?.waterfall ? [...exitLine.waterfall.paidTo].map(([classId, paid]) => ({ classId, paid })) : [];
  return { toUs, equityMoic: equity.moic, equityIrr: equity.irr, allFundsMoic: all.moic, allFundsIrr: all.irr, byClass };
}
