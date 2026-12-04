/**
 * Foreign currency in the ledger: every line is worked out in its own (local) currency and translated
 * into the book's currency here, the one place that happens (Guardrails rule 2). Pure.
 *
 * - A line takes the spot rate of its accounting day, except where it gives up a balance carried at an
 *   older rate: then it takes the rate that balance was booked at, and the difference is realized FX.
 * - Lots carry their cost and amortization in book currency at the rates they were booked at. A sale or
 *   paydown relieves them at those rates; proceeds come in at spot; the gap is the lot's realized FX.
 * - Receivables and other balances in a foreign currency are carried the same way, at their average
 *   booked rate. Cash is taken as converted into book currency on the day it moves: no foreign cash is
 *   held, because FX trades are not booked yet.
 * - On a basis that accrues, at each month end and the last day, what is still held in a foreign
 *   currency is revalued at that day's rate: the change is unrealized FX. Investments revalue through
 *   unrealized appreciation; other balances revalue in their own account. Unrealized FX on what is given
 *   up is reversed when it goes, so realized FX is always measured from the rate first booked.
 * - Book-currency lines are left as they are; a book with nothing in another currency is unchanged.
 *
 * Rates are book currency per one unit of the foreign currency, the latest quote on or before the day
 * (direct, inverted, or crossed through USD).
 */

import type { AmortizedDay } from './amortization';
import { cents, money } from './money';
import { AccountResolver } from './posting';
import type { Account, AccountMapRow, Basis, FaceMove, JournalEntry, JournalLine, LedgerFlag, LotRelief } from './types';

/** The roles the translation posts to, and the ones it carries by lot. */
export const FX_ROLES = {
  realized: 'FX_REALIZED_GAIN',
  unrealized: 'FX_UNREALIZED_GAIN',
  /** Investments revalue through unrealized appreciation, not their cost. */
  investmentRevaluation: 'UNREALIZED_APPRECIATION',
} as const;
const LOT_COST_ROLE = 'INVESTMENT_COST';
const LOT_AMORTIZATION_ROLE = 'INVESTMENT_AMORTIZATION';
/** Unrealized appreciation is held at the latest rate, not a booked one: it is re-translated, never realized as FX. */
const SPOT_ROLES = new Set<string>([FX_ROLES.investmentRevaluation]);
/** Cash is converted into book currency on the day it moves, at that day's rate, and not revalued. */
const CONVERTED_ROLES = new Set<string>(['CASH']);

/** A quote: `rate` units of `quote` for one unit of `base`, on `date`. */
export interface FxQuote {
  base: string;
  quote: string;
  date: string;
  rate: number;
  id?: string | null;
}

/** Days a rate may be older than the day it is used for before the books say so. */
export const FX_STALE_DAYS = 7;

const daysBetween = (start: string, end: string) => Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);

/** Book currency per unit of each currency, by day, from the quotes on file. */
export class FxRates {
  private series = new Map<string, Array<{ date: string; rate: number }>>();

  constructor(quotes: readonly FxQuote[], readonly bookCurrency: string) {
    const add = (from: string, to: string, date: string, rate: number) => {
      const key = `${from}>${to}`;
      const list = this.series.get(key) || [];
      list.push({ date, rate });
      this.series.set(key, list);
    };
    for (const quote of quotes) {
      const base = quote.base.toUpperCase();
      const to = quote.quote.toUpperCase();
      if (!base || !to || base === to || !(quote.rate > 0) || !/^\d{4}-\d{2}-\d{2}/.test(quote.date)) continue;
      const date = quote.date.slice(0, 10);
      add(base, to, date, quote.rate);
      add(to, base, date, 1 / quote.rate);
    }
    // Sorted by day; a later quote on the same day wins.
    for (const [key, list] of this.series) {
      const byDay = new Map<string, number>();
      for (const item of list) byDay.set(item.date, item.rate);
      this.series.set(key, [...byDay.entries()].map(([date, rate]) => ({ date, rate })).sort((a, b) => a.date.localeCompare(b.date)));
    }
  }

  private latest(from: string, to: string, date: string): { date: string; rate: number } | null {
    const list = this.series.get(`${from}>${to}`);
    if (!list?.length || list[0].date > date) return null;
    let low = 0;
    let high = list.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (list[mid].date <= date) low = mid;
      else high = mid - 1;
    }
    return list[low];
  }

  /** Book currency for one unit of `currency` on `date`, and the day of the quote used; null when none is on file. */
  rate(currency: string, date: string): { rate: number; date: string } | null {
    const from = currency.toUpperCase();
    const book = this.bookCurrency.toUpperCase();
    if (!from || from === book) return { rate: 1, date };
    const direct = this.latest(from, book, date);
    if (direct) return direct;
    if (from !== 'USD' && book !== 'USD') {
      const leg1 = this.latest(from, 'USD', date);
      const leg2 = this.latest('USD', book, date);
      if (leg1 && leg2) return { rate: leg1.rate * leg2.rate, date: leg1.date < leg2.date ? leg1.date : leg2.date };
    }
    return null;
  }
}

/** Month ends from `from` to `through`, and `through`: the days foreign balances are revalued on. */
export function revaluationDates(from: string, through: string): string[] {
  const out: string[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  for (;;) {
    const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    if (last >= through) break;
    if (last >= from) out.push(last);
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  if (through >= from) out.push(through);
  return out;
}

export interface TranslateInput {
  basis: Basis;
  bookId: string;
  bookCurrency: string;
  rates: FxRates;
  /** Amounts in each line's own currency (line.currency; empty means the book's). */
  entries: JournalEntry[];
  faceMoves: readonly FaceMove[];
  reliefs: LotRelief[];
  /** Each lot's amortization by day, in its currency. */
  amortization: readonly AmortizedDay[];
  /** Each lot's currency. */
  lotCurrency: ReadonlyMap<string, string>;
  accounts: readonly Account[];
  accountMap: readonly AccountMapRow[];
  /** Revalue what is held at month ends: only on a basis that accrues and marks. */
  revalue: { from: string; through: string } | null;
}

export interface TranslateResult {
  entries: JournalEntry[];
  flags: LedgerFlag[];
}

interface Carried {
  account: string;
  role: string;
  positionId: string | null;
  currency: string;
  local: number;
  /** At the rates booked. */
  book: number;
  /** Unrealized FX posted on it and still held. */
  reval: number;
}

interface LotBook {
  positionId: string;
  currency: string;
  costLocal: number;
  costBook: number;
  amortLocal: number;
  amortBook: number;
}

const sign = (value: number) => (value > 0 ? 1 : value < 0 ? -1 : 0);

/**
 * Translate a basis's ledger into book currency, add realized FX to each entry that needs it and the
 * month-end revaluations, and give each relief its realized FX. Lines get `currency` and `localAmount`.
 */
export function translateLedger(input: TranslateInput): TranslateResult {
  const book = input.bookCurrency.toUpperCase();
  const currencyOf = (line: JournalLine) => (line.currency || book).toUpperCase();
  const foreign = input.entries.some((entry) => entry.lines.some((line) => currencyOf(line) !== book));
  if (!foreign) {
    // Nothing in another currency: the lines are already in book currency.
    return {
      entries: input.entries.map((entry) => ({ ...entry, lines: entry.lines.map((line) => ({ ...line, currency: book, localAmount: line.amount })) })),
      flags: [],
    };
  }

  const flags: LedgerFlag[] = [];
  const flagged = new Set<string>();
  const flagOnce = (key: string, flag: LedgerFlag) => {
    if (flagged.has(key)) return;
    flagged.add(key);
    flags.push(flag);
  };
  const resolver = new AccountResolver(input.accountMap, input.accounts);
  const accounts = new Map(input.accounts.map((account) => [account.code, account]));
  const rateOn = (currency: string, date: string, positionId: string | null): number | null => {
    const found = input.rates.rate(currency, date);
    if (!found) {
      flagOnce(`fx:${currency}:${date.slice(0, 7)}`, {
        eventId: null, positionId, kind: 'NO_FX_RATE',
        message: `No ${currency} to ${book} rate is on file on or before ${date}; what is in ${currency} that day is left out of the books.`,
      });
      return null;
    }
    if (daysBetween(found.date, date) > FX_STALE_DAYS) {
      flagOnce(`stale:${currency}:${found.date}`, {
        eventId: null, positionId, kind: 'FX_RATE_STALE',
        message: `The ${currency} to ${book} rate used for ${date} is from ${found.date}, ${daysBetween(found.date, date)} days before.`,
      });
    }
    return found.rate;
  };

  // 1. The lots in book currency, walked in the order the ledger moved them: each event's change to cost
  // and amortization, each day's amortization, each relief's realized FX, and what is held at each revaluation.
  const lots = new Map<string, LotBook>();
  const lotOf = (lotId: string, positionId: string) => {
    let lot = lots.get(lotId);
    if (!lot) {
      lot = { positionId, currency: (input.lotCurrency.get(lotId) || book).toUpperCase(), costLocal: 0, costBook: 0, amortLocal: 0, amortBook: 0 };
      lots.set(lotId, lot);
    }
    return lot;
  };
  const eventDelta = new Map<string, { cost: number; amort: number; relievedLocal: number; heldLocalBefore: number }>();
  const deltaOf = (eventId: string, positionId: string) => {
    const key = `${eventId}|${positionId}`;
    let delta = eventDelta.get(key);
    if (!delta) { delta = { cost: 0, amort: 0, relievedLocal: 0, heldLocalBefore: -1 }; eventDelta.set(key, delta); }
    return delta;
  };
  const heldLocal = (positionId: string, currency: string) => [...lots.values()]
    .filter((lot) => lot.positionId === positionId && lot.currency === currency)
    .reduce((sum, lot) => sum + lot.costLocal + lot.amortLocal, 0);
  const reliefsBy = new Map<string, LotRelief[]>();
  for (const relief of input.reliefs) reliefsBy.set(`${relief.eventId}|${relief.lotId}`, [...(reliefsBy.get(`${relief.eventId}|${relief.lotId}`) || []), relief]);
  const amortDayBook = new Map<string, number>();
  const checkpoints = new Map<string, Map<string, { positionId: string; currency: string; local: number; book: number }>>();
  const revalDates = input.revalue ? revaluationDates(input.revalue.from, input.revalue.through) : [];

  type Step = { date: string; order: number; seq: number; run: () => void };
  const steps: Step[] = [];
  input.faceMoves.forEach((move, seq) => steps.push({
    date: move.date, order: 0, seq, run: () => {
      const lot = lotOf(move.lotId, move.positionId);
      const cost = money(move.cost || 0);
      if (move.cause === 'SALE' || move.cause === 'PAYDOWN') {
        const delta = deltaOf(move.eventId, move.positionId);
        if (delta.heldLocalBefore < 0) delta.heldLocalBefore = heldLocal(move.positionId, lot.currency);
        const parts = reliefsBy.get(`${move.eventId}|${move.lotId}`) || [];
        const part = parts.shift();
        const costOut = part ? part.cost : -cost;
        const amortOut = part ? part.amortization || 0 : 0;
        const costBook = lot.costLocal ? lot.costBook * (costOut / lot.costLocal) : 0;
        const amortBook = lot.amortLocal ? lot.amortBook * (amortOut / lot.amortLocal) : 0;
        lot.costLocal -= costOut; lot.costBook -= costBook;
        lot.amortLocal -= amortOut; lot.amortBook -= amortBook;
        delta.cost -= costBook;
        delta.amort -= amortBook;
        delta.relievedLocal += costOut + amortOut;
        if (part && lot.currency !== book) {
          const rate = rateOn(lot.currency, move.date, move.positionId);
          if (rate != null) part.fxGain = money((costOut + amortOut) * rate - (costBook + amortBook));
        }
        return;
      }
      if (!cost) return;
      const rate = lot.currency === book ? 1 : rateOn(lot.currency, move.date, move.positionId);
      if (rate == null) return;
      lot.costLocal += cost;
      lot.costBook += cost * rate;
      deltaOf(move.eventId, move.positionId).cost += cost * rate;
    },
  }));
  input.amortization.forEach((day, seq) => steps.push({
    date: day.date, order: 1, seq, run: () => {
      const lot = lotOf(day.lotId, day.positionId);
      const rate = lot.currency === book ? 1 : rateOn(lot.currency, day.date, day.positionId);
      if (rate == null) return;
      lot.amortLocal += day.amount;
      lot.amortBook += day.amount * rate;
      const key = `${day.date}|${day.positionId}|${lot.currency}`;
      amortDayBook.set(key, (amortDayBook.get(key) || 0) + day.amount * rate);
    },
  }));
  revalDates.forEach((date, seq) => steps.push({
    date, order: 2, seq, run: () => {
      const held = new Map<string, { positionId: string; currency: string; local: number; book: number }>();
      for (const lot of lots.values()) {
        if (lot.currency === book) continue;
        const key = `${lot.positionId}|${lot.currency}`;
        const row = held.get(key) || { positionId: lot.positionId, currency: lot.currency, local: 0, book: 0 };
        row.local += lot.costLocal + lot.amortLocal;
        row.book += lot.costBook + lot.amortBook;
        held.set(key, row);
      }
      checkpoints.set(date, held);
    },
  }));
  steps.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order || a.seq - b.seq).forEach((step) => step.run());

  // 2. The journal, in date order (a day's events, then its accrual), with the revaluations at their days.
  const carried = new Map<string, Carried>();
  const unrealized = new Map<string, { account: string; positionId: string; currency: string; local: number; book: number }>();
  const investmentFx = new Map<string, number>();
  const fxLine = (role: string, amount: number, positionId: string | null, cause: string): JournalLine | null => {
    const account = resolver.account(role, input.basis.code, input.bookId);
    if (!account) {
      flagOnce(`fxaccount:${role}`, { eventId: null, positionId, kind: 'NO_ACCOUNT', message: `No account is mapped for ${role} on ${input.basis.code}; FX is left out of the books.` });
      return null;
    }
    return { account: account.code, role, amount: money(amount), positionId, lotId: null, cause, currency: book, localAmount: 0 };
  };
  const pair = (out: JournalLine[], account: { code: string; role: string }, amount: number, positionId: string | null, cause: string, currency: string) => {
    if (!cents(amount)) return;
    const counter = fxLine(FX_ROLES.unrealized, -amount, positionId, cause);
    if (!counter) return;
    out.push({ account: account.code, role: account.role, amount: money(amount), positionId, lotId: null, cause, currency, localAmount: 0 }, counter);
  };

  const ordered = input.entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => a.entry.accountingDate.localeCompare(b.entry.accountingDate)
      || (a.entry.kind === 'ACCRUAL' ? 1 : 0) - (b.entry.kind === 'ACCRUAL' ? 1 : 0)
      || a.index - b.index);
  const out: JournalEntry[] = [];
  let next = 0;

  const revalueOn = (date: string) => {
    const lines: JournalLine[] = [];
    for (const balance of [...carried.values()].sort((a, b) => a.account.localeCompare(b.account) || (a.positionId || '').localeCompare(b.positionId || ''))) {
      if (balance.currency === book) continue;
      const rate = rateOn(balance.currency, date, balance.positionId);
      if (rate == null) continue;
      const adjust = money(money(balance.local * rate) - balance.book - balance.reval);
      if (!cents(adjust)) continue;
      balance.reval = money(balance.reval + adjust);
      pair(lines, { code: balance.account, role: balance.role }, adjust, balance.positionId, 'FX_REVALUATION', balance.currency);
    }
    const investment = resolver.account(FX_ROLES.investmentRevaluation, input.basis.code, input.bookId);
    for (const held of checkpoints.get(date)?.values() || []) {
      const rate = rateOn(held.currency, date, held.positionId);
      if (rate == null || !investment) continue;
      const key = `${held.positionId}|${held.currency}`;
      const adjust = money(money(held.local * rate) - money(held.book) - (investmentFx.get(key) || 0));
      if (!cents(adjust)) continue;
      investmentFx.set(key, money((investmentFx.get(key) || 0) + adjust));
      pair(lines, { code: investment.code, role: FX_ROLES.investmentRevaluation }, adjust, held.positionId, 'FX_REVALUATION', held.currency);
    }
    for (const held of unrealized.values()) {
      if (held.currency === book) continue;
      const rate = rateOn(held.currency, date, held.positionId);
      if (rate == null) continue;
      const adjust = money(money(held.local * rate) - held.book);
      if (!cents(adjust)) continue;
      held.book = money(held.book + adjust);
      pair(lines, { code: held.account, role: FX_ROLES.investmentRevaluation }, adjust, held.positionId, 'FX_REVALUATION', held.currency);
    }
    if (lines.length) {
      out.push({ key: `fx-revaluation:${date}`, bookId: input.bookId, basis: input.basis.code, accountingDate: date, adjustsDate: null, kind: 'ACCRUAL', eventId: null, description: 'FX revaluation', lines });
    }
  };

  for (const { entry } of ordered) {
    while (next < revalDates.length && revalDates[next] < entry.accountingDate) revalueOn(revalDates[next++]);
    const date = entry.accountingDate;
    const lines: JournalLine[] = [];
    // Each position's lines balance in their own currency: translate them together.
    const groups = new Map<string, JournalLine[]>();
    for (const line of entry.lines) groups.set(line.positionId || '', [...(groups.get(line.positionId || '') || []), line]);
    for (const [positionKey, group] of groups) {
      const positionId = positionKey || null;
      const currencies = [...new Set(group.map(currencyOf))];
      if (currencies.length === 1 && currencies[0] === book) {
        lines.push(...group.map((line) => ({ ...line, currency: book, localAmount: line.amount })));
        continue;
      }
      const rates = new Map<string, number | null>(currencies.map((code) => [code, code === book ? 1 : rateOn(code, date, positionId)]));
      if ([...rates.values()].some((rate) => rate == null)) continue;
      const translated: JournalLine[] = [];
      const extra: JournalLine[] = [];
      // Lines on a lot role take the lots' own book change for this event; split by local amount when there are several.
      const lotLines = (role: string) => group.filter((line) => line.role === role);
      const delta = entry.eventId ? eventDelta.get(`${entry.eventId}|${positionKey}`) : undefined;
      const lotBook = new Map<JournalLine, number>();
      const spread = (role: string, total: number | undefined) => {
        const list = lotLines(role);
        if (total == null || !list.length) return;
        const localTotal = list.reduce((sum, line) => sum + line.amount, 0);
        list.forEach((line) => lotBook.set(line, localTotal ? total * (line.amount / localTotal) : total / list.length));
      };
      if (entry.kind === 'ACCRUAL') {
        const code = currencies.find((item) => item !== book) || book;
        spread(LOT_AMORTIZATION_ROLE, amortDayBook.get(`${date}|${positionKey}|${code}`));
      } else if (delta) {
        spread(LOT_COST_ROLE, delta.cost);
        spread(LOT_AMORTIZATION_ROLE, delta.amort);
      }

      for (const line of group) {
        const currency = currencyOf(line);
        const rate = rates.get(currency) as number;
        const local = line.amount;
        const account = accounts.get(line.account) || null;
        let amount: number;
        if (lotBook.has(line)) {
          amount = money(lotBook.get(line)!);
        } else if (currency === book) {
          amount = local;
        } else if (CONVERTED_ROLES.has(line.role)) {
          amount = money(local * rate);
        } else if (SPOT_ROLES.has(line.role)) {
          amount = money(local * rate);
          const key = `${positionKey}|${currency}`;
          const held = unrealized.get(key) || { account: line.account, positionId: positionKey, currency, local: 0, book: 0 };
          held.local = money(held.local + local);
          held.book = money(held.book + amount);
          unrealized.set(key, held);
        } else if (account && (account.type === 'ASSET' || account.type === 'LIABILITY')) {
          const pooled = !account.isControl;
          const key = pooled ? `${line.account}|${currency}` : `${line.account}|${positionKey}|${currency}`;
          const balance = carried.get(key) || { account: line.account, role: line.role, positionId: pooled ? null : positionId, currency, local: 0, book: 0, reval: 0 };
          if (balance.local && sign(local) !== sign(balance.local)) {
            // Gives up what is held: at the rate it was booked at, as far as the balance goes; any more at spot.
            const portion = Math.abs(local) > Math.abs(balance.local) ? -balance.local : local;
            const share = portion / balance.local;
            const historic = balance.book * share;
            amount = money(historic + (local - portion) * rate);
            const reversed = money(balance.reval * -share);
            if (cents(reversed)) {
              balance.reval = money(balance.reval - reversed);
              pair(extra, { code: balance.account, role: balance.role }, -reversed, balance.positionId, 'FX_UNREALIZED_REVERSED', currency);
            }
          } else {
            amount = money(local * rate);
          }
          balance.local = money(balance.local + local);
          balance.book = money(balance.book + amount);
          carried.set(key, balance);
        } else {
          amount = money(local * rate);
        }
        translated.push({ ...line, amount, currency, localAmount: local });
      }

      // A sale or paydown gives up the unrealized FX on what was relieved.
      if (delta && delta.relievedLocal && delta.heldLocalBefore > 0) {
        const currency = currencies.find((item) => item !== book);
        const key = `${positionKey}|${currency}`;
        const held = investmentFx.get(key) || 0;
        const reversed = money(held * Math.min(1, delta.relievedLocal / delta.heldLocalBefore));
        const investment = resolver.account(FX_ROLES.investmentRevaluation, input.basis.code, input.bookId);
        if (cents(reversed) && investment && currency) {
          investmentFx.set(key, money(held - reversed));
          pair(extra, { code: investment.code, role: FX_ROLES.investmentRevaluation }, -reversed, positionId, 'FX_UNREALIZED_REVERSED', currency);
        }
      }

      // What is left over is realized FX: the gap between the rates things were booked at and today's.
      const residual = money(-translated.reduce((sum, line) => sum + line.amount, 0));
      if (cents(residual)) {
        const line = fxLine(FX_ROLES.realized, residual, positionId, 'FX_REALIZED');
        if (line) translated.push({ ...line, localAmount: 0, currency: currencies.find((item) => item !== book) || book });
      }
      lines.push(...translated, ...extra);
    }
    if (lines.length) out.push({ ...entry, lines });
  }
  while (next < revalDates.length) revalueOn(revalDates[next++]);
  return { entries: out, flags };
}
