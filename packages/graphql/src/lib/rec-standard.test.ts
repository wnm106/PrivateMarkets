import { describe, expect, it } from 'vitest';
import { DEFAULT_CASH_RULES, buildCashRec, type BankTxnFact, type CashFlowFact } from './cash-rec';
import type { RecReview } from './fund-rec';
import { DEFAULT_MATERIALITY_BPS, closeStandard, materialityOf } from './rec-standard';

const day = '2026-09-30';

function cash(flowAmount: number, bankAmount: number) {
  const flows: CashFlowFact[] = [{ id: 'CF', code: 'CF', name: 'CF', positionId: 'P1', positionName: 'Position one', type: 'INTEREST', date: day, amount: flowAmount }];
  const transactions: BankTxnFact[] = [{ id: 'BT', code: 'BT', accountId: 'ACCT', date: day, amount: bankAmount, description: 'BT', counterparty: '', reference: '' }];
  return buildCashRec({
    fundId: 'F', fundCode: 'HSCF2', fundName: 'Fund', clientId: 'C', periodEnd: day, priorPeriodEnd: '2026-06-30',
    accounts: [{ id: 'ACCT', code: 'ACCT', name: 'Operating', bankName: 'JPM', accountNumber: '1' }],
    flows, transactions, rules: DEFAULT_CASH_RULES.map((rule) => ({ ...rule })), adjustments: [], locked: [],
  });
}

type Item = RecReview['items'][number];
const item = (id: string, effect: number, decision: Item['decision']) => ({ id, title: `Item ${id}`, effect, decision }) as Item;

/** A close that meets every criterion: $400M NAV, everything on file, tied and decided. */
function clean(extra: Partial<RecReview> = {}): RecReview {
  return {
    navReported: 400_000_000,
    materialityBps: null,
    items: [item('fee', 3_000, 'ACCEPT')],
    readiness: [
      { key: 'statement', label: 'Administrator NAV statement', ok: true, required: true, detail: '40 statement lines' },
      { key: 'schedule', label: 'Administrator schedule of investments', ok: false, required: false, detail: 'Not on file' },
    ],
    checks: [{ id: 'bs', label: 'Assets less liabilities equal net assets', result: 'Ties' }],
    breaks: 0,
    missing: 0,
    roll: { present: true, tied: true },
    queries: 0,
    certified: false,
    ...extra,
  } as unknown as RecReview;
}

const status = (review: RecReview, key: string, cashRec = cash(100, 100)) => closeStandard(review, cashRec).criteria.find((criterion) => criterion.key === key)?.status;

describe('materiality', () => {
  it('is the larger of the tie tolerance and the fund\'s basis points of NAV', () => {
    expect(materialityOf(clean()).threshold).toBe(200_000);
    expect(materialityOf(clean()).bps).toBe(DEFAULT_MATERIALITY_BPS);
    expect(materialityOf(clean({ materialityBps: 2 })).threshold).toBe(80_000);
    expect(materialityOf(clean({ materialityBps: 2 })).fromFund).toBe(true);
    // A small fund falls back to the $5,000 tie tolerance.
    expect(materialityOf(clean({ navReported: 2_000_000 })).threshold).toBe(5_000);
    expect(materialityOf(clean({ navReported: null })).threshold).toBeNull();
  });

  it('ignores a setting that is zero or negative', () => {
    expect(materialityOf(clean({ materialityBps: 0 })).bps).toBe(DEFAULT_MATERIALITY_BPS);
    expect(materialityOf(clean({ materialityBps: -3 })).fromFund).toBe(false);
  });

  it('adds up what was accepted, without sign, and names what is at or above it', () => {
    const accepted = materialityOf(clean({ items: [item('a', -150_000, 'ACCEPT'), item('b', 200_000, 'ACCEPT'), item('c', 900_000, 'ADJUST')] }));
    expect(accepted.acceptedTotal).toBe(350_000);
    expect(accepted.acceptedAtOrAbove.map((row) => row.itemId)).toEqual(['b']);
  });
});

describe('closeStandard', () => {
  it('is done when every criterion is met', () => {
    const standard = closeStandard(clean(), cash(100, 100));
    expect(standard.criteria.every((criterion) => criterion.status === 'met')).toBe(true);
    expect(standard.done).toBe(true);
  });

  it('is not done while a required input is missing, though an optional one is not', () => {
    const review = clean({ readiness: [{ key: 'bank', label: 'Bank cash statement', ok: false, required: true, detail: 'Not on file' }] as RecReview['readiness'] });
    expect(status(review, 'inputs')).toBe('open');
    expect(closeStandard(review, cash(100, 100)).criteria[0].detail).toMatch(/Bank cash statement/);
    expect(closeStandard(review, cash(100, 100)).done).toBe(false);
  });

  it('treats a missing figure as open work, not as a tie', () => {
    const review = clean({ checks: [{ id: 'bank', label: 'Cash ties to the bank', result: 'Missing' }] as RecReview['checks'], missing: 1 });
    expect(status(review, 'figures')).toBe('open');
    expect(status(review, 'checks')).toBe('met');
  });

  it('asks for the roll-forward to be on file and to tie', () => {
    expect(status(clean({ roll: { present: false, tied: false } as RecReview['roll'] }), 'roll')).toBe('open');
    expect(status(clean({ roll: { present: true, tied: false } as RecReview['roll'] }), 'roll')).toBe('open');
  });

  it('asks for cash to the cent, and cannot call it done when cash could not be read', () => {
    expect(status(clean(), 'cash', cash(100, 100.5))).toBe('open');
    const unread = closeStandard(clean(), null);
    expect(unread.criteria.find((criterion) => criterion.key === 'cash')?.status).toBe('unchecked');
    expect(unread.done).toBe(false);
  });

  it('is not done with an item undecided or a query open', () => {
    expect(status(clean({ items: [item('fee', 3_000, null)] }), 'decided')).toBe('open');
    expect(status(clean({ queries: 1 }), 'queries')).toBe('open');
  });

  it('leaves a material acceptance for a person to confirm, without blocking done', () => {
    const large = clean({ items: [item('fee', 250_000, 'ACCEPT')] });
    expect(status(large, 'material')).toBe('confirm');
    expect(status(large, 'aggregate')).toBe('confirm');
    expect(closeStandard(large, cash(100, 100)).done).toBe(true);
    // Many small acceptances can add up to a material one.
    const many = clean({ items: [item('a', 120_000, 'ACCEPT'), item('b', 90_000, 'ACCEPT')] });
    expect(status(many, 'material')).toBe('met');
    expect(status(many, 'aggregate')).toBe('confirm');
  });

  it('cannot judge materiality without reported NAV', () => {
    const review = clean({ navReported: null });
    expect(status(review, 'material')).toBe('unchecked');
    expect(closeStandard(review, cash(100, 100)).done).toBe(false);
  });
});
