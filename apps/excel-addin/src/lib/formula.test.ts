import { describe, expect, it } from 'vitest';
import { asOfArgument, buildTapFormula, looksLikeReference, parseTapFormula, quoteExcelString, reenteredTableFormula, reenteredTapFormula, SHORT_NAME_FORMULA, SHORT_NAMES, shortNameState, shortNameStateFor, splitArguments, tapCellsToReenter, withCurrentNamespace, withShortNames } from './formula';

describe('buildTapFormula', () => {
  it('writes =TAP when the workbook has the name, and the full name when it does not', () => {
    const formula = { attribute: { kind: 'text' as const, value: 'NAV' }, entity: { kind: 'text' as const, value: 'FUND-1' }, asOf: null };
    expect(buildTapFormula(formula, true)).toBe('=TAP("NAV", "FUND-1")');
    expect(buildTapFormula(formula, false)).toBe('=TAPESTRAI.TAP("NAV", "FUND-1")');
  });

  it('quotes text and keeps a cell reference as a reference', () => {
    const formula = {
      attribute: { kind: 'text' as const, value: 'Ending NAV' },
      entity: { kind: 'text' as const, value: 'The "Apex" Fund' },
      asOf: asOfArgument('$B$1'),
    };
    expect(buildTapFormula(formula, true)).toBe('=TAP("Ending NAV", "The ""Apex"" Fund", $B$1)');
  });

  it('quotes a typed date', () => {
    expect(asOfArgument('2026-09-30')).toEqual({ kind: 'text', value: '2026-09-30' });
    expect(asOfArgument('  ')).toBeNull();
  });
});

describe('parseTapFormula', () => {
  it('reads back what the builder writes', () => {
    const written = '=TAP("Ending NAV", "The ""Apex"" Fund", $B$1)';
    expect(parseTapFormula(written)).toEqual({
      attribute: { kind: 'text', value: 'Ending NAV' },
      entity: { kind: 'text', value: 'The "Apex" Fund' },
      asOf: { kind: 'expression', value: '$B$1' },
    });
  });

  it('reads the full name, any case, and expressions with commas inside', () => {
    expect(parseTapFormula('=tapestry.tap(A2, "FUND-1", DATE(2026, 9, 30))')).toEqual({
      attribute: { kind: 'expression', value: 'A2' },
      entity: { kind: 'text', value: 'FUND-1' },
      asOf: { kind: 'expression', value: 'DATE(2026, 9, 30)' },
    });
  });

  it('ignores formulas that are not one TAP call', () => {
    expect(parseTapFormula('=SUM(A1:A3)')).toBeNull();
    expect(parseTapFormula('=TAP("NAV")')).toBeNull();
    expect(parseTapFormula('=TAP("NAV","X")+1')).toBeNull();
    expect(parseTapFormula('=TAP("NAV, "X")')).toBeNull();
    expect(parseTapFormula(42)).toBeNull();
  });
});

describe('helpers', () => {
  it('escapes quotes the way Excel does', () => {
    expect(quoteExcelString('a"b')).toBe('"a""b"');
  });

  it('splits only at top-level commas', () => {
    expect(splitArguments('"a,b", C1, IF(x, 1, 2)')).toEqual(['"a,b"', 'C1', 'IF(x, 1, 2)']);
    expect(splitArguments('"open')).toBeNull();
  });

  it('knows a cell reference', () => {
    for (const ref of ['B1', '$B$1', 'Sheet1!B1', "'Q3 marks'!$C$12"]) expect(looksLikeReference(ref)).toBe(true);
    for (const text of ['2026-09-30', 'NAV', 'B', '1']) expect(looksLikeReference(text)).toBe(false);
  });

  it('keeps the as-of and the Known optional in the TAP name', () => {
    expect(SHORT_NAME_FORMULA).toBe('=LAMBDA(attribute, entity, [as_of], [known], TAPESTRAI.TAP(attribute, entity, IF(ISOMITTED(as_of), "", as_of), IF(ISOMITTED(known), "", known)))');
  });

  it('tells the current TAP name from an older one and from a TAP name of the workbook\'s own', () => {
    expect(shortNameState(SHORT_NAME_FORMULA)).toBe('current');
    // As Excel may hand it back: no spaces, _xlfn./_xlpm. prefixes.
    expect(shortNameState('=_xlfn.LAMBDA(_xlpm.attribute,_xlpm.entity,[_xlpm.as_of],[_xlpm.known],TAPESTRAI.TAP(_xlpm.attribute,_xlpm.entity,IF(_xlfn.ISOMITTED(_xlpm.as_of),"",_xlpm.as_of),IF(_xlfn.ISOMITTED(_xlpm.known),"",_xlpm.known)))')).toBe('current');
    expect(shortNameState('=LAMBDA(attribute, entity, [as_of], TAPESTRAI.TAP(attribute, entity, IF(ISOMITTED(as_of), "", as_of)))')).toBe('older');
    expect(shortNameState('=LAMBDA(attribute, entity, [as_of], TAPESTRY.TAP(attribute, entity, IF(ISOMITTED(as_of), "", as_of)))')).toBe('older');
    expect(shortNameState('=Sheet1!$A$1')).toBe('other');
    expect(shortNameState('=LAMBDA(x, x*2)')).toBe('other');
    expect(shortNameState(undefined)).toBe('other');
  });
});

describe('TAP cells Excel read before the add-in loaded', () => {
  const asOf = "'Live settings'!$B$4";
  it('reads the forms Excel shows for them', () => {
    for (const formula of [
      `=@TAPESTRAI.TAP("STATEMENT_INTEREST","Halyard Systems Mar 2026",${asOf})`,
      `=_xldudf_TAPESTRAI_TAP("STATEMENT_INTEREST","Halyard Systems Mar 2026",${asOf})`,
      `='FUNCRES.XLAM'!_xldudf_TAPESTRAI_TAP("STATEMENT_INTEREST","Halyard Systems Mar 2026",${asOf})`,
    ]) {
      expect(reenteredTapFormula(formula, true)).toBe(`=TAP("STATEMENT_INTEREST", "Halyard Systems Mar 2026", ${asOf})`);
      expect(reenteredTapFormula(formula, false)).toBe(`=TAPESTRAI.TAP("STATEMENT_INTEREST", "Halyard Systems Mar 2026", ${asOf})`);
    }
  });

  it('writes again the cells showing #NAME? or a stored form, and working TAPESTRAI.TAP cells as =TAP', () => {
    const formulas = [
      ['=TAPESTRAI.TAP("A","X")', '=@TAPESTRAI.TAP("B","X")', '=SUM(A1:B1)', 'text'],
      ['=TAP("C","X")', '=TAP("D","X")', 42, ''],
    ];
    const values = [
      [1, 2, 3, 'text'],
      ['#NAME?', 5, 42, ''],
    ];
    expect(tapCellsToReenter(formulas, values, true)).toEqual([
      { row: 0, column: 0, formula: '=TAP("A","X")' },
      { row: 0, column: 1, formula: '=TAP("B","X")' },
      { row: 1, column: 0, formula: '=TAP("C","X")' },
    ]);
    // Without the TAP name a working cell stays; a #NAME? =TAP cell becomes the function.
    expect(tapCellsToReenter(formulas, values, false)).toEqual([
      { row: 0, column: 1, formula: '=TAPESTRAI.TAP("B","X")' },
      { row: 1, column: 0, formula: '=TAPESTRAI.TAP("C","X")' },
    ]);
  });
});

describe('short names for every function', () => {
  const all = new Set(SHORT_NAMES.map((item) => item.name));
  const live = "'Live settings'!$B$5,'Live settings'!$B$4,'Live settings'!$B$12,'Live settings'!$B$6";

  it('has a LAMBDA for each function, with its arguments in order', () => {
    expect(SHORT_NAMES.map((item) => [item.name, item.fn])).toEqual([['TAP', 'TAP'], ['TAPROW', 'ROWFIELD'], ['TAPROWS', 'ALLROWS'], ['TAPCOUNT', 'ROWCOUNT']]);
    expect(SHORT_NAMES[1].formula).toBe('=LAMBDA(query, field, n, record, as_of, template, [known], TAPESTRAI.ROWFIELD(query, field, n, record, as_of, template, IF(ISOMITTED(known), "", known)))');
    for (const item of SHORT_NAMES) expect(shortNameStateFor(item.name, item.formula)).toBe('current');
    expect(shortNameStateFor('TAPROW', '=Sheet1!$A$1')).toBe('other');
    expect(shortNameStateFor('TAPROW', '=LAMBDA(x, x*2)')).toBe('other');
  });

  it('writes every call under its short name, stored forms and the old namespace included', () => {
    expect(withShortNames(`=_xldudf_TAPESTRAI_ROWFIELD("tranches","TRANCHE_SIZE",3,${live})`, all)).toBe(`=TAPROW("tranches","TRANCHE_SIZE",3,${live})`);
    expect(withShortNames(`=IFERROR(@TAPESTRAI.ROWFIELD("q","A",1,${live})/TAPESTRY.ROWCOUNT("q",${live}),"")`, all)).toBe(`=IFERROR(TAPROW("q","A",1,${live})/TAPCOUNT("q",${live}),"")`);
    expect(withShortNames(`=SUM('FUNCRES.XLAM'!_xldudf_TAPESTRAI_ALLROWS("ltm","REV",${live}))`, all)).toBe(`=SUM(TAPROWS("ltm","REV",${live}))`);
    expect(withShortNames(`=TAPESTRAI.TAP("NAV","FUND-1")&" TAPESTRAI.TAP("`, all)).toBe(`=TAP("NAV","FUND-1")&" TAPESTRAI.TAP("`);
    // A name the workbook lacks keeps the function.
    expect(withShortNames('=_xldudf_TAPESTRAI_ROWCOUNT("q",B5,B4,B12)', new Set(['TAP']))).toBe('=TAPESTRAI.ROWCOUNT("q",B5,B4,B12)');
    expect(withShortNames('=SUM(A1:A3)', all)).toBe('=SUM(A1:A3)');
  });

  it('picks up a report sheet\'s cells, working or not', () => {
    const found = tapCellsToReenter([[`=TAPESTRAI.ROWFIELD("q","A",1,${live})`, `=TAPROW("q","A",1,${live})`, '=B1*2']], [[10, 10, 20]], all);
    expect(found).toEqual([{ row: 0, column: 0, formula: `=TAPROW("q","A",1,${live})` }]);
  });
});

describe('table functions read from a file', () => {
  it('writes the stored name back as TAPESTRAI.X, without the implicit @', () => {
    expect(reenteredTableFormula(`=_xldudf_TAPESTRAI_ROWFIELD("tranches","TRANCHE_SIZE",3,'Live settings'!$B$5,'Live settings'!$B$4,'Live settings'!$B$11)`))
      .toBe(`=TAPESTRAI.ROWFIELD("tranches","TRANCHE_SIZE",3,'Live settings'!$B$5,'Live settings'!$B$4,'Live settings'!$B$11)`);
    expect(reenteredTableFormula('=@TAPESTRAI.ROWCOUNT("tranches",B5,B4,B11)')).toBe('=TAPESTRAI.ROWCOUNT("tranches",B5,B4,B11)');
    expect(reenteredTableFormula('=SUM(A1:A4)')).toBeNull();
  });

  it('is picked up with TAP cells that need writing again', () => {
    const found = tapCellsToReenter([['=_xldudf_TAPESTRAI_ROWCOUNT("q",B5,B4,B11)', '=TAPESTRAI.ROWCOUNT("q",B5,B4,B11)']], [['#NAME?', 3]], false);
    expect(found).toEqual([{ row: 0, column: 0, formula: '=TAPESTRAI.ROWCOUNT("q",B5,B4,B11)' }]);
  });
});

describe('the Known argument', () => {
  it('writes and reads a fourth argument, as =TAP when the workbook has the TAP name', () => {
    const formula = { attribute: { kind: 'text' as const, value: 'NAV' }, entity: { kind: 'text' as const, value: 'FUND-1' }, asOf: { kind: 'expression' as const, value: "'Live settings'!$B$4" }, known: { kind: 'expression' as const, value: "'Live settings'!$B$6" } };
    const text = buildTapFormula(formula, true);
    expect(text).toBe(`=TAP("NAV", "FUND-1", 'Live settings'!$B$4, 'Live settings'!$B$6)`);
    expect(parseTapFormula(text)).toEqual(formula);
    // A report's cells arrive stored as the function; they are written again as =TAP.
    expect(reenteredTapFormula(`=_xldudf_TAPESTRAI_TAP("NAV","FUND-1",'Live settings'!$B$4,'Live settings'!$B$6)`, true)).toBe(text);
    // Without the TAP name (another TAP name, or no LAMBDA), the function itself.
    expect(buildTapFormula(formula, false)).toBe(`=TAPESTRAI.TAP("NAV", "FUND-1", 'Live settings'!$B$4, 'Live settings'!$B$6)`);
    // A Known with no as-of keeps the as-of blank.
    expect(buildTapFormula({ ...formula, asOf: null }, true)).toBe(`=TAP("NAV", "FUND-1", "", 'Live settings'!$B$6)`);
  });
});

describe('the old TAPESTRY namespace', () => {
  it('renames every call, in each form Excel shows it, and leaves quoted text alone', () => {
    expect(withCurrentNamespace('=TAPESTRY.TAP("NAV","FUND-1")')).toBe('=TAPESTRAI.TAP("NAV","FUND-1")');
    expect(withCurrentNamespace('=@tapestry.tap("NAV","FUND-1")')).toBe('=@TAPESTRAI.TAP("NAV","FUND-1")');
    expect(withCurrentNamespace(`='FUNCRES.XLAM'!_xldudf_TAPESTRY_ROWCOUNT("q",B5,B4,B11)`)).toBe(`='FUNCRES.XLAM'!_xldudf_TAPESTRAI_ROWCOUNT("q",B5,B4,B11)`);
    expect(withCurrentNamespace('=SUM(TAPESTRY.ALLROWS("ltm","X",B5,B4,B12,FALSE),TAPESTRY.TAP("A","B"))*2'))
      .toBe('=SUM(TAPESTRAI.ALLROWS("ltm","X",B5,B4,B12,FALSE),TAPESTRAI.TAP("A","B"))*2');
    expect(withCurrentNamespace('=TAPESTRY.TAP("TAPESTRY.TAP(", "a ""TAPESTRY.ROWFIELD("" b")')).toBe('=TAPESTRAI.TAP("TAPESTRY.TAP(", "a ""TAPESTRY.ROWFIELD("" b")');
    expect(withCurrentNamespace('=MYTAPESTRY.TAP(1)')).toBe('=MYTAPESTRY.TAP(1)');
    expect(withCurrentNamespace('=SUM(A1:B1)')).toBe('=SUM(A1:B1)');
  });

  it('still reads an old call as a TAP formula', () => {
    expect(parseTapFormula('=TAPESTRY.TAP("NAV", "FUND-1")')).toEqual(parseTapFormula('=TAPESTRAI.TAP("NAV", "FUND-1")'));
    expect(reenteredTapFormula('=_xldudf_TAPESTRY_TAP("NAV","FUND-1")', false)).toBe('=TAPESTRAI.TAP("NAV", "FUND-1")');
    expect(reenteredTableFormula('=@TAPESTRY.ROWCOUNT("q",B5,B4,B11)')).toBe('=TAPESTRAI.ROWCOUNT("q",B5,B4,B11)');
  });

  it('writes again every cell that calls the old namespace, even when it still shows a value', () => {
    const formulas = [[
      '=TAPESTRY.TAP("A","X")',
      '=IF(TAPESTRY.ROWCOUNT("q",B5,B4,B11)>6,"more","")',
      '=TAPESTRY.TAP("A","X")*2',
      '=TAPESTRAI.TAP("A","X")',
      '="TAPESTRY.TAP(1)"',
    ]];
    const values = [[1, 'more', 2, 1, 'TAPESTRY.TAP(1)']];
    expect(tapCellsToReenter(formulas, values, true)).toEqual([
      { row: 0, column: 0, formula: '=TAP("A","X")' },
      { row: 0, column: 1, formula: '=IF(TAPESTRAI.ROWCOUNT("q",B5,B4,B11)>6,"more","")' },
      { row: 0, column: 2, formula: '=TAP("A","X")*2' },
      { row: 0, column: 3, formula: '=TAP("A","X")' },
    ]);
    // With every short name, the table function too.
    expect(tapCellsToReenter(formulas, values, new Set(SHORT_NAMES.map((item) => item.name)))[1]).toEqual({ row: 0, column: 1, formula: '=IF(TAPCOUNT("q",B5,B4,B11)>6,"more","")' });
  });
});
