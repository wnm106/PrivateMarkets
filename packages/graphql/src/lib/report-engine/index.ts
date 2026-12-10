/**
 * The report engine (docs/REPORT_BUILDER.md). Pure modules: a definition and bound
 * data go in, laid-out pages and every figure's binding come out. The writers
 * (pdf.ts) and the server font loader (fonts-node.ts) are Node only and are
 * imported by path, not from here, so the browser never pulls them in.
 */
export * from './model';
export * from './format';
export * from './theme';
export * from './definition';
export * from './bindings';
export { Evaluator, truthy, type Scope, type Result, type Value } from './formula';
export { layoutDocument, withoutEmptyColumns, type Column, type Row, type RowKind, type DocBlock, type DocSpec, type BarItem, type ChartBlock, type ChartPoint, type ChartSeries, type SlideSpec, Tables } from './layout';
export { niceTicks, tickLabels } from './chart-layout';
export { layoutDeck, deckTheme } from './deck-layout';
export { buildWorkbook, stampWorkbook, type Workbook, type WbSheet, type WbCell, type CellStyle } from './workbook-model';
export { layoutWorkbook, SHEET_PAGE } from './workbook-layout';
export { toExcelFormula, colLetter, cellRef } from './excel-formula';
export { officeNumberFormat, excelNumberFormat } from './office-format';
export * from './fonts';
export * from './edit';
export { buildDocument, renderDocument, atPointer, withPointer, type BuiltDocument, type RenderedDocument, type CheckResult } from './interpret';
export { TypeSetter, FEATURES, type FontFiles } from './typesetter';
