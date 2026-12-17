import { describe, expect, it } from 'vitest';
import { positionAccrualTerms } from './accruals';
import { computeLedger } from './ledger';
import { money } from './money';
import { facilityTabs, positionParts, positionTabs, rateText, segmentInside, type AccountingFacilityView, type AccountingPositionView, type ActivityData, type SegmentRow } from './position-tabs';
import type { RollforwardData } from './rollforward';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent } from './types';

const partsOf = (...args: Parameters<typeof positionTabs>) => positionParts(positionTabs(...args));

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const market = { curves: [], flat: null };
const fixed12 = positionAccrualTerms({
  positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon: null, security: null, nonAccrual: false,
  contracts: [{ id: 'C1', name: 'Q1 2026', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '12', CONTRACT_DAY_COUNT: 'ACT_360' } }],
});

const event = (book: string, id: string, typeCode: string, date: string, amount: number, face: number | null = null, kind = 'TEST'): AccountingEvent => ({
  id, typeCode, bookId: book, positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind, id: null },
});

/** A book holding P1, run through the ledger, and the database reads the views are built from, made in memory. */
function book(bookId: string, scale: number) {
  const events = [
    event(bookId, `open:${bookId}:P1`, 'OPENING', '2025-12-31', 980_000 * scale, 1_000_000 * scale, 'OPENING_BALANCE'),
    event(bookId, `openaccrued:${bookId}:P1`, 'OPENING_ACCRUED', '2025-12-31', 5_000 * scale, null, 'OPENING_BALANCE'),
    event(bookId, `openmark:${bookId}:P1`, 'OPENING_MARK', '2025-12-31', 990_000 * scale, null, 'OPENING_BALANCE'),
    event(bookId, 'cf:int', 'INTEREST', '2026-02-05', 12_000 * scale),
    event(bookId, 'mark:jan', 'MARK', '2026-01-31', 1_000_000 * scale),
    event(bookId, 'cf:pay', 'PAYDOWN', '2026-02-10', 500_000 * scale),
  ];
  return computeLedger({
    basis: gaap, bookId, events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
    accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    accrual: { from: '2026-01-01', through: '2026-02-28', terms: new Map([['P1', fixed12]]), market },
  });
}

const FROM = '2026-02-01';
const TO = '2026-02-28';

function reads(books: Array<{ bookId: string; result: ReturnType<typeof book> }>): { roll: RollforwardData; activity: ActivityData } {
  const opening = new Map<string, { bookId: string; positionId: string | null; account: string; amount: number }>();
  const moves = new Map<string, { bookId: string; positionId: string | null; account: string; cause: string; amount: number }>();
  const activity: ActivityData = { lines: [], segments: [], faceMoves: [], lots: [], reliefs: [], events: [] };
  for (const { bookId, result } of books) {
    for (const entry of result.entries) {
      for (const line of entry.lines) {
        if (entry.accountingDate < FROM) {
          const key = `${bookId}|${line.positionId}|${line.account}`;
          const held = opening.get(key) || { bookId, positionId: line.positionId, account: line.account, amount: 0 };
          held.amount = money(held.amount + line.amount);
          opening.set(key, held);
        } else if (entry.accountingDate <= TO) {
          const key = `${bookId}|${line.positionId}|${line.account}|${line.cause}`;
          const held = moves.get(key) || { bookId, positionId: line.positionId, account: line.account, cause: line.cause, amount: 0 };
          held.amount = money(held.amount + line.amount);
          moves.set(key, held);
          activity.lines.push({ bookId, entryId: `${bookId}:${entry.key}`, accountingDate: entry.accountingDate, adjustsDate: null, kind: entry.kind, status: 'COMPUTED', eventId: entry.eventId, description: entry.key, account: line.account, role: line.role, positionId: line.positionId!, lotId: line.lotId, cause: line.cause, amount: line.amount });
        }
      }
    }
    activity.segments.push(...result.segments.filter((segment) => segment.startsOn <= TO && segment.endsOn > FROM).map((segment) => ({ ...segment, bookId }) as SegmentRow));
    activity.faceMoves.push(...result.faceMoves.map((move) => ({ bookId, lotId: move.lotId, positionId: move.positionId, eventId: move.eventId, date: move.date, face: move.face, cost: move.cost, cause: move.cause })));
    activity.lots.push(...result.lots.map((lot) => ({ bookId, id: lot.id, positionId: lot.positionId, openedBy: lot.openedBy, tradeDate: lot.tradeDate, originalFace: lot.originalFace, originalCost: lot.originalCost, face: lot.face, cost: lot.cost })));
  }
  const faceOf = (before: boolean) => books.flatMap(({ bookId, result }) => result.faceMoves.filter((move) => (before ? move.date < FROM : move.date >= FROM && move.date <= TO)).map((move) => ({ bookId, positionId: move.positionId, cause: move.cause, face: move.face })));
  activity.broughtForward = [...opening.values()].filter((row) => row.amount !== 0).map((row) => ({ bookId: row.bookId, positionId: row.positionId!, account: row.account, amount: row.amount }));
  return {
    roll: {
      basis: 'GAAP', from: FROM, to: TO,
      opening: [...opening.values()].filter((row) => row.amount !== 0),
      moves: [...moves.values()].filter((row) => row.amount !== 0),
      faceOpening: faceOf(true).map(({ bookId, positionId, face }) => ({ bookId, positionId, face })),
      faceMoves: faceOf(false),
      books: books.map(({ bookId }) => ({ bookId, bookName: `Fund ${bookId}`, lockedThrough: null, canManage: true })),
      setup: { accounts: STANDARD_ACCOUNTS, accountMap: STANDARD_ACCOUNT_MAP },
    },
    activity,
  };
}

describe('the position view', () => {
  const result = book('B1', 1);
  const { roll, activity } = reads([{ bookId: 'B1', result }]);
  const view: AccountingPositionView = {
    bookId: 'B1', bookName: 'Fund B1', basis: 'GAAP', from: FROM, to: TO, canManage: true,
    position: { id: 'P1', code: 'P1', name: 'Loan' }, security: { id: 'S1', name: 'Facility' },
    setup: { accounts: STANDARD_ACCOUNTS, accountMap: STANDARD_ACCOUNT_MAP }, rollforward: roll, activity,
    onFile: { ACCRUED_CASH_INTEREST_AMOUNT: { code: 'ACCRUED_CASH_INTEREST_AMOUNT', name: 'Accrued interest', value: 1_000 } },
  };
  const published = positionTabs(view);
  const tabs = positionParts(published);

  it('publishes every tab, and every tab with no data while it loads', () => {
    expect(Object.keys(tabs)).toEqual(['overview', 'build', 'terms', 'commitment', 'activity', 'pnl', 'trialBalance', 'journal', 'lots']);
    expect(Object.values(positionTabs(null)).every((tab) => tab.data === null && tab.purpose)).toBe(true);
  });

  it('the P&L build ties: P&L is the change in what is held, less brought in, plus net cash', () => {
    const build = tabs.build.data!;
    expect(build.ties).toBe(true);
    const balance = (key: string) => build.balances.find((row) => row.key === key)!;
    expect(balance('par')).toMatchObject({ opening: 1_000_000, relieved: -500_000, closing: 500_000 });
    expect(balance('cost')).toMatchObject({ opening: 980_000, closing: 490_000 });
    expect(balance('unrealized')).toMatchObject({ opening: 20_000, relieved: -10_000, closing: 10_000 });
    expect(balance('fairValue').closing).toBe(500_000);
    const accrued = money(1_000_000 * 0.12 * 9 / 360 + 500_000 * 0.12 * 19 / 360);
    expect(balance('interestReceivable').accrued).toBe(accrued);
    expect(balance('interestReceivable').received).toBe(-12_000);
    expect(build.pnl.find((row) => row.key === 'interest')!.amount).toBe(accrued);
    expect(build.pnl.find((row) => row.key === 'realized')!.amount).toBe(10_000);
    expect(build.pnl.find((row) => row.key === 'unrealized')!.amount).toBe(-10_000);
    expect(build.onFile.find((row) => row.balance === 'Interest receivable')).toMatchObject({ onFile: 1_000, difference: money(balance('interestReceivable').closing - 1_000) });
  });

  it('the activity runs the receivable from opening to closing', () => {
    const data = tabs.activity.data!;
    expect(data.rows.at(-1)!.receivableAfter).toBe(data.closingReceivable);
    const accruals = data.rows.filter((row) => row.type === 'accrual');
    expect(accruals.map((row) => [row.date, row.face])).toEqual([['2026-02-01', 1_000_000], ['2026-02-10', 500_000]]);
    expect(data.accrued).toBe(tabs.build.data!.balances.find((row) => row.key === 'interestReceivable')!.accrued);
  });

  it('the commitment tab says when nothing is undrawn, and reads the undrawn and fee when there is', () => {
    expect(tabs.commitment.data).toMatchObject({ kept: false, atEnd: null, feeAccrued: 0, stretches: [] });
    const row = (startsOn: string, endsOn: string, days: number, undrawn: number, fee: number) => ({
      bookId: 'B1', positionId: 'P1', revolving: true, startsOn, endsOn, days, commitment: 10_000_000, funded: 10_000_000 - undrawn, undrawn,
      feeRate: 0.005, dayCount: 'ACT_360', yearFraction: days / 360, fee, contractId: 'C2', termLabel: 'Unused fee', note: null,
    });
    const withCommitment = partsOf({
      ...view,
      onFile: { ...view.onFile, UNFUNDED_COMMITMENT_AMOUNT: { code: 'UNFUNDED_COMMITMENT_AMOUNT', name: 'Unfunded commitment', value: 5_000_000 } },
      activity: { ...activity, commitments: [row('2026-01-16', '2026-02-01', 16, 4_000_000, 888.89), row('2026-02-01', '2026-02-10', 9, 4_000_000, 500), row('2026-02-10', '2026-03-01', 19, 5_000_000, 1_319.44)] },
    }).commitment.data!;
    expect(withCommitment).toMatchObject({ kept: true, revolving: true, undrawnOnFile: 5_000_000, difference: 0, feeAccrued: 1_819.44 });
    expect(withCommitment.atEnd).toMatchObject({ commitment: 10_000_000, drawn: 5_000_000, undrawn: 5_000_000, feeRatePct: 0.5, dayCount: 'Actual/360', term: 'Unused fee' });
    expect(withCommitment.stretches.map((stretch) => [stretch.from, stretch.through, stretch.days])).toEqual([['2026-02-01', '2026-02-09', 9], ['2026-02-10', '2026-02-28', 19]]);
  });

  it('the book tabs on a position: P&L, trial balance and journal, kept to its lines', () => {
    const build = tabs.build.data!;
    expect(tabs.pnl.data!.total).toBe(build.pnlTotal);
    const trial = tabs.trialBalance.data!;
    expect(trial.balances).toBe(true);
    // Only the accounts the position posts to.
    expect(trial.accounts.filter((row) => !row.heading).every((row) => row.opening || row.debit || row.credit || row.closing || row.lines)).toBe(true);
    const receivable = build.accounts.interestReceivable!;
    const row = trial.accounts.find((item) => item.account === receivable)!;
    expect(row.closing).toBe(build.balances.find((item) => item.key === 'interestReceivable')!.closing);
    const ledger = partsOf(view, { account: receivable }).trialBalance.data!.ledger!;
    expect(ledger).toMatchObject({ account: receivable, opening: row.opening, closing: row.closing });
    expect(tabs.journal.data!.entryCount).toBe(new Set(activity.lines.map((line) => line.entryId)).size);
  });

  it('the overview tells the GAV story from the same roll as the P&L build', () => {
    const data = tabs.overview.data!;
    const build = tabs.build.data!;
    const closing = (key: string) => build.balances.find((row) => row.key === key)!.closing;
    expect(data.value.gav).toBe(money(closing('fairValue') + closing('interestReceivable') + closing('pikReceivable')));
    expect(data.bridgeCheck).toBe(0);
    const step = (key: string) => data.bridge.find((row) => row.key === key)?.amount ?? 0;
    // The paydown relieves half the carrying value: cost 490,000 and unrealized 10,000.
    expect(step('returned')).toBe(-500_000);
    expect(step('collected')).toBe(-12_000);
    expect(step('earned')).toBe(build.balances.find((row) => row.key === 'interestReceivable')!.accrued);
    expect(data.pnl.total).toBe(build.pnlTotal);
    expect(data.pnl.return.periodPct).toBe(Math.round((build.pnlTotal / data.value.openingGav) * 1e6) / 1e4);
    expect(data.accruing).toMatchObject({ rate: '12.00% fixed', accruing: true, perDayOn: { from: '2026-02-10', face: 500_000 } });
    expect(data.accruing.perDay).toBe(money(500_000 * 0.12 / 360));
    expect(data.keyActivity.map((row) => row.date)).toEqual([...data.keyActivity.map((row) => row.date)].sort().reverse());
    expect(data.trialBalanceTies).toBe(true);
    expect(data.trialBalance.find((row) => row.account === build.accounts.interestReceivable)!.closing).toBe(closing('interestReceivable'));
  });

  it('the terms say the rate and where it came from', () => {
    expect(tabs.terms.data!.current).toMatchObject({ rate: '12.00% fixed', source: "The facility's contract", accruing: true, dayCount: 'Actual/360' });
    expect(tabs.terms.data!.terms).toHaveLength(1);
    expect(tabs.terms.data!.terms[0]).toMatchObject({ from: FROM, to: TO, days: 28 });
  });
});

describe('the facility view', () => {
  const { roll, activity } = reads([{ bookId: 'B1', result: book('B1', 1) }, { bookId: 'B2', result: book('B2', 3) }]);
  const view: AccountingFacilityView = {
    security: { id: 'S1', code: 'S1', name: 'Facility' }, basis: 'GAAP', from: FROM, to: TO, canManage: true,
    holders: [
      { bookId: 'B1', bookName: 'Fund B1', positionId: 'P1', positionName: 'Loan', canManage: true },
      { bookId: 'B2', bookName: 'Fund B2', positionId: 'P1', positionName: 'Loan', canManage: true },
    ],
    setup: { accounts: STANDARD_ACCOUNTS, accountMap: STANDARD_ACCOUNT_MAP }, rollforward: roll, segments: activity.segments,
    contracts: [{ id: 'C1', name: 'Q1 2026', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '12' } }],
    onFile: { P1: { UNFUNDED_COMMITMENT_AMOUNT: { code: 'UNFUNDED_COMMITMENT_AMOUNT', name: 'Unfunded commitment', value: 250_000 } } },
  };
  const tabs = facilityTabs(view);
  const withLedger = facilityTabs({ ...view, ledger: { lines: activity.lines, broughtForward: activity.broughtForward, accrualDays: [], lots: activity.lots, reliefs: [] } });

  it('the book tabs on a facility: every tab, and no ledger data before the ledger is read', () => {
    expect(Object.keys(tabs)).toEqual(['overview', 'global', 'accruals', 'schedule', 'positions', 'activity', 'pnl', 'ledger']);
    expect([tabs.pnl.data, tabs.ledger.data]).toEqual([null, null]);
    expect(Object.values(facilityTabs(null)).every((tab) => tab.data === null && tab.purpose)).toBe(true);
  });

  it('the Global tab sets our holders against the whole facility, read by day', () => {
    // Ours is 2.0m after the Feb 10 paydown (0.5m + 1.5m): 62.5% of a 3.2m facility, as it was of 6.4m before.
    const global = facilityTabs({
      ...view,
      ledger: { lines: activity.lines, broughtForward: activity.broughtForward, accrualDays: [], lots: activity.lots, reliefs: [], faceMoves: activity.faceMoves },
      global: {
        outstanding: { value: 3_200_000, from: '2026-02-10' },
        commitment: { value: 8_000_000, from: '2025-12-31' },
        role: { value: 'LENDER', from: '2025-12-31' },
        history: [
          { date: '2026-01-31', outstanding: 6_400_000, commitment: 8_000_000 },
          { date: FROM, outstanding: 6_400_000, commitment: 8_000_000 },
          { date: '2026-02-10', outstanding: 3_200_000, commitment: 8_000_000 },
          { date: TO, outstanding: 3_200_000, commitment: 8_000_000 },
        ],
      },
    });
    const data = global.global.data!;
    expect(data.measures).toMatchObject({ outstanding: 3_200_000, ourPar: 2_000_000, outside: 1_200_000, ourSharePct: 62.5, outsideSharePct: 37.5, undrawn: 4_800_000 });
    expect(data.holders.map((row) => [row.book, row.sharePct])).toEqual([['Fund B2', 46.88], ['Fund B1', 15.63]]);
    expect(data.series.map((row) => [row.date, row.ours, row.sharePct])).toEqual([[FROM, 4_000_000, 62.5], ['2026-02-10', 2_000_000, 62.5], [TO, 2_000_000, 62.5]]);
    expect(global.overview.data!.globalHeld).toMatchObject({ source: 'ON_FILE', ourSharePct: 62.5, outside: 1_200_000, role: 'Lender', books: 2 });
    expect(global.overview.data!.global.globalAmount).toBe(3_200_000);
    // Positions: par from global to held, each column rolling, the other lenders paid down pro rata with us.
    const parRoll = global.positions.data!.parRoll;
    expect(parRoll.columns.map((col) => col.key)).toEqual(['global', 'ours', 'holder:B1:P1', 'holder:B2:P1', 'outside']);
    const row = (key: string) => parRoll.rows.find((item) => item.key === key)!.values as Record<string, number | null>;
    expect(row('opening')).toMatchObject({ global: 6_400_000, ours: 4_000_000, outside: 2_400_000 });
    expect(row('paydowns')).toMatchObject({ ours: -2_000_000, 'holder:B1:P1': -500_000, 'holder:B2:P1': -1_500_000 });
    expect(row('globalChange')).toMatchObject({ global: -3_200_000, outside: -1_200_000 });
    expect(row('closing')).toMatchObject({ global: 3_200_000, ours: 2_000_000, outside: 1_200_000 });
    expect(row('shareOpening').ours).toBe(62.5);
    expect(row('shareClosing').ours).toBe(62.5);
    expect(parRoll.holds).toBe(true);
    expect(global.positions.data!.allocation.measures.ourSharePct).toBe(62.5);
    // Not on file: the tab still says what it would show, and the Overview says the global facility is missing.
    expect(tabs.global.data!.source).toBe('NONE');
    expect(facilityTabs({ ...view, global: { outstanding: null, commitment: null, role: null, history: [] } }).overview.data!.issues.map((issue) => issue.key)).toContain('global:none');
  });

  it('names a paydown or sale, not an add-on, when the par on file is from before face came off', () => {
    const one = reads([{ bookId: 'B1', result: book('B1', 1) }]);
    const stale = facilityTabs({
      ...view,
      holders: [view.holders[0]],
      rollforward: one.roll,
      segments: one.activity.segments,
      onFile: { P1: { FUNDED_PAR_AMOUNT: { code: 'FUNDED_PAR_AMOUNT', name: 'Funded par', value: 1_000_000 } } },
      ledger: { lines: one.activity.lines, broughtForward: one.activity.broughtForward, accrualDays: [], lots: one.activity.lots, reliefs: [] },
    });
    const breaks = stale.positions.data!.parBreaks;
    expect(breaks).toHaveLength(1);
    expect(breaks[0]).toMatchObject({ ours: 500_000, onFile: 1_000_000, difference: -500_000 });
    expect(breaks[0].likelyCause).toContain('came off the lot');
    expect(breaks[0].likelyCause).not.toContain('added');
  });

  it('the facility ledger adds up its holders across their books', () => {
    const holder = (bookId: string) => partsOf({
      bookId, bookName: `Fund ${bookId}`, basis: 'GAAP', from: FROM, to: TO, canManage: true,
      position: { id: 'P1', code: 'P1', name: 'Loan' }, security: { id: 'S1', name: 'Facility' },
      setup: { accounts: STANDARD_ACCOUNTS, accountMap: STANDARD_ACCOUNT_MAP }, rollforward: roll, activity, onFile: {},
    });
    const [one, two] = [holder('B1'), holder('B2')];
    expect(withLedger.pnl.data!.dailyTotals.reported).toBe(money(one.pnl.data!.total + two.pnl.data!.total));
    expect(withLedger.ledger.data!.trialBalance.balances).toBe(true);
    expect(withLedger.ledger.data!.trialBalance.totals.debit).toBe(money(one.trialBalance.data!.totals.debit + two.trialBalance.data!.totals.debit));
    expect(withLedger.ledger.data!.journal.entryCount).toBe(one.journal.data!.entryCount + two.journal.data!.entryCount);
    expect(withLedger.positions.data!.fairValueRoll!.positions).toHaveLength(2);
  });

  it('the total accrual is the sum of its holders, and splits by share and by contract', () => {
    const data = tabs.accruals.data!;
    expect(data.byHolder.map((row) => row.sharePct)).toEqual([25, 75]);
    expect(data.receivableRoll.interestAccrued).toBe(money(data.byHolder.reduce((sum, row) => sum + row.accrued, 0)));
    expect(money(data.byContract.reduce((sum, row) => sum + row.accrued, 0))).toBe(data.receivableRoll.interestAccrued);
    expect(data.receivableRoll.closing).toBe(money(data.byHolder.reduce((sum, row) => sum + row.receivable, 0)));
    const roll = data.receivableRoll;
    expect(money(roll.opening + roll.interestAccrued + roll.pikAccrued - roll.cashReceived - roll.pikCapitalized + roll.other)).toBe(roll.closing);
  });

  it('the overview: our share of the global facility, its rolls and activity across holders', () => {
    const rolled = facilityTabs({
      ...view,
      contracts: [
        { id: 'C0', name: 'Q4 2025', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '11', CONTRACT_EFFECTIVE_DATE: '2025-10-01', CONTRACT_END_DATE: '2026-02-14', CONTRACT_AMOUNT: '10000000' } },
        { id: 'C1', name: 'Q1 2026', attributes: { CONTRACT_BASE_RATE: 'TERM_SOFR_3M', CONTRACT_BASE_RATE_FIXING: '4.3', CONTRACT_SPREAD_BPS: '575', CONTRACT_EFFECTIVE_DATE: '2026-02-15', CONTRACT_END_DATE: '2026-05-14', CONTRACT_AMOUNT: '8000000' } },
        { id: 'C2', name: 'Unused', attributes: { CONTRACT_KIND: 'UNFUNDED', CONTRACT_EFFECTIVE_DATE: '2026-02-15' } },
      ],
      transactions: {
        entries: [
          { entryId: 'e1', date: '2026-02-10', adjustsDate: null, kind: 'EVENT', status: 'COMPUTED', eventId: 'x1', description: 'Paydown', positionId: 'P1', byRole: { CASH: 500_000 }, causes: null, event: { typeCode: 'PAYDOWN', effectiveDate: '2026-02-10', settleDate: null, amount: 500_000, face: 500_000, currency: 'USD', sourceKind: 'TEST', sourceLabel: null } },
          { entryId: 'e2', date: '2026-02-10', adjustsDate: null, kind: 'EVENT', status: 'COMPUTED', eventId: 'x2', description: 'Paydown', positionId: 'P1', byRole: { CASH: 1_500_000 }, causes: null, event: { typeCode: 'PAYDOWN', effectiveDate: '2026-02-10', settleDate: null, amount: 1_500_000, face: 1_500_000, currency: 'USD', sourceKind: 'TEST', sourceLabel: null } },
        ],
        accruals: [],
        reliefs: [],
      },
      eventTypes: [],
    }).overview.data!;
    expect(rolled.global).toMatchObject({ par: 2_000_000, unfunded: 500_000, commitment: 2_500_000, globalAmount: 8_000_000, ourSharePct: 25, holders: 2, books: 2 });
    expect(rolled.contractInForce).toMatchObject({ name: 'Q1 2026', rate: 'TERM_SOFR_3M (4.3%) + 575 bps' });
    expect(rolled.nextRoll).toMatchObject({ date: '2026-05-14', what: 'Q1 2026 ends' });
    expect(rolled.keyActivity[0]).toMatchObject({ date: '2026-02-15', type: 'Contract roll', what: 'Q4 2025 to Q1 2026', globalChange: -2_000_000 });
    expect(rolled.allInRatePct).toBe(12);
    expect(rolled.keyActivity.find((row) => row.type === 'PAYDOWN')).toMatchObject({ date: '2026-02-10', face: 2_000_000, cash: 2_000_000, holders: 1 });
    expect(rolled.holders.map((row) => row.sharePct)).toEqual([25, 75]);
    expect(rolled.measures.gav).toBe(money(rolled.holders.reduce((sum, row) => sum + row.gav, 0)));
  });

  it('assets and liabilities: totals tie to the holders, and open items list unfunded commitments', () => {
    const data = tabs.positions.data!;
    expect(data.measures.par).toBe(2_000_000);
    expect(data.measures.fairValue).toBe(money(data.holders.reduce((sum, holder) => sum + holder.assets.fairValue, 0)));
    expect(data.openItems.filter((item) => item.kind === 'Unfunded commitment')).toHaveLength(2);
    expect(tabs.accruals.data!.terms.contracts[0]).toMatchObject({ id: 'C1', CONTRACT_FIXED_RATE: '12' });
  });

  it('accrual terms leave out a contract a rollback cancelled', () => {
    const cancelled = { id: 'C9', name: 'Rolled back', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '14', CONTRACT_STATUS: 'CANCELLED' } };
    const listed = facilityTabs({ ...view, contracts: [...view.contracts, cancelled] }).accruals.data!.terms.contracts;
    expect(listed.map((row) => row.id)).toEqual(['C1']);
  });
});

describe('helpers', () => {
  it('cuts a stretch that runs past the period by its days inside', () => {
    expect(segmentInside({ startsOn: '2026-01-20', endsOn: '2026-02-10', days: 21, cash: 2100, pik: 0 }, FROM, TO)).toEqual({ days: 9, cash: 900, pik: 0 });
  });
  it('says a floating rate with no fixing plainly', () => {
    expect(rateText({ kind: 'FLOATING', index: 'TERM_SOFR_3M', indexRate: null, spread: 0.0575, allInRate: null, pikRate: 0, note: null })).toBe('Term SOFR 3 month (no fixing) + 5.75%');
  });
});
