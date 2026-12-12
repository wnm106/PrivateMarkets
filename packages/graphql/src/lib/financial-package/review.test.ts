import { describe, expect, it } from 'vitest';
import { combineFiles, roleOf, sameFigure } from './review';

const fig = (code: string, value: number, step = 1, periodEnd = '2026-09-30') => ({ periodEnd, basis: 'ACTUAL' as const, code, value, step, page: 2 });

describe('combineFiles', () => {
  it('treats a figure in thousands and the same figure in dollars as one line', () => {
    expect(sameFigure(fig('REV', 41_250_000, 1000), fig('REV', 41_250_312.5, 0.01))).toBe(true);
    expect(sameFigure(fig('REV', 41_250_000, 1000), fig('REV', 41_252_000, 0.01))).toBe(false);
  });

  it('reports lines two files disagree on, with the file loaded last as the latest', () => {
    const combined = combineFiles([
      { instanceId: 'b', fileName: 'workbook.xlsx', order: 2, figures: [fig('REV', 41_252_000, 0.01), fig('COGS', 20_000_000, 0.01), fig('CAPEX', 1_000_000, 0.01)] },
      { instanceId: 'a', fileName: 'package.pdf', order: 1, figures: [fig('REV', 41_250_000, 1000), fig('COGS', 20_000_000, 1000), fig('REV', 9, 1, '2025-09-30')] },
    ]);
    expect(combined.conflicts).toHaveLength(1);
    expect(combined.conflicts[0]).toMatchObject({ code: 'REV', latest: { instanceId: 'b', value: 41_252_000 }, gap: 2000 });
    expect(combined.agreeing).toBe(1);
    expect(combined.single).toBe(2);
    expect(combined.quarters[0]).toMatchObject({ periodEnd: '2026-09-30', lines: 3 });
    expect(combined.quarters[0].files.map((one) => one.instanceId)).toEqual(['a', 'b']);
  });

  it('names what each file is for', () => {
    expect(roleOf({ statements: 3, isCertificate: true })).toBe('STATEMENTS');
    expect(roleOf({ statements: 0, isCertificate: true })).toBe('CERTIFICATE');
    expect(roleOf({ statements: 0, isCertificate: false })).toBe('OTHER');
  });
});
