import { describe, expect, it } from 'vitest';
import { capitalFromShare, capitalFromStatements, statementsTo, type CapitalStatement } from './investor-capital';

const M = 1_000_000;

const statement = (periodEnd: string, over: Partial<CapitalStatement> = {}): CapitalStatement => ({
  id: periodEnd, periodEnd, contributions: 10 * M, distributions: 1 * M, closing: 50 * M,
  contributedItd: null, distributedItd: null, unfunded: null, ...over,
});

describe('statementsTo', () => {
  it('keeps the statements dated on or before the date, oldest first', () => {
    const list = [statement('2026-06-30'), statement('2025-12-31'), statement('2026-09-30'), statement('')];
    expect(statementsTo(list, '2026-07-15').map((item) => item.periodEnd)).toEqual(['2025-12-31', '2026-06-30']);
  });
});

describe('capitalFromStatements', () => {
  it('is null when there is no statement', () => {
    expect(capitalFromStatements([], 100 * M)).toBeNull();
  });

  it('takes to-date figures, closing capital and unfunded from the latest statement', () => {
    const capital = capitalFromStatements([
      statement('2026-03-31', { contributedItd: 40 * M, distributedItd: 2 * M, closing: 41 * M, unfunded: 60 * M }),
      statement('2026-06-30', { contributedItd: 50 * M, distributedItd: 3 * M, closing: 52 * M, unfunded: 50 * M }),
    ], 100 * M);
    expect(capital).toMatchObject({ source: 'STATEMENT', called: 50 * M, distributed: 3 * M, nav: 52 * M, unfunded: 50 * M, statementDate: '2026-06-30', statementId: '2026-06-30' });
  });

  it('adds the periods up when a statement prints no to-date figures', () => {
    const capital = capitalFromStatements([statement('2026-03-31'), statement('2026-06-30', { distributions: -2 * M })], 100 * M)!;
    // A distribution printed as a negative still counts as money returned.
    expect(capital).toMatchObject({ called: 20 * M, distributed: 3 * M, unfunded: 80 * M, paidIn: 20 * M });
  });
});

describe('capitalFromShare', () => {
  it('takes the commitment share of the fund, as an estimate', () => {
    const capital = capitalFromShare(0.15, { called: 360 * M, distributed: 52 * M, nav: 343.8 * M }, 90 * M);
    expect(capital).toMatchObject({ source: 'ESTIMATE', called: 54 * M, statementId: null, statementDate: '' });
    expect(capital.distributed).toBeCloseTo(7.8 * M, 3);
    expect(capital.nav).toBeCloseTo(51.57 * M, 3);
    expect(capital.unfunded).toBe(36 * M);
  });

  it('leaves NAV blank when the fund has none', () => {
    expect(capitalFromShare(0.5, { called: 10 * M, distributed: 0, nav: null }, 20 * M).nav).toBeNull();
  });
});
