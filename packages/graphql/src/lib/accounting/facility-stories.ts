/**
 * The stories a facility's six tabs tell (Overview, Accruals, Positions, Activity, P&L, Ledger), worked
 * out from the figures the engine already keeps: the holders' rolls, accrual stretches, lots, ledger
 * lines, transactions and the values on file. Nothing here reads the database or changes a figure; it
 * puts the figures the way a reviewer reads a loan: what to resolve, where par and value came from,
 * what is accruing and why, what moved, what it earned, and the ledger behind it. Pure: no React.
 * See docs/INVESTMENT_ACCOUNTING.md, "A facility's tabs".
 */

import { addMonths, FREQUENCY_MONTHS, yearFraction, type DayCount, type Frequency } from '../cashflow-engine/dates';
import { calendarEndOnOrBefore } from '../cashflow-engine/periods';
import { dayBefore, nextDay } from './days';
import { cents, money } from './money';
import type { BalanceKey, MoveColumn, PositionRoll } from './rollforward';
import type { PolicyInForce } from './policy-info';
import type { AccountingFacilityView, SegmentRow } from './position-tabs';

type RollLike = Pick<PositionRoll, 'balances' | 'pnl' | 'pnlTotal'>;
type Holder = AccountingFacilityView['holders'][number];

const row = (roll: RollLike | null, key: BalanceKey) => roll?.balances.find((item) => item.key === key);
const opening = (roll: RollLike | null, key: BalanceKey) => row(roll, key)?.opening ?? 0;
const closing = (roll: RollLike | null, key: BalanceKey) => row(roll, key)?.closing ?? 0;
const move = (roll: RollLike | null, key: BalanceKey, column: MoveColumn) => row(roll, key)?.moves[column] ?? 0;
const sum = (values: readonly number[]) => money(values.reduce((acc, value) => acc + value, 0));
const pct = (value: number | null) => (value == null || !Number.isFinite(value) ? null : Math.round(value * 1e4) / 1e2);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const attr = (contract: { attributes: Record<string, string | null> }, code: string) => String(contract.attributes[code] ?? '').trim();
const numberOr = (value: string) => (value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

const DAY_COUNT_LABELS: Record<string, string> = {
  ACT_360: 'Actual/360', ACT_365F: 'Actual/365 Fixed', ACT_ACT_ISDA: 'Actual/Actual ISDA', ACT_ACT_ICMA: 'Actual/Actual ICMA', THIRTY_360: '30/360 US', THIRTY_E_360: '30E/360',
};
const FREQUENCY_LABELS: Record<string, string> = { MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', SEMI_ANNUAL: 'Semi-annual', ANNUAL: 'Annual', AT_MATURITY: 'At maturity' };
const ELECTION_LABELS: Record<string, string> = { CASH: 'Cash', FULL: 'Full PIK', PARTIAL: 'Partial PIK', MANDATORY: 'Mandatory PIK' };
const UNPRICED_KINDS = new Set(['UNFUNDED', 'DELAYED_DRAW', 'LETTER_OF_CREDIT', 'ADJUSTMENT']);

export const FACILITY_LEDGER_PARTS = {
  journal: 'Journal',
  trialBalance: 'Trial balance',
  lots: 'Tax lots',
  policies: 'Policies',
} as const;
export type FacilityLedgerPart = keyof typeof FACILITY_LEDGER_PARTS;
export const FACILITY_LEDGER_PART_KEYS = Object.keys(FACILITY_LEDGER_PARTS) as FacilityLedgerPart[];

/** Something on the facility that keeps a story from being whole, and the tab that shows it. */
export interface FacilityIssue {
  key: string;
  tab: 'global' | 'accruals' | 'positions' | 'activity' | 'pnl' | 'ledger';
  title: string;
  detail: string;
}

/** One interest contract on the timeline: its own dates, the dates the engine runs it for, and how it reads. */
export interface ContractSpan {
  id: string;
  name: string;
  kind: string;
  from: string | null;
  endOnFile: string | null;
  /** The last day the engine accrues on it: its end, else the day before the next contract starts, else maturity. */
  runsTo: string | null;
  rate: string;
  fixedPct: number | null;
  pikPct: number | null;
  election: string | null;
  /** The contract pays its cash interest by a draw on the undrawn commitment (loan-funded interest). */
  fromCommitment: boolean;
  dayCount: string | null;
  frequency: string | null;
  currency: string | null;
  status: 'In force' | 'Ended' | 'Starts later' | 'Not priced';
  /** No end date of its own while a later contract starts: the engine ends it the day before. */
  openEnded: boolean;
  /** A rate the name states (as "16%") that none of the contract's rates is: the name was not changed with the terms. */
  nameSays: number | null;
}

/**
 * A percentage a contract's name states that is none of its own rates, such as "PIK pay 16%" on a contract
 * at 14%: the name is only a label and the engine accrues on the terms. Null when the name states no rate,
 * or the contract has no fixed or PIK rate to compare with (a floating rate is quoted in bps over an index).
 */
export function nameRateMismatch(name: string, fixedPct: number | null, pikPct: number | null): number | null {
  const said = [...name.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((match) => Number(match[1]));
  const rates = [fixedPct, pikPct].filter((value): value is number => value != null);
  if (!said.length || !rates.length) return null;
  return said.find((value) => !rates.some((rate) => Math.abs(rate - value) < 0.005)) ?? null;
}

export interface StoryInput {
  view: AccountingFacilityView;
  total: RollLike;
  holders: Array<{ holder: Holder; roll: RollLike | null }>;
  /** The rate text a holder's latest accrual stretch runs at. */
  rateOf: (holder: Holder) => string | null;
  contractRateText: (attributes: Record<string, string | null>) => string;
  /** The ledger's figures over the holders' lines, when the lines were read. */
  ledger: {
    pnlDays: Array<{ date: string; ownPnl: number; byCause: Record<string, number>; priorDayAdjustments: Array<{ bookedOn: string; amount: number }>; reported: number }>;
    trialBalance: { accounts: Array<{ account: string; name: string; heading: boolean; opening: number; debit: number; credit: number; closing: number }> } | null;
    entries: { count: number; posted: number; computed: number };
  } | null;
  transactions: {
    transactions: Array<{ entryId?: string; date: string; type: string; description: string; positionId: string | null; face: number | null; cash: number; cost: number; interestReceivable: number; unrealized: number; realizedGain: number; pnl: number; status: string; source: string | null }>;
    accruals: Array<{ month: string; positionId: string | null; from: string; to: string; days: number; interest: number; pik: number; amortization: number; status: string }>;
    reliefs: Array<Record<string, unknown>>;
  } | null;
  /** Every policy in force for the facility on its basis, with the value each is set to. */
  policies: PolicyInForce[];
  /** The account each balance is kept in, for the first holder's book. */
  accounts: Partial<Record<BalanceKey, string>>;
  /** The P&L of the lines still computed (not posted), income positive. */
  unpostedPnl: number;
  /** Interest receivable as posted at the end day (brought forward and posted lines only). */
  receivablePosted: number | null;
}

/** A contract's name with the old rate ("16%") put as the new one, when the name states the old rate; else as it was. */
export function renameForRate(name: string, before: string | null | undefined, after: string | null | undefined): string {
  const from = String(before ?? '').trim();
  const to = String(after ?? '').trim();
  if (!from || !to || !Number.isFinite(Number(from)) || !Number.isFinite(Number(to)) || Math.abs(Number(from) - Number(to)) < 0.005) return name;
  return name.replace(/(\d+(?:\.\d+)?)(\s*%)/g, (whole, said: string, sign: string) => (Math.abs(Number(said) - Number(from)) < 0.005 ? `${to}${sign}` : whole));
}

type Dated = { status: string; from: string | null; runsTo?: string | null };

/**
 * The contracts as the list shows them: the one in force first, then those that start later (soonest
 * first), then those that ended (latest first), so years of quarterly rolls start where the reader is.
 */
export function contractsForList<T extends Dated>(spans: readonly T[]): T[] {
  const rank = (span: T) => (span.status === 'In force' ? 0 : span.status === 'Starts later' ? 1 : span.status === 'Ended' ? 2 : 3);
  return [...spans].sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? (a.from || '').localeCompare(b.from || '') : (b.from || '').localeCompare(a.from || '')));
}

/**
 * At most `max` contracts in date order for a timeline: the one in force, up to two that start later, and
 * the latest before it. `earlier` and `later` count those left out on each side.
 */
export function contractWindow<T extends Dated>(spans: readonly T[], max = 8): { shown: T[]; earlier: number; later: number } {
  if (spans.length <= max) return { shown: [...spans], earlier: 0, later: 0 };
  const inForce = spans.findIndex((span) => span.status === 'In force');
  const firstLater = spans.findIndex((span) => span.status === 'Starts later');
  // None in force: the last one before the first that starts later, else the last of all.
  const anchor = inForce >= 0 ? inForce : firstLater >= 0 ? Math.max(0, firstLater - 1) : spans.length - 1;
  const ahead = Math.min(spans.length - 1 - anchor, 2);
  const first = Math.min(Math.max(0, anchor - (max - 1 - ahead)), spans.length - max);
  return { shown: spans.slice(first, first + max), earlier: first, later: spans.length - first - max };
}

/** The contracts that price the facility, in date order, each with the days the engine runs it for. */
export function contractSpans(view: AccountingFacilityView, rateText: StoryInput['contractRateText'], maturity: string | null): ContractSpan[] {
  const live = view.contracts.filter((contract) => attr(contract, 'CONTRACT_STATUS').toUpperCase() !== 'CANCELLED');
  const priced = live.filter((contract) => !UNPRICED_KINDS.has(attr(contract, 'CONTRACT_KIND').toUpperCase()))
    .sort((a, b) => attr(a, 'CONTRACT_EFFECTIVE_DATE').localeCompare(attr(b, 'CONTRACT_EFFECTIVE_DATE')));
  return priced.map((contract, index) => {
    const from = attr(contract, 'CONTRACT_EFFECTIVE_DATE').slice(0, 10) || null;
    const endOnFile = attr(contract, 'CONTRACT_END_DATE').slice(0, 10) || null;
    const later = priced.slice(index + 1).find((other) => attr(other, 'CONTRACT_EFFECTIVE_DATE') && attr(other, 'CONTRACT_EFFECTIVE_DATE').slice(0, 10) > (from || ''));
    const laterFrom = later ? attr(later, 'CONTRACT_EFFECTIVE_DATE').slice(0, 10) : null;
    const cut = laterFrom ? dayBefore(laterFrom) : null;
    const runsTo = endOnFile && cut ? (endOnFile < cut ? endOnFile : cut) : endOnFile || cut || maturity;
    const election = attr(contract, 'CONTRACT_PIK_ELECTION').toUpperCase();
    const status: ContractSpan['status'] = from && from > view.to ? 'Starts later' : runsTo && runsTo < view.to ? 'Ended' : 'In force';
    const name = attr(contract, 'CONTRACT_LABEL') || contract.name;
    const fixedPct = numberOr(attr(contract, 'CONTRACT_FIXED_RATE'));
    const pikPct = numberOr(attr(contract, 'CONTRACT_PIK_RATE'));
    return {
      id: contract.id,
      name,
      kind: attr(contract, 'CONTRACT_KIND').toUpperCase() || 'FUNDED',
      from, endOnFile, runsTo,
      rate: rateText(contract.attributes),
      fixedPct,
      pikPct,
      election: election ? ELECTION_LABELS[election] || election : null,
      fromCommitment: attr(contract, 'CONTRACT_INTEREST_PAID_FROM').toUpperCase() === 'COMMITMENT',
      dayCount: attr(contract, 'CONTRACT_DAY_COUNT') ? DAY_COUNT_LABELS[attr(contract, 'CONTRACT_DAY_COUNT').toUpperCase()] || attr(contract, 'CONTRACT_DAY_COUNT') : null,
      frequency: attr(contract, 'CONTRACT_PAYMENT_FREQUENCY') ? FREQUENCY_LABELS[attr(contract, 'CONTRACT_PAYMENT_FREQUENCY').toUpperCase()] || attr(contract, 'CONTRACT_PAYMENT_FREQUENCY') : null,
      currency: attr(contract, 'CONTRACT_CURRENCY') || null,
      status,
      openEnded: !endOnFile && Boolean(laterFrom),
      nameSays: nameRateMismatch(name, fixedPct, pikPct),
    };
  });
}

/** The most recent accrual stretch on or before the end day, of the largest holder. */
function latestSegment(view: AccountingFacilityView, holder: Holder | undefined): SegmentRow | null {
  if (!holder) return null;
  return view.segments
    .filter((segment) => segment.bookId === holder.bookId && segment.positionId === holder.positionId && segment.startsOn <= view.to)
    .sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0] || null;
}

/**
 * Payment dates after `after` up to maturity, at the frequency. Like the engine (interestPeriods with
 * calendarEnds), periods end on calendar month ends at the step (quarter ends for quarterly), and the
 * last one at maturity.
 */
function paymentDates(after: string, maturity: string, frequency: Frequency): string[] {
  const months = FREQUENCY_MONTHS[frequency];
  if (!months) return [maturity];
  const out: string[] = [];
  let date = calendarEndOnOrBefore(after, months);
  for (let step = 0; step < 400; step += 1) {
    date = addMonths(date, months, null, true);
    if (date >= maturity) break;
    if (date > after) out.push(date);
  }
  if (maturity > after) out.push(maturity);
  return out;
}

/** The internal rate of return of dated cash flows (out negative), by Newton's method on a 365-day year. */
export function xirr(flows: ReadonlyArray<{ date: string; amount: number }>): number | null {
  if (flows.length < 2 || !flows.some((flow) => flow.amount < 0) || !flows.some((flow) => flow.amount > 0)) return null;
  const first = flows[0].date;
  const years = flows.map((flow) => daysBetween(first, flow.date) / 365);
  let rate = 0.1;
  for (let step = 0; step < 100; step += 1) {
    let value = 0;
    let slope = 0;
    flows.forEach((flow, index) => {
      const factor = Math.pow(1 + rate, years[index]);
      value += flow.amount / factor;
      slope -= (years[index] * flow.amount) / (factor * (1 + rate));
    });
    if (Math.abs(value) < 1e-6) return rate;
    if (!slope) return null;
    const next = rate - value / slope;
    if (!Number.isFinite(next) || next <= -0.99) return null;
    if (Math.abs(next - rate) < 1e-10) return next;
    rate = next;
  }
  return null;
}

const DAILY_CAP = 120;
const EVENT_CAP = 80;

/** Every story the facility's tabs tell, from one set of figures. */
export function facilityStories(input: StoryInput) {
  const { view, total } = input;
  const days = daysBetween(view.from, view.to) + 1;
  const largest = [...input.holders].sort((a, b) => closing(b.roll, 'par') - closing(a.roll, 'par'))[0]?.holder;
  const segment = latestSegment(view, largest);
  const lots = (view.ledger?.lots || []).filter((lot) => view.holders.some((holder) => holder.bookId === lot.bookId && holder.positionId === lot.positionId));
  const reliefs = (view.ledger?.reliefs || []).filter((relief) => view.holders.some((holder) => holder.bookId === relief.bookId && holder.positionId === relief.positionId));
  const openedOn = lots.map((lot) => lot.tradeDate).sort()[0] || null;
  const terms: { maturity?: string | null; currency?: string | null; frequency?: string | null } = view.securityTerms || {};
  const maturity = terms.maturity || lots.map((lot) => lot.amortization?.maturity || null).filter((value): value is string => Boolean(value)).sort().pop() || null;
  const spans = contractSpans(view, input.contractRateText, maturity);
  const inForce = [...spans].reverse().find((span) => span.status === 'In force') || null;

  // Balances at the end day and over the period.
  const par = closing(total, 'par');
  const cost = closing(total, 'cost');
  const accreted = closing(total, 'amortization');
  const amortizedCost = money(cost + accreted);
  const unrealized = closing(total, 'unrealized');
  const fairValue = money(amortizedCost + unrealized);
  const interestReceivable = closing(total, 'interestReceivable');
  const pikReceivable = closing(total, 'pikReceivable');
  const feeReceivable = closing(total, 'feeReceivable');
  const interestReserve = closing(total, 'interestReserve');
  const receivables = money(interestReceivable + interestReserve + pikReceivable + feeReceivable);
  const gav = money(fairValue + receivables);
  const gavMove = (column: MoveColumn) => money(move(total, 'cost', column) + move(total, 'amortization', column) + move(total, 'unrealized', column) + move(total, 'interestReceivable', column) + move(total, 'interestReserve', column) + move(total, 'pikReceivable', column) + move(total, 'feeReceivable', column));
  const openingGav = money(opening(total, 'cost') + opening(total, 'amortization') + opening(total, 'unrealized') + opening(total, 'interestReceivable') + opening(total, 'interestReserve') + opening(total, 'pikReceivable') + opening(total, 'feeReceivable'));
  const price = par ? Math.round((fairValue / par) * 1e6) / 1e4 : null;
  const pnl = (key: string) => money(total.pnl[key] || 0);
  const interestAccrued = move(total, 'interestReceivable', 'accrued');
  const pikAccrued = move(total, 'pikReceivable', 'accrued');
  const feesAccrued = move(total, 'feeReceivable', 'accrued');
  const pikCapitalized = money(-move(total, 'pikReceivable', 'received'));
  const cashReceived = money(-(move(total, 'interestReceivable', 'received') + move(total, 'feeReceivable', 'received')));
  const income = money(pnl('interest') + pnl('pik') + pnl('amortization') + pnl('fees'));

  // The rate the largest holder accrues at on the end day, and what a day of it earns.
  const allIn = segment?.allInRate != null ? Number(segment.allInRate) : inForce?.fixedPct != null ? inForce.fixedPct / 100 : null;
  const pikRate = segment ? Number(segment.pikRate || 0) : 0;
  const dayCountCode = (segment?.dayCount || '').toUpperCase() as DayCount;
  const dailyAccrual = segment && segment.days ? money(Number(segment.cash) / segment.days) : null;
  const annualCoupon = allIn != null ? money(par * (allIn + pikRate)) : null;

  // Things to resolve: what keeps a story from being whole, each pointing at the tab that shows it.
  const issues: FacilityIssue[] = [];
  const onFileNum = (holder: Holder, code: string) => {
    const value = view.onFile[holder.positionId]?.[code]?.value;
    return value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
  };
  if (input.ledger && input.ledger.entries.computed > 0) {
    issues.push({
      key: 'unposted', tab: 'ledger',
      title: `${input.ledger.entries.computed} journal ${input.ledger.entries.computed === 1 ? 'entry' : 'entries'} computed, ${input.ledger.entries.posted} posted.`,
      detail: cents(input.unpostedPnl) !== 0
        ? `The ledger lags this page by ${fmt(input.unpostedPnl)} of P&L until the days are locked.`
        : 'They post when the days are locked.',
    });
  }
  const parBreaks = input.holders.map(({ holder, roll }) => {
    const onFile = onFileNum(holder, 'FUNDED_PAR_AMOUNT');
    const ours = closing(roll, 'par');
    return { holder, ours, onFile, difference: onFile == null ? null : money(ours - onFile) };
  }).filter((item) => item.difference != null && cents(item.difference) !== 0);
  const parCause = (difference: number, holder: Holder) => {
    const pikMove = (input.transactions?.transactions || []).find((item) => item.positionId === holder.positionId && item.face != null && cents(item.face) === cents(difference));
    if (pikMove) return `It matches the ${pikMove.type.toLowerCase()} of ${pikMove.date}: the par on file looks to be from before it.`;
    const grown = sum(lots.filter((lot) => lot.positionId === holder.positionId).map((lot) => Number(lot.face) - Number(lot.originalFace)));
    if (cents(grown) === cents(difference)) return 'It matches what was added to the lot\'s face since it opened (PIK capitalized or add-ons): the par on file looks to be from before that.';
    return null;
  };
  for (const item of parBreaks) {
    const cause = parCause(item.difference!, item.holder);
    issues.push({
      key: `par:${item.holder.positionId}`, tab: 'positions',
      title: `Par is ${fmt(Math.abs(item.difference!))} ${item.difference! > 0 ? 'above' : 'below'} the par on file${view.holders.length > 1 ? ` for ${item.holder.bookName}` : ''}.`,
      detail: cause || 'Check the par on file against the lots and their face moves.',
    });
  }
  const scheduleOnFile = Boolean(inForce?.frequency || terms.frequency || view.coupons);
  if (!scheduleOnFile && spans.length) {
    issues.push({ key: 'schedule', tab: 'accruals', title: 'No payment schedule on file.', detail: 'Frequency is blank on the contract in force and the security, so the engine pays on calendar quarter ends by default. Set Frequency so the next coupon, the coupons left and a late payment read from the agreement.' });
  }
  if (spans.length && !spans.some((span) => span.currency) && !terms.currency) {
    issues.push({ key: 'currency', tab: 'accruals', title: 'Currency blank on every contract.', detail: 'Each lot accrues in its own currency; set Currency on the contracts so a second currency cannot be mistaken for this one.' });
  }
  for (const span of spans.filter((item) => item.openEnded)) {
    issues.push({ key: `open:${span.id}`, tab: 'accruals', title: `"${span.name}" has no end date.`, detail: `A later contract starts while it runs, so the engine ends it on ${span.runsTo}. Set its end date so the terms read as they run.` });
  }
  for (const span of spans.filter((item) => item.nameSays != null)) {
    issues.push({ key: `name:${span.id}`, tab: 'accruals', title: `"${span.name}" says ${span.nameSays}%; its terms are ${span.rate}.`, detail: 'The name is only a label: the engine accrues on the rates under it. Rename it under Change terms so the name reads as the terms do.' });
  }
  for (const { holder } of input.holders) {
    const coupon = String(view.onFile[holder.positionId]?.POSITION_COUPON?.value ?? '').trim();
    if (!coupon || !inForce) continue;
    const pikOnFile = /pik/i.test(coupon);
    const pikInForce = Boolean(inForce.pikPct) || /PIK/i.test(inForce.election || '') || Boolean(pikRate);
    const numbers = [...coupon.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((match) => Number(match[1]));
    const rateDiffers = inForce.fixedPct != null && numbers.length > 0 && !numbers.some((value) => Math.abs(value - inForce.fixedPct!) < 0.005);
    if ((pikOnFile && !pikInForce) || rateDiffers) {
      issues.push({ key: `coupon:${holder.positionId}`, tab: 'accruals', title: 'The coupon on file differs from the contract in force.', detail: `${holder.bookName} has "${coupon}" on file; the engine accrues "${inForce.rate}" from "${inForce.name}".` });
    }
  }
  if (cents(interestReceivable) < 0) {
    issues.push({ key: 'negative', tab: 'accruals', title: 'Interest receivable is below zero.', detail: `More interest was received than accrued on the terms on file (${fmt(interestReceivable)}). Check the terms or the payment.` });
  }
  if (segment && (segment.allInRate == null || segment.note)) {
    issues.push({ key: 'accruing', tab: 'accruals', title: 'Not accruing on the end day.', detail: segment.note || 'No rate on file for the end day.' });
  }

  // Next coupon and the coupons left.
  const frequency = ((inForce?.frequency && Object.entries(FREQUENCY_LABELS).find(([, label]) => label === inForce.frequency)?.[0]) || terms.frequency || '').toUpperCase() as Frequency;
  const segmentPay = view.segments.map((item) => item.payDate || null).filter((date): date is string => Boolean(date && date > view.to)).sort()[0] || null;
  const coming = view.coupons?.coming || (maturity && FREQUENCY_MONTHS[frequency] !== undefined ? paymentDates(view.to, maturity, frequency) : []);
  const nextCoupon = segmentPay || coming[0] || null;
  /** No frequency on file: the next coupon is the engine's default (calendar quarter ends), not the agreement's. */
  const nextCouponAssumed = Boolean(nextCoupon) && !scheduleOnFile;

  // Lifecycle.
  const lifecycle = {
    openedOn,
    maturity,
    daysHeld: openedOn ? daysBetween(openedOn, view.to) : null,
    daysToMaturity: maturity ? daysBetween(view.to, maturity) : null,
    elapsedPct: openedOn && maturity ? pct(daysBetween(openedOn, view.to) / Math.max(1, daysBetween(openedOn, maturity))) : null,
    par,
    parOnFile: input.holders.length ? sumNullable(input.holders.map(({ holder }) => onFileNum(holder, 'FUNDED_PAR_AMOUNT'))) : null,
    openingPrice: lots.length ? Math.round((sum(lots.map((lot) => Number(lot.originalCost))) / Math.max(1, sum(lots.map((lot) => Number(lot.originalFace))))) * 1e6) / 1e4 : null,
    contracts: spans.map((span) => ({ name: span.name, from: span.from, to: span.runsTo, rate: span.rate, pik: Boolean(span.pikPct) || /PIK/i.test(span.election || ''), status: span.status, openEnded: span.openEnded })),
  };

  // Cost to GAV: the lots' cost as bought, what was added and taken off, accretion, the mark and the receivables.
  const openingLots = lots.filter((lot) => String(lot.openedBy).startsWith('open:'));
  const boughtLots = lots.filter((lot) => !String(lot.openedBy).startsWith('open:'));
  const costRelieved = sum(reliefs.map((relief) => Number(relief.cost)));
  const costAtOpening = sum(openingLots.map((lot) => Number(lot.originalCost)));
  const costBought = sum(boughtLots.map((lot) => Number(lot.originalCost)));
  const addedToLots = money(sum(lots.map((lot) => Number(lot.cost))) + costRelieved - costAtOpening - costBought);
  const bridge = {
    steps: [
      { key: 'opening', label: openingLots.length ? 'Cost of the opening lots' : 'Cost bought', amount: openingLots.length ? costAtOpening : costBought, total: true },
      ...(openingLots.length ? [{ key: 'bought', label: 'Purchases and draws', amount: costBought, total: false }] : []),
      { key: 'added', label: 'PIK and add-ons', amount: addedToLots, total: false },
      { key: 'relieved', label: 'Sold and repaid', amount: money(-costRelieved), total: false },
      { key: 'accreted', label: 'Discount accreted', amount: accreted, total: false },
      { key: 'amortizedCost', label: 'Amortized cost', amount: amortizedCost, total: true },
      { key: 'unrealized', label: price != null ? `Unrealized · mark ${price.toFixed(2)}` : 'Unrealized', amount: unrealized, total: false },
      { key: 'fairValue', label: 'Fair value', amount: fairValue, total: true },
      { key: 'receivables', label: 'Receivables', amount: receivables, total: false },
      { key: 'gav', label: 'GAV', amount: gav, total: true },
    ],
    /** Lots against the ledger: zero when the lots' cost plus accretion is the amortized cost the rolls hold. */
    check: lots.length ? money(sum(lots.map((lot) => Number(lot.cost) + Number(lot.amortized || 0))) - amortizedCost) : null,
    markDaysOfCoupon: dailyAccrual && unrealized < 0 ? Math.round(-unrealized / dailyAccrual) : null,
  };

  // Returns: yield at cost, on the mark, over the period, and since opening when the period starts there.
  const sinceOpening = Boolean(openedOn && view.from <= openedOn);
  const cashFlows = (input.transactions?.transactions || []).filter((item) => cents(item.cash) !== 0 && item.type !== 'Opening balance');
  const irr = sinceOpening && openedOn
    ? xirr([
        { date: openedOn, amount: -(costAtOpening + money(opening(total, 'interestReceivable'))) },
        ...cashFlows.map((item) => ({ date: item.date, amount: item.cash })),
        { date: view.to, amount: gav },
      ].filter((flow) => cents(flow.amount) !== 0).sort((a, b) => a.date.localeCompare(b.date)))
    : null;
  const returnBase = openingGav || gavMove('broughtIn');
  const returns = {
    yieldAtCostPct: annualCoupon != null && amortizedCost ? pct(annualCoupon / amortizedCost) : null,
    currentYieldPct: annualCoupon != null && fairValue ? pct(annualCoupon / fairValue) : null,
    // On a period that starts with the opening balances, the base is what was brought in.
    periodPct: returnBase ? pct(total.pnlTotal / returnBase) : null,
    annualizedPct: returnBase && days > 0 ? pct((total.pnlTotal / returnBase) * (365 / days)) : null,
    markDaysOfCoupon: bridge.markDaysOfCoupon,
    irrPct: irr == null ? null : pct(irr),
    irrNote: sinceOpening ? (irr == null ? 'Not enough cash in and out to solve for a return.' : null) : 'Choose Since opening to work out the return since the lot opened.',
  };

  // Looking forward: what the contract pays to maturity at today's rate and par.
  const forward = maturity && allIn != null && view.to < maturity ? {
    interestToMaturity: money(par * (allIn + pikRate) * yearFraction(view.to, maturity, (dayCountCode || 'ACT_360') as DayCount)),
    basis: `${((allIn + pikRate) * 100).toFixed(2)}% on ${fmt(par)} from ${view.to} to ${maturity}, ${DAY_COUNT_LABELS[dayCountCode] || segment?.dayCount || 'the day count on file'}`,
    principalDue: par,
    pullToPar: money(par - fairValue),
    couponsRemaining: coming.length && scheduleOnFile ? coming.length : null,
    floating: segment?.kind === 'FLOATING',
  } : null;

  const holderRows = input.holders.map(({ holder, roll }) => {
    const holderPar = closing(roll, 'par');
    const fv = money(closing(roll, 'cost') + closing(roll, 'amortization') + closing(roll, 'unrealized'));
    return {
      book: holder.bookName, bookId: holder.bookId, position: holder.positionName, positionId: holder.positionId,
      par: holderPar, sharePct: par ? pct(holderPar / par) : null, fairValue: fv,
      gav: money(fv + closing(roll, 'interestReceivable') + closing(roll, 'interestReserve') + closing(roll, 'pikReceivable') + closing(roll, 'feeReceivable')),
      rate: input.rateOf(holder),
      couponOnFile: (view.onFile[holder.positionId]?.POSITION_COUPON?.value as string | null) ?? null,
      accrued: move(roll, 'interestReceivable', 'accrued'),
      receivable: closing(roll, 'interestReceivable'),
    };
  });

  const overview = {
    facility: view.security.name,
    books: [...new Set(view.holders.map((holder) => holder.bookName))],
    basis: view.basis,
    period: { from: view.from, to: view.to, days, sinceOpening },
    issues,
    lifecycle,
    measures: { par, amortizedCost, fairValue, price, unrealized, income, cashReceived, receivables, gav, openingGav, currentYieldPct: returns.currentYieldPct },
    bridge,
    incomeAndCash: {
      interestAccrued, pikAccrued, feesAccrued, accreted: pnl('amortization'), income, cashReceived, pikCapitalized,
      receivableOpening: money(opening(total, 'interestReceivable') + opening(total, 'pikReceivable')),
      receivableClosing: money(interestReceivable + pikReceivable),
      nextCoupon,
      nextCouponAssumed,
    },
    returns,
    terms: {
      contracts: spans.length,
      inForce: inForce ? { id: inForce.id, name: inForce.name, rate: inForce.rate, dayCount: inForce.dayCount, frequency: inForce.frequency, currency: inForce.currency || terms.currency || null, election: inForce.election } : null,
      lastPik: [...spans].reverse().find((span) => span.pikPct || /PIK/i.test(span.election || '')) || null,
      maturity,
    },
    forward,
    holders: holderRows,
    /** The inputs the page's own ratios and dates are worked from, for right-click. */
    calc: {
      allInPct: allIn == null ? null : Math.round(allIn * 1e6) / 1e4,
      pikPct: Math.round(pikRate * 1e6) / 1e4,
      annualCoupon,
      dailyAccrual,
      daily: segment ? { face: Number(segment.face), cash: Number(segment.cash), days: segment.days, from: segment.startsOn, to: segment.endsOn, dayCount: DAY_COUNT_LABELS[dayCountCode] || segment.dayCount || null } : null,
      dayCount: DAY_COUNT_LABELS[dayCountCode] || segment?.dayCount || null,
      yearFractionToMaturity: maturity && view.to < maturity ? yearFraction(view.to, maturity, (dayCountCode || 'ACT_360') as DayCount) : null,
      returnBase,
      returnBaseIsBroughtIn: !openingGav,
      pnlTotal: total.pnlTotal,
      days,
      irrFlows: sinceOpening && openedOn ? [
        { date: openedOn, amount: -(costAtOpening + money(opening(total, 'interestReceivable'))), what: 'Cost and receivable at opening' },
        ...cashFlows.slice(0, 40).map((item) => ({ date: item.date, amount: item.cash, what: item.type })),
        { date: view.to, amount: gav, what: 'GAV at the end day' },
      ].filter((flow) => cents(flow.amount) !== 0) : [],
      parOnFile: input.holders.map(({ holder }) => ({ book: holder.bookName, positionId: holder.positionId, position: holder.positionName, value: onFileNum(holder, 'FUNDED_PAR_AMOUNT') })),
      lots: lots.slice(0, 40).map((lot) => ({ id: lot.id, tradeDate: lot.tradeDate, originalFace: Number(lot.originalFace), originalCost: Number(lot.originalCost), cost: Number(lot.cost), amortized: Number(lot.amortized || 0), face: Number(lot.face) })),
      coming: coming.slice(0, 40),
      frequency: terms.frequency || null,
      contracts: spans.map((span) => ({ name: span.name, from: span.from, to: span.runsTo, rate: span.rate, status: span.status })),
    },
  };

  // Accruals: what is accruing, on which terms, and how the receivable rolls.
  const insideDays = segment ? Math.max(0, daysBetween(segment.startsOn > view.from ? segment.startsOn : view.from, segment.endsOn < nextDay(view.to) ? segment.endsOn : nextDay(view.to))) : 0;
  const insideCash = segment && segment.days ? money((Number(segment.cash) * insideDays) / segment.days) : 0;
  const exitFee = spans.length ? numberOr(attr(view.contracts.find((contract) => contract.id === inForce?.id) || { attributes: {} }, 'CONTRACT_EXIT_FEE_RATE')) : null;
  const components = [
    { component: 'Cash coupon', drivenBy: segment ? `${input.rateOf(largest!) || 'No rate'} on ${fmt(Number(segment.face))}${inForce ? ` · ${inForce.name}` : ''}` : 'No accrual stretch in the period', daily: dailyAccrual, period: interestAccrued, status: interestAccrued ? 'Accruing' : segment?.note ? 'Not accruing' : 'Nothing accrued' },
    { component: 'PIK', drivenBy: pikRate ? `${(pikRate * 100).toFixed(2)}% PIK` : overview.terms.lastPik ? `${overview.terms.lastPik.name} ran ${overview.terms.lastPik.from} to ${overview.terms.lastPik.runsTo}` : 'No PIK on the contracts', daily: segment && segment.days ? money(Number(segment.pik) / segment.days) : 0, period: pikAccrued, status: pikAccrued ? 'Accruing' : 'None in the period' },
    { component: 'Discount accretion', drivenBy: cents(cost - par) === 0 ? 'Cost equals par: nothing to accrete' : `Cost ${fmt(cost)} against par ${fmt(par)}`, daily: null, period: pnl('amortization'), status: pnl('amortization') ? 'Accreting' : cents(cost - par) === 0 ? 'None to accrete' : 'Not accreting' },
    { component: 'Fees', drivenBy: feesAccrued ? 'Unfunded and other fees accrued' : 'No fee accrued', daily: null, period: feesAccrued, status: feesAccrued ? 'Accruing' : 'Not applicable' },
    ...(exitFee ? [{ component: 'Exit fee', drivenBy: `${exitFee}% on the contract in force, accreted through amortized cost`, daily: null, period: 0, status: 'Through accretion' }] : []),
  ];
  const receivableRoll = {
    opening: money(opening(total, 'interestReceivable') + opening(total, 'pikReceivable')),
    interestAccrued, pikAccrued,
    cashReceived: money(-move(total, 'interestReceivable', 'received')),
    pikCapitalized,
    other: money(move(total, 'interestReceivable', 'broughtIn') + move(total, 'interestReceivable', 'added') + move(total, 'interestReceivable', 'relieved') + move(total, 'interestReceivable', 'other') + move(total, 'pikReceivable', 'broughtIn') + move(total, 'pikReceivable', 'other')),
    closing: money(interestReceivable + pikReceivable),
    posted: input.receivablePosted,
    impliedDays: dailyAccrual ? Math.round((interestReceivable / dailyAccrual) * 100) / 100 : null,
    dailyAccrual,
    nextCoupon,
    nextCouponAssumed,
  };
  const calculation = segment && insideDays ? {
    face: Number(segment.face),
    ratePct: segment.allInRate != null ? pct(Number(segment.allInRate)) : null,
    days: insideDays,
    dayCount: DAY_COUNT_LABELS[dayCountCode] || segment.dayCount,
    fraction: segment.days ? Math.round(((Number(segment.yearFraction) * insideDays) / segment.days) * 1e8) / 1e8 : null,
    amount: insideCash,
    from: segment.startsOn > view.from ? segment.startsOn : view.from,
    through: dayBefore(segment.endsOn < nextDay(view.to) ? segment.endsOn : nextDay(view.to)),
    contract: segment.termLabel,
  } : null;
  const daily = dailyRows(input, segmentFor(view, largest));
  const accruals = {
    facility: view.security.name,
    period: { from: view.from, to: view.to },
    issues: issues.filter((issue) => issue.tab === 'accruals'),
    contracts: spans,
    rateEngineOn: inForce ? { date: view.to, contract: inForce.name, rate: inForce.rate } : null,
    components,
    totalAccrual: money(interestAccrued + pikAccrued + pnl('amortization') + feesAccrued),
    calculation,
    latestStretch: segment ? { face: Number(segment.face), cash: Number(segment.cash), pik: Number(segment.pik || 0), days: segment.days, from: segment.startsOn, to: dayBefore(segment.endsOn) } : null,
    receivableRoll,
    byHolder: holderRows.map((item) => ({ book: item.book, bookId: item.bookId, position: item.position, positionId: item.positionId, par: item.par, sharePct: item.sharePct, rate: item.rate, couponOnFile: item.couponOnFile, accrued: item.accrued, receivable: item.receivable })),
    daily: daily.rows.slice(-DAILY_CAP),
    dailyLeftOut: Math.max(0, daily.rows.length - DAILY_CAP),
    dailyTotals: daily.totals,
  };

  // Positions: each balance from opening to closing by movement, and the tie to what is on file.
  const faceMoves = (view.rollforward.faceMoves || []).filter((item) => view.holders.some((holder) => holder.bookId === item.bookId && holder.positionId === item.positionId));
  const faceBy = (causes: string[]) => sum(faceMoves.filter((item) => causes.includes(item.cause)).map((item) => Number(item.face)));
  const amortCost = (column: MoveColumn) => money(move(total, 'cost', column) + move(total, 'amortization', column));
  const recv = (key: BalanceKey) => key;
  const cols = ['par', 'amortizedCost', 'unrealized', 'fairValue', 'interestReceivable', 'pikReceivable', ...(feeReceivable || opening(total, 'feeReceivable') || feesAccrued ? ['feeReceivable'] : []), 'gav', 'pnl'] as const;
  type Col = (typeof cols)[number];
  const movement = (label: string, values: Partial<Record<Col, number | null>>) => {
    const fv = values.fairValue ?? (values.amortizedCost != null || values.unrealized != null ? money((values.amortizedCost || 0) + (values.unrealized || 0)) : null);
    const recvSum = (values.interestReceivable || 0) + (values.pikReceivable || 0) + (values.feeReceivable || 0);
    const gavValue = values.gav ?? (fv != null || recvSum ? money((fv || 0) + recvSum) : null);
    return { movement: label, ...Object.fromEntries(cols.map((col) => [col, col === 'fairValue' ? fv : col === 'gav' ? gavValue : values[col] ?? null])) } as { movement: string } & Record<Col, number | null>;
  };
  const relievedUnrealized = move(total, 'unrealized', 'relieved');
  const rollRows = [
    movement(`Opening · ${dayBefore(view.from)}`, { par: opening(total, 'par'), amortizedCost: money(opening(total, 'cost') + opening(total, 'amortization')), unrealized: opening(total, 'unrealized'), interestReceivable: opening(total, 'interestReceivable'), pikReceivable: opening(total, 'pikReceivable'), feeReceivable: opening(total, 'feeReceivable') }),
    movement('Brought in (opening balances)', { par: move(total, 'par', 'broughtIn'), amortizedCost: amortCost('broughtIn'), unrealized: move(total, 'unrealized', 'broughtIn'), interestReceivable: move(total, recv('interestReceivable'), 'broughtIn'), pikReceivable: move(total, 'pikReceivable', 'broughtIn'), feeReceivable: move(total, 'feeReceivable', 'broughtIn') }),
    movement('Purchases and draws', { par: faceBy(['PURCHASE']), amortizedCost: money(amortCost('added') - pikCapitalized), interestReceivable: move(total, 'interestReceivable', 'added') }),
    movement('PIK capitalized to par', { par: faceBy(['PIK']), amortizedCost: pikCapitalized, pikReceivable: money(-pikCapitalized) }),
    movement('Paydowns and sales', { par: money(move(total, 'par', 'relieved')), amortizedCost: amortCost('relieved'), unrealized: relievedUnrealized, interestReceivable: move(total, 'interestReceivable', 'relieved'), feeReceivable: move(total, 'feeReceivable', 'relieved') }),
    movement('Discount accretion', { amortizedCost: amortCost('amortized'), pnl: pnl('amortization') }),
    movement('Interest accrued', { interestReceivable: interestAccrued, pnl: pnl('interest') }),
    movement('PIK accrued', { pikReceivable: pikAccrued, pnl: pnl('pik') }),
    ...(feesAccrued || pnl('fees') ? [movement('Fees accrued', { feeReceivable: feesAccrued, pnl: pnl('fees') })] : []),
    movement('Cash received', { interestReceivable: money(move(total, 'interestReceivable', 'received')), feeReceivable: move(total, 'feeReceivable', 'received') }),
    movement('Realized gain or loss', { pnl: pnl('realized') }),
    movement('Change in unrealized (mark)', { unrealized: move(total, 'unrealized', 'revalued'), pnl: pnl('unrealized') }),
    ...(pnl('fx') ? [movement('FX gain or loss', { pnl: pnl('fx') })] : []),
    movement('Other', { par: move(total, 'par', 'other'), amortizedCost: amortCost('other'), unrealized: move(total, 'unrealized', 'other'), interestReceivable: move(total, 'interestReceivable', 'other'), pikReceivable: move(total, 'pikReceivable', 'other'), pnl: money(pnl('other') + pnl('borrowing')) }),
  ];
  const closingRow = movement(`Closing · ${view.to}`, { par, amortizedCost, unrealized, interestReceivable, pikReceivable, feeReceivable, pnl: total.pnlTotal });
  const body = rollRows.slice(1).filter((item, index) => index > 0 || cols.some((col) => cents(item[col] || 0) !== 0));
  const checkRow = movement('Check', Object.fromEntries(cols.filter((col) => col !== 'fairValue' && col !== 'gav').map((col) => [col, money((closingRow[col] || 0) - (col === 'pnl' ? 0 : rollRows[0][col] || 0) - sum(body.map((item) => item[col] || 0)))])));
  const tieOut = input.holders.flatMap(({ holder, roll }) => {
    const compare = (measure: string, ours: number, code: string, note: string) => {
      const onFile = onFileNum(holder, code);
      const difference = onFile == null ? null : money(ours - onFile);
      return { book: holder.bookName, positionId: holder.positionId, measure, code, ours, onFile, difference, status: onFile == null ? note : cents(difference!) === 0 ? 'Ties' : 'Break' };
    };
    return [
      compare('Par', closing(roll, 'par'), 'FUNDED_PAR_AMOUNT', 'Not on file'),
      compare('Fair value', money(closing(roll, 'cost') + closing(roll, 'amortization') + closing(roll, 'unrealized')), 'MARKET_VALUE', 'Not on file'),
      compare('Interest receivable', closing(roll, 'interestReceivable'), 'ACCRUED_CASH_INTEREST_AMOUNT', 'Request from the agent'),
      compare('Cost', closing(roll, 'cost'), 'POSITION_COST', 'Not on file'),
    ];
  });
  const parHistory = [
    ...lots.map((lot) => ({ date: lot.tradeDate, what: String(lot.openedBy).startsWith('open:') ? 'Opening lot' : 'Lot bought', face: Number(lot.originalFace), positionId: lot.positionId })),
    ...(input.transactions?.transactions || []).filter((item) => item.face != null && cents(item.face) !== 0 && item.type !== 'Opening balance' && !/purchase|buy/i.test(item.type))
      .map((item) => ({ date: item.date, what: item.type, face: /paydown|sale|repay/i.test(item.type) ? -Math.abs(item.face!) : item.face!, positionId: item.positionId || '' })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const explained = sum(parHistory.map((item) => item.face));
  const positions = {
    facility: view.security.name,
    asOf: view.to,
    measures: { par, parOnFile: lifecycle.parOnFile, amortizedCost, fairValue, price, interestReceivable, pikReceivable, feeReceivable, receivables, gav, unfunded: sum(input.holders.map(({ holder }) => onFileNum(holder, 'UNFUNDED_COMMITMENT_AMOUNT') || 0)) },
    columns: cols,
    roll: [rollRows[0], ...body, closingRow, checkRow],
    holds: cols.every((col) => cents(checkRow[col] || 0) === 0),
    tieOut,
    parBreaks: parBreaks.map((item) => ({ book: item.holder.bookName, ours: item.ours, onFile: item.onFile, difference: item.difference, likelyCause: parCause(item.difference!, item.holder) })),
    parHistory: { rows: parHistory, unexplained: money(par - explained), explained: money(explained) },
    unfundedOnFile: input.holders.map(({ holder }) => ({ book: holder.bookName, position: holder.positionName, positionId: holder.positionId, value: onFileNum(holder, 'UNFUNDED_COMMITMENT_AMOUNT'), par: onFileNum(holder, 'FUNDED_PAR_AMOUNT') })),
  };

  // Activity: every event that moved cash, par, the receivable or P&L, with the accrual by month.
  const transactions = input.transactions?.transactions || [];
  const contractEvents = spans.flatMap((span) => [
    ...(span.from && span.from >= view.from && span.from <= view.to ? [{ date: span.from, type: 'Terms', event: `${span.name} takes effect · ${span.rate}`, cash: null, face: null, interestReceivable: null, pnl: null, status: span.openEnded ? 'No end date' : 'Contract', positionId: null as string | null, entryId: null as string | null, from: null as string | null, to: null as string | null, contractId: span.id as string | null }] : []),
    ...(span.endOnFile && span.endOnFile >= view.from && span.endOnFile <= view.to ? [{ date: span.endOnFile, type: 'Terms', event: `${span.name} ends`, cash: null, face: null, interestReceivable: null, pnl: null, status: 'Contract', positionId: null as string | null, entryId: null as string | null, from: null as string | null, to: null as string | null, contractId: span.id as string | null }] : []),
  ]);
  const months = new Map<string, { month: string; from: string; to: string; days: number; interest: number; pik: number; amortization: number; status: string }>();
  for (const item of input.transactions?.accruals || []) {
    const held = months.get(item.month) || { month: item.month, from: item.from, to: item.to, days: 0, interest: 0, pik: 0, amortization: 0, status: item.status };
    held.interest = money(held.interest + item.interest);
    held.pik = money(held.pik + item.pik);
    held.amortization = money(held.amortization + item.amortization);
    held.days = Math.max(held.days, item.days);
    if (item.from < held.from) held.from = item.from;
    if (item.to > held.to) held.to = item.to;
    if (held.status !== item.status) held.status = 'Part';
    months.set(item.month, held);
  }
  const accrualMonths = [...months.values()].sort((a, b) => b.month.localeCompare(a.month));
  const typeOf = (type: string) => (/mark|unrealized/i.test(type) ? 'Marks' : /pik/i.test(type) ? 'PIK' : /opening/i.test(type) ? 'Lots' : /interest|fee|paydown|sale|repay|purchase|draw|income/i.test(type) ? 'Cash' : 'Other');
  const events = [
    ...transactions.map((item) => ({ date: item.date, type: typeOf(item.type), event: item.description && item.description !== item.type ? `${item.type} · ${item.description}` : item.type, cash: item.cash, face: item.face, interestReceivable: item.interestReceivable, pnl: item.pnl, status: item.status, positionId: item.positionId, entryId: item.entryId ?? null, from: null as string | null, to: null as string | null, contractId: null as string | null })),
    ...contractEvents,
    ...accrualMonths.map((month) => ({ date: month.to, type: 'Accruals', event: `Accrual ${month.from} to ${month.to} · ${month.days} days`, cash: null, face: null, interestReceivable: money(month.interest), pnl: money(month.interest + month.pik + month.amortization), status: month.status, positionId: null as string | null, entryId: null as string | null, from: month.from as string | null, to: month.to as string | null, contractId: null as string | null })),
  ].sort((a, b) => b.date.localeCompare(a.date) || a.type.localeCompare(b.type));
  const cashIn = sum(transactions.map((item) => Math.max(0, item.cash)));
  const cashOut = sum(transactions.map((item) => Math.min(0, item.cash)));
  const openLots = lots.filter((lot) => Number(lot.face) > 0);
  const longTermOn = openLots.map((lot) => addDays(lot.tradeDate, 366)).filter((date) => date > view.to).sort()[0] || null;
  const activity = {
    facility: view.security.name,
    period: { from: view.from, to: view.to },
    cashItems: transactions.filter((item) => cents(item.cash) !== 0).slice(0, 60).map((item) => ({ entryId: item.entryId ?? null, date: item.date, type: item.type, cash: item.cash })),
    reliefList: reliefs.filter((relief) => relief.date >= view.from && relief.date <= view.to).slice(0, 40).map((relief) => ({ date: relief.date, face: Number(relief.face), cost: Number(relief.cost) })),
    openLotList: openLots.slice(0, 40).map((lot) => ({ tradeDate: lot.tradeDate, face: Number(lot.face), longTermOn: addDays(lot.tradeDate, 366) })),
    totals: { cashIn, cashOut, interestAccrued, pikAccrued, pikCapitalized, realized: pnl('realized'), unrealizedChange: pnl('unrealized'), unrealized },
    counts: Object.fromEntries(['Cash', 'Accruals', 'PIK', 'Terms', 'Marks', 'Lots', 'Other'].map((type) => [type, events.filter((item) => item.type === type).length])),
    events: events.slice(0, EVENT_CAP),
    eventsLeftOut: Math.max(0, events.length - EVENT_CAP),
    accrualByMonth: accrualMonths,
    lots: { open: openLots.length, total: lots.length, relievedInPeriod: (input.transactions?.reliefs || []).length, nextLongTerm: longTermOn, maturity },
  };

  // P&L: by cause, by day and by month, and carry against the mark.
  const pnlDays = input.ledger?.pnlDays || [];
  let running = 0;
  const dailyPnl = pnlDays.map((day) => {
    running = money(running + day.reported);
    return { ...day, priorDay: sum(day.priorDayAdjustments.map((item) => item.amount)), cumulative: running };
  });
  const byMonth = new Map<string, { month: string; byCause: Record<string, number>; total: number }>();
  for (const day of dailyPnl) {
    const key = day.date.slice(0, 7);
    const held = byMonth.get(key) || { month: key, byCause: {}, total: 0 };
    for (const [cause, value] of Object.entries(day.byCause)) held.byCause[cause] = money((held.byCause[cause] || 0) + value);
    held.total = money(held.total + day.reported);
    byMonth.set(key, held);
  }
  const causes = [
    { key: 'interest', label: 'Interest', amount: pnl('interest') },
    { key: 'pik', label: 'PIK', amount: pnl('pik') },
    { key: 'amortization', label: 'Accretion', amount: pnl('amortization') },
    { key: 'fees', label: 'Fees', amount: pnl('fees') },
    { key: 'unrealized', label: 'Unrealized', amount: pnl('unrealized') },
    { key: 'realized', label: 'Realized', amount: pnl('realized') },
    { key: 'fx', label: 'FX', amount: pnl('fx') },
    { key: 'other', label: 'Other', amount: money(pnl('other') + pnl('borrowing')) },
  ];
  const carry = money(pnl('interest') + pnl('pik') + pnl('fees'));
  const pnlStory = {
    facility: view.security.name,
    period: { from: view.from, to: view.to, days },
    total: total.pnlTotal,
    returnPct: returns.periodPct,
    annualizedPct: returns.annualizedPct,
    byCause: causes.filter((item) => ['interest', 'pik', 'amortization', 'unrealized', 'realized'].includes(item.key) || cents(item.amount) !== 0),
    daily: dailyPnl.slice(-DAILY_CAP),
    dailyLeftOut: Math.max(0, dailyPnl.length - DAILY_CAP),
    dailyTotals: { reported: sum(dailyPnl.map((day) => day.reported)), own: sum(dailyPnl.map((day) => day.ownPnl)), priorDay: sum(dailyPnl.map((day) => day.priorDay)) },
    byMonth: [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month)),
    carryVsMark: {
      carry, accretion: pnl('amortization'), mark: pnl('unrealized'), realized: pnl('realized'), total: total.pnlTotal,
      unrealizedSinceCost: unrealized,
      daysOfCarryInMark: dailyAccrual && unrealized < 0 ? Math.round(-unrealized / dailyAccrual) : null,
      dailyAccrual,
    },
  };

  // Ledger: how far it is posted, and its accounts against the balances the other tabs show.
  const tbClosing = (key: BalanceKey) => {
    const code = input.accounts[key];
    const account = code ? input.ledger?.trialBalance?.accounts.find((item) => item.account === code && !item.heading) : null;
    return account ? { account: account.account, name: account.name, closing: account.closing } : null;
  };
  const ties = ([
    ['interestReceivable', 'Positions · interest receivable', interestReceivable],
    ['pikReceivable', 'Positions · PIK receivable', pikReceivable],
    ['cost', 'Tax lots · cost', cost],
    ['amortization', 'Tax lots · accreted', accreted],
    ['unrealized', 'Positions · unrealized', unrealized],
  ] as Array<[BalanceKey, string, number]>).map(([key, against, figure]) => {
    const account = tbClosing(key);
    return account ? { ...account, against, figure, difference: money(account.closing - figure), status: cents(account.closing - figure) === 0 ? 'Ties' : 'Differs' } : null;
  }).filter((item): item is NonNullable<typeof item> => Boolean(item));
  const policies = input.policies.filter((item) => item.applies).map((item) => ({ key: item.key, policy: item.policy, choice: item.choice, value: item.value, description: item.description, setFor: item.scope, confirmed: item.scope !== 'Default', from: item.validFrom }));
  const ledgerStatus = {
    entries: input.ledger?.entries || null,
    unpostedPnl: input.unpostedPnl,
    ties,
    policies,
    unconfirmed: policies.filter((item) => !item.confirmed).length,
  };

  return { overview, accruals, positions, activity, pnl: pnlStory, ledger: ledgerStatus };
}

function sumNullable(values: Array<number | null>): number | null {
  return values.some((value) => value != null) ? money(values.reduce<number>((acc, value) => acc + (value || 0), 0)) : null;
}

function addDays(date: string, count: number): string {
  const day = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + count);
  return day.toISOString().slice(0, 10);
}

/** The largest holder, for the daily rows. */
function segmentFor(view: AccountingFacilityView, holder: Holder | undefined) {
  return holder ? view.segments.filter((segment) => segment.bookId === holder.bookId && segment.positionId === holder.positionId) : [];
}

/**
 * Each day's accrual from the journal: interest, PIK and accretion on the income accounts for the
 * holders, with the stretch it fell in, and the receivable after it.
 */
function dailyRows(input: StoryInput, segments: SegmentRow[]) {
  const lines = (input.view.ledger?.lines || []).filter((line) => input.view.holders.some((holder) => holder.bookId === line.bookId && holder.positionId === line.positionId));
  const incomeAccounts = new Set(input.view.setup.accounts.filter((account) => account.type === 'INCOME').map((account) => account.code));
  const receivableAccount = input.accounts.interestReceivable || null;
  const byDay = new Map<string, { coupon: number; pik: number; accretion: number; receivableMove: number; posted: boolean; computed: boolean }>();
  for (const line of lines) {
    const day = line.adjustsDate || line.accountingDate;
    const held = byDay.get(day) || { coupon: 0, pik: 0, accretion: 0, receivableMove: 0, posted: false, computed: false };
    if (incomeAccounts.has(line.account)) {
      if (line.cause === 'INTEREST_INCOME') held.coupon = money(held.coupon - Number(line.amount));
      else if (line.cause === 'PIK_INCOME') held.pik = money(held.pik - Number(line.amount));
      else if (line.cause === 'AMORTIZATION') held.accretion = money(held.accretion - Number(line.amount));
    }
    if (receivableAccount && line.account === receivableAccount) held.receivableMove = money(held.receivableMove + Number(line.amount));
    if (line.status === 'POSTED') held.posted = true; else held.computed = true;
    byDay.set(day, held);
  }
  let receivable = input.receivablePosted != null || true ? opening(input.total, 'interestReceivable') : 0;
  let toDate = 0;
  const rows = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).filter(([day]) => day >= input.view.from && day <= input.view.to).map(([day, held]) => {
    const stretch = segments.find((segment) => segment.startsOn <= day && segment.endsOn > day) || null;
    receivable = money(receivable + held.receivableMove);
    toDate = money(toDate + held.coupon + held.pik + held.accretion);
    return {
      date: day,
      contract: stretch?.termLabel || null,
      face: stretch ? Number(stretch.face) : null,
      ratePct: stretch?.allInRate != null ? pct(Number(stretch.allInRate)) : null,
      dayCount: stretch?.dayCount || null,
      coupon: held.coupon, pik: held.pik, accretion: held.accretion,
      periodToDate: toDate,
      receivable,
      status: held.posted && !held.computed ? 'Posted' : held.posted ? 'Part' : 'Computed',
      event: stretch && stretch.startsOn === day && day !== input.view.from ? 'Rate or par change' : null,
    };
  });
  return {
    rows,
    totals: { coupon: sum(rows.map((item) => item.coupon)), pik: sum(rows.map((item) => item.pik)), accretion: sum(rows.map((item) => item.accretion)), days: rows.length, receivable },
  };
}

function fmt(value: number): string {
  const text = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return value < 0 ? `(${text})` : text;
}
