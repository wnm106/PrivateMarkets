import { describe, expect, it } from 'vitest';
import { changedRows, comparePoints } from './narrative-tools';

describe('comparePoints', () => {
  it('reads an as-of date, a knowledge time, or both, and defaults the as-of date to today', () => {
    const points = comparePoints([
      { label: 'Now' },
      { label: 'Before the load', knowledgeDate: '2026-11-29T00:00:00Z' },
      { label: 'Quarter end', date: '2026-09-30' },
      '2025-09-30',
    ]);
    const today = new Date().toISOString().slice(0, 10);
    expect(points).toEqual([
      { label: 'Now', date: today, knowledgeDate: null },
      { label: 'Before the load', date: today, knowledgeDate: '2026-11-29T00:00:00.000Z' },
      { label: 'Quarter end', date: '2026-09-30', knowledgeDate: null },
      { label: '2025-09-30', date: '2025-09-30', knowledgeDate: null },
    ]);
  });

  it('drops a point it cannot read', () => {
    expect(comparePoints([{ label: 'Bad date', date: '30/09/2026' }, { label: 'Bad time', knowledgeDate: 'last week' }, null, 7])).toEqual([]);
  });
});

describe('changedRows', () => {
  it('names each record added, gone, or with a field that changed from the first point', () => {
    const first = [
      { entity_code: 'POS-1', entity_name: 'Acme loan', 'iss.MOODYS_INDUSTRY_CODE': 'Retail', FUNDED_PAR_AMOUNT: 10 },
      { entity_code: 'POS-2', entity_name: 'Beta loan', 'iss.MOODYS_INDUSTRY_CODE': 'Automotive', FUNDED_PAR_AMOUNT: 5 },
    ];
    const then = [
      { entity_code: 'POS-1', entity_name: 'Acme loan', 'iss.MOODYS_INDUSTRY_CODE': 'RETAIL', FUNDED_PAR_AMOUNT: 10 },
      { entity_code: 'POS-3', entity_name: 'Gamma loan', 'iss.MOODYS_INDUSTRY_CODE': 'Retail', FUNDED_PAR_AMOUNT: 7 },
    ];
    const [change] = changedRows([{ label: 'Now', rows: first }, { label: 'Before', rows: then }]);
    expect(change.label).toBe('Before');
    expect(change.added.map((row) => row.entity_code)).toEqual(['POS-3']);
    expect(change.removed.map((row) => row.entity_code)).toEqual(['POS-2']);
    expect(change.changed).toEqual([{ record: 'Acme loan', field: 'iss.MOODYS_INDUSTRY_CODE', first: 'Retail', then: 'RETAIL' }]);
  });

  it('returns nothing with one point, and skips rows with no record key', () => {
    expect(changedRows([{ label: 'Now', rows: [{ entity_code: 'A' }] }])).toEqual([]);
    expect(changedRows([{ label: 'Now', rows: [{ total: 1 }] }, { label: 'Then', rows: [{ total: 2 }] }])).toEqual([]);
  });
});
