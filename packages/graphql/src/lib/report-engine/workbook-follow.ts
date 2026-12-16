/**
 * A workbook that follows its Record cell (`followRecord`, docs/EXCEL_ADDIN.md "Tables that
 * follow a record"). Each figure read from a query row is written as
 * =TAPESTRAI.ROWFIELD(query, field, n, Record, As of, Template id, Known) instead of =TAP on one named
 * record, so typing another record's name on Live settings reads that record's rows.
 * Tables keep room for more rows than this record has: a row past the record's last
 * shows blanks, so the table looks shorter, and its totals stay where they are.
 *
 * Headings and text with fields in them are written as Excel text formulas when every
 * field can be read that way; otherwise they keep the words of the run. Pure.
 */
import type { Binding, DataRow } from './bindings';
import { compileFormula, textFields, type ReportDefinition } from './definition';

type Node = Record<string, any>;

export interface FollowRefs {
  record: string;
  asOf: string;
  template: string;
  /** The Known cell: blank reads what Tapestrai knows now. */
  known: string;
}

export interface RowAt {
  query: string;
  /** 1-based, in the query's own order. */
  n: number;
  field: string;
}

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const AGG: Record<string, string> = { SUM: 'SUM', AVG: 'AVERAGE', MIN: 'MIN', MAX: 'MAX', COUNT: 'COUNT' };
const OPS: Record<string, string> = { add: '+', sub: '-', mul: '*', div: '/' };

/** A date serial shown as its quarter, "Q3 2026"; blank stays blank. */
export const quarterOf = (x: string) => `IF(${x}="","","Q"&INT((MONTH(${x})+2)/3)&" "&YEAR(${x}))`;

/** Formats Excel cannot show with a number format, applied as a text formula. */
function formatted(x: string, format: string | undefined): string {
  const name = (format ?? '').split(':')[0];
  if (name === 'quarter') return quarterOf(x);
  if (name === 'date') return `IF(${x}="","",TEXT(${x},"d mmm yyyy"))`;
  if (name === 'month') return `IF(${x}="","",TEXT(${x},"mmm yyyy"))`;
  if (name === 'usd_m') return `IF(${x}="","",TEXT(${x}/1000000,"$#,##0.0")&"m")`;
  if (name.startsWith('ratio_pct')) return `IF(${x}="","",TEXT(${x},"0.0%"))`;
  if (name === 'x') return `IF(${x}="","",TEXT(${x},"0.00")&"x")`;
  return x;
}

export class Follow {
  /** `${query}|${entityId}|${attribute}` and `${entityId}|${attribute}` to where the value sits. */
  private readonly at = new Map<string, RowAt>();
  private readonly queries: Set<string>;
  private readonly named: Map<string, string>;

  constructor(
    private readonly def: ReportDefinition,
    readonly results: Record<string, DataRow[]>,
    private readonly refs: FollowRefs,
  ) {
    this.queries = new Set(def.queries.filter((x) => !x.per).map((x) => x.key));
    this.named = new Map((def.names ?? []).map((n) => [n.name, n.formula]));
    for (const spec of def.queries) {
      if (spec.per) continue;
      (results[spec.key] ?? []).forEach((row, i) => {
        for (const key of Object.keys(row)) {
          const dot = key.lastIndexOf('.');
          const prefix = dot >= 0 ? key.slice(0, dot + 1) : '';
          const attribute = key.slice(dot + 1);
          const id = row[`${prefix}entity_id`];
          if (!id || attribute === 'entity_id') continue;
          const loc = { query: spec.key, n: i + 1, field: key };
          const own = `${spec.key}|${id}|${attribute}`;
          if (!this.at.has(own)) this.at.set(own, loc);
          if (!this.at.has(`${id}|${attribute}`)) this.at.set(`${id}|${attribute}`, loc);
        }
      });
    }
  }

  /** Where a bound record figure sits: preferring the given query's rows. */
  locate(b: Binding | undefined, query?: string): RowAt | null {
    if (b?.kind !== 'attr' || !b.entityId) return null;
    return (query && this.at.get(`${query}|${b.entityId}|${b.attribute}`)) || this.at.get(`${b.entityId}|${b.attribute}`) || null;
  }

  /** The row of `query` a record is on, from 1, or 0. */
  rowOf(query: string, entityId: string | null | undefined): number {
    if (!entityId) return 0;
    return (this.results[query] ?? []).findIndex((r) => r.entity_id === entityId) + 1;
  }

  field(query: string, field: string, n: number): string {
    const { record, asOf, template, known } = this.refs;
    return `TAPESTRAI.ROWFIELD(${q(query)},${q(field)},${n},${record},${asOf},${template},${known})`;
  }

  rows(query: string, field: string): string {
    const { record, asOf, template, known } = this.refs;
    return `TAPESTRAI.ALLROWS(${q(query)},${q(field)},${record},${asOf},${template},FALSE,${known})`;
  }

  count(query: string): string {
    const { record, asOf, template, known } = this.refs;
    return `TAPESTRAI.ROWCOUNT(${q(query)},${record},${asOf},${template},${known})`;
  }

  /** A field cell in the given format: quarters as text, others raw for the cell's number format. */
  cell(query: string, field: string, n: number, format: string | undefined): string {
    const f = this.field(query, field, n);
    return (format ?? '').startsWith('quarter') ? quarterOf(f) : f;
  }

  /** A text with fields in it as an Excel text formula, or null when a field cannot be read live. */
  text(source: string): string | null {
    const fields = textFields(source);
    if (!fields.length) return null;
    const parts: string[] = [];
    let rest = source;
    for (const fl of fields) {
      const i = rest.indexOf(fl.match);
      if (i > 0) parts.push(q(rest.slice(0, i)));
      const x = this.expr(fl.formula, 0);
      if (!x) return null;
      parts.push(formatted(x, fl.format));
      rest = rest.slice(i + fl.match.length);
    }
    if (rest) parts.push(q(rest));
    return parts.join('&');
  }

  /** A report formula as an Excel formula over the Record cell, or null when part of it cannot be read live. */
  formula(text: string): string | null {
    return this.expr(text, 0);
  }

  private expr(formula: string, depth: number): string | null {
    if (depth > 6) return null;
    let node: Node;
    try {
      node = compileFormula(formula) as Node;
    } catch {
      return null;
    }
    return this.walk(node, depth);
  }

  private walk(n: Node, depth: number): string | null {
    if ('const' in n) return typeof n.const === 'number' ? String(n.const) : typeof n.const === 'string' ? q(n.const) : null;
    if (typeof n.ref === 'string') return this.ref(n.ref, depth);
    if (n.op) {
      const args = (n.args as Node[]).map((a) => this.walk(a, depth));
      if (args.some((a) => a === null)) return null;
      if (n.op === 'neg') return `-(${args[0]})`;
      const sym = OPS[n.op as string];
      return sym ? `(${args[0]}${sym}${args[1]})` : null;
    }
    const fn = String(n.fn ?? '').toUpperCase();
    const args = (n.args ?? []) as Node[];
    if (AGG[fn] && args.length === 1 && typeof args[0].ref === 'string') {
      const [query, field] = this.split(args[0].ref);
      return query ? `${AGG[fn]}(${this.rows(query, field)})` : null;
    }
    if (fn === 'COALESCE' && args.length >= 2) {
      const xs = args.map((a) => this.walk(a, depth));
      if (xs.some((x) => x === null)) return null;
      return xs.slice(0, -1).reduceRight((acc, x) => `IF(${x}="",${acc},${x})`, xs[xs.length - 1]!);
    }
    return null;
  }

  private split(ref: string): [string | null, string] {
    const dot = ref.indexOf('.');
    return dot > 0 && this.queries.has(ref.slice(0, dot)) ? [ref.slice(0, dot), ref.slice(dot + 1)] : [null, ref];
  }

  private ref(name: string, depth: number): string | null {
    if (name === 'SUBJECT_NAME') return this.refs.record;
    if (name === 'AS_OF') return this.refs.asOf;
    // The Known cell, or today when it is blank (what Tapestrai knows now).
    if (name === 'KNOWN_AT') return `IF(${this.refs.known}="",TODAY(),${this.refs.known})`;
    const named = this.named.get(name);
    if (named !== undefined) return this.expr(named, depth + 1);
    const [query, field] = this.split(name);
    return query ? this.field(query, field, 1) : null;
  }
}
