/**
 * How a calculation's formula is written out in the Calculation tab: once in words, and once as a
 * column of worked figures. The caller says how an input and a constant read, by name or by value.
 */

export interface CalcText {
  /** An input attribute, by its code: its name, or its value as the attribute shows it. */
  operand: (code: string) => string;
  /** A literal in the formula, such as the 100 in a percentage. */
  constant: (literal: string) => string;
}

export interface WorkedLine {
  /** The operator that leads the line: '' on the first, then +, −, × or ÷. */
  op: string;
  text: string;
}

const SYMBOLS: Record<string, string> = { add: '+', sub: '−', mul: '×', div: '÷' };
const PRECEDENCE: Record<string, number> = { add: 1, sub: 1, mul: 2, div: 2 };

function binaryNode(expr: unknown): { op: string; left: unknown; right: unknown } | null {
  if (!expr || typeof expr !== 'object') return null;
  const node = expr as Record<string, unknown>;
  if (typeof node.op !== 'string' || node.op === 'neg' || !Array.isArray(node.args) || node.args.length !== 2) return null;
  return { op: node.op, left: node.args[0], right: node.args[1] };
}

/** Writes the formula on one line, bracketing a group only where leaving it bare would read as a different formula. */
export function describeCalcExpression(expr: unknown, text: CalcText, parent = 0, rightOfNonCommutative = false): string {
  if (expr == null) return '';
  if (typeof expr === 'string' || typeof expr === 'number') return String(expr);
  if (typeof expr !== 'object') return String(expr);
  const node = expr as Record<string, unknown>;
  if (typeof node.ref === 'string') return text.operand(node.ref);
  if ('const' in node) return text.constant(String(node.const));
  if (node.op === 'neg' && Array.isArray(node.args)) return `−${describeCalcExpression(node.args[0], text, 3)}`;
  const binary = binaryNode(expr);
  if (binary) {
    const own = PRECEDENCE[binary.op] || 3;
    const symbol = SYMBOLS[binary.op] || binary.op;
    const nonCommutative = binary.op === 'sub' || binary.op === 'div';
    const line = `${describeCalcExpression(binary.left, text, own)} ${symbol} ${describeCalcExpression(binary.right, text, own, nonCommutative)}`;
    return own < parent || (own === parent && rightOfNonCommutative) ? `(${line})` : line;
  }
  if (typeof node.fn === 'string' && Array.isArray(node.args)) {
    const args = node.args.map((arg) => describeCalcExpression(arg, text)).filter(Boolean).join(', ');
    return `${node.fn}(${args})`;
  }
  return '';
}

/**
 * The worked figures as a column: the formula's outermost chain of + and − (or × and ÷) is split one term
 * to a line, each line led by its operator, so a long formula grows down the panel rather than off its side.
 * A term that is itself a group stays on its line, bracketed where it needs to be.
 */
export function workedCalcLines(expr: unknown, text: CalcText): WorkedLine[] {
  const root = binaryNode(expr);
  const level = root ? PRECEDENCE[root.op] : 0;
  if (!root || !level) {
    const line = describeCalcExpression(expr, text);
    return line ? [{ op: '', text: line }] : [];
  }
  const terms: { op: string; term: unknown }[] = [];
  const walk = (term: unknown, op: string) => {
    const node = binaryNode(term);
    // The first term's chain unrolls as written; so does a chain after + or ×, where dropping its
    // brackets does not change the result. After − or ÷ it stays one bracketed term.
    if (node && PRECEDENCE[node.op] === level && (terms.length === 0 || op === 'add' || op === 'mul')) {
      walk(node.left, op);
      walk(node.right, node.op);
      return;
    }
    terms.push({ op: terms.length === 0 ? '' : op, term });
  };
  walk(root.left, '');
  walk(root.right, root.op);
  return terms.map(({ op, term }) => ({
    op: op ? SYMBOLS[op] || op : '',
    text: describeCalcExpression(term, text, level, op === 'sub' || op === 'div'),
  }));
}
