import { describe, expect, it } from 'vitest';
import { positionAccrualTerms } from './accruals';
import { computeLedger } from './ledger';
import { LOT_TAB_KEYS, lotTabs } from './lot-tabs';
import { money } from './money';
import { positionParts, positionTabs, type AccountingPositionView, type ActivityData, type SegmentRow } from './position-tabs';
import { setupTabs } from './setup-tabs';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent, PolicyRow } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const FROM = '2026-02-01';
const TO = '2026-02-28';
const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null, kind = 'TEST'): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind, id: null },
});
const terms = positionAccrualTerms({
  positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon: null, nonAccrual: false, maturity: '2027-01-01', security: null,
  contracts: [{ id: 'C1', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '10', CONTRACT_DAY_COUNT: 'ACT_360' } }],
});

/** A position with an opening lot at a discount, a purchase and a sale, run through the ledger and read as the database would. */
function view(policies: PolicyRow[] = []): AccountingPositionView {
  const result = computeLedger({
    basis: gaap, bookId: 'B1', policies, rules: STANDARD_POSTING_RULES, eventTypes: STANDARD_EVENT_TYPES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    events: [
      event('open:B1:P1', 'OPENING', '2025-12-31', 980_000, 1_000_000, 'OPENING_BALANCE'),
      event('cf:buy', 'BUY', '2026-01-15', 495_000, 500_000),
      event('cf:sell', 'SELL', '2026-02-10', 600_000, 600_000),
    ],
    accrual: { from: '2026-01-01', through: TO, terms: new Map([['P1', terms]]), market: { curves: [], flat: null } },
  });
  const activity: ActivityData = {
    lines: result.entries.filter((entry) => entry.accountingDate >= FROM).flatMap((entry) => entry.lines.map((line) => ({
      bookId: 'B1', entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: null, kind: entry.kind, status: 'COMPUTED', eventId: entry.eventId,
      description: entry.description, account: line.account, role: line.role, positionId: line.positionId!, lotId: line.lotId, cause: line.cause, amount: line.amount,
    }))),
    segments: result.segments.filter((segment) => segment.startsOn <= TO && segment.endsOn > FROM).map((segment) => ({ ...segment, bookId: 'B1' }) as SegmentRow),
    faceMoves: result.faceMoves.map((move) => ({ ...move, bookId: 'B1' })),
    lots: result.lots.map((lot) => ({ ...lot, bookId: 'B1' })),
    reliefs: result.reliefs.map((relief) => ({ ...relief, bookId: 'B1' })),
    amortization: result.amortization.map((row) => ({ ...row, bookId: 'B1' })),
    events: [],
  };
  return {
    bookId: 'B1', bookName: 'Fund', basis: 'GAAP', from: FROM, to: TO, canManage: true,
    position: { id: 'P1', code: 'P1', name: 'Loan' }, security: null,
    setup: { accounts: STANDARD_ACCOUNTS, accountMap: STANDARD_ACCOUNT_MAP, policies, bases: STANDARD_BASES },
    rollforward: { basis: 'GAAP', from: FROM, to: TO, opening: [], moves: [], faceOpening: [], faceMoves: [], books: [] },
    activity, onFile: {},
  };
}

describe("a tax lot's own views", () => {
  it('lists everything applied to the lot, and it adds up to the lot as the ledger holds it', () => {
    const tabs = lotTabs(view(), 'open:B1:P1');
    expect(Object.keys(tabs)).toEqual(LOT_TAB_KEYS);
    const activity = tabs.activity.data!;
    expect(activity.rows.map((row) => row.what)).toEqual(['Opening balance', 'Discount accreted', 'Discount accreted', 'Sale', 'Discount accreted']);
    expect(activity.unexplained).toEqual({ face: 0, cost: 0, amortized: 0 });
    const sale = activity.rows.find((row) => row.what === 'Sale')!;
    expect(sale).toMatchObject({ face: -600_000, method: 'First in, first out' });
    expect(sale.gain).toBe(money(600_000 + sale.cost + sale.amortization));
    expect(activity.rows.at(-1)!.faceAfter).toBe(400_000);
  });

  it("shows the period's accretion and where the lot falls in the relief order", () => {
    const tabs = lotTabs(view(), 'open:B1:P1');
    expect(tabs.income.data!.amortized).toBeGreaterThan(0);
    expect(tabs.income.data!.amortization.every((row) => row.method === 'Effective interest')).toBe(true);
    expect(tabs.relief.data!.onSale).toMatchObject({ choice: 'First in, first out', setFor: 'Default', place: 1, of: 2 });
    expect(tabs.relief.data!.onPaydown.place).toBeNull();
    const lifo = lotTabs(view([{ basis: 'GAAP', key: 'LOT_RELIEF', value: 'LIFO', bookId: 'B1', positionId: null, validFrom: '1900-01-01' }]), 'open:B1:P1');
    expect(lifo.relief.data!.onSale).toMatchObject({ choice: 'Last in, first out', setFor: 'Book', place: 1, of: 1 });
    // Last in, first out emptied the purchase first, so the opening lot is the one left.
    expect(lifo.activity.data!.rows.find((row) => row.what === 'Sale')!.face).toBe(-100_000);
  });

  it("is empty for a lot the position does not hold, and the position's tax lots carry the methods", () => {
    expect(lotTabs(view(), 'nope').activity.data).toBeNull();
    const lots = positionParts(positionTabs(view())).lots.data!;
    expect(lots.methods.map((row) => row.choice)).toEqual(['First in, first out', 'Pro rata', 'Effective interest', 'Prospective']);
    expect(lots.lots[0]).toMatchObject({ open: true, term: 'Short-term', amortizationMethod: 'Effective interest' });
    expect(lots.lots[0].amortizedCost).toBe(money(lots.lots[0].cost + lots.lots[0].amortized));
  });
});

describe('the Setup views', () => {
  const setup = {
    bases: STANDARD_BASES, eventTypes: STANDARD_EVENT_TYPES, accounts: STANDARD_ACCOUNTS, accountMap: STANDARD_ACCOUNT_MAP, rules: STANDARD_POSTING_RULES,
    policies: [{ basis: 'GAAP', key: 'LOT_RELIEF', value: 'LOWEST_TAX', bookId: null, positionId: null, validFrom: '2026-01-01' }],
    roles: [{ code: 'CASH', label: 'Cash' }, { code: 'INVESTMENT_AMORTIZATION', label: 'Accumulated amortization' }],
  };
  const tabs = setupTabs({ clientId: 'C', canManage: true, setup, names: {}, books: [] });

  it('shows the chart in order under its headings, with the roles that post to each account', () => {
    const accounts = tabs.accounts.data!.accounts;
    expect(accounts[0]).toMatchObject({ account: '1', heading: true, level: 0 });
    expect(accounts.find((row) => row.account === '1210')).toMatchObject({ level: 2, control: true, roles: ['Accumulated amortization'] });
  });

  it('shows each event type as lines on each basis, and the policies in force', () => {
    const sell = tabs.rules.data!.eventTypes.find((row) => row.eventType === 'SELL')!;
    const onGaap = sell.byBasis.find((row) => row.basis === 'GAAP')!;
    expect(onGaap.lines.some((line) => line.amount === 'Amortization relieved' && line.account === '1210')).toBe(true);
    const gaapPolicies = tabs.policies.data!.byBasis.find((row) => row.basis === 'GAAP')!.inForce;
    expect(gaapPolicies.find((row) => row.key === 'LOT_RELIEF')).toMatchObject({ choice: 'Lowest tax', setFor: 'Client' });
    expect(tabs.policies.data!.byBasis.find((row) => row.basis === 'CASH')!.inForce.find((row) => row.key === 'AMORTIZATION_METHOD')!.applies).toBe(false);
  });
});
