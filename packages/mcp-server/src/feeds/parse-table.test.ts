import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { parseCsv, parseWorkbook, parseXlsx } from './parse-table';

const HEADER = ['Date', 'Description', 'Card Member', 'Account #', 'Amount', 'Extended Details', 'Address', 'City/State', 'Zip Code', 'Country', 'Reference', 'Category'];

function workbookOf(...sheets: unknown[][][]): Buffer {
  const workbook = XLSX.utils.book_new();
  sheets.forEach((rows, index) => XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), `Sheet${index + 1}`));
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

const CARD_EXPORT: unknown[][] = [
  ['Transaction Details', 'Platinum Card / Apr 24, 2026 to May 24, 2026'],
  ['Prepared for', 'A. Holder'],
  ['Account Number', 'XXXX-XXXXXX-61001'],
  [],
  [],
  HEADER,
  ['05/24/2026', 'AMEXTRAVEL.COM', 'A. HOLDER', '-61001', 178.32, 'HOTEL', '500 WEST MADISON', 'CHICAGO IL', '60661', 'UNITED STATES', '3202614401', 'Travel'],
  ['05/24/2026', 'UBER', 'A. HOLDER', '-61001', 58.3, 'Uber Trip', '1515 3rd Street', 'SAN FRANCISCO CA', '94158', 'UNITED STATES', '3202614402', 'Transportation'],
];

describe('header row detection', () => {
  it('reads the table under a title block, not the title as the header', () => {
    const table = parseXlsx(workbookOf(CARD_EXPORT));
    expect(table.headers).toEqual(HEADER);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]).toMatchObject({ Description: 'AMEXTRAVEL.COM', Amount: '178.32' });
    expect(table.headerRow).toBe(6);
    expect(table.preamble).toEqual([
      'Transaction Details | Platinum Card / Apr 24, 2026 to May 24, 2026',
      'Prepared for | A. Holder',
      'Account Number | XXXX-XXXXXX-61001',
    ]);
  });

  it('applies to every sheet of a workbook', () => {
    const sheets = parseWorkbook(workbookOf(CARD_EXPORT, [['Code', 'Name'], ['A1', 'Alpha']]));
    expect(sheets[0].table.headers).toEqual(HEADER);
    expect(sheets[1].table.headers).toEqual(['Code', 'Name']);
    expect(sheets[1].table.headerRow).toBeUndefined();
  });

  it('keeps a header in the first row as it was', () => {
    const table = parseXlsx(workbookOf([['Code', 'Name', 'Amount'], ['A1', 'Alpha', 10], ['B2', 'Beta', 20]]));
    expect(table.headers).toEqual(['Code', 'Name', 'Amount']);
    expect(table.rows).toEqual([{ Code: 'A1', Name: 'Alpha', Amount: '10' }, { Code: 'B2', Name: 'Beta', Amount: '20' }]);
    expect(table.headerRow).toBeUndefined();
    expect(table.preamble).toBeUndefined();
  });

  it('does not shift columns after a blank header cell', () => {
    const table = parseXlsx(workbookOf([['Code', '', 'Amount'], ['A1', 'x', 10]]));
    expect(table.headers).toEqual(['Code', 'Amount']);
    expect(table.rows).toEqual([{ Code: 'A1', Amount: '10' }]);
  });

  it('finds the header in a CSV with lines above it', () => {
    const table = parseCsv(['Statement,May 2026', 'Prepared for,A. Holder', '', 'Date,Description,Amount', '05/24/2026,UBER,58.30'].join('\n'));
    expect(table.headers).toEqual(['Date', 'Description', 'Amount']);
    expect(table.rows).toEqual([{ Date: '05/24/2026', Description: 'UBER', Amount: '58.30' }]);
    expect(table.headerRow).toBe(4);
  });

  it('reads a one-column file with its first row as the header', () => {
    const table = parseCsv('Code\nA1\nB2\n');
    expect(table.headers).toEqual(['Code']);
    expect(table.rows).toEqual([{ Code: 'A1' }, { Code: 'B2' }]);
  });
});
