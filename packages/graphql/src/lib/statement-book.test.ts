import { describe, expect, it } from 'vitest';
import {
  applyStatementLayout,
  gridSections,
  headlineAttributes,
  linesForSection,
  mergeStatementLayouts,
  projectStatementBook,
  statementAttributesFromRegister,
  statementWorking,
  type RegisterAttribute,
  type StatementPeriod,
} from './statement-book';

function line(overrides: Record<string, unknown>) {
  return overrides;
}

function attr(partial: Partial<RegisterAttribute> & { attributeCode: string; attributeName: string }): RegisterAttribute {
  return partial;
}

const income: RegisterAttribute[] = [
  attr({
    attributeCode: 'REV', attributeName: 'Revenue', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 10,
    validationRules: { statementLine: line({ rollup: 'SUM' }) },
  }),
  attr({
    attributeCode: 'COGS', attributeName: 'Cost of revenue', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 20,
    validationRules: { statementLine: line({ rollup: 'SUM', indent: true, sign: -1 }) },
  }),
  attr({
    attributeCode: 'GP', attributeName: 'Gross profit', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 30,
    derivationFormula: '{"op":"sub","args":[{"ref":"REV"},{"ref":"COGS"}]}',
    validationRules: { statementLine: line({ rollup: 'SUM', role: 'sub' }) },
  }),
  attr({
    attributeCode: 'EBITDA', attributeName: 'EBITDA', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 40,
    derivationFormula: '{"op":"sub","args":[{"ref":"GP"},{"ref":"OPEX"}]}',
    validationRules: { statementLine: line({ rollup: 'SUM', role: 'total' }) },
  }),
  attr({
    attributeCode: 'OPEX', attributeName: 'Total operating expenses', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 35,
    derivationFormula: '{"ref":"GA"}',
    validationRules: { statementLine: line({ rollup: 'SUM', role: 'sub', sign: -1 }) },
  }),
  attr({
    attributeCode: 'GA', attributeName: 'General and administrative', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 34,
    validationRules: { statementLine: line({ rollup: 'SUM', indent: true, sign: -1 }) },
  }),
  attr({
    attributeCode: 'MARGIN', attributeName: 'EBITDA margin', dataType: 'NUMBER', displayFormat: 'ratio', displaySection: 'Income statement', displayGroup: 50,
    derivationFormula: '{"op":"div","args":[{"ref":"EBITDA"},{"ref":"REV"}]}',
    validationRules: { statementLine: line({ rollup: 'NONE', role: 'ratio' }) },
  }),
  attr({
    attributeCode: 'LTM_REV', attributeName: 'LTM revenue', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 60,
    derivationFormula: '{"op":"trail","periods":4,"args":[{"ref":"REV"}]}',
    validationRules: { statementLine: line({ rollup: 'NONE', role: 'ratio', placement: 'both', headlineOrder: 1, hideWhen: ['statement'], captionDate: 'short', captionPrefix: 'Twelve months to ' }) },
  }),
  attr({
    attributeCode: 'CASH', attributeName: 'Cash and equivalents', dataType: 'CURRENCY', displaySection: 'Balance sheet', displayGroup: 20,
    validationRules: { statementLine: line({ rollup: 'PERIOD_END', indent: true, placement: 'both', headlineOrder: 3, captionDate: 'long' }) },
  }),
  attr({
    attributeCode: 'BEGIN', attributeName: 'Beginning cash', dataType: 'CURRENCY', displaySection: 'Cash flow statement', displayGroup: 10,
    derivationFormula: '{"op":"prior","args":[{"ref":"CASH"}]}',
    validationRules: { statementLine: line({ rollup: 'NONE', indent: true, blankZero: true }) },
  }),
  attr({
    attributeCode: 'NI', attributeName: 'Net income', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 70,
    validationRules: { statementLine: line({ rollup: 'SUM', role: 'net' }) },
  }),
  attr({
    attributeCode: 'RETAINED', attributeName: 'Retained earnings', dataType: 'CURRENCY', displaySection: 'Balance sheet', displayGroup: 30,
    derivationFormula: '{"op":"cumsum","args":[{"ref":"NI"}]}',
    validationRules: { statementLine: line({ rollup: 'PERIOD_END', indent: true }) },
  }),
  attr({
    attributeCode: 'AR', attributeName: 'Accounts receivable', dataType: 'CURRENCY', displaySection: 'Balance sheet', displayGroup: 22,
    validationRules: { statementLine: line({ rollup: 'PERIOD_END', indent: true }) },
  }),
  attr({
    attributeCode: 'CF_AR', attributeName: 'Change in accounts receivable', dataType: 'CURRENCY', displaySection: 'Cash flow statement', displayGroup: 20,
    derivationFormula: '{"op":"sub","args":[{"op":"prior","args":[{"ref":"AR"}]},{"ref":"AR"}]}',
    validationRules: { statementLine: line({ rollup: 'SUM', indent: true, blankZero: true }) },
  }),
  attr({
    attributeCode: 'DA', attributeName: 'Depreciation and amortization', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 45,
    validationRules: { statementLine: line({ rollup: 'SUM', indent: true, sign: -1 }) },
  }),
  attr({
    attributeCode: 'CF_DA', attributeName: 'Depreciation and amortization', dataType: 'CURRENCY', displaySection: 'Cash flow statement', displayGroup: 15,
    derivationFormula: '{"op":"when_prior","args":[{"ref":"DA"}]}',
    validationRules: { statementLine: line({ rollup: 'SUM', indent: true, blankZero: true }) },
  }),
  attr({
    attributeCode: 'ASSETS', attributeName: 'Assets', dataType: 'STRING', displaySection: 'Balance sheet', displayGroup: 10, isVisible: false,
    validationRules: { statementLine: line({ role: 'section', placement: 'grid' }) },
  }),
  attr({
    attributeCode: 'END', attributeName: 'Period end', dataType: 'DATE', displaySection: 'Period', displayGroup: 1, isVisible: true,
  }),
];

function periods(): StatementPeriod[] {
  const ends = ['2024-03-31', '2024-06-30', '2024-09-30', '2024-12-31', '2025-03-31'];
  const revenue = [100, 100, 100, 100, 200];
  const cogs = [50, 10, 50, 50, 40];
  const ga = [10, 10, 10, 10, 20];
  return ends.map((end, index) => ({
    end,
    values: {
      REV: revenue[index],
      COGS: cogs[index],
      GA: ga[index],
      CASH: index + 1,
      NI: 10 * (index + 1),
      AR: 20 + index * 4,
      DA: 4,
    },
  }));
}

describe('statement attributes', () => {
  const catalog = statementAttributesFromRegister(income);

  it('reads labels, sign, and formulas from the attribute', () => {
    const cogs = catalog.find((attr) => attr.code === 'COGS');
    expect(cogs).toMatchObject({ name: 'Cost of revenue', sign: -1, indent: true, rollup: 'SUM' });
    const gross = catalog.find((attr) => attr.code === 'GP');
    expect(gross?.formula).toEqual({ op: 'sub', args: [{ ref: 'REV' }, { ref: 'COGS' }] });
    expect(gridSections(catalog, [
      { sectionName: 'Cash flow statement', displayOrder: 30 },
      { sectionName: 'Income statement', displayOrder: 10 },
      { sectionName: 'Balance sheet', displayOrder: 20 },
    ])).toEqual(['Income statement', 'Balance sheet', 'Cash flow statement']);
    expect(linesForSection(catalog, 'Balance sheet', 'quarter').map((attr) => attr.name)[0]).toBe('Assets');
    expect(linesForSection(catalog, 'Income statement', 'statement').some((attr) => attr.code === 'LTM_REV')).toBe(false);
    expect(headlineAttributes(catalog).map((attr) => attr.code)).toEqual(['LTM_REV', 'CASH']);
    const withNoise = statementAttributesFromRegister([
      ...income,
      attr({ attributeCode: 'QUANTITY', attributeName: 'Quantity', dataType: 'NUMBER', displaySection: 'General', isVisible: true }),
    ]);
    expect(withNoise.some((attr) => attr.code === 'QUANTITY')).toBe(false);
  });

  it('computes totals from attribute formulas and keeps a new line that the catalog adds', () => {
    const extra = statementAttributesFromRegister([
      ...income,
      attr({
        attributeCode: 'CUSTOM', attributeName: 'Custom spread', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 31,
        derivationFormula: '{"op":"sub","args":[{"ref":"REV"},{"ref":"COGS"}]}',
        validationRules: { statementLine: line({ rollup: 'SUM' }) },
      }),
    ]);
    const book = projectStatementBook(periods(), extra, '2025-03-31', 'quarter');
    const last = book.columns[book.columns.length - 1];
    expect(last.values.GP).toBe(160);
    expect(last.values.CUSTOM).toBe(160);
    expect(last.values.EBITDA).toBe(140);
    expect(last.values.RETAINED).toBe(10 + 20 + 30 + 40 + 50);
    expect(book.columns[0].values.CF_AR).toBeNull();
    expect(book.columns[0].values.CF_DA).toBeNull();
    expect(book.columns[1].values.CF_AR).toBe(-4);
    expect(book.columns[1].values.CF_DA).toBe(4);
  });

  it('rolls the trailing year from each attribute rollup', () => {
    const book = projectStatementBook(periods(), catalog, '2025-03-31', 'quarter');
    expect(book.pinned?.values.REV).toBe(500);
    expect(book.pinned?.values.MARGIN).toBeCloseTo((80 + 40 + 40 + 140) / 500, 6);
    expect(book.columns[3].values.MARGIN).toBeCloseTo(0.4, 6);
    expect(book.pinned?.values.BEGIN).toBe(1);
    expect(book.pinned?.values.CASH).toBe(5);
    expect(book.pinned?.values.LTM_REV).toBe(500);
    expect(book.columns[2].values.LTM_REV).toBeNull();
    expect(book.columns[3].values.LTM_REV).toBe(400);
  });

  it('divides flow attributes across the three months of a quarter and leaves balances', () => {
    const book = projectStatementBook(periods().slice(0, 1), catalog, '2024-03-31', 'month');
    expect(book.columns.map((column) => column.label)).toEqual(['Jan 2024', 'Feb 2024', 'Mar 2024']);
    expect(book.columns.map((column) => column.values.REV)).toEqual([100 / 3, 100 / 3, 100 / 3]);
    expect(book.columns.map((column) => column.values.CASH)).toEqual([1, 1, 1]);
  });

  it('evaluates calculation functions the same way as the operator form', () => {
    const switched = statementAttributesFromRegister(income.map((row) => {
      if (row.attributeCode === 'GP') return { ...row, derivationFormula: '{"fn":"SUB","args":[{"ref":"REV"},{"ref":"COGS"}]}' };
      if (row.attributeCode === 'BEGIN') return { ...row, derivationFormula: '{"fn":"PRIOR","args":[{"ref":"CASH"}]}' };
      if (row.attributeCode === 'LTM_REV') return { ...row, derivationFormula: '{"fn":"TRAIL","args":[{"ref":"REV"},{"const":4}]}' };
      if (row.attributeCode === 'CF_DA') return { ...row, derivationFormula: '{"fn":"WHEN_PRIOR","args":[{"ref":"DA"}]}' };
      if (row.attributeCode === 'RETAINED') return { ...row, derivationFormula: '{"fn":"CUMSUM","args":[{"ref":"NI"}]}' };
      return row;
    }));
    const book = projectStatementBook(periods(), switched, '2025-03-31', 'quarter');
    expect(book.columns[4].values.GP).toBe(160);
    expect(book.columns[0].values.BEGIN).toBeNull();
    expect(book.columns[1].values.BEGIN).toBe(1);
    expect(book.columns[3].values.LTM_REV).toBe(400);
    expect(book.columns[0].values.CF_DA).toBeNull();
    expect(book.columns[1].values.CF_DA).toBe(4);
    expect(book.columns[4].values.RETAINED).toBe(150);
  });


  it('shows only the lines a template assigns and still calculates from the rest', () => {
    const laid = applyStatementLayout(catalog, {
      name: 'Services borrower',
      lines: [
        { code: 'REV', label: 'Net sales', order: 1 },
        { code: 'GP', order: 2 },
        { code: 'EBITDA', order: 3 },
      ],
    });
    expect(linesForSection(laid, 'Income statement', 'quarter').map((attr) => attr.name)).toEqual(['Net sales', 'Gross profit', 'EBITDA']);
    expect(gridSections(laid, [])).toEqual(['Income statement']);
    expect(headlineAttributes(laid)).toEqual([]);
    const book = projectStatementBook(periods(), laid, '2025-03-31', 'quarter');
    expect(book.columns[4].values.GP).toBe(160);
    expect(book.columns[4].values.EBITDA).toBe(140);
  });

  it('keeps the catalog order when a template has none, and drops a heading left with no lines', () => {
    const everything = catalog.map((attr) => ({ code: attr.code, order: 0 }));
    expect(linesForSection(applyStatementLayout(catalog, { lines: everything }), 'Income statement', 'quarter').map((attr) => attr.code))
      .toEqual(linesForSection(catalog, 'Income statement', 'quarter').map((attr) => attr.code));
    const headingOnly = applyStatementLayout(catalog, {
      lines: catalog.filter((attr) => attr.section === 'Income statement' || attr.role === 'section').map((attr) => ({ code: attr.code })),
    });
    expect(gridSections(headingOnly, [])).toEqual(['Income statement']);
    expect(applyStatementLayout(catalog, null)).toBe(catalog);
  });

  it('merges the layouts of a borrower whose periods changed template', () => {
    const merged = mergeStatementLayouts([
      { name: 'Old', lines: [{ code: 'REV', label: 'Revenue' }, { code: 'COGS' }] },
      { name: 'New', lines: [{ code: 'REV', label: 'Net sales' }, { code: 'GP' }] },
    ]);
    expect(merged?.name).toBe('New');
    expect(merged?.lines.map((line) => line.code).sort()).toEqual(['COGS', 'GP', 'REV']);
    expect(merged?.lines.find((line) => line.code === 'REV')?.label).toBe('Net sales');
    expect(mergeStatementLayouts([{ lines: [] }])).toBeNull();
  });

  it('keeps the statement period on each column so a cell can open that record', () => {
    const sourced = periods().map((period, index) => ({ ...period, entityId: `period-${index}`, entityName: period.end }));
    const quarter = projectStatementBook(sourced, catalog, '2025-03-31', 'quarter');
    expect(quarter.columns[2]).toMatchObject({ entityId: 'period-2', entityName: '2024-09-30' });
    expect(quarter.pinned).toMatchObject({ entityId: 'period-4', end: '2025-03-31' });
    const month = projectStatementBook(sourced.slice(0, 1), catalog, '2024-03-31', 'month');
    expect(month.columns.map((column) => column.entityId)).toEqual(['period-0', 'period-0', 'period-0']);
  });

  it('works out the twelve months from the four actual quarters, not the latest one', () => {
    const sourced = periods().map((period, index) => ({ ...period, entityId: `period-${index}`, entityName: period.end }));
    const book = projectStatementBook(sourced, catalog, '2025-03-31', 'quarter');
    const pinned = book.pinned!;
    const ga = catalog.find((item) => item.code === 'GA')!;
    const working = statementWorking(ga, pinned, catalog)!;
    expect(working.sums).toBe(true);
    expect(working.parts.map((part) => part.column?.entityId)).toEqual(['period-1', 'period-2', 'period-3', 'period-4']);
    expect(working.parts.reduce((total, part) => total + (part.value || 0), 0)).toBe(pinned.values.GA);
    // A reported quarter is its own record's value.
    expect(statementWorking(ga, book.columns[4], catalog)).toBeNull();

    // A balance is the latest quarter's; a margin is its formula over the twelve-month figures.
    const cash = statementWorking(catalog.find((item) => item.code === 'CASH')!, pinned, catalog)!;
    expect(cash.parts).toHaveLength(1);
    expect(cash.parts[0]).toMatchObject({ value: 5, column: { entityId: 'period-4' } });
    const margin = statementWorking(catalog.find((item) => item.code === 'MARGIN')!, pinned, catalog)!;
    expect(margin.parts.map((part) => [part.code, part.value])).toEqual([['EBITDA', 300], ['REV', 500]]);
    expect(margin.parts[0].column).toBe(pinned);

    // The LTM revenue headline adds up the same four quarters.
    const ltm = statementWorking(catalog.find((item) => item.code === 'LTM_REV')!, pinned, catalog)!;
    expect(ltm.parts.map((part) => part.value)).toEqual([100, 100, 100, 200]);
    expect(ltm.sums).toBe(true);
  });

  it('works out calculated quarter lines and months from their inputs', () => {
    const book = projectStatementBook(periods(), catalog, '2025-03-31', 'quarter');
    const gross = statementWorking(catalog.find((item) => item.code === 'GP')!, book.columns[4], catalog)!;
    expect(gross.formula).toBe('Gross profit = Revenue − Cost of revenue.');
    expect(gross.parts.map((part) => [part.code, part.value])).toEqual([['REV', 200], ['COGS', 40]]);
    const change = statementWorking(catalog.find((item) => item.code === 'CF_AR')!, book.columns[1], catalog)!;
    expect(change.parts.map((part) => [part.code, part.value, part.column?.key])).toEqual([['AR', 20, '2024-03-31'], ['AR', 24, '2024-06-30']]);
    const months = projectStatementBook(periods(), catalog, '2025-03-31', 'month');
    const month = statementWorking(catalog.find((item) => item.code === 'REV')!, months.columns[14], catalog)!;
    expect(month.parts[0]).toMatchObject({ value: 200, column: { key: '2025-03-31' } });
  });

  describe('twelve months from a reported LTM when fewer than four quarters are on file', () => {
    const ltm = (end: string, values: Record<string, number>, periodType = 'LTM'): StatementPeriod => ({ end, values, periodType, entityId: `ltm-${end}`, entityName: `LTM ${end}` });
    const quarter = (end: string, values: Record<string, number>): StatementPeriod => ({ end, values, entityId: `q-${end}`, entityName: end });
    const reportedLtm = ltm('2024-12-31', { REV: 480, COGS: 200, GA: 40, CASH: 9, DA: 16, NI: 50, AR: 30 });
    const latest = quarter('2025-03-31', { REV: 200, COGS: 40, GA: 20, CASH: 5, DA: 4, NI: 50, AR: 36 });

    it('rolls the LTM forward with the same quarter a year before', () => {
      const book = projectStatementBook([quarter('2024-03-31', { REV: 100, COGS: 50, GA: 10, CASH: 1, DA: 4, NI: 10, AR: 20 }), latest, reportedLtm], catalog, '2025-03-31', 'quarter');
      const pinned = book.pinned!;
      expect(book.columns.map((column) => column.end)).toEqual(['2024-03-31', '2025-03-31']);
      expect(pinned.sublabel).toBe('Pro forma');
      expect(pinned.values.REV).toBe(480 + 200 - 100);
      expect(pinned.values.LTM_REV).toBe(580);
      expect(pinned.values.CASH).toBe(5);
      expect(pinned.values.MARGIN).toBeCloseTo(pinned.values.EBITDA! / 580, 6);
      const working = statementWorking(catalog.find((item) => item.code === 'REV')!, pinned, catalog)!;
      expect(working.parts.map((part) => [part.label, part.op, part.value, part.column?.entityId])).toEqual([
        ['LTM Dec 2024', 'add', 480, 'ltm-2024-12-31'],
        ['Add Q1 2025', 'add', 200, 'q-2025-03-31'],
        ['Less Q1 2024', 'less', 100, 'q-2024-03-31'],
      ]);
    });

    it('takes a quarter of the LTM off when the quarter a year before is not on file', () => {
      const book = projectStatementBook([latest, reportedLtm], catalog, '2025-03-31', 'quarter');
      const pinned = book.pinned!;
      expect(pinned.values.REV).toBe(480 + 200 - 120);
      expect(pinned.values.GA).toBe(40 + 20 - 10);
      expect(pinned.twelve?.REV).toMatchObject({ kind: 'rolled' });
      const tile = statementWorking(catalog.find((item) => item.code === 'LTM_REV')!, pinned, catalog)!;
      expect(tile.parts.map((part) => part.value)).toEqual([480, 200, 120]);
      expect(tile.parts[2].column).toBeUndefined();
    });

    it('shows the LTM as reported at its own quarter end, and alone when no quarter is on file', () => {
      const same = projectStatementBook([latest, ltm('2025-03-31', { REV: 610, COGS: 200, GA: 44 })], catalog, '2025-03-31', 'quarter');
      expect(same.pinned).toMatchObject({ sublabel: 'Reported', values: { REV: 610 } });
      const alone = projectStatementBook([ltm('2024-12-31', { REV: 480, COGS: 200, GA: 40, CASH: 9 }, 'YEAR')], catalog, '2025-03-31', 'quarter');
      expect(alone.columns).toEqual([]);
      expect(alone.pinned).toMatchObject({ end: '2024-12-31', entityId: 'ltm-2024-12-31', values: { REV: 480, CASH: 9, LTM_REV: 480 } });
      expect(statementWorking(catalog.find((item) => item.code === 'REV')!, alone.pinned!, catalog)!.parts[0].label).toBe('FY 2024');
    });

    it('uses the sum of four quarters once they are on file, and says when the quarters fall short', () => {
      const four = projectStatementBook([...periods(), ltm('2024-12-31', { REV: 999 })], catalog, '2025-03-31', 'quarter');
      expect(four.pinned).toMatchObject({ sublabel: '', values: { REV: 500 } });
      const short = projectStatementBook([latest], catalog, '2025-03-31', 'quarter');
      expect(short.pinned).toMatchObject({ sublabel: 'Partial', values: { REV: 200, LTM_REV: null } });
    });
  });
});
