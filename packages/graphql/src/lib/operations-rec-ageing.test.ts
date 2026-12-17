import { describe, expect, it } from 'vitest';
import { businessDaysBefore, recAgeing } from './operations-store';

describe('cash rec ageing', () => {
  it('counts back business days, skipping weekends', () => {
    expect(businessDaysBefore('2026-12-02', 5)).toBe('2026-11-25');
    expect(businessDaysBefore('2026-12-07', 1)).toBe('2026-12-04');
  });

  it('finds the oldest open item, the items open past five business days and the newest bank item', () => {
    const out = recAgeing({
      flows: [
        { status: 'OPEN', date: '2026-11-10', amount: -250 },
        { status: 'APPROVED', date: '2026-11-01', amount: 900 },
        { status: 'OPEN', date: '2026-12-01', amount: 100 },
      ],
      transactions: [
        { status: 'OPEN', date: '2026-11-20T00:00:00Z', amount: 400 },
        { status: 'PROPOSED', date: '2026-12-01', amount: 50 },
      ],
    }, '2026-12-02');
    expect(out.agedCutoff).toBe('2026-11-25');
    expect(out.oldestOpen).toBe('2026-11-10');
    expect(out.aged).toBe(2);
    expect(out.agedAmount).toBe(650);
    expect(out.lastBankDate).toBe('2026-12-01');
  });
});
