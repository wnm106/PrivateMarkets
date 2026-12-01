/**
 * Report formulas as Excel formulas, where Excel can work them out from cells in the
 * same workbook: a column worked out from other columns of its row (=B5-C5), and a
 * total over a column's rows (=SUBTOTAL(9,D5:D20)). A formula that reads anything
 * Excel does not have (a record's value, a named formula, a query's first row) is not
 * translated, and the cell keeps its value instead. Every translated cell also carries
 * the value the report worked out, so the file opens with numbers before Excel
 * recalculates, and the figures match the PDF. Pure.
 */
import { compileFormula } from './definition';

type Node = Record<string, any>;

/** Column letters for a 1-based column: 1 is A, 27 is AA. */
export function colLetter(c: number): string {
  let s = '';
  for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export const cellRef = (r: number, c: number) => `${colLetter(c)}${r}`;

const BINARY: Record<string, string> = { add: '+', sub: '-', mul: '*', div: '/' };
const COMPARE: Record<string, string> = { EQ: '=', NE: '<>', LT: '<', LE: '<=', GT: '>', GE: '>=' };
/** Report functions Excel has under the same name and arguments. */
const SAME = new Set(['ABS', 'ROUND', 'ROUNDUP', 'ROUNDDOWN', 'SQRT', 'POWER', 'LN', 'EXP', 'MOD', 'INT', 'SIGN']);
const AGGREGATES = new Set(['SUM', 'AVG', 'COUNT', 'MIN', 'MAX', 'WAVG']);

export interface ExcelContext {
  /** A name in the formula as a cell reference, or null when Excel cannot see it. */
  ref: (name: string) => string | null;
  /** An aggregate over rows (SUM(MARKET_VALUE)) as an Excel formula, or null when it cannot be one. */
  aggregate?: (fn: string, args: Node[]) => string | null;
}

/** The Excel formula (without "=") for report formula text, or null when Excel cannot work it out from the workbook. */
export function toExcelFormula(text: string, ctx: ExcelContext): string | null {
  let node: Node;
  try {
    node = compileFormula(text) as Node;
  } catch {
    return null;
  }
  // A bare reference to the cell's own value is not a formula: the cell keeps its value.
  if (typeof node.ref === 'string') return null;
  return toExcel(node, ctx);
}

function toExcel(n: Node, ctx: ExcelContext): string | null {
  if ('const' in n) {
    if (typeof n.const === 'number') return String(n.const);
    if (typeof n.const === 'string') return `"${n.const.replace(/"/g, '""')}"`;
    return null;
  }
  if (typeof n.ref === 'string') return ctx.ref(n.ref);
  if (n.op) {
    const args = (n.args as Node[]).map((a) => toExcel(a, ctx));
    if (args.some((a) => a === null)) return null;
    if (n.op === 'neg') return `-(${args[0]})`;
    return `(${args[0]}${BINARY[n.op]}${args[1]})`;
  }
  const fn = String(n.fn).toUpperCase();
  const raw = (n.args ?? []) as Node[];
  if (AGGREGATES.has(fn) && (raw.length === 1 || fn === 'WAVG')) return ctx.aggregate?.(fn, raw) ?? null;
  const args = raw.map((a) => toExcel(a, ctx));
  if (args.some((a) => a === null)) return null;
  if (COMPARE[fn]) return `(${args[0]}${COMPARE[fn]}${args[1]})`;
  if (fn === 'IF' || fn === 'AND' || fn === 'OR' || fn === 'NOT' || fn === 'ISBLANK') return `${fn}(${args.join(',')})`;
  if (fn === 'MIN' || fn === 'MAX') return `${fn}(${args.join(',')})`;
  if (SAME.has(fn)) return `${fn}(${args.join(',')})`;
  return null;
}

/** An aggregate over one column's rows: SUBTOTAL leaves out the subtotals between groups. */
export function columnAggregate(fn: string, range: string, weights?: string): string | null {
  switch (fn) {
    case 'SUM':
      return `SUBTOTAL(9,${range})`;
    case 'AVG':
      return `SUBTOTAL(1,${range})`;
    case 'COUNT':
      return `SUBTOTAL(3,${range})`;
    case 'MIN':
      return `SUBTOTAL(5,${range})`;
    case 'MAX':
      return `SUBTOTAL(4,${range})`;
    case 'WAVG':
      return weights ? `IFERROR(SUMPRODUCT(${range},${weights})/SUM(${weights}),"")` : null;
  }
  return null;
}
