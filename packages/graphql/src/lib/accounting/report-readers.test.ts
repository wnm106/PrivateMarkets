import { describe, expect, it } from 'vitest';
import { ACCOUNTING_READERS, isAccountingReader, queryFields, readerPeriodStart } from './report-readers';
import { buildDocument, validateDefinition, type BoundData, type ReportDefinition } from '../report-engine';

const tabs = {
  ledger: { data: { trialBalance: { accounts: [
    { account: '1000', name: 'Cash', type: 'ASSET', level: 1, heading: false, parent: null, opening: 100, debit: 60, credit: 10, closing: 150, lines: 3 },
    { account: '4000', name: 'Interest income', type: 'INCOME', level: 1, heading: false, parent: null, opening: 0, debit: 0, credit: 50, closing: -50, lines: 1 },
  ] } } },
  statements: { data: { statements: { assetsAndLiabilities: { rows: [
    { key: 'cash', label: 'Cash', level: 1, kind: 'line', amounts: [150, 100], account: '1000' },
    { key: 'net', label: 'Net assets', level: 0, kind: 'total', amounts: [150, 100] },
  ] } } } },
  fund: { data: {
    capitalAccounts: { accounts: [{ code: 'LP-001', owner: 'Northfield State Pension', className: 'Class A', commitment: 1000, unfunded: 400, units: null, navPerUnit: null, period: { opening: 500, contributions: 100, distributions: 20, result: 30, fee: -5, carry: -2, transfers: 0, closing: 603 } }] },
    consolidated: { members: [{ id: 'fund', isThisFund: true }, { id: 'sub', isThisFund: false }], position: [{ account: '1250', name: 'Investment in affiliated entities', type: 'ASSET', amounts: { fund: 80, sub: 0 }, eliminations: -80, consolidated: 0 }, { account: '1000', name: 'Cash', type: 'ASSET', amounts: { fund: 150, sub: 100 }, eliminations: 0, consolidated: 250 }], result: [] },
  } },
} as never;

describe('accounting report readers', () => {
  it('turn each tab story into rows with named fields', () => {
    expect(ACCOUNTING_READERS['accounting.trialBalance'].rows(tabs)[0]).toEqual({ ACCOUNT: '1000', ACCOUNT_NAME: 'Cash', ACCOUNT_TYPE: 'ASSET', LEVEL: 1, HEADING: false, OPENING: 100, DEBIT: 60, CREDIT: 10, CLOSING: 150 });
    expect(ACCOUNTING_READERS['accounting.assetsAndLiabilities'].rows(tabs)[1]).toMatchObject({ LINE: 'Net assets', KIND: 'total', AMOUNT: 150, AMOUNT_2: 100, AMOUNT_3: null, ACCOUNT: null });
    expect(ACCOUNTING_READERS['accounting.capitalAccounts'].rows(tabs)[0]).toMatchObject({ OWNER: 'Northfield State Pension', INTEREST: 'LP-001', OPENING: 500, CONTRIBUTIONS: 100, MANAGEMENT_FEE: -5, CLOSING: 603, UNITS: null });
    expect(ACCOUNTING_READERS['accounting.consolidatedPosition'].rows(tabs)).toEqual([
      { ACCOUNT: '1250', ACCOUNT_NAME: 'Investment in affiliated entities', ACCOUNT_TYPE: 'ASSET', FUND_OWN: 80, OTHER_ENTITIES: 0, ELIMINATIONS: -80, CONSOLIDATED: 0 },
      { ACCOUNT: '1000', ACCOUNT_NAME: 'Cash', ACCOUNT_TYPE: 'ASSET', FUND_OWN: 150, OTHER_ENTITIES: 100, ELIMINATIONS: 0, CONSOLIDATED: 250 },
    ]);
    expect(ACCOUNTING_READERS['accounting.operations'].rows(tabs)).toEqual([]);
  });
  it('every row carries exactly the fields the reader lists', () => {
    for (const name of ['accounting.trialBalance', 'accounting.assetsAndLiabilities', 'accounting.capitalAccounts', 'accounting.consolidatedPosition']) {
      const reader = ACCOUNTING_READERS[name];
      expect(Object.keys(reader.rows(tabs)[0])).toEqual(reader.fields.map((field) => field.code));
    }
    expect(isAccountingReader('accounting.trialBalance')).toBe(true);
    expect(isAccountingReader('toString')).toBe(false);
    expect(queryFields({ reader: 'accounting.trialBalance' })).toContain('CLOSING');
    expect(queryFields({ select: ['NAV'] })).toEqual(['NAV']);
  });
  it('starts the period at the day given, or the first of the end day\'s month', () => {
    expect(readerPeriodStart('2026-11-30', '2026-10-01')).toBe('2026-10-01');
    expect(readerPeriodStart('2026-11-30', undefined)).toBe('2026-11-01');
    expect(readerPeriodStart('2026-11-30', '2026-12-05')).toBe('2026-11-01');
  });
  it('a report prints a reader\'s rows and totals them, and an unknown reader is refused', () => {
    const def: ReportDefinition = {
      code: 'TB_PACK', name: 'Trial balance pack', domainCode: 'FUND', canvas: 'document', page: { width: 612, height: 792, margin: { top: 54, right: 54, bottom: 54, left: 54 } },
      queries: [{ key: 'tb', start: 'CONTEXT', reader: 'accounting.trialBalance' }],
      body: [
        { kind: 'paragraph', text: 'Closing cash and income: {{ SUM(tb.CLOSING) | num }}' },
        { kind: 'table', caption: 'Trial balance', from: 'tb', columns: [{ header: 'Account', width: 200, value: 'ACCOUNT_NAME' }, { header: 'Closing', width: 100, align: 'right', value: 'CLOSING', format: 'num', total: 'SUM(CLOSING)' }], empty: 'The book has no balances.' },
      ],
    } as ReportDefinition;
    expect(validateDefinition(def)).toEqual([]);
    const data: BoundData = { subject: { id: 'f', code: 'F', name: 'Fund', domain: 'FUND' }, dates: { asOfDate: '2026-11-30', knowledgeDate: '2026-12-01T00:00:00Z' }, results: { tb: ACCOUNTING_READERS['accounting.trialBalance'].rows(tabs) } };
    const out = buildDocument(def, data);
    const table = out.spec.blocks.find((block) => block.kind === 'table') as { rows: unknown[] };
    expect(table.rows.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(out.spec.blocks)).toContain('Interest income');
    expect(out.problems ?? []).toEqual([]);
    const bad = validateDefinition({ ...def, queries: [{ key: 'tb', start: 'CONTEXT', reader: 'accounting.nope' }] } as ReportDefinition);
    expect(bad.some((problem) => problem.includes('is not a reader'))).toBe(true);
  });
});
