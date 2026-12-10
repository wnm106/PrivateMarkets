import { describe, expect, it } from 'vitest';
import { computeRun, eventsToRecord, type RunInputs, type Setup } from './run';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES, STANDARD_ROLES } from './standard-setup';
import { money } from './money';
import { accountingTabs, ACCOUNTING_TAB_KEYS, ACCOUNTING_TAB_MOVED, bookParts, type AccountingBookView } from './tabs';
import type { LedgerLine } from './reports';
import { FLAG_MEANINGS, FLAG_TITLES, flagTitle } from './book-stories';
import { BLOCKING_FLAG_KINDS } from './types';

// A fund with one loan and a credit facility with no rate on file: the book's seven stories.
const setup: Setup = {
  bases: STANDARD_BASES, eventTypes: STANDARD_EVENT_TYPES, accounts: STANDARD_ACCOUNTS, accountMap: STANDARD_ACCOUNT_MAP,
  rules: STANDARD_POSTING_RULES, policies: [], roles: STANDARD_ROLES.map((code) => ({ code, label: code })),
};
const recorded = eventsToRecord({
  openings: [{ positionId: 'P1', bookId: 'B1', date: '2025-12-31', face: 1000, cost: 980, currency: 'USD' }],
  flows: [
    { id: 'f1', code: 'CF1', positionId: 'P1', bookId: 'B1', date: '2026-02-10', type: 'INTEREST', amount: 25, currency: 'USD' },
    { id: 'f2', code: 'CF2', positionId: 'P1', bookId: 'B1', date: '2026-02-12', type: 'REPAYMENT', amount: 500, currency: 'USD' },
  ],
}, STANDARD_EVENT_TYPES);
const events = [
  ...recorded.events.map((event) => ({
    id: event.key, typeCode: event.typeCode, bookId: 'B1', positionId: event.positionId, effectiveDate: event.effectiveDate,
    settleDate: event.settleDate, amount: event.amount, face: event.face, currency: event.currency,
    source: { kind: event.sourceKind, id: event.sourceId, label: event.sourceLabel },
  })),
  { id: 'd1', typeCode: 'BORROWING_DRAW', bookId: 'B1', positionId: 'F1', effectiveDate: '2026-02-05', settleDate: '2026-02-05', amount: 360, face: null, currency: 'USD', source: { kind: 'CASH_FLOW', id: 'd1', label: 'Draw' } },
];
const inputs: RunInputs = {
  clientId: 'C1', bookId: 'B1', basis: 'CASH', lockedThrough: null, setup,
  coverage: [{ basis: 'CASH', positionId: null, mode: 'SHADOW', startsOn: '2026-01-01' }], events, posted: [],
};

const view = (overrides: Partial<AccountingBookView> = {}): AccountingBookView => {
  const run = computeRun(inputs);
  const lines: LedgerLine[] = run.entries.flatMap((entry) => entry.lines.map((line) => ({
    entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: entry.adjustsDate, kind: entry.kind, status: 'COMPUTED' as const,
    eventId: entry.eventId, description: entry.description, account: line.account, positionId: line.positionId, cause: line.cause, amount: line.amount,
  })));
  return {
    bookId: 'B1', bookName: 'Fund One', basis: 'CASH', from: '2026-02-01', to: '2026-02-28', lockedThrough: '2026-01-31', canManage: true,
    eventsSinceRun: 0, setup, coverage: inputs.coverage, locks: [],
    lastRun: { id: 'r1', finishedAt: '2026-02-28T10:00:00Z', events: events.length, entries: run.entries.length, adjustments: 0, flags: [], skipped: [] },
    runs: [],
    broughtForward: [{ account: '1200', amount: 980 }, { account: '3000', amount: -980 }],
    lines: lines.filter((line) => line.accountingDate >= '2026-02-01'),
    lots: run.lots, reliefs: run.reliefs,
    positions: { P1: { code: 'POS1', name: 'Term loan A' }, F1: { code: 'CF', name: 'Credit facility' } },
    rollforward: { basis: 'CASH', from: '2026-02-01', to: '2026-02-28', opening: [], moves: [{ bookId: 'B1', positionId: 'F1', account: '2200', cause: 'BORROWED', amount: -360 }], faceOpening: [], faceMoves: [], books: [] },
    borrowings: {
      segments: [{ facilityId: 'F1', startsOn: '2026-02-05', endsOn: '2026-03-01', days: 24, drawn: 360, charged: 360, commitment: 1000, undrawn: 640, index: null, indexRate: null, spread: null, allInRate: null, dayCount: 'ACT_360', yearFraction: 24 / 360, interest: 0, feeRate: null, fee: 0, contractId: null, termLabel: 'No terms on file', note: null }],
      sweeps: [],
      events: [{ id: 'd1', typeCode: 'BORROWING_DRAW', facilityId: 'F1', effectiveDate: '2026-02-05', amount: 360, currency: 'USD', source: { kind: 'CASH_FLOW', id: 'd1', label: 'Draw' } }],
    },
    ...overrides,
  };
};

describe("a book's stories", () => {
  it('publishes eight tabs and Fund, and old tab keys land on the tab that tells their story', () => {
    expect(ACCOUNTING_TAB_KEYS).toEqual(['overview', 'close', 'positions', 'activity', 'pnl', 'financing', 'statements', 'fund', 'ledger']);
    for (const target of Object.values(ACCOUNTING_TAB_MOVED)) expect(ACCOUNTING_TAB_KEYS).toContain(target.tab);
  });

  it('lays out the statements so they tie to the Overview', () => {
    const tabs = accountingTabs(view());
    const statements = tabs.statements.data!;
    expect(statements.measures.netAssets).toBe(tabs.overview.data!.measures.nav);
    const changes = statements.statements.changesInNetAssets.rows.map((row) => row.amounts[0] as number);
    expect(money(changes[0] + changes[1] + changes[2])).toBe(changes[3]);
    expect(statements.statements.scheduleOfInvestments.rows.at(-1)!.label).toMatch(/^Total investments/);
    expect(statements.standingKey).toBe('OPEN');
  });

  it('ties NAV to the trial balance and bridges it', () => {
    const tabs = accountingTabs(view());
    const overview = tabs.overview.data!;
    const b = overview.balanceSheet;
    expect(overview.measures.nav).toBe(money(b.assets - b.borrowings - b.payables));
    expect(overview.measures.borrowings).toBe(360);
    expect(money(overview.navBridge.opening + overview.navBridge.steps.reduce((sum, step) => sum + step.amount, 0))).toBe(overview.navBridge.closing);
  });

  it('raises the facility with no rate, and prices the missing terms on the end-day balance', () => {
    const tabs = accountingTabs(view());
    expect(tabs.overview.data!.issues.find((issue) => issue.tab === 'financing')?.title).toMatch(/no rate on file/);
    const financing = tabs.financing.data!;
    const days = 28;
    expect(financing.missingTerms!.map((row) => row.ratePct)).toEqual([5, 6, 7]);
    expect(financing.missingTerms![0].expense).toBe(money((360 * 0.05 * days) / 360));
    expect(tabs.close.data!.checklist.find((row) => row.key === 'terms')?.pass).toBe(false);
  });

  it('suggests the last month end as the lock only when the run is current and nothing blocks', () => {
    const at = (overrides: Partial<AccountingBookView>) => accountingTabs(view({ to: '2026-03-10', ...overrides })).close.data!.timeline!.suggestedLock;
    expect(at({})).toBe('2026-02-28');
    expect(at({ eventsSinceRun: 2 })).toBeNull();
    expect(at({ lockedThrough: '2026-02-28' })).toBeNull();
  });

  it('hands each part view its own figures back out of the tabs', () => {
    const parts = bookParts(accountingTabs(view()));
    expect(parts.trialBalance.data!.balances).toBe(true);
    expect(parts.borrowings.data).not.toBeNull();
    expect(parts.coverage.data!.rows[0]).toMatchObject({ mode: 'Shadow' });
  });
});

describe('flag titles', () => {
  it('names every kind in plain words, and never shows a code as a title', () => {
    for (const [kind, title] of Object.entries(FLAG_TITLES)) {
      expect(title, kind).not.toMatch(/_|^[A-Z ]+$/);
      expect(title.length, kind).toBeLessThanOrEqual(48);
    }
    for (const kind of [...BLOCKING_FLAG_KINDS, ...Object.keys(FLAG_MEANINGS)]) expect(FLAG_TITLES[kind as keyof typeof FLAG_TITLES], kind).toBeTruthy();
    expect(flagTitle('SOME_NEW_KIND')).toBe('Some new kind');
  });
});
