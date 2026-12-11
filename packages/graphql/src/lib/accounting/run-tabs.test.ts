import { describe, expect, it } from 'vitest';
import { heldBetween } from './store';
import { computeRun, coverageOn, eventsToRecord, type RunInputs, type Setup } from './run';
import {
  STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES, STANDARD_ROLES,
} from './standard-setup';
import { money } from './money';
import { accountingBooksTab, accountingTabs, ACCOUNTING_TAB_KEYS, bookParts, type AccountingBookView } from './tabs';
import type { LedgerLine } from './reports';

const setup: Setup = {
  bases: STANDARD_BASES,
  eventTypes: STANDARD_EVENT_TYPES,
  accounts: STANDARD_ACCOUNTS,
  accountMap: STANDARD_ACCOUNT_MAP,
  rules: STANDARD_POSTING_RULES,
  policies: [],
  roles: STANDARD_ROLES.map((code) => ({ code, label: code })),
};

const recorded = eventsToRecord({
  openings: [{ positionId: 'P1', bookId: 'B1', date: '2025-12-31', face: 1000, cost: 980, currency: 'USD' }],
  flows: [
    { id: 'f1', code: 'CF1', positionId: 'P1', bookId: 'B1', date: '2026-01-20', type: 'INTEREST', amount: 25, currency: 'USD' },
    { id: 'f2', code: 'CF2', positionId: 'P1', bookId: 'B1', date: '2026-02-10', type: 'REPAYMENT', amount: 500, currency: 'USD' },
    { id: 'f3', code: 'CF3', positionId: 'P2', bookId: 'B1', date: '2026-02-11', type: 'INTEREST', amount: 7, currency: 'USD' },
  ],
}, STANDARD_EVENT_TYPES);

const asEvents = () => recorded.events.map((event) => ({
  id: event.key, typeCode: event.typeCode, bookId: 'B1', positionId: event.positionId, effectiveDate: event.effectiveDate,
  settleDate: event.settleDate, amount: event.amount, face: event.face, currency: event.currency,
  source: { kind: event.sourceKind, id: event.sourceId, label: event.sourceLabel },
}));

const inputs = (overrides: Partial<RunInputs> = {}): RunInputs => ({
  clientId: 'C1', bookId: 'B1', basis: 'CASH', lockedThrough: null, setup,
  coverage: [{ basis: 'CASH', positionId: null, mode: 'SHADOW', startsOn: '2026-01-01' }],
  events: asEvents(), posted: [], ...overrides,
});

describe('a run', () => {
  it('records an opening and each cash flow, keyed for idempotence', () => {
    expect(recorded.events.map((event) => [event.key, event.typeCode])).toEqual([
      ['open:B1:P1', 'OPENING'], ['cf:f1', 'INTEREST'], ['cf:f2', 'PAYDOWN'], ['cf:f3', 'INTEREST'],
    ]);
  });

  it('computes every event and leaves out a position taken out of coverage', () => {
    const run = computeRun(inputs());
    expect(run.eventCount).toBe(4);
    expect(run.flags).toEqual([]);
    expect(run.reliefs[0]).toMatchObject({ cost: 490, gain: 10 });

    const narrowed = computeRun(inputs({ coverage: [...inputs().coverage, { basis: 'CASH', positionId: 'P2', mode: 'REPORTING_ONLY', startsOn: '2026-01-01' }] }));
    expect(narrowed.eventCount).toBe(3);
    expect(coverageOn(inputs().coverage, 'CASH').book?.mode).toBe('SHADOW');
  });

  it('keeps locked days out and books a changed locked day as an adjustment', () => {
    const first = computeRun(inputs());
    const posted = first.entries.filter((entry) => entry.accountingDate <= '2026-01-31')
      .flatMap((entry) => entry.lines.map((line) => ({ ...line, accountingDate: entry.accountingDate, adjustsDate: entry.adjustsDate })));
    const changed = asEvents().map((event) => (event.id === 'cf:f1' ? { ...event, amount: 26 } : event));
    const run = computeRun(inputs({ lockedThrough: '2026-01-31', posted, events: changed }));
    expect(run.entries.every((entry) => entry.accountingDate > '2026-01-31')).toBe(true);
    expect(run.adjustments).toBe(1);
    expect(run.entries.find((entry) => entry.kind === 'PRIOR_DAY')).toMatchObject({ accountingDate: '2026-02-01', adjustsDate: '2026-01-20' });
  });
});

describe('heldBetween', () => {
  const rel = (validFrom: string | null, validTo: string | null) => ({ parent_entity_id: 'P', child_entity_id: 'B', valid_from: validFrom, valid_to: validTo, system_from: null, system_to: null });
  it('counts a position held at any time in the window', () => {
    const now = new Date().toISOString();
    expect(heldBetween(rel('2026-02-01', '2026-02-20'), '2025-12-31', '2026-06-30', now)).toBe(true);
    expect(heldBetween(rel('2025-01-01', '2025-06-30'), '2025-12-31', '2026-06-30', now)).toBe(false);
    expect(heldBetween(rel('2026-07-01', null), '2025-12-31', '2026-06-30', now)).toBe(false);
  });
});

describe('the Accounting tabs', () => {
  const view = (): AccountingBookView => {
    const run = computeRun(inputs());
    const lines: LedgerLine[] = run.entries.flatMap((entry) => entry.lines.map((line) => ({
      entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: entry.adjustsDate, kind: entry.kind,
      status: entry.accountingDate <= '2026-01-31' ? 'POSTED' as const : 'COMPUTED' as const, eventId: entry.eventId,
      description: entry.description, account: line.account, positionId: line.positionId, cause: line.cause, amount: line.amount,
    })));
    return {
      bookId: 'B1', bookName: 'Fund One', basis: 'CASH', from: '2026-02-01', to: '2026-02-28', lockedThrough: '2026-01-31', canManage: true,
      eventsSinceRun: 0, setup, coverage: inputs().coverage, locks: [],
      lastRun: { id: 'r1', finishedAt: '2026-02-28T10:00:00Z', events: 4, entries: run.entries.length, adjustments: 0, flags: [], skipped: [] },
      runs: [],
      broughtForward: [{ account: '1200', amount: 980 }, { account: '3000', amount: -980 }, { account: '1000', amount: 25 }, { account: '4000', amount: -25 }],
      lines: lines.filter((line) => line.accountingDate >= '2026-02-01'),
      lots: run.lots, reliefs: run.reliefs,
      positions: { P1: { code: 'POS1', name: 'Term loan A' } },
    };
  };

  it('publishes every tab, with data null before the book loads', () => {
    const empty = accountingTabs(null);
    expect(Object.keys(empty)).toEqual(ACCOUNTING_TAB_KEYS);
    expect(Object.values(empty).every((tab) => tab.data === null && tab.purpose && tab.howToRead)).toBe(true);
  });

  it('tells the story of the period', () => {
    const published = accountingTabs(view());
    expect(Object.keys(published)).toEqual(ACCOUNTING_TAB_KEYS);
    const tabs = bookParts(published);
    expect(tabs.pnl.data!.total).toBe(17); // gain 10 on the paydown, interest 7
    expect(tabs.pnl.data!.byCause).toEqual({ 'Interest income': 7, 'Realized gain': 10 });
    expect(tabs.trialBalance.data!.balances).toBe(true);
    expect(tabs.trialBalance.data!.accounts.find((row) => row.account === '1200')?.closing).toBe(490);
    expect(tabs.trialBalance.data!.accounts.find((row) => row.account === '12')).toMatchObject({ heading: true, closing: 490 });
    expect(bookParts(accountingTabs(view(), { account: '1200' })).trialBalance.data!.ledger).toMatchObject({ account: '1200', closing: 490 });
    expect(tabs.lots.data!.positions[0]).toMatchObject({ position: 'Term loan A', face: 500, cost: 490, realizedGain: 10 });
    expect(tabs.today.data!.nextStep).toBe('Ready to lock through 2026-02-01 or later.');
    expect(tabs.journal.data!.computed).toBe(2);
    expect(tabs.coverage.data!.rows[0]).toMatchObject({ position: 'Whole book', mode: 'Shadow' });
    // The stories: NAV from the trial balance, the cash bridge tied to cash, the checklist.
    // With no roll-forward read the Overview waits for it; the ledger's stories still tell.
    expect(published.overview.data).toBeNull();
    const overview = accountingTabs({ ...view(), rollforward: { basis: 'CASH', from: '2026-02-01', to: '2026-02-28', opening: [], moves: [], faceOpening: [], faceMoves: [], books: [] } } as AccountingBookView).overview.data!;
    expect(overview.measures.nav).toBe(money(overview.balanceSheet.assets - overview.balanceSheet.borrowings - overview.balanceSheet.payables));
    expect(overview.navBridge.closing).toBe(overview.measures.nav);
    expect(money(overview.navBridge.opening + overview.navBridge.steps.reduce((sum, step) => sum + step.amount, 0))).toBe(overview.navBridge.closing);
    expect(published.activity.data).toBeNull(); // no transactions read
    expect(published.close.data!.checklist.find((row) => row.key === 'trial')?.pass).toBe(true);
    expect(published.ledger.data!.ties.every((row) => row.difference === 0)).toBe(true);
  });

  it('the books tab counts what is accounted for', () => {
    expect(accountingBooksTab(null).data).toBeNull();
    const tab = accountingBooksTab([{ bookId: 'B1', bookCode: 'F1', bookName: 'Fund One', basis: 'CASH', mode: 'SHADOW', startsOn: '2026-01-01', lockedThrough: null, positionOverrides: 0, lastRun: null, eventsSinceRun: 0, canManage: true }]);
    expect(tab.data).toMatchObject({ accounted: 1, reportedOnly: 0 });
  });

  it('the books tab lists a fund once, its bases rolled up', () => {
    const base = { bookId: 'B1', bookCode: 'F1', bookName: 'Fund One', startsOn: '2026-01-01', positionOverrides: 0, canManage: true };
    const tab = accountingBooksTab([
      { ...base, basis: 'CASH', mode: 'SHADOW', lockedThrough: '2026-11-30', closedThrough: '2026-11-30', lastRun: { finishedAt: '2026-12-08T10:00:00Z', flags: 1, events: 1, entries: 1 } as never, eventsSinceRun: 2 },
      { ...base, basis: 'GAAP', mode: 'BOOK_OF_RECORD', lockedThrough: '2026-10-31', closedThrough: '2026-10-31', lastRun: { finishedAt: '2026-12-09T10:00:00Z', flags: 2, events: 1, entries: 1 } as never, eventsSinceRun: 3 },
    ], 0, '2026-12-10');
    const funds = tab.data!.funds;
    expect(funds).toHaveLength(1);
    expect(funds[0]).toMatchObject({ bases: ['CASH', 'GAAP'], coverage: 'Book of record', lockedThrough: '2026-10-31', lastRun: '2026-12-09T10:00:00Z', flags: 3, eventsSinceRun: 5 });
    expect(funds[0].close).toMatchObject({ closedThrough: 'October 2026', basisFurthestBehind: 'GAAP', line: 'GAAP: November 2026 is open.' });
    expect(tab.data!.close).toMatchObject({ toClose: 1, closed: 0 });
  });
});
