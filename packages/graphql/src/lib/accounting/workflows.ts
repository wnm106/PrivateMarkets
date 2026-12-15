/**
 * Accounting workflows: what a new loan, a global paydown, a contract roll, a cross transfer and a
 * restructuring write, worked out before anything is written (docs/INVESTMENT_ACCOUNTING.md, "Workflows").
 *
 * Each plan is the records the booking will write (cash flows on positions, the positions and tranches
 * they need, contracts) and the value changes it makes, with a preview of what each basis carries,
 * relieves and realizes. The ledger reads only the cash flows (POSITION_CASHFLOW) and the contracts, so a
 * booking is those records and the books' next run; a rollback marks them rolled back.
 *
 * Pure: workflow-store.ts reads the holdings and contracts and writes the plan.
 */
import { indexLabel } from '../cashflow-engine/indexes';
import { addMonths, FREQUENCY_MONTHS, TERM_ATTRIBUTES, type Frequency } from '../cashflow-engine';
import { allocate, money } from './money';
import type { NewLoanInput } from './new-loan';
import type { InterestShortfallInput, NonAccrualInput } from './interest-shortfalls';

export const WORKFLOW_KINDS = ['NEW_LOAN', 'GLOBAL_PAYDOWN', 'CONTRACT_ROLL', 'CROSS_TRANSFER', 'RESTRUCTURING', 'INTEREST_SHORTFALL', 'NON_ACCRUAL'] as const;
export type WorkflowKind = (typeof WORKFLOW_KINDS)[number];
export type BatchKind = WorkflowKind | 'TRANSACTION_ROLLBACK';

export const WORKFLOW_LABELS: Record<BatchKind, string> = {
  NEW_LOAN: 'New loan',
  // The kind's code dates from when it booked principal repayments only; it now books every global activity.
  GLOBAL_PAYDOWN: 'Global activity',
  CONTRACT_ROLL: 'Contract roll',
  CROSS_TRANSFER: 'Cross transfer',
  RESTRUCTURING: 'Restructuring',
  INTEREST_SHORTFALL: 'Write off interest',
  NON_ACCRUAL: 'Non-accrual',
  TRANSACTION_ROLLBACK: 'Transaction rolled back',
};

/** The cash flow types each workflow writes (the CASHFLOW_TYPE list; standard-setup.ts maps each to its event). */
export const WORKFLOW_FLOW_TYPES = {
  paydown: 'PAYDOWN',
  transferOut: 'TRANSFER_OUT',
  transferIn: 'TRANSFER_IN',
  restructureOut: 'RESTRUCTURE_OUT',
  restructureIn: 'RESTRUCTURE_IN',
  exchangeSale: 'EXCHANGE_SALE',
  exchangePurchase: 'EXCHANGE_PURCHASE',
  purchase: 'PURCHASE',
  interest: 'INTEREST',
  pik: 'PIK',
  prepayment: 'PREPAYMENT',
  interestWriteOff: 'INTEREST_WRITE_OFF',
  interestReserve: 'INTEREST_RESERVE',
  interestReserveRelease: 'INTEREST_RESERVE_RELEASE',
  draw: 'DRAW',
  fee: 'FEE',
  commitmentFee: 'COMMITMENT_FEE',
  fundedInterest: 'LOAN_FUNDED_INTEREST',
} as const;

/** Contract statuses a roll reads and writes. */
export const CONTRACT_ROLLED = 'ROLLED';
export const CONTRACT_ACTIVE = 'ACTIVE';
const NOT_ROLLABLE = new Set(['ROLLED', 'CANCELLED', 'MATURED', 'CONVERTED']);

/** What one position carries on one basis on the day. */
export interface BasisCarrying {
  basis: string;
  face: number;
  cost: number;
  amortization: number;
  unrealized: number;
  interestReceivable: number;
  /** Interest held in the reserve for uncollectible interest, a credit shown as a positive amount. */
  interestReserve?: number;
}

/** One position in one book, with what it carries on each basis the book keeps. */
export interface Holding {
  bookId: string;
  bookName: string;
  bookCode: string;
  positionId: string;
  positionName: string;
  securityId: string;
  securityName: string;
  securityCode: string;
  currency: string;
  /** Face held on the day (the first basis's par). */
  face: number;
  bases: BasisCarrying[];
}

/** A record the plan names: one on file (id) or one the booking creates (key). */
export type Ref = { id: string } | { key: string };
export const refKey = (ref: Ref) => ('id' in ref ? ref.id : `new:${ref.key}`);

/**
 * A security the booking creates. copyFrom names one on file whose issuer it takes (a restructuring's tranche);
 * issuer names the borrower instead (a new loan): one on file, or { key } with issuerName for a new issuer.
 */
export interface NewSecurity {
  key: string; code: string; name: string; copyFrom: string; attributes: Record<string, string>; issuer?: Ref | null; issuerName?: string | null;
  /** A new issuer's code (blank makes one) and its fields. */
  issuerCode?: string | null;
  issuerAttributes?: Record<string, string> | null;
}
export interface NewPosition { key: string; code: string; name: string; bookId: string; security: Ref; attributes?: Record<string, string> }
export interface NewContract { key: string; name: string; security: Ref; attributes: Record<string, string>; copiedFrom: string | null; valuesFrom: string }

/** A cash flow the booking writes on a position. carryFrom names another flow of the plan by key. */
export interface FlowSpec {
  key: string;
  position: Ref;
  bookId: string;
  type: string;
  date: string;
  amount: number;
  face: number | null;
  currency: string;
  accruedInterest: number | null;
  carryFrom: string | null;
  carryShare: number | null;
  label: string;
}

/** A value on a record on file that the booking changes; a rollback writes before back. */
export interface ValueChange { entityId: string; entityName: string; attributeCode: string; before: string | null; after: string | null; validFrom: string }

/** One row the screen shows: a holder, a contract, a tranche. */
export interface PlanLeg {
  key: string;
  bookId: string | null;
  bookName: string;
  positionId: string | null;
  positionName: string;
  securityName: string;
  what: string;
  face: number | null;
  amount: number | null;
  sharePct: number | null;
  detail: string | null;
}

/** What one leg moves on one basis. Out legs are negative face and carrying; gain is realized gain (loss negative). */
export interface BasisEffect {
  leg: string;
  basis: string;
  face: number;
  cost: number;
  amortization: number;
  unrealized: number;
  accruedInterest: number;
  proceeds: number;
  gain: number;
  /** Income the leg books or takes out on the basis: a write-off or reserve takes interest income out (negative). */
  income?: number;
  /** Interest receivable the basis carries before an interest payment: what the payment is set against. */
  receivableBefore?: number;
}

export interface WorkflowPlan {
  kind: WorkflowKind;
  title: string;
  effectiveDate: string;
  bookIds: string[];
  params: Record<string, unknown>;
  legs: PlanLeg[];
  securities: NewSecurity[];
  positions: NewPosition[];
  contracts: NewContract[];
  flows: FlowSpec[];
  changes: ValueChange[];
  effects: BasisEffect[];
  /** Said beside the preview; booking goes ahead. */
  warnings: string[];
  /** Booking is refused while any is left. */
  blocking: string[];
}

export const emptyPlan = (kind: WorkflowKind, title: string, effectiveDate: string, params: Record<string, unknown>): WorkflowPlan => ({
  kind, title, effectiveDate, bookIds: [], params, legs: [], securities: [], positions: [], contracts: [], flows: [], changes: [], effects: [], warnings: [], blocking: [],
});

const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1_000_000) / 10_000 : null);
const shown = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const unique = (ids: Array<string | null | undefined>) => [...new Set(ids.filter((id): id is string => Boolean(id)))];

/** A basis's carrying scaled to a share of the position: out (sign -1) or in (sign 1). */
function scaledEffect(leg: string, carrying: BasisCarrying, ratio: number, sign: 1 | -1, extra: Partial<BasisEffect> = {}): BasisEffect {
  return {
    leg, basis: carrying.basis,
    face: money(sign * carrying.face * ratio),
    cost: money(sign * carrying.cost * ratio),
    amortization: money(sign * carrying.amortization * ratio),
    unrealized: money(sign * carrying.unrealized * ratio),
    accruedInterest: 0, proceeds: 0, gain: 0,
    ...extra,
  };
}

/** A new position's code: one per book and security. */
export const workflowPositionCode = (bookCode: string, securityCode: string) => `POS-${bookCode}-${securityCode}`.toUpperCase().replace(/[^A-Z0-9_-]+/g, '-').slice(0, 120);

// ---------------------------------------------------------------------------------------------------
// Global activity: a principal payment, an interest payment, a principal draw or a fee on a facility

/** What a global activity books across a facility's holders. */
export const GLOBAL_ACTIVITIES = ['PAYDOWN', 'INTEREST', 'DRAW', 'FEE'] as const;
export type GlobalActivity = (typeof GLOBAL_ACTIVITIES)[number];
export const GLOBAL_ACTIVITY_LABELS: Record<GlobalActivity, string> = {
  PAYDOWN: 'Principal payment', INTEREST: 'Interest payment', DRAW: 'Principal draw', FEE: 'Fee received',
};
/** What each holder's leg reads as. */
const ACTIVITY_LEG: Record<GlobalActivity, string> = { PAYDOWN: 'Principal repaid', INTEREST: 'Interest received', DRAW: 'Principal drawn', FEE: 'Fee received' };
/** The fee types a global fee can be booked as (CASHFLOW_TYPE). */
export const GLOBAL_FEE_TYPES: Array<[string, string]> = [[WORKFLOW_FLOW_TYPES.fee, 'Fee'], [WORKFLOW_FLOW_TYPES.commitmentFee, 'Commitment fee']];
/** Where an interest payment is paid from: in cash, or by a draw on the undrawn commitment (loan-funded interest). */
export const INTEREST_PAID_FROM: Array<[string, string]> = [['CASH', 'Cash'], ['COMMITMENT', 'The commitment (loan-funded)']];
export const activityOf = (value: unknown): GlobalActivity => ((GLOBAL_ACTIVITIES as readonly string[]).includes(String(value)) ? (value as GlobalActivity) : 'PAYDOWN');

export interface PaydownInput {
  securityId: string;
  date: string;
  /** What is booked; a principal payment when not given. */
  activity?: GlobalActivity | null;
  /**
   * The amount across the whole facility, at par: principal repaid or drawn, interest or a fee paid to every
   * lender. With positionId it is that one holder's own amount. An interest payment left blank takes what
   * each holder has accrued and not received.
   */
  amount?: number | null;
  /** The facility's global outstanding before the activity; blank reads it from the facility, else the platform's holdings. */
  globalOutstanding?: number | null;
  /** A holder's amount set by hand, by position id. */
  amounts?: Record<string, number> | null;
  /** One holder only: its position. The amount is then its own, not the facility's. */
  positionId?: string | null;
  /** A draw's price in percent of face (100 when not given): under 100 the difference is discount. */
  price?: number | null;
  /** A fee's cash flow type: FEE or COMMITMENT_FEE. */
  feeType?: string | null;
  /** An interest payment paid by a draw on the undrawn commitment (COMMITMENT) in place of cash. */
  paidFrom?: string | null;
}

/**
 * A global activity split over the funds that hold the facility, by face over the global outstanding with
 * the cents to the largest holders. Each holder gets one cash flow: a principal repayment, interest
 * received, a draw (new face at its price) or a fee.
 */
export function planGlobalActivity(input: PaydownInput, holdings: readonly Holding[], facility: { name: string; outstandingOnFile: number | null }): WorkflowPlan {
  const activity = activityOf(input.activity);
  const label = GLOBAL_ACTIVITY_LABELS[activity];
  const one = input.positionId ? String(input.positionId) : null;
  // A draw can go to a holder with a commitment and nothing drawn yet; the rest need face to pay on.
  const inFacility = holdings.filter((holding) => holding.securityId === input.securityId);
  const held = inFacility.filter((holding) => (one ? holding.positionId === one : activity === 'DRAW' ? holding.face >= 0 : holding.face > 0));
  const platform = money(inFacility.reduce((sum, holding) => sum + Math.max(0, holding.face), 0));
  const global = positive(input.globalOutstanding) ? input.globalOutstanding : positive(facility.outstandingOnFile) ? facility.outstandingOnFile : platform;
  const price = activity === 'DRAW' && positive(input.price) ? input.price : 100;
  const feeType = activity === 'FEE' && GLOBAL_FEE_TYPES.some(([code]) => code === input.feeType) ? String(input.feeType) : WORKFLOW_FLOW_TYPES.fee;
  // Interest paid by a draw on the commitment: new face at par that settles the receivable, and no cash.
  const funded = activity === 'INTEREST' && String(input.paidFrom || '').toUpperCase() === 'COMMITMENT';
  // An interest payment with no amount given pays what each holder has accrued: its receivable on the first basis that carries one.
  const accruedOf = (holding: Holding) => money(Math.max(0, holding.bases.find((basis) => Math.abs(basis.interestReceivable) > 0.005)?.interestReceivable ?? 0));
  const fromAccrued = activity === 'INTEREST' && !positive(input.amount);
  const given = fromAccrued ? money(held.reduce((sum, holding) => sum + accruedOf(holding), 0)) : Number(input.amount) || 0;
  const title = activity === 'PAYDOWN' ? `Paydown of ${shown(given)} on ${facility.name}` : `${funded ? 'Loan-funded interest' : label} of ${shown(given)} on ${facility.name}`;
  const plan = emptyPlan('GLOBAL_PAYDOWN', one && held[0] ? `${title}, ${held[0].bookName}` : title, input.date, {
    securityId: input.securityId, activity, amount: given, globalOutstanding: global, platformHeld: platform,
    globalFrom: positive(input.globalOutstanding) ? 'ENTERED' : positive(facility.outstandingOnFile) ? 'ON_FILE' : 'PLATFORM',
    ...(fromAccrued ? { amountFrom: 'ACCRUED' } : {}),
    ...(one ? { positionId: one } : {}),
    ...(activity === 'DRAW' ? { price } : {}),
    ...(activity === 'FEE' ? { feeType } : {}),
    ...(funded ? { paidFrom: 'COMMITMENT' } : {}),
  });
  if (!isDay(input.date)) plan.blocking.push(activity === 'DRAW' ? 'Give the date of the draw.' : `Give the date the ${activity === 'PAYDOWN' ? 'paydown' : label.toLowerCase()} is received.`);
  if (!positive(given)) {
    plan.blocking.push(fromAccrued ? `No interest is accrued and unpaid on ${facility.name} on ${input.date}; give the amount received.`
      : activity === 'PAYDOWN' ? 'Give the amount repaid across the facility.' : `Give the amount of the ${label.toLowerCase()}.`);
  }
  if (!held.length) plan.blocking.push(one ? `The position does not hold ${facility.name} on ${input.date}.` : `No book holds ${facility.name} on ${input.date}.`);
  if (!one && global < platform - 0.005) plan.blocking.push(`The global outstanding (${shown(global)}) is less than the platform holds (${shown(platform)}).`);
  if (!one && activity === 'PAYDOWN' && positive(given) && given > global + 0.005) plan.blocking.push(`The paydown (${shown(given)}) is more than the global outstanding (${shown(global)}).`);
  if (plan.blocking.length) return plan;

  // The platform's part, split over the holders by face with the cents to the largest. One holder takes its own amount whole.
  const faces = held.map((holding) => Math.max(0, holding.face));
  const anyFace = faces.some((face) => face > 0);
  const platformPart = one || !global ? given : money((given * platform) / global);
  const split = fromAccrued ? held.map(accruedOf) : one ? [given] : anyFace ? allocate(platformPart, faces) : held.map(() => 0);
  if (!one && !fromAccrued && plan.params.globalFrom === 'PLATFORM') {
    plan.warnings.push(`No global outstanding was given or is on file, so the ${activity === 'PAYDOWN' ? 'paydown' : label.toLowerCase()} is taken as the platform's holdings only.`);
  }
  if (!one && !anyFace && !Object.values(input.amounts || {}).some(positive)) plan.blocking.push(`No fund holds face of ${facility.name} to share the draw by: give each fund's amount.`);
  const type = activity === 'PAYDOWN' ? WORKFLOW_FLOW_TYPES.paydown : activity === 'INTEREST' ? (funded ? WORKFLOW_FLOW_TYPES.fundedInterest : WORKFLOW_FLOW_TYPES.interest) : activity === 'DRAW' ? WORKFLOW_FLOW_TYPES.draw : feeType;
  held.forEach((holding, index) => {
    const set = input.amounts?.[holding.positionId];
    const amount = positive(set) ? money(set) : split[index];
    if (activity === 'PAYDOWN' && amount > holding.face + 0.005) {
      plan.blocking.push(`${holding.bookName}: ${shown(amount)} is more than the ${shown(holding.face)} it holds.`);
      return;
    }
    if (amount <= 0) return;
    const key = `${activity === 'PAYDOWN' ? 'paydown' : activity.toLowerCase()}:${holding.positionId}`;
    // A draw is new face at its price; a repayment takes face out at par; interest and fees move none.
    const face = activity === 'PAYDOWN' || activity === 'DRAW' || funded ? amount : null;
    const cash = activity === 'DRAW' ? money((amount * price) / 100) : amount;
    plan.flows.push({
      key, position: { id: holding.positionId }, bookId: holding.bookId, type, date: input.date,
      amount: cash, face, currency: holding.currency, accruedInterest: null, carryFrom: null, carryShare: null,
      label: `${activity === 'PAYDOWN' ? 'Paydown' : funded ? 'Loan-funded interest' : label} ${input.date}: ${holding.bookName}`,
    });
    const after = activity === 'PAYDOWN' ? money(holding.face - amount) : activity === 'DRAW' || funded ? money(holding.face + amount) : null;
    const accrued = accruedOf(holding);
    plan.legs.push({
      key, bookId: holding.bookId, bookName: holding.bookName, positionId: holding.positionId, positionName: holding.positionName,
      securityName: holding.securityName, what: funded ? 'Interest paid from the commitment' : ACTIVITY_LEG[activity], face: holding.face, amount: cash,
      sharePct: one ? null : pct(holding.face, global),
      detail: funded ? `${shown(after as number)} held after · ${shown(accrued)} accrued and not received`
        : after != null ? `${shown(after)} ${activity === 'DRAW' ? 'held after' : 'left after'}${activity === 'DRAW' && price !== 100 ? `, at ${price}%` : ''}`
        : activity === 'INTEREST' ? `${shown(accrued)} accrued and not received` : null,
    });
    for (const carrying of holding.bases) {
      if (activity === 'PAYDOWN') {
        const out = scaledEffect(key, carrying, holding.face ? amount / holding.face : 0, -1);
        plan.effects.push({ ...out, face: money(-amount), proceeds: amount, gain: money(amount + out.cost + out.amortization) });
      } else if (activity === 'DRAW') {
        plan.effects.push({ leg: key, basis: carrying.basis, face: amount, cost: cash, amortization: 0, unrealized: 0, accruedInterest: 0, proceeds: 0, gain: 0 });
      } else if (funded) {
        // New face at par, paid for by the interest it settles: no cash moves.
        plan.effects.push({ leg: key, basis: carrying.basis, face: amount, cost: amount, amortization: 0, unrealized: 0, accruedInterest: 0, proceeds: 0, gain: 0, receivableBefore: money(carrying.interestReceivable) });
      } else {
        plan.effects.push({
          leg: key, basis: carrying.basis, face: 0, cost: 0, amortization: 0, unrealized: 0, accruedInterest: 0, proceeds: cash, gain: 0,
          ...(activity === 'INTEREST' ? { receivableBefore: money(carrying.interestReceivable) } : {}),
        });
      }
    }
    // Interest against what the books accrued: more or less than it is worth saying before it books.
    if (activity === 'INTEREST' && !fromAccrued && Math.abs(amount - accrued) > 0.005) {
      plan.warnings.push(accrued > amount
        ? `${holding.bookName}: ${shown(amount)} is ${shown(money(accrued - amount))} less than the ${shown(accrued)} accrued; the rest stays receivable.`
        : `${holding.bookName}: ${shown(amount)} is ${shown(money(amount - accrued))} more than the ${shown(accrued)} accrued; the receivable goes below nil until the accrual catches up.`);
    }
  });
  if (positive(input.amounts ? Object.values(input.amounts).find(positive) : null)) plan.warnings.push('Some holders\' amounts were set by hand rather than pro rata.');
  if (fromAccrued) plan.warnings.push('No amount was given, so each fund takes what it has accrued and not received.');
  if (funded) plan.warnings.push('Paid from the commitment: each fund\'s interest becomes new principal, drawn on its undrawn commitment, and no cash is received. The loan never goes past its commitment: when the books run, anything the undrawn cannot cover is not drawn and stays in interest receivable, due in cash.');
  plan.bookIds = unique(plan.flows.map((flow) => flow.bookId));
  return plan;
}

/** A principal repayment across a facility: a global activity of that kind. */
export const planPaydown = planGlobalActivity;

// ---------------------------------------------------------------------------------------------------
// Contract roll

/** A contract on file, with the facility it is on and the books holding that facility. */
export interface ContractOnFile {
  id: string;
  name: string;
  securityId: string;
  securityName: string;
  maturityDate: string | null;
  attributes: Record<string, string | null>;
  bookIds: string[];
}

export interface RollCandidate {
  contractId: string;
  contractName: string;
  securityId: string;
  securityName: string;
  label: string | null;
  effectiveDate: string | null;
  endDate: string;
  baseRate: string | null;
  fixing: number | null;
  spreadBps: number | null;
  resetMonths: number;
  nextEnd: string;
  bookIds: string[];
}

const attr = (contract: { attributes: Record<string, string | null> }, code: string) => String(contract.attributes[code] ?? '').trim();
const dayAttr = (contract: { attributes: Record<string, string | null> }, code: string) => attr(contract, code).slice(0, 10) || null;
const numberAttr = (contract: { attributes: Record<string, string | null> }, code: string) => {
  const value = attr(contract, code);
  return value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
};

/** Months a contract's rate resets over: its reset frequency, else its payment frequency, else a quarter. */
export function resetMonthsOf(contract: { attributes: Record<string, string | null> }): number {
  for (const code of ['CONTRACT_RESET_FREQUENCY', 'CONTRACT_PAYMENT_FREQUENCY']) {
    const value = attr(contract, code).toUpperCase().replace(/[\s/-]+/g, '_') as Frequency;
    const months = FREQUENCY_MONTHS[value];
    if (months) return months;
  }
  return 3;
}

const isFloating = (contract: ContractOnFile) => {
  const type = attr(contract, 'CONTRACT_RATE_TYPE').toUpperCase();
  if (type === 'FIXED' || type === 'PIK') return false;
  return Boolean(attr(contract, 'CONTRACT_BASE_RATE')) || type === 'FLOATING';
};

/**
 * The contracts up for roll: a floating rate contract, live, ending inside the window, with no later
 * contract on the facility in its currency to take over, and ending before the facility matures.
 */
export function rollCandidates(contracts: readonly ContractOnFile[], window: { from: string; to: string }): RollCandidate[] {
  const live = contracts.filter((contract) => attr(contract, 'CONTRACT_KIND').toUpperCase() !== 'ADJUSTMENT' && attr(contract, 'CONTRACT_STATUS').toUpperCase() !== 'CANCELLED');
  const currencyOf = (contract: ContractOnFile) => attr(contract, 'CONTRACT_CURRENCY').toUpperCase();
  const out: RollCandidate[] = [];
  for (const contract of live) {
    const end = dayAttr(contract, 'CONTRACT_END_DATE');
    if (!end || end < window.from || end > window.to) continue;
    if (NOT_ROLLABLE.has(attr(contract, 'CONTRACT_STATUS').toUpperCase()) || !isFloating(contract)) continue;
    if (contract.maturityDate && end >= contract.maturityDate) continue;
    const successor = live.some((other) => other.id !== contract.id && other.securityId === contract.securityId
      && currencyOf(other) === currencyOf(contract) && (dayAttr(other, 'CONTRACT_EFFECTIVE_DATE') || '') >= end);
    if (successor) continue;
    const months = resetMonthsOf(contract);
    const next = addMonths(end, months);
    out.push({
      contractId: contract.id, contractName: contract.name, securityId: contract.securityId, securityName: contract.securityName,
      label: attr(contract, 'CONTRACT_LABEL') || null, effectiveDate: dayAttr(contract, 'CONTRACT_EFFECTIVE_DATE'), endDate: end,
      baseRate: attr(contract, 'CONTRACT_BASE_RATE') || null, fixing: numberAttr(contract, 'CONTRACT_BASE_RATE_FIXING'),
      spreadBps: numberAttr(contract, 'CONTRACT_SPREAD_BPS'), resetMonths: months,
      nextEnd: contract.maturityDate && next > contract.maturityDate ? contract.maturityDate : next,
      bookIds: contract.bookIds,
    });
  }
  return out.sort((a, b) => a.endDate.localeCompare(b.endDate) || a.securityName.localeCompare(b.securityName));
}

/** Fields a roll never takes from the screen: the roll sets them itself. */
const ROLL_SETS = new Set(['CONTRACT_STATUS', 'CONTRACT_EFFECTIVE_DATE', 'CONTRACT_SEQUENCE']);

export interface RollInput {
  rolls: Array<{
    contractId: string;
    /** The base rate fixing for the new period, in percent. Blank: the accrual reads the base rate curve. */
    fixing?: number | null;
    /** The new period's end; blank: the reset tenor after the old end. */
    endDate?: string | null;
    /** Contract fields changed in the new version, by attribute code. */
    changes?: Record<string, string> | null;
  }>;
}

/** The new contract version for each roll, and the old one marked rolled from the day the new one starts. */
export function planRoll(input: RollInput, candidates: readonly RollCandidate[], contracts: readonly ContractOnFile[], today: string, bookNames?: ReadonlyMap<string, string>): WorkflowPlan {
  const picked = input.rolls.map((roll) => ({ roll, candidate: candidates.find((item) => item.contractId === roll.contractId) }));
  const first = picked.map((item) => item.candidate?.endDate).filter(isDay).sort()[0] || today;
  const plan = emptyPlan('CONTRACT_ROLL', `Roll of ${input.rolls.length} contract${input.rolls.length === 1 ? '' : 's'}`, first, { contractIds: input.rolls.map((roll) => roll.contractId) });
  if (!input.rolls.length) plan.blocking.push('Pick the contracts to roll.');
  const codes = TERM_ATTRIBUTES.INTEREST_CONTRACT as readonly string[];
  for (const { roll, candidate } of picked) {
    const old = contracts.find((contract) => contract.id === roll.contractId);
    if (!candidate || !old) {
      plan.blocking.push(`A contract picked (${roll.contractId}) is not up for roll: it ended outside the window, is not floating, or has already rolled.`);
      continue;
    }
    const starts = candidate.endDate;
    const ends = isDay(roll.endDate) ? roll.endDate : candidate.nextEnd;
    if (ends <= starts) {
      plan.blocking.push(`${candidate.securityName}: the new period must end after ${starts}.`);
      continue;
    }
    const attributes: Record<string, string> = {};
    for (const code of codes) {
      const value = attr(old, code);
      if (value) attributes[code] = value;
    }
    const sequence = numberAttr(old, 'CONTRACT_SEQUENCE');
    attributes.CONTRACT_EFFECTIVE_DATE = starts;
    attributes.CONTRACT_END_DATE = ends;
    attributes.CONTRACT_STATUS = CONTRACT_ACTIVE;
    if (sequence != null) attributes.CONTRACT_SEQUENCE = String(sequence + 1);
    // A stated payment date belongs to its own period: one paid at the old end moves to the new end.
    if (dayAttr(old, 'CONTRACT_PAYMENT_DATE')) {
      if (dayAttr(old, 'CONTRACT_PAYMENT_DATE') === candidate.endDate) attributes.CONTRACT_PAYMENT_DATE = ends;
      else delete attributes.CONTRACT_PAYMENT_DATE;
    }
    delete attributes.CONTRACT_BASE_RATE_FIXING;
    if (roll.fixing != null && Number.isFinite(roll.fixing)) attributes.CONTRACT_BASE_RATE_FIXING = String(roll.fixing);
    const changed: string[] = [];
    for (const [code, value] of Object.entries(roll.changes || {})) {
      if (!code.startsWith('CONTRACT_') || ROLL_SETS.has(code) || code === 'CONTRACT_BASE_RATE_FIXING' || code === 'CONTRACT_END_DATE') continue;
      const next = String(value ?? '').trim();
      if ((attributes[code] || '') === next) continue;
      if (next) attributes[code] = next;
      else delete attributes[code];
      changed.push(code);
    }
    // The old label names the old terms; a version with changed terms is named by its facility and period.
    if (changed.length && !changed.includes('CONTRACT_LABEL')) delete attributes.CONTRACT_LABEL;
    const key = `contract:${old.id}`;
    plan.contracts.push({
      key, name: `${candidate.securityName}: ${starts} to ${ends}`, security: { id: old.securityId }, attributes, copiedFrom: old.id,
      valuesFrom: starts < today ? starts : today,
    });
    plan.changes.push({ entityId: old.id, entityName: old.name, attributeCode: 'CONTRACT_STATUS', before: attr(old, 'CONTRACT_STATUS') || null, after: CONTRACT_ROLLED, validFrom: starts });
    plan.legs.push({
      key, bookId: null, bookName: old.bookIds.map((id) => bookNames?.get(id)).filter(Boolean).join(', ') || `${old.bookIds.length} book${old.bookIds.length === 1 ? '' : 's'}`, positionId: null, positionName: old.name,
      securityName: candidate.securityName, what: changed.length ? 'Rolled with changes' : 'Rolled',
      face: null, amount: null, sharePct: null,
      detail: `${starts} to ${ends}; ${attributes.CONTRACT_BASE_RATE_FIXING ? `fixing ${attributes.CONTRACT_BASE_RATE_FIXING}%` : 'fixing from the curve'}${changed.length ? `; changed ${changed.map((code) => code.replace(/^CONTRACT_/, '').toLowerCase().replace(/_/g, ' ')).join(', ')}` : ''}`,
    });
    if (!attributes.CONTRACT_BASE_RATE_FIXING) plan.warnings.push(`${candidate.securityName}: no fixing given, so the accrual reads the ${indexLabel(candidate.baseRate) || 'base rate'} curve at ${starts}.`);
    plan.bookIds.push(...old.bookIds);
  }
  plan.bookIds = unique(plan.bookIds);
  if (input.rolls.length && !plan.bookIds.length && !plan.blocking.length) plan.blocking.push('No book holds these facilities, so there is no book to run.');
  return plan;
}

// ---------------------------------------------------------------------------------------------------
// Cross transfer

export interface TransferInput {
  fromBookId: string;
  toBookId: string;
  date: string;
  items: Array<{ positionId: string; face?: number | null; accruedInterest?: number | null }>;
}

/** The basis whose accrued interest a transfer carries by default: the first that accrues. */
const accrualBasis = (holding: Holding) => holding.bases.find((carrying) => carrying.interestReceivable !== 0) || holding.bases[0];

export function planTransfer(
  input: TransferInput,
  holdings: readonly Holding[],
  target: { bookId: string; bookName: string; bookCode: string; positions: ReadonlyMap<string, { id: string; name: string }> },
): WorkflowPlan {
  const plan = emptyPlan('CROSS_TRANSFER', `Transfer of ${input.items.length} position${input.items.length === 1 ? '' : 's'} to ${target.bookName}`, input.date, {
    fromBookId: input.fromBookId, toBookId: input.toBookId, positionIds: input.items.map((item) => item.positionId),
  });
  if (!isDay(input.date)) plan.blocking.push('Give the date of the transfer.');
  if (input.fromBookId === input.toBookId) plan.blocking.push('Pick a different fund to transfer into.');
  if (!input.items.length) plan.blocking.push('Pick the positions to transfer.');
  for (const item of input.items) {
    const holding = holdings.find((row) => row.positionId === item.positionId && row.bookId === input.fromBookId);
    if (!holding || holding.face <= 0) {
      plan.blocking.push(`A position picked holds nothing in this fund on ${input.date}.`);
      continue;
    }
    const face = positive(item.face) ? money(item.face) : holding.face;
    if (face > holding.face + 0.005) {
      plan.blocking.push(`${holding.positionName}: ${shown(face)} is more than the ${shown(holding.face)} it holds.`);
      continue;
    }
    const ratio = face / holding.face;
    const accrual = accrualBasis(holding);
    const accrued = item.accruedInterest != null && Number.isFinite(item.accruedInterest) ? money(item.accruedInterest) : money((accrual?.interestReceivable || 0) * ratio);
    const carrying = accrual ? money((accrual.cost + accrual.amortization) * ratio) : face;
    const existing = target.positions.get(holding.securityId);
    let position: Ref;
    if (existing) position = { id: existing.id };
    else {
      const key = `position:${target.bookId}:${holding.securityId}`;
      if (!plan.positions.some((row) => row.key === key)) {
        plan.positions.push({ key, code: workflowPositionCode(target.bookCode, holding.securityCode), name: `${target.bookName}: ${holding.securityName}`, bookId: target.bookId, security: { id: holding.securityId } });
      }
      position = { key };
    }
    const outKey = `out:${holding.positionId}`;
    const inKey = `in:${holding.positionId}`;
    plan.flows.push(
      { key: outKey, position: { id: holding.positionId }, bookId: holding.bookId, type: WORKFLOW_FLOW_TYPES.transferOut, date: input.date, amount: carrying, face, currency: holding.currency, accruedInterest: accrued || null, carryFrom: null, carryShare: null, label: `Transfer to ${target.bookName}` },
      { key: inKey, position, bookId: target.bookId, type: WORKFLOW_FLOW_TYPES.transferIn, date: input.date, amount: carrying, face, currency: holding.currency, accruedInterest: accrued || null, carryFrom: outKey, carryShare: 1, label: `Transfer from ${holding.bookName}` },
    );
    plan.legs.push(
      { key: outKey, bookId: holding.bookId, bookName: holding.bookName, positionId: holding.positionId, positionName: holding.positionName, securityName: holding.securityName, what: 'Transferred out', face: -face, amount: carrying, sharePct: pct(face, holding.face), detail: accrued ? `with ${shown(accrued)} accrued interest` : null },
      { key: inKey, bookId: target.bookId, bookName: target.bookName, positionId: existing?.id || null, positionName: existing?.name || `${target.bookName}: ${holding.securityName} (new)`, securityName: holding.securityName, what: 'Transferred in', face, amount: carrying, sharePct: null, detail: `lots keep their trade dates` },
    );
    for (const basis of holding.bases) {
      const accruedHere = basis.interestReceivable ? accrued : 0;
      plan.effects.push(scaledEffect(outKey, basis, ratio, -1, { face: money(-face), accruedInterest: money(-accruedHere) }));
      plan.effects.push(scaledEffect(inKey, basis, ratio, 1, { face, accruedInterest: accruedHere }));
    }
  }
  plan.bookIds = unique([input.fromBookId, input.toBookId]);
  plan.warnings.push('Each basis moves its own carrying value: cost, unamortized discount, premium and fees, unrealized and accrued interest. The fund sending books no gain.');
  return plan;
}

// ---------------------------------------------------------------------------------------------------
// Restructuring

export type RestructureMethod = 'CARRYOVER' | 'FAIR_VALUE';

export interface RestructureTranche {
  key: string;
  /** A tranche on file, or blank for a new one copied from the old note. */
  securityId?: string | null;
  name?: string | null;
  code?: string | null;
  /** The tranche's face across the platform's holders. */
  face: number;
  /** Fair value, in percent of face: the fair value method's price. */
  price?: number | null;
  spreadBps?: number | null;
  fixedRate?: number | null;
  maturityDate?: string | null;
}

export interface RestructureInput {
  securityId: string;
  date: string;
  method: RestructureMethod;
  tranches: RestructureTranche[];
  /** Carry the old note's accrued interest into the tranches (carry over only). */
  carryAccrued?: boolean | null;
}

export interface RestructureContext {
  security: { id: string; name: string; code: string };
  /** The old note's attributes the engine reads, copied onto a new tranche. */
  securityAttributes: Record<string, string | null>;
  /** The old note's contract in force on the day, copied onto a new tranche from the day. */
  contract: { id: string; attributes: Record<string, string | null> } | null;
  /** Positions on file by book and tranche security: `${bookId}|${securityId}`. */
  positions: ReadonlyMap<string, { id: string; name: string }>;
  securityNames: ReadonlyMap<string, { name: string; code: string }>;
}

export function planRestructure(input: RestructureInput, holdings: readonly Holding[], context: RestructureContext, today: string): WorkflowPlan {
  const held = holdings.filter((holding) => holding.securityId === input.securityId && holding.face > 0);
  const method: RestructureMethod = input.method === 'FAIR_VALUE' ? 'FAIR_VALUE' : 'CARRYOVER';
  const plan = emptyPlan('RESTRUCTURING', `Restructuring of ${context.security.name} into ${input.tranches.length} tranche${input.tranches.length === 1 ? '' : 's'}`, input.date, {
    securityId: input.securityId, method, tranches: input.tranches, carryAccrued: Boolean(input.carryAccrued),
  });
  if (!isDay(input.date)) plan.blocking.push('Give the date of the restructuring.');
  if (!held.length) plan.blocking.push(`No book holds ${context.security.name} on ${input.date}.`);
  if (!input.tranches.length) plan.blocking.push('Add the tranches it restructures into.');
  input.tranches.forEach((tranche, index) => {
    if (!positive(tranche.face)) plan.blocking.push(`Tranche ${index + 1}: give its face.`);
    if (method === 'FAIR_VALUE' && !positive(tranche.price)) plan.blocking.push(`Tranche ${index + 1}: give its fair value price, in percent of face.`);
    if (tranche.securityId === input.securityId) plan.blocking.push(`Tranche ${index + 1} is the note being restructured.`);
  });
  if (plan.blocking.length) return plan;

  const platform = held.reduce((sum, holding) => sum + holding.face, 0);
  const totalNew = input.tranches.reduce((sum, tranche) => sum + tranche.face, 0);
  // The carrying value goes to the tranches by new face.
  const shares = input.tranches.map((tranche) => tranche.face / totalNew);

  // Each tranche's security: on file, or new from the old note's terms.
  const securityOf = new Map<string, Ref>();
  const nameOf = new Map<string, string>();
  input.tranches.forEach((tranche, index) => {
    if (tranche.securityId) {
      securityOf.set(tranche.key, { id: tranche.securityId });
      nameOf.set(tranche.key, context.securityNames.get(tranche.securityId)?.name || tranche.name || `Tranche ${index + 1}`);
      return;
    }
    const key = `security:${tranche.key}`;
    const name = (tranche.name || '').trim() || `${context.security.name} tranche ${index + 1}`;
    const code = ((tranche.code || '').trim() || `${context.security.code}-T${index + 1}`).toUpperCase().replace(/[^A-Z0-9_-]+/g, '-').slice(0, 120);
    const attributes: Record<string, string> = {};
    for (const [attrCode, value] of Object.entries(context.securityAttributes)) if (value != null && String(value).trim() !== '') attributes[attrCode] = String(value);
    if (isDay(tranche.maturityDate)) attributes.MATURITY_DATE = tranche.maturityDate;
    if (tranche.spreadBps != null && Number.isFinite(tranche.spreadBps)) attributes.SPREAD_BPS = String(tranche.spreadBps);
    if (tranche.fixedRate != null && Number.isFinite(tranche.fixedRate)) attributes.COUPON_RATE = String(tranche.fixedRate);
    attributes.ORIGINAL_PRINCIPAL_AMOUNT = String(money(tranche.face));
    plan.securities.push({ key, code, name, copyFrom: input.securityId, attributes });
    securityOf.set(tranche.key, { key });
    nameOf.set(tranche.key, name);
    // The old note's contract, from the day, with the tranche's own pricing.
    if (context.contract) {
      const copied: Record<string, string> = {};
      for (const [attrCode, value] of Object.entries(context.contract.attributes)) if (value != null && String(value).trim() !== '') copied[attrCode] = String(value);
      copied.CONTRACT_EFFECTIVE_DATE = input.date;
      copied.CONTRACT_STATUS = CONTRACT_ACTIVE;
      delete copied.CONTRACT_SEQUENCE;
      delete copied.CONTRACT_AMOUNT;
      if (isDay(tranche.maturityDate)) copied.CONTRACT_END_DATE = tranche.maturityDate;
      if (tranche.spreadBps != null && Number.isFinite(tranche.spreadBps)) copied.CONTRACT_SPREAD_BPS = String(tranche.spreadBps);
      if (tranche.fixedRate != null && Number.isFinite(tranche.fixedRate)) copied.CONTRACT_FIXED_RATE = String(tranche.fixedRate);
      plan.contracts.push({ key: `contract:${tranche.key}`, name: `${name}: from ${input.date}`, security: { key }, attributes: copied, copiedFrom: context.contract.id, valuesFrom: input.date < today ? input.date : today });
    } else {
      plan.warnings.push(`${name}: the old note has no contract in force on ${input.date} to copy; add its terms on the facility.`);
    }
  });

  // Each holder's part of each tranche, by its face of the old note, cents to the largest.
  const parts = input.tranches.map((tranche) => allocate(money(tranche.face), held.map((holding) => holding.face)));
  held.forEach((holding, holderIndex) => {
    const accrual = accrualBasis(holding);
    const accrued = method === 'CARRYOVER' && input.carryAccrued ? money(accrual?.interestReceivable || 0) : 0;
    const accruedParts = accrued ? allocate(accrued, shares) : shares.map(() => 0);
    const outKey = `out:${holding.positionId}`;
    const newFaces = input.tranches.map((_, index) => parts[index][holderIndex]);
    const proceeds = method === 'FAIR_VALUE' ? money(input.tranches.reduce((sum, tranche, index) => sum + (newFaces[index] * (tranche.price || 0)) / 100, 0)) : 0;
    const carrying = accrual ? money(accrual.cost + accrual.amortization) : holding.face;
    plan.flows.push({
      key: outKey, position: { id: holding.positionId }, bookId: holding.bookId,
      type: method === 'FAIR_VALUE' ? WORKFLOW_FLOW_TYPES.exchangeSale : WORKFLOW_FLOW_TYPES.restructureOut,
      date: input.date, amount: method === 'FAIR_VALUE' ? proceeds : carrying, face: holding.face, currency: holding.currency,
      accruedInterest: accrued || null, carryFrom: null, carryShare: null, label: `Restructured out of ${context.security.name}`,
    });
    plan.legs.push({
      key: outKey, bookId: holding.bookId, bookName: holding.bookName, positionId: holding.positionId, positionName: holding.positionName,
      securityName: context.security.name, what: method === 'FAIR_VALUE' ? 'Exchanged out at fair value' : 'Restructured out',
      face: -holding.face, amount: method === 'FAIR_VALUE' ? proceeds : carrying, sharePct: pct(holding.face, platform), detail: accrued ? `with ${shown(accrued)} accrued interest` : null,
    });
    for (const basis of holding.bases) {
      if (method === 'FAIR_VALUE') {
        const out = scaledEffect(outKey, basis, 1, -1, { face: money(-holding.face), proceeds });
        plan.effects.push({ ...out, gain: money(proceeds + out.cost + out.amortization) });
      } else {
        plan.effects.push(scaledEffect(outKey, basis, 1, -1, { face: money(-holding.face), accruedInterest: basis.interestReceivable ? money(-accrued) : 0 }));
      }
    }
    input.tranches.forEach((tranche, index) => {
      const face = newFaces[index];
      if (face <= 0) return;
      const securityRef = securityOf.get(tranche.key)!;
      const existing = 'id' in securityRef ? context.positions.get(`${holding.bookId}|${securityRef.id}`) : undefined;
      let position: Ref;
      if (existing) position = { id: existing.id };
      else {
        const key = `position:${holding.bookId}:${tranche.key}`;
        const trancheCode = 'id' in securityRef ? context.securityNames.get(securityRef.id)?.code || securityRef.id.slice(0, 8) : plan.securities.find((row) => row.key === securityRef.key)?.code || tranche.key;
        plan.positions.push({ key, code: workflowPositionCode(holding.bookCode, trancheCode), name: `${holding.bookName}: ${nameOf.get(tranche.key)}`, bookId: holding.bookId, security: securityRef });
        position = { key };
      }
      const inKey = `in:${holding.positionId}:${tranche.key}`;
      const value = method === 'FAIR_VALUE' ? money((face * (tranche.price || 0)) / 100) : money(carrying * shares[index]);
      plan.flows.push({
        key: inKey, position, bookId: holding.bookId,
        type: method === 'FAIR_VALUE' ? WORKFLOW_FLOW_TYPES.exchangePurchase : WORKFLOW_FLOW_TYPES.restructureIn,
        date: input.date, amount: value, face, currency: holding.currency,
        accruedInterest: accruedParts[index] || null, carryFrom: method === 'CARRYOVER' ? outKey : null, carryShare: method === 'CARRYOVER' ? Math.round(shares[index] * 1e8) / 1e8 : null,
        label: `Restructured into ${nameOf.get(tranche.key)}`,
      });
      plan.legs.push({
        key: inKey, bookId: holding.bookId, bookName: holding.bookName, positionId: existing?.id || null,
        positionName: existing?.name || `${holding.bookName}: ${nameOf.get(tranche.key)}${existing ? '' : ' (new)'}`, securityName: nameOf.get(tranche.key) || '',
        what: method === 'FAIR_VALUE' ? `Exchanged into at ${tranche.price}%` : 'Restructured into', face, amount: value,
        sharePct: method === 'CARRYOVER' ? Math.round(shares[index] * 1_000_000) / 10_000 : null, detail: method === 'CARRYOVER' ? 'carrying value split by new face; lots keep their trade dates' : null,
      });
      for (const basis of holding.bases) {
        if (method === 'FAIR_VALUE') {
          plan.effects.push({ leg: inKey, basis: basis.basis, face, cost: value, amortization: 0, unrealized: 0, accruedInterest: 0, proceeds: 0, gain: 0 });
        } else {
          plan.effects.push(scaledEffect(inKey, basis, shares[index], 1, { face, accruedInterest: basis.interestReceivable ? accruedParts[index] : 0 }));
        }
      }
    });
  });
  plan.bookIds = unique(held.map((holding) => holding.bookId));
  plan.warnings.push(method === 'CARRYOVER'
    ? 'Carried over: each basis moves its carrying value into the tranches by new face, with no gain.'
    : 'At fair value: the old note is sold at the tranches\' fair value and the difference from its carrying value is realized; the tranches open at fair value.');
  if (method === 'FAIR_VALUE' && held.some((holding) => accrualBasis(holding)?.interestReceivable)) plan.warnings.push('Accrued interest on the old note stays receivable until it is paid.');
  return plan;
}

/** The plan any workflow kind makes, for the one entry the API takes. */
export type WorkflowInput =
  | { kind: 'GLOBAL_PAYDOWN'; input: PaydownInput }
  | { kind: 'CONTRACT_ROLL'; input: RollInput }
  | { kind: 'CROSS_TRANSFER'; input: TransferInput }
  | { kind: 'RESTRUCTURING'; input: RestructureInput }
  | { kind: 'NEW_LOAN'; input: NewLoanInput }
  | { kind: 'INTEREST_SHORTFALL'; input: InterestShortfallInput }
  | { kind: 'NON_ACCRUAL'; input: NonAccrualInput };
