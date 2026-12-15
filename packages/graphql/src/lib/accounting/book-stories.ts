/**
 * The stories a book's tabs tell (docs/INVESTMENT_ACCOUNTING.md, "A book's eight tabs"): Overview,
 * Close, Positions, Activity, P&L, Financing and Ledger. Pure: built from the figures accountingTabs
 * already works out (trial balance, roll-forward, transactions, borrowings, lots, flags), so the
 * page and read_surface tell the same story. No React here.
 */

import { cents, money } from './money';
import { daysIn, gavOf, incomeAndGains, returnOn } from './overview';
import { BALANCE_LABELS, type BalanceKey, type PositionRoll } from './rollforward';
import { BLOCKING_FLAG_KINDS, type LedgerFlag } from './types';

export interface BookIssue {
  key: string;
  /** The tab that shows it in full. */
  tab: 'overview' | 'close' | 'positions' | 'activity' | 'pnl' | 'financing' | 'ledger';
  title: string;
  detail: string;
}

/** What each engine flag means, for the Close tab's flag groups. */
/** A flag kind in plain words, for headings and lists. The code stays on the flag for right-click and the assistant. */
export const FLAG_TITLES: Record<LedgerFlag['kind'], string> = {
  FACE_ASSUMED_PAR: 'Face taken as par',
  NO_LOTS: 'No lot to relieve',
  OVER_RELIEVED: 'More relieved than held',
  NO_POSTING_RULE: 'No posting rule',
  NO_ACCOUNT: 'No account for a posting',
  UNBALANCED: 'Entry out of balance',
  UNKNOWN_TYPE: 'Unknown event type',
  NO_RATE: 'No rate, nothing accrues',
  NO_TERMS: 'No terms, nothing accrues',
  MARKED_AT_ZERO: 'Marked at zero',
  NO_MATURITY: 'No maturity',
  PIK_BY_ENGINE: 'PIK capitalized by the engine',
  PIK_DIFFERS: 'PIK booked differs from accrued',
  PIK_NOT_SETTLED: 'PIK never capitalized',
  DRAW_OVER_COMMITMENT: 'Drawn over commitment',
  INTEREST_FUNDED_BY_ENGINE: 'Interest paid from the commitment by the engine',
  INTEREST_FUNDING_SHORT: 'Commitment too small to pay the interest',
  INTEREST_FUNDING_DIFFERS: 'Loan-funded interest differs from accrued',
  COMMITMENT_BELOW_FUNDED: 'Commitment below funded',
  UNDRAWN_DIFFERS: 'Undrawn differs from on file',
  NO_FEE_RATE: 'No fee rate',
  NO_FX_RATE: 'No exchange rate',
  FX_RATE_STALE: 'Exchange rate out of date',
  FEE_DEFERRED: 'Fee waiting for its loan',
  BORROWING_NO_RATE: 'Borrowing with no rate',
  BORROWING_NO_TERMS: 'Borrowing with no terms',
  BORROWING_OVER_COMMITMENT: 'Borrowed over commitment',
  BORROWING_BELOW_ZERO: 'Borrowing below zero',
  BORROWING_PAST_MATURITY: 'Borrowing past maturity',
  ACCRUED_INTEREST_BY_ENGINE: 'Accrued interest worked out by the engine',
  ACCRUED_INTEREST_DIFFERS: 'Accrued interest differs from the schedule',
  CARRY_MISSING: 'Transfer in with nothing sent',
  CARRY_OVER_SHARED: 'Transfers in exceed what was sent',
  BANK_WAIT_SPLIT: 'Cash rec pair spans the bank-wait start day',
};

/** The plain title of a flag kind; an unknown kind reads as its code in words. */
export const flagTitle = (kind: string): string => (FLAG_TITLES as Record<string, string>)[kind] || kind.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export const FLAG_MEANINGS: Partial<Record<LedgerFlag['kind'], string>> = {
  BANK_WAIT_SPLIT: 'An approved cash rec pair joins cash flows that posted straight to Cash (before the day cash began waiting for the bank) with ones that wait in Cash awaiting bank. It posts nothing; unmatch it and pair the two groups separately.',
  FACE_ASSUMED_PAR: 'An opening balance or purchase gave no face, so the engine took face = par. Fixing the source clears them together.',
  NO_LOTS: 'A sale or paydown found no open lot to relieve.',
  OVER_RELIEVED: 'A sale or paydown relieved more face than the lots held.',
  NO_POSTING_RULE: 'An event type has no posting rule, so it was left unposted.',
  NO_ACCOUNT: 'A posting role has no account in the chart, so the entry was left unposted.',
  UNBALANCED: 'An entry did not balance and was left unposted.',
  UNKNOWN_TYPE: 'An event of a type the engine does not know was left unposted.',
  NO_RATE: 'A floating term has no fixing or curve, so it accrues nothing.',
  NO_TERMS: 'A position has no terms on file, so it accrues nothing.',
  MARKED_AT_ZERO: 'A mark of zero was taken as the fair value.',
  NO_MATURITY: 'A lot has no maturity, so discount and premium cannot amortize.',
  PIK_BY_ENGINE: 'The engine capitalized PIK that no cash flow booked.',
  PIK_DIFFERS: 'The PIK booked differs from what the terms accrued.',
  PIK_NOT_SETTLED: 'PIK accrued but was never capitalized.',
  INTEREST_FUNDED_BY_ENGINE: 'A contract pays its interest from the commitment and no draw was on file, so the engine drew it.',
  INTEREST_FUNDING_SHORT: 'Interest to be paid from the commitment was more than the undrawn; the rest stays receivable, due in cash.',
  INTEREST_FUNDING_DIFFERS: 'The loan-funded interest booked differs from what the terms accrued.',
  NO_FX_RATE: 'A position in another currency has no exchange rate for a day it moved.',
  FX_RATE_STALE: 'The exchange rate used is older than the day it was used for.',
  BORROWING_NO_RATE: 'A credit facility has no rate on file, so it accrues no interest expense.',
  BORROWING_NO_TERMS: 'A credit facility has no terms on file.',
  ACCRUED_INTEREST_BY_ENGINE: 'Accrued interest on a trade was worked out by the engine, not stated.',
  ACCRUED_INTEREST_DIFFERS: 'The accrued interest stated on a trade differs from the coupon schedule.',
};

type TrialRow = { account: string; name: string; type: string; heading: boolean; opening: number; debit: number; credit: number; closing: number; lines: number };

type Transactions = {
  transactions: ReadonlyArray<{ entryId?: string; date: string; type: string; description: string; position: string | null; positionId: string | null; face: number | null; cash: number; cost: number; pnl: number; realizedGain: number; status: string }>;
  totals: { cashIn: number; cashOut: number; realizedGain: number };
  transactionsLeftOut: number;
  reliefs: ReadonlyArray<unknown>;
};

type Borrowings = {
  facilities: ReadonlyArray<{ facilityId: string; facility: string | null; opening: number; closing: number; drawn: number; repaid: number; commitment: number | null; rate: { allIn: number | null } | null; interest: number; fees: number; expense: number }>;
  totals: { closing: number; interest: number; fees: number; expense: number; payable: number };
  tie: ReadonlyArray<{ balance: string; account: string; facilities: number; trialBalance: number; difference: number }>;
};

type Lots = { openLots: number; longTerm: number; lots: ReadonlyArray<{ positionId: string; open: boolean; term: string; opened: string; holdingDays: number; yieldPct: number | null; maturity: string | null }> };

export interface BookStoryInput {
  book: string;
  basis: string;
  basisKind: string;
  from: string;
  to: string;
  accountingStarts: string | null;
  lockedThrough: string | null;
  rolls: ReadonlyArray<{ positionId: string | null; name: string; roll: PositionRoll }>;
  total: Pick<PositionRoll, 'balances' | 'pnl' | 'pnlTotal'>;
  /** The book's trial balance rows (trialBalanceTabData accounts). */
  trial: readonly TrialRow[];
  pnlDays: ReadonlyArray<{ date: string; byCause: Record<string, number>; reported: number }>;
  accounts: Partial<Record<BalanceKey, string>>;
  cashAccount: string | null;
  borrowings: Borrowings | null;
  transactions: Transactions | null;
  lots: Lots;
  flags: readonly LedgerFlag[];
  entries: { count: number; posted: number; computed: number };
  openDays: readonly string[];
  lastRun: { finishedAt: string; events: number; entries: number } | null;
  eventsSinceRun: number;
  positionTie: ReadonlyArray<{ balance: string; account: string; positions: number; trialBalance: number; difference: number }>;
  pnlTie: { difference: number };
  rollHolds: boolean;
  policies: ReadonlyArray<{ policy: string; choice: string; setFor: string }>;
  /** A name for any position the book's lines name, credit facilities included. */
  nameOf?: (positionId: string) => string | null;
}

const closing = (roll: Pick<PositionRoll, 'balances'>, key: BalanceKey) => roll.balances.find((row) => row.key === key)?.closing ?? 0;
const opening = (roll: Pick<PositionRoll, 'balances'>, key: BalanceKey) => roll.balances.find((row) => row.key === key)?.opening ?? 0;
const move = (roll: Pick<PositionRoll, 'balances'>, key: BalanceKey, column: string) => (roll.balances.find((row) => row.key === key)?.moves as Record<string, number> | undefined)?.[column] ?? 0;
const pct = (value: number, base: number) => (cents(base) === 0 ? null : Math.round((value / base) * 1e6) / 1e4);
const ratio = (value: number, base: number) => (cents(base) === 0 ? null : Math.round((value / base) * 100) / 100);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const fmt = (value: number) => (Math.abs(value) >= 1e6 ? `${(value / 1e6).toFixed(2)}m` : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/** Every story the book's tabs tell, from one set of figures. */
export function bookStories(input: BookStoryInput) {
  const days = daysIn(input.from, input.to);
  const sumType = (type: string, pick: (row: TrialRow) => number) => money(input.trial.filter((row) => !row.heading && row.type === type).reduce((sum, row) => sum + pick(row), 0));
  const row = (account: string | null | undefined) => (account ? input.trial.find((item) => item.account === account && !item.heading) || null : null);

  // ---- Balance sheet and NAV, from the trial balance (debit positive, so liabilities are negative).
  const assets = sumType('ASSET', (item) => item.closing);
  const liabilities = money(-sumType('LIABILITY', (item) => item.closing));
  const nav = money(assets - liabilities);
  const openingNav = money(sumType('ASSET', (item) => item.opening) + sumType('LIABILITY', (item) => item.opening));
  const cash = row(input.cashAccount)?.closing ?? 0;
  const borrowings = money(-(row(input.accounts.borrowings)?.closing ?? 0));
  const payables = money(liabilities - borrowings);
  const gav = gavOf(input.total);
  const investments = money(closing(input.total, 'fairValue'));
  const receivables = money(closing(input.total, 'interestReceivable') + closing(input.total, 'pikReceivable') + closing(input.total, 'feeReceivable'));
  const otherAssets = money(assets - cash - investments - receivables);

  // ---- NAV bridge: the period's income and expense accounts, and what moved equity directly.
  const incomeRows = input.trial.filter((item) => !item.heading && item.type === 'INCOME');
  const expenseRows = input.trial.filter((item) => !item.heading && item.type === 'EXPENSE');
  const moved = (item: TrialRow) => money(-(item.closing - item.opening));
  const isGain = (item: TrialRow) => /gain|loss|unrealized|appreciation|realized/i.test(item.name);
  const isFee = (item: TrialRow) => /fee/i.test(item.name) && !isGain(item);
  const interestIncome = money(incomeRows.filter((item) => !isGain(item) && !isFee(item)).reduce((sum, item) => sum + moved(item), 0));
  const feeIncome = money(incomeRows.filter(isFee).reduce((sum, item) => sum + moved(item), 0));
  const gains = money(incomeRows.filter(isGain).reduce((sum, item) => sum + moved(item), 0));
  const borrowingCost = money(expenseRows.filter((item) => /interest|borrow|facility|unused/i.test(item.name)).reduce((sum, item) => sum + moved(item), 0));
  const otherExpenses = money(expenseRows.reduce((sum, item) => sum + moved(item), 0) - borrowingCost);
  const income = money(interestIncome + feeIncome);
  const capital = money(nav - openingNav - income - gains - borrowingCost - otherExpenses);
  const navBridge = {
    opening: openingNav,
    steps: [
      { key: 'interest', label: 'Interest income', amount: interestIncome },
      { key: 'fees', label: 'Fee income', amount: feeIncome },
      { key: 'gains', label: 'Realized and unrealized', amount: gains },
      { key: 'borrowing', label: 'Borrowing cost', amount: borrowingCost },
      { key: 'expenses', label: 'Other expenses', amount: otherExpenses },
      { key: 'capital', label: 'Capital calls and distributions', amount: capital },
    ],
    closing: nav,
    hasExpenseAccounts: input.trial.some((item) => item.type === 'EXPENSE'),
    returnOnOpeningPct: pct(money(nav - openingNav - capital), openingNav),
  };

  // ---- Portfolio: each position's balances and what moved it in the period.
  const flagsBy = new Map<string, LedgerFlag['kind'][]>();
  for (const flag of input.flags) if (flag.positionId) flagsBy.set(flag.positionId, [...new Set([...(flagsBy.get(flag.positionId) || []), flag.kind])]);
  const moves = new Map<string, Array<{ date: string; type: string; face: number }>>();
  for (const item of input.transactions?.transactions || []) {
    if (!item.positionId || item.face == null || item.cost === 0) continue;
    moves.set(item.positionId, [...(moves.get(item.positionId) || []), { date: item.date, type: item.type, face: money(Math.sign(item.cost) * Math.abs(item.face)) }]);
  }
  const lotsOf = (positionId: string | null) => input.lots.lots.filter((lot) => lot.positionId === positionId);
  const portfolio = input.rolls
    .map(({ positionId, name, roll }) => {
      const own = gavOf(roll);
      const movesHere = positionId ? moves.get(positionId) || [] : [];
      const lots = lotsOf(positionId);
      return {
        positionId,
        position: name,
        par: closing(roll, 'par'),
        amortizedCost: closing(roll, 'amortizedCost'),
        fairValue: closing(roll, 'fairValue'),
        gav: own.closing,
        gavSharePct: pct(own.closing, gav.closing),
        parLessCost: money(closing(roll, 'par') - closing(roll, 'amortizedCost')),
        openLots: lots.filter((lot) => lot.open).length,
        lots: lots.length,
        moved: money(movesHere.reduce((sum, item) => sum + item.face, 0)),
        movedWhat: movesHere.map((item) => `${item.type} ${item.date.slice(5)}`).join(', ') || null,
        exited: cents(closing(roll, 'par')) === 0 && cents(opening(roll, 'par')) !== 0,
        flags: positionId ? flagsBy.get(positionId) || [] : [],
      };
    })
    .sort((a, b) => b.fairValue - a.fairValue || a.position.localeCompare(b.position));

  // ---- Lock and flags.
  const lockStart = input.accountingStarts;
  const openFrom = input.lockedThrough ? nextDayOf(input.lockedThrough) : lockStart;
  const daysOpen = openFrom && openFrom <= input.to ? daysIn(openFrom, input.to) : 0;
  const entryDays = [...input.openDays].filter((day) => day >= input.from && day <= input.to);
  const lastMonthEnd = monthEndBefore(input.to);
  const suggestedLock = !input.flags.some((flag) => BLOCKING_FLAG_KINDS.includes(flag.kind)) && input.eventsSinceRun === 0 && (!input.lockedThrough || input.lockedThrough < lastMonthEnd) && (!lockStart || lockStart <= lastMonthEnd) ? lastMonthEnd : null;
  const groups = new Map<string, LedgerFlag[]>();
  for (const flag of input.flags) groups.set(flag.kind, [...(groups.get(flag.kind) || []), flag]);
  const flagGroups = [...groups.entries()]
    .map(([kind, flags]) => ({
      kind,
      title: flagTitle(kind),
      blocking: BLOCKING_FLAG_KINDS.includes(kind as LedgerFlag['kind']),
      meaning: FLAG_MEANINGS[kind as LedgerFlag['kind']] || null,
      count: flags.length,
      positions: new Set(flags.map((flag) => flag.positionId).filter(Boolean)).size,
      rows: flags.slice(0, 12).map((flag) => ({ positionId: flag.positionId, position: input.rolls.find((item) => item.positionId === flag.positionId)?.name || (flag.positionId && input.nameOf?.(flag.positionId)) || null, message: flag.message })),
      rowsLeftOut: Math.max(0, flags.length - 12),
    }))
    .sort((a, b) => Number(b.blocking) - Number(a.blocking) || b.count - a.count);
  const blocking = input.flags.filter((flag) => BLOCKING_FLAG_KINDS.includes(flag.kind)).length;
  const trialInBalance = cents(input.trial.filter((item) => !item.heading).reduce((sum, item) => sum + item.closing, 0)) === 0;
  const positionsTie = input.positionTie.every((item) => cents(item.difference) === 0) && cents(input.pnlTie.difference) === 0;
  const borrowingsTie = !input.borrowings || input.borrowings.tie.every((item) => cents(item.difference) === 0);
  const unpricedFacilities = (input.borrowings?.facilities || []).filter((item) => cents(item.closing) !== 0 && (item.rate == null || item.rate.allIn == null));
  const checklist = [
    { key: 'blocking', check: 'No blocking flags', pass: blocking === 0, detail: blocking ? `${plural(blocking, 'blocking flag')}: the lock refuses until they clear` : 'None' },
    { key: 'run', check: 'The run is current', pass: input.eventsSinceRun === 0 && !!input.lastRun, detail: !input.lastRun ? 'Not run yet' : input.eventsSinceRun ? `${plural(input.eventsSinceRun, 'event')} changed since the run` : 'Nothing changed since the run' },
    { key: 'trial', check: 'Trial balance in balance', pass: trialInBalance, detail: trialInBalance ? 'Debits equal credits' : 'Debits and credits differ' },
    { key: 'positions', check: 'Positions tie to the books', pass: positionsTie, detail: positionsTie ? 'Cost, receivables, unrealized and P&L tie' : 'A balance or the P&L differs from the trial balance' },
    { key: 'borrowings', check: 'Borrowings tie to the books', pass: borrowingsTie, detail: borrowingsTie ? 'Borrowings and payable tie' : 'Borrowings differ from the trial balance' },
    { key: 'warnings', check: 'Warnings reviewed', pass: input.flags.length - blocking === 0, detail: input.flags.length - blocking ? `${plural(input.flags.length - blocking, 'warning')} from the last run` : 'None' },
    { key: 'terms', check: 'Borrowing terms on file', pass: unpricedFacilities.length === 0, detail: unpricedFacilities.length ? `${plural(unpricedFacilities.length, 'facility', 'facilities')} with no rate` : (input.borrowings?.facilities.length ? 'Every facility has a rate' : 'No borrowings') },
  ];

  // ---- Things that change the numbers.
  const issues: BookIssue[] = [];
  for (const facility of unpricedFacilities) {
    const perPoint = money((facility.closing * 0.01 * days) / 360);
    issues.push({ key: `rate:${facility.facilityId}`, tab: 'financing', title: `${fmt(facility.closing)} borrowed on ${facility.facility || 'a facility'} with no rate on file.`, detail: `No interest expense accrues on it; each 1.00% of rate is about ${fmt(perPoint)} over the period (${pct(perPoint, nav) ?? '—'}% of NAV).` });
  }
  if (input.lastRun && !input.lockedThrough && lockStart) issues.push({ key: 'unlocked', tab: 'close', title: `Nothing locked in ${plural(daysIn(lockStart, input.to), 'day')}.`, detail: 'Every figure on this book can still move on the next run.' });
  else if (input.lockedThrough && daysIn(input.lockedThrough, input.to) > 45) issues.push({ key: 'stale-lock', tab: 'close', title: `Locked only through ${input.lockedThrough}.`, detail: `${plural(daysOpen, 'day')} are still open and can move on the next run.` });
  if (blocking) issues.push({ key: 'blocking', tab: 'close', title: `${plural(blocking, 'blocking flag')}.`, detail: 'Those events are left unposted and the lock refuses until they clear.' });
  const biggest = flagGroups.find((group) => !group.blocking);
  if (biggest) issues.push({ key: `flag:${biggest.kind}`, tab: 'close', title: `${biggest.title}: ${plural(biggest.count, 'flag')}.`, detail: `${biggest.meaning || 'See Close for each.'} Across ${plural(biggest.positions, 'position')}.` });
  if (unpricedFacilities.length && !navBridge.hasExpenseAccounts) issues.push({ key: 'no-expense', tab: 'ledger', title: 'The chart has no expense accounts.', detail: 'Interest expense, management fees and fund costs have nowhere to post, so NAV shows no expense.' });
  if (input.entries.computed) issues.push({ key: 'unposted', tab: 'ledger', title: `${plural(input.entries.computed, 'entry', 'entries')} computed, ${input.entries.posted} posted.`, detail: 'They post when their days are locked on Close.' });
  if (input.basisKind === 'CASH' && cents(income) === 0 && cents(move(input.total, 'interestReceivable', 'accrued')) === 0) issues.push({ key: 'cash-quiet', tab: 'pnl', title: 'No income on the Cash basis this period.', detail: 'Cash income counts only when received; switch Basis to GAAP to see what accrued.' });

  // ---- Activity: where the cash went, and loans at cost.
  const facilityIds = new Set((input.borrowings?.facilities || []).map((item) => item.facilityId));
  const cashBridge = { interest: 0, fees: 0, returned: 0, invested: 0, borrowed: 0, borrowingCost: 0, expenses: 0, other: 0 };
  /** The entries behind each cash step (for right-click), newest first, capped. */
  const cashItems: Record<string, Array<{ entryId: string; date: string; type: string; position: string | null; cash: number }>> = {};
  const positionsIn = { bought: new Map<string, string>(), repaid: new Map<string, string>() };
  for (const item of input.transactions?.transactions || []) {
    if (item.positionId && !facilityIds.has(item.positionId)) {
      if (item.cost > 0) positionsIn.bought.set(item.positionId, item.position || item.positionId);
      if (item.cost < 0) positionsIn.repaid.set(item.positionId, item.position || item.positionId);
    }
    if (cents(item.cash) === 0) continue;
    const key: keyof typeof cashBridge = item.positionId && facilityIds.has(item.positionId)
      ? (item.pnl < 0 || /interest|fee/i.test(item.type) ? 'borrowingCost' : 'borrowed')
      : item.cost < 0 ? 'returned'
        : item.cost > 0 ? 'invested'
          : item.cash > 0 ? (/fee/i.test(item.type) ? 'fees' : 'interest')
            : item.pnl < 0 ? 'expenses' : 'other';
    cashBridge[key] = money(cashBridge[key] + item.cash);
    (cashItems[key] ||= []).push({ entryId: item.entryId || '', date: item.date, type: item.type, position: item.position || null, cash: item.cash });
  }
  for (const list of Object.values(cashItems)) list.sort((a, b) => b.date.localeCompare(a.date)).splice(40);
  const cashRow = row(input.cashAccount);
  const cashOpening = cashRow?.opening ?? 0;
  const cashClosing = cashRow?.closing ?? 0;
  const cashMoved = Object.values(cashBridge).reduce((sum, value) => sum + value, 0);
  const costOpening = opening(input.total, 'amortizedCost');
  const costAdded = move(input.total, 'amortizedCost', 'added');
  const costRelieved = move(input.total, 'amortizedCost', 'relieved');
  const costOther = money(closing(input.total, 'amortizedCost') - costOpening - costAdded - costRelieved);

  // ---- P&L by type, by month and by position.
  const byCause = new Map<string, number>();
  const byMonth = new Map<string, { month: string; interest: number; fees: number; gains: number; expenses: number; total: number }>();
  for (const day of input.pnlDays) {
    const month = byMonth.get(day.date.slice(0, 7)) || { month: day.date.slice(0, 7), interest: 0, fees: 0, gains: 0, expenses: 0, total: 0 };
    for (const [cause, amount] of Object.entries(day.byCause)) {
      byCause.set(cause, money((byCause.get(cause) || 0) + amount));
      const bucket = /fee/i.test(cause) && !/expense|unused/i.test(cause) ? 'fees' : /gain|unrealized|realized|fx/i.test(cause) ? 'gains' : /expense|borrow|unused/i.test(cause) || amount < 0 && /interest expense/i.test(cause) ? 'expenses' : 'interest';
      month[bucket] = money(month[bucket] + amount);
    }
    month.total = money(month.total + day.reported);
    byMonth.set(month.month, month);
  }
  const pnlTotal = money(input.pnlDays.reduce((sum, day) => sum + day.reported, 0));
  const incomeByType = [...byCause.entries()].map(([cause, amount]) => ({ cause, amount, sharePct: pct(amount, pnlTotal) })).sort((a, b) => b.amount - a.amount);
  const averageCost = money((costOpening + closing(input.total, 'amortizedCost')) / 2);
  const byPosition = input.rolls
    .map(({ positionId, name, roll }) => {
      const parts = incomeAndGains(roll);
      return {
        positionId,
        position: name,
        cost: closing(roll, 'amortizedCost'),
        gavSharePct: pct(gavOf(roll).closing, gav.closing),
        interest: money((roll.pnl.interest || 0) + (roll.pnl.pik || 0) + (roll.pnl.amortization || 0)),
        fees: money(roll.pnl.fees || 0),
        gains: parts.gains,
        total: roll.pnlTotal,
        contributionBps: gav.opening ? Math.round((roll.pnlTotal / gav.opening) * 1e6) / 100 : null,
      };
    })
    .sort((a, b) => b.total - a.total || b.cost - a.cost);

  // ---- Financing: leverage, and what missing terms are worth.
  const leverage = {
    debtToNavPct: pct(borrowings, nav),
    investmentsToNav: ratio(investments, nav),
    assetsToNav: ratio(assets, nav),
    debtToGavPct: pct(borrowings, gav.closing),
    cashToBorrowingsPct: pct(cash, borrowings),
    netDebt: money(borrowings - cash),
    /** The inputs, for right-click. */
    inputs: { borrowings, nav, investments, assets, gav: gav.closing, cash, income, days, unpriced: unpricedFacilities.map((item) => ({ facility: item.facility, closing: item.closing })) },
  };
  const missingTerms = unpricedFacilities.length
    ? [5, 6, 7].map((ratePct) => {
        const expense = money(unpricedFacilities.reduce((sum, item) => sum + (item.closing * (ratePct / 100) * days) / 360, 0));
        return { ratePct, expense, navSharePct: pct(expense, nav), incomeNet: money(income - expense) };
      })
    : null;

  // ---- Ledger: what each balance account should equal elsewhere on the book.
  const ties = [
    ...(input.cashAccount && input.transactions && !input.transactions.transactionsLeftOut ? [{ account: input.cashAccount, name: row(input.cashAccount)?.name || 'Cash', closing: cashClosing, shouldEqual: 'Activity · cash', figure: money(cashOpening + cashMoved), tab: 'activity' as const }] : []),
    ...input.positionTie.map((item) => ({ account: item.account, name: row(item.account)?.name || item.balance, closing: item.trialBalance, shouldEqual: `Positions · ${item.balance.toLowerCase()}`, figure: item.positions, tab: 'positions' as const })),
    ...(input.borrowings?.tie || []).map((item) => ({ account: item.account, name: row(item.account)?.name || item.balance, closing: -item.trialBalance, shouldEqual: `Financing · ${item.balance.toLowerCase()}`, figure: -item.facilities, tab: 'financing' as const })),
  ].map((item) => ({ ...item, difference: money(item.closing - item.figure) }));

  return {
    overview: {
      issues,
      measures: { nav, openingNav, gav: gav.closing, openingGav: gav.opening, cash, cashSharePct: pct(cash, assets), borrowings, borrowingsToNavPct: pct(borrowings, nav), income, gains, pnl: pnlTotal, assets, positions: portfolio.filter((item) => !item.exited).length },
      navBridge,
      balanceSheet: { investments, cash, receivables, otherAssets, assets, borrowings, payables, nav, assetsToNav: leverage.assetsToNav, netDebt: leverage.netDebt },
      portfolio,
      portfolioTotals: {
        par: money(portfolio.reduce((sum, item) => sum + item.par, 0)),
        amortizedCost: money(portfolio.reduce((sum, item) => sum + item.amortizedCost, 0)),
        fairValue: money(portfolio.reduce((sum, item) => sum + item.fairValue, 0)),
        parLessCost: money(portfolio.reduce((sum, item) => sum + item.parLessCost, 0)),
        openLots: input.lots.openLots,
        moved: money(portfolio.reduce((sum, item) => sum + item.moved, 0)),
      },
    },
    close: {
      measures: { lockedThrough: input.lockedThrough, accountingStarts: lockStart, daysOpen, entryDays, lastRun: input.lastRun, eventsSinceRun: input.eventsSinceRun, flags: input.flags.length, blocking },
      timeline: { start: lockStart, lockedThrough: input.lockedThrough, to: input.to, entryDays: [...input.openDays].slice(-60), suggestedLock },
      checklist,
      flagGroups,
    },
    positions: {
      measures: {
        openingFairValue: opening(input.total, 'fairValue'),
        added: move(input.total, 'fairValue', 'added'),
        proceeds: move(input.total, 'fairValue', 'relieved'),
        other: money(closing(input.total, 'fairValue') - opening(input.total, 'fairValue') - move(input.total, 'fairValue', 'added') - move(input.total, 'fairValue', 'relieved')),
        closingFairValue: closing(input.total, 'fairValue'),
        openLots: input.lots.openLots,
        longTerm: input.lots.longTerm,
        turningLongTerm: turningLongTerm(input.lots.lots, input.to),
        holds: input.rollHolds,
      },
      income: byPosition,
    },
    activity: {
      cash: { opening: cashOpening, ...cashBridge, closing: cashClosing, check: money(cashClosing - cashOpening - cashMoved), account: input.cashAccount },
      cost: { opening: costOpening, added: costAdded, relieved: costRelieved, other: costOther, closing: closing(input.total, 'amortizedCost'), par: closing(input.total, 'par'), parLessCost: money(closing(input.total, 'par') - closing(input.total, 'amortizedCost')) },
      cashItems,
      positionsBought: [...positionsIn.bought.values()],
      positionsRepaid: [...positionsIn.repaid.values()],
      counts: {
        bought: new Set((input.transactions?.transactions || []).filter((item) => item.cost > 0 && item.positionId && !facilityIds.has(item.positionId)).map((item) => item.positionId)).size,
        repaid: new Set((input.transactions?.transactions || []).filter((item) => item.cost < 0 && item.positionId && !facilityIds.has(item.positionId)).map((item) => item.positionId)).size,
        computed: (input.transactions?.transactions || []).filter((item) => item.status === 'Computed').length,
      },
    },
    pnl: {
      total: pnlTotal,
      income,
      gains,
      expenses: money(borrowingCost + otherExpenses),
      returnOnOpeningNavPct: navBridge.returnOnOpeningPct,
      returnInputs: { openingNav, nav, capital, averageCost, costOpening, costClosing: closing(input.total, 'amortizedCost'), days },
      incomeYieldPct: averageCost ? Math.round(((income / averageCost) * 365 / days) * 1e4) / 100 : null,
      return: returnOn(pnlTotal, gav.opening, days),
      incomeByType,
      byMonth: [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month)),
      byPosition,
    },
    financing: {
      leverage,
      unpriced: unpricedFacilities.map((item) => ({ facility: item.facility, closing: item.closing })),
      missingTerms,
      missingTermsBasis: missingTerms ? `Assumes what is drawn at the end day was drawn all ${days} days, Act/360, and no unused fee.` : null,
      hasExpenseAccounts: navBridge.hasExpenseAccounts,
    },
    ledger: {
      ties,
      unexpected: ties.filter((item) => cents(item.difference) !== 0).length,
      byStatement: {
        assets,
        liabilities: -liabilities,
        nav,
      },
      balanceLabels: BALANCE_LABELS,
      policies: input.policies,
    },
  };
}

function nextDayOf(date: string) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

/** The last month end strictly before the day given (the day itself when it is a month end). */
function monthEndBefore(date: string) {
  const day = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  day.setUTCDate(0);
  const previous = day.toISOString().slice(0, 10);
  return nextDayOf(date).slice(8) === '01' ? date : previous;
}

/** Open lots that turn long-term (held more than 365 days) within 90 days of the end day, and the first day one does. */
function turningLongTerm(lots: Lots['lots'], to: string) {
  const soon = lots.filter((lot) => lot.open && lot.term !== 'Long-term' && lot.holdingDays > 365 - 90);
  const first = soon.map((lot) => {
    const day = new Date(`${lot.opened}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + 366);
    return day.toISOString().slice(0, 10);
  }).sort()[0] || null;
  return { count: soon.length, from: first && first > to ? first : null };
}
