import { AS_OF_PERIOD_CODES } from './expression-library';
import { compileExpressionText, PERFORMANCE_WINDOWS } from '@tapestrai/graphql/src/lib/expression-text';

/** Date offsets a performance formula can name without parentheses. QTD is the last day of the prior quarter. */
export { PERFORMANCE_WINDOWS };

const PERFORMANCE_CALLS = new Set(['XIRR', 'MOIC', 'OPEN', 'FLOWS', 'CLOSE']);

/** Turns a calculation expression into the text shown in the editor. */
export function decompileCalcExpression(expr: unknown): string {
  if (expr == null) return '';
  if (typeof expr === 'string') {
    const text = expr.trim();
    if (!text) return '';
    try {
      return decompileCalcExpression(JSON.parse(text));
    } catch {
      return text;
    }
  }
  if (typeof expr !== 'object') return String(expr);
  const node = expr as Record<string, unknown>;
  if (typeof node.ref === 'string') {
    const period = periodFunction(node.asOf);
    if (period) return `${period}(${node.ref})`;
    if (node.asOf) return `${node.ref} AS OF ${decompileCalcExpression(node.asOf)}`;
    return node.ref;
  }
  if ('const' in node) return typeof node.const === 'string' ? JSON.stringify(node.const) : String(node.const);
  if (node.op === 'neg' && Array.isArray(node.args)) return `-${wrapped(node.args[0])}`;
  if (node.op === 'prior' && Array.isArray(node.args)) return `PRIOR(${wrapped(node.args[0])})`;
  if (node.op === 'cumsum' && Array.isArray(node.args)) return `CUMSUM(${wrapped(node.args[0])})`;
  if (node.op === 'when_prior' && Array.isArray(node.args)) return `WHEN_PRIOR(${wrapped(node.args[0])})`;
  if (node.op === 'trail' && Array.isArray(node.args)) {
    const periods = typeof node.periods === 'number' && node.periods > 0 ? node.periods : 4;
    return `TRAIL(${wrapped(node.args[0])}, ${periods})`;
  }
  if (typeof node.op === 'string' && Array.isArray(node.args) && node.args.length === 2) {
    const symbol = node.op === 'add' ? '+' : node.op === 'sub' ? '-' : node.op === 'mul' ? '*' : node.op === 'div' ? '/' : node.op;
    return `${wrapped(node.args[0])} ${symbol} ${wrapped(node.args[1])}`;
  }
  if (typeof node.fn === 'string' && Array.isArray(node.args)) {
    if (node.args.length === 0) return node.fn;
    return `${node.fn}(${node.args.map((arg) => wrapped(arg)).join(', ')})`;
  }
  return JSON.stringify(expr);
}

/** Arithmetic needs parentheses inside another operator. A period function is already a call. */
function compound(expr: unknown): boolean {
  if (!expr || typeof expr !== 'object') return false;
  const op = (expr as { op?: unknown }).op;
  return op === 'neg' || op === 'add' || op === 'sub' || op === 'mul' || op === 'div';
}

function wrapped(expr: unknown): string {
  const text = decompileCalcExpression(expr);
  return compound(expr) ? `(${text})` : text;
}

/** Attribute codes referenced by a compiled expression, in first-seen order. */
export function collectCalcRefs(expr: unknown, found: string[] = []): string[] {
  if (!expr || typeof expr !== 'object' || Array.isArray(expr)) return found;
  const node = expr as Record<string, unknown>;
  if (typeof node.ref === 'string' && node.ref.toUpperCase() !== 'CURRENT_DATE' && !found.includes(node.ref)) found.push(node.ref);
  if (node.asOf) collectCalcRefs(node.asOf, found);
  if (Array.isArray(node.args)) node.args.forEach((arg) => collectCalcRefs(arg, found));
  return found;
}

function periodFunction(asOf: unknown): string | null {
  if (!asOf || typeof asOf !== 'object') return null;
  const node = asOf as Record<string, unknown>;
  if (typeof node.fn === 'string' && Array.isArray(node.args) && node.args.length === 0 && AS_OF_PERIOD_CODES.has(node.fn)) return node.fn;
  return null;
}

/** Accepts QUANTITY * PRICE or a JSON expression object. The parser is shared with report formulas. */
export function compileCalcExpression(source: string): unknown {
  return compileExpressionText(source);
}

export interface CalcDraftToken {
  kind: 'field' | 'fn' | 'number' | 'string' | 'op' | 'paren' | 'comma' | 'keyword' | 'text';
  text: string;
  start: number;
  end: number;
}

/** Splits an infix draft into the chips shown in the expression builder. */
export function tokenizeCalcDraft(source: string, nullary: ReadonlySet<string> = new Set()): CalcDraftToken[] {
  const tokens: CalcDraftToken[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === ' ' || char === '\n' || char === '\t' || char === '\r') {
      index += 1;
      continue;
    }
    if (char === '(' || char === ')') {
      tokens.push({ kind: 'paren', text: char, start: index, end: index + 1 });
      index += 1;
      continue;
    }
    if (char === ',') {
      tokens.push({ kind: 'comma', text: ',', start: index, end: index + 1 });
      index += 1;
      continue;
    }
    if (char === '+' || char === '-' || char === '*' || char === '/') {
      tokens.push({ kind: 'op', text: char, start: index, end: index + 1 });
      index += 1;
      continue;
    }
    if (char === '"') {
      const match = /^"(?:[^"\\]|\\.)*"/.exec(source.slice(index));
      if (match) {
        tokens.push({ kind: 'string', text: match[0], start: index, end: index + match[0].length });
        index += match[0].length;
        continue;
      }
    }
    if ((char >= '0' && char <= '9') || (char === '.' && source[index + 1] >= '0' && source[index + 1] <= '9')) {
      const match = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)/.exec(source.slice(index));
      if (match) {
        tokens.push({ kind: 'number', text: match[0], start: index, end: index + match[0].length });
        index += match[0].length;
        continue;
      }
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index));
    if (name) {
      const text = name[0];
      const end = index + text.length;
      const upper = text.toUpperCase();
      let kind: CalcDraftToken['kind'] = 'field';
      if (upper === 'AS' || upper === 'OF') kind = 'keyword';
      else if (nullary.has(upper) || looksLikeCall(source, end)) kind = 'fn';
      tokens.push({ kind, text, start: index, end });
      index = end;
      continue;
    }
    tokens.push({ kind: 'text', text: char, start: index, end: index + 1 });
    index += 1;
  }
  return tokens;
}

function looksLikeCall(source: string, index: number): boolean {
  let cursor = index;
  while (source[cursor] === ' ' || source[cursor] === '\n' || source[cursor] === '\t') cursor += 1;
  return source[cursor] === '(';
}

/** Inserts a field, function, number, or operator into an infix draft. */
export function insertCalcDraft(source: string, offset: number, raw: string): { next: string; caret: number } {
  const at = Math.max(0, Math.min(offset, source.length));
  const ins = raw.trim();
  if (!ins) return { next: source, caret: at };
  const left = source.slice(0, at).replace(/\s+$/, '');
  const right = source.slice(at).replace(/^\s+/, '');
  if (/^[+\-*/]$/.test(ins)) {
    const mid = `${left ? ' ' : ''}${ins}`;
    const tail = right ? ` ${right}` : '';
    return { next: left + mid + tail, caret: left.length + mid.length };
  }
  if (ins === ',') {
    const tail = right ? ` ${right}` : '';
    return { next: `${left},${tail}`, caret: left.length + 1 };
  }
  if (ins === ')') {
    const tail = right ? `${/^[,)]/.test(right) ? '' : ' '}${right}` : '';
    return { next: `${left})${tail}`, caret: left.length + 1 };
  }
  if (ins === '(') {
    const glue = !left || /[A-Za-z0-9_]$/.test(left);
    const mid = `${glue || !left ? '' : ' '}(`;
    return { next: left + mid + right, caret: left.length + mid.length };
  }
  const glueLeft = !left || /[(,]$/.test(left);
  const mid = `${glueLeft ? '' : ' '}${ins}`;
  const glueRight = !right || /^[,)]/.test(right) || ins.endsWith('(');
  const tail = right ? `${glueRight ? '' : ' '}${right}` : '';
  return { next: left + mid + tail, caret: left.length + mid.length };
}

/** Removes one chip and closes the space it left behind. */
export function deleteCalcDraft(source: string, start: number, end: number): { next: string; caret: number } {
  const left = source.slice(0, start).replace(/\s+$/, '');
  const right = source.slice(end).replace(/^\s+/, '');
  if (!left) return { next: right, caret: 0 };
  if (!right) return { next: left, caret: left.length };
  const gap = /[(,]$/.test(left) || /^[,)]/.test(right) ? '' : ' ';
  return { next: left + gap + right, caret: left.length };
}

/** Chip index where a caret offset sits. */
export function caretToGap(tokens: CalcDraftToken[], caret: number): number {
  const index = tokens.findIndex((token) => token.start >= caret);
  return index < 0 ? tokens.length : index;
}

/** Text inserted for a field that lives on a related record. */
export function relatedFieldText(attributeCode: string): string {
  return `LATEST(${attributeCode})`;
}

/** True when the caret is inside XIRR, MOIC, or one of their arguments. A related field there is aggregated, not wrapped in LATEST. */
export function enclosingPerformanceCall(tokens: CalcDraftToken[], gap: number): boolean {
  return [...PERFORMANCE_CALLS].some((name) => enclosingCall(tokens, gap, name));
}

/** True when the caret sits inside a call to name, such as LATEST(. */
export function enclosingCall(tokens: CalcDraftToken[], gap: number, name: string): boolean {
  let depth = 0;
  const target = name.toUpperCase();
  for (let index = Math.min(gap, tokens.length) - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token.kind === 'paren' && token.text === ')') depth += 1;
    else if (token.kind === 'paren' && token.text === '(') {
      if (depth === 0) {
        const previous = tokens[index - 1];
        return Boolean(previous && previous.kind === 'fn' && previous.text.toUpperCase() === target);
      }
      depth -= 1;
    }
  }
  return false;
}

/** True when a LATEST call reads this attribute from a related record. */
export function exprPullsLatest(expr: unknown, attributeCode: string): boolean {
  if (!expr || typeof expr !== 'object' || Array.isArray(expr)) return false;
  const node = expr as Record<string, unknown>;
  if (typeof node.fn === 'string' && node.fn.toUpperCase() === 'LATEST' && Array.isArray(node.args)) {
    if (node.args.some((arg) => Boolean(arg) && typeof arg === 'object' && (arg as { ref?: unknown }).ref === attributeCode)) return true;
  }
  if (Array.isArray(node.args) && node.args.some((arg) => exprPullsLatest(arg, attributeCode))) return true;
  if (node.asOf && exprPullsLatest(node.asOf, attributeCode)) return true;
  return false;
}
