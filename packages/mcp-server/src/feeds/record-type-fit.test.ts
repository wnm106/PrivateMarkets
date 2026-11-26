import { describe, expect, it } from 'vitest';
import {
  applyRecordTypePlan,
  describeFit,
  fieldTypeFor,
  fileFit,
  planRecordType,
  poorFitShare,
  proposeRecordType,
} from './record-type-fit';
import type { ColumnAssignment } from './suggest';

function column(
  sourceColumn: string,
  role: ColumnAssignment['role'],
  domainCode: string | null,
  values: string[],
  attributeCode: string | null = null,
): ColumnAssignment {
  const distinct = [...new Set(values)];
  return {
    sourceColumn,
    samples: distinct.slice(0, 3),
    distinctCount: distinct.length,
    distinctValues: distinct.slice(0, 50).map((value) => ({ value, count: 1 })),
    role,
    domainCode,
    attributeCode,
    parentDomainCode: null,
    filterEquals: null,
    transform: { kind: 'trim' },
    suggestion: { method: 'name', confidence: 0.6, reason: '' },
  };
}

const ROWS = 40;
const each = (make: (index: number) => string) => Array.from({ length: ROWS }, (_, index) => make(index));

/** A card statement: two columns found a field on a record type, the rest found nothing. */
function cardStatement(): ColumnAssignment[] {
  return [
    column('Date', 'attribute', 'CASH_FLOW', each((index) => `05/${String((index % 28) + 1).padStart(2, '0')}/2026`), 'CASH_FLOW_DATE'),
    column('Description', 'ignore', null, each((index) => `MERCHANT ${index % 12}`)),
    column('Card Member', 'ignore', null, ['A PERSON', 'B PERSON']),
    column('Account #', 'ignore', null, ['-61001', '-61019']),
    column('Amount', 'attribute', 'CASH_FLOW', each((index) => `${index + 1}.25`), 'CASH_FLOW_AMOUNT'),
    column('Extended Details', 'ignore', null, each((index) => `detail ${index}`)),
    column('Zip Code', 'ignore', null, ['07446', '10001']),
    column('Reference', 'ignore', null, each((index) => `'3202614200${index}'`)),
    column('Empty', 'ignore', null, []),
  ];
}

describe('fileFit', () => {
  it('counts the columns that found a home, leaving out the empty ones', () => {
    const fit = fileFit(cardStatement());
    expect(fit.columns).toBe(8);
    expect(fit.placed).toBe(2);
    expect(fit.share).toBe(0.25);
    expect(fit.unplaced).toEqual(['Description', 'Card Member', 'Account #', 'Extended Details', 'Zip Code', 'Reference']);
    expect(fit.recordTypes).toEqual([{ domainCode: 'CASH_FLOW', columns: 2, identified: false }]);
    expect(fit.poor).toBe(true);
  });

  it('does not call a file poor for one or two columns with nowhere to go', () => {
    const fit = fileFit([
      column('Fund', 'identity', 'FUND', ['A', 'B']),
      column('Notes', 'ignore', null, ['x']),
      column('Memo', 'ignore', null, ['y']),
    ]);
    expect(fit.share).toBeCloseTo(1 / 3);
    expect(fit.poor).toBe(false);
  });

  it('does not call a file poor when most columns are placed', () => {
    const fit = fileFit([
      column('Fund', 'identity', 'FUND', ['A', 'B']),
      column('NAV', 'attribute', 'FUND', ['1', '2'], 'NAV'),
      column('As of', 'as_of', null, ['01/31/2026']),
      column('Currency', 'attribute', 'FUND', ['USD'], 'CURRENCY'),
      column('Notes', 'ignore', null, ['x']),
      column('Memo', 'ignore', null, ['y']),
      column('Extra', 'ignore', null, ['z']),
    ]);
    expect(fit.placed).toBe(4);
    expect(fit.poor).toBe(false);
    expect(fit.recordTypes[0]).toEqual({ domainCode: 'FUND', columns: 3, identified: true });
  });

  it('uses the share it is given', () => {
    const assignments = cardStatement();
    expect(fileFit(assignments, { poorShare: 0.2 }).poor).toBe(false);
    expect(fileFit(assignments, { poorShare: 0.2 }).poorShare).toBe(0.2);
  });

  it('says the fit in words', () => {
    expect(describeFit(fileFit(cardStatement()), () => 'Cash flow')).toBe(
      '2 of the 8 columns in this file have somewhere to go. The other 6 match nothing that is tracked and would be left out. '
      + 'Nothing in the file identifies Cash flow records, so the columns matched there would not load either.',
    );
    expect(describeFit(fileFit([
      column('A', 'ignore', null, ['1']),
      column('B', 'ignore', null, ['2']),
      column('C', 'ignore', null, ['3']),
    ]))).toBe('None of the 3 columns in this file match anything that is tracked, so none would load.');
  });

  it('reads the share from the setting, and ignores one that is not a share', () => {
    expect(poorFitShare('0.3')).toBe(0.3);
    expect(poorFitShare(undefined)).toBe(0.5);
    expect(poorFitShare('2')).toBe(0.5);
    expect(poorFitShare('half')).toBe(0.5);
  });
});

describe('fieldTypeFor', () => {
  it('reads dates, numbers and money from the values', () => {
    expect(fieldTypeFor('Date', ['05/22/2026', '05/21/2026'])).toBe('DATE');
    expect(fieldTypeFor('Amount', ['5.32', '199.43', '-12.24'])).toBe('NUMBER');
    expect(fieldTypeFor('Fee', ['$5.32', '$1,199.43'])).toBe('CURRENCY');
    expect(fieldTypeFor('Rate', ['5%', '6.25%'])).toBe('PERCENTAGE');
    expect(fieldTypeFor('Posted', ['Yes', 'No'])).toBe('BOOLEAN');
    expect(fieldTypeFor('Description', ['SHOPRITE RAMSEY NJ'])).toBe('STRING');
  });

  it('keeps codes made of digits as text', () => {
    expect(fieldTypeFor('Zip Code', ['07446', '10001'])).toBe('STRING');
    expect(fieldTypeFor('Account #', ['-61001', '-61019'])).toBe('STRING');
    expect(fieldTypeFor('Postcode', ['07446', '10001'])).toBe('STRING');
    expect(fieldTypeFor('Reference', ['320261420001', '320261420002'])).toBe('STRING');
  });
});

describe('proposeRecordType', () => {
  it('builds a record type from the columns that would not load', () => {
    const proposal = proposeRecordType(cardStatement(), { fileName: 'activity (9).xlsx', tableName: 'Transaction Details', rowCount: ROWS })!;
    // Named for one record, since each row becomes one.
    expect(proposal.name).toBe('Transaction detail');
    const byColumn = Object.fromEntries(proposal.columns.map((item) => [item.column, item]));
    // The two columns on a record type with no identity column come along: they would not load where they are.
    expect(Object.keys(byColumn)).toEqual(['Date', 'Description', 'Card Member', 'Account #', 'Amount', 'Extended Details', 'Zip Code', 'Reference']);
    expect(byColumn.Reference.role).toBe('identity');
    expect(byColumn.Description.role).toBe('name');
    expect(byColumn.Date).toMatchObject({ role: 'attribute', dataType: 'DATE' });
    expect(byColumn.Amount).toMatchObject({ role: 'attribute', dataType: 'NUMBER' });
    expect(byColumn['Zip Code'].dataType).toBe('STRING');
  });

  it('names the record type from the file when there is no table name', () => {
    expect(proposeRecordType(cardStatement(), { fileName: 'card_activity (9).xlsx', rowCount: ROWS })!.name).toBe('Card activity');
    expect(proposeRecordType(cardStatement(), { fileName: 'Card Activities 2026.csv', rowCount: ROWS })!.name).toBe('Card activity');
    expect(proposeRecordType(cardStatement(), { fileName: 'Loss.csv', rowCount: ROWS })!.name).toBe('Loss');
  });

  it('leaves the identity open when no column differs on every row', () => {
    const proposal = proposeRecordType([
      column('Merchant', 'ignore', null, ['A', 'B', 'A']),
      column('Amount', 'ignore', null, each((index) => `${index}.5`)),
    ], { fileName: 'spend.csv', rowCount: ROWS })!;
    expect(proposal.columns.some((item) => item.role === 'identity')).toBe(false);
  });

  it('leaves columns on an identified record type where they are', () => {
    const proposal = proposeRecordType([
      column('Fund', 'identity', 'FUND', ['A', 'B']),
      column('NAV', 'attribute', 'FUND', ['1', '2'], 'NAV'),
      column('Colour', 'ignore', null, ['red']),
    ], { fileName: 'funds.csv', rowCount: 2 })!;
    expect(proposal.columns.map((item) => item.column)).toEqual(['Colour']);
  });

  it('has nothing to propose when every column is placed', () => {
    expect(proposeRecordType([column('Fund', 'identity', 'FUND', ['A'])], { fileName: 'funds.csv', rowCount: 1 })).toBeNull();
  });
});

describe('planRecordType', () => {
  const headers = cardStatement().map((item) => item.sourceColumn);
  const choice = {
    name: ' Card  transaction ',
    columns: [
      { column: 'Reference', role: 'identity' as const },
      { column: 'Description', role: 'name' as const },
      { column: 'Amount', role: 'attribute' as const, fieldName: 'Amount', dataType: 'NUMBER' },
      { column: 'Date', role: 'attribute' as const, fieldName: 'Posted date', dataType: 'DATE' },
      { column: 'Zip Code', role: 'skip' as const },
    ],
  };

  it('codes the record type and puts its code in front of each field', () => {
    expect(planRecordType(choice, headers)).toEqual({
      domainCode: 'CARD_TRANSACTION',
      domainName: 'Card transaction',
      columns: [
        { column: 'Reference', role: 'identity' },
        { column: 'Description', role: 'name' },
        { column: 'Amount', role: 'attribute', attributeCode: 'CARD_TRANSACTION_AMOUNT', attributeName: 'Amount', dataType: 'NUMBER' },
        { column: 'Date', role: 'attribute', attributeCode: 'CARD_TRANSACTION_POSTED_DATE', attributeName: 'Posted date', dataType: 'DATE' },
      ],
    });
  });

  it('refuses a record type with no name, no identity, or two fields of one name', () => {
    expect(() => planRecordType({ ...choice, name: ' ' }, headers)).toThrow('Name the record type first.');
    expect(() => planRecordType({ name: 'Card', columns: [{ column: 'Amount', role: 'attribute' }] }, headers)).toThrow('Choose one column');
    expect(() => planRecordType({
      name: 'Card',
      columns: [
        { column: 'Reference', role: 'identity' },
        { column: 'Amount', role: 'attribute', fieldName: 'Value' },
        { column: 'Date', role: 'attribute', fieldName: 'value' },
      ],
    }, headers)).toThrow('Two fields are called');
    expect(() => planRecordType({ name: 'Card', columns: [{ column: 'Nope', role: 'identity' }] }, headers)).toThrow('is not a column of this file');
  });

  it('falls back to text for a data type it does not know', () => {
    const plan = planRecordType({ name: 'Card', columns: [{ column: 'Reference', role: 'identity' }, { column: 'Amount', role: 'attribute', dataType: 'MONEY' }] }, headers);
    expect(plan.columns[1].dataType).toBe('STRING');
  });
});

describe('applyRecordTypePlan', () => {
  it('points the chosen columns at the new record type and leaves the rest', () => {
    const before = cardStatement();
    const headers = before.map((item) => item.sourceColumn);
    const plan = planRecordType({
      name: 'Card transaction',
      columns: [
        { column: 'Reference', role: 'identity' },
        { column: 'Description', role: 'name' },
        { column: 'Amount', role: 'attribute', fieldName: 'Amount', dataType: 'NUMBER' },
        { column: 'Date', role: 'skip' },
      ],
    }, headers);
    const after = Object.fromEntries(applyRecordTypePlan(before, plan, ['Date']).map((item) => [item.sourceColumn, item]));
    expect(after.Reference).toMatchObject({ role: 'identity', domainCode: 'CARD_TRANSACTION', attributeCode: null });
    expect(after.Description).toMatchObject({ role: 'name', domainCode: 'CARD_TRANSACTION' });
    expect(after.Amount).toMatchObject({ role: 'attribute', domainCode: 'CARD_TRANSACTION', attributeCode: 'CARD_TRANSACTION_AMOUNT', transform: { kind: 'number' } });
    expect(after.Amount.suggestion).toMatchObject({ method: 'manual', confidence: 1 });
    // A skipped column is left out, even though it was on another record type before.
    expect(after.Date).toMatchObject({ role: 'ignore', domainCode: null, attributeCode: null });
    // A column that was not part of the choice is untouched.
    expect(after['Card Member']).toBe(before[2]);
  });

  it('leaves a file that fits once every column is decided', () => {
    const before = cardStatement();
    const proposal = proposeRecordType(before, { fileName: 'activity.xlsx', rowCount: ROWS })!;
    const choice = { name: 'Card transaction', columns: proposal.columns.map((item) => (item.column === 'Zip Code' ? { ...item, role: 'skip' as const } : item)) };
    const plan = planRecordType(choice, before.map((item) => item.sourceColumn));
    const after = applyRecordTypePlan(before, plan, ['Zip Code']);
    const fit = fileFit(after);
    // The column a person left out is decided, so it no longer counts as having nowhere to go.
    expect(fit).toMatchObject({ columns: 7, placed: 7, poor: false });
    expect(fit.recordTypes).toEqual([{ domainCode: 'CARD_TRANSACTION', columns: 7, identified: true }]);
    expect(proposeRecordType(after, { fileName: 'activity.xlsx', rowCount: ROWS })).toBeNull();
  });
});
