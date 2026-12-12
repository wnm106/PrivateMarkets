/**
 * Evaluating report formulas. Arithmetic and every row function go to the
 * expression library (`evalExpression`), the one interpreter for them. This module
 * adds only what a report needs on top: names (a row's field, a query's field, a
 * named formula, a parameter), aggregates over a query's rows or the rows in scope,
 * IF, comparisons and logic, and the list of bindings every result was worked out
 * from, so each figure opens its formula and inputs.
 */
import { queryFields } from '../accounting/report-readers';
import { evalExpression, type Expression, type ExprValue } from '../expression-library';
import { Binder, type BoundData, type DataRow } from './bindings';
import { BUILT_INS, compileFormula, type ReportDefinition } from './definition';
import { formatValue, toNumber } from './format';

export type Value = number | string | boolean | null;

/** Where a formula is evaluated: a row (in a table, group or repeat) and the rows in scope. */
export interface Scope {
  row?: DataRow;
  /** Which query `row` came from, so its `per` queries can be found. */
  rowQuery?: string;
  rows?: DataRow[];
  /** Which query `rows` came from. */
  rowsQuery?: string;
  parent?: Scope;
}

export interface Result {
  value: Value;
  inputs: Set<string>;
  /** The most rows an aggregate in it read. */
  rows: number;
  /** Set when the formula is one field of a record: that field's binding. */
  direct?: string;
}

type Node = Record<string, any>;

const AGGREGATES = new Set(['SUM', 'AVG', 'WAVG', 'COUNT']);
const COMPARE = new Set(['EQ', 'NE', 'LT', 'LE', 'GT', 'GE']);

export const truthy = (v: Value) => v !== null && v !== false && v !== 0 && v !== '';

export class Evaluator {
  readonly problems: string[] = [];
  private readonly compiled = new Map<string, Node>();
  private readonly named = new Map<string, { value: Value; key: string }>();
  private readonly queryKeys: Set<string>;
  private readonly perOf: Map<string, string>;
  private readonly formulas: Map<string, NonNullable<ReportDefinition['names']>[number]>;
  private readonly evaluating = new Set<string>();

  constructor(private readonly def: ReportDefinition, private readonly data: BoundData, readonly binder: Binder) {
    this.queryKeys = new Set(def.queries.map((q) => q.key));
    this.perOf = new Map(def.queries.filter((q) => q.per).map((q) => [q.key, q.per!]));
    this.formulas = new Map((def.names ?? []).map((n) => [n.name, n]));
  }

  private compile(text: string): Node {
    let node = this.compiled.get(text);
    if (!node) {
      node = compileFormula(text) as Node;
      this.compiled.set(text, node);
    }
    return node;
  }

  /** The rows of a query, for the row in scope when it is a `per` query. */
  rowsOf(query: string, scope: Scope): DataRow[] {
    const per = this.perOf.get(query);
    if (per) {
      for (let s: Scope | undefined = scope; s; s = s.parent) {
        if (s.row && s.rowQuery === per) return this.data.perRow?.[query]?.[s.row.entity_id] ?? [];
      }
      return [];
    }
    return this.data.results[query] ?? [];
  }

  evaluate(text: string, scope: Scope = {}): Result {
    const out: Result = { value: null, inputs: new Set(), rows: 0 };
    try {
      const node = this.compile(text);
      out.value = this.node(node, scope, out);
      if (node.ref && out.inputs.size === 1) out.direct = [...out.inputs][0];
    } catch (e) {
      this.problems.push(`"${text}": ${(e as Error).message}`);
      out.value = null;
    }
    return out;
  }

  /** A formula and its display, bound: a record's field binds to it; anything else is a worked-out figure. */
  field(text: string, format: string | undefined, scope: Scope, label: string, blank?: string): { value: Value; display: string; bind: string } {
    const r = this.evaluate(text, scope);
    const display = formatValue(r.value, format, blank, this.data.listLabels);
    if (r.direct && this.binder.all[r.direct]?.kind === 'attr') {
      // Re-bind with this display, so right-click shows the figure as printed.
      const row = this.directRow(text, scope);
      if (row) return { value: r.value, display, bind: this.binder.attr(row.row, row.field, display) };
      return { value: r.value, display, bind: r.direct };
    }
    if (r.direct && r.inputs.size === 1) return { value: r.value, display, bind: r.direct };
    return { value: r.value, display, bind: this.binder.derived(label, text, r.inputs, r.value, display, r.rows || undefined) };
  }

  private directRow(text: string, scope: Scope): { row: DataRow; field: string } | null {
    const name = (this.compile(text) as Node).ref as string;
    for (let s: Scope | undefined = scope; s; s = s.parent) if (s.row && name in s.row) return { row: s.row, field: name };
    const dot = name.indexOf('.');
    if (dot > 0 && this.queryKeys.has(name.slice(0, dot))) {
      const row = this.rowsOf(name.slice(0, dot), scope)[0];
      if (row) return { row, field: name.slice(dot + 1) };
    }
    return null;
  }

  private node(n: Node, scope: Scope, out: Result): Value {
    if ('const' in n) return n.const;
    if (typeof n.ref === 'string') return this.ref(n.ref, scope, out);
    if (n.op) {
      const args = (n.args as Node[]).map((a) => ({ const: num(this.node(a, scope, out)) }));
      return evalExpression({ op: n.op, args } as Expression, {}) as Value;
    }
    const fn = String(n.fn).toUpperCase();
    const args = (n.args ?? []) as Node[];
    if (fn === 'IF') {
      if (args.length < 2 || args.length > 3) throw new Error('IF expects a test, a value, and optionally another value');
      return truthy(this.node(args[0], scope, out)) ? this.node(args[1], scope, out) : args[2] ? this.node(args[2], scope, out) : null;
    }
    if (fn === 'AND') return args.every((a) => truthy(this.node(a, scope, out)));
    if (fn === 'OR') return args.some((a) => truthy(this.node(a, scope, out)));
    if (fn === 'NOT') return !truthy(this.node(args[0], scope, out));
    if (fn === 'ISBLANK') {
      const v = this.node(args[0], scope, out);
      return v === null || v === '';
    }
    if (fn === 'WORDS') {
      // A CODE_LIKE_THIS as words, for a label: SERVICES_BUSINESS reads "Services: Business", its
      // name on the reference list it comes from, or "Services business" when it is on none.
      const v = this.node(args[0], scope, out);
      return v === null ? null : formatValue(v, 'words', undefined, this.data.listLabels);
    }
    if (COMPARE.has(fn)) {
      const [a, b] = args.map((x) => this.node(x, scope, out));
      if (a === null || b === null) return fn === 'NE' ? a !== b : fn === 'EQ' ? a === b : false;
      const na = toNumber(a);
      const nb = toNumber(b);
      const c = na !== null && nb !== null ? na - nb : String(a).localeCompare(String(b));
      return fn === 'EQ' ? c === 0 : fn === 'NE' ? c !== 0 : fn === 'LT' ? c < 0 : fn === 'LE' ? c <= 0 : fn === 'GT' ? c > 0 : c >= 0;
    }
    if (AGGREGATES.has(fn) || ((fn === 'MIN' || fn === 'MAX') && args.length === 1)) return this.aggregate(fn, args, scope, out);
    const values = args.map((a) => this.node(a, scope, out));
    return evalExpression({ fn, args: values.map((v) => ({ const: typeof v === 'boolean' ? (v ? 1 : 0) : v })) } as Expression, {}) as Value;
  }

  /** SUM(positions.MARKET_VALUE) reads a query's rows; SUM(MARKET_VALUE) reads the rows in scope. */
  private aggregate(fn: string, args: Node[], scope: Scope, out: Result): Value {
    let rows: DataRow[] | undefined;
    let query: string | undefined;
    let per: Array<Node | null> = args;
    const first = args[0];
    if (first && typeof first.ref === 'string') {
      const name: string = first.ref;
      const dot = name.indexOf('.');
      if (this.queryKeys.has(name) && !this.inRow(name, scope)) {
        // COUNT(positions)
        query = name;
        per = [null];
      } else if (dot > 0 && this.queryKeys.has(name.slice(0, dot)) && !this.inRow(name, scope)) {
        query = name.slice(0, dot);
        per = [{ ref: name.slice(dot + 1) }, ...args.slice(1).map((a) => (typeof a.ref === 'string' && a.ref.startsWith(`${query}.`) ? { ref: a.ref.slice(query!.length + 1) } : a))];
      }
    }
    if (query) rows = this.rowsOf(query, scope);
    else
      for (let s: Scope | undefined = scope; s && !rows; s = s.parent) {
        rows = s.rows;
        query = s.rowsQuery;
      }
    if (!rows) throw new Error(`${fn} needs rows: name a query, as in ${fn}(positions.MARKET_VALUE), or use it inside a table`);
    out.rows = Math.max(out.rows, rows.length);
    if (fn === 'COUNT' && (args.length === 0 || per[0] === null)) return rows.length;
    const values: Array<number | null> = [];
    const weights: Array<number | null> = [];
    const raw: Value[] = [];
    for (const row of rows) {
      const rowScope: Scope = { row, rowQuery: query, parent: scope };
      const v = this.node(per[0]!, rowScope, out);
      raw.push(v);
      values.push(fn === 'COUNT' ? (v === null || v === '' ? null : 1) : num(v));
      if (fn === 'WAVG') weights.push(num(this.node(per[1] ?? { const: null }, rowScope, out)));
    }
    if (fn === 'MIN' || fn === 'MAX') {
      // Dates and text compare as text (ISO dates sort in order); numbers as numbers.
      const given = raw.filter((v) => v !== null && v !== '');
      if (given.length && given.some((v) => toNumber(v) === null)) {
        const sorted = given.map(String).sort();
        return fn === 'MIN' ? sorted[0] : sorted[sorted.length - 1];
      }
    }
    const present = values.filter((v): v is number => v !== null);
    if (fn === 'COUNT') return present.length;
    if (!present.length) return null;
    if (fn === 'SUM') return present.reduce((a, b) => a + b, 0);
    if (fn === 'AVG') return present.reduce((a, b) => a + b, 0) / present.length;
    if (fn === 'MIN') return Math.min(...present);
    if (fn === 'MAX') return Math.max(...present);
    let w = 0;
    let t = 0;
    values.forEach((v, i) => {
      const ww = weights[i];
      if (v === null || ww === null) return;
      w += ww;
      t += v * ww;
    });
    return w ? t / w : null;
  }

  private readonly selected = new Map<string, Set<string>>();
  private selects(query: string): Set<string> {
    let s = this.selected.get(query);
    if (!s) {
      s = new Set(queryFields(this.def.queries.find((q) => q.key === query)));
      this.selected.set(query, s);
    }
    return s;
  }

  private inRow(name: string, scope: Scope): boolean {
    for (let s: Scope | undefined = scope; s; s = s.parent) if (s.row && name in s.row) return true;
    return false;
  }

  private ref(name: string, scope: Scope, out: Result): Value {
    // 1. A field of the row in scope. The grid leaves out fields with no value, so a
    //    selected field missing from the row reads as blank, still bound to its record.
    for (let s: Scope | undefined = scope; s; s = s.parent) {
      if (!s.row) continue;
      if (name in s.row) {
        const v = s.row[name];
        out.inputs.add(this.binder.attr(s.row, name, formatValue(v)));
        return scalar(v);
      }
      if (s.rowQuery && this.selects(s.rowQuery).has(name)) {
        out.inputs.add(this.binder.attr(s.row, name, formatValue(null)));
        return null;
      }
    }
    // 2. A query's field, from its first row: statement.NAV_BS_NET_ASSETS, positions.iss.SECTOR.
    const dot = name.indexOf('.');
    if (dot > 0 && this.queryKeys.has(name.slice(0, dot))) {
      const field = name.slice(dot + 1);
      const row = this.rowsOf(name.slice(0, dot), scope)[0];
      if (!row) return null;
      out.inputs.add(this.binder.attr(row, field, formatValue(row[field])));
      return scalar(row[field]);
    }
    // 3. A named formula.
    const named = this.formulas.get(name);
    if (named) {
      let known = this.named.get(name);
      if (!known) {
        if (this.evaluating.has(name)) throw new Error(`${name} refers to itself`);
        this.evaluating.add(name);
        const r = this.evaluate(named.formula, {});
        this.evaluating.delete(name);
        const display = formatValue(r.value, named.format);
        known = { value: r.value, key: r.direct && r.inputs.size === 1 ? r.direct : this.binder.derived(named.label ?? name, named.formula, r.inputs, r.value, display, r.rows || undefined) };
        this.named.set(name, known);
      }
      out.inputs.add(known.key);
      return known.value;
    }
    // 4. A parameter or a built-in.
    if (this.data.params && name in this.data.params) return scalar(this.data.params[name]);
    switch (name as (typeof BUILT_INS)[number]) {
      case 'AS_OF':
        return this.data.dates.asOfDate;
      case 'KNOWN_AT':
        return this.data.dates.knowledgeDate;
      case 'SUBJECT_NAME':
        return this.data.subject.name;
      case 'SUBJECT_CODE':
        return this.data.subject.code;
      case 'SUBJECT_ID':
        return this.data.subject.id;
    }
    // A field the row or query simply has no value for reads as blank; an unknown name is a problem.
    if (this.def.queries.some((q) => queryFields(q).includes(name))) return null;
    throw new Error(`Unknown name ${name}`);
  }
}

function scalar(v: unknown): Value {
  if (v === undefined) return null;
  if (v === null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  return JSON.stringify(v);
}

function num(v: Value | ExprValue): number | null {
  if (typeof v === 'boolean') return v ? 1 : 0;
  return toNumber(v);
}
