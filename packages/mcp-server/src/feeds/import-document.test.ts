import { describe, expect, it } from 'vitest';
import { fileSureness, renderTables, reportFiling, type FileUnderstanding } from './import-document';

describe('renderTables', () => {
  it('writes a table of records as a heading and a markdown table', () => {
    const rendered = renderTables('issuers.csv', [
      { id: 't1', name: 'Issuers', headers: ['Code', 'Name', 'Country'], rows: [{ Code: 'A1', Name: 'Acme | Holdings', Country: 'US' }, { Code: 'B2', Name: 'Beta', Country: '' }] },
    ]);
    expect(rendered.text.split('\n')).toEqual([
      '# issuers.csv',
      '',
      '## Issuers',
      '',
      '| Code | Name | Country |',
      '| --- | --- | --- |',
      // A bar in a value would break the row, so it is written as a slash.
      '| A1 | Acme / Holdings | US |',
      '| B2 | Beta |  |',
      '',
    ]);
    expect(rendered).toMatchObject({ rows: 2, cut: false });
  });

  it('writes a statement line by line, each label with its value', () => {
    const rendered = renderTables('q3.xlsx', [
      { id: 't1', name: 'Income statement', headers: ['Entity Name', 'Revenue', 'EBITDA', 'Notes'], rows: [{ 'Entity Name': 'Acme', Revenue: '1,200', EBITDA: '310', Notes: '' }] },
    ]);
    expect(rendered.text).toContain('## Income statement');
    expect(rendered.text).toContain('Revenue: 1,200');
    expect(rendered.text).toContain('EBITDA: 310');
    // A blank value says nothing, so its label is left out.
    expect(rendered.text).not.toContain('Notes');
  });

  it('gives each table its own heading', () => {
    const rendered = renderTables('pack.xlsx', [
      { id: 'a', name: 'Positions', headers: ['Id', 'Par', 'Mark'], rows: [{ Id: '1', Par: '5', Mark: '99' }, { Id: '2', Par: '6', Mark: '98' }] },
      { id: 'b', name: 'Cash', headers: ['Date', 'Amount', 'Memo'], rows: [{ Date: '2026-09-30', Amount: '10', Memo: 'Fee' }, { Date: '2026-09-30', Amount: '4', Memo: 'Int' }] },
    ]);
    expect(rendered.text.match(/^## /gm)).toHaveLength(2);
    expect(rendered.rows).toBe(4);
  });

  it('cuts a very long table and says so', () => {
    const rows = Array.from({ length: 3200 }, (_, index) => ({ Id: String(index), Par: '1', Mark: '100' }));
    const rendered = renderTables('big.csv', [{ id: 't', name: 'Positions', headers: ['Id', 'Par', 'Mark'], rows }]);
    expect(rendered.cut).toBe(true);
    expect(rendered.rows).toBe(3000);
  });
});

describe('reportFiling', () => {
  const about = (rows: Array<[string, string]>) => [{ id: 'report-about', name: 'About the report', headers: ['Field', 'Value'], rows: rows.map(([Field, Value]) => ({ Field, Value })) }];

  it('files an administrator pack as a NAV statement dated and tagged with its period', () => {
    expect(reportFiling({ intake_method: 'financial_report', tables: about([['Entity', 'Halyard Senior Credit Fund II'], ['Form', ''], ['Period end', '2026-06-30']]) }))
      .toEqual({ typeCode: 'NAV_STATEMENT', documentDate: '2026-06-30', tags: ['period:2026-06-30', 'report:nav-pack'] });
  });

  it('tags a filed report with its form', () => {
    expect(reportFiling({ tables: about([['Form', '10-Q'], ['Period end', '2026-06-30']]) })?.tags).toEqual(['period:2026-06-30', 'report:10-q']);
  });

  it('is nothing for a file that is not a report, and has no date when the period is unreadable', () => {
    expect(reportFiling({ intake_method: 'tabular', tables: [] })).toBeNull();
    expect(reportFiling({ intake_method: 'financial_report', tables: about([['Period end', 'June 30']]) })).toEqual({ typeCode: 'NAV_STATEMENT', documentDate: null, tags: ['report:nav-pack'] });
  });
});

describe('fileSureness', () => {
  const found = (over: Partial<FileUnderstanding> = {}): FileUnderstanding => ({
    instanceId: 'f', fileName: 'Cormorant_Supply_3Q26_Financial_Data.xlsx', kind: { code: 'LOAD_1', label: 'Table of records' }, intake: null, rowCount: 13, asOfDate: null,
    tables: [{ tableId: 'statements-by-period', name: 'Statements by period', selected: true, rowCount: 13, headers: [], sampleRows: [] }],
    recordTypes: [], subject: null, matches: [], subjectBasis: null, document: null, documentNote: null,
    documentTypes: [{ code: 'FINANCIAL_STATEMENT', name: 'Financial statement' }, { code: 'DATA_FILE', name: 'Data file' }],
    viewable: false, fit: { columns: 31, placed: 31, share: 1, unplaced: [], recordTypes: [], poorShare: 0.5, poor: false }, newRecordType: null,
    ...over,
  } as FileUnderstanding);

  it('settles a file of statements whose borrower the run found', () => {
    expect(fileSureness(found(), { documentTypeCode: 'FINANCIAL_STATEMENT', entityId: ['issuer-1'] })).toEqual({
      sure: true, documentTypeCode: 'FINANCIAL_STATEMENT', entityId: 'issuer-1', role: 'BORROWER', reasons: [],
    });
  });

  it('asks a person when the kind, the record or the fit is in doubt', () => {
    expect(fileSureness(found(), { entityId: 'issuer-1' }).reasons).toEqual(['The reading could not tell what kind of document it is.']);
    expect(fileSureness(found(), { documentTypeCode: 'COMPLIANCE_CERTIFICATE', entityId: 'issuer-1' }).sure).toBe(false);
    expect(fileSureness(found(), { documentTypeCode: 'FINANCIAL_STATEMENT', entityId: ['a', 'b'] }).sure).toBe(false);
    const about = { subject: { domainCode: 'ISSUER', code: '', name: 'Cormorant' }, matches: [{ id: 'issuer-1', code: 'X', name: 'Cormorant Supply', domainCode: 'ISSUER' }] };
    expect(fileSureness(found({ ...about, subjectBasis: { column: 'Borrower', value: 'Cormorant', confidence: 0.7, how: 'similar' } }), { documentTypeCode: 'FINANCIAL_STATEMENT' }).sure).toBe(false);
    expect(fileSureness(found({ ...about, subjectBasis: { column: 'Borrower', value: 'Cormorant Supply', confidence: 0.97, how: 'exact' } }), { documentTypeCode: 'FINANCIAL_STATEMENT' }).entityId).toBe('issuer-1');
    expect(fileSureness(found({ fit: { columns: 10, placed: 2, share: 0.2, unplaced: [], recordTypes: [], poorShare: 0.5, poor: true } }), { documentTypeCode: 'FINANCIAL_STATEMENT', entityId: 'issuer-1' }).sure).toBe(false);
    expect(fileSureness(found({ tables: [] }), { documentTypeCode: 'FINANCIAL_STATEMENT', entityId: 'issuer-1' }).sure).toBe(false);
  });
});
