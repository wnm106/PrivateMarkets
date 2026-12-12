import { describe, expect, it } from 'vitest';
import tearSheet from './report-engine/templates/COMPANY_TEAR_SHEET.json';
import { cellValue, fieldFormats, resolveTapRows } from './tap-rows';

describe('tap rows', () => {
  const formats = fieldFormats(tearSheet);

  it('reads the format the template prints each bare field in, by query', () => {
    expect(formats.get('tranches')?.get('TRANCHE_SIZE')).toBe('usd');
    expect(formats.get('financials')?.get('STATEMENT_END')).toBe('quarter');
    expect(formats.get('deal')?.get('DEAL_STRATEGY')).toBe('words');
    expect(formats.get('deal')?.get('DEAL_MATURITY_DATE')).toBe('date');
  });

  it('gives Excel numbers and dates raw, and coded values as their words', () => {
    expect(cellValue(150_000_000, 'usd')).toBe(150_000_000);
    expect(cellValue('2026-09-30', 'date')).toBe('2026-09-30');
    expect(cellValue('2026-09-30', 'quarter')).toBe('2026-09-30');
    expect(cellValue('DIRECT_LENDING', 'words')).toBe('Direct lending');
    expect(cellValue('', 'usd')).toBeNull();
  });

  it('refuses a request that cannot be right before reading anything', async () => {
    const supabase = { from: () => { throw new Error('should not read'); } };
    const [noRecord, notAnId] = await resolveTapRows(supabase, [
      { templateId: 'x', query: 'tranches', record: '' },
      { templateId: 'not-an-id', query: 'tranches', record: 'Halyard' },
    ]);
    expect(noRecord).toMatchObject({ ok: false, error: 'value', message: 'Pick a record.' });
    expect(notAnId).toMatchObject({ ok: false, error: 'value' });
  });
});
