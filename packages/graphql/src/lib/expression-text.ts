/**
 * Expression text: QUANTITY * PRICE written as a person types it, compiled to the
 * expression tree the expression library evaluates (`expression-library.ts`).
 *
 * One parser for every editor that takes a formula. Calculated attributes use it
 * as it always was. Report formulas turn on two options:
 *  - `dottedNames`: a name may be a query column or a related record's field,
 *    `positions.MARKET_VALUE` or `iss.SECTOR`;
 *  - `comparisons`: `=`, `<>`, `<`, `<=`, `>`, `>=`, `AND` and `OR`, compiled to the
 *    functions EQ, NE, LT, LE, GT, GE, AND and OR, so a section can say when it shows.
 */
import { AS_OF_PERIOD_CODES } from './expression-library';

/** Date offsets a performance formula can name without parentheses. QTD is the last day of the prior quarter. */
export const PERFORMANCE_WINDOWS = new Set(['ITD', 'YTD', 'QTD', 'MTD', 'LTM']);

export interface ExpressionTextOptions {
  dottedNames?: boolean;
  comparisons?: boolean;
}

/** Accepts QUANTITY * PRICE or a JSON expression object. */
export function compileExpressionText(source: string, options: ExpressionTextOptions = {}): unknown {
  const text = source.trim();
  if (!text) throw new Error('Enter an expression');
  if (text.startsWith('{') || text.startsWith('[')) return JSON.parse(text);
  return new InfixParser(text, options).parse();
}

export function stampAsOf(expr: unknown, when: unknown): unknown {
  if (!expr || typeof expr !== 'object') return expr;
  const node = expr as Record<string, unknown>;
  if (typeof node.ref === 'string') {
    if (node.ref.toUpperCase() === 'CURRENT_DATE' || node.asOf) return expr;
    return { ...node, asOf: when };
  }
  if (Array.isArray(node.args)) return { ...node, args: node.args.map((arg) => stampAsOf(arg, when)) };
  return expr;
}

const COMPARISONS: Array<[string, string]> = [
  ['<=', 'LE'],
  ['>=', 'GE'],
  ['<>', 'NE'],
  ['=', 'EQ'],
  ['<', 'LT'],
  ['>', 'GT'],
];

class InfixParser {
  private index = 0;
  private readonly name: RegExp;

  constructor(private readonly source: string, private readonly options: ExpressionTextOptions) {
    this.name = options.dottedNames ? /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/ : /^[A-Za-z_][A-Za-z0-9_]*/;
  }

  parse(): unknown {
    const expr = this.parseTop();
    this.skip();
    if (this.index < this.source.length) throw new Error(`Unexpected "${this.source.slice(this.index)}"`);
    return expr;
  }

  private parseTop(): unknown {
    return this.options.comparisons ? this.parseOr() : this.parseAdd();
  }

  private skip(): void {
    while (this.source[this.index] === ' ' || this.source[this.index] === '\n' || this.source[this.index] === '\t') this.index += 1;
  }

  private parseOr(): unknown {
    let left = this.parseAnd();
    while (this.matchWord('OR')) left = { fn: 'OR', args: [left, this.parseAnd()] };
    return left;
  }

  private parseAnd(): unknown {
    let left = this.parseCompare();
    while (this.matchWord('AND')) left = { fn: 'AND', args: [left, this.parseCompare()] };
    return left;
  }

  private parseCompare(): unknown {
    const left = this.parseAdd();
    this.skip();
    for (const [symbol, fn] of COMPARISONS) {
      if (this.source.startsWith(symbol, this.index)) {
        this.index += symbol.length;
        return { fn, args: [left, this.parseAdd()] };
      }
    }
    return left;
  }

  private parseAdd(): unknown {
    let left = this.parseMul();
    for (;;) {
      this.skip();
      const op = this.source[this.index];
      if (op !== '+' && op !== '-') break;
      this.index += 1;
      const right = this.parseMul();
      left = { op: op === '+' ? 'add' : 'sub', args: [left, right] };
    }
    return left;
  }

  private parseMul(): unknown {
    let left = this.parseUnary();
    for (;;) {
      this.skip();
      const op = this.source[this.index];
      if (op !== '*' && op !== '/') break;
      this.index += 1;
      const right = this.parseUnary();
      left = { op: op === '*' ? 'mul' : 'div', args: [left, right] };
    }
    return left;
  }

  private parseUnary(): unknown {
    this.skip();
    if (this.source[this.index] === '-') {
      this.index += 1;
      return { op: 'neg', args: [this.parseUnary()] };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): unknown {
    const atom = this.parseAtom();
    if (this.matchWord('AS')) {
      if (!this.matchWord('OF')) throw new Error('Expected OF after AS');
      return stampAsOf(atom, this.parseAtom());
    }
    return atom;
  }

  private matchWord(word: string): boolean {
    this.skip();
    const match = new RegExp(`^${word}(?![A-Za-z0-9_])`, 'i').exec(this.source.slice(this.index));
    if (!match) return false;
    this.index += match[0].length;
    return true;
  }

  private parseAtom(): unknown {
    this.skip();
    const char = this.source[this.index];
    if (char === '(') {
      this.index += 1;
      const inner = this.parseTop();
      this.skip();
      if (this.source[this.index] !== ')') throw new Error('Missing )');
      this.index += 1;
      return inner;
    }
    if (char === '"') {
      const match = /^"((?:[^"\\]|\\.)*)"/.exec(this.source.slice(this.index));
      if (!match) throw new Error('Missing closing quote');
      this.index += match[0].length;
      return { const: match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') };
    }
    if ((char >= '0' && char <= '9') || char === '.') {
      const match = /^[0-9]+(\.[0-9]+)?/.exec(this.source.slice(this.index));
      if (!match) throw new Error('Invalid number');
      this.index += match[0].length;
      return { const: Number(match[0]) };
    }
    const name = this.name.exec(this.source.slice(this.index));
    if (!name) throw new Error('Expected an attribute, number, or (');
    this.index += name[0].length;
    this.skip();
    const upper = name[0].toUpperCase();
    if (PERFORMANCE_WINDOWS.has(upper)) {
      if (this.source[this.index] === '(') throw new Error(`${upper} is a date offset and takes no arguments`);
      return { fn: upper, args: [] };
    }
    if (this.source[this.index] === '(') {
      this.index += 1;
      const args: unknown[] = [];
      this.skip();
      if (this.source[this.index] !== ')') {
        for (;;) {
          args.push(this.parseTop());
          this.skip();
          if (this.source[this.index] === ',') {
            this.index += 1;
            continue;
          }
          break;
        }
      }
      this.skip();
      if (this.source[this.index] !== ')') throw new Error(`Missing ) after ${name[0]}`);
      this.index += 1;
      return this.finishCall(upper, args);
    }
    if (AS_OF_PERIOD_CODES.has(upper)) return { fn: upper, args: [] };
    return { ref: name[0] };
  }

  private finishCall(name: string, args: unknown[]): unknown {
    if (!AS_OF_PERIOD_CODES.has(name)) return { fn: name, args };
    if (args.length !== 1) throw new Error(`${name} expects the attribute to read`);
    const arg = args[0] as Record<string, unknown> | null;
    if (arg && arg.ref === 'CURRENT_DATE') return { fn: name, args: [] };
    return stampAsOf(args[0], { fn: name, args: [] });
  }
}
