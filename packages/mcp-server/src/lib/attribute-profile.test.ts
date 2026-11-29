import { describe, expect, it } from 'vitest';
import { changeProfile, numericProfile, profileAttribute, quantile, shapeOf, textProfile, type ProfiledValue } from './attribute-profile';

const row = (id: string, patch: Partial<ProfiledValue>): ProfiledValue => ({ entityId: id, entityCode: id.toUpperCase(), entityName: `Record ${id}`, value: null, numeric: null, date: null, ...patch });

describe('attribute profile', () => {
  it('interpolates quantiles and reads shapes', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([], 0.5)).toBeNull();
    expect(shapeOf('XS0123-B')).toBe('AA9999-A');
  });

  it('finds values far outside the middle half', () => {
    const rows = [...Array.from({ length: 40 }, (_, i) => row(`r${i}`, { numeric: 100 + i, value: String(100 + i) })), row('big', { numeric: 10_000, value: '10000' }), row('neg', { numeric: -5, value: '-5' })];
    const profile = numericProfile(rows)!;
    expect(profile.count).toBe(42);
    expect(profile.outliers).toBe(2);
    expect(profile.outlierExamples[0].entityCode).toBe('BIG');
    expect(profile.negative).toBe(1);
  });

  it('spots a closed list and the values off the common shape', () => {
    const rows = [...Array.from({ length: 30 }, (_, i) => row(`r${i}`, { value: i % 2 ? 'USD' : 'EUR' })), row('odd', { value: 'U5D' })];
    const text = textProfile(rows)!;
    expect(text.looksLikeAList).toBe(true);
    expect(text.topValues[0]).toMatchObject({ value: 'EUR', count: 15 });
    expect(text.offShapeExamples.map((e) => e.entityCode)).toEqual(['ODD']);
  });

  it('measures moves between two dates', () => {
    const rows = [row('a', { numeric: 110, previousNumeric: 100 }), row('b', { numeric: 40, previousNumeric: 100 }), row('c', { numeric: -10, previousNumeric: 10 }), row('d', { numeric: 5, previousNumeric: null })];
    const change = changeProfile(rows)!;
    expect(change).toMatchObject({ compared: 3, changed: 3, signFlips: 1, movedMoreThan: { '10%': 2, '50%': 2, '100%': 1 } });
    expect((change as any).largestMoves[0].entityCode).toBe('C');
  });

  it('counts missing values against every record of the type, not only those read', () => {
    const profile = profileAttribute({ rows: [row('a', { numeric: 1, value: '1' }), row('b', {})], totalRecords: 5, dataType: 'NUMBER', asOf: '2026-11-29', compared: false, grouped: true });
    expect(profile).toMatchObject({ records: 5, profiled: 2, populated: 1, missing: 4, populatedShare: 0.2 });
    expect(profile.groups?.[0]).toMatchObject({ group: '(none)', records: 2, populated: 1 });
  });
});
