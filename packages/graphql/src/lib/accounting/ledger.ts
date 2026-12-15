/**
 * The ledger engine: one book's events, read by one basis's policies, become
 * lots, reliefs and journal entries. Every basis runs the same events through
 * this function; only the policies and posting rules differ. Pure and
 * deterministic: the same inputs give the same output.
 */

import type { MarketData } from '../cashflow-engine';
import { normalCurrency } from '../cashflow-engine';
import { accrue, couponOn, ENGINE_PIK_PREFIX, enginePikEventId, nonAccrualStarts, onNonAccrual, type PikCapitalization, type PositionAccrualTerms } from './accruals';
import { amortizationMethod, amortizationRecast, Amortizer } from './amortization';
import { accruedInterestAt, settleAfter } from './bond-trades';
import { interestTrueUps, type InterestTrueUp, type SettlementKind } from './true-up';
import { accrueBorrowings, borrowingSweeps, type BorrowingDay, type BorrowingMove, type BorrowingSegment, type BorrowingSweep, type BorrowingTerms } from './borrowings';
import { commitmentSegments, CommitmentTracker, type FeeDay, type PositionCommitment } from './commitments';
import { FxRates, translateLedger } from './fx';
import { addCost, addFace, daysHeld, relieve, reliefMethod, removeFace, returnCapital, takeCost, type ReliefMethod } from './lots';
import { allocate, cents, money } from './money';
import { nextDay } from './days';
import { POLICY_KEYS, policyValue } from './policies';
import { AccountResolver, postAmounts, postManual, rulesFor } from './posting';
import type {
  Account, AccountMapRow, AccountingEvent, AccrualSegment, AmortizationSegment, Basis, CommitmentSegment, EventEffect, EventType, FaceMove, JournalEntry, JournalLine,
  Carry, LedgerFlag, Lot, LotRelief, PolicyRow, PostingRule,
} from './types';

const shown = (value: number) => money(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The event types a day's accrual posts by: their posting rules say which accounts. */
export const ACCRUAL_EVENT_TYPES = {
  cash: 'INTEREST_ACCRUAL', pik: 'PIK_ACCRUAL', amortization: 'AMORTIZATION', fee: 'COMMITMENT_FEE_ACCRUAL',
  borrowingInterest: 'BORROWING_INTEREST_ACCRUAL', borrowingFee: 'BORROWING_FEE_ACCRUAL',
} as const;

/**
 * Preferred equity that accrues by a contract: what its contract accrues each day is a dividend, cash or
 * paid in kind, and posts by these types' rules in place of the interest types'. A basis with no rules
 * for them posts by the interest types, so nothing goes unposted.
 */
export const PREFERRED_ACCRUAL_EVENT_TYPES = { cash: 'PREFERRED_DIVIDEND_ACCRUAL', pik: 'PREFERRED_PIK_ACCRUAL' } as const;

/**
 * The event types whose posting rules move accrued interest with a carry: out of the receivable on the
 * carry out, into it on the carry in. Only a basis that accrues posts them.
 */
export const CARRY_EVENT_TYPES = { interestOut: 'TRANSFER_INTEREST_OUT', interestIn: 'TRANSFER_INTEREST_IN' } as const;

/**
 * Interest owed and not received, settled without cash (the Write off interest workflow): written off
 * against the receivable, or held against it in a reserve and released. They post only on a basis that
 * accrues: a cash basis has no receivable, so they post nothing there and are not flagged.
 */
export const SHORTFALL_EVENT_TYPES = { writeOff: 'INTEREST_WRITE_OFF', reserve: 'INTEREST_RESERVE', release: 'INTEREST_RESERVE_RELEASE' } as const;

/**
 * A dividend declared and never paid, or escrow that will not be released, written off against its
 * receivable. Like a shortfall they post only on a basis that accrues: a cash basis holds no receivable.
 */
export const RECEIVABLE_WRITE_OFF_EVENT_TYPES = { dividend: 'DIVIDEND_WRITE_OFF', escrow: 'ESCROW_WRITE_OFF' } as const;
const ACCRUED_ONLY_TYPES: ReadonlySet<string> = new Set([...Object.values(SHORTFALL_EVENT_TYPES), ...Object.values(RECEIVABLE_WRITE_OFF_EVENT_TYPES)]);

/** Amount keys of an income event that settles what was declared (a DECLARED event) before it takes new income. */
export const SETTLED_KEY = 'RECEIVABLE_SETTLED';
export const UNDECLARED_KEY = 'INCOME_UNDECLARED';
/** The amount key a sale's rules take proceeds held in escrow by; a basis without it takes them when they come in. */
export const DEFERRED_PROCEEDS_KEY = 'DEFERRED_PROCEEDS';

/**
 * Non-accrual, by the engine on a basis that accrues: the day a position goes on it, the interest and PIK
 * receivable it carries are reversed out of income (reversal); while it is on, interest received is income
 * when it comes in (cashIncome), with nothing accrued for it to settle.
 */
export const NON_ACCRUAL_EVENT_TYPES = { reversal: 'NON_ACCRUAL_REVERSAL', pikReversal: 'NON_ACCRUAL_PIK_REVERSAL', cashIncome: 'INTEREST_ON_NON_ACCRUAL' } as const;

/** Equity whose contract or terms give it a rate: preferred equity that accrues a dividend. */
export function preferredAccrues(terms: PositionAccrualTerms | null | undefined): boolean {
  return Boolean(terms?.equity) && Boolean(terms?.rateTerms.length || terms?.otherTerms?.length);
}

/** The role a borrowing's balance is kept under: what a BORROWING event's rules post there moves the balance interest accrues on. */
export const BORROWINGS_ROLE = 'BORROWINGS';

export interface LedgerInput {
  basis: Basis;
  bookId: string;
  events: readonly AccountingEvent[];
  eventTypes: readonly EventType[];
  policies: readonly PolicyRow[];
  rules: readonly PostingRule[];
  accountMap: readonly AccountMapRow[];
  accounts: readonly Account[];
  /** Accrue from `from` through `through` on these terms. A cash basis accrues nothing. */
  accrual?: {
    from: string; through: string; terms: ReadonlyMap<string, PositionAccrualTerms>; market: MarketData;
    /** The credit facilities the book borrows on, by facility id: their terms. */
    borrowings?: ReadonlyMap<string, BorrowingTerms>;
  } | null;
  /** The positions pledged to each facility the book borrows on, for the waterfall's sweep. */
  pledged?: ReadonlyMap<string, readonly string[]>;
  /** Each position's commitment: the undrawn at the opening, whether it revolves, and its unfunded fee terms. */
  commitments?: ReadonlyMap<string, PositionCommitment>;
  /** Positions that hold equity, when no accrual terms say so: their lots are shares and do not amortize. */
  equity?: ReadonlySet<string>;
  /** The currency the books are kept in; USD when none is given. */
  bookCurrency?: string;
  /** Each position's own currency, for what gives none (accruals, marks, the engine's PIK). The book's when absent. */
  currencies?: ReadonlyMap<string, string>;
  /** Rates for what is in another currency; none means nothing foreign can be translated (it is flagged). */
  fx?: FxRates | null;
  /** What carry outs in other books took out of their lots on this basis, by out event id, for this book's carry ins. */
  carries?: ReadonlyMap<string, readonly Carry[]>;
  /**
   * From this day a position cash flow's cash waits for the bank: what its rules post to Cash posts to Cash
   * awaiting bank, and an approved cash rec pair (CASH_SETTLED) moves it. None: cash posts on the cash flow.
   */
  cashWaitsForBankFrom?: string | null;
}

/** The role a cash flow's cash posts to, and the one it waits in for the bank (docs/CASH_POSTING.md). */
export const CASH_ROLE = 'CASH';
export const CASH_AWAITING_BANK_ROLE = 'CASH_AWAITING_BANK';
/** The source kind a position cash flow's event carries, and an approved cash rec pair's. */
export const CASH_FLOW_SOURCE = 'POSITION_CASHFLOW';
export const CASH_MATCH_SOURCE = 'CASH_MATCH';

/** A cash flow on or after the day cash waits for the bank posts its cash to Cash awaiting bank. */
export function waitsForBank(event: AccountingEvent, from: string | null | undefined): boolean {
  return Boolean(from) && event.source.kind === CASH_FLOW_SOURCE && event.effectiveDate >= (from as string);
}

export interface LedgerResult {
  entries: JournalEntry[];
  lots: Lot[];
  reliefs: LotRelief[];
  faceMoves: FaceMove[];
  segments: AccrualSegment[];
  amortization: AmortizationSegment[];
  /** Each position's undrawn commitment over the books, and the unfunded fee accrued on it. */
  commitments: CommitmentSegment[];
  /** Each facility the book borrows on: what was drawn, and the interest and unused fee accrued on it. */
  borrowings: BorrowingSegment[];
  /** Principal the waterfall should have swept to each facility after its reinvestment period. */
  sweeps: BorrowingSweep[];
  /** Interest received against accrued, payment by payment, for positions with interest periods. */
  trueUps: InterestTrueUp[];
  /** What each carry out took out of each lot, for the carry ins (in this book or another) that name it. */
  carries: Carry[];
  flags: LedgerFlag[];
}

/** Same-day order: what comes in before what goes out, and the day's mark after all of it. */
const EFFECT_ORDER: Record<EventEffect, number> = {
  COMMITMENT_INCREASE: 0, BORROWING: 0, BUY: 1, INTEREST_BOUGHT: 1, UPFRONT_FEE: 2, ACCRUED: 3, PIK: 4, INCOME: 5, PAYDOWN: 6, SELL: 7, INTEREST_SOLD: 7, EXIT_FEE: 8, COMMITMENT_DECREASE: 9, MANUAL: 10, VALUE: 11,
  // The bank confirms cash after the day's cash flows have put it in Cash awaiting bank.
  CASH_SETTLED: 10.5,
  // A carry goes out after the day's other movements on the holding, and comes in straight after.
  CARRY_OUT: 7.5, CARRY_IN: 7.6,
  // Equity: a cost joins the day's purchase; a split and a declaration come before the day's cash; a
  // distribution is on the shares held before the day's sale; a write-off goes out with the sales.
  COST_ADJUSTMENT: 2.5, SPLIT: 4.5, REVERSE_SPLIT: 4.5, DECLARED: 4.8, RETURN_OF_CAPITAL: 5.5, WRITE_OFF: 7,
};

/** The role a basis defers an up-front fee under: what its rules post there goes into the lots' cost. */
export const DEFERRED_FEE_ROLE = 'DEFERRED_FEE_INCOME';
const COST_ROLE = 'INVESTMENT_COST';

/** The date a basis recognizes an event on. A cash basis is always the cash date. */
export function recognitionDate(event: AccountingEvent, basis: Basis, policies: readonly PolicyRow[]): string {
  if (basis.kind === 'CASH') return event.settleDate || event.effectiveDate;
  const choice = policyValue(policies, basis.code, POLICY_KEYS.tradeRecognition, {
    bookId: event.bookId, positionId: event.positionId, date: event.effectiveDate,
  }, 'TRADE_DATE');
  return choice === 'SETTLE_DATE' ? event.settleDate || event.effectiveDate : event.effectiveDate;
}

/** How many times the ledger re-runs for the engine's PIK capitalizations to settle. Each pass settles at least one more period. */
const MAX_PIK_PASSES = 12;

/** The source kind of a PIK capitalization the engine books because none is on file. */
export const ENGINE_PIK_SOURCE = 'ENGINE_PIK';

const sameCapitalizations = (a: readonly PikCapitalization[], b: readonly PikCapitalization[]) =>
  a.length === b.length && a.every((item, index) => item.positionId === b[index].positionId && item.date === b[index].date && cents(item.amount) === cents(b[index].amount));

/**
 * The ledger for one book on one basis. PIK accrued in an interest period is capitalized at its end:
 * where no capitalization is booked, the engine books one as a PIK event of its own and runs again,
 * because the added face changes what the later periods accrue. It stops when what the accrual needs
 * is what was booked.
 */
export function computeLedger(input: LedgerInput): LedgerResult {
  let engine: PikCapitalization[] = [];
  const pikType = input.eventTypes.find((type) => type.effect === 'PIK') || null;
  for (let pass = 1; ; pass += 1) {
    const { result, capitalizations } = ledgerPass(input, engine, pikType);
    if (!pikType || sameCapitalizations(capitalizations, engine)) return result;
    if (pass >= MAX_PIK_PASSES) {
      result.flags.push({ eventId: null, positionId: null, kind: 'PIK_NOT_SETTLED', message: `PIK capitalized by the engine did not settle after ${MAX_PIK_PASSES} runs; the last run's figures are kept.` });
      return result;
    }
    engine = capitalizations;
  }
}

function ledgerPass(input: LedgerInput, engine: readonly PikCapitalization[], pikType: EventType | null): { result: LedgerResult; capitalizations: PikCapitalization[] } {
  const { basis, bookId } = input;
  const types = new Map(input.eventTypes.map((type) => [type.code, type]));
  const resolver = new AccountResolver(input.accountMap, input.accounts);
  const flags: LedgerFlag[] = [];
  const entries: JournalEntry[] = [];
  const lots: Lot[] = [];
  const reliefs: LotRelief[] = [];
  const faceMoves: FaceMove[] = [];
  const commitments = input.commitments || new Map<string, PositionCommitment>();
  const committed = new CommitmentTracker(commitments);
  // Unrealized appreciation held on each position, on a basis that marks.
  const unrealized = new Map<string, number>();
  const bookCurrency = normalCurrency(input.bookCurrency) || 'USD';
  const currencyOfPosition = (positionId: string) => normalCurrency(input.currencies?.get(positionId)) || bookCurrency;
  const currencyOf = (event: AccountingEvent) => normalCurrency(event.currency) || currencyOfPosition(event.positionId);
  const lotsOf = (positionId: string) => lots.filter((lot) => lot.positionId === positionId);
  /** A position's lots in a currency; all of them when none is in it (a position in one currency). */
  const lotsIn = (positionId: string, currency: string) => {
    const held = lotsOf(positionId);
    const own = held.filter((lot) => (lot.currency || bookCurrency) === currency);
    return own.length || !held.length ? own : held;
  };
  // Up-front fees deferred with no lot to take them yet, by position and currency.
  const deferred = new Map<string, { amount: number; eventIds: string[] }>();
  // Costs capitalized with no lot to take them yet, by position and currency: the next lot opened takes them.
  const pendingCost = new Map<string, { amount: number; eventIds: string[] }>();
  // Income declared and not yet received, by position and the role it was declared into.
  const declared = new Map<string, number>();
  const isEquity = (positionId: string) => Boolean(input.accrual?.terms.get(positionId)?.equity || input.equity?.has(positionId));
  // What is drawn on each facility the book borrows on, as its BORROWING events move it, and principal collected.
  const borrowMoves: BorrowingMove[] = [];
  const collections: Array<{ positionId: string; date: string; amount: number }> = [];
  // Interest received: what an income event takes off the receivable the cash accrual posts to. Default interest on overdue amounts stops on it.
  const interestRole = rulesFor(input.rules, ACCRUAL_EVENT_TYPES.cash, basis.code).find((rule) => rule.side === 'DEBIT')?.role || null;
  // Accrued interest bought (negative) and sold count here too, for the coupon period they fall in (within).
  const receipts: Array<{ positionId: string; date: string; amount: number; within?: boolean }> = [];
  // Interest owed settled without cash: written off, or reversed on going on non-accrual.
  const settlements: Array<{ positionId: string; date: string; amount: number; kind: SettlementKind }> = [];
  // Exit fees a same-day sale or paydown took into its proceeds: they post nothing themselves.
  const exitFeesTaken = new Set<string>();
  // What each carry out in this book took out of its lots, and how much of each a carry in has taken.
  const carries: Carry[] = [];
  const carriedShare = new Map<string, number>();
  const accrues = basis.kind !== 'CASH';
  // Discount and premium amortize on a basis that accrues, by its policy, to each position's maturity.
  const terms = input.accrual?.terms;
  const market = input.accrual?.market || { curves: [], flat: null };
  const amortizer = accrues && input.accrual
    ? new Amortizer({
      from: input.accrual.from,
      couponOn: (positionId, date, currency) => couponOn(terms?.get(positionId), market, date, currency),
      maturityOf: (positionId) => terms?.get(positionId)?.maturity ?? null,
      exitFeeOf: (positionId) => terms?.get(positionId)?.exitFeeRate || 0,
      methodOf: (positionId, date) => amortizationMethod(policyValue(input.policies, basis.code, POLICY_KEYS.amortization, { bookId, positionId, securityId: terms?.get(positionId)?.securityId ?? null, date }, isEquity(positionId) ? 'NONE' : 'EFFECTIVE_INTEREST'), 'EFFECTIVE_INTEREST'),
      recastOf: (positionId, date) => amortizationRecast(policyValue(input.policies, basis.code, POLICY_KEYS.amortizationRecast, { bookId, positionId, securityId: terms?.get(positionId)?.securityId ?? null, date }, 'PROSPECTIVE')),
      nonAccrual: {
        on: (positionId, date) => onNonAccrual(terms?.get(positionId), date),
        cuts: (positionId, from, to) => (terms?.get(positionId)?.nonAccrualPeriods || []).flatMap((period) => [period.from, period.to]).filter((day): day is string => Boolean(day) && day! > from && day! < to),
      },
    })
    : null;

  // The engine's own capitalizations, as PIK events on the period's end.
  const engineEvents: AccountingEvent[] = pikType ? engine.map((item) => ({
    id: enginePikEventId(item.positionId, item.date), typeCode: pikType.code, bookId, positionId: item.positionId,
    effectiveDate: item.date, settleDate: item.date, amount: item.amount, face: item.amount, currency: '',
    source: { kind: ENGINE_PIK_SOURCE, id: null, label: `PIK for ${item.periodStart} to ${item.periodEnd}, capitalized by the engine` },
  })) : [];
  // A bond trade with no settle date of its own settles the security's settlement cycle after the trade date.
  const withSettle = (event: AccountingEvent): AccountingEvent => {
    const held = terms?.get(event.positionId);
    if (!types.get(event.typeCode)?.accruedInterest || event.settleGiven || !held?.coupons || !held.settlementDays) return event;
    return { ...event, settleDate: settleAfter(event.effectiveDate, held.settlementDays) };
  };
  const dated = [...input.events, ...engineEvents]
    .filter((event) => event.bookId === bookId)
    .map(withSettle)
    .map((event) => (waitsForBank(event, input.cashWaitsForBankFrom) ? { ...event, roleSwap: { ...event.roleSwap, [CASH_ROLE]: CASH_AWAITING_BANK_ROLE } } : event))
    .map((event) => ({ event, date: recognitionDate(event, basis, input.policies), type: types.get(event.typeCode) }));

  for (const item of dated) {
    if (!item.type) flags.push({ eventId: item.event.id, positionId: item.event.positionId, kind: 'UNKNOWN_TYPE', message: `${item.event.typeCode} is not a known event type.` });
  }

  const known = dated
    .filter((item): item is typeof item & { type: EventType } => !!item.type)
    .sort((a, b) => a.date.localeCompare(b.date)
      || EFFECT_ORDER[a.type.effect] - EFFECT_ORDER[b.type.effect]
      || a.event.id.localeCompare(b.event.id));

  const boughtType = input.eventTypes.find((type) => type.effect === 'INTEREST_BOUGHT') || null;
  const soldType = input.eventTypes.find((type) => type.effect === 'INTEREST_SOLD') || null;
  // Accrued interest bought or sold on file as its own cash flow, taken by the trade it belongs to.
  const interestTaken = new Set<string>();
  /** The day a face move accrues from: the settle date, when the trade settles after the day it is booked. */
  const settleOf = (event: AccountingEvent) => event.settleDate || event.effectiveDate;
  /**
   * The accrued interest a bond trade bought or sold: its own cash flow on file (which posts itself), else
   * the amount on the trade, else the engine's, accrued from the last coupon to the settle date on the
   * face traded. Returns the lines to add to the trade's entry.
   */
  const tradedInterest = (event: AccountingEvent, date: string, side: 'BOUGHT' | 'SOLD', face: number, currency: string, label: string): JournalEntry['lines'] => {
    const effect: EventEffect = side === 'BOUGHT' ? 'INTEREST_BOUGHT' : 'INTEREST_SOLD';
    const settle = settleOf(event);
    const what = side === 'BOUGHT' ? 'bought' : 'sold';
    const worked = accruedInterestAt(terms?.get(event.positionId), market, face, settle, currency);
    const separate = known.filter((other) => other.type.effect === effect && other.event.positionId === event.positionId && !interestTaken.has(other.event.id)
      && currencyOf(other.event) === currency && (other.date === date || settleOf(other.event) === settle));
    for (const other of separate) interestTaken.add(other.event.id);
    const stated = event.accruedInterest != null && Number.isFinite(event.accruedInterest) ? money(Math.abs(event.accruedInterest)) : null;
    const given = separate.length ? money(separate.reduce((sum, other) => sum + other.event.amount, 0)) : stated;
    if (given != null && worked && Math.abs(given - worked.amount) >= 0.01) {
      flags.push({ eventId: event.id, positionId: event.positionId, kind: 'ACCRUED_INTEREST_DIFFERS', message: `Accrued interest ${what} with the ${label.toLowerCase()} traded on ${event.effectiveDate} is ${shown(given)}; ${shown(worked.amount)} accrued on the face ${what} from the coupon on ${worked.from} to the settle date ${settle}, so ${shown(Math.abs(money(given - worked.amount)))} stays in interest receivable.` });
    }
    if (separate.length) return [];
    let amount = given;
    if (amount == null) {
      if (!worked || cents(worked.amount) <= 0) return [];
      amount = worked.amount;
      flags.push({ eventId: event.id, positionId: event.positionId, kind: 'ACCRUED_INTEREST_BY_ENGINE', message: `No accrued interest is on file for the ${label.toLowerCase()} traded on ${event.effectiveDate}; the engine took ${shown(amount)} ${what}, accrued on ${shown(face)} face from the coupon on ${worked.from} to the settle date ${settle}.` });
    }
    if (!cents(amount)) return [];
    const interestType = side === 'BOUGHT' ? boughtType : soldType;
    const interestRules = interestType ? rulesFor(input.rules, interestType.code, basis.code) : [];
    if (!interestType || !interestRules.length) {
      flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_POSTING_RULE', message: `No posting rule books accrued interest ${what} on ${basis.label}; ${shown(amount)} with the ${label.toLowerCase()} on ${date} is not booked.` });
      return [];
    }
    const posted = postAmounts({ ...event, id: `${event.id}:interest`, typeCode: interestType.code, amount }, { AMOUNT: amount }, interestRules, resolver, basis.code);
    flags.push(...posted.flags);
    if (accrues) receipts.push({ positionId: event.positionId, date: settle, amount: side === 'BOUGHT' ? -amount : amount, within: true });
    return posted.lines;
  };

  /**
   * Accrued interest that moves with a carry, as stated on it: out of the receivable on the carry out, into
   * it on the carry in. Only a basis that accrues has a receivable to move.
   */
  const carriedInterest = (event: AccountingEvent, side: 'OUT' | 'IN'): JournalEntry['lines'] => {
    const amount = event.accruedInterest != null && Number.isFinite(event.accruedInterest) ? money(Math.abs(event.accruedInterest)) : 0;
    if (!accrues || !cents(amount)) return [];
    const code = side === 'OUT' ? CARRY_EVENT_TYPES.interestOut : CARRY_EVENT_TYPES.interestIn;
    const interestRules = rulesFor(input.rules, code, basis.code);
    if (!interestRules.length) {
      flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_POSTING_RULE', message: `No posting rule moves accrued interest with a carry on ${basis.label} (${code}); ${shown(amount)} was not moved.` });
      return [];
    }
    const posted = postAmounts({ ...event, id: `${event.id}:interest`, typeCode: code, amount }, { AMOUNT: amount }, interestRules, resolver, basis.code);
    flags.push(...posted.flags);
    if (posted.lines.length) receipts.push({ positionId: event.positionId, date: settleOf(event), amount: side === 'OUT' ? amount : -amount, within: true });
    return posted.lines;
  };

  for (const { event, date, type } of known) {
    const at = { bookId, positionId: event.positionId, date };
    const currency = currencyOf(event);
    // The position's lots carry their amortization up to the day into whatever happens on it.
    amortizer?.to(lotsOf(event.positionId), date);
    const rules = rulesFor(input.rules, event.typeCode, basis.code);
    const entry = (lines: JournalEntry['lines'], description: string, kind: JournalEntry['kind'] = 'ENGINE') => {
      if (lines.length) entries.push({ key: event.id, bookId, basis: basis.code, accountingDate: date, adjustsDate: null, kind, eventId: event.id, description, lines: lines.map((line) => ({ ...line, currency })) });
    };
    /** Lines moving an up-front fee from deferred into the lots' cost, and the lots' cost taken off. */
    const feeToCost = (amount: number, held: Lot[], eventId: string): JournalEntry['lines'] => {
      const deferredAccount = resolver.account(DEFERRED_FEE_ROLE, basis.code, bookId);
      const costAccount = resolver.account(COST_ROLE, basis.code, bookId);
      if (!deferredAccount || !costAccount) {
        flags.push({ eventId, positionId: event.positionId, kind: 'NO_ACCOUNT', message: `No account is mapped for ${!deferredAccount ? DEFERRED_FEE_ROLE : COST_ROLE} on ${basis.code}; the up-front fee stays deferred.` });
        return [];
      }
      const taken = takeCost(held, amount);
      for (const part of taken) faceMoves.push({ lotId: part.lotId, positionId: event.positionId, eventId, date, face: 0, cost: money(-part.cost), cause: 'FEE', currency });
      const total = money(taken.reduce((sum, part) => sum + part.cost, 0));
      if (!cents(total)) return [];
      return [
        { account: deferredAccount.code, role: DEFERRED_FEE_ROLE, amount: total, positionId: event.positionId, lotId: null, cause: 'FEE_TO_COST' },
        { account: costAccount.code, role: COST_ROLE, amount: -total, positionId: event.positionId, lotId: null, cause: 'FEE_TO_COST' },
      ];
    };
    const faceOf = () => {
      if (event.face != null && event.face > 0) return event.face;
      flags.push({ eventId: event.id, positionId: event.positionId, kind: 'FACE_ASSUMED_PAR', message: isEquity(event.positionId)
        ? `${type.label} on ${date} gives no number of shares; ${shown(event.amount)} was taken, one share for each unit of cost. Put the shares on the cash flow.`
        : `${type.label} on ${date} gives no face; taken at par (${shown(event.amount)}).` });
      return event.amount;
    };
    const noRules = () => {
      if (!rules.length) flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_POSTING_RULE', message: `No posting rule for ${type.label} on ${basis.label}.` });
    };

    switch (type.effect) {
      case 'BUY': {
        const face = faceOf();
        const lot: Lot = { id: event.id, positionId: event.positionId, currency, openedBy: event.id, tradeDate: date, originalFace: money(face), originalCost: money(event.amount), face: money(face), cost: money(event.amount), amortized: 0 };
        lots.push(lot);
        faceMoves.push({ lotId: event.id, positionId: event.positionId, eventId: event.id, date, face: money(face), cost: money(event.amount), cause: event.source.kind === 'OPENING_BALANCE' ? 'OPENING' : 'PURCHASE', currency, ...(settleOf(event) > date ? { accrualDate: settleOf(event) } : {}) });
        // An up-front fee received before the loan funded goes into the first lot's cost.
        const pending = deferred.get(`${event.positionId}|${currency}`);
        const transfer = pending ? feeToCost(pending.amount, [lot], event.id) : [];
        if (pending && transfer.length) deferred.delete(`${event.positionId}|${currency}`);
        // A cost capitalized before the first close goes into this lot: it is already in the cost account.
        const waiting = pendingCost.get(`${event.positionId}|${currency}`);
        if (waiting) {
          for (const part of addCost([lot], waiting.amount)) faceMoves.push({ lotId: part.lotId, positionId: event.positionId, eventId: waiting.eventIds[0] || event.id, date, face: 0, cost: part.cost, cause: 'COST', currency });
          pendingCost.delete(`${event.positionId}|${currency}`);
        }
        amortizer?.open(lot);
        // A draw (a purchase, a funding, interest paid by a draw) takes the undrawn down first.
        committed.add(event, date, face, event.source.kind === 'OPENING_BALANCE' ? 'OPENING' : 'BUY');
        noRules();
        const posted = postAmounts(event, { COST: event.amount }, rules, resolver, basis.code, event.id);
        flags.push(...posted.flags);
        const interest = type.accruedInterest ? tradedInterest(event, date, 'BOUGHT', face, currency, type.label) : [];
        const with_ = [transfer.length ? 'the up-front fee taken into cost' : '', interest.length ? 'accrued interest bought' : ''].filter(Boolean).join(' and ');
        entry([...posted.lines, ...transfer, ...interest], with_ ? `${type.label}, with ${with_}` : `${type.label}`);
        break;
      }
      case 'UPFRONT_FEE': {
        noRules();
        const posted = postAmounts(event, { INCOME: event.amount }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        // What the basis defers goes into the cost of the lots held now, or the next lot opened.
        const deferredNow = money(-posted.lines.filter((line) => line.role === DEFERRED_FEE_ROLE).reduce((sum, line) => sum + line.amount, 0));
        let transfer: JournalEntry['lines'] = [];
        if (cents(deferredNow) > 0 && posted.lines.length) {
          const held = lotsIn(event.positionId, currency).filter((lot) => lot.face > 0);
          if (held.length) {
            amortizer?.to(held, date);
            transfer = feeToCost(deferredNow, held, event.id);
          } else {
            const key = `${event.positionId}|${currency}`;
            const pending = deferred.get(key) || { amount: 0, eventIds: [] };
            deferred.set(key, { amount: money(pending.amount + deferredNow), eventIds: [...pending.eventIds, event.id] });
          }
        }
        entry([...posted.lines, ...transfer], transfer.length ? `${type.label}, taken into cost` : `${type.label}`);
        break;
      }
      case 'EXIT_FEE': {
        // Taken into a same-day sale or paydown's proceeds where the lots accreted it (an exit fee rate on
        // file, on a basis that amortizes); otherwise its own rules post it.
        if (exitFeesTaken.has(event.id)) break;
        noRules();
        const posted = postAmounts(event, { INCOME: event.amount }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        entry(posted.lines, `${type.label}`);
        break;
      }
      case 'SELL':
      case 'WRITE_OFF':
      case 'PAYDOWN': {
        const held = lotsIn(event.positionId, currency);
        const faceBefore = held.reduce((sum, lot) => sum + lot.face, 0);
        const writeOff = type.effect === 'WRITE_OFF';
        // A write-off that names no shares takes all that are held.
        const face = type.effect === 'PAYDOWN' ? (event.face != null && event.face > 0 ? event.face : event.amount)
          : writeOff ? (event.face != null && event.face > 0 ? event.face : money(faceBefore))
            : faceOf();
        const key = type.effect === 'PAYDOWN' ? POLICY_KEYS.paydownRelief : POLICY_KEYS.lotRelief;
        const fallback: ReliefMethod = type.effect === 'PAYDOWN' ? 'PRO_RATA' : 'FIFO';
        const method = reliefMethod(policyValue(input.policies, basis.code, key, at, fallback), fallback);
        const moveCause = type.effect === 'PAYDOWN' ? 'PAYDOWN' as const : writeOff ? 'WRITE_OFF' as const : 'SALE' as const;
        // An exit fee paid with the repayment is part of what the lots are relieved for, on a basis that accreted it.
        const exitFees = amortizer && (terms?.get(event.positionId)?.exitFeeRate || 0) > 0
          ? known.filter((other) => other.type.effect === 'EXIT_FEE' && other.event.positionId === event.positionId && other.date === date
            && currencyOf(other.event) === currency && !exitFeesTaken.has(other.event.id))
          : [];
        for (const other of exitFees) exitFeesTaken.add(other.event.id);
        const exitFee = money(exitFees.reduce((sum, other) => sum + other.event.amount, 0));
        if (!held.some((lot) => lot.face > 0)) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_LOTS', message: `${type.label} on ${date} found no open lots; the whole amount is a gain until the purchase is booked.` });
        }
        const { relieved, short } = relieve(held, face, method, event.lotIds || [], { date, price: face > 0 ? event.amount / face : null });
        if (short > 0 && held.some((lot) => lot.originalFace > 0)) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'OVER_RELIEVED', message: `${type.label} on ${date} takes out ${shown(short)} more face than the lots hold.` });
        }
        const costRelieved = money(relieved.reduce((acc, part) => acc + part.cost, 0));
        const amortizationRelieved = money(relieved.reduce((acc, part) => acc + part.amortized, 0));
        const cash = money(event.amount + exitFee);
        // Proceeds held in escrow are part of the sale on a basis whose rules book them as a receivable.
        const escrow = type.effect !== 'PAYDOWN' && event.deferredProceeds != null && event.deferredProceeds > 0 && rules.some((rule) => rule.amountKey === DEFERRED_PROCEEDS_KEY)
          ? money(event.deferredProceeds) : 0;
        const proceeds = money(cash + escrow);
        if (type.effect === 'PAYDOWN') collections.push({ positionId: event.positionId, date, amount: event.amount });
        const shares = allocate(proceeds, relieved.map((part) => part.face));
        relieved.forEach((part, index) => {
          const lot = held.find((item) => item.id === part.lotId);
          reliefs.push({
            lotId: part.lotId, positionId: event.positionId, eventId: event.id, date, face: part.face, cost: part.cost, amortization: part.amortized,
            proceeds: shares[index], gain: money(shares[index] - part.cost - part.amortized), method, holdingDays: lot ? daysHeld(lot.tradeDate, date) : 0,
          });
          faceMoves.push({ lotId: part.lotId, positionId: event.positionId, eventId: event.id, date, face: money(-part.face), cost: money(-part.cost), cause: moveCause, currency, ...(type.effect === 'SELL' && settleOf(event) > date ? { accrualDate: settleOf(event) } : {}) });
        });
        // The unrealized on what was relieved is reversed: the gain is now realized.
        const faceOut = relieved.reduce((sum, part) => sum + part.face, 0);
        const held0 = unrealized.get(event.positionId) || 0;
        const reversal = faceBefore > 0 ? money(held0 * Math.min(1, faceOut / faceBefore)) : 0;
        committed.remove(event, date, faceOut, type.effect === 'PAYDOWN' ? 'PAYDOWN' : 'SELL');
        if (reversal) unrealized.set(event.positionId, money(held0 - reversal));
        noRules();
        const posted = postAmounts(event, {
          PROCEEDS: cash, [DEFERRED_PROCEEDS_KEY]: escrow, COST_RELIEVED: costRelieved, AMORTIZATION_RELIEVED: amortizationRelieved,
          GAIN: money(proceeds - costRelieved - amortizationRelieved), UNREALIZED_REVERSAL: reversal,
        }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        // What the sale left in escrow is owed until it is released or written off.
        const escrowRole = rules.find((rule) => rule.amountKey === DEFERRED_PROCEEDS_KEY)?.role;
        if (escrow && escrowRole && posted.lines.length) declared.set(`${event.positionId}|${escrowRole}`, money((declared.get(`${event.positionId}|${escrowRole}`) || 0) + escrow));
        const interest = type.effect === 'SELL' && type.accruedInterest ? tradedInterest(event, date, 'SOLD', faceOut, currency, type.label) : [];
        const said = [exitFee ? `an exit fee of ${shown(exitFee)}` : '', escrow ? `${shown(escrow)} held in escrow` : '', interest.length ? 'accrued interest sold' : ''].filter(Boolean).join(' and ');
        entry([...posted.lines, ...interest], said ? `${type.label}, with ${said}` : `${type.label}`);
        break;
      }
      case 'INTEREST_BOUGHT':
      case 'INTEREST_SOLD': {
        // Accrued interest on its own cash flow: a receivable bought or sold, for the coupon period its settle date is in.
        noRules();
        const posted = postAmounts(event, { AMOUNT: event.amount }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        if (accrues && posted.lines.length) receipts.push({ positionId: event.positionId, date: settleOf(event), amount: type.effect === 'INTEREST_BOUGHT' ? -event.amount : event.amount, within: true });
        entry(posted.lines, `${type.label}`);
        break;
      }
      case 'PIK': {
        const posted = postAmounts(event, { INCOME: event.amount }, rules, resolver, basis.code);
        // Whatever the basis's PIK rules put into investment cost, the lots take as cost too, so a later
        // sale relieves it. A basis that posts no PIK (Cash) adds face only.
        const capitalized = money(posted.lines.filter((line) => line.role === 'INVESTMENT_COST').reduce((sum, line) => sum + line.amount, 0));
        const added = addFace(lotsIn(event.positionId, currency), event.face != null && event.face > 0 ? event.face : event.amount, Math.max(0, capitalized));
        for (const part of added) faceMoves.push({ lotId: part.lotId, positionId: event.positionId, eventId: event.id, date, face: part.face, cost: part.cost, cause: 'PIK', currency });
        committed.add(event, date, added.reduce((sum, part) => sum + part.face, 0), 'PIK');
        flags.push(...posted.flags);
        entry(posted.lines, event.id.startsWith(ENGINE_PIK_PREFIX) ? `${type.label} by the engine (none on file)` : `${type.label}`);
        break;
      }
      case 'INCOME': {
        // A write-off or reserve settles the receivable; a cash basis has none, so it posts nothing there.
        if (!accrues && ACCRUED_ONLY_TYPES.has(type.code)) break;
        // On non-accrual nothing is accrued for interest received to settle: it is income when it comes in,
        // by the rules of the engine's own type in place of the type's own.
        let used = rules;
        let label = type.label;
        const settlesReceivable = Boolean(interestRole) && rules.some((rule) => rule.side === 'CREDIT' && rule.role === interestRole) && rules.some((rule) => rule.side === 'DEBIT' && rule.role === 'CASH');
        if (accrues && settlesReceivable && onNonAccrual(terms?.get(event.positionId), date)) {
          const asIncome = rulesFor(input.rules, NON_ACCRUAL_EVENT_TYPES.cashIncome, basis.code);
          if (asIncome.length) {
            used = asIncome;
            label = `${type.label}, taken as income (on non-accrual)`;
          } else {
            flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_POSTING_RULE', message: `No posting rule takes interest received on non-accrual as income on ${basis.label} (${NON_ACCRUAL_EVENT_TYPES.cashIncome}); ${shown(event.amount)} on ${date} settles the receivable instead.` });
          }
        }
        noRules();
        // What was declared (a dividend) is settled first; only the rest is new income.
        const settles = used.find((rule) => rule.amountKey === SETTLED_KEY && rule.side === 'CREDIT');
        const open = settles ? Math.max(0, declared.get(`${event.positionId}|${settles.role}`) || 0) : 0;
        // Preferred equity that accrues by its contract: all of a dividend settles what accrued, as interest does.
        const byContract = Boolean(settles) && accrues && preferredAccrues(terms?.get(event.positionId))
          && rulesFor(input.rules, PREFERRED_ACCRUAL_EVENT_TYPES.cash, basis.code).some((rule) => rule.side === 'DEBIT' && rule.role === settles!.role);
        const settledNow = settles ? (byContract ? money(event.amount) : money(Math.min(event.amount, open))) : 0;
        const posted = postAmounts(event, { INCOME: event.amount, [SETTLED_KEY]: settledNow, [UNDECLARED_KEY]: money(event.amount - settledNow) }, used, resolver, basis.code);
        flags.push(...posted.flags);
        if (settles && posted.lines.length && cents(settledNow) && !byContract) declared.set(`${event.positionId}|${settles.role}`, money(open - settledNow));
        if (byContract && posted.lines.length && cents(settledNow)) receipts.push({ positionId: event.positionId, date, amount: settledNow });
        const settled = interestRole ? money(-posted.lines.filter((line) => line.role === interestRole).reduce((sum, line) => sum + line.amount, 0)) : 0;
        if (settled > 0) {
          if (type.code === SHORTFALL_EVENT_TYPES.writeOff) settlements.push({ positionId: event.positionId, date, amount: settled, kind: 'WRITE_OFF' });
          else receipts.push({ positionId: event.positionId, date, amount: settled });
        }
        entry(posted.lines, label);
        break;
      }
      case 'VALUE': {
        if (!accrues) break;
        // Unrealized is fair value over amortized cost.
        const cost = money(lotsIn(event.positionId, currency).reduce((sum, lot) => sum + lot.cost + (lot.amortized || 0), 0));
        if (cents(event.amount) === 0 && cost > 0) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'MARKED_AT_ZERO', message: `${type.label} on ${date} is zero against cost of ${shown(cost)}; all of it is unrealized loss.` });
        }
        const delta = money(event.amount - cost - (unrealized.get(event.positionId) || 0));
        unrealized.set(event.positionId, money((unrealized.get(event.positionId) || 0) + delta));
        noRules();
        const posted = postAmounts(event, { UNREALIZED: delta }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        entry(posted.lines, `${type.label}`);
        break;
      }
      case 'ACCRUED': {
        if (!accrues) break;
        noRules();
        const posted = postAmounts(event, { INCOME: event.amount }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        entry(posted.lines, `${type.label}`);
        break;
      }
      case 'DECLARED': {
        // Income declared and not yet paid. A cash basis takes it when the cash comes in.
        if (!accrues) break;
        noRules();
        const posted = postAmounts(event, { INCOME: event.amount }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        for (const line of posted.lines) {
          if (line.amount > 0) declared.set(`${event.positionId}|${line.role}`, money((declared.get(`${event.positionId}|${line.role}`) || 0) + line.amount));
        }
        entry(posted.lines, `${type.label}`);
        break;
      }
      case 'COST_ADJUSTMENT': {
        // A cost with no shares. What the basis's rules put into investment cost, the lots take as cost too;
        // a basis that expenses it leaves the lots alone.
        noRules();
        const posted = postAmounts(event, { COST: event.amount }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        const capitalized = money(posted.lines.filter((line) => line.role === COST_ROLE).reduce((sum, line) => sum + line.amount, 0));
        if (cents(capitalized) > 0) {
          const held = lotsIn(event.positionId, currency).filter((lot) => lot.face > 0);
          if (held.length) {
            for (const part of addCost(held, capitalized)) faceMoves.push({ lotId: part.lotId, positionId: event.positionId, eventId: event.id, date, face: 0, cost: part.cost, cause: 'COST', currency });
          } else {
            const key = `${event.positionId}|${currency}`;
            const waiting = pendingCost.get(key) || { amount: 0, eventIds: [] };
            pendingCost.set(key, { amount: money(waiting.amount + capitalized), eventIds: [...waiting.eventIds, event.id] });
          }
        }
        entry(posted.lines, `${type.label}`);
        break;
      }
      case 'RETURN_OF_CAPITAL': {
        // Every share receives the same; each lot's part comes off its cost, and the rest of it is a gain.
        const held = lotsIn(event.positionId, currency).filter((lot) => lot.face > 0);
        if (!held.length) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_LOTS', message: `${type.label} on ${date} found no open lots; the whole amount is a gain until the purchase is booked.` });
        }
        const parts = returnCapital(held, event.amount);
        for (const part of parts) {
          const lot = held.find((item) => item.id === part.lotId);
          reliefs.push({ lotId: part.lotId, positionId: event.positionId, eventId: event.id, date, face: 0, cost: part.cost, amortization: 0, proceeds: part.proceeds, gain: part.gain, method: 'PRO_RATA', holdingDays: lot ? daysHeld(lot.tradeDate, date) : 0 });
          if (cents(part.cost)) faceMoves.push({ lotId: part.lotId, positionId: event.positionId, eventId: event.id, date, face: 0, cost: money(-part.cost), cause: 'RETURN_OF_CAPITAL', currency });
        }
        const costReturned = money(parts.reduce((sum, part) => sum + part.cost, 0));
        noRules();
        const posted = postAmounts(event, { PROCEEDS: event.amount, COST_RELIEVED: costReturned, GAIN: money(event.amount - costReturned) }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        entry(posted.lines, cents(event.amount - costReturned) > 0 && held.length ? `${type.label}, ${shown(event.amount - costReturned)} of it beyond cost` : `${type.label}`);
        break;
      }
      case 'SPLIT':
      case 'REVERSE_SPLIT': {
        // Shares change and cost does not: nothing posts.
        const shares = event.face != null && event.face > 0 ? event.face : 0;
        if (!shares) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_SHARES', message: `${type.label} on ${date} gives no number of shares, so the lots were left as they were.` });
          break;
        }
        const held = lotsIn(event.positionId, currency);
        const heldShares = money(held.reduce((sum, lot) => sum + lot.face, 0));
        if (!held.some((lot) => lot.face > 0)) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_LOTS', message: `${type.label} on ${date} found no open lots, so no shares changed.` });
          break;
        }
        if (type.effect === 'SPLIT') {
          for (const part of addFace(held, shares)) faceMoves.push({ lotId: part.lotId, positionId: event.positionId, eventId: event.id, date, face: part.face, cost: 0, cause: 'SPLIT', currency });
          break;
        }
        if (cents(shares) >= cents(heldShares)) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'OVER_RELIEVED', message: `${type.label} on ${date} takes out ${shown(shares)} shares and ${shown(heldShares)} are held; a reverse split leaves some, so the lots were left as they were.` });
          break;
        }
        for (const part of removeFace(held, shares).removed) faceMoves.push({ lotId: part.lotId, positionId: event.positionId, eventId: event.id, date, face: money(-part.face), cost: 0, cause: 'REVERSE_SPLIT', currency });
        break;
      }
      case 'COMMITMENT_INCREASE':
      case 'COMMITMENT_DECREASE': {
        // A memo balance: the commitment changes and nothing posts.
        committed.change(event, date, event.amount, type.effect === 'COMMITMENT_INCREASE');
        break;
      }
      case 'BORROWING': {
        // A facility the book borrows on: its rules post the amount, and what they post to borrowings
        // (a credit borrows, a debit repays) moves the balance interest accrues on.
        noRules();
        const posted = postAmounts(event, { AMOUNT: event.amount }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        const moved = money(-posted.lines.filter((line) => line.role === BORROWINGS_ROLE).reduce((sum, line) => sum + line.amount, 0));
        if (cents(moved)) borrowMoves.push({ facilityId: event.positionId, date, amount: moved, eventId: event.id });
        entry(posted.lines, `${type.label}`);
        break;
      }
      case 'CARRY_OUT': {
        // Out at carrying value on this basis: no gain. The lots go by the sale method (or the lots named).
        const face = faceOf();
        const method = reliefMethod(policyValue(input.policies, basis.code, POLICY_KEYS.lotRelief, at, 'FIFO'), 'FIFO');
        const held = lotsIn(event.positionId, currency);
        const faceBefore = held.reduce((sum, lot) => sum + lot.face, 0);
        if (!held.some((lot) => lot.face > 0)) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'NO_LOTS', message: `${type.label} on ${date} found no open lots, so nothing was carried.` });
        }
        const { relieved, short } = relieve(held, face, method, event.lotIds || [], null);
        if (short > 0 && held.some((lot) => lot.originalFace > 0)) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'OVER_RELIEVED', message: `${type.label} on ${date} takes out ${shown(short)} more face than the lots hold.` });
        }
        const faceOut = relieved.reduce((sum, part) => sum + part.face, 0);
        const held0 = unrealized.get(event.positionId) || 0;
        const reversal = faceBefore > 0 ? money(held0 * Math.min(1, faceOut / faceBefore)) : 0;
        if (reversal) unrealized.set(event.positionId, money(held0 - reversal));
        const unrealizedParts = relieved.length ? allocate(reversal, relieved.map((part) => part.face)) : [];
        relieved.forEach((part, index) => {
          const lot = held.find((item) => item.id === part.lotId);
          const carrying = money(part.cost + part.amortized);
          carries.push({ eventId: event.id, positionId: event.positionId, lotId: part.lotId, currency, tradeDate: lot?.tradeDate || date, face: part.face, cost: part.cost, amortized: part.amortized, unrealized: unrealizedParts[index] || 0 });
          reliefs.push({ lotId: part.lotId, positionId: event.positionId, eventId: event.id, date, face: part.face, cost: part.cost, amortization: part.amortized, proceeds: carrying, gain: 0, method, holdingDays: lot ? daysHeld(lot.tradeDate, date) : 0 });
          faceMoves.push({ lotId: part.lotId, positionId: event.positionId, eventId: event.id, date, face: money(-part.face), cost: money(-part.cost), cause: 'TRANSFER_OUT', currency });
        });
        committed.remove(event, date, faceOut, 'SELL');
        const costOut = money(relieved.reduce((sum, part) => sum + part.cost, 0));
        const amortizedOut = money(relieved.reduce((sum, part) => sum + part.amortized, 0));
        noRules();
        const posted = postAmounts(event, {
          PROCEEDS: money(costOut + amortizedOut + reversal), COST_RELIEVED: costOut, AMORTIZATION_RELIEVED: amortizedOut, UNREALIZED_REVERSAL: reversal,
        }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        const interest = carriedInterest(event, 'OUT');
        entry([...posted.lines, ...interest], interest.length ? `${type.label}, with accrued interest` : `${type.label}`);
        break;
      }
      case 'CARRY_IN': {
        const from = event.carryFrom || '';
        const source = carries.filter((item) => item.eventId === from);
        const slices = source.length ? source : [...(input.carries?.get(from) || [])];
        if (!slices.length) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'CARRY_MISSING', message: `${type.label} on ${date} names a carry out that took nothing out on ${basis.label}${from ? '' : ' (none is named)'}, so no lots were opened. Run the book it came from first, or check the transfer's dates.` });
          break;
        }
        const share = event.carryShare != null && Number.isFinite(event.carryShare) && event.carryShare > 0 ? event.carryShare : 1;
        const taken = (carriedShare.get(from) || 0) + share;
        carriedShare.set(from, taken);
        if (taken > 1.000001) {
          flags.push({ eventId: event.id, positionId: event.positionId, kind: 'CARRY_OVER_SHARED', message: `The carry ins from one carry out take ${(taken * 100).toFixed(2)}% of it; they must not take more than all of it.` });
          break;
        }
        const total = (pick: (item: Carry) => number) => money(slices.reduce((sum, item) => sum + pick(item), 0) * share);
        const weights = slices.map((item) => item.face);
        const faceIn = event.face != null && event.face > 0 ? event.face : total((item) => item.face);
        const faces = allocate(faceIn, weights);
        // Each lot keeps its own cost and amortization, scaled by the share; the rounding goes to the largest.
        const scaled = (pick: (item: Carry) => number) => {
          const parts = slices.map((item) => money(pick(item) * share));
          const rest = money(total(pick) - parts.reduce((sum, value) => sum + value, 0));
          if (rest && parts.length) {
            const largest = parts.reduce((best, value, index) => (Math.abs(value) > Math.abs(parts[best]) ? index : best), 0);
            parts[largest] = money(parts[largest] + rest);
          }
          return parts;
        };
        const costs = scaled((item) => item.cost);
        const amortized = scaled((item) => item.amortized);
        const unrealizedIn = total((item) => item.unrealized);
        // An exercise: a carry in whose rules take cash (AMOUNT) is also a purchase. What is paid goes into
        // the cost of the lots it opens, by shares, and they are held from this day, not the warrant's.
        const buys = rules.some((rule) => rule.amountKey === 'AMOUNT');
        const paid = buys ? money(event.amount) : 0;
        const paidParts = cents(paid) ? allocate(paid, faces.map((value) => Math.max(0, value))) : faces.map(() => 0);
        slices.forEach((item, index) => {
          if (faces[index] <= 0) return;
          const lot: Lot = {
            id: `${event.id}:${item.lotId}`, positionId: event.positionId, currency: item.currency || currency, openedBy: event.id, tradeDate: buys ? date : item.tradeDate,
            originalFace: faces[index], originalCost: money(costs[index] + paidParts[index]), face: faces[index], cost: money(costs[index] + paidParts[index]), amortized: amortized[index],
          };
          lots.push(lot);
          amortizer?.open(lot, date);
          faceMoves.push({ lotId: lot.id, positionId: event.positionId, eventId: event.id, date, face: faces[index], cost: lot.cost, cause: 'TRANSFER_IN', currency: lot.currency });
          committed.add(event, date, faces[index], 'BUY');
        });
        if (unrealizedIn) unrealized.set(event.positionId, money((unrealized.get(event.positionId) || 0) + unrealizedIn));
        const costIn = money(costs.reduce((sum, value) => sum + value, 0));
        const amortizedIn = money(amortized.reduce((sum, value) => sum + value, 0));
        noRules();
        const posted = postAmounts(event, {
          PROCEEDS: money(costIn + amortizedIn + unrealizedIn), COST: costIn, AMORTIZATION: amortizedIn, UNREALIZED: unrealizedIn, AMOUNT: paid,
        }, rules, resolver, basis.code);
        flags.push(...posted.flags);
        const interest = carriedInterest(event, 'IN');
        entry([...posted.lines, ...interest], interest.length ? `${type.label}, with accrued interest` : cents(paid) ? `${type.label}, for ${shown(paid)} paid` : `${type.label}`);
        break;
      }
      case 'MANUAL': {
        const posted = postManual(event, resolver, basis.code);
        flags.push(...posted.flags);
        entry(posted.lines, event.source.label || 'Manual journal', 'MANUAL');
        break;
      }
      case 'CASH_SETTLED': {
        entry(settledLines(event, rules, resolver, basis.code, input.cashWaitsForBankFrom, flags), event.source.label || type.label);
        break;
      }
    }
  }

  for (const [key, pending] of deferred) {
    const [positionId, code] = key.split('|');
    flags.push({ eventId: pending.eventIds[0] || null, positionId, kind: 'FEE_DEFERRED', message: `${shown(pending.amount)} ${code} of up-front fee is deferred: the position has no lot to take it into cost yet.` });
  }

  for (const [key, waiting] of pendingCost) {
    const [positionId, code] = key.split('|');
    flags.push({ eventId: waiting.eventIds[0] || null, positionId, kind: 'COST_PENDING', message: `${shown(waiting.amount)} ${code} of cost is capitalized and in no lot: the position has no lot to take it yet.` });
  }

  let segments: AccrualSegment[] = [];
  let capitalizations: PikCapitalization[] = [];
  let commitmentRows: CommitmentSegment[] = [];
  let fees: FeeDay[] = [];
  let borrowingRows: BorrowingSegment[] = [];
  let borrowingDays: BorrowingDay[] = [];
  flags.push(...committed.flags);
  const borrowingTermsOn = input.accrual?.borrowings || new Map<string, BorrowingTerms>();
  const sweeps = input.accrual ? borrowingSweeps({ through: input.accrual.through, terms: borrowingTermsOn, moves: borrowMoves, collections, pledged: input.pledged || new Map() }) : [];
  if (input.accrual) {
    const undrawn = commitmentSegments({ from: input.accrual.from, through: input.accrual.through, moves: committed.moves, commitments, accrues });
    commitmentRows = undrawn.segments;
    fees = undrawn.days;
    flags.push(...undrawn.flags);
  }
  if (accrues && input.accrual) {
    amortizer?.to(lots, nextDay(input.accrual.through));
    if (amortizer) flags.push(...amortizer.flags);
    // What is written off stops default interest as a receipt does.
    const accrued = accrue({ ...input.accrual, moves: faceMoves, receipts: [...receipts, ...settlements] });
    const borrowed = accrueBorrowings({ from: input.accrual.from, through: input.accrual.through, moves: borrowMoves, terms: borrowingTermsOn, market });
    borrowingRows = borrowed.segments;
    borrowingDays = borrowed.days;
    flags.push(...borrowed.flags);
    segments = accrued.segments;
    capitalizations = accrued.capitalizations;
    flags.push(...accrued.flags);
    const lotCurrency = new Map(lots.map((lot) => [lot.id, lot.currency || bookCurrency]));
    const amortized = new Map<string, { date: string; positionId: string; currency: string; amount: number }>();
    for (const day of amortizer?.days || []) {
      const code = lotCurrency.get(day.lotId) || bookCurrency;
      const key = `${day.date}|${day.positionId}|${code}`;
      const row = amortized.get(key) || { date: day.date, positionId: day.positionId, currency: code, amount: 0 };
      row.amount = money(row.amount + day.amount);
      amortized.set(key, row);
    }
    const days = {
      accrued: accrued.days.map((day) => ({ ...day, currency: day.currency || currencyOfPosition(day.positionId) })),
      amortized: [...amortized.values()].filter((row) => cents(row.amount) !== 0),
      fees: fees.map((day) => ({ ...day, currency: currencyOfPosition(day.positionId) })),
    };
    entries.push(...accrualEntries(days.accrued, days.amortized, days.fees, borrowingDays.map((day) => ({ ...day, currency: bookCurrency })), input, resolver, flags));
    entries.push(...nonAccrualReversals({ input, resolver, flags, entries, settlements, interestRole, currencyOf: currencyOfPosition }));
  }

  // Into book currency: lines in another currency at their rates, realized FX, and month-end revaluation.
  const translated = translateLedger({
    basis, bookId, bookCurrency, rates: input.fx || new FxRates([], bookCurrency), entries, faceMoves, reliefs,
    amortization: amortizer?.days || [], lotCurrency: new Map(lots.map((lot) => [lot.id, lot.currency || bookCurrency])),
    accounts: input.accounts, accountMap: input.accountMap,
    revalue: accrues && input.accrual ? { from: input.accrual.from, through: input.accrual.through } : null,
  });
  flags.push(...translated.flags);

  // A payment period that began before the books is only part in them when the position was held then (it opened with the books).
  const heldAtStart = new Set(faceMoves.filter((move) => move.cause === 'OPENING').map((move) => move.positionId));
  const trueUps = input.accrual ? interestTrueUps({
    segments, receipts, settlements, from: input.accrual.from, through: input.accrual.through,
    groupStartOf: (positionId, paymentEnd) => (heldAtStart.has(positionId) ? terms?.get(positionId)?.periods?.find((period) => (period.paymentEnd || period.end) === paymentEnd)?.start ?? null : null),
  }) : [];
  return { result: { entries: translated.entries, lots, reliefs, faceMoves, segments, amortization: amortizer?.segments || [], commitments: commitmentRows, borrowings: borrowingRows, sweeps, trueUps, carries, flags }, capitalizations };
}

/**
 * One entry a day: each position's interest, PIK and unfunded fee accrued and discount or premium
 * amortized that day, and each facility's interest expense and unused fee, by the accrual event types' rules.
 */
function accrualEntries(
  accrued: ReadonlyArray<{ date: string; positionId: string; currency: string; cash: number; pik: number }>,
  amortized: ReadonlyArray<{ date: string; positionId: string; currency: string; amount: number }>,
  fees: ReadonlyArray<FeeDay & { currency: string }>,
  borrowing: ReadonlyArray<BorrowingDay & { currency: string }>,
  input: LedgerInput,
  resolver: AccountResolver,
  flags: LedgerFlag[],
): JournalEntry[] {
  const { basis, bookId } = input;
  const byDate = new Map<string, JournalLine[]>();
  const missing = new Set<string>();
  // Preferred equity's accrual is a dividend, where the basis has rules for it.
  const typesFor = (positionId: string) => {
    if (!preferredAccrues(input.accrual?.terms.get(positionId))) return ACCRUAL_EVENT_TYPES;
    const own = (code: string, fallback: string) => (rulesFor(input.rules, code, basis.code).length ? code : fallback);
    return { cash: own(PREFERRED_ACCRUAL_EVENT_TYPES.cash, ACCRUAL_EVENT_TYPES.cash), pik: own(PREFERRED_ACCRUAL_EVENT_TYPES.pik, ACCRUAL_EVENT_TYPES.pik) };
  };
  const days = [
    ...accrued.map((day) => ({ date: day.date, positionId: day.positionId, currency: day.currency, amounts: [[typesFor(day.positionId).cash, day.cash], [typesFor(day.positionId).pik, day.pik]] as Array<[string, number]> })),
    ...amortized.map((day) => ({ date: day.date, positionId: day.positionId, currency: day.currency, amounts: [[ACCRUAL_EVENT_TYPES.amortization, day.amount]] as Array<[string, number]> })),
    ...fees.map((day) => ({ date: day.date, positionId: day.positionId, currency: day.currency, amounts: [[ACCRUAL_EVENT_TYPES.fee, day.fee]] as Array<[string, number]> })),
    ...borrowing.map((day) => ({ date: day.date, positionId: day.facilityId, currency: day.currency, amounts: [[ACCRUAL_EVENT_TYPES.borrowingInterest, day.interest], [ACCRUAL_EVENT_TYPES.borrowingFee, day.fee]] as Array<[string, number]> })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  for (const day of days) {
    for (const [typeCode, amount] of day.amounts) {
      if (!amount) continue;
      const rules = rulesFor(input.rules, typeCode, basis.code);
      if (!rules.length) {
        if (!missing.has(typeCode)) flags.push({ eventId: null, positionId: day.positionId, kind: 'NO_POSTING_RULE', message: `No posting rule for ${typeCode} on ${basis.label}.` });
        missing.add(typeCode);
        continue;
      }
      const pseudo: AccountingEvent = {
        id: `accrual:${day.date}`, typeCode, bookId, positionId: day.positionId, effectiveDate: day.date, settleDate: day.date,
        amount, face: null, currency: day.currency, source: { kind: 'ACCRUAL', id: null },
      };
      const posted = postAmounts(pseudo, { INCOME: amount, AMORTIZATION: amount, AMOUNT: amount }, rules, resolver, basis.code);
      flags.push(...posted.flags);
      byDate.set(day.date, [...(byDate.get(day.date) || []), ...posted.lines.map((line) => ({ ...line, currency: day.currency }))]);
    }
  }
  return [...byDate.entries()].map(([date, lines]) => ({
    key: `accrual:${date}`, bookId, basis: basis.code, accountingDate: date, adjustsDate: null, kind: 'ACCRUAL', eventId: null,
    description: 'Daily accrual', lines,
  }));
}

/**
 * The day a position goes on non-accrual inside the books, the interest and PIK receivable it carries at
 * the end of that day's events (no accrual is made on it) are reversed out of income by the reversal
 * type's rules, one entry for the position and day. What was reversed settles the payments still owed
 * (true-up.ts), as a write-off does.
 */
function nonAccrualReversals(args: {
  input: LedgerInput; resolver: AccountResolver; flags: LedgerFlag[]; entries: readonly JournalEntry[];
  settlements: Array<{ positionId: string; date: string; amount: number; kind: SettlementKind }>;
  interestRole: string | null; currencyOf: (positionId: string) => string;
}): JournalEntry[] {
  const { input, resolver, flags, settlements, interestRole } = args;
  const { basis, bookId } = input;
  const accrual = input.accrual;
  if (!accrual) return [];
  const pikRole = rulesFor(input.rules, ACCRUAL_EVENT_TYPES.pik, basis.code).find((rule) => rule.side === 'DEBIT')?.role || null;
  const rules = rulesFor(input.rules, NON_ACCRUAL_EVENT_TYPES.reversal, basis.code);
  const pikRules = rulesFor(input.rules, NON_ACCRUAL_EVENT_TYPES.pikReversal, basis.code);
  const out: JournalEntry[] = [];
  const starts = [...accrual.terms.entries()]
    .flatMap(([positionId, terms]) => nonAccrualStarts(terms, accrual.from, accrual.through).map((day) => ({ positionId, day })))
    .sort((a, b) => a.day.localeCompare(b.day) || a.positionId.localeCompare(b.positionId));
  for (const { positionId, day } of starts) {
    const balance = (role: string | null) => (role ? money([...args.entries, ...out]
      .filter((entry) => entry.accountingDate <= day)
      .reduce((sum, entry) => sum + entry.lines.filter((line) => line.positionId === positionId && line.role === role).reduce((acc, line) => acc + line.amount, 0), 0)) : 0);
    const interest = Math.max(0, balance(interestRole));
    const pik = Math.max(0, balance(pikRole));
    if (!cents(interest) && !cents(pik)) continue;
    const missing = [cents(interest) && !rules.length ? NON_ACCRUAL_EVENT_TYPES.reversal : '', cents(pik) && !pikRules.length ? NON_ACCRUAL_EVENT_TYPES.pikReversal : ''].filter(Boolean);
    if (missing.length) {
      flags.push({ eventId: null, positionId, kind: 'NO_POSTING_RULE', message: `No posting rule reverses accrued interest on non-accrual on ${basis.label} (${missing.join(', ')}); ${shown(money(interest + pik))} accrued before ${day} stays in the receivable.` });
      continue;
    }
    const currency = args.currencyOf(positionId);
    const id = `nonaccrual:${positionId}:${day}`;
    const description = `Accrued interest reversed: on non-accrual from ${day}`;
    const event = (typeCode: string, amount: number): AccountingEvent => ({ id, typeCode, bookId, positionId, effectiveDate: day, settleDate: day, amount, face: null, currency, source: { kind: 'ENGINE_NON_ACCRUAL', id: null, label: description } });
    const parts = [
      cents(interest) ? postAmounts(event(NON_ACCRUAL_EVENT_TYPES.reversal, interest), { INCOME: interest }, rules, resolver, basis.code) : null,
      cents(pik) ? postAmounts(event(NON_ACCRUAL_EVENT_TYPES.pikReversal, pik), { INCOME: pik }, pikRules, resolver, basis.code) : null,
    ].filter((part): part is NonNullable<typeof part> => part != null);
    for (const part of parts) flags.push(...part.flags);
    const lines = parts.flatMap((part) => part.lines);
    if (!lines.length) continue;
    out.push({ key: id, bookId, basis: basis.code, accountingDate: day, adjustsDate: null, kind: 'ENGINE', eventId: id, description, lines: lines.map((line) => ({ ...line, currency })) });
    const reversed = interestRole ? money(-lines.filter((line) => line.role === interestRole).reduce((sum, line) => sum + line.amount, 0)) : 0;
    if (reversed > 0) settlements.push({ positionId, date: day, amount: reversed, kind: 'REVERSED' });
  }
  return out;
}

/**
 * An approved cash rec pair: Cash takes what the bank paid, each cash flow's own cash leaves Cash awaiting bank
 * on its position, and what the bank paid less what the flows expected goes to the difference role. Posts only
 * when every flow in the pair waited for the bank; a pair of flows that posted straight to Cash posts nothing.
 */
export function settledLines(
  event: AccountingEvent,
  rules: readonly PostingRule[],
  resolver: AccountResolver,
  basis: string,
  from: string | null | undefined,
  flags: LedgerFlag[],
): JournalEntry['lines'] {
  const settlement = event.settlement;
  if (!settlement || !from) return [];
  const waited = settlement.flows.filter((flow) => flow.date >= from);
  if (waited.length < settlement.flows.length) {
    if (waited.length) {
      flags.push({ eventId: event.id, positionId: null, kind: 'BANK_WAIT_SPLIT', message: `${event.source.label || 'A cash rec pair'} pairs cash flows from before ${from}, when cash posted on the cash flow, with cash flows after it; it is left unposted. Pair them separately.` });
    }
    return [];
  }
  const expected = money(settlement.expected);
  const bank = money(settlement.bank);
  const posted = postAmounts({ ...event, positionId: '' }, { BANK: bank, EXPECTED: expected, DIFFERENCE: money(expected - bank) }, rules, resolver, basis);
  flags.push(...posted.flags);
  if (!posted.lines.length) return [];
  // The line out of Cash awaiting bank, split back to each flow's position so it clears what each flow put there.
  const out: JournalEntry['lines'] = [];
  for (const line of posted.lines) {
    if (line.role !== CASH_AWAITING_BANK_ROLE || !cents(expected)) { out.push({ ...line, positionId: null }); continue; }
    let left = line.amount;
    settlement.flows.forEach((flow, index) => {
      const share = index === settlement.flows.length - 1 ? left : money(line.amount * (flow.amount / expected));
      left = money(left - share);
      if (cents(share)) out.push({ ...line, amount: share, positionId: flow.positionId || null });
    });
  }
  return out;
}
