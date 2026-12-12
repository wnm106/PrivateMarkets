/**
 * Interest that comes in short or late: write it off, hold a reserve against it, release the reserve, or put
 * the position on non-accrual from a day (docs/INVESTMENT_ACCOUNTING.md, "Short and late interest").
 *
 * A write-off, reserve or release is one cash flow on the position (INTEREST_WRITE_OFF, INTEREST_RESERVE,
 * INTEREST_RESERVE_RELEASE) that moves no cash: the ledger posts it on each basis that accrues, against
 * interest income, and the true-up shows the payment as written off. Non-accrual is the position's
 * IS_NON_ACCRUAL flag, dated: from that day the engine stops accruing and amortizing, reverses the interest
 * accrued and still unpaid, and takes any interest received while on non-accrual straight to income.
 * Each is a value with a valid-from day, so As Of and Known read it like any other value.
 *
 * Pure: workflow-store.ts reads the holding and the flag on file and books the plan.
 */
import { money } from './money';
import { emptyPlan, WORKFLOW_FLOW_TYPES, type BasisEffect, type Holding, type WorkflowPlan } from './workflows';

export type ShortfallAction = 'WRITE_OFF' | 'RESERVE' | 'RELEASE';
export const SHORTFALL_ACTIONS: readonly ShortfallAction[] = ['WRITE_OFF', 'RESERVE', 'RELEASE'];
export const SHORTFALL_LABELS: Record<ShortfallAction, string> = {
  WRITE_OFF: 'Write off',
  RESERVE: 'Reserve',
  RELEASE: 'Release reserve',
};
const FLOW_OF: Record<ShortfallAction, string> = {
  WRITE_OFF: WORKFLOW_FLOW_TYPES.interestWriteOff,
  RESERVE: WORKFLOW_FLOW_TYPES.interestReserve,
  RELEASE: WORKFLOW_FLOW_TYPES.interestReserveRelease,
};

export interface InterestShortfallInput {
  bookId: string;
  positionId: string;
  date: string;
  amount: number;
  action: ShortfallAction;
  reason: string;
}

export type NonAccrualAction = 'ON' | 'OFF';
export interface NonAccrualInput {
  bookId: string;
  positionId: string;
  date: string;
  action: NonAccrualAction;
  reason: string;
}

/** The position's non-accrual flag as known now, on the day asked. */
export interface NonAccrualOnFile { on: boolean; raw: string | null }

export const NON_ACCRUAL_ATTRIBUTE = 'IS_NON_ACCRUAL';

const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const shown = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const blank = (value: unknown) => !String(value ?? '').trim();

/** A flag value read as on: true, yes, y or 1. */
export const flagOn = (raw: string | null | undefined) => /^(true|t|yes|y|1)$/i.test(String(raw ?? '').trim());

const effectOf = (leg: string, basis: string, moves: Partial<BasisEffect>): BasisEffect => ({
  leg, basis, face: 0, cost: 0, amortization: 0, unrealized: 0, accruedInterest: 0, proceeds: 0, gain: 0, income: 0, ...moves,
});

/**
 * Write off, reserve or release interest on one position. Only bases that accrue take it: a cash basis never
 * booked the interest, so it has nothing to take back.
 */
export function planInterestShortfall(input: InterestShortfallInput, holding: Holding | null): WorkflowPlan {
  const action: ShortfallAction = SHORTFALL_ACTIONS.includes(input.action) ? input.action : 'WRITE_OFF';
  const amount = positive(input.amount) ? money(input.amount) : 0;
  const name = holding?.positionName || 'the position';
  const verb = action === 'WRITE_OFF' ? 'Write-off' : action === 'RESERVE' ? 'Reserve' : 'Reserve release';
  const plan = emptyPlan('INTEREST_SHORTFALL', `${verb} of ${shown(amount)} interest on ${name}`, input.date, {
    bookId: input.bookId, positionId: input.positionId, amount, action, reason: input.reason,
  });
  if (!isDay(input.date)) plan.blocking.push('Give the day it is booked.');
  if (!amount) plan.blocking.push('Give the amount of interest.');
  if (blank(input.reason)) plan.blocking.push('Say why, for the audit trail.');
  if (!holding) {
    plan.blocking.push('Pick a position the fund holds on the day.');
    return plan;
  }
  const accruing = holding.bases.filter((basis) => basis.interestReceivable > 0.005 || (basis.interestReserve ?? 0) > 0.005);
  if (!accruing.length) {
    plan.blocking.push(`${name} carries no interest receivable on ${input.date} on any basis, so there is nothing to ${action === 'RELEASE' ? 'release' : 'take out'}.`);
    return plan;
  }
  for (const basis of accruing) {
    const reserve = basis.interestReserve ?? 0;
    if (action === 'RELEASE' && amount > reserve + 0.005) plan.blocking.push(`${basis.basis}: the reserve holds ${shown(reserve)}, less than ${shown(amount)}.`);
    if (action !== 'RELEASE' && amount > basis.interestReceivable + 0.005) plan.blocking.push(`${basis.basis}: ${name} carries ${shown(basis.interestReceivable)} of interest receivable, less than ${shown(amount)}.`);
    if (action === 'RESERVE' && amount + reserve > basis.interestReceivable + 0.005) plan.warnings.push(`${basis.basis}: with ${shown(reserve)} already reserved, the reserve would be more than the receivable.`);
    if (action === 'WRITE_OFF' && reserve > 0.005) plan.warnings.push(`${basis.basis}: ${shown(reserve)} is held in reserve. Release it as well, or the reserve stays against interest that is gone.`);
  }
  if (plan.blocking.length) return plan;

  const key = `shortfall:${holding.positionId}`;
  plan.flows.push({
    key, position: { id: holding.positionId }, bookId: holding.bookId, type: FLOW_OF[action], date: input.date,
    amount, face: null, currency: holding.currency, accruedInterest: null, carryFrom: null, carryShare: null,
    label: `${verb} of interest ${input.date}: ${String(input.reason).trim().slice(0, 120)}`,
  });
  plan.legs.push({
    key, bookId: holding.bookId, bookName: holding.bookName, positionId: holding.positionId, positionName: holding.positionName,
    securityName: holding.securityName, what: SHORTFALL_LABELS[action], face: holding.face, amount, sharePct: null,
    detail: `${shown(accruing[0].interestReceivable)} receivable, ${shown(accruing[0].interestReserve ?? 0)} reserved before`,
  });
  for (const basis of accruing) {
    if (action === 'WRITE_OFF') plan.effects.push(effectOf(key, basis.basis, { accruedInterest: -amount, income: -amount }));
    else if (action === 'RESERVE') plan.effects.push(effectOf(key, basis.basis, { income: -amount }));
    else plan.effects.push(effectOf(key, basis.basis, { income: amount }));
  }
  const skipped = holding.bases.filter((basis) => !accruing.includes(basis)).map((basis) => basis.basis);
  if (skipped.length) plan.warnings.push(`${skipped.join(', ')} carries no interest receivable, so it books nothing.`);
  plan.bookIds = [holding.bookId];
  return plan;
}

/**
 * Put a position on non-accrual from a day, or take it off. The booking is the dated flag; the next run
 * reverses what was accrued and not paid (on) or starts accruing again (off).
 */
export function planNonAccrual(input: NonAccrualInput, holding: Holding | null, onFile: NonAccrualOnFile): WorkflowPlan {
  const action: NonAccrualAction = input.action === 'OFF' ? 'OFF' : 'ON';
  const name = holding?.positionName || 'the position';
  const plan = emptyPlan('NON_ACCRUAL', `${name} ${action === 'ON' ? 'on' : 'off'} non-accrual from ${input.date}`, input.date, {
    bookId: input.bookId, positionId: input.positionId, action, reason: input.reason,
  });
  if (!isDay(input.date)) plan.blocking.push('Give the day non-accrual starts or ends.');
  if (blank(input.reason)) plan.blocking.push('Say why, for the audit trail.');
  if (!holding) {
    plan.blocking.push('Pick a position the fund holds on the day.');
    return plan;
  }
  if (action === 'ON' && onFile.on) plan.blocking.push(`${name} is already on non-accrual on ${input.date}.`);
  if (action === 'OFF' && !onFile.on) plan.blocking.push(`${name} is not on non-accrual on ${input.date}.`);
  if (plan.blocking.length) return plan;

  plan.changes.push({
    entityId: holding.positionId, entityName: holding.positionName, attributeCode: NON_ACCRUAL_ATTRIBUTE,
    before: onFile.raw, after: action === 'ON' ? 'true' : 'false', validFrom: input.date,
  });
  const key = `nonaccrual:${holding.positionId}`;
  const reversed = holding.bases.find((basis) => basis.interestReceivable > 0.005)?.interestReceivable ?? 0;
  plan.legs.push({
    key, bookId: holding.bookId, bookName: holding.bookName, positionId: holding.positionId, positionName: holding.positionName,
    securityName: holding.securityName, what: action === 'ON' ? 'Put on non-accrual' : 'Taken off non-accrual', face: holding.face,
    amount: action === 'ON' ? money(reversed) : null, sharePct: null,
    detail: action === 'ON' ? 'Accrual and amortization stop; unpaid accrued interest is reversed' : 'Accrual and amortization start again',
  });
  if (action === 'ON') {
    for (const basis of holding.bases) {
      if (basis.interestReceivable <= 0.005) continue;
      plan.effects.push(effectOf(key, basis.basis, { accruedInterest: -money(basis.interestReceivable), income: -money(basis.interestReceivable) }));
    }
    plan.warnings.push('Unpaid PIK accrued and not yet capitalized is reversed too. Interest received while on non-accrual is taken straight to income.');
  } else {
    plan.warnings.push('Interest reversed when the position went on non-accrual is not put back; it comes in as income when it is paid.');
  }
  plan.bookIds = [holding.bookId];
  return plan;
}
