import { describe, expect, it } from 'vitest';
import { flagOn, planInterestShortfall, planNonAccrual } from './interest-shortfalls';
import { NON_ACCRUAL_DAYS, workflowInbox, type InboxInput, type PaymentDue } from './workflow-inbox';
import { impactOf } from './workflow-tabs';
import type { Holding } from './workflows';
import type { AccountingBookSummary } from './tabs';

const holding = (gaap: { receivable: number; reserve?: number }, cash = true): Holding => ({
  bookId: 'B1', bookName: 'Halyard SCF II', bookCode: 'HSCF2', positionId: 'P1', positionName: 'Atlas term loan', securityId: 'S1',
  securityName: 'Atlas Industrial Rentals', securityCode: 'ATLAS', currency: 'USD', face: 10_000_000,
  bases: [
    { basis: 'GAAP', face: 10_000_000, cost: 9_800_000, amortization: 50_000, unrealized: 0, interestReceivable: gaap.receivable, interestReserve: gaap.reserve ?? 0 },
    ...(cash ? [{ basis: 'CASH', face: 10_000_000, cost: 9_800_000, amortization: 0, unrealized: 0, interestReceivable: 0, interestReserve: 0 }] : []),
  ],
});
const shortfall = (extra: Partial<Parameters<typeof planInterestShortfall>[0]> = {}) => ({
  bookId: 'B1', positionId: 'P1', date: '2026-12-10', amount: 40_000, action: 'WRITE_OFF' as const, reason: 'Borrower paid 60% of the coupon; agreed settlement', ...extra,
});

describe('write off, reserve and release interest', () => {
  it('writes one cash flow and takes the interest out of income on the bases that accrue', () => {
    const plan = planInterestShortfall(shortfall(), holding({ receivable: 100_000 }));
    expect(plan.blocking).toEqual([]);
    expect(plan.flows).toHaveLength(1);
    expect(plan.flows[0]).toMatchObject({ type: 'INTEREST_WRITE_OFF', amount: 40_000, face: null, date: '2026-12-10' });
    expect(plan.effects).toEqual([expect.objectContaining({ basis: 'GAAP', accruedInterest: -40_000, income: -40_000 })]);
    expect(plan.warnings.join(' ')).toContain('CASH carries no interest receivable');
    expect(impactOf(plan).map((row) => row.key)).toEqual(['accruedInterest', 'income']);
  });

  it('reserves without touching the receivable, and releases only what is held', () => {
    const reserve = planInterestShortfall(shortfall({ action: 'RESERVE' }), holding({ receivable: 100_000 }));
    expect(reserve.flows[0].type).toBe('INTEREST_RESERVE');
    expect(reserve.effects[0]).toMatchObject({ accruedInterest: 0, income: -40_000 });
    const release = planInterestShortfall(shortfall({ action: 'RELEASE', amount: 10_000 }), holding({ receivable: 100_000, reserve: 25_000 }));
    expect(release.flows[0].type).toBe('INTEREST_RESERVE_RELEASE');
    expect(release.effects[0]).toMatchObject({ income: 10_000 });
    expect(planInterestShortfall(shortfall({ action: 'RELEASE', amount: 30_000 }), holding({ receivable: 100_000, reserve: 25_000 })).blocking[0]).toContain('the reserve holds 25,000.00');
  });

  it('stops a write-off above the receivable, one with no reason, and one on a position with nothing accrued', () => {
    expect(planInterestShortfall(shortfall({ amount: 150_000 }), holding({ receivable: 100_000 })).blocking[0]).toContain('less than 150,000.00');
    expect(planInterestShortfall(shortfall({ reason: ' ' }), holding({ receivable: 100_000 })).blocking).toContain('Say why, for the audit trail.');
    expect(planInterestShortfall(shortfall(), holding({ receivable: 0 })).blocking[0]).toContain('carries no interest receivable');
    expect(planInterestShortfall(shortfall(), null).blocking).toContain('Pick a position the fund holds on the day.');
  });

  it('warns that a write-off leaves a reserve standing', () => {
    expect(planInterestShortfall(shortfall(), holding({ receivable: 100_000, reserve: 40_000 })).warnings.join(' ')).toContain('Release it as well');
  });
});

describe('non-accrual', () => {
  const input = (action: 'ON' | 'OFF') => ({ bookId: 'B1', positionId: 'P1', date: '2026-11-01', action, reason: 'Missed two payments; in forbearance talks' });

  it('writes the dated flag and shows the unpaid accrued it reverses', () => {
    const plan = planNonAccrual(input('ON'), holding({ receivable: 85_000 }), { on: false, raw: 'false' });
    expect(plan.blocking).toEqual([]);
    expect(plan.flows).toEqual([]);
    expect(plan.changes).toEqual([{ entityId: 'P1', entityName: 'Atlas term loan', attributeCode: 'IS_NON_ACCRUAL', before: 'false', after: 'true', validFrom: '2026-11-01' }]);
    expect(plan.effects).toEqual([expect.objectContaining({ basis: 'GAAP', accruedInterest: -85_000, income: -85_000 })]);
  });

  it('takes a position off, and refuses a state it is already in', () => {
    const off = planNonAccrual(input('OFF'), holding({ receivable: 0 }), { on: true, raw: 'Yes' });
    expect(off.changes[0]).toMatchObject({ before: 'Yes', after: 'false' });
    expect(off.effects).toEqual([]);
    expect(planNonAccrual(input('ON'), holding({ receivable: 1 }), { on: true, raw: 'true' }).blocking[0]).toContain('already on non-accrual');
    expect(planNonAccrual(input('OFF'), holding({ receivable: 1 }), { on: false, raw: null }).blocking[0]).toContain('is not on non-accrual');
  });

  it('reads a flag as on from true, yes or 1', () => {
    expect(['true', 'Yes', 'Y', '1', ' TRUE '].every(flagOn)).toBe(true);
    expect(['false', 'No', '', null, '0'].some(flagOn)).toBe(false);
  });
});

describe('Inbox: interest short or unpaid', () => {
  const book = (bookId: string, name: string): AccountingBookSummary => ({
    bookId, bookCode: bookId, bookName: name, basis: 'GAAP', mode: 'SHADOW', startsOn: '2025-12-31', lockedThrough: null, positionOverrides: 0,
    lastRun: { finishedAt: '2026-12-07T08:00:00Z', events: 10, entries: 20, adjustments: 0, flags: 0 }, eventsSinceRun: 0, canManage: true,
  });
  const due = (extra: Partial<PaymentDue>): PaymentDue => ({
    bookId: 'B1', bookName: 'Halyard SCF II', positionId: 'P1', positionName: 'Atlas', securityName: 'Atlas Industrial Rentals', basis: 'GAAP',
    payDate: '2026-11-30', accrued: 100_000, received: 60_000, owed: 40_000, status: 'SHORT', ...extra,
  });
  const input = (paymentsDue: PaymentDue[]): InboxInput => ({
    date: '2026-12-10', books: [book('B1', 'Halyard SCF II')], facilities: [], contracts: [], rolls: [], receivables: [], batches: [], paymentsDue,
  });

  it('shows a short payment with what is still owed and a step to write it off or reserve it', () => {
    const inbox = workflowInbox(input([due({}), due({ basis: 'CASH', owed: 999 })]));
    expect(inbox.attention).toHaveLength(1);
    expect(inbox.attention[0]).toMatchObject({
      signal: 'INTEREST_SHORT', label: 'Interest short', amount: 40_000, due: '2026-11-30 · 10 days late', daysLeft: -10,
      next: { label: 'Write off or reserve', target: { kind: 'workflow', workflow: 'INTEREST_SHORTFALL', bookId: 'B1', positionId: 'P1', amount: 40_000 } },
    });
    expect(inbox.attention[0].why).toContain('60,000.00 came in for the 2026-11-30 payment of 100,000.00');
    expect(inbox.tiles.paymentsOwed).toEqual({ count: 1, amount: 40_000, unpaid: 0 });
  });

  it('suggests non-accrual once a payment is unpaid for 90 days, adding up the later ones', () => {
    const old = '2026-09-10';
    const inbox = workflowInbox(input([due({ payDate: '2026-11-30', status: 'UNPAID', received: 0, owed: 100_000 }), due({ payDate: old, status: 'UNPAID', received: 0, owed: 100_000 })]));
    expect(inbox.attention[0]).toMatchObject({ signal: 'INTEREST_UNPAID', amount: 200_000, due: `${old} · ${NON_ACCRUAL_DAYS + 1} days late`, next: { label: 'Consider non-accrual', target: { workflow: 'NON_ACCRUAL' } } });
    expect(inbox.attention[0].why).toContain('and 1 later payment');
  });

  it('leaves out a payment not yet due on the As Of day, and one paid in full', () => {
    expect(workflowInbox(input([due({ payDate: '2026-12-15' }), due({ owed: 0 })])).attention).toEqual([]);
  });
});
