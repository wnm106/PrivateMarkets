/**
 * A private equity investment's capitalization and its equity cash flows: the company's fully diluted
 * cap table at a date, the waterfall an enterprise value pays down that table (debt, then the bridge,
 * then preferred, then common and the incentive units over their strike), and the company's plan
 * (infusions, bridge draws and takeouts, a dividend recap, partial and full realizations) stepped date
 * by date into each holder's cash flows. Pure: no database. The store (pe-investment-store.ts) reads
 * the records at the caller's As Of and Knowledge dates; investment.ts arranges the result.
 */

export type ClassKind = 'SENIOR_DEBT' | 'BOND' | 'BRIDGE' | 'PREFERRED' | 'COMMON' | 'INCENTIVE';
export const CLASS_KINDS: readonly ClassKind[] = ['SENIOR_DEBT', 'BOND', 'BRIDGE', 'PREFERRED', 'COMMON', 'INCENTIVE'];
export const KIND_LABEL: Record<ClassKind, string> = {
  SENIOR_DEBT: 'Senior debt', BOND: 'Bonds', BRIDGE: 'Bridge financing', PREFERRED: 'Preferred equity', COMMON: 'Common equity', INCENTIVE: 'Incentive units',
};
/** Where a kind ranks when the class keeps no rank of its own: debt first, equity last. */
export const KIND_RANK: Record<ClassKind, number> = { SENIOR_DEBT: 1, BOND: 2, BRIDGE: 3, PREFERRED: 4, COMMON: 5, INCENTIVE: 5 };
export const isDebt = (k: ClassKind) => k === 'SENIOR_DEBT' || k === 'BOND' || k === 'BRIDGE';
export const isEquity = (k: ClassKind) => !isDebt(k);

export type HolderKind = 'FUND' | 'CO_INVEST' | 'EMPLOYEE' | 'MANAGEMENT' | 'CO_SPONSOR' | 'LENDER' | 'OTHER';
export const HOLDER_LABEL: Record<HolderKind, string> = {
  FUND: 'Our funds', CO_INVEST: 'Co-invest vehicle', EMPLOYEE: 'Employee co-invest', MANAGEMENT: 'Management', CO_SPONSOR: 'Co-sponsor', LENDER: 'Lenders and noteholders', OTHER: 'Other holders',
};

export type PlanKind = 'EQUITY_INFUSION' | 'FOLLOW_ON' | 'BRIDGE_DRAW' | 'BRIDGE_REPAY' | 'DIVIDEND_RECAP' | 'PARTIAL_REALIZATION' | 'FULL_EXIT';
export const PLAN_KINDS: readonly PlanKind[] = ['EQUITY_INFUSION', 'FOLLOW_ON', 'BRIDGE_DRAW', 'BRIDGE_REPAY', 'DIVIDEND_RECAP', 'PARTIAL_REALIZATION', 'FULL_EXIT'];
export const PLAN_LABEL: Record<PlanKind, string> = {
  EQUITY_INFUSION: 'Equity infusion', FOLLOW_ON: 'Follow-on', BRIDGE_DRAW: 'Bridge draw', BRIDGE_REPAY: 'Bridge takeout',
  DIVIDEND_RECAP: 'Dividend recap', PARTIAL_REALIZATION: 'Partial realization', FULL_EXIT: 'Exit',
};

/** One class of the company's capitalization: a security issued by the company. */
export interface ClassInput {
  id: string;
  code: string;
  name: string;
  kind: ClassKind;
  /** 1 is paid first. Classes with the same rank share pro rata. */
  rank: number;
  /** Debt: principal outstanding at the As Of date. */
  principal: number | null;
  couponPct: number | null;
  /** Debt that pays its interest in kind: the balance grows at the coupon until it is repaid. */
  pik: boolean;
  maturity: string | null;
  /** Equity: units (shares) outstanding at the As Of date. */
  units: number | null;
  /** Preferred and the price new units are issued at. */
  issuePrice: number | null;
  /** Preferred: dividend a year, percent, accreting (compounded yearly) from accrualStart. */
  prefRatePct: number | null;
  accrualStart: string | null;
  /** Preferred: what it takes back before common, as a multiple of what was paid in. */
  liqPrefMultiple: number | null;
  /** Preferred: takes its preference and then shares with common as if converted. */
  participating: boolean;
  /** Preferred: common units each preferred unit converts into. */
  conversionRatio: number | null;
  /** Incentive units: the common value per unit above which a unit shares. */
  strikePrice: number | null;
  /** Incentive units: share vested at the As Of date, percent. */
  vestedPct: number | null;
  /** The mark on file per unit (equity) or per 100 (debt). */
  price: number | null;
}

/** Who holds how much of one class. Our funds are positions; everyone else is a cap table holding. */
export interface HolderInput {
  id: string;
  source: 'POSITION' | 'HOLDING';
  classId: string;
  name: string;
  kind: HolderKind;
  fundId: string | null;
  fundName: string | null;
  /** Units for equity, principal for debt. */
  units: number;
  cost: number | null;
  fairValue: number | null;
  hypothetical: boolean;
}

/** One line of the company's plan: a dated event the equity cash flows are modelled from. */
export interface PlanLine {
  id: string;
  name: string;
  date: string;
  kind: PlanKind;
  /** The company-level amount: the infusion, the draw, the recap dividend. Blank on a takeout repays it all. */
  amount: number | null;
  /** The class the money goes into or comes out of. */
  classId: string | null;
  /**
   * A takeout: the debt class that funds it (the permanent financing that replaces a bridge). Its balance
   * grows by what the takeout repays. Blank: the takeout is paid from cash or new equity outside the stack.
   */
  fundedById?: string | null;
  /** A realization's price: the enterprise value, or EBITDA times a multiple. */
  enterpriseValue: number | null;
  ebitda: number | null;
  multiple: number | null;
  /** A partial realization: the share of every equity class sold, percent. */
  soldPct: number | null;
  note: string | null;
}

export interface CompanyInput {
  ltmEbitda: number | null;
  evMultiple: number | null;
  /** A kept enterprise value wins over EBITDA times the multiple. */
  enterpriseValue: number | null;
  cash: number | null;
}

// ======================================================================== dates and small sums

const DAY = 86_400_000;
export const years = (from: string, to: string) => Math.max(0, (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY / 365);
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

// ======================================================================== the state the plan steps

/** One block of preferred units issued at one date: its dividend accretes from then. */
interface PrefLot { units: number; base: number; start: string }

/** A class as it stands at one date. */
export interface ClassState {
  input: ClassInput;
  /** Debt: principal at `at` (a PIK class accreted to it). */
  principal: number;
  /** Equity: units outstanding. */
  units: number;
  /** Preferred: the blocks its units were issued in. */
  lots: PrefLot[];
  /** Incentive: share vested, 0-1. */
  vested: number;
  at: string;
  repaid: boolean;
}

export interface State {
  date: string;
  classes: Map<string, ClassState>;
  /** Units (or principal) each holder has, by holder id. */
  holdings: Map<string, number>;
  holders: Map<string, HolderInput>;
}

export function initialState(asOf: string, classes: ClassInput[], holders: HolderInput[]): State {
  const live = holders.filter((h) => !h.hypothetical);
  const state: State = { date: asOf, classes: new Map(), holdings: new Map(), holders: new Map(live.map((h) => [h.id, h])) };
  for (const c of classes) {
    const held = sum(live.filter((h) => h.classId === c.id).map((h) => h.units));
    const units = isEquity(c.kind) ? (c.units ?? held) : 0;
    const principal = isDebt(c.kind) ? (c.principal ?? held) : 0;
    const issue = c.issuePrice ?? 1;
    state.classes.set(c.id, {
      input: c, principal, units, vested: Math.min(1, Math.max(0, (c.vestedPct ?? 100) / 100)), at: asOf, repaid: false,
      lots: c.kind === 'PREFERRED' ? [{ units, base: units * issue, start: c.accrualStart ?? asOf }] : [],
    });
  }
  for (const h of live) state.holdings.set(h.id, h.units);
  return state;
}

/** Carry the debt forward to a date: a PIK balance grows at its coupon, compounded yearly. */
export function accrue(state: State, date: string): void {
  for (const c of state.classes.values()) {
    if (c.repaid || !isDebt(c.input.kind) || date <= c.at) continue;
    if (c.input.pik && c.input.couponPct) {
      const grow = (1 + c.input.couponPct / 100) ** years(c.at, date);
      c.principal *= grow;
      for (const [id, h] of state.holders) if (h.classId === c.input.id) state.holdings.set(id, (state.holdings.get(id) ?? 0) * grow);
    }
    c.at = date;
  }
  state.date = date;
}

/** Preferred: paid in, and paid in plus dividends accreted to the date. */
export function prefValue(c: ClassState, date: string): { base: number; accreted: number; preference: number } {
  const rate = (c.input.prefRatePct ?? 0) / 100;
  const base = sum(c.lots.map((l) => l.base));
  const accreted = sum(c.lots.map((l) => l.base * (1 + rate) ** years(l.start, date)));
  const multiple = c.input.liqPrefMultiple ?? 1;
  // The preference is the money paid in times the multiple, plus the dividends accreted on it.
  return { base, accreted, preference: base * multiple + (accreted - base) };
}

// ======================================================================== the waterfall

export interface WaterfallStep {
  classId: string;
  name: string;
  kind: ClassKind;
  rank: number;
  /** What the class is owed (debt: balance; preferred: its preference; common: nothing fixed). */
  claim: number | null;
  /** What it is paid at this value. */
  paid: number;
  shortfall: number;
  perUnit: number | null;
  /** Preferred: converted to common because that paid more. */
  converted: boolean;
  /** Value left for the classes below after this one. */
  after: number;
}

export interface Waterfall {
  date: string;
  enterpriseValue: number;
  cash: number;
  /** Enterprise value plus cash, less every debt claim. */
  equityValue: number;
  /** The value per common unit the residual sets. */
  commonPerUnit: number;
  steps: WaterfallStep[];
  /** What each class is paid, by id. */
  paidTo: Map<string, number>;
}

/**
 * What a sale at `enterpriseValue` on `date` pays each class. Debt by rank takes its balance; preferred
 * by rank takes its preference (or converts when converting pays more; participating takes both);
 * what is left is shared by common units, converted preferred and vested incentive units over their
 * strike, at the value per common unit that uses it up exactly.
 */
export function waterfall(state: State, enterpriseValue: number, cash: number, date: string, opts: { vestAll?: boolean } = {}): Waterfall {
  const live = [...state.classes.values()].filter((c) => !c.repaid);
  const steps: WaterfallStep[] = [];
  const paidTo = new Map<string, number>();
  let left = Math.max(0, enterpriseValue + cash);

  const debts = live.filter((c) => isDebt(c.input.kind));
  const ranks = [...new Set(debts.map((c) => c.input.rank))].sort((a, b) => a - b);
  let debtClaims = 0;
  for (const rank of ranks) {
    const at = debts.filter((c) => c.input.rank === rank);
    const owed = sum(at.map((c) => c.principal));
    debtClaims += owed;
    const pay = Math.min(left, owed);
    for (const c of at) {
      const share = owed ? (c.principal / owed) * pay : 0;
      paidTo.set(c.input.id, share);
      steps.push({ classId: c.input.id, name: c.input.name, kind: c.input.kind, rank, claim: c.principal, paid: share, shortfall: c.principal - share, perUnit: c.principal ? (share / c.principal) * 100 : null, converted: false, after: 0 });
    }
    left -= pay;
    for (const s of steps.filter((x) => x.rank === rank)) s.after = left;
  }
  const equityValue = Math.max(0, enterpriseValue + cash - debtClaims);

  const prefs = live.filter((c) => c.input.kind === 'PREFERRED').sort((a, b) => a.input.rank - b.input.rank);
  const commons = live.filter((c) => c.input.kind === 'COMMON');
  const incentives = live.filter((c) => c.input.kind === 'INCENTIVE');
  const prefOf = new Map(prefs.map((c) => [c.input.id, prefValue(c, date)]));
  const vestedOf = (c: ClassState) => (opts.vestAll ? 1 : c.vested);

  /** The value per common unit that shares `pool` among common, the given converted or participating preferred, and incentive units. */
  const solve = (pool: number, sharing: ClassState[]): number => {
    const commonUnits = sum(commons.map((c) => c.units)) + sum(sharing.map((c) => c.units * (c.input.conversionRatio ?? 1)));
    const take = (p: number) => commonUnits * p + sum(incentives.map((c) => c.units * vestedOf(c) * Math.max(0, p - (c.input.strikePrice ?? 0))));
    if (pool <= 0) return 0;
    let lo = 0;
    let hi = Math.max(1, pool / Math.max(commonUnits, 1e-9));
    while (take(hi) < pool && hi < 1e12) hi *= 2;
    for (let i = 0; i < 100; i += 1) { const mid = (lo + hi) / 2; if (take(mid) < pool) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
  };

  // Each non-participating preferred converts only when converting pays it more; settle that by trying each choice until it holds.
  let converting = new Set<string>();
  let perUnit = 0;
  let preferenceTaken = new Map<string, number>();
  for (let round = 0; round < 6; round += 1) {
    let pool = left;
    preferenceTaken = new Map();
    for (const c of prefs) {
      if (converting.has(c.input.id)) continue;
      const take = Math.min(pool, prefOf.get(c.input.id)!.preference);
      preferenceTaken.set(c.input.id, take);
      pool -= take;
    }
    const sharing = prefs.filter((c) => converting.has(c.input.id) || c.input.participating);
    perUnit = solve(pool, sharing);
    const next = new Set(prefs.filter((c) => !c.input.participating && c.units * (c.input.conversionRatio ?? 1) * perUnit > prefOf.get(c.input.id)!.preference).map((c) => c.input.id));
    if ([...next].every((id) => converting.has(id)) && [...converting].every((id) => next.has(id))) break;
    converting = next;
  }

  let after = left;
  for (const c of prefs) {
    const conv = converting.has(c.input.id);
    const preference = prefOf.get(c.input.id)!.preference;
    const taken = conv ? 0 : (preferenceTaken.get(c.input.id) ?? 0);
    const shared = conv || c.input.participating ? c.units * (c.input.conversionRatio ?? 1) * perUnit : 0;
    const paid = taken + shared;
    after -= taken;
    paidTo.set(c.input.id, paid);
    steps.push({ classId: c.input.id, name: c.input.name, kind: 'PREFERRED', rank: c.input.rank, claim: preference, paid, shortfall: conv ? 0 : Math.max(0, preference - taken), perUnit: c.units ? paid / c.units : null, converted: conv, after: Math.max(0, after - shared) });
  }
  for (const c of commons) {
    const paid = c.units * perUnit;
    paidTo.set(c.input.id, paid);
    steps.push({ classId: c.input.id, name: c.input.name, kind: 'COMMON', rank: c.input.rank, claim: null, paid, shortfall: 0, perUnit, converted: false, after: 0 });
  }
  for (const c of incentives) {
    const per = vestedOf(c) * Math.max(0, perUnit - (c.input.strikePrice ?? 0));
    const paid = c.units * per;
    paidTo.set(c.input.id, paid);
    steps.push({ classId: c.input.id, name: c.input.name, kind: 'INCENTIVE', rank: c.input.rank, claim: null, paid, shortfall: 0, perUnit: per, converted: false, after: 0 });
  }
  steps.sort((a, b) => a.rank - b.rank || CLASS_KINDS.indexOf(a.kind) - CLASS_KINDS.indexOf(b.kind));
  return { date, enterpriseValue, cash, equityValue, commonPerUnit: perUnit, steps, paidTo };
}

/** Each holder's part of what a class is paid, by their units of it. */
export function shareOut(state: State, classId: string, amount: number): Map<string, number> {
  const out = new Map<string, number>();
  const c = state.classes.get(classId);
  if (!c) return out;
  const ids = [...state.holders.values()].filter((h) => h.classId === classId).map((h) => h.id);
  const held = sum(ids.map((id) => state.holdings.get(id) ?? 0));
  // Debt: share by principal held; equity: by units held. A class whose holders do not add up to it is shared over what they hold.
  if (!held) return out;
  for (const id of ids) out.set(id, (amount * (state.holdings.get(id) ?? 0)) / held);
  return out;
}

// ======================================================================== the plan

export interface PlanFlow {
  lineId: string;
  date: string;
  kind: PlanKind;
  holderId: string;
  classId: string;
  /** From the holder's side: money put in negative, money back positive. */
  amount: number;
}

export interface PlanEvent {
  line: PlanLine;
  /** The enterprise value a realization ran at, and how it was set. */
  enterpriseValue: number | null;
  evFrom: 'LINE' | 'EBITDA_X_MULTIPLE' | 'PAGE' | 'MARK' | null;
  /** The company-level amount the line moved (an infusion, a draw, a dividend, a sale's proceeds). */
  amount: number;
  waterfall: Waterfall | null;
  flows: PlanFlow[];
  /** Why a line did nothing, when it did nothing. */
  skipped: string | null;
  /** Debt raised by the line (a recap's new borrowing, a takeout's permanent financing), into which class. */
  raised: { classId: string; amount: number } | null;
  /** Each class's balance once the line has run: principal for debt, units for equity. */
  after: Record<string, number>;
}

/** The page's changes to the plan: the exit's multiple, EBITDA or date, and the share a partial sale sells. */
export interface PlanOverrides {
  exitMultiple: number | null;
  exitEbitda: number | null;
  exitDate: string | null;
  partialSoldPct: number | null;
}
export const NO_OVERRIDES: PlanOverrides = { exitMultiple: null, exitEbitda: null, exitDate: null, partialSoldPct: null };

/** The enterprise value a realization line sells at: the page's change, the line's value, EBITDA times its multiple, else the mark. */
export function lineValue(line: PlanLine, company: CompanyInput, page: PlanOverrides): { ev: number | null; from: PlanEvent['evFrom'] } {
  const isExit = line.kind === 'FULL_EXIT';
  if (isExit && (page.exitMultiple != null || page.exitEbitda != null)) {
    const ebitda = page.exitEbitda ?? line.ebitda ?? company.ltmEbitda;
    const multiple = page.exitMultiple ?? line.multiple ?? company.evMultiple;
    if (ebitda != null && multiple != null) return { ev: ebitda * multiple, from: 'PAGE' };
  }
  if (line.enterpriseValue != null) return { ev: line.enterpriseValue, from: 'LINE' };
  const ebitda = line.ebitda ?? company.ltmEbitda;
  const multiple = line.multiple ?? company.evMultiple;
  if (line.multiple != null && ebitda != null) return { ev: ebitda * line.multiple, from: 'EBITDA_X_MULTIPLE' };
  const mark = markValue(company);
  if (mark != null) return { ev: mark, from: 'MARK' };
  return { ev: multiple != null && ebitda != null ? ebitda * multiple : null, from: multiple != null && ebitda != null ? 'EBITDA_X_MULTIPLE' : null };
}

/** The company's enterprise value on file: kept, or LTM EBITDA times the multiple. */
export const markValue = (c: CompanyInput) => c.enterpriseValue ?? (c.ltmEbitda != null && c.evMultiple != null ? c.ltmEbitda * c.evMultiple : null);

/** Fund a class: new units (or principal) issued and paid for by its holders pro rata. */
function fund(state: State, line: PlanLine, classId: string, amount: number): PlanFlow[] {
  const c = state.classes.get(classId)!;
  const parts = shareOut(state, classId, amount);
  const flows: PlanFlow[] = [];
  if (isDebt(c.input.kind)) {
    c.principal += amount;
    c.repaid = false;
    for (const [id, part] of parts) state.holdings.set(id, (state.holdings.get(id) ?? 0) + part);
  } else {
    const price = c.input.issuePrice ?? c.input.price ?? 1;
    const units = amount / price;
    c.units += units;
    if (c.input.kind === 'PREFERRED') c.lots.push({ units, base: amount, start: line.date });
    for (const [id, part] of parts) state.holdings.set(id, (state.holdings.get(id) ?? 0) + part / price);
  }
  for (const [id, part] of parts) flows.push({ lineId: line.id, date: line.date, kind: line.kind, holderId: id, classId, amount: -part });
  return flows;
}

/** Pay a class out and shrink it by `fraction` (1 = all of it). */
function payOut(state: State, line: PlanLine, classId: string, amount: number, fraction: number): PlanFlow[] {
  const c = state.classes.get(classId)!;
  const parts = shareOut(state, classId, amount);
  const flows: PlanFlow[] = [];
  for (const [id, part] of parts) {
    if (part) flows.push({ lineId: line.id, date: line.date, kind: line.kind, holderId: id, classId, amount: part });
    state.holdings.set(id, (state.holdings.get(id) ?? 0) * (1 - fraction));
  }
  if (isDebt(c.input.kind)) c.principal *= 1 - fraction;
  else { c.units *= 1 - fraction; for (const l of c.lots) { l.units *= 1 - fraction; l.base *= 1 - fraction; } }
  if (fraction >= 1 - 1e-12) c.repaid = true;
  return flows;
}

/**
 * Step the plan's lines after the As Of date, in date order, from the cap table at the As Of date.
 * Lines on or before the As Of date are history: what they did is already on the records.
 */
export function runPlan(state: State, lines: PlanLine[], company: CompanyInput, page: PlanOverrides): PlanEvent[] {
  const events: PlanEvent[] = [];
  const asOf = state.date;
  const dated = lines.map((l) => (l.kind === 'FULL_EXIT' && page.exitDate ? { ...l, date: page.exitDate } : l));
  const ahead = dated.filter((l) => l.date > asOf).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : PLAN_KINDS.indexOf(a.kind) - PLAN_KINDS.indexOf(b.kind)));
  let exited = false;
  for (const line of ahead) {
    const ev: PlanEvent = { line, enterpriseValue: null, evFrom: null, amount: 0, waterfall: null, flows: [], skipped: null, raised: null, after: {} };
    events.push(ev);
    if (exited) { ev.skipped = 'After the exit: nothing is left to move.'; continue; }
    accrue(state, line.date);
    const target = line.classId ? state.classes.get(line.classId) ?? null : null;
    switch (line.kind) {
      case 'EQUITY_INFUSION':
      case 'FOLLOW_ON':
      case 'BRIDGE_DRAW': {
        const want = line.kind === 'BRIDGE_DRAW' ? 'BRIDGE' : null;
        const c = target ?? [...state.classes.values()].find((x) => (want ? x.input.kind === want : x.input.kind === 'PREFERRED' || x.input.kind === 'COMMON')) ?? null;
        if (!c || !line.amount) { ev.skipped = !c ? 'No class to fund.' : 'No amount on the line.'; break; }
        ev.amount = line.amount;
        ev.flows = fund(state, line, c.input.id, line.amount);
        break;
      }
      case 'BRIDGE_REPAY': {
        const c = target ?? [...state.classes.values()].find((x) => x.input.kind === 'BRIDGE' && !x.repaid) ?? null;
        if (!c || c.repaid) { ev.skipped = 'No bridge outstanding.'; break; }
        const owed = c.principal;
        const pay = line.amount != null ? Math.min(line.amount, owed) : owed;
        ev.amount = pay;
        ev.flows = payOut(state, line, c.input.id, pay, owed ? pay / owed : 1);
        // The permanent financing that replaces the bridge carries what was repaid.
        const by = line.fundedById ? state.classes.get(line.fundedById) ?? null : null;
        if (by && isDebt(by.input.kind) && by.input.id !== c.input.id && pay > 0) {
          accrue(state, line.date);
          by.principal += pay;
          by.repaid = false;
          ev.raised = { classId: by.input.id, amount: pay };
        }
        break;
      }
      case 'DIVIDEND_RECAP': {
        if (!line.amount) { ev.skipped = 'No amount on the line.'; break; }
        // New debt into the class named (if any); the dividend goes to common units pro rata.
        if (target && isDebt(target.input.kind)) { target.principal += line.amount; target.repaid = false; ev.raised = { classId: target.input.id, amount: line.amount }; }
        const commons = [...state.classes.values()].filter((c) => c.input.kind === 'COMMON' && !c.repaid);
        const units = sum(commons.map((c) => c.units));
        ev.amount = line.amount;
        for (const c of commons) {
          const parts = shareOut(state, c.input.id, units ? (line.amount * c.units) / units : 0);
          for (const [id, part] of parts) if (part) ev.flows.push({ lineId: line.id, date: line.date, kind: line.kind, holderId: id, classId: c.input.id, amount: part });
        }
        break;
      }
      case 'PARTIAL_REALIZATION':
      case 'FULL_EXIT': {
        const { ev: value, from } = lineValue(line, company, page);
        if (value == null) { ev.skipped = 'No enterprise value: give the line a value, or EBITDA and a multiple.'; break; }
        ev.enterpriseValue = value;
        ev.evFrom = from;
        const full = line.kind === 'FULL_EXIT';
        const soldPct = full ? 100 : (page.partialSoldPct ?? line.soldPct ?? 0);
        const fraction = Math.min(1, Math.max(0, soldPct / 100));
        if (!fraction) { ev.skipped = 'Nothing sold: the line sells 0%.'; break; }
        const w = waterfall(state, value, company.cash ?? 0, line.date, { vestAll: full });
        ev.waterfall = w;
        for (const c of [...state.classes.values()].filter((x) => !x.repaid && (full || isEquity(x.input.kind)))) {
          const paid = (w.paidTo.get(c.input.id) ?? 0) * fraction;
          ev.amount += paid;
          ev.flows.push(...payOut(state, line, c.input.id, paid, fraction));
        }
        if (full) exited = true;
        break;
      }
    }
    ev.after = Object.fromEntries([...state.classes.values()].map((c) => [c.input.id, c.repaid ? 0 : isDebt(c.input.kind) ? c.principal : c.units]));
  }
  return events;
}
