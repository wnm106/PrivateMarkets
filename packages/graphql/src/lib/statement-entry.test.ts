import { describe, expect, it } from 'vitest';
import { statementEntryFigures } from './statement-entry';

const register = [
  { attribute_code: 'STATEMENT_REVENUE', data_type: 'CURRENCY', derivation_formula: null },
  { attribute_code: 'STATEMENT_GA', data_type: 'CURRENCY', derivation_formula: null },
  { attribute_code: 'STATEMENT_EBITDA', data_type: 'CURRENCY', derivation_formula: '{"ref":"STATEMENT_REVENUE"}' },
  { attribute_code: 'STATEMENT_END', data_type: 'DATE', derivation_formula: null },
];

describe('twelve-month figures entered by hand', () => {
  it('keeps stored lines as numbers and leaves blanks out', () => {
    const entry = statementEntryFigures({
      periodEnd: '2026-06-30', periodType: 'ltm', basis: null, reason: 'CIM page 42',
      figures: { STATEMENT_REVENUE: '$120,500,000', STATEMENT_GA: '', },
    }, register);
    expect(entry).toEqual({ periodEnd: '2026-06-30', periodType: 'LTM', basis: 'ACTUAL', figures: [['STATEMENT_REVENUE', 120500000]] });
  });

  it('refuses a calculated line, a date that is not a month end, a quarter, and no reason', () => {
    const base = { periodEnd: '2026-06-30', periodType: 'LTM', basis: 'ACTUAL', reason: 'model', figures: { STATEMENT_REVENUE: '1' } };
    expect(() => statementEntryFigures({ ...base, figures: { STATEMENT_EBITDA: '5' } }, register)).toThrow(/calculated lines/);
    expect(() => statementEntryFigures({ ...base, periodEnd: '2026-06-15' }, register)).toThrow(/last day of a month/);
    expect(() => statementEntryFigures({ ...base, periodType: 'QUARTER' }, register)).toThrow(/LTM or a full year/);
    expect(() => statementEntryFigures({ ...base, reason: ' ' }, register)).toThrow(/where the figures come from/);
    expect(() => statementEntryFigures({ ...base, figures: { STATEMENT_REVENUE: 'abc' } }, register)).toThrow(/not a number/);
  });
});
