/**
 * The New loan workflow: a loan made or bought by one fund, booked in one go (docs/INVESTMENT_ACCOUNTING.md,
 * "Workflows"). It writes what booking a loan by hand took a record at a time: the facility (a security,
 * with its borrower), one interest contract per pricing period (a PIK toggle is a period paid in kind),
 * the fund's position, the purchase at its price (the discount is OID) and the up-front fees.
 *
 * Dated back, it also books what has happened since: the paydowns given, and, when asked, each interest
 * period already paid: its cash interest received on the pay date and its PIK capitalized at the period's
 * end, at what the engine accrues for it. The accrual is the ledger's own (accrue, interestTrueUps), on
 * the contracts this plan writes, so the books it runs find each payment settled.
 *
 * Pure: workflow-store.ts reads the book, the borrower and the curves and writes the plan.
 */
import type { MarketData, TermRecord } from '../cashflow-engine';
import { accrue, positionAccrualTerms } from './accruals';
import { dayBefore } from './days';
import { money } from './money';
import { interestTrueUps } from './true-up';
import type { FaceMove } from './types';
import { OID_CASHFLOW_TYPES } from './standard-setup';
import {
  CONTRACT_ACTIVE, CONTRACT_ROLLED, WORKFLOW_FLOW_TYPES, workflowPositionCode, type BasisEffect, type FlowSpec, type PlanLeg, type WorkflowPlan,
} from './workflows';

/** One pricing period: from its first day to the next period's, paid in cash or in kind. */
export interface LoanPricingPeriod {
  from: string;
  /** CASH pays the period's interest in cash; PIK adds it to principal at the period's end (a PIK toggle). */
  pays: 'CASH' | 'PIK';
  /** Over the base rate, in basis points: a floating loan. */
  spreadBps?: number | null;
  /** A fixed rate, in percent: a fixed-rate loan. */
  fixedRate?: number | null;
}

export interface LoanFee { type: string; amount: number }
export interface LoanPaydown { date: string; amount: number }

export interface NewLoanInput {
  bookId: string;
  /** The borrower: one on file of this name is used, else a new issuer is made. */
  borrower: string;
  /** The borrower picked from those on file (the shared related-record picker, docs/ONBOARDING.md). */
  borrowerId?: string | null;
  /** A new borrower's code and fields, as the Issuer template asks for them. */
  borrowerCode?: string | null;
  borrowerAttributes?: Record<string, string> | null;
  /** More fields of the facility (the Security template's), beside the ones the loan sets itself. */
  securityAttributes?: Record<string, string> | null;
  /** The facility's name; blank names it after the borrower. */
  name?: string | null;
  code?: string | null;
  /** The day the loan is funded: the trade date. */
  date: string;
  /** Face funded. */
  face: number;
  /** Price in percent of face; under 100 is OID. Blank is par. */
  price?: number | null;
  fees?: LoanFee[] | null;
  maturityDate: string;
  /** The index a floating loan is priced over, such as TERM_SOFR_3M; blank for a fixed-rate loan. */
  baseRate?: string | null;
  floor?: number | null;
  dayCount?: string | null;
  frequency?: string | null;
  lien?: string | null;
  currency?: string | null;
  pricing: LoanPricingPeriod[];
  /** Principal repaid since funding, off schedule. */
  paydowns?: LoanPaydown[] | null;
  /** Book each interest period already paid: cash interest received and PIK capitalized, as accrued. */
  pastPayments?: boolean | null;
}

export interface NewLoanContext {
  /** The fund, its bases, and the first day its books keep. */
  book: { bookId: string; bookName: string; bookCode: string; bases: string[]; startsOn: string } | null;
  /** The borrower on file: the one picked, else the one of the name given, if any. */
  issuer: { id: string; name: string } | null;
  /** Fields the Issuer template requires that a new borrower was not given. */
  borrowerMissing?: string[];
  market: MarketData;
}

/** Up-front fee types a loan takes (standard-setup.ts maps each to the Up-front fee event). */
export const LOAN_FEE_TYPES: Array<[string, string]> = [
  ['ORIGINATION_FEE', 'Origination fee'], ['CLOSING_FEE', 'Closing fee'], ['ARRANGEMENT_FEE', 'Arrangement fee'], ['UNDERWRITING_FEE', 'Underwriting fee'], ['UPFRONT_FEE', 'Up-front fee'],
];

const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const shown = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rateText = (value: number) => `${Number(value.toFixed(4))}`;
const codeOf = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

/** What a period's rate reads as: SOFR + 850, or 13% fixed. */
function pricingLabel(period: LoanPricingPeriod, baseRate: string | null): string {
  if (finite(period.fixedRate) && !baseRate) return `${rateText(period.fixedRate)}%`;
  const index = baseRate ? baseRate.replace(/^TERM_/, '').split('_')[0] : 'base';
  return `${index} + ${rateText(period.spreadBps ?? 0)}`;
}

/** The pricing periods in date order, each with the day the next starts (its end, exclusive). */
export function pricingPeriods(input: Pick<NewLoanInput, 'pricing' | 'date' | 'maturityDate'>) {
  const rows = [...(input.pricing || [])].filter((row) => isDay(row.from)).sort((a, b) => a.from.localeCompare(b.from));
  return rows.map((row, index) => ({ ...row, to: rows[index + 1]?.from || null }));
}

/** The contracts the loan's pricing periods write, as the cashflow engine reads them. */
export function loanContracts(input: NewLoanInput, today: string): Array<{ key: string; name: string; attributes: Record<string, string>; valuesFrom: string }> {
  const baseRate = (input.baseRate || '').trim() || null;
  const frequency = (input.frequency || 'QUARTERLY').trim();
  const dayCount = (input.dayCount || (baseRate ? 'ACT_360' : 'THIRTY_360')).trim();
  const currency = (input.currency || 'USD').trim().toUpperCase();
  return pricingPeriods(input).map((period, index) => {
    const label = `${period.pays === 'PIK' ? 'PIK pay' : 'Cash pay'} ${pricingLabel(period, baseRate)}${index ? ` from ${period.from}` : ''}`;
    const attributes: Record<string, string> = {
      CONTRACT_SEQUENCE: String(index + 1),
      CONTRACT_LABEL: label,
      CONTRACT_EFFECTIVE_DATE: period.from,
      CONTRACT_RATE_TYPE: baseRate ? 'FLOATING' : 'FIXED',
      CONTRACT_PIK_ELECTION: period.pays === 'PIK' ? 'FULL' : 'CASH',
      CONTRACT_DAY_COUNT: dayCount,
      CONTRACT_PAYMENT_FREQUENCY: frequency,
      CONTRACT_CURRENCY: currency,
      CONTRACT_STATUS: period.to && period.to <= today ? CONTRACT_ROLLED : CONTRACT_ACTIVE,
    };
    if (period.to) attributes.CONTRACT_END_DATE = period.to;
    if (baseRate) {
      attributes.CONTRACT_BASE_RATE = baseRate;
      attributes.CONTRACT_SPREAD_BPS = String(period.spreadBps ?? 0);
      attributes.CONTRACT_RESET_FREQUENCY = frequency;
      if (finite(input.floor)) attributes.CONTRACT_FLOOR_RATE = String(input.floor);
    } else if (finite(period.fixedRate)) {
      attributes.CONTRACT_FIXED_RATE = String(period.fixedRate);
    }
    return { key: `contract:${index + 1}`, name: label, attributes, valuesFrom: period.from < today ? period.from : today };
  });
}

export interface PastPayment { kind: 'INTEREST' | 'PIK'; date: string; amount: number; from: string; to: string; rate: number | null }

/**
 * Each interest period paid by today, at what the ledger accrues for it on the contracts given: cash
 * interest on its pay date, PIK added to principal at its period's end. PIK raises the face the later
 * periods accrue on, so the accrual runs again with each capitalization until none is new.
 */
export function pastPayments(input: NewLoanInput, contracts: TermRecord[], security: TermRecord, market: MarketData, today: string): PastPayment[] {
  const positionId = 'new-loan';
  const terms = positionAccrualTerms({ positionId, name: input.name || input.borrower, startDate: dayBefore(input.date), coupon: null, security, contracts, nonAccrual: false });
  const base: FaceMove[] = [
    { lotId: 'lot', positionId, eventId: 'buy', date: input.date, face: money(input.face), cost: money((input.face * (input.price ?? 100)) / 100), cause: 'PURCHASE' },
    ...(input.paydowns || []).filter((row) => isDay(row.date) && positive(row.amount))
      .map((row, index) => ({ lotId: 'lot', positionId, eventId: `paydown:${index}`, date: row.date, face: money(-row.amount), cause: 'PAYDOWN' as const })),
  ];
  let piks: FaceMove[] = [];
  let result = accrue({ from: input.date, through: today, moves: base, terms: new Map([[positionId, terms]]), market });
  for (let pass = 0; pass < 12 && result.capitalizations.length; pass += 1) {
    piks = [...piks, ...result.capitalizations.map((cap) => ({ lotId: 'lot', positionId, eventId: `pik:${cap.date}`, date: cap.date, face: money(cap.amount), cost: money(cap.amount), cause: 'PIK' as const }))];
    result = accrue({ from: input.date, through: today, moves: [...base, ...piks].sort((a, b) => a.date.localeCompare(b.date)), terms: new Map([[positionId, terms]]), market });
  }
  const rateOf = (from: string, to: string, pik: boolean) => {
    const segment = result.segments.find((row) => row.startsOn >= from && row.startsOn < to && (pik ? row.pikRate > 0 : row.allInRate != null));
    return segment ? (pik ? segment.pikRate : segment.allInRate) : null;
  };
  const out: PastPayment[] = [];
  for (const due of interestTrueUps({ segments: result.segments, receipts: [], from: input.date, through: today })) {
    if (due.payDate > today || due.accrued <= 0) continue;
    out.push({ kind: 'INTEREST', date: due.payDate, amount: money(due.accrued), from: due.from, to: due.paymentEnd, rate: rateOf(due.from, due.paymentEnd, false) });
  }
  for (const move of piks) {
    if (move.date > today) continue;
    const period = result.segments.filter((row) => row.pik > 0 && row.endsOn <= move.date && (row.paymentEnd || row.endsOn) === move.date);
    const from = period.map((row) => row.startsOn).sort()[0] || move.date;
    out.push({ kind: 'PIK', date: move.date, amount: move.face, from, to: move.date, rate: rateOf(from, move.date, true) });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
}

const emptyPlan = (title: string, date: string, params: Record<string, unknown>): WorkflowPlan => ({
  kind: 'NEW_LOAN', title, effectiveDate: date, bookIds: [], params, legs: [], securities: [], positions: [], contracts: [], flows: [], changes: [], effects: [], warnings: [], blocking: [],
});

export function planNewLoan(input: NewLoanInput, context: NewLoanContext, today: string): WorkflowPlan {
  const borrower = (input.borrowerId ? context.issuer?.name : null) || (input.borrower || '').trim();
  const name = (input.name || '').trim() || (borrower ? `${borrower} term loan` : 'New loan');
  const baseRate = (input.baseRate || '').trim() || null;
  const price = finite(input.price) ? input.price : 100;
  const fees = (input.fees || []).filter((row) => positive(row.amount));
  const paydowns = (input.paydowns || []).filter((row) => isDay(row.date) || positive(row.amount));
  const periods = pricingPeriods(input);
  const plan = emptyPlan(`New loan: ${name}${context.book ? ` in ${context.book.bookName}` : ''}`, isDay(input.date) ? input.date : today, {
    bookId: input.bookId, borrower, borrowerId: input.borrowerId || null, name, date: input.date, face: input.face, price, fees, maturityDate: input.maturityDate, baseRate,
    floor: input.floor ?? null, dayCount: input.dayCount || null, frequency: input.frequency || 'QUARTERLY', pricing: periods, paydowns, pastPayments: Boolean(input.pastPayments),
  });

  if (!context.book) plan.blocking.push('Choose a fund the engine keeps books for.');
  if (input.borrowerId && !context.issuer) plan.blocking.push('The borrower picked is not an issuer on file, or you cannot see it.');
  else if (!borrower) plan.blocking.push('Give the borrower: pick one on file, or set up a new one.');
  if (!context.issuer && context.borrowerMissing?.length) plan.blocking.push(`New borrower: give ${context.borrowerMissing.join(', ')}.`);
  if (!isDay(input.date)) plan.blocking.push('Give the day the loan is funded.');
  else if (input.date > today) plan.blocking.push(`The loan is funded after today (${today}); book it on the day.`);
  else if (context.book && input.date < context.book.startsOn) plan.blocking.push(`${context.book.bookName}'s books start ${context.book.startsOn}; a loan funded before then comes in with the opening balances.`);
  if (!positive(input.face)) plan.blocking.push('Give the face funded.');
  if (!(price > 0 && price <= 200)) plan.blocking.push('Give the price in percent of face, such as 98 for a 2 point discount.');
  if (!isDay(input.maturityDate) || (isDay(input.date) && input.maturityDate <= input.date)) plan.blocking.push('Give a maturity after the funding day.');
  if (!periods.length) plan.blocking.push('Add the pricing: at least one period from the funding day.');
  if (periods.length && isDay(input.date) && periods[0].from !== input.date) plan.blocking.push(`The first pricing period starts ${periods[0].from}; it must start on the funding day, ${input.date}.`);
  periods.forEach((period, index) => {
    if (baseRate && !finite(period.spreadBps)) plan.blocking.push(`Pricing period ${index + 1}: give its spread over ${baseRate}.`);
    if (!baseRate && !finite(period.fixedRate)) plan.blocking.push(`Pricing period ${index + 1}: give its fixed rate, or choose a base rate for a floating loan.`);
    if (index && period.from === periods[index - 1].from) plan.blocking.push(`Two pricing periods start ${period.from}.`);
    if (isDay(input.maturityDate) && period.from >= input.maturityDate) plan.blocking.push(`Pricing period ${index + 1} starts on or after maturity.`);
  });
  for (const fee of input.fees || []) if (!positive(fee.amount)) plan.blocking.push(`Give the ${fee.type.toLowerCase().replace(/_/g, ' ')} amount, or remove it.`);
  paydowns.forEach((row, index) => {
    if (!isDay(row.date) || !positive(row.amount)) plan.blocking.push(`Paydown ${index + 1}: give its date and amount.`);
    else if (isDay(input.date) && (row.date <= input.date || row.date > today)) plan.blocking.push(`Paydown ${index + 1} on ${row.date} must fall after funding and by today.`);
  });
  if (plan.blocking.length) return plan;
  const book = context.book!;
  const currency = (input.currency || 'USD').trim().toUpperCase();

  // The facility and its terms.
  const code = codeOf((input.code || '').trim() || name) || 'NEW-LOAN';
  const extra = Object.fromEntries(Object.entries(input.securityAttributes || {}).filter(([, value]) => value != null && String(value).trim() !== '').map(([code, value]) => [code, String(value).trim()]));
  const securityAttributes: Record<string, string> = {
    ...extra,
    CURRENCY: currency,
    MATURITY_DATE: input.maturityDate,
    INTEREST_PAYMENT_FREQUENCY: input.frequency || 'QUARTERLY',
    DAY_COUNT_CONVENTION: input.dayCount || (baseRate ? 'ACT_360' : 'THIRTY_360'),
    IS_FIXED_RATE: baseRate ? 'false' : 'true',
    ORIGINAL_PRINCIPAL_AMOUNT: String(money(input.face)),
  };
  if (baseRate) securityAttributes.SPREAD_BPS = String(periods[0].spreadBps ?? 0);
  else securityAttributes.COUPON_RATE = String(periods[0].fixedRate ?? 0);
  if (input.lien) securityAttributes.LIEN_PRIORITY = input.lien;
  plan.securities.push({
    key: 'security', code, name, copyFrom: '', attributes: securityAttributes,
    issuer: context.issuer ? { id: context.issuer.id } : { key: 'issuer' }, issuerName: context.issuer ? context.issuer.name : borrower,
    issuerCode: context.issuer ? null : (input.borrowerCode || '').trim() || null,
    issuerAttributes: context.issuer ? {} : Object.fromEntries(Object.entries(input.borrowerAttributes || {}).filter(([, value]) => value != null && String(value).trim() !== '').map(([code, value]) => [code, String(value).trim()])),
  });
  const contracts = loanContracts(input, today);
  for (const contract of contracts) plan.contracts.push({ key: contract.key, name: contract.name, security: { key: 'security' }, attributes: contract.attributes, copiedFrom: null, valuesFrom: contract.valuesFrom });

  // The fund's position.
  plan.positions.push({ key: 'position', code: workflowPositionCode(book.bookCode, code), name: `${book.bookName}: ${name}`, bookId: book.bookId, security: { key: 'security' }, attributes: { POSITION_CURRENCY: currency } });

  // The cash flows: the purchase and fees on the funding day, then what has happened since.
  const paid = money((input.face * price) / 100);
  const discount = money(input.face - paid);
  const feeTotal = money(fees.reduce((sum, fee) => sum + fee.amount, 0));
  const flow = (key: string, type: string, date: string, amount: number, face: number | null, label: string): FlowSpec => ({
    key, position: { key: 'position' }, bookId: book.bookId, type, date, amount: money(amount), face: face == null ? null : money(face), currency,
    accruedInterest: null, carryFrom: null, carryShare: null, label,
  });
  const leg = (key: string, what: string, face: number | null, amount: number | null, detail: string | null): PlanLeg => ({
    key, bookId: book.bookId, bookName: book.bookName, positionId: null, positionName: `${name} (new)`, securityName: name, what, face, amount, sharePct: null, detail,
  });
  const effect = (key: string, basis: string, patch: Partial<BasisEffect>): BasisEffect => ({ leg: key, basis, face: 0, cost: 0, amortization: 0, unrealized: 0, accruedInterest: 0, proceeds: 0, gain: 0, ...patch });
  // Up-front fees go into the lots' cost on a basis that amortizes, and are income on Cash, except OID
  // and an origination fee, which go into cost on every basis (the standard OID event type's flows).
  const amortizes = (basis: string) => basis !== 'CASH';
  const intoCost = (basis: string, type: string) => amortizes(basis) || OID_CASHFLOW_TYPES.includes(type);

  plan.flows.push(flow('purchase', WORKFLOW_FLOW_TYPES.purchase, input.date, paid, input.face, `Funded ${name}: ${shown(input.face)} at ${rateText(price)}`));
  plan.legs.push(leg('purchase', price === 100 ? 'Funded at par' : `Funded at ${rateText(price)}`, input.face, paid, discount > 0 ? `${shown(discount)} OID (${rateText(100 - price)} points)` : discount < 0 ? `${shown(-discount)} premium` : null));
  for (const basis of book.bases) plan.effects.push(effect('purchase', basis, { face: money(input.face), cost: paid }));
  fees.forEach((fee, index) => {
    const key = `fee:${index}`;
    const label = LOAN_FEE_TYPES.find(([type]) => type === fee.type)?.[1] || fee.type;
    plan.flows.push(flow(key, fee.type, input.date, fee.amount, null, `${label} on ${name}`));
    plan.legs.push(leg(key, `${label} received`, null, fee.amount, `${rateText((fee.amount / input.face) * 100)}% of face`));
    for (const basis of book.bases) plan.effects.push(effect(key, basis, intoCost(basis, fee.type) ? { cost: money(-fee.amount) } : {}));
  });

  const contractRecords: TermRecord[] = contracts.map((contract, index) => ({ id: `contract-${index + 1}`, name: contract.name, attributes: contract.attributes }));
  const payments = input.pastPayments ? pastPayments({ ...input, price, fees }, contractRecords, { id: 'security', name, attributes: securityAttributes }, context.market, today) : [];
  const events = [
    ...paydowns.map((row) => ({ date: row.date, kind: 'PAYDOWN' as const, amount: row.amount, payment: null as PastPayment | null })),
    ...payments.map((payment) => ({ date: payment.date, kind: payment.kind, amount: payment.amount, payment })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.kind === 'PAYDOWN' ? 1 : 0) - (b.kind === 'PAYDOWN' ? 1 : 0));
  let face = input.face;
  events.forEach((event, index) => {
    const key = `${event.kind.toLowerCase()}:${event.date}:${index}`;
    const period = event.payment ? `${event.payment.from} to ${event.payment.to}${event.payment.rate != null ? ` at ${rateText(event.payment.rate * 100)}%` : ''}` : null;
    if (event.kind === 'PAYDOWN') {
      if (event.amount > face + 0.005) { plan.blocking.push(`The paydown on ${event.date} (${shown(event.amount)}) is more than the ${shown(face)} outstanding then.`); return; }
      face = money(face - event.amount);
      plan.flows.push(flow(key, WORKFLOW_FLOW_TYPES.prepayment, event.date, event.amount, event.amount, `Prepayment ${event.date}: ${name}`));
      plan.legs.push(leg(key, 'Paid down off schedule', -event.amount, event.amount, `${shown(face)} left after`));
      for (const basis of book.bases) plan.effects.push(effect(key, basis, { face: money(-event.amount), proceeds: event.amount }));
    } else if (event.kind === 'PIK') {
      face = money(face + event.amount);
      plan.flows.push(flow(key, WORKFLOW_FLOW_TYPES.pik, event.date, event.amount, event.amount, `PIK capitalized ${event.date}: ${name}`));
      plan.legs.push(leg(key, 'PIK capitalized', event.amount, event.amount, `${period}; ${shown(face)} outstanding after`));
      for (const basis of book.bases) plan.effects.push(effect(key, basis, { face: event.amount, cost: amortizes(basis) ? event.amount : 0 }));
    } else {
      plan.flows.push(flow(key, WORKFLOW_FLOW_TYPES.interest, event.date, event.amount, null, `Interest received ${event.date}: ${name}`));
      plan.legs.push(leg(key, 'Cash interest received', null, event.amount, period));
    }
  });
  if (plan.blocking.length) return plan;

  plan.bookIds = [book.bookId];
  if (discount > 0 || feeTotal > 0) {
    plan.warnings.push(`OID and fees of ${shown(money(Math.max(0, discount) + feeTotal))} accrete to face over the life on ${book.bases.filter(amortizes).join(', ') || 'a basis that amortizes'}${book.bases.includes('CASH') ? `; on Cash the discount${fees.some((fee) => OID_CASHFLOW_TYPES.includes(fee.type)) ? ' and the origination fee are' : ' is'} gain when principal is repaid${fees.some((fee) => !OID_CASHFLOW_TYPES.includes(fee.type)) ? ', and the other fees are income when received' : ''}` : ''}.`);
  }
  if (paydowns.length) plan.warnings.push('A paydown relieves every lot pro rata and realizes the difference from what the face carries; the run works the gain out from the amortization to that day.');
  const pik = periods.filter((period) => period.pays === 'PIK');
  if (pik.length && !input.pastPayments && periods.some((period) => period.pays === 'PIK' && (period.to || '9999') <= today)) {
    plan.warnings.push('A PIK period has ended with no PIK capitalization booked: the engine adds the PIK accrued to principal and flags it. Tick Book past interest and PIK to book it.');
  }
  if (input.pastPayments && !payments.length && isDay(input.date) && input.date < today) plan.warnings.push('No interest period has been paid yet.');
  if (input.pastPayments) {
    const missingRate = payments.length === 0 && periods.some((period) => baseRate && (period.to || today) <= today);
    if (missingRate) plan.warnings.push(`No ${baseRate} fixing or curve is on file for the past periods, so no interest could be worked out: load the curve first.`);
  }
  if (context.issuer) plan.warnings.push(`${context.issuer.name} is on file: the loan is added to that borrower.`);
  else plan.warnings.push(`${borrower} is a new borrower: an issuer is set up with the loan.`);
  return plan;
}
